/**
 * Proof-of-verification policy (pure functions, no Cordis, no I/O).
 *
 * The failure this targets: a model says "已修复 / 已完成 / 已就绪" without ever
 * having sent a real request, listed the real output directory, or shown that
 * the deployed copy matches what it edited. The Host half uses these helpers to
 * decide whether a turn may close with a completion claim.
 *
 * Three evidence dimensions (each claim may require a subset):
 *   request  客户端视角：真实请求的原始输出（curl -i 的状态行、ETag、字节数…）
 *   file     物理文件：解包/部署后的目录与关键文件真实大小（不是只有一个 zip）
 *   env      环境一致：目标执行环境的 md5 / 时间戳与本地一致
 *
 * @module @local/dsh-project-docs/evidence-policy
 */

/** Words a model uses to declare work finished. Ordered by specificity. */
const CLAIM_PATTERNS = [
  { kind: 'fixed', label: '已修复', pattern: /已(?:经)?(?:修复|修好|修正|解决|搞定)|修好了|修复完成/g },
  { kind: 'done', label: '已完成', pattern: /已(?:经)?(?:完成|做完|实现|上线|发布|部署完成)|完成了|做完了/g },
  { kind: 'ready', label: '已就绪', pattern: /已(?:经)?(?:就绪|可用|生效|准备好)|可以(?:交付|使用|上线)了/g },
]

/**
 * Lines that talk about the claim instead of making one: negations, plans,
 * questions, and the discipline text itself. A UI label or a quoted rule must
 * never trip the gate.
 */
