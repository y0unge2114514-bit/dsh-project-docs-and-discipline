/**
 * 交付物契约（M8）：任务是要「能跑的代码」，就别只交一堆报告。
 *
 * 现场样本（用户 m09089 提供的弱模型日志）：让 agent 写一个「扫描 workspace
 * 引用并报告结果」的插件，它花了 800 秒用 Python 统计出 `report.html` + 4 个
 * CSV，全程没改过一行插件代码——5 个文件、0 个代码文件，看起来「有产出」，
 * 实际交付跑偏。这类错误没有任何报错，只能靠「产物类型分布」识别。
 *
 * 判定：一个 agent 本会话写了 >= MIN_FILES 个文件、且其中没有任何一个是代码
 * 文件 → 拦一次。代码文件一出现就永不再拦（写代码的任务天然有代码文件）。
 */

/** 这些后缀算「报告 / 数据 / 文档」类产物，不是代码。 */
const REPORT_EXTENSIONS = new Set([
  '.md', '.txt', '.csv', '.tsv', '.json', '.html', '.htm', '.svg', '.png', '.jpg', '.jpeg', '.pdf', '.xlsx', '.docx',
])

/** 这些后缀算代码 / 可执行交付物。 */
const CODE_EXTENSIONS = new Set([
  '.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.vue', '.svelte', '.py', '.go', '.rs', '.java', '.kt', '.rb', '.php',
  '.cs', '.c', '.cc', '.cpp', '.h', '.hpp', '.lua', '.sh', '.ps1', '.bash', '.sql', '.toml', '.yaml', '.yml',
])

const MIN_FILES = 5

function initialState() {
  return { files: 0, codeFiles: 0, reportFiles: 0, samples: [], warned: false }
}

function extensionOf(path) {
  const name = String(path ?? '').replace(/\\/g, '/')
  const base = name.slice(name.lastIndexOf('/') + 1)
  const dot = base.lastIndexOf('.')
  if (dot <= 0) return ''
  return base.slice(dot).toLowerCase()
}

/** 记录一次写文件（write / edit 的 path 参数）。非文件路径忽略。 */
function noteWrite(state, path) {
  const base = state !== null && typeof state === 'object' && Array.isArray(state.samples) ? state : initialState()
  const target = typeof path === 'string' ? path.trim() : ''
  if (target === '') return base
  const ext = extensionOf(target)
  if (ext === '') return base
  const isCode = CODE_EXTENSIONS.has(ext)
  const isReport = REPORT_EXTENSIONS.has(ext)
  if (!isCode && !isReport) return base
  return {
    files: base.files + 1,
    codeFiles: base.codeFiles + (isCode ? 1 : 0),
    reportFiles: base.reportFiles + (isReport && !isCode ? 1 : 0),
    samples: [...base.samples, target].slice(-8),
    warned: base.warned,
  }
}

/**
 * @returns {{block: boolean, files: number, reportFiles: number, codeFiles: number}}
 */
function deliverableVerdict(state, { minFiles } = {}) {
  const base = state !== null && typeof state === 'object' && Array.isArray(state.samples) ? state : initialState()
  const need = Number.isInteger(minFiles) && minFiles > 0 ? minFiles : MIN_FILES
  if (base.warned === true) return { block: false, files: base.files, reportFiles: base.reportFiles, codeFiles: base.codeFiles }
  if (base.codeFiles > 0) return { block: false, files: base.files, reportFiles: base.reportFiles, codeFiles: base.codeFiles }
  if (base.files < need) return { block: false, files: base.files, reportFiles: base.reportFiles, codeFiles: base.codeFiles }
  return { block: true, files: base.files, reportFiles: base.reportFiles, codeFiles: 0 }
}

function deliverableMessage(verdict, state) {
  const samples = state !== null && typeof state === 'object' && Array.isArray(state.samples) ? state.samples : []
  const lines = [
    '**本会话写了 ' + verdict.files + ' 个文件，全是报告 / 数据 / 文档，没有一个是代码文件。**',
    '',
  ]
  if (samples.length > 0) {
    lines.push('写过的文件：' + samples.map((p) => '`' + p + '`').join('、'))
    lines.push('')
  }
  lines.push(
    '如果这一轮的任务是写代码 / 改插件，交付物已经跑偏了——报告不等于实现。' +
      '先确认用户要的是「能跑的代码」还是「一份报告」：要代码就回去改源文件并跑测试，要报告就说明这是有意的产物。',
  )
  return lines.join('\n')
}

function normalizeDeliverableConfig(config) {
  const raw = config !== null && typeof config === 'object' ? config : {}
  const min = Number.isInteger(raw.deliverableMinFiles) && raw.deliverableMinFiles > 0 ? raw.deliverableMinFiles : MIN_FILES
  return { enabled: raw.deliverableContract !== false, minFiles: min }
}

export {
  initialState,
  extensionOf,
  noteWrite,
  deliverableVerdict,
  deliverableMessage,
  normalizeDeliverableConfig,
  MIN_FILES,
}
