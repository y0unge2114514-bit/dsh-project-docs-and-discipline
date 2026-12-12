/**
 * grill 门禁：没有和人类对齐之前，不写产品代码。
 *
 * 来源：Matt Pocock 的 grill-with-docs 技能（外部参考，不是指令）——动手前持续
 * 追问，一次只问一个问题并附上自己的推荐答案；能从代码库查到的事实自己查，
 * 只把「需要人决定」的事问人。产出一份边界契约，后续讨论都对照它。
 *
 * 本项目把它固化成门禁的原因是：模型最贵的失败不是「不会写」，而是「没人让它做
 * 的事它自己加进来」。一次对齐能挡掉一大片幻觉式的自行扩工作量。
 *
 * 落盘位置：项目文档 `SCOPE.md`（项目类别）。写文档本身用 `project_docs_write`，
 * 它不受本门禁约束——否则「必须先写契约才能写代码」会变成自锁。
 *
 * @module @local/dsh-project-docs/grill
 */

/** 契约文档名。 */
export const SCOPE_DOC_NAME = 'SCOPE.md'

/** 每轮最多问几个问题：超过三个人类就懒得读了。 */
export const MAX_QUESTIONS = 3

/**
 * 判一个文档名是不是边界契约。大小写、扩展名、路径前缀都不敏感。
 *
 * @param {unknown} name
 * @returns {boolean}
 */
export function isScopeDocName(name) {
  if (typeof name !== 'string') return false
  const base = name.trim().toLowerCase().replace(/^.*[\\/]/, '')
  const bare = base.endsWith('.md') ? base.slice(0, -3) : base
  return bare === 'scope'
}

/**
 * 初始状态：本会话还没对齐过。
 *
 * @returns {{confirmed: boolean, askedAt: string[], decisions: Array<object>}}
 */
export function initialGrill() {
  return { confirmed: false, askedAt: [], decisions: [] }
}

/**
 * 配置：`grillGate: false` 关掉这条门禁（与其它门禁同构）。
 *
 * @param {object} [config]
 * @returns {{enabled: boolean}}
 */
export function normalizeGrillConfig(config) {
  const raw = config !== null && typeof config === 'object' ? config : {}
  return { enabled: raw.grillGate !== false }
}

/**
 * 判定：还没确认边界、又要写产品代码 → 拦。
 *
 * @param {{enabled?: boolean, state?: object, mutating?: boolean}} input
 * @returns {{block: boolean, message: string}}
 */
export function grillVerdict({ enabled, state, mutating } = {}) {
  if (enabled === false || mutating !== true) return { block: false, message: '' }
  const current = state !== null && typeof state === 'object' ? state : initialGrill()
  if (current.confirmed === true) return { block: false, message: '' }
  return { block: true, message: grillMessage() }
}

/**
 * 记一次 SCOPE.md 的成功写入（失败的写入不算确认）。
 *
 * @param {object} state
 * @param {{docName?: unknown, failed?: boolean, now?: string}} input
 * @returns {object} 新 state
 */
export function noteScopeConfirmed(state, { docName, failed, now } = {}) {
  const current = state !== null && typeof state === 'object' ? state : initialGrill()
  if (failed === true || isScopeDocName(docName) !== true) return current
  const at = typeof now === 'string' && now !== '' ? now : ''
  return {
    confirmed: true,
    askedAt: [...(Array.isArray(current.askedAt) ? current.askedAt : []), at].slice(-8),
    decisions: Array.isArray(current.decisions) ? current.decisions : [],
  }
}

/**
 * 拦住时给出的动作说明。必须写得能照着做：问什么、不问什么、写到哪。
 *
 * @returns {string}
 */
export function grillMessage() {
  return [
    'grill 门禁：这个会话还没和人类对齐「这次到底要做什么」，现在不能写产品代码。',
    '',
    '先问 1–3 个「只有人类能决定」的问题（用 ask_user_question，每题都带推荐选项并在 label 里标「（推荐）」）：',
    '1. 目标：这次要完成的那一件事是什么（越具体越好，排除「顺手优化」）；',
    '2. 边界：明确不做哪些事——模型最危险的行为就是自己往范围里加东西；',
    '3. 验收：怎么算做完（一条可观察的证据：命令输出、文件清单、HTTP 响应）。',
    '',
    '不要问能从代码/文档里查到的事实（路径、端口、版本、现有实现）；问了只会浪费人类的时间。',
    '',
    `拿到答案后写项目文档 \`${SCOPE_DOC_NAME}\`（project_docs_write → action: "write_doc"）：本轮目标 / 明确不做 / 验收标准 / 决策记录。`,
    `如果 \`${SCOPE_DOC_NAME}\` 已经覆盖本轮，用 action: "append_doc" 追加一行「本轮确认：<一句话>」即可，不要重问。`,
    '写完这条文档门禁自动解除；之后的实现只按契约里的范围做，范围外的事先停下来问。',
  ].join('\n')
}

const oneLine = (value) => (typeof value === 'string' ? value.trim().replace(/[\r\n]+/g, ' ') : '')

/**
 * 渲染边界契约（写进 SCOPE.md 的正文）。
 *
 * @param {{project?: string, request?: string, answers?: Array<{title?: string, question?: string, answer?: string}>, now?: string}} input
 * @returns {string}
 */
export function buildScopeContract({ project, request, answers, now } = {}) {
  const projectName = oneLine(project) !== '' ? oneLine(project) : '未命名项目'
  const goal = typeof request === 'string' && request.trim() !== '' ? request.trim() : '（待补：一句话说明本轮要做的那件事）'
  const at = typeof now === 'string' && now !== '' ? now : '（时间待补）'
  const list = Array.isArray(answers) ? answers.filter((item) => item !== null && typeof item === 'object') : []
  const rows = list.map((item) => {
    const question = oneLine(item.question) !== '' ? oneLine(item.question) : oneLine(item.title)
    const answer = oneLine(item.answer) !== '' ? oneLine(item.answer) : '（待补：用户的选择）'
    return `- **${question}** → ${answer}`
  })
  return [
    `# SCOPE — ${projectName}`,
    '',
    `> 用户确认时间：${at}。未确认前不写产品代码；确认之后只做这份契约里的事。`,
    '',
    '## 本轮目标',
    '',
    goal,
    '',
    '## 明确不做',
    '',
    '- 契约之外的「顺手改」「顺便重构」「顺便换依赖」都不做；想做就先停下来问人类。',
    '- 不新增未在目标里出现的产物（新脚本、新目录、新工具、新文档）。',
    '',
    '## 验收标准',
    '',
    '- 目标里的每一条都有可观察的证据：命令输出、文件清单、HTTP 响应，而不是「应该可以」。',
    '- 超出契约范围时主动报告缺口，不自行补齐。',
    '',
    '## 决策记录',
    '',
    ...(rows.length > 0 ? rows : ['- （本轮没有需要人类决定的问题，目标已足够明确。）']),
    '',
  ].join('\n')
}
