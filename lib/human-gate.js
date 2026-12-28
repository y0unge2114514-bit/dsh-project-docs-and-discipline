import { createHash, randomInt } from 'node:crypto'

/**
 * Human-only confirmation codes for binding and mutating tool calls.
 *
 * A language model can read files and run code, but it cannot author a message
 * whose host-stamped `source.kind` is `user`. Only those messages are passed to
 * `consumeMessage`, so the model can print a code back to its user but cannot
 * redeem it itself.
 *
 * State is intentionally in-memory: a plugin restart invalidates every pending
 * code. Binding records live in bindings.json and carry `userConfirmed: true`;
 * legacy self-recorded bindings do not and are ignored while this gate is on.
 */

export const HUMAN_GATE_TTL_MS = 10 * 60 * 1000
export const HUMAN_APPROVAL_TTL_MS = 2 * 60 * 1000
export const CONFIRM_BINDING_PREFIX = '确认绑定'
export const CONFIRM_ACTION_PREFIX = '确认操作'

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
const CODE_LENGTH = 6
const BINDING_PATTERN = new RegExp(`^(?:${CONFIRM_BINDING_PREFIX}|绑定)\\s+([A-Z2-9]{${CODE_LENGTH}})$`)
const ACTION_PATTERN = new RegExp(`^(?:${CONFIRM_ACTION_PREFIX}|确认)\\s+([A-Z2-9]{${CODE_LENGTH}})$`)
const PLAIN_CODE_PATTERN = new RegExp(`^([A-Z2-9]{${CODE_LENGTH}})$`)

/**
 * Tools that cannot change the workspace. Everything not listed here is
 * treated as mutating and is stopped at the human gate until the person at the
 * keyboard types the matching confirmation line. A future tool is therefore
 * blocked by default instead of silently slipping past an outdated denylist.
 */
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
  'user_terminal_list',
  'user_terminal_read',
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

/**
 * True only for a closed allowlist of read-only calls. Anything unknown —
 * including tools added by future DSH releases — is non-read-only.
 */
export function isReadOnlyToolCall(toolName, args) {
  const name = typeof toolName === 'string' ? toolName : ''
  if (READ_ONLY_TOOL_NAMES.has(name)) return true
  const action = args !== null && typeof args === 'object' && typeof args.action === 'string' ? args.action : ''
  if (name === 'project_docs') return READ_ONLY_PROJECT_ACTIONS.has(action)
  if (name === 'kb') return READ_ONLY_KB_ACTIONS.has(action)
  return false
}

