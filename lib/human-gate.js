import { randomInt, randomUUID } from 'node:crypto'

/**
 * Task-level human approval for a coding session.
 *
 * The earlier design asked the human to approve every individual tool call.
 * That made simple work unusable: every command or patch needed a new code,
 * and codes expired before they could be copied. This gate asks once for a
 * short task description, a plan and a set of capabilities. While that grant
 * is alive, calls inside those capabilities pass; everything else is denied
 * with a short, actionable next step.
 *
 * The grant is still human-only. It is created in memory and consumed only
 * from a real host-stamped user answer (native ask_user_question answer or a
 * host-stamped chat message). The model cannot create, extend or re-bind it.
 * A Host restart clears all grants. No code is ever accepted from tool
 * arguments or model-authored context.
 */

export const HUMAN_GATE_TTL_MS = 15 * 60 * 1000
export const HUMAN_LONG_TTL_MS = 60 * 60 * 1000
/**
 * How long an unanswered request stays visible/answerable. This is deliberately
 * NOT the granted duration: a human can be away for hours, come back, and still
 * see the pending request and let the native answer start a fresh 15/60-minute
 * grant. Expiring the request in 15 minutes silently discarded real answers.
 */
export const HUMAN_PENDING_TTL_MS = 24 * 60 * 60 * 1000
export const CONFIRM_TASK_PREFIX = '确认任务'

/** Human-readable labels for the native ask_user_question buttons. */
export const TASK_GRANT_15 = '允许 · 15 分钟'
export const TASK_GRANT_60 = '允许 · 60 分钟'
export const TASK_DENY = '不批准'
export const TASK_OPTION_LABELS = [TASK_GRANT_15, TASK_GRANT_60, TASK_DENY]

/** Capabilities a task grant can include. Unknown tools never gain access. */
export const APPROVAL_SCOPES = Object.freeze({
  edit: '改文件（write、edit、apply_patch）',
  shell: '跑命令（pwsh、run_code；命令本身能读写文件）',
  docs: '写项目文档库（write_doc、append_doc、协作记录等）',
  coordinate: '子任务与计划（子 agent、消息、Team 任务、Timeline 改动）',
})
export const SCOPE_KEYS = Object.keys(APPROVAL_SCOPES)

const SCOPE_ALIASES = {
  files: 'edit',
  file: 'edit',
  commands: 'shell',
  command: 'shell',
  commandline: 'shell',
  doc: 'docs',
  documents: 'docs',
  coordination: 'coordinate',
  agents: 'coordinate',
  team: 'coordinate',
}

export function normalizeScopes(input) {
  const raw = Array.isArray(input) ? input : typeof input === 'string' ? input.split(/[\s,，、+]+/) : []
  const out = []
  for (const item of raw) {
    const key = String(item ?? '').trim().toLowerCase()
    const canonical = SCOPE_ALIASES[key] ?? key
    if (!Object.prototype.hasOwnProperty.call(APPROVAL_SCOPES, canonical)) continue
    if (!out.includes(canonical)) out.push(canonical)
  }
  return out
}

export function scopeLabels(scopes) {
  return normalizeScopes(scopes).map((key) => `${key}（${APPROVAL_SCOPES[key]}）`)
}

const READ_ONLY_TOOL_NAMES = new Set([
  'read',
  'read_image',
  'grep',
  'glob',
  'web_search',
  'web_fetch',
  'list_agents',
  'list_subagent_models',
  'job_list',
  'job_output',
  'team_task_list',
  'team_task_get',
  'timeline_read',
  'timeline_pull',
  'get_goal',
  'skill',
  'acp_status',
  'acp_cache',
  'search_context',
  'compress',
  'decompress',
  'user_terminal_list',
  'user_terminal_read',
  'ask_user_question',
])
const READ_ONLY_PROJECT_ACTIONS = new Set([
  'status',
  'tool_stats',
  'recall',
  'list_gate_cards',
  'list_projects',
  'list_docs',
  'read_doc',
  'search_docs',
  'list_messages',
  'find_tools',
  'list_claims',
  'flow_status',
])
const READ_ONLY_KB_ACTIONS = new Set(['status', 'list', 'get', 'history', 'view'])

/** Explicit recovery escapes only: ask for a grant, or clear a tripped breaker. */
const EXEMPT_TOOL_NAMES = new Set(['project_docs_write:request_human_approval', 'project_docs_write:trace_report'])

/**
 * True only for a closed allowlist of read-only calls. A future tool is not
 * automatically read-only; it is treated as a shell call until classified.
 */