const NON_ASSERTION = [
  /(?:未|没有|还没|不再|尚未|不会|不能|无法|别|不要|禁止|避免)\s*(?:已)?(?:修复|完成|解决|就绪|生效|实现|上线|发布)/,
  /(?:待|尚未|尚未曾|计划|准备|将要|下一步|稍后|随后|即将)\s*(?:去)?(?:修复|完成|实现|上线|发布)/,
  /\?\s*$|？\s*$/,
  /^[#>*-]?\s*(?:例|例如|比如|如|格式|提示|原文|示例)[:：]/,
  /`[^`]*`/,
  /「[^」]*」/,
  /“[^”]*”/,
  /"[^"]*"/,
]

/**
 * Markers that make a raw text block count as request-side evidence. The list is
 * deliberately concrete: HTTP status lines, response headers, byte counts.
 */
const REQUEST_MARKERS = [
  /HTTP\/\d(?:\.\d)?\s+\d{3}/,
  /^\s*<\s*HTTP\/\d/m,
  /ETag\s*:|etag\s*:/,
  /content-length\s*:|Content-Length\s*:/,
  /last-modified\s*:|Last-Modified\s*:/,
  /\b(?:curl|wget)\s+-/,
  /\b(?:状态码|status(?:Code|_code)?)\s*[:=]\s*\d{3}\b/i,
  /\b\d{3}\s+(?:OK|Not Found|Forbidden|Internal Server Error|Moved Permanently|Unauthorized|Bad Gateway|Service Unavailable)\b/,
  /\b(?:下载|downloaded|received|接收)\b[^\n]{0,20}\b\d+(?:\.\d+)?\s*(?:B|KB|KiB|MB|MiB|GB)\b/i,
]

/** Markers for physical-file evidence: a real directory listing or size. */
const FILE_MARKERS = [
  /\b(?:drwx|drwxr-xr-x|-rw-r--r--|-rwxr-xr-x)\b/,
  /(?:^|\s)(?:\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}|[A-Z][a-z]{2}\s+\d{1,2}\s+\d{2}:\d{2})/,
  /\b(?:总计|total)\s+\d+\b/,
  /\.(?:zip|jar|exe|dll|so|apk|tar|gz|7z|js|css|html|json|bin|pak|jar|dat|pdf|png|jpe?g|webp|gif|mp4|webm|md|txt)\b[^\n]{0,40}?\d+(?:\.\d+)?\s*(?:B|KB|KiB|MB|MiB|GB|bytes?)/i,
  /(?:文件数|目录数|条目数|file count|entries)\s*[:=]\s*\d+/i,
  /(?:^|\n)\s*(?:[A-Za-z]:\\|\/)[^\n]{0,80}\n/,
]

/** Markers for environment-consistency evidence: hashes and timestamps. */
const ENV_MARKERS = [
  /\b(?:md5|sha1|sha256|sha-256|hash)\b[^\n]{0,40}[:=]\s*[0-9a-f]{8,}/i,
  /\b[0-9a-f]{32}\b/,
  /\b[0-9a-f]{64}\b/,
  /(?:\b|^)(?:remote|远端|目标|服务器|vps|vps:)[^\n]{0,30}\b[0-9a-f]{8,}\b/i,
  /(?:一致|相同|匹配|一致通过|matches?|consistent)/i,
  /\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/,
]

/** Markers for render evidence: the rendered artifact actually exists. */
const RENDER_MARKERS = [
  /渲染(?:产物|输出|完成|结果|图|后|成片)?/,
  /\brender(?:ed|ing|s)?\b/i,
  /抽帧|截图|预览图|成片|still\s*frame/i,
  /\.(?:png|jpe?g|webp|gif|mp4|webm)\b[^\n]{0,40}?\d+(?:\.\d+)?\s*(?:B|KB|KiB|MB|MiB|GB|bytes?)/i,
]

/** Markers for the same-size comparison a deck/pptx must show. */
const SAME_SIZE_MARKERS = [
  /同尺寸|等尺寸|尺寸一致|尺寸相同|尺寸对照|对照.{0,8}尺寸/,
  /same[- ]?size|same\s+dimensions?/i,
  /\b\d{2,4}\s*[×xX]\s*\d{2,4}\b[^\n]{0,30}(?:与|和|vs\.?|against)[^\n]{0,20}\b\d{2,4}\s*[×xX]\s*\d{2,4}\b/,
]

/**
 * Delivery type → required evidence dimensions. A deck/pptx is only accepted
 * when the rendered artifact exists and is compared at the same size; plain
 * documents/images just need the real file.
 */
const DELIVERABLE_DIMENSIONS = {
  deck: ['file', 'render'],
  pptx: ['file', 'render'],
  slides: ['file', 'render'],
  presentation: ['file', 'render'],
  doc: ['file'],
  document: ['file'],
  markdown: ['file'],
  image: ['file'],
  poster: ['file'],
  website: ['request', 'file', 'env'],
  site: ['request', 'file', 'env'],
  web: ['request', 'file', 'env'],
  app: ['request', 'file', 'env'],
}

const SAME_SIZE_TYPES = new Set(['deck', 'pptx', 'slides', 'presentation'])

/** Required evidence dimensions for one delivery type (unknown → default three). */
export function requiredDimensions(type) {
  const key = typeof type === 'string' ? type.trim().toLowerCase() : ''
  return [...(DELIVERABLE_DIMENSIONS[key] ?? ['request', 'file', 'env'])]
}

/** True when this delivery type must also show a same-size comparison. */
export function sameSizeRequired(type) {
  const key = typeof type === 'string' ? type.trim().toLowerCase() : ''
  return SAME_SIZE_TYPES.has(key)
}

/** True when the evidence mentions a same-size comparison between rendered and source. */
export function hasSameSizeComparison(text) {
  const source = typeof text === 'string' ? text : ''
  return SAME_SIZE_MARKERS.some((pattern) => pattern.test(source))
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * Split text into candidate assertion lines, dropping fenced code blocks (they
 * are quoted output, not claims) and lines that only talk about the claim.
 *
 * @param {string} text
 * @returns {{ kind: string, label: string, line: string }[]}
 */
export function findClaims(text) {
  const source = typeof text === 'string' ? text : ''
  if (source.trim() === '') return []
  const kept = []
  let inFence = false
  for (const line of source.split(/\r?\n/)) {
    if (/^\s*(?:```|~~~)/.test(line)) {
      inFence = !inFence
      continue
    }
    if (inFence) continue
    if (NON_ASSERTION.some((pattern) => pattern.test(line))) continue
    kept.push(line)
  }
  const found = []
  for (const line of kept) {
    for (const group of CLAIM_PATTERNS) {
      const match = group.pattern.exec(line)
      group.pattern.lastIndex = 0
      if (match !== null) {
        found.push({ kind: group.kind, label: group.label, line: line.trim().slice(0, 160) })
      }
    }
  }
  return found
}

