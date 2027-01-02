import { randomInt, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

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
 * Pending requests are an asynchronous queue: they never expire on their own.
 * They stay answerable until the human approves, denies or cancels them, and
 * they are persisted under the store directory so a Host restart does not lose
 * the question. The granted capability window (8/24 hours) is separate: it
 * starts when the human answers and is kept in memory only, so a restart
 * always invalidates every grant.
 *
 * The grant is still human-only. It is created in memory and consumed only
 * from a real host-stamped user answer (native ask_user_question answer, the
 * session panel's explicit human action, or a host-stamped chat message). The
 * model cannot create, extend or re-bind it. No code is ever accepted from
 * tool arguments or model-authored context.
 */

export const HUMAN_TTL_8H = 8 * 60 * 60 * 1000
export const HUMAN_TTL_24H = 24 * 60 * 60 * 1000
export const CONFIRM_TASK_PREFIX = '确认任务'
export const HUMAN_GATE_STATE_VERSION = 1

/** Human-readable labels for the native ask_user_question buttons. */
export const TASK_GRANT_8H = '允许 · 8 小时'
export const TASK_GRANT_24H = '允许 · 24 小时'
export const TASK_DENY = '不批准'
export const TASK_OPTION_LABELS = [TASK_GRANT_8H, TASK_GRANT_24H, TASK_DENY]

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
const EXEMPT_TOOL_NAMES = new Set(['project_docs_write:request_human_approval', 'project_docs_write:trace_report', 'project_docs_write:retro_report', 'project_docs_write:drift_appeal', 'project_docs_write:drift_review'])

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
      '这份申请会一直挂起，直到你批准、拒绝或取消；不会因为时间自动失效。选择「允许」只授权上面这些能力，授权从你选择的时刻起计时，不会扩大到其他类别；Host 重启后授权失效。选择「不批准」则本次任务不能继续执行非只读操作。',
    ].join('\n'),
    options: [
      { label: TASK_GRANT_8H, description: '从现在起 8 小时内，按上述范围和计划执行，不必逐个工具确认；足够覆盖一整晚的连续工作。' },
      { label: TASK_GRANT_24H, description: '从现在起 24 小时内有效；适合跨天任务，到期后需要重新申请。' },
      { label: TASK_DENY, description: '不授予任何能力；停止执行并只向用户说明。' },
    ],
  }
}

function normalizePendingEntry(agentId, raw) {
  if (raw === null || typeof raw !== 'object') return null
  const id = typeof raw.agentId === 'string' && raw.agentId !== '' ? raw.agentId : agentId
  if (typeof id !== 'string' || id === '') return null
  const goal = typeof raw.goal === 'string' ? raw.goal.trim() : ''
  const plan = typeof raw.plan === 'string' ? raw.plan.trim() : ''
  const scopes = normalizeScopes(raw.scopes)
  const code = typeof raw.code === 'string' ? raw.code.toUpperCase() : ''
  const questionId = typeof raw.questionId === 'string' ? raw.questionId : ''
  if (goal === '' || plan === '' || scopes.length === 0 || code === '' || questionId === '') return null
  if (raw.status !== 'pending') return null
  const issuedAt = Number.isFinite(raw.issuedAt) ? raw.issuedAt : Date.now()
  const updatedAt = Number.isFinite(raw.updatedAt) ? raw.updatedAt : issuedAt
  return { code, questionId, agentId: id, goal, plan, scopes, status: 'pending', issuedAt, updatedAt }
}

/**
 * @param {{now?:()=>number, taskTtlMs?:number, longTtlMs?:number, codeFor?:()=>string, stateFile?:string, onChange?:(event:object)=>void, logger?:{warn?:(message:string)=>void}}} [options]
 */
