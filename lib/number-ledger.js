/**
 * 数字断言台账（M9）：交付物里写的数字，只能是命令实测出来的那个。
 *
 * 现场样本（用户 m09089）：agent 实测「357 页」，但报告里写「189 页」并要求
 * 「确认 189 页」，用户直接点破「你明明测的是 357 页，哪来的 189 页」。
 * 这类编造没有任何报错，`verify_deliverable` 的形状检查也抓不到（它只看有没有
 * 「HTTP/1.1 200」这类响应行）。
 *
 * 机制：本会话的命令输出里出现过 `N 页 / N 条记录 / N MB` 这类「数字+单位」，
 * 就记进台账（同单位取最后一次 = 最新实测值）；此后往文档类文件里写同一个
 * 单位、但数值对不上（且量级足够大，避免「3 条建议」这种噪音），拒一次并
 * 列出「你写 X / 实测 Y」。
 */

/** 长单位在前，保证「条记录」先于「条」匹配。 */
const COUNT_UNITS = ['条记录', '个文件', '条', '行', '页']
const SIZE_UNITS = ['MB', 'GB', 'KB', 'B']
const ALL_UNITS = [...COUNT_UNITS, ...SIZE_UNITS]
/** 数量类单位低于这个值不比较，避免「3 条建议」误伤。 */
const MIN_COUNT = 30

const UNIT_GROUP = '(' + ALL_UNITS.map((u) => u.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|') + ')'
const CLAIM_RE = new RegExp('(\\d[\\d,]*(?:\\.\\d+)?)\\s*' + UNIT_GROUP, 'g')

const DOC_EXTENSIONS = new Set(['.md', '.markdown', '.txt', '.html', '.htm', '.json', '.csv'])

function initialState() {
  return { seen: {} }
}

function toNumber(raw) {
  const cleaned = String(raw ?? '').replace(/,/g, '')
  const value = Number(cleaned)
  return Number.isFinite(value) ? value : null
}

/** 抽出一段文本里所有「数字+单位」断言。 */
function scanNumbers(text) {
  const source = String(text ?? '')
  const out = []
  CLAIM_RE.lastIndex = 0
  let match
  while ((match = CLAIM_RE.exec(source)) !== null) {
    const value = toNumber(match[1])
    if (value === null) continue
    out.push({ value, unit: match[2], raw: match[0].trim() })
  }
  return out
}

function isComparable(claim) {
  if (SIZE_UNITS.includes(claim.unit)) return true
  return claim.value >= MIN_COUNT
}

function sameNumber(a, b) {
  if (a === b) return true
  const scale = Math.max(Math.abs(a), Math.abs(b), 1)
  return Math.abs(a - b) / scale < 0.001
}

/**
 * 观测一条命令输出，把「数字+单位」记进台账（同单位覆盖为最新值）。
 * @returns 新状态（无变化时返回原对象）
 */
function observeNumbers(state, { text } = {}) {
  const base = state !== null && typeof state === 'object' && state.seen !== undefined && state.seen !== null ? state : initialState()
  const claims = scanNumbers(text)
  if (claims.length === 0) return base
  const seen = { ...base.seen }
  let changed = false
  for (const claim of claims) {
    if (!isComparable(claim)) continue
    const previous = seen[claim.unit]
    if (previous === undefined || !sameNumber(previous.value, claim.value)) {
      seen[claim.unit] = { value: claim.value, raw: claim.raw }
      changed = true
    }
  }
  if (!changed) return base
  return { seen }
}

/**
 * 判定一段准备写入文档的文本是否与本会话实测值冲突。
 * @returns {{block: boolean, mismatches: Array<{unit: string, written: string, measured: string}>}}
 */
function numberVerdict(state, { text } = {}) {
  if (state === null || typeof state !== 'object' || state.seen === undefined || state.seen === null) {
    return { block: false, mismatches: [] }
  }
  const claims = scanNumbers(text)
  const mismatches = []
  const seenKey = new Set()
  for (const claim of claims) {
    if (!isComparable(claim)) continue
    const measured = state.seen[claim.unit]
    if (measured === undefined) continue
    if (sameNumber(measured.value, claim.value)) continue
    const key = claim.unit + '|' + claim.raw + '|' + measured.raw
    if (seenKey.has(key)) continue
    seenKey.add(key)
    mismatches.push({ unit: claim.unit, written: claim.raw, measured: measured.raw })
  }
  return { block: mismatches.length > 0, mismatches }
}

function numberMessage(mismatches) {
  const lines = ['**文档里写的数字和本会话命令实测的数字对不上。**', '']
  for (const item of mismatches.slice(0, 6)) {
    lines.push('- 你写：' + item.written + '　｜　命令输出：' + item.measured)
  }
  lines.push('')
  lines.push('要么重跑那条命令确认真值，要么把文档改成实测值。不要把猜的、记错的数字写进交付物。')
  return lines.join('\n')
}

function isDocPath(path) {
  const name = String(path ?? '').replace(/\\/g, '/')
  const base = name.slice(name.lastIndexOf('/') + 1)
  const dot = base.lastIndexOf('.')
  if (dot <= 0) return false
  return DOC_EXTENSIONS.has(base.slice(dot).toLowerCase())
}

function normalizeNumberConfig(config) {
  const raw = config !== null && typeof config === 'object' ? config : {}
  return { enabled: raw.numberLedger !== false }
}

export {
  initialState,
  scanNumbers,
  observeNumbers,
  numberVerdict,
  numberMessage,
  isDocPath,
  normalizeNumberConfig,
  MIN_COUNT,
}
