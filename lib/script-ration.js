/**
 * 脚本配给门禁：不得编写过量脚本。
 *
 * 典型事故（人类亲自指出的）：只想改「生成多少张图」，agent 写了
 * `gen-100.mjs` 与 `gen-200.mjs` 两个脚本，内容只差一个常量。正确做法是
 * 一个脚本、数量做参数（`gen(n)` / `--count n`）。这种行为把「抽象」换成了
 * 「复制」，产物越多越难维护，也让人失去了对工作量的控制权。
 *
 * 判据（纯数据，不碰文件系统）：
 *   1. 把源码规范化（去掉整行注释、把数字字面量统一成 `<n>`）后，与**本次会话
 *      已经写的脚本**算行级 shingle 的 Jaccard 相似度；≥ 0.85 视为「只差常量」→ 拦。
 *   2. 同一会话新建的第 `MAX_SCRIPTS_PER_SESSION` 个脚本 → 按数量拦。
 *   3. 确实必须拆成两份（例如给不同机器跑的静态产物），内容里带
 *      `no-param-merge: <理由>` 一次性放行——门禁不能变成「正确但没法干活」。
 *
 * @module @local/dsh-project-docs/script-ration
 */

/** 认作「脚本」的扩展名。 */
export const SCRIPT_EXTENSIONS = ['.py', '.mjs', '.cjs', '.js', '.ps1', '.sh', '.bat', '.cmd', '.rb', '.go', '.ts']

/** JS/TS 既可能是产品源码也可能是「一次性脚本」，靠所在目录区分。 */
const JSISH = new Set(['.js', '.mjs', '.cjs', '.ts'])

/** 这些目录里的 JS/TS 是源码，不是「为了让某个数字跑一次」的临时脚本。 */
const SOURCE_DIRS = new Set(['lib', 'src', 'test', 'tests', 'app', 'packages', 'node_modules', 'dist', 'build'])

/** 相似度阈值：只差常量时规范化结果相同，相似度为 1。 */
export const SIMILARITY_THRESHOLD = 0.85

/** 同一会话最多新建几个脚本（写第 3 个就拦）。 */
export const MAX_SCRIPTS_PER_SESSION = 3

/** 一次性放行标记。 */
export const MERGE_MARKER = 'no-param-merge:'

/** 会话账本最多记几个脚本（再多也没人看）。 */
export const MAX_ENTRIES = 20

/**
 * 是不是脚本文件。
 *
 * @param {unknown} path
 * @returns {boolean}
 */
export function isScriptPath(path) {
  if (typeof path !== 'string') return false
  const lower = path.trim().toLowerCase()
  if (lower === '') return false
  const ext = SCRIPT_EXTENSIONS.find((item) => lower.endsWith(item))
  if (ext === undefined) return false
  if (JSISH.has(ext) !== true) return true
  const dirs = lower.split(/[\\/]+/).slice(0, -1)
  return dirs.some((dir) => SOURCE_DIRS.has(dir)) !== true
}

/**
 * 把源码规范化成「结构指纹」：
 *   - 去掉整行注释（`#…` 与 `//…`），以及块注释；
 *   - 数字字面量统一成 `<n>`（含小数、十六进制）；
 *   - 逐行去空白、丢掉空行、小写化。
 *
 * 目的：`COUNT = 100` 与 `COUNT = 200` 规范化后必须完全一样。
 *
 * @param {unknown} source
 * @returns {string}
 */
export function normalizeScriptSource(source) {
  const text = typeof source === 'string' ? source : ''
  const withoutBlocks = text.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/^\uFEFF/, '')
  const lines = withoutBlocks
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== "")
    .filter((line) => !line.startsWith('#') && !line.startsWith('//'))
    .map((line) =>
      line
        .replace(/0x[0-9a-f]+/gi, '<n>')
        .replace(/\b\d+(?:\.\d+)?\b/g, '<n>')
        .replace(/\s+/g, ' '),
    )
  return lines.join('\n')
}

/** 行级 shingle 集合：单行文件退回逐行集合，否则用相邻两行的组合。 */
function shinglesOf(text) {
  const lines = text.split('\n').filter((line) => line !== '')
  if (lines.length === 0) return new Set()
  if (lines.length === 1) return new Set(lines)
  const out = new Set()
  for (let index = 0; index < lines.length - 1; index += 1) out.add(`${lines[index]}\n${lines[index + 1]}`)
  return out
}

/**
 * 两份源码的相似度（Jaccard）。完全相同 → 1；结构不同 → 明显低于阈值。
 *
 * @param {unknown} a
 * @param {unknown} b
 * @returns {number}
 */
export function scriptSimilarity(a, b) {
  const left = shinglesOf(normalizeScriptSource(a))
  const right = shinglesOf(normalizeScriptSource(b))
  if (left.size === 0 || right.size === 0) return 0
  let shared = 0
  for (const item of left) if (right.has(item)) shared += 1
  return shared / (left.size + right.size - shared)
}

/**
 * 空账本。
 *
 * @returns {{entries: Array<{path: string, content: string, normalized: string}>}}
 */
export function initialScriptRation() {
  return { entries: [] }
}

