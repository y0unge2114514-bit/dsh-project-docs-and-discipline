// 编译器优先：语法问题交给机器判断，别用眼睛逐字找括号。
//
// 为什么需要这个门禁：模型遇到「代码跑不动」时，常见退化行为是反复 read 同一个文件、
// 逐字核对括号与注释，而不是直接跑 node --check / py_compile / tsc --noEmit 拿机器给的
// 准确行号。前者烧 token 且不可靠（少个括号肉眼很难看出），后者一条命令就有确定答案。
//
// 这个模块只做纯判断，不碰 DSH 运行时；接线在 lib/index.js：
//   - 监听 tools/result，记下「刚才执行工具报了语法错误」
//   - guard 里拦下随后的整篇 read，并把该跑的检查命令告诉他
//   - 同一文件连续读到第 3 次，也拦一次并给出 grep 定位这条路

/** 每类拦截最多重复多少次；用完就放行，避免把模型锁死。 */
export const MAX_BLOCKS = 5

/** 会跑出编译器/解释器报错的工具。 */
const EXEC_TOOLS = new Set(['pwsh', 'bash', 'terminal', 'run_code'])

/** 读取类工具；只有这些会被拦。 */
const READ_TOOLS = new Set(['read'])

/** 语法错误的特征；宁可漏判，也不要把 TypeError 这类运行期错误算进来。 */
export const SYNTAX_ERROR_PATTERNS = [
  /\bSyntaxError\b/,
  /\bIndentationError\b/,
  /\bTabError\b/,
  /\bParseError\b/,
  /\bparse error\b/i,
  /\bUnexpected token\b/i,
  /\bUnexpected identifier\b/,
  /\bUnterminated string\b/,
  /\bInvalid or unexpected token\b/,
  /\berror TS\d{3,5}\b/,
  /\bmissing \)/,
  /\bunclosed\b/i,
]

const CHECK_COMMAND_PATTERNS = [
  /--check\b/,
  /\bpy_compile\b/,
  /\btsc\b/,
  /--noEmit/,
  /\beslint\b/,
  /\bruff\b/,
  /\bcompileall\b/,
  /\bbash\s+-n\b/,
  /\bgofmt\s+-e\b/,
  /JSON\.parse/,
]

const CODE_EXTENSIONS = new Set([
  'js',
  'mjs',
  'cjs',
  'jsx',
  'ts',
  'tsx',
  'py',
  'json',
  'sh',
  'bash',
  'ps1',
  'go',
  'rs',
  'html',
  'css',
  'yaml',
  'yml',
  'java',
  'kt',
  'c',
  'h',
  'cpp',
])

function extensionOf(file) {
  if (typeof file !== 'string') return ''
  const name = file.trim().replace(/\\/g, '/').split('/').pop() || ''
  const at = name.lastIndexOf('.')
  if (at <= 0) return ''
  return name.slice(at + 1).toLowerCase()
}

/** 这段文本像不像编译器/解释器在报语法错误。 */
export function looksLikeSyntaxError(text) {
  if (typeof text !== 'string' || text.trim() === '') return false
  return SYNTAX_ERROR_PATTERNS.some((pattern) => pattern.test(text))
}

/** 是不是值得较真的代码文件（md、txt、无扩展名都不算）。 */
export function isCodeFile(file) {
  return CODE_EXTENSIONS.has(extensionOf(file))
}

/** 这个文件该跑的语法检查命令；没有合适命令时返回 undefined。 */
export function checkerFor(file) {
  if (typeof file !== 'string' || file.trim() === '') return undefined
  const target = file.trim()
  switch (extensionOf(target)) {
    case 'js':
    case 'mjs':
    case 'cjs':
    case 'jsx':
      return { cmd: `node --check ${target}`, lang: 'js' }
    case 'ts':
    case 'tsx':
      return { cmd: `npx tsc --noEmit ${target}`, lang: 'ts' }
    case 'py':
      return { cmd: `python -m py_compile ${target}`, lang: 'py' }
    case 'json':
      return { cmd: `node -e "JSON.parse(require('fs').readFileSync('${target}','utf8'))"`, lang: 'json' }
    case 'sh':
    case 'bash':
      return { cmd: `bash -n ${target}`, lang: 'sh' }
    case 'ps1':
      return { cmd: `pwsh -NoProfile -File ${target}`, lang: 'ps1' }
    case 'go':
      return { cmd: `gofmt -e ${target}`, lang: 'go' }
    case 'rs':
      return { cmd: `rustc --edition 2021 --emit=metadata ${target}`, lang: 'rs' }
    default:
      return undefined
  }
}