/** True when the assistant text carries any completion claim. */
export function hasClaim(text) {
  return findClaims(text).length > 0
}

/**
 * Which evidence dimensions a raw text block can satisfy.
 *
 * @param {string} text
 * @returns {{ request: boolean, file: boolean, env: boolean, render: boolean }}
 */
export function classifyEvidence(text) {
  const source = typeof text === 'string' ? text : ''
  return {
    request: REQUEST_MARKERS.some((pattern) => pattern.test(source)),
    file: FILE_MARKERS.some((pattern) => pattern.test(source)),
    env: ENV_MARKERS.some((pattern) => pattern.test(source)),
    render: RENDER_MARKERS.some((pattern) => pattern.test(source)),
  }
}

const DIMENSION_LABELS = {
  request: '客户端视角（真实请求原始输出：状态行 / ETag / Content-Length / 实际下载字节数）',
  file: '物理文件（解包或部署后的目录与关键文件真实大小，不能只给 zip 大小）',
  env: '环境一致（目标环境与本地同 md5 / 同时间戳，证明部署确实到达）',
  render: '渲染产物（成片 / 预览图 / 抽帧真实存在，能打开且尺寸可读）',
  'same-size': '同尺寸对照（渲染产物与源稿同尺寸 / 同像素的对照说明）',
}

/**
 * Decide whether the collected evidence is enough.
 *
 * @param {object} input
 * @param {string} [input.text]     free-text evidence blob (usually tool output)
 * @param {Record<string, boolean>} [input.provided] explicit per-dimension flags
 * @param {string[]} [input.required] dimensions the caller must prove
 * @param {string[]} [input.distilled] human-readable digests of each evidence block
 * @returns {{ satisfied: boolean, missing: string[], dimensions: Record<string, boolean> }}
 */
export function evidenceVerdict(input = {}) {
  const type = typeof input.deliverableType === 'string' ? input.deliverableType : ''
  const required = Array.isArray(input.required) && input.required.length > 0 ? [...input.required] : requiredDimensions(type)
  const fromText = classifyEvidence(input.text)
  const provided = input.provided !== null && typeof input.provided === 'object' ? input.provided : {}
  const dimensions = {
    request: fromText.request || provided.request === true,
    file: fromText.file || provided.file === true,
    env: fromText.env || provided.env === true,
    render: fromText.render || provided.render === true,
  }
  const sameSize = provided['same-size'] === true || hasSameSizeComparison(input.text)
  const missing = []
  for (const key of required) {
    if (key === 'same-size') {
      if (!sameSize) missing.push(key)
      continue
    }
    if (dimensions[key] !== true) missing.push(key)
  }
  if (sameSizeRequired(type) && !missing.includes('same-size') && !sameSize) missing.push('same-size')
  return { satisfied: missing.length === 0, missing, dimensions }
}

/**
 * Per-dimension "how to fix" template: what command to run and what raw output
 * proves it. 0.8.1 — a refusal that only lists the dimension name leaves the
 * agent to guess what evidence looks like, so it loops on the same failure.
 *
 * @param {string} key dimension name
 * @param {{ projectId?: string }} [options]
 * @returns {string}
 */
export function evidenceFixTemplate(key, { projectId = '' } = {}) {
  const project = projectId === '' ? '<project-id>' : projectId
  switch (key) {
    case 'request':
      return '补法：发一次真实请求并贴原始响应——`curl -i http://<host>/<path>` 的状态行、ETag、Content-Length 与实际字节数（不要只写「接口正常」）。'
    case 'file':
      return '补法：列出部署/解包后的真实目录与关键文件大小——`ls -l <dir>` 或 PowerShell `Get-ChildItem <dir> | Select Name,Length`，贴出文件清单（不能只报 zip 大小）。'
    case 'env':
      return '补法：给本地与目标环境的同一文件算 md5 并对照——`md5sum <file>` / `Get-FileHash <file> -Algorithm MD5`，贴出两边哈希与时间戳，证明部署真的到达。'
    case 'render':
      return '补法：打开渲染产物确认它真实存在且可读——贴出成片/预览图/抽帧的文件路径、字节数与尺寸（例如 `float64.png 1920×1080 480 KB`），有图就附抽帧。'
    case 'same-size':
      return '补法：给出渲染产物与源稿的同尺寸对照——写清两边像素尺寸并说明一致（例如 `1920×1080 与源稿 1920×1080 同尺寸`）。'
    default:
      return `补法：提供「${key}」维度的真实原始输出（命令 + 输出），项目 ${project} 的交付证据不能用推测代替。`
  }
}