/**
 * A message may be treated as a human reply only when it carries the
 * host-issued rpcId. Built-in plugins also send `{kind:'user'}` notices
 * (plan-mode steers, timeline notices, title generation), so kind alone is
 * forgeable by indirect agent actions. The Gateway's prompt path stamps
 * `rpcId` on every real client message and leaves it off synthetic ones.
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

/** Stable canonical JSON so reordered object keys hash to the same call. */
export function canonicalJson(value, seen = new WeakSet()) {
  if (value === null) return 'null'
  const kind = typeof value
  if (kind === 'string' || kind === 'boolean') return JSON.stringify(value)
  if (kind === 'number') return Number.isFinite(value) ? JSON.stringify(value) : JSON.stringify(String(value))
  if (kind === 'undefined') return '"[undefined]"'
  if (kind === 'bigint') return JSON.stringify(`${value.toString()}n`)
  if (kind === 'function' || kind === 'symbol') return JSON.stringify(String(value))
  if (kind !== 'object') return JSON.stringify(String(value))
  if (seen.has(value)) return '"[Circular]"'
  seen.add(value)
  let out
  if (Array.isArray(value)) {
    out = `[${value.map((item) => canonicalJson(item, seen)).join(',')}]`
  } else {
    const keys = Object.keys(value).sort()
    out = `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key], seen)}`).join(',')}}`
  }
  seen.delete(value)
  return out
}

/**
 * Fingerprint equals identical tool name + identical execution arguments.
 * For run_code, description is display-only: changing it must not revoke an
 * approval for the same program. Every other argument stays bound.
 */
export function callFingerprint(toolName, args) {
  let boundArgs = args ?? {}
  if (String(toolName ?? '') === 'run_code' && boundArgs && typeof boundArgs === 'object' && !Array.isArray(boundArgs) && Object.prototype.hasOwnProperty.call(boundArgs, 'description')) {
    boundArgs = { ...boundArgs }
    delete boundArgs.description
  }
  return createHash('sha256').update(`${String(toolName ?? '')}\n${canonicalJson(boundArgs)}`).digest('hex').slice(0, 16)
}

/** Human-readable action preview shown next to the confirmation code. */
export function previewCall(toolName, args, limit = Number.POSITIVE_INFINITY) {
  const raw = `${String(toolName ?? 'unknown tool')} ${canonicalJson(args ?? {})}`
  const flat = raw.replace(/\s+/g, ' ').trim()
  if (!Number.isFinite(limit) || flat.length <= limit) return flat
  return `${flat.slice(0, limit)}…（预览已截断，共 ${flat.length} 字符）`
}

function randomCode(length = CODE_LENGTH) {
  let code = ''
  for (let i = 0; i < length; i += 1) code += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]
  return code
}

/**
 * @param {{now?:()=>number, ttlMs?:number, approvalTtlMs?:number, codeFor?:(length:number)=>string}} [options]
 */
export function createHumanGate(options = {}) {
  const now = typeof options.now === 'function' ? options.now : () => Date.now()
  const ttlMs = Number.isFinite(options.ttlMs) && options.ttlMs > 0 ? options.ttlMs : HUMAN_GATE_TTL_MS
  const approvalTtlMs =
    Number.isFinite(options.approvalTtlMs) && options.approvalTtlMs > 0 ? options.approvalTtlMs : HUMAN_APPROVAL_TTL_MS
  const codeFor = typeof options.codeFor === 'function' ? options.codeFor : randomCode

  /** @type {Map<string, {codes: Map<string,{projectId:string,label:string}>, options: Array<{code:string,projectId:string,label:string}>, expiresAt:number}>} */
  const bindingChallenges = new Map()
  /** @type {Map<string, {code:string,tool:string,fingerprint:string,preview:string,expiresAt:number}>} */
  const actionChallenges = new Map()
  /** @type {Map<string, Map<string, number>>} */
  const approvals = new Map()
  /** @type {Map<string, number>} */
  const invalidAt = new Map()

  function allPendingCodes() {
    const set = new Set()
    for (const challenge of bindingChallenges.values()) {
      for (const option of challenge.options) set.add(option.code)
    }
    for (const challenge of actionChallenges.values()) set.add(challenge.code)
    return set
  }

  function freshCode() {
    const taken = allPendingCodes()
    for (let i = 0; i < 50; i += 1) {
      const code = String(codeFor(CODE_LENGTH)).toUpperCase()
      if (!taken.has(code)) return code
    }
    throw new Error('human gate: could not allocate a unique confirmation code')
  }

  function pruneApprovals() {
    const at = now()
    for (const [agentId, byFingerprint] of approvals) {
      for (const [fingerprint, expiresAt] of byFingerprint) {
        if (expiresAt <= at) byFingerprint.delete(fingerprint)
      }
      if (byFingerprint.size === 0) approvals.delete(agentId)
    }
  }

  function pruneChallenges() {
    const at = now()
    for (const [agentId, challenge] of bindingChallenges) {
      if (challenge.expiresAt <= at) bindingChallenges.delete(agentId)
    }
    for (const [agentId, challenge] of actionChallenges) {
      if (challenge.expiresAt <= at) actionChallenges.delete(agentId)
    }
  }

  /**
   * Ask the human to choose one project. A repeated identical challenge keeps
   * the same code until it expires, so retrying a blocked tool does not spam
   * new codes. A different option list replaces the pending challenge.
   */
  function issueBinding(agentId, choices) {
    const at = now()
    pruneChallenges()
    const normalized = []
    const seen = new Set()
    for (const item of Array.isArray(choices) ? choices : []) {
      const projectId = item !== null && typeof item === 'object' ? String(item.projectId ?? '').trim() : ''
      if (projectId === '' || seen.has(projectId)) continue
      seen.add(projectId)
      normalized.push({ projectId, label: String(item.label ?? projectId) })
    }
    if (normalized.length === 0) return null
    const previous = bindingChallenges.get(agentId)
    if (
      previous !== undefined &&
      previous.expiresAt > at &&
      previous.options.length === normalized.length &&
      previous.options.every((option, index) => option.projectId === normalized[index].projectId)
    ) {
      return previous
    }
    const codes = new Map()
    const options = normalized.map((item) => {
      const code = freshCode()
      const option = { code, ...item }
      codes.set(code, option)
      return option
    })
    const challenge = { codes, options, expiresAt: at + ttlMs }
    bindingChallenges.set(agentId, challenge)
    return challenge
  }

  function pendingBinding(agentId) {
    pruneChallenges()
    return bindingChallenges.get(agentId)
  }

  /**
   * Ask the human to approve one exact tool call. The code covers tool name,
   * argument values and keys. A different call replaces the old pending code.
   */
  function issueAction(agentId, toolName, args) {
    const at = now()
    pruneChallenges()
    const tool = String(toolName ?? '')
    const fingerprint = callFingerprint(tool, args)
    const preview = previewCall(tool, args)
    const previous = actionChallenges.get(agentId)
    if (previous !== undefined && previous.expiresAt > at && previous.fingerprint === fingerprint) return previous
    const challenge = {
      code: freshCode(),
      tool,
      fingerprint,
      preview,
      expiresAt: at + ttlMs,
    }
    actionChallenges.set(agentId, challenge)
    return challenge
  }

  function pendingAction(agentId) {
    pruneChallenges()
    return actionChallenges.get(agentId)
  }

  function consumeApproval(agentId, toolName, args) {
    pruneApprovals()
    const byFingerprint = approvals.get(agentId)
    if (byFingerprint === undefined) return false
    const fingerprint = callFingerprint(toolName, args)
    if (!byFingerprint.has(fingerprint)) return false
    byFingerprint.delete(fingerprint)
    if (byFingerprint.size === 0) approvals.delete(agentId)
    return true
  }

  function normalizeText(text) {
    return String(text ?? '')
      .trim()
      .replace(/^[`"'“”‘’\s]+|[`"'“”‘’\s。.!！]+$/g, '')
      .replace(/\s+/g, ' ')
  }

  /**
   * Consume one real user message. Returns:
   * - `{kind:'bind', projectId, label}` when a binding code matches
   * - `{kind:'action', tool, fingerprint}` when an action code matches
   * - `{kind:'invalid'}` when the text looks like a code but matches nothing
   * - `{kind:'none'}` for ordinary conversation
   */
  function consumeMessage(agentId, rawText) {
    const at = now()
    pruneChallenges()
    pruneApprovals()
    const text = normalizeText(rawText)
    const bindingMatch = BINDING_PATTERN.exec(text)
    const actionMatch = ACTION_PATTERN.exec(text)
    const plainMatch = PLAIN_CODE_PATTERN.exec(text)
    const code = bindingMatch?.[1] ?? actionMatch?.[1] ?? plainMatch?.[1] ?? ''
    const wanted = bindingMatch !== null ? 'bind' : actionMatch !== null ? 'action' : plainMatch !== null ? 'either' : ''
    if (wanted === '') return { kind: 'none' }

    if (wanted === 'bind' || wanted === 'either') {
      const binding = bindingChallenges.get(agentId)
      const option = binding?.codes.get(code)
      if (option !== undefined) {
        bindingChallenges.delete(agentId)
        invalidAt.delete(agentId)
        return { kind: 'bind', projectId: option.projectId, label: option.label }
      }
    }
    if (wanted === 'action' || wanted === 'either') {
      const action = actionChallenges.get(agentId)
      if (action !== undefined && action.code === code) {
        actionChallenges.delete(agentId)
        let byFingerprint = approvals.get(agentId)
        if (byFingerprint === undefined) {
          byFingerprint = new Map()
          approvals.set(agentId, byFingerprint)
        }
        byFingerprint.set(action.fingerprint, at + approvalTtlMs)
        invalidAt.delete(agentId)
        return { kind: 'action', tool: action.tool, fingerprint: action.fingerprint }
      }
    }
    invalidAt.set(agentId, at)
    return { kind: 'invalid' }
  }

  /**
   * Consume one real user message without assuming which agent's challenge it
   * answers. Subagents cannot talk to the human directly: they return the code
   * line to their parent, and the human types it into the parent's chat. The
   * unique pending code therefore addresses the approval to the agent that
   * issued it, never to the agent that happened to relay it.
   */
  function consumeUserMessage(rawText) {
    const at = now()
    pruneChallenges()
    pruneApprovals()
    const text = normalizeText(rawText)
    const bindingMatch = BINDING_PATTERN.exec(text)
    const actionMatch = ACTION_PATTERN.exec(text)
    const plainMatch = PLAIN_CODE_PATTERN.exec(text)
    const code = bindingMatch?.[1] ?? actionMatch?.[1] ?? plainMatch?.[1] ?? ''
    const wanted = bindingMatch !== null ? 'bind' : actionMatch !== null ? 'action' : plainMatch !== null ? 'either' : ''
    if (wanted === '') return { kind: 'none' }

    if (wanted === 'bind' || wanted === 'either') {
      for (const [agentId, binding] of bindingChallenges) {
        const option = binding.codes.get(code)
        if (option === undefined) continue
        bindingChallenges.delete(agentId)
        invalidAt.delete(agentId)
        return { kind: 'bind', agentId, projectId: option.projectId, label: option.label }
      }
    }
    if (wanted === 'action' || wanted === 'either') {
      for (const [agentId, action] of actionChallenges) {
        if (action.code !== code) continue
        actionChallenges.delete(agentId)
        let byFingerprint = approvals.get(agentId)
        if (byFingerprint === undefined) {
          byFingerprint = new Map()
          approvals.set(agentId, byFingerprint)
        }
        byFingerprint.set(action.fingerprint, at + approvalTtlMs)
        invalidAt.delete(agentId)
        return { kind: 'action', agentId, tool: action.tool, fingerprint: action.fingerprint }
      }
    }
    return { kind: 'invalid' }
  }

  function diagnostics(agentId) {
    pruneChallenges()
    pruneApprovals()
    const binding = bindingChallenges.get(agentId)
    const action = actionChallenges.get(agentId)
    return {
      pending_binding: binding === undefined ? null : binding.options.map((option) => ({ ...option })),
      pending_action: action === undefined ? null : { ...action },
      approved_calls: approvals.get(agentId)?.size ?? 0,
      last_invalid_at: invalidAt.get(agentId) ?? null,
    }
  }

  return {
    consumeApproval,
    consumeMessage,
    consumeUserMessage,
    diagnostics,
    issueAction,
    issueBinding,
    noteInvalid(agentId) {
      invalidAt.set(agentId, now())
    },
    pendingAction,
    pendingBinding,
    ttlMs,
    approvalTtlMs,
  }
}