/** 这条命令本身就是在查语法/静态错误（用来解除「刚才报过语法错」的状态）。 */
export function isCheckCommand(command) {
  if (typeof command !== 'string' || command.trim() === '') return false
  return CHECK_COMMAND_PATTERNS.some((pattern) => pattern.test(command))
}

/** 配置归一：默认开启，默认预算 MAX_BLOCKS。 */
export function normalizeCompilerFirstConfig(config) {
  const source = config !== null && typeof config === 'object' ? config : {}
  const raw = source.compilerFirstBlocks
  const maxBlocks = Number.isInteger(raw) && raw > 0 ? raw : MAX_BLOCKS
  return { enabled: source.compilerFirstGuard !== false, maxBlocks }
}

/** 每个 agent 一份的早期状态。 */
export function initialState() {
  return { stuck: null, reads: { file: '', count: 0 }, blocks: { syntax: 0, repeat: 0 } }
}

function excerptOf(text) {
  const lines = String(text).split('\n')
  const line = lines.find((entry) => SYNTAX_ERROR_PATTERNS.some((pattern) => pattern.test(entry)))
  const picked = (line === undefined ? String(text) : line).trim()
  return picked.length > 160 ? `${picked.slice(0, 160)}…` : picked
}

/**
 * 观察一次工具结果：执行类工具跑出语法错误 → 记一笔。
 * 纯函数，返回新状态（不改入参）。
 */
export function observeResult(state, { tool, text } = {}) {
  const base = state === null || typeof state !== 'object' ? initialState() : state
  if (!EXEC_TOOLS.has(String(tool || ''))) return base
  if (!looksLikeSyntaxError(text)) return base
  return { ...base, stuck: { tool: String(tool), excerpt: excerptOf(text) } }
}

/** 记一次「读了某个文件」，用于识别连续重读。 */
export function noteRead(state, file) {
  const base = state === null || typeof state !== 'object' ? initialState() : state
  const target = typeof file === 'string' ? file.trim() : ''
  if (target === '') return base
  const previous = base.reads !== null && typeof base.reads === 'object' ? base.reads : { file: '', count: 0 }
  const count = previous.file === target ? previous.count + 1 : 1
  return { ...base, reads: { file: target, count } }
}

/** 跑过检查命令就解除粘滞，避免一直拦。 */
export function clearStuck(state) {
  const base = state === null || typeof state !== 'object' ? initialState() : state
  if (base.stuck === null) return base
  return { ...base, stuck: null }
}

/**
 * 跑过任何命令就断开「连续重读」计数。
 *
 * 修正的实测缺陷（2026-12-08）：原先 repeat 类拦截没有任何解除路径——
 * clearStuck 只清 stuck、不清 reads，而 noteRead 只按完整 file_path 记键，
 * 于是同一文件分段读三次就被永久粘住，只能靠「去读别的文件」或耗尽 5 次预算逃出，
 * 而提示文案却写着「跑过检查命令就恢复正常」，与实现不符。
 * 现在只要执行过任意命令，就按提示的语义把 reads 归零。
 */
export function resetReads(state) {
  const base = state === null || typeof state !== 'object' ? initialState() : state
  if (base.reads !== null && typeof base.reads === 'object' && base.reads.count === 0) return base
  return { ...base, reads: { file: '', count: 0 } }
}

