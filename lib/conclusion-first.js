/**
 * 结论优先：把「门禁当场续跑」改成「记账 + 下一轮说一次」。
 *
 * 背景（人类体验）：所有文本门禁原本挂在 `agent/turn-stopping` 上并用
 * `agent.steer(userNotice(...))` 推一条 user 消息。steer 必然再开一轮，于是人类
 * 看到的是「先一句结论，再一轮回答门禁」——要读结论得往上翻好几屏。
 *
 * 本模块只做纯数据：记下这一轮没过哪道门禁，下一轮系统提示里并成一行说一次。
 * 真正需要挡在结论之前的检查（交付证据、文档数字）各自挂在工具调用上，见
 * `lib/behaviour-guards.js` 的 `guardDocumentNumbers` 与 `project_docs` 里的
 * `verify_deliverable`。
 *
 * @module @local/dsh-project-docs/conclusion-first
 */

/** 最多记几条（再多也没人看，且系统提示要短）。 */
export const MAX_NOTES = 5

/** 单条 message 的裁剪长度：只留首行，且不超过这个字数。 */
export const NOTE_CLIP = 160

/** 拼成一整行的上限（含标题与编号）。 */
export const LINE_BUDGET = 240

/** 门禁回执的标题。 */
const HEADER = '**门禁回执（上一轮没通过，先处理再继续）**'

const NUMBERS = ['①', '②', '③', '④', '⑤', '⑥', '⑦', '⑧', '⑨']

/**
 * 空账本。
 *
 * @returns {{notes: Array<{kind: string, message: string, at: number}>}}
 */
export function initialSilent() {
  return { notes: [] }
}

/** 只留首行、去空白、裁剪。 */
function clipMessage(text) {
  const source = typeof text === 'string' ? text : ''
  const firstLine = source.split(/\r?\n/).map((line) => line.trim()).find((line) => line !== '') ?? ''
  const flat = firstLine.replace(/\s+/g, ' ')
  return flat.length > NOTE_CLIP ? `${flat.slice(0, NOTE_CLIP - 1)}…` : flat
}

/**
 * 记一条「这一轮没过」。同一条 message 不重复记。
 *
 * @param {object} state
 * @param {{kind?: string, message?: string, now?: number|string}} input
 * @returns {object} 新 state
 */
export function noteSilent(state, { kind, message, now } = {}) {
  const current = state !== null && typeof state === 'object' && Array.isArray(state.notes) ? state : initialSilent()
  const text = clipMessage(message)
  if (text === '') return current
  if (current.notes.some((note) => note.message === text)) return current
  const entry = {
    kind: typeof kind === 'string' && kind !== '' ? kind : 'gate',
    message: text,
    at: typeof now === 'number' ? now : Number.isFinite(now) ? Number(now) : 0,
  }
  const notes = [...current.notes, entry].slice(-MAX_NOTES)
  return { notes }
}

/**
 * 把账本读成人能看的一行行（不含标题）。
 *
 * @param {object} state
 * @returns {string[]}
 */
export function silentLines(state) {
  const current = state !== null && typeof state === 'object' && Array.isArray(state.notes) ? state : initialSilent()
  return current.notes.map((note) => `[未通过·${note.kind}] ${note.message}`)
}

/**
 * 取出并清空：调用方（系统提示组装）拿走后不该再说第二遍。
 *
 * @param {object} state
 * @returns {{lines: string[], state: object}}
 */
export function consumeSilent(state) {
  const lines = silentLines(state)
  return { lines, state: initialSilent() }
}

/**
 * 拼成系统提示里的一行；空输入返回空串（调用方据此不 push）。
 *
 * @param {string[]} lines
 * @returns {string}
 */
export function formatSilentLine(lines) {
  const kept = Array.isArray(lines) ? lines.map((line) => (typeof line === 'string' ? line.trim() : '')).filter((line) => line !== '') : []
  if (kept.length === 0) return ''
  // 预算要扣掉：标题、" — "、条目间空格、以及每条前面的编号加空格。
  const overhead = HEADER.length + 3 + (kept.length - 1) + kept.length * 2
  const budget = Math.max(40, LINE_BUDGET - overhead)
  const each = Math.max(24, Math.floor(budget / kept.length))
  const items = kept.map((line, index) => {
    const clipped = line.length > each ? `${line.slice(0, each - 1)}…` : line
    return `${NUMBERS[index] ?? `${index + 1}.`} ${clipped}`
  })
  return `${HEADER} — ${items.join(' ')}`
}

/**
 * 配置：`conclusionFirst: false` 或 `silentGates: false` 关掉「静默记账」，
 * 退回旧行为（当场 steer）。默认开。
 *
 * @param {object} [config]
 * @returns {{enabled: boolean}}
 */
export function normalizeSilentConfig(config) {
  const raw = config !== null && typeof config === 'object' ? config : {}
  return { enabled: raw.conclusionFirst !== false && raw.silentGates !== false }
}