export function createHumanGate(options = {}) {
  const now = typeof options.now === 'function' ? options.now : () => Date.now()
  const taskTtlMs = Number.isFinite(options.taskTtlMs) && options.taskTtlMs > 0 ? options.taskTtlMs : HUMAN_TTL_8H
  const longTtlMs = Number.isFinite(options.longTtlMs) && options.longTtlMs > 0 ? options.longTtlMs : HUMAN_TTL_24H
  const codeFor = typeof options.codeFor === 'function' ? options.codeFor : randomCode
  const stateFile = typeof options.stateFile === 'string' && options.stateFile.trim() !== '' ? options.stateFile.trim() : ''
  const onChange = typeof options.onChange === 'function' ? options.onChange : null
  const logger = options.logger !== null && typeof options.logger === 'object' ? options.logger : console

  /** @type {Map<string, any>} */
  const pending = new Map()
  /** @type {Map<string, any>} */
  const grants = new Map()
  /** @type {Map<string, number>} */
  const lastInvalid = new Map()
  /** @type {{file:string, loaded:boolean, restored:number, lastError:string|null, lastSavedAt:number|null}} */
  const persisted = { file: stateFile, loaded: false, restored: 0, lastError: null, lastSavedAt: null }

  const emit = (event) => {
    if (onChange === null) return
    try {
      onChange(event)
    } catch {
      // Observers must not break the state machine.
    }
  }

  const persist = () => {
    if (stateFile === '') return true
    try {
      const out = { version: HUMAN_GATE_STATE_VERSION, pending: {} }
      for (const [agentId, challenge] of pending) {
        out.pending[agentId] = { ...challenge, scopes: [...challenge.scopes] }
      }
      fs.mkdirSync(path.dirname(stateFile), { recursive: true })
      const tmp = `${stateFile}.tmp`
      const handle = fs.openSync(tmp, 'w')
      try {
        fs.writeFileSync(handle, `${JSON.stringify(out, null, 2)}\n`, 'utf8')
        fs.fsyncSync(handle)
      } finally {
        fs.closeSync(handle)
      }
      fs.renameSync(tmp, stateFile)
      persisted.lastError = null
      persisted.lastSavedAt = now()
      return true
    } catch (error) {
      persisted.lastError = error instanceof Error ? error.message : String(error)
      return false
    }
  }

  const load = () => {
    if (stateFile === '') return
    try {
      if (!fs.existsSync(stateFile)) {
        persisted.loaded = true
        return
      }
      const raw = JSON.parse(fs.readFileSync(stateFile, 'utf8'))
      const entries = raw !== null && typeof raw === 'object' && raw.pending !== null && typeof raw.pending === 'object' ? raw.pending : {}
      let restored = 0
      for (const [agentId, value] of Object.entries(entries)) {
        const entry = normalizePendingEntry(agentId, value)
        if (entry === null) continue
        pending.set(entry.agentId, entry)
        restored += 1
      }
      persisted.loaded = true
      persisted.restored = restored
    } catch (error) {
      // A corrupt or unreadable queue degrades to an empty one; the gate still mounts.
      pending.clear()
      persisted.loaded = true
      persisted.restored = 0
      persisted.lastError = error instanceof Error ? error.message : String(error)
      try {
        if (typeof logger.warn === 'function') {
          logger.warn(`project-docs: 挂起审批队列无法读取，已按空队列继续：${persisted.lastError}`)
        }
      } catch {
        // Logging must never block mounting.
      }
    }
  }
  load()

  const prune = () => {
    const at = now()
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
      status: 'pending',
      issuedAt: at,
      updatedAt: at,
    }
    pending.set(id, challenge)
    persist()
    emit({ type: 'issued', agentId: id, questionId: challenge.questionId, challenge: { ...challenge, scopes: [...challenge.scopes] } })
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
      persist()
      emit({ type: 'denied', agentId, questionId: challenge.questionId, challenge: { ...challenge, scopes: [...challenge.scopes] } })
      return { kind: 'deny', agentId }
    }
    const ttlMs = wanted === TASK_GRANT_24H ? longTtlMs : wanted === TASK_GRANT_8H ? taskTtlMs : 0
    if (ttlMs === 0) return { kind: 'none' }
    pending.delete(agentId)
    const grant = grantTask(agentId, challenge, ttlMs)
    persist()
    emit({
      type: 'approved',
      agentId,
      questionId: challenge.questionId,
      grant: { ...grant, scopes: [...grant.scopes] },
    })
    return { kind: 'task', agentId, grantId: grant.grantId, scopes: grant.scopes, expiresAt: grant.expiresAt }
  }

  /** Cancel a pending request without granting anything. */
  function cancelPending(agentId) {
    prune()
    const challenge = pending.get(agentId)
    if (challenge === undefined) return { kind: 'none' }
    pending.delete(agentId)
    persist()
    emit({ type: 'cancelled', agentId, questionId: challenge.questionId, challenge: { ...challenge, scopes: [...challenge.scopes] } })
    return { kind: 'cancel', agentId }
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
      persist()
      emit({
        type: 'approved',
        agentId,
        questionId: challenge.questionId,
        via: 'chat',
        grant: { ...grant, scopes: [...grant.scopes] },
      })
      return { kind: 'task', agentId, grantId: grant.grantId, scopes: grant.scopes, expiresAt: grant.expiresAt }
    }
    lastInvalid.set('*', at)
    return { kind: 'invalid' }
  }

  function revoke(agentId) {
    const hadPending = pending.delete(agentId)
    grants.delete(agentId)
    if (hadPending) {
      persist()
      emit({ type: 'revoked', agentId })
    }
  }

  function diagnostics(agentId) {
    prune()
    const challenge = pending.get(agentId)
    const grant = grants.get(agentId)
    return {
      pending_task: challenge === undefined ? null : { ...challenge, scopes: [...challenge.scopes] },
      active_grant: grant === undefined ? null : { ...grant, scopes: [...grant.scopes], remainingMs: Math.max(0, grant.expiresAt - now()) },
      last_invalid_at: lastInvalid.get('*') ?? null,
      persisted: { ...persisted },
    }
  }

  return {
    answerQuestion,
    activeGrant,
    cancelPending,
    consumeUserMessage,
    diagnostics,
    issueTask,
    pendingTask,
    revoke,
    taskTtlMs,
    longTtlMs,
    pendingCount: () => {
      prune()
      return pending.size
    },
  }
}