function syntaxFirstMessage({ file, checker, tool, excerpt, attempt, max }) {
  const command = checker === undefined ? '（用你能跑的那条语法检查命令）' : checker.cmd
  return [
    '编译器优先：这条 read 先别发——刚才的报错已经给出位置了，用眼睛逐字找括号是最不可靠的办法。',
    `文件：${file}`,
    `刚才 ${tool} 报的是：${excerpt}`,
    '先跑这条命令，机器会给准确的行号和缺什么：',
    `  ${command}`,
    '改完再跑一次同一条命令确认；只有报错说得不清楚时，才去看报错指出的那几行，不要整篇重读。',
    `（第 ${attempt}/${max} 次拦截：本门禁用完预算会自动放行，但不代表重读代码是划算的做法。）`,
  ].join('\n')
}

function repeatedReadMessage({ file, count, checker, attempt, max }) {
  const command = checker === undefined ? '一条语法检查命令' : checker.cmd
  return [
    `重复读取：这已经是你第 ${count} 次读 ${file} 了，中间没有跑任何命令。`,
    '整篇重读帮不上忙——要找语法/括号/缩进问题，跑：',
    `  ${command}`,
    '要定位某个符号在哪用过，用 grep 搜那几行，而不是把整篇再灌一遍。',
    '如果你是在确认改动有没有生效，正确做法是跑验证命令看结果。',
    `（第 ${attempt}/${max} 次拦截：预算用完会自动放行。）`,
  ].join('\n')
}

function basenameOf(file) {
  const parts = String(file ?? '').split(/[\\/]+/)
  return (parts[parts.length - 1] ?? '').trim()
}

/**
 * 刚才那条报错是不是在说这个文件？
 *
 * 实测误伤：一条 `lib\link-policy.js` 的语法错，导致我去读 `lib\repeat-read.js`
 * 时也被判成「报过语法错还逐字读」。报错只会指向它自己那个文件，别的文件不该被牵连。
 */
export function stuckMentionsFile(stuck, file) {
  if (stuck === null || typeof stuck !== 'object') return false
  const text = String(stuck.excerpt ?? '')
  if (text === '') return true
  const base = basenameOf(file).toLowerCase()
  if (base !== '' && text.toLowerCase().includes(base)) return true
  // 报错里点了别的具体文件 → 不是这个文件的错，别拦。
  return !/[\w.-]+\.(?:m?js|cjs|tsx?|py|json|sh|ps1|go|rs)\b/i.test(text)
}

/**
 * 决定这次 read 要不要拦。
 * 返回 { block, kind?, message?, state }；state 永远可直接接回去。
 */
export function decideRead(state, { tool, args, config } = {}) {
  const base = state === null || typeof state !== 'object' ? initialState() : state
  const settings = normalizeCompilerFirstConfig(config)
  if (!settings.enabled) return { block: false, state: base }
  if (!READ_TOOLS.has(String(tool || ''))) return { block: false, state: base }
  const input = args !== null && typeof args === 'object' ? args : {}
  const file = typeof input.file_path === 'string' ? input.file_path : typeof input.path === 'string' ? input.path : ''
  const target = file.trim()
  if (target === '' || !isCodeFile(target)) return { block: false, state: base }

  const checker = checkerFor(target)
  const blocks = base.blocks !== null && typeof base.blocks === 'object' ? base.blocks : { syntax: 0, repeat: 0 }

  if (base.stuck !== null && blocks.syntax < settings.maxBlocks && stuckMentionsFile(base.stuck, target)) {
    const attempt = blocks.syntax + 1
    return {
      block: true,
      kind: 'syntax',
      message: syntaxFirstMessage({
        file: target,
        checker,
        tool: base.stuck.tool,
        excerpt: base.stuck.excerpt,
        attempt,
        max: settings.maxBlocks,
      }),
      state: { ...base, blocks: { ...blocks, syntax: attempt } },
    }
  }

  const reads = base.reads !== null && typeof base.reads === 'object' ? base.reads : { file: '', count: 0 }
  const count = reads.file === target ? reads.count + 1 : 1
  if (count >= 3 && blocks.repeat < settings.maxBlocks) {
    const attempt = blocks.repeat + 1
    return {
      block: true,
      kind: 'repeat',
      message: repeatedReadMessage({ file: target, count, checker, attempt, max: settings.maxBlocks }),
      state: { ...base, blocks: { ...blocks, repeat: attempt } },
    }
  }

  return { block: false, state: base }
}
