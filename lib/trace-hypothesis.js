/**
 * 假设登记（M4）：trace_report 不能当免费续命符。
 *
 * 原先的断路器有一个结构性漏洞：`tryClear()` 一成功就把 `failures` 清空并
 * `traceSubmitted: true`，等于每次 trace_report 都重新拿到「两次配额」。一个
 * 会换措辞的模型只要每轮换个说法提交一次「追踪」，断路器就永远够不到第二次。
 *
 * 这里把「假设」当成有身份的东西：从 trace 文本里抽出「文件:行号」和结论句，
 * 归一化后取指纹。同一条假设第二次提交一律拒绝，并把历史假设原样回传，逼它
 * 要么说出与之前**实质不同**的机制，要么承认自己还在同一处。
 *
 * @module @local/dsh-project-docs/trace-hypothesis
 */

/** 最多记住多少条历史假设。 */
export const HISTORY_LIMIT = 8

const FILE_LINE = /([A-Za-z0-9_\-./\\]+\.(?:cs|cjs|mjs|js|jsx|ts|tsx|py|java|kt|go|rs|php|rb|cshtml|lua|sh|ps1|vue|svelte|html)):(\d+)/i

/** 稳定的小哈希（FNV-1a → base36）。 */
export function digest(value) {
  const source = String(value ?? '')
  let hash = 0x811c9dc5
  for (let index = 0; index < source.length; index += 1) {
    hash ^= source.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash.toString(36)
}

/**
 * 把一段 trace 文本压成一条「假设」。
 *
 * 只保留「在哪个文件的哪一行」+「去标点去空格后的结论」，所以同一处机制的
 * 两种措辞会落到同一枚指纹上；而换到另一处代码，指纹必然不同。
 *
 * @param {string} text
 * @returns {{ fileLine: string, statement: string, key: string }}
 */
export function hypothesisOf(text) {
  const source = String(text ?? '')
  const match = FILE_LINE.exec(source)
  const fileLine = match === null ? '' : `${match[1]}:${match[2]}`
  const rest = source.replace(FILE_LINE, ' ')
  const statement = rest
    .replace(/[\s，,。.;；:：、'"`()（）[\]【】{}~!?！？<>《》|/\\-]+/g, ' ')
    .trim()
    .toLowerCase()
    .slice(0, 120)
  return { fileLine, statement, key: digest(`${fileLine}|${statement}`) }
}

/**
 * 登记一条新假设；重复则拒绝。
 *
 * @param {Array<object>} history
 * @param {{fileLine: string, statement: string, key: string}} hypothesis
 * @param {string} [at]
 * @returns {{ ok: boolean, duplicate?: object, history: Array<object> }}
 */
export function registerHypothesis(history, hypothesis, at = new Date().toISOString()) {
  const seen = Array.isArray(history)
    ? history.filter((entry) => entry !== null && typeof entry === 'object').slice(-HISTORY_LIMIT)
    : []
  const duplicate = seen.find(
    (entry) =>
      entry.key === hypothesis.key ||
      (entry.fileLine !== '' &&
        entry.fileLine === hypothesis.fileLine &&
        entry.statement !== '' &&
        entry.statement === hypothesis.statement),
  )
  if (duplicate !== undefined) return { ok: false, duplicate, history: seen }
  return {
    ok: true,
    history: [...seen, { ...hypothesis, at }].slice(-HISTORY_LIMIT),
  }
}

/** 拒绝时告诉模型：这条假设你已经提过了。 */
export function duplicateMessage(duplicate = {}, history = []) {
  const where = typeof duplicate.fileLine === 'string' && duplicate.fileLine !== '' ? duplicate.fileLine : '（未给出文件:行号）'
  const when = typeof duplicate.at === 'string' && duplicate.at !== '' ? duplicate.at : '更早'
  const list = history
    .map((entry, index) => {
      const at = typeof entry.fileLine === 'string' && entry.fileLine !== '' ? entry.fileLine : '（无位置）'
      const statement = String(entry.statement ?? '').slice(0, 80)
      return `${index + 1}. ${at} —— ${statement}`
    })
    .join('\n')
  return (
    `**trace_report 被拒绝：这条假设你已经提交过（${where}，${when}）。**\n\n` +
    '断路器不会因为换措辞就重置。要么给出**另一处**消费端代码的「文件:行号」，' +
    '要么承认你还在同一处，并说明为什么上一轮的结论是错的。\n\n' +
    `本任务已登记的假设：\n${list === '' ? '（无）' : list}`
  )
}