export function isReadOnlyToolCall(toolName, args) {
  const name = typeof toolName === 'string' ? toolName : ''
  if (READ_ONLY_TOOL_NAMES.has(name)) return true
  const action = args !== null && typeof args === 'object' && typeof args.action === 'string' ? args.action : ''
  if (name === 'project_docs') return READ_ONLY_PROJECT_ACTIONS.has(action)
  if (name === 'kb') return READ_ONLY_KB_ACTIONS.has(action)
  if (name === 'project_docs_write' && EXEMPT_TOOL_NAMES.has(`${name}:${action}`)) return true
  return false
}

/**
 * The capabilities a call needs. `project_docs_write request_human_approval`
 * is the way out of a gate and therefore deliberately free.
 */
export function requiredScopesFor(toolName, args = {}) {
  const name = typeof toolName === 'string' ? toolName : ''
  if (isReadOnlyToolCall(name, args)) return []
  if (name === 'project_docs_write') return ['docs']
  if (name === 'kb') return ['docs']
  if (['edit', 'write', 'apply_patch', 'multi_edit'].includes(name)) return ['edit']
  if (['pwsh', 'run_code', 'cua_run_code'].includes(name)) return ['shell']
  if (
    [
      'subagent',
      'subagent_fork',
      'send_message',
      'team_task_create',
      'team_task_update',
      'timeline_tasks',
      'timeline_tree',
      'timeline_reply',
      'create_goal',
      'update_goal',
      'schedule_create',
      'schedule_edit',
      'job_kill',
    ].includes(name)
  ) {
    return ['coordinate']
  }
  // Unknown or future mutating tools are not allowed by accident. They fall
  // under the same capability as arbitrary command execution.
  return ['shell']
}

/**
 * A message is a trusted human reply only when the host stamped it as a real
 * user message. Built-in plugins also send `{kind:'user'}` synthetic notices,
 * so the non-forgeable rpcId is checked as well. This is for the optional chat
 * fallback (`确认任务 ABC123`); the primary path is the native question button.
 */
export function isTrustedHumanMessage(message) {
  return (
    message !== null &&
    typeof message === 'object' &&
    message.role === 'user' &&
    message.source !== null &&
    typeof message.source === 'object' &&
    message.source.kind === 'user' &&
    typeof message.source.rpcId === 'string' &&
    message.source.rpcId.trim() !== ''
  )
}

function randomCode(length = 6) {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
  let code = ''
  for (let i = 0; i < length; i += 1) code += alphabet[randomInt(alphabet.length)]
  return code
}

export function questionOf(challenge) {
  return {
    id: challenge.questionId,
    header: '任务授权',
    question: [
      '是否允许这个任务在限定范围内继续？',
      '',
      `目标：${challenge.goal}`,
      '',
      `计划与涉及范围：${challenge.plan}`,
      '',
      `申请权限：${challenge.scopes.map((key) => `${key}（${APPROVAL_SCOPES[key]}）`).join('；')}`,
      '',
      '选择「允许」只授权上面这些能力，不会扩大到其他类别；到期或本次 Host 重启后自动失效。选择「不批准」则本次任务不能继续执行非只读操作。',
    ].join('\n'),
    options: [
      { label: TASK_GRANT_15, description: '从现在起 15 分钟内，按上述范围和计划执行，不必逐个工具确认。' },
      { label: TASK_GRANT_60, description: '从现在起 60 分钟内有效。适合需要多轮实现与测试的任务。' },
      { label: TASK_DENY, description: '不授予任何能力；停止执行并只向用户说明。' },
    ],
  }
}

/**
 * @param {{now?:()=>number, taskTtlMs?:number, longTtlMs?:number, codeFor?:()=>string}} [options]
 */
