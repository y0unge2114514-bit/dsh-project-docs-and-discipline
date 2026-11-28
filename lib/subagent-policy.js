/**
 * 子 agent 预算策略（纯逻辑，无 Cordis 依赖，便于直接单测）。
 *
 * 背景：DSH 的 AgentRegistry（dsh-agent/lib/types/index.js）只对创建者暴露
 * `detach`，第三方插件拿不到按 id 销毁子 agent 的公开 API——插件无法「强行回收」。
 * 因此这里做的是可执行的那部分：观测 + 上限告警 + 复用强制指令。
 *
 * 分组口径：session header 里没有 parentSessionId，只有 origin/cwd。主会话与它
 * 派出的子 agent 共享同一个 cwd，所以按 cwd 分组。同一 cwd 下若有多个主会话，
 * 它们共享一份预算——这是能力的已知限制，不是 bug。
 */

export const SUBAGENT_DEFAULTS = Object.freeze({ enabled: true, limit: 4 })
export const SUBAGENT_MIN_LIMIT = 1
export const SUBAGENT_MAX_LIMIT = 32
export const SUBAGENT_LIST_LIMIT = 5

function clampLimit(value) {
  const number = Number(value)
  if (!Number.isFinite(number)) return SUBAGENT_DEFAULTS.limit
  const floored = Math.floor(number)
  if (floored < SUBAGENT_MIN_LIMIT) return SUBAGENT_MIN_LIMIT
  if (floored > SUBAGENT_MAX_LIMIT) return SUBAGENT_MAX_LIMIT
  return floored
}

/** 空/未配置一律落回默认：默认开启、上限 4（用户口径）。 */
export function normalizeSubagentConfig(value) {
  const source = value !== null && typeof value === 'object' ? value : {}
  return {
    enabled: source.enabled === undefined ? SUBAGENT_DEFAULTS.enabled : source.enabled !== false,
    limit: clampLimit(source.limit === undefined ? SUBAGENT_DEFAULTS.limit : source.limit),
  }
}

/** 归一化 cwd：统一分隔符、折叠大小写、去掉尾随分隔符。 */
export function normalizeScope(value) {
  if (typeof value !== 'string') return ''
  const folded = value.trim().replace(/[\\/]+/g, '/').replace(/\/+$/, '')
  return folded.toLowerCase()
}

function headerOf(agent) {
  const session = agent === null || typeof agent !== 'object' ? undefined : agent.session
  const header = session === null || typeof session !== 'object' ? undefined : session.header
  return header !== null && typeof header === 'object' ? header : {}
}

/** 只收 origin === 'subagent' 的存活 agent；任何异常输入安全降级为 []。 */
export function liveSubagents(agents) {
  if (!Array.isArray(agents)) return []
  const result = []
  for (const agent of agents) {
    if (agent === null || typeof agent !== 'object') continue
    const header = headerOf(agent)
    if (header.origin !== 'subagent') continue
    const id = typeof agent.id === 'string' ? agent.id : ''
    if (id === '') continue
    result.push({
      id,
      scope: normalizeScope(header.cwd),
      createdAt: Number.isFinite(header.createdAt) ? header.createdAt : undefined,
    })
  }
  return result
}

/** 统计某个 cwd 作用域下的子 agent 用量与水位。 */
export function subagentBudget(options = {}) {
  const config = normalizeSubagentConfig(options.config)
  const scope = normalizeScope(options.scope)
  const all = liveSubagents(options.agents)
  const subagents = scope === '' ? all : all.filter((entry) => entry.scope === scope)
  const used = subagents.length
  const remaining = Math.max(0, config.limit - used)
  let level = 'ok'
  if (used >= config.limit) level = 'full'
  else if (used >= config.limit - 1) level = 'warn'
  return { enabled: config.enabled, limit: config.limit, used, remaining, level, subagents, scope }
}

function listIds(subagents) {
  const ids = subagents.map((entry) => entry.id)
  if (ids.length <= SUBAGENT_LIST_LIMIT) return ids.join('、')
  return `${ids.slice(0, SUBAGENT_LIST_LIMIT).join('、')} 等 ${ids.length} 个`
}

/**
 * 生成要注入系统提示的一段话；关闭或无子 agent 时返回 null（不制造噪音）。
 */
export function subagentNotice(budget) {
  if (budget === null || typeof budget !== 'object') return null
  if (budget.enabled === false) return null
  const used = Number(budget.used) || 0
  const limit = Number(budget.limit) || SUBAGENT_DEFAULTS.limit
  if (used === 0) return null
  const roster = listIds(Array.isArray(budget.subagents) ? budget.subagents : [])
  if (budget.level === 'full') {
    return `**子 agent 预算已达上限 ${used}/${limit}** — 禁止再新开子 agent（spawn/subagent/team 任务）；必须复用下列之一：${roster}。如果它们都无回应，先向用户报告，不要靠再开一个来绕开上限。`
  }
  if (budget.level === 'warn') {
    return `**子 agent 预算 ${used}/${limit}，只剩 ${budget.remaining} 个名额** — 同一目录下仍存活：${roster}。下一步能用 send_message 复用就不要新开；确需新开时在回复里说明为什么无法复用。`
  }
  return `**子 agent 预算 ${used}/${limit}**（同一目录） — 仍存活：${roster}。优先 send_message 复用这些子 agent，不要为同类工作重复新开。`
}