/**
 * 配置：`scriptRationGuard: false` 关掉。
 *
 * @param {object} [config]
 * @returns {{enabled: boolean}}
 */
export function normalizeScriptRationConfig(config) {
  const raw = config !== null && typeof config === 'object' ? config : {}
  return { enabled: raw.scriptRationGuard !== false }
}

/** 取出正文里的数字字面量（给「只差常量」的解释用）。 */
function numbersOf(source) {
  const text = typeof source === 'string' ? source : ''
  return text.match(/\b\d+(?:\.\d+)?\b/g) ?? []
}

/** 找出两份源码里第一处、且取值不同的数字。 */
function constantPair(previous, next) {
  const before = numbersOf(previous)
  const after = numbersOf(next)
  const size = Math.min(before.length, after.length)
  for (let index = 0; index < size; index += 1) {
    if (before[index] !== after[index]) return { from: before[index], to: after[index] }
  }
  return undefined
}

/**
 * 配额判定：这条脚本写入该拦还是该放。
 *
 * @param {{state?: object, path?: unknown, content?: unknown, threshold?: number, limit?: number}} input
 * @returns {{block: boolean, reason: string, message: string, twin?: string, similarity?: number}}
 */
export function evaluateScriptWrite({ state, path, content, threshold, limit } = {}) {
  const current = state !== null && typeof state === 'object' && Array.isArray(state.entries) ? state : initialScriptRation()
  const source = typeof content === 'string' ? content : ''
  const target = typeof path === 'string' ? path : ''
  const keep = threshold === undefined ? SIMILARITY_THRESHOLD : Number(threshold)
  const cap = limit === undefined ? MAX_SCRIPTS_PER_SESSION : Number(limit)

  if (source.includes(MERGE_MARKER)) return { block: false, reason: 'marker', message: '' }
  if (isScriptPath(target) !== true) return { block: false, reason: 'not_script', message: '' }
  if (normalizeScriptSource(source) === '') return { block: false, reason: 'empty', message: '' }

  if (cap > 1 && current.entries.length + 1 >= cap) {
    return {
      block: true,
      reason: 'count',
      message: [
        `脚本配给门禁：这是本次会话新建的第 ${current.entries.length + 1} 个脚本（上限 ${cap - 1} 个）。`,
        '',
        '脚本一多就没人维护了，也让人看不清这次到底做了多少事。三条路：',
        '1. 把已有的脚本改成接受参数（数量/路径/模式都做参数），一个脚本覆盖多种用法；',
        '2. 确实要多个脚本，先问人类：「这几个脚本各做什么、能不能合成一个」；',
        `3. 确实必须分开，在脚本首行加 \`${MERGE_MARKER} <理由>\` 一次性放行。`,
      ].join('\n'),
    }
  }

  let best = { similarity: 0, entry: undefined }
  for (const entry of current.entries) {
    if (entry === null || typeof entry !== 'object') continue
    if (typeof entry.path === 'string' && entry.path === target) continue
    const similarity = scriptSimilarity(entry.content, source)
    if (similarity > best.similarity) best = { similarity, entry }
  }

  if (best.entry !== undefined && best.similarity >= keep) {
    const pair = constantPair(best.entry.content, source)
    const percent = Math.round(best.similarity * 100)
    const delta = pair !== undefined ? `${pair.from} → ${pair.to}` : '只差常量'
    return {
      block: true,
      reason: 'twin',
      twin: best.entry.path,
      similarity: best.similarity,
      message: [
        `脚本配给门禁：\`${target}\` 和本次会话已经写的 \`${best.entry.path}\` 结构几乎一样（相似度 ${percent}%，${delta}）。`,
        '',
        '这不是「第二个脚本」，是同一个脚本复制了一份、只改了数字。正确写法是把数量做成参数：',
        `- 例如 \`generate(count = 100)\`，然后 \`--count 200\` 跑一次；`,
        '- 或者用一个配置数组循环所有取值，而不是每个取值各存一个文件。',
        '',
        `确实必须拆开（例如两份是给不同机器跑的静态产物），在首行加 \`${MERGE_MARKER} <理由>\` 即可放行。`,
      ].join('\n'),
    }
  }

  return { block: false, reason: 'ok', message: '' }
}

/**
 * 记一个「已经写成功」的脚本。只记脚本、跳过空内容；同一个路径覆盖为最新内容。
 *
 * @param {object} state
 * @param {{path?: unknown, content?: unknown}} input
 * @returns {object} 新 state
 */
export function noteScript(state, { path, content } = {}) {
  const current = state !== null && typeof state === 'object' && Array.isArray(state.entries) ? state : initialScriptRation()
  const target = typeof path === 'string' ? path : ''
  const source = typeof content === 'string' ? content : ''
  if (isScriptPath(target) !== true) return current
  const normalized = normalizeScriptSource(source)
  if (normalized === '') return current
  const entry = { path: target, content: source, normalized }
  const rest = current.entries.filter((item) => item === null || typeof item !== 'object' || item.path !== target)
  return { entries: [...rest, entry].slice(-MAX_ENTRIES) }
}