export function createHumanGate(options = {}) {
  const now = typeof options.now === 'function' ? options.now : () => Date.now()
  const taskTtlMs = Number.isFinite(options.taskTtlMs) && options.taskTtlMs > 0 ? options.taskTtlMs : HUMAN_GATE_TTL_MS
  const longTtlMs = Number.isFinite(options.longTtlMs) && options.longTtlMs > 0 ? options.longTtlMs : HUMAN_LONG_TTL_MS
  const pendingTtlMs =
    Number.isFinite(options.pendingTtlMs) && options.pendingTtlMs > 0 ? options.pendingTtlMs : HUMAN_PENDING_TTL_MS
  const codeFor = typeof options.codeFor === 'function' ? options.codeFor : randomCode

  /** @type {Map<string, any>} */
  const pending = new Map()
  /** @type {Map<string, any>} */
  const grants = new Map()
  /** @type {Map<string, number>} */
  const lastInvalid = new Map()

  const prune = () => {
    const at = now()
    for (const [agentId, challenge] of pending) {
      if (challenge.expiresAt <= at) pending.delete(agentId)
    }
    for (const [agentId, grant] of grants) {
      if (grant.expiresAt <= at) grants.delete(agentId)
    }
  }

  function issueTask(agentId, input = {}) {
    prune()
    const id = typeof agentId === 'string' ? agentId : ''
    const goal = String(input.goal ?? '').trim()
    const plan = String(input.plan ?? '').trim()
    const scopes = normalizeScopes(input.scopes)
    if (id === '' || goal === '' || plan === '' || scopes.length === 0) return null
    const at = now()
    const previous = pending.get(id)
    if (previous !== undefined && previous.goal === goal && previous.plan === plan && previous.scopes.join(',') === scopes.join(',')) {
      return previous
    }
    const code = String(codeFor()).toUpperCase()
    const challenge = {
      code,
      questionId: `human-gate-${code.toLowerCase()}`,
      agentId: id,
      goal,
      plan,
      scopes,
      expiresAt: at + pendingTtlMs,
      issuedAt: at,
    }
    pending.set(id, challenge)
    return challenge
  }

  function pendingTask(agentId) {
    prune()
    return pending.get(agentId)
  }

  function activeGrant(agentId) {
    prune()
    return grants.get(agentId)
  }

  function grantTask(agentId, challenge, ttlMs) {
    const at = now()
    const grant = {
      grantId: `hg-${randomUUID().slice(0, 8)}`,
      agentId,
      goal: challenge.goal,
      plan: challenge.plan,
      scopes: [...challenge.scopes],
      approvedAt: at,
      expiresAt: at + ttlMs,
    }
    grants.set(agentId, grant)
    return grant
  }

  /** Approve the pending task from one of the native question button labels. */
  function answerQuestion(agentId, label) {
    prune()
    const wanted = String(label ?? '').trim()
    const challenge = pending.get(agentId)
    if (challenge === undefined) return { kind: 'none' }
    if (wanted === TASK_DENY) {
      pending.delete(agentId)
      return { kind: 'deny', agentId }
    }
    const ttlMs = wanted === TASK_GRANT_60 ? longTtlMs : wanted === TASK_GRANT_15 ? taskTtlMs : 0
    if (ttlMs === 0) return { kind: 'none' }
    pending.delete(agentId)
    const grant = grantTask(agentId, challenge, ttlMs)
    return { kind: 'task', agentId, grantId: grant.grantId, scopes: grant.scopes, expiresAt: grant.expiresAt }
  }

  /**
   * Fallback for a user who types the confirmation line in chat instead of
   * using the question buttons. Returns {kind:'task'|'invalid'|'none'}.
   */
  function consumeUserMessage(rawText) {
    prune()
    const at = now()
    const text = String(rawText ?? '')
      .trim()
      .replace(/\s+/g, ' ')
    if (text === '' || text.length > 160) return { kind: 'none' }
    const task = /^(?:确认任务|授权)\s+([A-Z2-9]{6})$/i.exec(text)
    const plain = /^([A-Z2-9]{6})$/i.exec(text)
    if (task === null && plain === null) return { kind: 'none' }
    const code = (task?.[1] ?? plain?.[1] ?? '').toUpperCase()
    for (const [agentId, challenge] of pending) {
      if (challenge.code !== code) continue
      pending.delete(agentId)
      const grant = grantTask(agentId, challenge, taskTtlMs)
      return { kind: 'task', agentId, grantId: grant.grantId, scopes: grant.scopes, expiresAt: grant.expiresAt }
    }
    lastInvalid.set('*', at)
    return { kind: 'invalid' }
  }

  function revoke(agentId) {
    grants.delete(agentId)
    pending.delete(agentId)
  }

  function diagnostics(agentId) {
    prune()
    const challenge = pending.get(agentId)
    const grant = grants.get(agentId)
    return {
      pending_task: challenge === undefined ? null : { ...challenge, scopes: [...challenge.scopes] },
      active_grant: grant === undefined ? null : { ...grant, scopes: [...grant.scopes], remainingMs: Math.max(0, grant.expiresAt - now()) },
      last_invalid_at: lastInvalid.get('*') ?? null,
    }
  }

  return {
    answerQuestion,
    activeGrant,
    consumeUserMessage,
    diagnostics,
    issueTask,
    pendingTask,
    revoke,
    taskTtlMs,
    longTtlMs,
  }
}