/**
 * Complete refusal for verify_deliverable: per-item digest, per-item fix
 * template, and one copy-pasteable call with the project filled in.
 *
 * @param {string[]} missing
 * @param {{ projectId?: string, claimKind?: string }} [options]
 * @returns {string}
 */
export function missingEvidenceMessage(missing, { projectId = '', claimKind = '' } = {}) {
  const where = projectId === '' ? '' : `（项目 ${projectId}）`
  const label = claimKind === '' ? '' : `你刚写了「${claimKind}」。`
  const keys = Array.isArray(missing) ? missing : []
  const list = keys
    .map((key) => `- ${DIMENSION_LABELS[key] ?? key}\n  ${evidenceFixTemplate(key, { projectId })}`)
    .join('\n')
  const project = projectId === '' ? '<project-id>' : projectId
  const example =
    '```json\n' +
    'project_docs_write({\n' +
    '  action: "verify_deliverable",\n' +
    `  project: "${project}",\n` +
    '  summary: "<一句话结论>",\n' +
    '  evidence: `curl -i ...\nHTTP/1.1 200 OK\n...`\n' +
    '})\n' +
    '```'
  return (
    `${label}未检测到物理端到端验证证据${where}。请执行真实请求并提供数据后再汇报，仍缺：\n${list}\n\n` +
    '收尾做法：把真实命令的原始输出贴进证据（例如 `curl -i` 的响应行、`ls -l` / `Get-ChildItem` 的目录与文件大小、远端与本地 md5 对照），' +
    '再调用 project_docs → verify_deliverable 登记；没有真实证据就把结论改写成「未实测」，不要写「已完成」。\n\n' +
    `可直接复制的调用：\n${example}`
  )
}

/**
 * Refusal used when verify_deliverable is called and the verdict is not
 * satisfied: verdict-driven wrapper around missingEvidenceMessage (0.8.1).
 *
 * @param {{ satisfied?: boolean, missing?: string[] }} verdict
 * @param {{ projectId?: string, claimKind?: string, deliverableType?: string }} [options]
 * @returns {string}
 */
export function verifyFailureMessage(verdict = {}, { projectId = '', claimKind = '', deliverableType = '' } = {}) {
  const missing = Array.isArray(verdict.missing) ? verdict.missing : []
  const typeLine = deliverableType === '' ? '' : `（交付类型：${deliverableType}，所需维度见 DELIVERABLE_DIMENSIONS）\n`
  const header = `verify_deliverable 未通过：证据仍缺 ${missing.join('、') || '（未知）'}。\n${typeLine}`
  const body = missingEvidenceMessage(missing, { projectId, claimKind })
  return `${header}${body}`
}

/** Short digest so the evidence store stays small. */
export function digestEvidence(text, max = 400) {
  const source = String(text ?? '')
    .split(/\r?\n/)
    .map((line) => line.trimEnd())
    .filter((line) => line.trim() !== '')
  const joined = source.join('\n')
  if (joined.length <= max) return joined
  return `${joined.slice(0, max - 1)}…`
}

/** Extract the plain text of one assistant message's content blocks. */
export function assistantText(message) {
  if (message === null || message === undefined) return ''
  const blocks = Array.isArray(message.content) ? message.content : []
  const parts = []
  for (const block of blocks) {
    if (block === null || typeof block !== 'object') continue
    if (block.type === 'text' && typeof block.text === 'string') parts.push(block.text)
  }
  return parts.join('\n')
}

/** Strip markdown emphasis so `**已完成**` still matches the claim patterns. */
export function normalizeForClaim(text) {
  return String(text ?? '').replace(/[*_`]{1,3}/g, '')
}

export {
  CLAIM_PATTERNS,
  DIMENSION_LABELS,
  REQUEST_MARKERS,
  FILE_MARKERS,
  ENV_MARKERS,
  RENDER_MARKERS,
  SAME_SIZE_MARKERS,
  DELIVERABLE_DIMENSIONS,
  escapeRegExp,
}
