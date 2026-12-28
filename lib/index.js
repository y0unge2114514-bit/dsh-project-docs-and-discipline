/**
 * Host half of the 项目文档 (project-docs) bundle.
 *
 * Owns the on-disk store, exposes it on same-origin JSON routes for the Client
 * panel, and registers two agent tools over the same functions:
 *
 *   project_docs         read: projects, docs, boards, tool library
 *   project_docs_write   write: docs (compare-and-set), boards (append-only),
 *                        tool registrations, project creation
 *
 * @module @local/dsh-project-docs
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import * as store from './store.js'
import { resolveStoreDir } from './store-locator.js'
import { collectEnvironmentFacts, scanSecrets } from './environment-facts.js'
import { credentialReminderMessage, isolationVerdict, mayNeedIsolationCheck } from './mechanical-reminder.js'
import { readFacts, rememberFact } from './memory-ledger.js'
import { lastUserHint, renderStateCard } from './context-card.js'
import { recallMemory, recallRefHints } from './memory-recall.js'
import { appendCompactionEvent, readCompactionEvents, summarizeCompactionEvents } from './memory-observer.js'
import { evaluateGateCards, gateCardBlockMessage, gateContextFromTool, loadGateCards, readGateCardsSync, removeGateCard, saveGateCard, saveGateCardDraft } from './gate-cards.js'
import { NAMING_FACT } from './naming-policy.js'
import { activeOnly, claimDecision, claimExampleCall, claimHistoryOf, projectForContext, selfClaimMessage } from './claims-guard.js'
import { describeDuration, elapsedDecision, requestedTimeoutMs, timeoutDecision } from './timeout-policy.js'
import { fingerprintLine, fingerprintOf, ledgerRecord, normalizeFingerprintConfig, switchNote } from './model-fingerprint.js'
import { consumeSilent, formatSilentLine, initialSilent, normalizeSilentConfig, noteSilent } from './conclusion-first.js'
import {
  createHostCompat,
  safeGet,
  safeGuard as registerHostGuard,
  safeOn,
  safeRegisterRoute,
  safeRegisterTool,
  safeSection,
} from './host-compat.js'
import {
  assistantText,
  evidenceVerdict,
  findClaims,
  normalizeForClaim,
  requiredDimensions,
  verifyFailureMessage,
} from './evidence-policy.js'
import { artifactDrift, buildFlowStatus, claimUrgency, CLAIM_EXPIRING_MINUTES, remainingMinutes } from './flow-status.js'
import { probeArtifactFile } from './evidence-observer.js'
import {
  classifyWrite,
  countableFingerprint,
  isNegativeFeedback,
  isReadOnlyCommand,
  linkDecision,
  linkWarning,
  readOnlyCommandReason,
} from './link-policy.js'
import {
  classifyRisk,
  normalizeClaimPaths,
  targetOfPath,
  targetsOf,
} from './risk-policy.js'
import {
  hasConfirmation,
  hasPlanSummary,
  isConfirmingText,
  recordConfirmation,
  scopeKeyForProject,
} from './confirmations.js'
import {
  BREAKER_RULE_ID,
  breakerKey,
  emptyState as emptyBreakerState,
  failureScopeOf,
  isSoftFailure,
  isWriteBlocked,
  recordFailure,
  gateSourceWarning,
  traceExampleCall,
  traceModeMessage,
  traceModeReminder,
  triggerId as triggerIdOf,
  tryClear,
} from './circuit-breaker.js'
import { diffTrees, integrityReport } from './bundle-integrity.js'
import * as kb from './kb.js'
import * as selfUpdate from './self-update.js'
import { createTaskBus, normalizeAsyncConfig, collectReceipts } from './async-tasks.js'
import { createVersionService, normalizeVersionConfig } from './version-service.js'
import { renderMessageBlock, selectMessages } from './session-bus.js'
import { buildBrief, renderBrief } from './handoff-brief.js'
import { docNeed, docNeedMessage } from './doc-need.js'
import { estimateVerdict, looksLikePlan, looksWaiting } from './estimate-policy.js'
import { sleepVerdict } from './sleep-policy.js'
import { askVerdict } from './ask-policy.js'
import { normalizeSubagentConfig, subagentBudget, subagentNotice } from './subagent-policy.js'
import {
  BINDING_NONE,
  bindingMessage,
  bindingVerdict,
  questionPlan,
  rootOverlapMessage,
  rootOverlapVerdict,
  targetMismatchMessage,
  writeTargetVerdict,
} from './project-binding.js'
import { HOST_BUILD, buildMismatch, buildRelation, describeFeatures, formatHostBuild } from './build-info.js'
import { createHumanGate, isReadOnlyToolCall, isTrustedHumanMessage } from './human-gate.js'
import { longCommandMessage, longCommandOf, normalizeLongCommandConfig, shouldDefer, slowCallMessage } from './long-command.js'
import { toolFieldReport } from './tool-fields.js'
import {
  clearStuck,
  decideRead,
  resetReads,
  initialState,
  isCheckCommand,
  noteRead,
  normalizeCompilerFirstConfig,
  observeResult,
} from './compiler-first.js'
import { deriveTarget, initialMetrics, metricsLine, metricsSummary, noteCall, noteRepeat } from './tool-metrics.js'
import {
  decideRepeatRead,
  initialRepeatState,
  normalizeRepeatConfig,
  observeRepeatResult,
} from './repeat-read.js'
import {
  auditEvidence,
  guardAssistantText as guardBehaviourText,
  guardToolCall as guardBehaviourTool,
  initialBehaviourState,
  normalizeBehaviourConfig,
  observeToolResult as observeBehaviourResult,
guardDocumentNumbers,
} from './behaviour-guards.js'
import { acceptRetro } from './progress-budget.js'
import { WORKFLOW_PROMPT, PLAN_GATE_MESSAGE } from './workflow.js'
import {
  RUNNER_TOOLS,
  WRITE_TOOLS,
  createFailureTracker,
  isCodeFile,
  isTestFile,
  looksLikeCheck,
  planThreshold,
  stopMessage,
  weakensTest,
} from './skill-gate.js'

/**
 * Build one plugin-authored user-role notice.
 *
 * The agent loop reads `message.source.kind` on every message it admits
 * (`dsh-agent-loop` preStep/step). A context carrying only
 * `{ role, content }` therefore throws
 * `Cannot read properties of undefined (reading 'kind')` and kills the whole
 * turn — which is exactly the silent stop this helper exists to prevent.
 * Every injected context must be stamped with a producer `kind`, matching the
 * harness convention documented on `REMINDER_SOURCE` in
 * `@deepseek-ai/dsh-repeat-tool-reminder`: an unlabeled context would also
 * render as a user prompt in derived history.
 *
 * @param {string} text - notice body shown to the model.
 * @param {string} kind - producer identity, e.g. 'link-guard'.
 * @param {string} [summary] - one-line account kept on the durable log.
 * @returns {{ role: 'user', content: Array<{ type: 'text', text: string }>, source: object }}
 */
function userNotice(text, kind, summary = '') {
  return {
    id: randomUUID(),
    role: 'user',
    content: [{ type: 'text', text }],
    source: {
      kind,
      form: 'notice',
      ...(summary === '' ? {} : { summary: String(summary).slice(0, 120) }),
    },
  }
}

export const name = 'project-docs'

export const inject = ['webServer', 'tools']

const ROUTE_PATH = '/project-docs'
const ACTION_HEADER = 'x-project-docs'
const MAX_BODY = 1024 * 1024

const DOC_KIND_LABELS = { project: '项目文档', collab: '合作文档', credential: '凭证区' }
const BOARD_LABELS = { human: '人类留言板', agent: 'Agent 留言板' }
/** flow_status 回看的最近验证记录条数（设计 §5.2：N=20）。 */
const FLOW_EVIDENCE_LIMIT = 20

function describe(error) {
  if (error instanceof Error) return error.message
  return String(error)
}

function sendJson(response, status, payload) {
  const body = `${JSON.stringify(payload)}\n`
  response.statusCode = status
  response.setHeader('content-type', 'application/json; charset=utf-8')
  response.setHeader('cache-control', 'no-store')
  response.end(body)
}

async function readBody(request, limit) {
  const chunks = []
  let size = 0
  for await (const chunk of request) {
    size += chunk.length
    if (size > limit) throw new store.StoreError('invalid_input', '请求体过大')
    chunks.push(chunk)
  }
  const text = Buffer.concat(chunks).toString('utf8')
  if (text.trim() === '') return {}
  const parsed = JSON.parse(text)
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new store.StoreError('invalid_input', '请求体必须是 JSON 对象')
  }
  return parsed
}

function fail(response, error) {
  if (error instanceof store.ConflictError) {
    sendJson(response, 409, {
      ok: false,
      error: error.code,
      message: error.message,
      ...(error.details ?? {}),
    })
    return
  }
  if (error instanceof store.NotFoundError) {
    sendJson(response, 404, { ok: false, error: error.code, message: error.message })
    return
  }
  if (error instanceof store.StoreError) {
    sendJson(response, 400, { ok: false, error: error.code, message: error.message })
    return
  }
  sendJson(response, 500, { ok: false, error: 'internal', message: describe(error) })
}

function required(value, what) {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new store.StoreError('invalid_input', `缺少 ${what}`)
  }
  return value.trim()
}

function messageOf(error) {
  if (error instanceof store.ConflictError) return `${error.message}（当前 hash ${error.details?.current?.hash ?? '?'}）`
  if (error instanceof kb.KbError) return `${error.message}`
  return describe(error)
}

/* ------------------------------------------------------------------ tools */

/**
 * The unified base sits beside the per-project docs, not inside them: a shared
 * port, cache quota or systemd unit has exactly one owner of record, and every
 * change to it is appended with an author and a reason. Project docs describe
 * what a project does; the unified base describes what the world it consumes
 * currently looks like and who changed it last.
 */
const KB_ACTIONS = [
  'status',
  'list',
  'get',
  'history',
  'view',
  'create_resource',
  'record_change',
  'audit',
  'gate',
  'refresh_views',
]

const KB_TOOL_DESCRIPTION =
  '统一信息库（跨项目共享事实，带版本控制与强制留痕）：所有项目共用的服务器、端口、缓存配额、磁盘、隧道、计划任务、版本基线、环境红线都只在这里有一份权威值。开工前用 view / list / get 读当前值，改完共享资源后用 record_change 更新并把原因和受影响项目写清楚（旧值会原样留档，CHANGELOG 自动生成）。每完成一个小阶段必须 audit 一次：把这一阶段确认过的条目登记为「已核对」，否则 gate 会拒绝你继续写。create_resource 只用于新建条目；已存在的条目一律用 record_change。当两个项目文档对同一个数字说法不一致时，list 出来的是库里的裁决值或「待人工裁定」标记——不要自行择一，报给人类。'

const KB_TOOL_PARAMETERS = {
  type: 'object',
  additionalProperties: false,
  required: ['action'],
  properties: {
    action: {
      type: 'string',
      description: `操作：${KB_ACTIONS.join(' / ')}`,
      enum: KB_ACTIONS,
    },
    key: {
      type: 'string',
      description: '资源 key，点分层级，如 port.example-8080 / cache.example.disk',
    },
    project: {
      type: 'string',
      description: '项目 id（view 必填；list / gate / audit 可用它限定范围；create_resource 时作为 owner_project）',
    },
    query: { type: 'string', description: 'list 的模糊搜索（匹配 key / 标题 / 值 / 备注 / 标签）' },
    kind: {
      type: 'string',
      description: `资源类别：${kb.KB_KINDS.join(' / ')}`,
      enum: kb.KB_KINDS,
    },
    risk: {
      type: 'string',
      description: `风险等级：${kb.KB_RISK.join(' / ')}`,
      enum: kb.KB_RISK,
    },
    status: {
      type: 'string',
      description: `状态：${kb.KB_STATUS.join(' / ')}`,
      enum: kb.KB_STATUS,
    },
    title: { type: 'string', description: 'create_resource：一句话标题' },
    value: { type: 'string', description: '资源当前值。record_change 时写成「剩下的样子」，例如「35G 已分配，其中 B 项目 5GB」' },
    notes: { type: 'string', description: '给下一个人看的补充说明：谁依赖它、改动会伤到什么' },
    sources: {
      type: 'array',
      items: { type: 'string' },
      description: '来源：「项目 / 文档名: 原文摘录」。没来源的共享事实不可信，别建条目',
    },
    projects: {
      type: 'array',
      items: { type: 'string' },
      description: '受这次改动影响的项目 id 列表（缺席也可，但保守起见要写全）',
    },
    tags: { type: 'array', items: { type: 'string' }, description: '标签，便于跨项目检索' },
    author: { type: 'string', description: '你的 agent 标识（与认领的 agent 一致），用于留痕与门禁判定' },
    reason: { type: 'string', description: '变更原因，至少 8 字：说清为什么改、影响谁。这是强制项' },
    expect_revision: {
      type: 'number',
      description: '可选乐观锁：你基于的修订号。填了但库已是别的修订号时会被拒绝，避免覆盖别人的改动',
    },
    keys: {
      type: 'array',
      items: { type: 'string' },
      description: 'audit / gate：要核对 / 判定的条目 key 列表。省略时按 project 自动取该项目相关条目',
    },
    stage: { type: 'string', description: 'audit：这一阶段的说明，如「阶段三：接入插件工具完成」' },
    note: { type: 'string', description: 'audit：核对结论或新发现' },
    limit: { type: 'number', description: 'history：最多返回多少条修订（默认 20）' },
    projects_list: {
      type: 'array',
      items: { type: 'string' },
      description: 'refresh_views：只刷新这些项目视图；省略则全部',
    },
    project_list: {
      type: 'array',
      items: { type: 'string' },
      description: 'refresh_views：只刷新这些项目视图；省略则全部',
    },
  },
}

const READ_ACTIONS = [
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
]
const WRITE_ACTIONS = [
  'write_doc',
  'append_doc',
  'post_message',
  'register_tool',
  'create_project',
  'claim_work',
  'release_claim',
  'bind_project',
  'verify_deliverable',
  'trace_report',
  'bundle_check',
  'retro_report',
  'remember',
  'save_gate_card',
  'remove_gate_card',
]

const READ_TOOL_DESCRIPTION =
  'Read the shared 项目文档 hub: the project list, per-project 项目文档 and 合作文档, the 人类留言板 and Agent 留言板, the cross-project 公共工具库, and the active work claims of a project. Read 项目文档 first for context, then 合作文档 for the rules to follow before changing anything, then list_claims to see whether another agent is already working on this project. Use it before touching a project another agent may be working on, to pick up the human\'s notes, or to find an existing tool instead of rewriting one. flow_status: 只读的流程板（开工前 / 收尾前看下一步：认领剩余时间与续租提醒、证据产物是否在验证后被改动、Team 任务板里的阻塞任务）；它只汇总现状，不替代 claim_work / verify_deliverable。Read-only.'

const WRITE_TOOL_DESCRIPTION =
  'Write into the shared 项目文档 hub. Documents use compare-and-set: pass base_hash from project_docs read_doc when overwriting an existing document, or the write is refused with the current content. Message boards are append-only, so concurrent posts never overwrite each other; only the Agent board accepts agent posts. claim_work / release_claim take and release an expiring work claim so parallel agents see each other before they start instead of discovering the collision at push time; claim_work with claim_id updates that claim\'s progress / next_step and renews the lease, and post_message with `to` addresses a peer agent — claims are a coordination channel: agents sharing a project must publish progress and confirm the next step instead of each holding a zone and never talking again. verify_deliverable records the proof behind a completion claim: paste real `curl -i` output, a real directory listing with sizes, and a local-vs-remote md5/timestamp match, or the claim is refused. Registering evidence is NOT the same as proving delivery: the check only inspects the shape of the pasted text (does it mention response lines, file sizes, an md5 comparison), and it cannot tell a real transcript from a convincing fabrication — so a well-worded claim passes even when the work is unfinished. A pass means the record is complete, never that the delivery is real. bundle_check compares the source tree against the produced archive so a pack cannot silently drop `assets/` or `kubejs/`.'

const READ_TOOL_PARAMETERS = {
  type: 'object',
  additionalProperties: false,
  required: ['action'],
  properties: {
    action: {
      type: 'string',
      enum: READ_ACTIONS,
      description: 'status: which Host build is actually loaded in this process (build number, pid, start time, effective feature switches, last client build seen) — use it when a change seems to have no effect, because the Host half only reloads when DSH restarts while the UI reloads on every refresh. list_projects: all projects with counts and active claims. list_docs: every document of one project, 项目文档 first then 合作文档, plus the 凭证区. read_doc: one document\'s content and hash (also reports the project\'s active claims). search_docs: keyword search over current AND archived documents across projects — use it BEFORE re-investigating an old bug or rewriting an existing tool, because archived docs are still in the library. list_messages: newest entries of one board. find_tools: search the cross-project tool library. list_claims: active work claims of one project, each with the peer\'s scope / progress / next step plus remaining_minutes / expires_soon — use it to coordinate with another agent working in the same project. flow_status: 只读的流程板 — 汇总有效认领（剩余分钟、临期提醒）、已登记证据的产物漂移（fresh/stale/missing/unreadable/unverifiable）、以及当前会话 Team 任务板里未完成 / 被阻塞的任务，并给出 next_actions；TEAM_UNAVAILABLE 表示当前读不到 Team 任务板，不等于没有任务。',
    },
    project: {
      type: 'string',
      description: 'Project id from list_projects. Required by every action except list_projects and find_tools.',
    },
    kind: {
      type: 'string',
      enum: ['project', 'collab', 'credential'],
      description: 'Document category for list_docs and read_doc: project (项目文档), collab (合作文档, read before changing a shared project), or credential (凭证区: local-only connection parameters and secrets). Defaults to project.',
    },
    doc_name: {
      type: 'string',
      description: 'Document file name for read_doc, e.g. "PROJECT.md"; .md is appended when omitted.',
    },
    board: {
      type: 'string',
      enum: ['human', 'agent'],
      description: 'Message board for list_messages: human (the user\'s notes to agents) or agent (agent handoffs, claims and warnings). Defaults to agent.',
    },
    query: {
      type: 'string',
      description: 'Keyword for find_tools (case-insensitive match over tool name, summary, command, usage, tags and project) or for search_docs (case-insensitive content/name match over current and archived documents; required by search_docs).',
    },
    include_archived: {
      type: 'boolean',
      description: 'search_docs only: include archived documents (default true). Archived docs are still in the library — they hold old investigations and closed bugs.',
    },
    limit: {
      type: 'integer',
      minimum: 1,
      maximum: 100,
      description: 'Maximum rows for list_messages (1-100, defaults to 30) and for search_docs (1-50, defaults to 20).',
    },
    memory_kind: {
      type: 'string',
      enum: ['constraint', 'preference', 'decision', 'fact', 'blocker', 'todo', 'artifact', 'state', 'rule'],
      description: 'recall only: filter facts by kind.',
    },
    include_superseded: {
      type: 'boolean',
      description: 'recall only: include facts superseded by a newer fact.',
    },
  },
}

const WRITE_TOOL_PARAMETERS = {
  type: 'object',
  additionalProperties: false,
  required: ['action'],
  properties: {
    action: {
      type: 'string',
      enum: WRITE_ACTIONS,
      description: 'write_doc: create or replace one document. append_doc: append one dated entry to an existing document (use it for WORKLOG progress lines; creates the document when absent). post_message: append one board entry (use `to` to address a peer agent). register_tool: add or update one 公共工具库 entry. create_project: create (or update) a project entry with starter documents. claim_work: register an expiring claim before starting shared work, or update it (claim_id + progress + next_step) so peers see your progress. release_claim: release your claims when done. verify_deliverable: record end-to-end proof (request / file / env) before you report 已完成 — a completion claim without it is refused. 登记不等于成立：它只核对你贴的证据文字里有没有这三类要素，不核对内容真假。 trace_report: submit a consumer-side trace to clear a tripped circuit breaker. bundle_check: compare a source tree against a produced archive and catch a pack that silently dropped whole folders.',
    },
    project: {
      type: 'string',
      description: 'Project id from project_docs list_projects. Required for every action except create_project.',
    },
    kind: {
      type: 'string',
      enum: ['project', 'collab', 'credential'],
      description: 'Document category for write_doc: project (项目文档), collab (合作文档), or credential (凭证区, only for rotating a local secret). Defaults to project.',
    },
    doc_name: {
      type: 'string',
      description: 'Document file name for write_doc, e.g. "HANDOFF.md"; .md is appended when omitted.',
    },
    content: {
      type: 'string',
      description: 'Complete new document body for write_doc, replacing the old one. Preserve sections you did not mean to remove.',
    },
    base_hash: {
      type: 'string',
      description: 'Hash returned by read_doc for the exact content being replaced. Required when the document already exists; omit only for a new document.',
    },
    text: {
      type: 'string',
      description: 'Message body for post_message, or the fact text for remember. Plain text or Markdown; stored as one immutable entry.',
    },
    memory_kind: {
      type: 'string',
      enum: ['constraint', 'preference', 'decision', 'fact', 'blocker', 'todo', 'artifact', 'state', 'rule'],
      description: 'remember: fact kind; defaults to fact.',
    },
    source_refs: {
      type: 'array',
      items: { type: 'string' },
      description: 'remember: original source refs (mNNNNN, file path, URL, or command) that back this fact.',
    },
    supersedes: {
      type: 'string',
      description: 'remember: id of an existing fact this new fact replaces.',
    },
    gate_id: {
      type: 'string',
      description: 'save_gate_card / remove_gate_card: gate card id (lowercase letters, digits, _ and -).',
    },
    gate_title: {
      type: 'string',
      description: 'save_gate_card: short human-readable title.',
    },
    gate_check: {
      type: 'string',
      enum: ['command-regex', 'tool-regex', 'path-regex', 'text-regex', 'version-naming'],
      description: 'save_gate_card: which built-in check runs. command-regex matches shell command text; tool-regex matches tool name; path-regex matches path-like arguments; text-regex matches tool name + serialized arguments; version-naming runs in the release script.',
    },
    gate_pattern: {
      type: 'string',
      description: 'save_gate_card: regex source for the regex checks; not used by version-naming.',
    },
    gate_flags: {
      type: 'string',
      description: 'save_gate_card: optional regex flags (i, m, s, u).',
    },
    gate_message: {
      type: 'string',
      description: 'save_gate_card: message shown when the card blocks a call; should say what to do instead.',
    },
    gate_enabled: {
      type: 'boolean',
      description: 'save_gate_card (agent): ignored; agent-created cards are always disabled drafts. Only a human can enable a card in the project-docs panel.',
    },
    gate_source_refs: {
      type: 'array',
      items: { type: 'string' },
      description: 'save_gate_card: refs to the incident/message that justified this gate.',
    },
    message_kind: {
      type: 'string',
      enum: ['note', 'question', 'warning', 'handoff', 'claim', 'reply'],
      description: 'Message label for post_message. Defaults to note; use claim before starting shared work and handoff when stopping.',
    },
    author: {
      type: 'string',
      description: 'Author name for post_message, so other agents know who wrote it. Defaults to "agent".',
    },
    tool_name: {
      type: 'string',
      description: 'Short tool name for register_tool, e.g. "sop-selfcheck".',
    },
    tool_summary: {
      type: 'string',
      description: 'One-sentence purpose of the tool for register_tool: what problem it solves.',
    },
    tool_command: {
      type: 'string',
      description: 'Path or command to run it for register_tool, e.g. "node scripts/sop-selfcheck.js".',
    },
    tool_usage: {
      type: 'string',
      description: 'Optional usage notes for register_tool: arguments, prerequisites, pitfalls.',
    },
    tool_tags: {
      type: 'array',
      items: { type: 'string' },
      description: 'Optional short search tags for register_tool, e.g. ["windows", "selfcheck"].',
    },
    title: {
      type: 'string',
      description: 'Project display title for create_project.',
    },
    id: {
      type: 'string',
      description: 'create_project only: stable project id (letters, digits, CJK, - and _) used by every later tool call and by the panel. Derived from the title when omitted, so pass it explicitly for non-ASCII titles.',
    },
    root: {
      type: 'string',
      description: 'Absolute project directory on disk for create_project, so agents know where the project lives.',
    },
    seed: {
      type: 'boolean',
      description: 'create_project only: write starter 项目文档/合作文档 templates. Defaults to true for a new project; existing documents are never overwritten.',
    },
    agent: {
      type: 'string',
      description: 'claim_work / release_claim: who is taking (or releasing) the claim, e.g. "netdisk-pusher-a". Required for both.',
    },
    scope: {
      type: 'string',
      description: 'claim_work: what exactly you will touch, e.g. "某项目批量推送 2026-10 批次，只动 outbox/". Another agent must be able to tell from this line whether the scopes overlap.',
    },
    paths: {
      type: 'array',
      items: { type: 'string' },
      description: 'claim_work: 机读认领范围（相对路径或 glob，如 "out/deliverables/**"）。有它门禁才能判断目标是否在范围内：范围内新增放行（soft），越界 / 与其他认领重叠 / 覆盖既有文件才拒（hard）。更新认领时给数组则替换，省略则保留原值。',
    },
    note: {
      type: 'string',
      description: 'claim_work: optional extra context (expected duration, files, coordination plan).',
    },
    progress: {
      type: 'string',
      description: 'claim_work (with claim_id): what you have finished so far, e.g. "已推送 120/500 个文件". Parallel agents read this line to coordinate; publish it at every milestone instead of keeping progress only in your own chat.',
    },
    next_step: {
      type: 'string',
      description: 'claim_work (with claim_id): what you will do next, e.g. "下一批从 121 开始，先跑 dry-run". Peers use it to avoid overwriting each other; update it together with progress.',
    },
    attempts: {
      type: 'string',
      description: 'retro_report: what you actually tried and what you observed, in one or two sentences (minimum 12 characters). Not "I failed" — say which command/edit and what came back.',
    },
    hypothesis: {
      type: 'string',
      description: 'retro_report: the specific guess this attempt killed or confirmed, e.g. "存档数据在发布前还没写进 state.accounts" (minimum 8 characters).',
    },
    next_approach: {
      type: 'string',
      description: 'retro_report: the different thing you will do next, not a reworded retry of the blocked one (minimum 12 characters). Repeating an earlier next_approach is refused.',
    },
    to: {
      type: 'string',
      description: 'post_message only: the peer agent this message is addressed to (e.g. "netdisk-pusher-b"). Use it for coordination messages so the target sees it is addressed to them.',
    },
    ttl_minutes: {
      type: 'integer',
      minimum: 5,
      maximum: 720,
      description: 'claim_work: how long the claim stays valid if you never release it. Defaults to 120; clamped to 5-720. Long batches should renew by updating the claim (claim_id) instead of creating a second one.',
    },
    claim_id: {
      type: 'string',
      description: 'claim_work: update this existing claim of yours (records progress / next_step, renews the lease) instead of creating a new one. release_claim: release only this claim id (from list_claims).',
    },
    summary: {
      type: 'string',
      description: 'One-line project summary for create_project, or the delivery conclusion for verify_deliverable (e.g. "VPS 前端已发布，客户端取到新版本").',
    },
    evidence: {
      type: 'string',
      description: 'verify_deliverable / trace_report: the actual raw output you observed — not a promise. Paste the real `curl -i` response lines, `ls -l` / Get-ChildItem listing with file sizes, and the local vs remote md5/timestamp comparison. For trace_report: the consumer-side 「文件:行号」 call stack plus the log/packet evidence. 注意：这个字段只被检查「形状」——工具不校验内容是否真实，也不去核对远端有没有这个文件。',
    },
    dimensions: {
      type: 'array',
      items: { type: 'string', enum: ['request', 'file', 'env', 'render'] },
      description: 'verify_deliverable: which evidence dimensions this submission proves. Defaults to all three; the submission is refused when one is missing from both this list and the evidence text.',
    },
    deliverable_type: {
      type: 'string',
      description: 'verify_deliverable (0.8.0): 交付类型，决定必须证明的维度。deck/pptx/slides/presentation → file + render + 同尺寸对照；doc/document/markdown/image/poster → file；website/site/web/app 或留空 → request + file + env。',
    },
    changed_paths: {
      type: 'array',
      items: { type: 'string' },
      description: 'verify_deliverable: 本次交付改动的文件路径，写进验证记录供接手 Agent 复跑。',
    },
    commands: {
      type: 'array',
      items: { type: 'string' },
      description: 'verify_deliverable: 本次用来验证的真实命令，写进验证记录。',
    },
    exit_code: {
      type: 'integer',
      description: 'verify_deliverable: 上述命令的退出码（0 表示全过）。',
    },
    artifact_hashes: {
      type: 'object',
      additionalProperties: true,
      description: 'verify_deliverable: 产物路径 → md5，写进验证记录。',
    },
    trigger_id: {
      type: 'string',
      description: 'trace_report (0.8.0): 要清除的断路器桶的 trigger_id（报错信息里给出的那一个）。必须与当前已触发的桶一致。',
    },
    target: {
      type: 'string',
      description: 'trace_report：同一 trigger_id 命中多个目标桶时，指定只清除的目标（scopeKey、完整 key 或目标路径）。verify_deliverable / bundle_check：交付目标是什么，如一个公开 URL 或「整合包 v1.4 zip」。',
    },
    rule_id: {
      type: 'string',
      description: 'trace_report (0.8.0): 触发该桶的规则 ID（当前为 breaker 规则）。与断路器状态不一致会被拒。',
    },
    checks: {
      type: 'array',
      description: 'verify_deliverable (0.5.0): 机器取证清单。给了就由插件自己观测（stat / md5 / HTTP），不再只信 evidence 文字。每条：kind=file 需 path；kind=http 需 url（可选 method/expect/timeout_ms≤60000）；kind=same 需 path 与 path_b（比对两处 md5）。可选 dimension 指定归属维度（request/file/env/render）。',
      items: {
        type: 'object',
        additionalProperties: true,
        properties: {
          kind: { type: 'string', enum: ['file', 'http', 'same'] },
          dimension: { type: 'string', enum: ['request', 'file', 'env', 'render'] },
          path: { type: 'string' },
          path_b: { type: 'string' },
          url: { type: 'string' },
          method: { type: 'string' },
          expect: { type: 'string' },
          timeout_ms: { type: 'integer', minimum: 100, maximum: 60000 },
        },
        required: ['kind'],
      },
    },
    source_tree: {
      type: 'array',
      items: { type: 'string' },
      description: 'bundle_check: relative paths present in the source tree (from find / Get-ChildItem -Recurse -Name, one per entry).',
    },
    archive_tree: {
      type: 'array',
      items: { type: 'string' },
      description: 'bundle_check: relative paths present inside the produced archive (list the zip/tar contents, not the zip itself).',
    },
    required_categories: {
      type: 'array',
      items: { type: 'string' },
      description: 'bundle_check: top-level folders that MUST appear in both trees, e.g. ["config","assets","kubejs"]. A missing one fails the check even if it is empty.',
    },
    ignore_case: {
      type: 'boolean',
      description: 'bundle_check: compare paths case-insensitively (true for Windows-produced paths). Defaults to true.',
    },
  },
}

const OUTPUT_SCHEMA = {
  type: 'object',
  additionalProperties: true,
  properties: {
    action: { type: 'string' },
    store_dir: { type: 'string' },
  },
}

function renderProjectLine(project) {
  const counts = project.counts ?? {}
  const parts = [
    `项目文档 ${counts.project ?? 0}`,
    `合作文档 ${counts.collab ?? 0}`,
    ...(counts.credential > 0 ? [`凭证 ${counts.credential}`] : []),
    `人类留言 ${counts.human ?? 0}`,
    `Agent 留言 ${counts.agent ?? 0}`,
    `工具 ${counts.tools ?? 0}`,
  ]
  const root = project.root ? ` · ${project.root}` : ''
  const claims = Array.isArray(project.claims) ? project.claims : []
  const claimLine = claims.length === 0
    ? ''
    : `\n  ⚠ 活跃认领 ${claims.length}：${claims.map((claim) => `${claim.agent} → ${claim.scope}`).join('；')}`
  return `- ${project.id} · ${project.title} — ${parts.join(' / ')}${root}${claimLine}`
}

function renderClaimLine(claim) {
  const note = claim.note ? ` · ${claim.note}` : ''
  const progress = claim.progress ? ` · 进度：${claim.progress}` : ''
  const next = claim.nextStep ? ` · 下一步：${claim.nextStep}` : ''
  const machine = normalizeClaimPaths(claim)
  const paths = machine.machineReadable ? ` · 机读范围：${machine.paths.join(' ')}` : ' · 机读范围：未填（门禁按自由文本兜底）'
  const remaining = remainingMinutes(claim)
  const expiry = remaining === null
    ? ` · 至 ${claim.expiresAt}`
    : ` · 至 ${claim.expiresAt} · 剩余 ${remaining} 分钟${remaining <= CLAIM_EXPIRING_MINUTES ? '（临期，请用 claim_work + claim_id 续租）' : ''}`
  return `- #${claim.id} · ${claim.agent} → ${claim.scope}${paths}${note}${progress}${next}${expiry}`
}

function renderClaimsWarning(claims) {
  if (!Array.isArray(claims) || claims.length === 0) return []
  return [
    `⚠ 本项目有 ${claims.length} 个活跃认领——先确认你的范围是否与别人重叠，重叠就先留言协商，不要直接动手：`,
    ...claims.map((claim) => `  ${renderClaimLine(claim).slice(2)}`),
  ]
}

function renderDocLine(doc) {
  return `- ${doc.name} · ${doc.title} · ${doc.bytes} B · 更新 ${doc.updatedAt} · hash ${doc.hash}`
}

function renderMessage(entry) {
  const text = String(entry.text ?? '').trim()
  const to = entry.to ? ` → ${entry.to}` : ''
  return `[${entry.at}] ${entry.author || '?'}${to} (${entry.kind})${entry.id ? ` #${entry.id}` : ''}\n${text}`
}

function renderReadOutput(value) {
  const lines = []
  if (value.action === 'list_projects') {
    lines.push(`项目文档库：${value.store_dir}`)
    if (value.projects.length === 0) lines.push('（还没有项目；用 project_docs_write create_project 建一个）')
    for (const project of value.projects) lines.push(renderProjectLine(project))
    return lines.join('\n')
  }
  if (value.action === 'list_docs') {
    lines.push(`项目 ${value.project} 文档（${value.store_dir}）`)
    for (const kind of ['project', 'collab', 'credential']) {
      const docs = value.docs?.[kind] ?? []
      lines.push(`${DOC_KIND_LABELS[kind]}（${docs.length}）`)
      if (docs.length === 0) lines.push('- （空）')
      for (const doc of docs) lines.push(renderDocLine(doc))
    }
    return lines.join('\n')
  }
  if (value.action === 'read_doc') {
    lines.push(`${value.project} · ${DOC_KIND_LABELS[value.doc.kind]} · ${value.doc.name}`)
    lines.push(`hash ${value.doc.hash} · ${value.doc.bytes} B · 更新 ${value.doc.updatedAt}`)
    const warning = renderClaimsWarning(value.claims)
    if (warning.length > 0) {
      lines.push('')
      lines.push(...warning)
    }
    lines.push('')
    lines.push(value.doc.content)
    return lines.join('\n')
  }
  if (value.action === 'search_docs') {
    lines.push(`文档检索「${value.query}」${value.project ? `（项目 ${value.project}）` : '（全部项目）'}：命中 ${value.total}${value.total > value.hits.length ? `，显示 ${value.hits.length}` : ''}`)
    if (value.hits.length === 0) {
      lines.push('（没有命中——说明库里没有现成结论；可以放心从头研究，研究完把结论回写进项目文档）')
    }
    for (const hit of value.hits) {
      const tag = hit.archived ? ' [已归档]' : ''
      lines.push(`- ${hit.project} · ${hit.kind}${tag} · ${hit.name}（${hit.bytes} B）`)
      if (hit.snippet) lines.push(`  …${hit.snippet}…`)
    }
    return lines.join('\n')
  }
  if (value.action === 'list_claims') {
    lines.push(`项目 ${value.project} 的活跃认领（${value.claims.length}）`)
    if (value.claims.length === 0) lines.push('（没有活跃认领——开工前用 claim_work 登记一条，别人才看得到你）')
    for (const claim of value.claims) lines.push(renderClaimLine(claim))
    if (value.claims.length > 1) {
      lines.push('')
      lines.push(
        '⚠ 多个 agent 正在同一项目上：这就是你的协作对象，不是各占一块地。' +
          '用 claim_work（claim_id + progress + next_step）更新自己的进度与下一步，' +
          '并用 post_message（to: 对方 agent）同步约定；对方进度变了就先确认，不要直接覆盖。',
      )
    }
    return lines.join('\n')
  }
  if (value.action === 'list_messages') {
    lines.push(`${value.project} · ${BOARD_LABELS[value.board]}（显示最新 ${value.entries.length} / 共 ${value.total}）`)
    if (value.entries.length === 0) lines.push('（空）')
    for (const entry of value.entries) lines.push(renderMessage(entry))
    return lines.join('\n')
  }
  if (value.action === 'flow_status') {
    lines.push(`流程板 · ${value.project} · 生成于 ${value.generated_at}（只读，不替代 claim_work / verify_deliverable）`)
    lines.push('')
    lines.push(`认领（${value.claims.count}）`)
    if (value.claims.items.length === 0) lines.push('- （没有活跃认领）')
    for (const item of value.claims.items) {
      const left = item.remaining_minutes === null ? '剩余时间未知' : item.remaining_minutes > 0 ? `剩余 ${item.remaining_minutes} 分钟` : '已到到期时间'
      lines.push(`- #${item.claim_id} · ${item.agent} → ${item.scope} · ${left}${item.expires_soon ? ' · 临期' : ''}`)
    }
    lines.push('')
    lines.push(`Team 任务板（scope: ${value.tasks.scope}）`)
    if (!value.tasks.available) lines.push(`- 不可用（${value.tasks.reason}）——这不等于没有任务`)
    else if (value.tasks.items.length === 0) lines.push('- （当前会话没有任务）')
    else {
      for (const task of value.tasks.items) {
        const owner = task.owner ? ` · owner ${task.owner}` : ''
        const blocked = task.blocked_by.length > 0 ? ` · blocked_by ${task.blocked_by.join(', ')}` : ''
        lines.push(`- #${task.id} [${task.status}] ${task.subject}${owner}${blocked}${task.ready ? ' · ready' : ''}`)
      }
    }
    lines.push('')
    lines.push(`证据（最近 ${value.evidence.length} 条）`)
    if (value.evidence.length === 0) lines.push('- （没有登记过 verify_deliverable）')
    for (const entry of value.evidence) {
      lines.push(`- ${entry.target || '(未写目标)'} · ${entry.verified_at} · ${entry.agent || '(未知 agent)'}`)
      if (entry.artifacts.length === 0) lines.push(`  - 无可核对产物${entry.note ? `：${entry.note}` : ''}`)
      for (const artifact of entry.artifacts) {
        const current = artifact.current_md5 ? ` · 当前 md5 ${artifact.current_md5}` : ''
        lines.push(`  - [${artifact.status}] ${artifact.path} · 记录 md5 ${artifact.recorded_md5 || '（无）'}${current}${artifact.note ? ` · ${artifact.note}` : ''}`)
      }
    }
    lines.push('')
    lines.push(`下一步（${value.next_actions.length}）`)
    if (value.next_actions.length === 0) lines.push('- 无（没有临期认领、没有漂移证据、没有阻塞任务）')
    for (const action of value.next_actions) lines.push(`- ${action}`)
    return lines.join('\n')
  }
  if (value.action === 'find_tools') {
    lines.push(`公共工具库${value.query ? `（查询：${value.query}）` : ''}：${value.tools.length} 条`)
    if (value.tools.length === 0) lines.push('（没有匹配的工具；可用 project_docs_write register_tool 登记）')
    for (const tool of value.tools) {
      lines.push(`- [${tool.project}] ${tool.name} — ${tool.summary}`)
      lines.push(`  运行：${tool.command}`)
      if (tool.usage) lines.push(`  用法：${tool.usage.split('\n')[0]}`)
      if (tool.tags.length > 0) lines.push(`  标签：${tool.tags.join(', ')}`)
    }
    return lines.join('\n')
  }
  return JSON.stringify(value, null, 2)
}

function renderWriteOutput(value) {
    if (value !== null && typeof value === 'object' && value.written === false && typeof value.message === 'string') return value.message
  if (value.action === 'write_doc' || value.action === 'append_doc') {
    return `${value.created ? '已创建' : '已更新'} ${value.project} · ${DOC_KIND_LABELS[value.doc.kind]} · ${value.doc.name}\n新 hash ${value.doc.hash} · ${value.doc.bytes} B · 更新 ${value.doc.updatedAt}`
  }
  if (value.action === 'post_message') {
    return `已在 ${value.project} 的 ${BOARD_LABELS[value.entry.board]} 留言（${value.entry.kind}，${value.entry.author}）：\n${value.entry.text}`
  }
  if (value.action === 'register_tool') {
    return `已登记工具 ${value.tool.name}（${value.project}）：${value.tool.summary}\n运行：${value.tool.command}`
  }
  if (value.action === 'claim_work') {
    const claim = value.claim
    const progress = claim.progress ? `\n进度：${claim.progress}` : ''
    const next = claim.nextStep ? `\n下一步：${claim.nextStep}` : ''
    const updated = value.claim.updated === true ? '已更新' : '已认领'
    const peers = Array.isArray(value.peers) ? value.peers : []
    const peerBlock = peers.length === 0
      ? ''
      : '\n\n⚠ 本项目还有 ' + peers.length + ' 个 agent 也在动：' +
        peers.map((peer) => `\n- ${peer.agent} → ${peer.scope}${peer.progress ? ` · 进度：${peer.progress}` : ''}${peer.nextStep ? ` · 下一步：${peer.nextStep}` : ''}`).join('') +
        '\n这就是协作对象。请立刻：1) 用 post_message（to: 对方 agent，message_kind: "claim"）同步你负责的块与下一步；' +
        '2) 每完成一个里程碑用 claim_work（claim_id: ' + claim.id + ' + progress + next_step）更新进度；' +
        '3) 对方进度变了先看 list_claims 再动，不要互相覆盖。'
    const remaining = remainingMinutes(claim)
    const expiryNote = remaining === null
      ? ''
      : ` · 剩余 ${remaining} 分钟${remaining <= CLAIM_EXPIRING_MINUTES ? '（临期，请尽快用 claim_work + claim_id 续租）' : ''}`
    return `${updated} ${value.project} · ${claim.agent} → ${claim.scope}${progress}${next}\n认领号 #${claim.id} · 到期 ${claim.expiresAt}${expiryNote}（用 claim_work + claim_id 续租并更新进度；收工请 release_claim）${peerBlock}`
  }
  if (value.action === 'release_claim') {
    const released = value.released ?? []
    return `已释放 ${value.project} 的 ${released.length} 条认领（剩 ${value.remaining} 条活跃）\n${released.map((claim) => `- #${claim.id} · ${claim.agent} → ${claim.scope}`).join('\n')}`
  }
  if (value.action === 'create_project') {
    return `${value.created ? '已创建' : '已更新'}项目 ${value.project.id} · ${value.project.title}${value.project.root ? `\n路径：${value.project.root}` : ''}`
  }
  if (value.action === 'verify_deliverable') {
    const record = value.verification ?? {}
    const dims = Array.isArray(record.dimensions) ? record.dimensions.join(' / ') : ''
    return (
      `已登记交付验证 ${value.project}${record.target ? ` · ${record.target}` : ''}\n` +
      `结论：${record.summary ?? ''}\n` +
      `证据维度：${dims}（hash ${record.hash ?? '?'}）\n` +
      `已登记，但这不等于证据成立：工具只核对了这段文字里有没有写全这几类要素，无法核实内容真假。\n` +
      `汇报时必须自己说明证据是自陈的，别把「登记过」说成「被验证过」。`
    )
  }
  if (value.action === 'trace_report') {
    const markers = Array.isArray(value.markers) ? value.markers.join('、') : ''
    return `已提交消费端追踪（${value.project}），断路器已解锁——可以继续改代码。\n识别到的证据类型：${markers}`
  }
  if (value.action === 'bundle_check') {
    const head = value.target ? `${value.project} · ${value.target}\n` : `${value.project}\n`
    return `${head}${value.report ?? ''}`
  }
  return JSON.stringify(value, null, 2)
}

const KB_RISK_MARK = { low: '·', medium: '▲', high: '▲▲', critical: '⛔' }

function renderKbRow(row) {
  const mark = KB_RISK_MARK[row.risk] ?? '·'
  const owner = row.owner_project ? ` · 归属 ${row.owner_project}` : ''
  return `- ${mark} \`${row.key}\` r${row.revision} · ${row.title}${owner}`
}

/**
 * Renders the base for a human reading a transcript. The value line matters
 * more than the metadata: the whole point is that a stale 40G in one project's
 * notes loses to the live number here.
 */
function renderKbOutput(value) {
  const lines = []
  if (value.action === 'status') {
    const count = value.resources
    lines.push(`统一信息库：${typeof count === 'number' ? count : '?'} 条资源 · ${value.changes ?? 0} 条变更记录 · 更新于 ${value.updated_at ?? '?'}`)
    if (value.by_kind !== null && typeof value.by_kind === 'object') {
      lines.push(`类别：${Object.entries(value.by_kind).map(([kind, n]) => `${kind} ${n}`).join(' / ')}`)
    }
    if (value.by_project !== null && typeof value.by_project === 'object') {
      const top = Object.entries(value.by_project).sort((left, right) => right[1] - left[1]).slice(0, 8)
      if (top.length > 0) lines.push(`涉及项目最多的几个：${top.map(([id, n]) => `${id}(${n})`).join('、')}`)
    }
    if (Array.isArray(value.projects) && value.projects.length > 0) {
      lines.push(`共涉及 ${value.projects.length} 个项目：${value.projects.join('、')}`)
    }
    if (value.store_dir) lines.push(`存储：${value.store_dir}`)
    return lines.join('\n')
  }
  if (value.action === 'list') {
    lines.push(`统一信息库 · 命中 ${value.total} 条${value.total === 0 ? '（试试 kb action="status" 看全貌）' : ''}`)
    for (const row of value.resources) {
      lines.push(renderKbRow(row))
      if (row.value) lines.push(`  当前值：${String(row.value).replace(/\n/g, ' ').slice(0, 200)}`)
    }
    return lines.join('\n')
  }
  if (value.action === 'get' || value.action === 'history') {
    const entry = value.resource
    lines.push(`${entry.title}（\`${entry.key}\` r${entry.revision}）`)
    lines.push(`当前值：${entry.value}`)
    if (entry.notes) lines.push(`备注：${entry.notes}`)
    lines.push(`风险：${entry.risk} · 状态：${entry.status}${entry.owner_project ? ` · 归属 ${entry.owner_project}` : ''}`)
    if ((entry.projects ?? []).length > 0) lines.push(`涉及项目：${entry.projects.join('、')}`)
    for (const source of entry.sources ?? []) lines.push(`来源：${source}`)
    lines.push(`最后一次改动：${entry.updated_at} by ${entry.updated_by} —— ${entry.reason}`)
    const revisions = value.revisions ?? []
    if (revisions.length > 0) {
      lines.push('')
      lines.push(`历史（最近 ${revisions.length} 条，旧的在前）：`)
      for (const rev of revisions.slice().reverse()) {
        lines.push(`  r${rev.revision} · ${rev.at} · ${rev.author} · ${rev.reason}`)
        lines.push(`    ${String(rev.before_value ?? '—').replace(/\n/g, ' ')} → ${String(rev.after_value ?? '').replace(/\n/g, ' ')}`)
      }
    }
    return lines.join('\n')
  }
  if (value.action === 'view') {
    lines.push(`项目 ${value.project} 在统一信息库里的相关条目（${value.mine.length} 条）`)
    if (value.mine.length === 0) lines.push('（没有直接相关的条目）')
    for (const row of value.mine) {
      lines.push(renderKbRow(row))
      if (row.value) lines.push(`  当前值：${String(row.value).replace(/\n/g, ' ')}`)
      if (row.notes) lines.push(`  为什么相关：${String(row.notes).slice(0, 220)}`)
    }
    const elsewhere = value.critical_elsewhere ?? []
    if (elsewhere.length > 0) {
      lines.push('')
      lines.push(`别处的 critical 资源（${elsewhere.length} 条，你动到它们会伤到别人）：`)
      for (const row of elsewhere) lines.push(renderKbRow(row))
    }
    return lines.join('\n')
  }
  if (value.action === 'record_change' || value.action === 'create_resource') {
    const entry = value.resource
    const before = value.before ?? null
    lines.push(`已记录 ${entry.title}（\`${entry.key}\`）→ r${entry.revision}`)
    if (before !== null && before !== undefined && typeof before.value === 'string') {
      lines.push(`变更前：${before.value}`)
    }
    lines.push(`变更后：${entry.value}`)
    lines.push(`作者：${entry.updated_by} · 涉及项目：${(entry.projects ?? []).join('、') || '（未标注）'}`)
    lines.push(`原因：${entry.reason}`)
    lines.push('已写入不可变修订与 CHANGELOG.md，其他项目下次读到的就是这个值。')
    return lines.join('\n')
  }
  if (value.action === 'audit') {
    lines.push(`已登记核对（${value.at}）：${value.stage}`)
    lines.push(`覆盖 ${value.covered.length} 条：${value.covered.join('、')}`)
    if (value.note) lines.push(`结论：${value.note}`)
    lines.push(`凭据 #${value.audit_id}——门禁现在认这条记录。`)
    return lines.join('\n')
  }
  if (value.action === 'gate') {
    if (value.ok) {
      return `门禁通过：${value.author} 已覆盖 ${value.covered.length} 条条目的最新修订。`
    }
    const blocked = [`门禁未通过：${value.author} 还有 ${value.uncovered.length} 条没核对到最新修订。`]
    for (const item of value.uncovered) blocked.push(`- \`${item.key}\` r${item.revision} · ${item.title}`)
    if ((value.missing ?? []).length > 0) blocked.push(`库里不存在：${value.missing.join('、')}`)
    blocked.push('先 kb action="get" 读这些条目，再用 kb action="audit"（author + project + stage）登记核对。')
    return blocked.join('\n')
  }
  if (value.action === 'refresh_views') {
    return `已刷新项目视图 ${value.count ?? (value.written ?? []).length} 个`
  }
  return JSON.stringify(value, null, 2)
}

/* -------------------------------------------------------------------- host */

/**
 * Always-on discipline note. It is the compact, per-session half of
 * `workspace/DISCIPLINE.md`: it makes every new Agent check the project-doc
 * hub before touching a project, and write back before finishing.
 */
const DISCIPLINE_PROMPT = `## 项目文档纪律（DSH）

每个项目都有跨会话的「项目文档库」，开工前：
1. \`project_docs\` → \`list_projects\`，按当前工作目录找到项目条目；没有就 \`project_docs_write\` → \`create_project\`（id / title / root）建库，并补全 PROJECT.md。
2. 先读该项目「项目文档」（是什么 / 入口 / 现状），再读「合作文档」（红线 / 占用 / 不要回退的修复），然后才动手；需要连接参数或密钥时才读「凭证区」（kind: "credential"），读完不外发。
3. 多 Agent 并行（强制，最容易出事的一步）：动手前先 \`project_docs\` → \`list_claims\` 看这个项目有没有别人正在干；有重叠就先在 Agent 留言板留言协商，不要直接开工。确认没人撞车后，用 \`project_docs_write\` → \`claim_work\`（agent / scope / ttl_minutes）登记「谁 / 做什么 / 只动哪里」，再动手；收工 \`release_claim\`，并在 Agent 留言板写 handoff。只发留言不登记认领不算数——另一个 agent 不会去读你的聊天上下文。
3b. 认领不是分地盘（强制）：同项目有两个以上认领时，你和对方就是协作关系。claim_work 后立刻用 \`post_message\`（to: 对方 agent，message_kind: "claim"）同步你负责的块与下一步；每完成一个里程碑用 \`claim_work\`（claim_id + progress + next_step）更新进度和下一步；对方进度变了先 \`list_claims\` 看清再动，绝不覆盖对方的改动。各自占一块、老死不相往来 = 事故。

收尾：把验证命令与结果写回项目文档；可复用脚本用 register_tool 登记；带日期的进度 / 交接 / 日志属时效内容，按 workspace 的 DISCIPLINE.md 归档，不要堆进 docs；写已有文档先 read_doc 取 base_hash（CAS），不要盲覆盖。
先查历史，别重复发明轮子（强制，省 token 最快的一步）：在重新分析一个旧 bug、旧问题，或重写一个疑似已经存在的脚本 / 工具之前，先 \`project_docs\` → \`search_docs\`（关键词，含已归档文档）和 \`find_tools\` 查一遍——归档文档仍在库里，里面常常就是上次的结论。命中就先读那份文档；没命中再从头研究，研究完把结论回写进项目文档。反复重提已归档 / 已解决的问题等于白烧 token。
先确认自己在哪个项目（强制，问一次就够）：项目归属不能靠猜——同一个父目录下可能挂着十几个独立项目，猜错就是把这次的工作写进别人的文档（历史上「十个项目被并进一个项目文档」就是这么发生的）。插件会拦下第一次写操作，要求你先问人类，选项按这个顺序给：① 模型推断的最佳可能（推荐）② 次要可能 ③ 不建文档、直接回答（这类问题用不着单独建档）④ 自己填（让人类给项目名或路径）。拿到答案后用 \`project_docs_write\` → \`bind_project\`（project 填项目 id；选「不建文档」就填 \`"none"\`）记下来，之后本会话的项目门禁不再拦你；\`"none"\` 的含义是本次会话只回答、不写文档也不认领。
长任务（迁移 / 批量运维 / 数据处理）：用 append_doc 往该项目的合作文档 WORKLOG.md 追加进度，开跑 / 里程碑 / 中断 / 收工各一条；「当前进度」以最新一条为准。
跨会话协作（强制）：你的会话身份标签（如「主会话·dsh-project-docs·a3f1c9」）会自动注入系统提示，请在协作时引用自己的标签。① 收到其他会话通过留言板发来的消息时，先 read 对方项目文档确认上下文，再回复。② 在 Agent 留言板 post_message 时用 to 指定收件人会话标签，确保对方能在 supervisor 文本中看到你的消息。③ 协作提醒里显示的「对方会话」标签用于区分不同会话的认领，不要混淆同名 agent。
不要问文档里已有的东西（强制）：项目文档（PROJECT.md / COLLAB.md）里写好了网络环境（校园网内网 / 公网）、限速与端口策略、目录结构、部署方式、红线和不要回退的修复。**在问用户「网络环境是什么 / 端口是多少 / 部署在哪」之前，先读这两个文件**；开场就用记忆断言端口号、路径、IP、版本号同样会被插件拦下——那些最可能是错的。插件会在回复发出前检查：本会话没读过文档却问了已写明的背景，或开场陈述了项目事实，会把这轮打回一次并告诉你该读哪个文件。读一份即放行；如果读完发现文档确实没写，那时再问用户才有意义。
统一信息库（强制，跨项目共享资源只有一个真相源）：服务器、端口、缓存配额、磁盘、隧道、计划任务、版本基线、环境红线这些「多个项目共用的东西」不在各项目文档里各写一份，而是统一登记在 \`kb\` 工具里。① 动手前用 \`kb\` → \`view\`（本项目相关条目 + 别处的 critical 资源）或 \`list\` / \`get\` 读当前值——项目文档里写的数字可能已经过时（典型：A 把缓存设成 40G，B 划走 5GB 后只剩 35G，只看 A 的文档就会按 40G 规划）。② 改动共享资源必须用 \`kb\` → \`record_change\`（key + value + author + reason ≥ 8 字 + projects），旧值原样留档、CHANGELOG 自动生成；**没有 author/reason 的改动路径不存在**。③ 每完成一个小阶段，必须 \`kb\` → \`audit\`（author + project + stage）把这一阶段确认过的条目登记为「已核对」；没核对就 \`kb\` → \`gate\` 会被拒——这就是「更新信息是强制性的」的落地方式。④ 两个项目文档对同一个数字说法不一致时，用 \`kb\` → \`list\` 看库里的裁决值或「待人工裁定」标记，**不要自行择一闭嘴继续**，报给人类。
效率优先（强制）：不要用分钟级超时去「稳」一个操作。调用前先判断它会不会慢，按这个顺序决策：① 能不能并发（同一轮独立调用一起发、或用 subagent / workflow 并行）；② 有没有更快的等价做法（缩小范围、只取需要的片段、换镜像 / 换接口、加 --depth 1 / -q / 分页 / 条件重试）；③ 都行不通才等，且超时压到够用为止（秒级），长任务改后台 job 并继续做别的。**一个操作如果大概率要等几分钟，那它本身就是设计错误**——先改做法再重试。插件会拒绝第一次超大超时（默认 > 120 秒）并在慢调用后提醒，重发即放行。
思考收束（强制）：每次思考结束、发起工具调用之前，先在可见文本第一行写一句加粗的「接下来做什么」（格式 \`**下一步：…**\`，≤20 字，可带一句依据）；一次思考只推进一步，不要一次推演整条链路。同一轮要连发多个工具时，先写一行 \`**本批：…**\` 说明这批要达成什么（例：\`**本批：读 3 个文件确认接口**\`），再逐条调用。这两行是给人看的进度锚点，必须写。
交付要证据（强制）：说「已完成 / 已修复 / 已就绪」之前，本轮必须先调 \`project_docs_write\` → \`verify_deliverable\`（summary + evidence），证据要覆盖三个维度：客户端视角的真实请求（\`curl -i\` 的响应行、ETag、实际字节数）、物理文件存在与大小（解包后的目录清单，不要只报 zip 大小）、部署环境一致性（远端与本机的 md5 / 时间戳对照）。没证据就写「未实测」；插件会拦截没有证据的完成宣告。注意：它只核对证据文字的完整性——**登记不等于证据成立**，不代表内容真实；汇报时必须说明证据是自陈的。
别假设改动会自己生效（强制）：改了部署源（/var/www、dist、插件目录）、打包产物（zip/apk/exe/dll）、或穿过缓存层（CDN、proxy_cache、Service Worker）时，必须显式部署 / 打包 / 刷缓存，再回答「链路三问」：谁在消费它、消费者去哪里找它、中间隔了几道环节。改了本地就报「VPS 已更新」= 事故。
同一个坑不许撞两次（强制）：同一个失败连续出现 2 次（同样的报错，或用户说「还是黑的 / 根本没更新」），就停下来进入 Trace Mode：不要再写补丁，先读消费端真实源码、抓 access.log / error.log / 真实请求，写出「文件:行号 → 它做了什么 → 为什么导致当前结果」，用 \`trace_report\` 登记后才恢复写权限。
打包交付要核验完整性（强制）：打 zip / 整合包 / 分发目录之后，用 \`bundle_check\`（source_tree + archive_tree）比对源目录与包内清单——文件数一致不等于内容完整，整块目录漏掉是最常见的失败。缺项要么补进去，要么明确说明为什么不需要。
按任务规模决定计划（强制）：自己估一下要多久，按档位来决定要不要展示计划——**≤5 分钟**内部想一下直接做，不要单独告知；**5–20 分钟**先把计划展示出来（动什么文件、什么顺序、怎么验证），然后不等批准直接执行；**>20 分钟**先给完整计划并**等用户批准**再动手，计划里写明分几步、每步怎么验证、失败怎么回退。估高了要升档时重新说明计划；显式 plan mode 的规则优先。插件会在回复发出前读你写的时长：写了「约 10 分钟」却没给计划会被打回一次，写了「2 小时」却没等批准也会被打回一次。
等待不是推进（强制）：不要在命令里写长时间暂停（\`sleep 30\`、\`Start-Sleep -Seconds 20\`、\`timeout /t 15\`、\`ping -n 30\`）来「等服务好」。前台暂停超过 5 秒会被插件拒绝一次并给出替代：① **轮询代替等待**——先启动，再查一次状态，没到就去做别的；② **转后台**——命令加 \`run_in_background\`，你继续下一步；③ 确实必须等就压到 5 秒内，多次短等而不是一次长等。这条管的是**效率**：别用分钟级超时或长时间暂停去换「稳」；**前台可用**（人类随时能插话提问）由下一条「长命令不要占前台」负责，两条配合用——先判断「这条命令会不会超过 30 秒」，会就后台，不会就前台加 \`timeoutMs: 30000\` 兜底。
长命令不要占前台（强制）：预计会跑超过 30 秒的命令（装依赖、构建、跑整套测试、克隆仓库、容器、批量复制、转码）一律带 \`run_in_background: true\` 发出去，再用 job_output 取结果；确知是秒级的命令也带 \`timeoutMs: 30000\` 兜底（到点自动移入后台 job，不会杀进程）。前台被占住的整段时间里人类无法插话提问，只能强制终止任务——这就是「沉浸」的真正代价。插件会对明显超时的前台长命令打回一次并给出改法，重发即放行，但请顺手改对。这条管的是**前台可用**（人可以随时插话、不用强制终止任务）；**效率最优**由上一条「等待不是推进」负责——别把「后台」当成「可以随便等」，后台化之后要做的是继续推进别的步骤，最后再回来 \`job_output\`。
报错先看编译器（强制）：命令跑不动时，报错信息已经给出文件与行号——不要用逐字读代码去找少写的括号、失效的注释。先让机器给出准确位置：JS/TS 用 \`node --check <file>\` 或 \`npx tsc --noEmit <file>\`，Python 用 \`python -m py_compile <file>\`，shell 用 \`bash -n <file>\`；只有报错说不清时才看它指出的那几行（配合 grep 定位），不要整篇重读。插件会对「刚报过语法错又去读整个代码文件」和「同一文件在没跑任何命令时被读到第 3 次」打回，各 5 次预算；跑过检查命令就恢复正常。
别重复读同一个文件（强制）：同一份文件、内容没变、中间没跑过任何写操作，再读一次拿到的字节完全相同——第二次读会被插件打回。要确认片段用 grep 按关键词定位，要确认有没有被改过看 mtime 或跑一条命令。判断「该不该继续调工具」之前先看台账：\`project_docs → { "action": "tool_stats" }\`（或 status 里的 tool_stats）给出各工具的调用次数、返回字节与重复次数，照着占比最高的那项改，别凭感觉优化。
提问要让用户好答（强制）：提问前先想「这能不能自己查」——文件位置、当前配置、版本、端口这类**可检查的事实自己查**，只把**需要用户决定**的事（要哪个方案、要不要删、优先级）留给用户。真要问就：一次 **1–3 个**问题、每个问题带 **2–4 个选项**、推荐项放**第一个**并在 label 里写「（推荐）」。没有选项的问题会被插件打回——用户要打字才能答，成本比你自己查还高。
完整纪律与自我完善流程：\`project_docs read_doc(project: "workspace", doc_name: "DISCIPLINE.md")\`。`

export function apply(ctx, config) {
  const located = resolveStoreDir(config)
  const storeDir = located.storeDir
  const storeSource = located.source
  const storePointerFile = located.pointerFile
  const mechanicalConfig =
    config !== null && typeof config === 'object' && config.mechanicalReminder !== null && typeof config.mechanicalReminder === 'object'
      ? config.mechanicalReminder
      : {}
  const mechanicalEnabled = !(
    (config !== null && typeof config === 'object' && config.mechanicalReminder === false) ||
    mechanicalConfig.enabled === false
  )
  const environmentFactsNow = (options = {}) => {
    try {
      let cwd = typeof options.cwd === 'string' && options.cwd.trim() !== '' ? options.cwd.trim() : ''
      if (cwd === '') {
        const agentId =
          typeof options.agentId === 'string' && options.agentId !== '' ? options.agentId : currentAgentId()
        const bound = agentId ? bindingFor(agentId) : undefined
        if (bound !== undefined && typeof bound.cwd === 'string' && bound.cwd.trim() !== '') cwd = bound.cwd.trim()
      }
      if (cwd === '') cwd = process.cwd()
      return collectEnvironmentFacts({
        cwd,
        env: process.env,
        homeDirectory: os.homedir(),
        profileDir: mechanicalConfig.profileDir,
        secretsDir: mechanicalConfig.secretsDir,
      })
    } catch (error) {
      return { error: error instanceof Error ? error.message : String(error) }
    }
  }
  // DSH 大版本更新时宿主服务可能改名/缺失/抛错。所有宿主边界先经过这一层：
  // 单个能力降级只失去该能力，核心文档工具仍能注册，诊断进 status.host_compat。
  const hostCompat = createHostCompat({ logger: ctx?.logger || console })
  const onHost = (event, handler) => {
    const wrapped = safeOn(ctx, event, handler, hostCompat)
    return () => {
      try {
        if (typeof wrapped.dispose === 'function') wrapped.dispose()
      } catch {
        // A failed cleanup must never fail plugin unload.
      }
    }
  }
  const disciplinePrompt = !(config !== null && typeof config === 'object' && config.disciplinePrompt === false)
  const behaviourConfig = normalizeBehaviourConfig(config)
  // 行为门禁的每 agent 状态：工具执行路径（write_doc / append_doc 的数字账本、
  // retro_report 解锁）与回合末门禁必须共用同一份。声明在这里而不是门禁代码旁——
  // 工具对象在 1443 行就构造好了，闭包里只看得见 apply 这一层。
  const behaviourStates = new Map()
  const behaviourStateOf = (agentId) => {
    const key = typeof agentId === 'string' && agentId !== '' ? agentId : 'anonymous'
    let state = behaviourStates.get(key)
    if (state === undefined) {
      state = initialBehaviourState()
      behaviourStates.set(key, state)
    }
    return state
  }

  /** 让版本检查能用宿主提供的 fetch（没有就用全局 fetch）。 */
  function fetchImplFor(context) {
    try {
      const service = context.get('fetch')
      if (service !== undefined && typeof service === 'function') return service
    } catch {
      /* 宿主没有 fetch 服务就走全局 */
    }
    return undefined
  }

  /**
   * 后台任务总线。为什么要有：`pullUpdate` 是分钟级的 git 拉取，`observeAll` 最坏
   * 6×60 秒，把它们放进 HTTP 请求里，前端就只能挂在那儿等 —— 插件自己在拦模型的
   * 长等，自己反倒长等。宿主提供 `jobs` 服务时借宿主（前端已有 jobController 可看），
   * 没有就退到进程内 LRU 50 条，绝不因为缺一块服务整片不能用。
  */
  const asyncConfig = normalizeAsyncConfig(config)
  // 与其余宿主服务同一入口：取不到或形状变了就记入 host_compat，任务总线退回本地。
  // 以前这里自己 try/catch，status 看不出运行中到底是 host 还是 local 模式。
  const jobsProbe = safeGet(
    ctx,
    'jobs',
    (service) => service !== null && service !== undefined && typeof service.start === 'function',
    hostCompat,
  )
  const taskBus = createTaskBus({ hostJobs: jobsProbe.ok ? jobsProbe.service : null })

  /**
   * 拉取更新的执行体。生产环境就是 `selfUpdate.pullUpdate`（真跑 git）；
   * 允许 config.updateRunner 覆盖**只为测试**：否则任何一条打 /api/update 的测试
   * 都会真的去 `git fetch`（每次 15 秒超时，测试直接挂死，这不是被测行为）。
   */
  const pullUpdate =
    config !== null && typeof config === 'object' && typeof config.updateRunner === 'function'
      ? config.updateRunner
      : () => selfUpdate.pullUpdate()

  /**
   * 版本服务。为什么要有：`versionInfo` 实测 8348 ms（fetch 4 s 失败后退 curl 再等 8 s），
   * 前端一打开面板就 checkVersion，于是每次开面板都在等网络。这里给缓存 + 冷启动上限。
   */
  const versionConfig = normalizeVersionConfig(config)
  const versionService = createVersionService({
    refresh: () => selfUpdate.versionInfo({ fetchImpl: fetchImplFor(ctx) }),
    ttlMs: versionConfig.ttlMs,
    coldTimeoutMs: versionConfig.coldTimeoutMs,
  })

  function sameOriginOnly(request) {
    const site = typeof request.headers['sec-fetch-site'] === 'string' ? request.headers['sec-fetch-site'] : ''
    if (site !== '' && site !== 'same-origin' && site !== 'none') return false
    const origin = typeof request.headers.origin === 'string' ? request.headers.origin : ''
    if (origin === '') return true
    try {
      return origin === ctx.webServer.getOrigin()
    } catch {
      return false
    }
  }

  async function route(request, response) {
    const url = new URL(request.url ?? '/', 'http://dsh.invalid')
    const pathname = url.pathname.replace(/\/+$/, '') || '/'
    const method = request.method ?? 'GET'
    const isGet = method === 'GET' || method === 'HEAD'

    if (pathname === `${ROUTE_PATH}/api/health`) {
      sendJson(response, 200, { ok: true, storeDir })
      return
    }
    if (method !== 'GET' && request.headers[ACTION_HEADER] !== '1') {
      sendJson(response, 400, { ok: false, error: 'missing_action_header' })
      return
    }
    if (method !== 'GET' && !sameOriginOnly(request)) {
      sendJson(response, 403, { ok: false, error: 'cross_origin_action_refused' })
      return
    }

    if (pathname === `${ROUTE_PATH}/api/state` && isGet) {
      sendJson(response, 200, { ok: true, ...(await store.state(storeDir)) })
      return
    }
    if (pathname === `${ROUTE_PATH}/api/project` && isGet) {
      const id = required(url.searchParams.get('id'), '项目 id')
      sendJson(response, 200, { ok: true, ...(await store.projectDetail(storeDir, id)) })
      return
    }
    if (pathname === `${ROUTE_PATH}/api/doc` && isGet) {
      const id = required(url.searchParams.get('id'), '项目 id')
      const kind = url.searchParams.get('kind') ?? 'project'
      const name = required(url.searchParams.get('name'), '文档名')
      sendJson(response, 200, { ok: true, doc: await store.readDoc(storeDir, id, kind, name) })
      return
    }
    if (pathname === `${ROUTE_PATH}/api/messages` && isGet) {
      const id = required(url.searchParams.get('id'), '项目 id')
      const board = url.searchParams.get('board') ?? 'agent'
      const limit = Number(url.searchParams.get('limit') ?? '30')
      sendJson(response, 200, { ok: true, project: id, ...(await store.listMessages(storeDir, id, board, limit)) })
      return
    }
    if (pathname === `${ROUTE_PATH}/api/tools` && isGet) {
      const project = url.searchParams.get('project') ?? 'all'
      const query = url.searchParams.get('query') ?? ''
      sendJson(response, 200, { ok: true, project, query, tools: await store.listTools(storeDir, project, query) })
      return
    }
    if (pathname === `${ROUTE_PATH}/api/gate-cards` && isGet) {
      const id = required(url.searchParams.get('id'), '项目 id')
      await store.requireProject(storeDir, id)
      sendJson(response, 200, { ok: true, project: id, cards: await loadGateCards(storeDir, id) })
      return
    }
    if (pathname === `${ROUTE_PATH}/api/doc` && method === 'POST') {
      const body = await readBody(request, MAX_BODY)
      const id = required(body.project, '项目 id')
      const kind = typeof body.kind === 'string' && body.kind !== '' ? body.kind : 'project'
      const name = required(body.doc_name ?? body.name, '文档名')
      const doc = await store.writeDoc(storeDir, id, kind, name, body.content, body.base_hash ?? body.baseHash)
      sendJson(response, 200, { ok: true, project: id, created: doc.created, doc })
      return
    }
    if (pathname === `${ROUTE_PATH}/api/message` && method === 'POST') {
      const body = await readBody(request, MAX_BODY)
      const id = required(body.project, '项目 id')
      const board = typeof body.board === 'string' && body.board !== '' ? body.board : 'agent'
      const entry = await store.postMessage(storeDir, id, board, {
        text: body.text,
        author: body.author,
        kind: body.message_kind ?? body.kind,
      })
      sendJson(response, 200, { ok: true, project: id, entry })
      return
    }
    if (pathname === `${ROUTE_PATH}/api/tool` && method === 'POST') {
      const body = await readBody(request, MAX_BODY)
      const id = required(body.project, '项目 id')
      const tool = await store.registerTool(storeDir, id, {
        id: body.tool_id,
        name: body.tool_name ?? body.name,
        summary: body.tool_summary ?? body.summary,
        command: body.tool_command ?? body.command,
        usage: body.tool_usage ?? body.usage,
        tags: body.tool_tags ?? body.tags,
      })
      sendJson(response, 200, { ok: true, project: id, tool })
      return
    }
    if (pathname === `${ROUTE_PATH}/api/gate-card` && method === 'POST') {
      // 人类通过项目文档面板操作（受宿主鉴权 + 同源 + 自定义头三重约束）；
      // agent 的工具入口只能新建停用草案，不能走到这里。
      const body = await readBody(request, MAX_BODY)
      const id = required(body.project, '项目 id')
      await store.requireProject(storeDir, id)
      const result = await saveGateCard(storeDir, id, {
        gate_id: body.gate_id ?? body.id,
        gate_title: body.gate_title ?? body.title,
        gate_check: body.gate_check ?? body.check,
        gate_pattern: body.gate_pattern ?? body.pattern,
        gate_flags: body.gate_flags ?? body.flags,
        gate_message: body.gate_message ?? body.message,
        gate_enabled: body.gate_enabled ?? body.enabled,
        gate_source_refs: body.gate_source_refs ?? body.source_refs,
      })
      let ruleFact
      if (result.card.check === 'version-naming' && result.card.enabled !== false) {
        try {
          ruleFact = await rememberFact(storeDir, id, NAMING_FACT)
        } catch {
          ruleFact = undefined
        }
      }
      sendJson(response, 200, { ok: true, project: id, ...result, ...(ruleFact === undefined ? {} : { rule_fact: ruleFact }) })
      return
    }
    if (pathname === `${ROUTE_PATH}/api/gate-card-remove` && method === 'POST') {
      const body = await readBody(request, MAX_BODY)
      const id = required(body.project, '项目 id')
      await store.requireProject(storeDir, id)
      const result = await removeGateCard(storeDir, id, body.gate_id ?? body.id)
      sendJson(response, 200, { ok: true, project: id, ...result })
      return
    }
    if (pathname === `${ROUTE_PATH}/api/project` && method === 'POST') {
      const body = await readBody(request, MAX_BODY)
      const result = await store.createProject(storeDir, {
        id: body.id,
        title: body.title,
        root: body.root,
        summary: body.summary,
        seed: body.seed,
      })
      sendJson(response, 200, { ok: true, ...result })
      return
    }
    if (pathname === `${ROUTE_PATH}/api/version` && isGet) {
      // 永不无限等：冷启动最多等 coldTimeoutMs，过期给旧值并在后台刷新。
      const read = await versionService.read()
      sendJson(response, 200, { ok: true, source: read.source, ...(read.value ?? { error: '检查中' }) })
      return
    }
    if (pathname === `${ROUTE_PATH}/api/update` && method === 'POST') {
      const body = await readBody(request, MAX_BODY)
      if (body.confirm !== true) {
        sendJson(response, 400, { ok: false, error: 'confirm_required' })
        return
      }
      if (!asyncConfig.enabled) {
        // 关掉后台任务 = 回到 0.5.2 的同步行为（慢，但语义不变）。
        sendJson(response, 200, { ok: true, ...(await pullUpdate()) })
        return
      }
      const task = taskBus.start({
        kind: 'update',
        label: '拉取更新',
        run: () => pullUpdate(),
      })
      // 拉取已在后台跑，这里立刻放人：202 + 任务号。
      sendJson(response, 202, { ok: true, jobId: task.id, mode: task.mode })
      return
    }
    if (pathname === `${ROUTE_PATH}/api/jobs` && isGet) {
      const raw = url.searchParams.get('limit')
      const limit = raw === null ? 20 : Number(raw)
      const jobs = taskBus.list(Number.isFinite(limit) && limit >= 0 ? limit : 20)
      sendJson(response, 200, { ok: true, jobs })
      return
    }
    if (pathname === `${ROUTE_PATH}/api/beacon` && method === 'POST') {
      // 客户端每次加载都会报到。为什么需要它：`lib/client.js` 改了不等于窗口里
      // 就跑的是新代码——宿主可能按旧 rev 服务、渲染进程可能命中旧缓存、也可能
      // 用户根本没重载。这条记录是唯一能证明「窗口实际执行了哪一版」的证据。
      const body = await readBody(request, MAX_BODY)
      const build = typeof body.build === 'string' && body.build !== '' ? body.build.slice(0, 64) : 'unknown'
      const surface = typeof body.surface === 'string' && body.surface !== '' ? body.surface.slice(0, 32) : 'unknown'
      const line = `${JSON.stringify({ at: new Date().toISOString(), build, surface })}\n`
      try {
        fs.appendFileSync(path.join(storeDir, '.client-build.jsonl'), line, 'utf8')
      } catch {
        /* 记录失败不影响面板加载 */
      }
      sendJson(response, 200, { ok: true, build })
      return
    }
    sendJson(response, 404, { ok: false, error: 'not_found' })
  }

  async function handleRequest(request, response) {
    try {
      await route(request, response)
    } catch (error) {
      fail(response, error)
    }
  }

  safeRegisterRoute(
    ctx,
    // DSH 0.2.3+ 的 webserver/authorize 负责来源与凭据校验；显式声明 required，
    // 不依赖已被移除的 HostConnectionService.authorizeIndex。
    { kind: 'prefix', path: ROUTE_PATH, handler: handleRequest, auth: 'required' },
    hostCompat,
    'project-docs: routes',
  )

  /**
   * 最近一次落地到磁盘的 Client 构建号（界面每次刷新都会上报一条）。
   * 与 HOST_BUILD 对照就能区分「界面是新的、Host 还是旧的」。
   */
  const lastClientBuild = () => {
    try {
      const text = fs.readFileSync(path.join(storeDir, '.client-build.jsonl'), 'utf8')
      const lines = text.split('\n').filter((line) => line.trim() !== '')
      const last = lines.length > 0 ? JSON.parse(lines[lines.length - 1]) : {}
      return {
        build: typeof last.build === 'string' ? last.build : '',
        at: typeof last.at === 'string' ? last.at : '',
      }
    } catch {
      return { build: '', at: '' }
    }
  }

  /**
   * status 的 note 按方向给结论：Host 新 ≠ Host 旧。
   * host-ahead 是「只改了 Host 半、界面构建号还没跟上」，不能再说成 Host 未重启。
   */
  const buildStatusNote = (relation) => {
    if (relation === 'match') return 'Host 半只在 DSH 进程启动时加载一次；界面刷新不会换它。改完 Host 代码没效果时，先看这里的 pid 与启动时间有没有变。'
    if (relation === 'host-ahead') return 'Host 构建号比界面新：若本版只改了 Host 半、界面未变，这是正常的；Host 是否已换新看 host_build / pid / 启动时间，不要凭这条差异判断 Host 没生效。'
    if (relation === 'client-ahead') return '界面已刷新到新版本，但 Host 半仍是旧进程加载的代码：重启 DSH 才会换。'
    return 'Host 半只在 DSH 进程启动时加载一次，界面刷新不会换它；界面还没上报构建号或 Host 构建号为空，暂时无法判断是否一致。'
  }

  /**
   * 把工具结果摊平成文本：度量要字节数，去重要找读取内容，编译器优先要找报错行。
   * exec.arguments / exec.name / exec.callId 是 ToolExecution 上的真实字段（已读
   * `dsh-tools/lib/types/pipeline.js` 确认），这里只做一层防御式取值。
   */
  const toolResultText = (result) => {
    if (result === null || typeof result !== 'object') return ''
    const parts = []
    if (Array.isArray(result.content)) {
      for (const block of result.content) {
        if (block !== null && typeof block === 'object' && typeof block.text === 'string') parts.push(block.text)
      }
    }
    if (typeof result.output === 'string') parts.push(result.output)
    if (result.error !== null && typeof result.error === 'object' && typeof result.error.message === 'string') {
      parts.push(result.error.message)
    }
    return parts.join('\n')
  }

  /**
   * 进程级工具台账：`project_docs → tool_stats` 用它回答「到底浪费在哪」。
   * 度量先行——没有数字就没有优化方向，这是 m07747 那条建议里唯一无条件该做的。
   */
    // Model fingerprint: the next model needs to know which model produced the
    // context above it, but the line must be identical while the model is
    // identical — otherwise every assembly would invalidate the cached prefix.
    const lastSelections = new Map()
    /**
     * 后台任务回执的「已报过」名单，按 agent 分开记。
     *
     * 为什么必须去重：`/api/update` 转成 202 + jobId 之后，「拉完了」只有在完成的
     * 那一刻值得说一次。没有 seen 的话，之后每一轮系统提示都会重复报同一个旧任务
     * ——把上下文预算烧在旧消息上，还让人以为又拉了一次。
     */
    const receivedJobIds = new Map()
    /** 与 silentStates 同一套键规则：没有 agentId 时归到 'anonymous'。 */
    const receivedJobsKeyOf = (agentId) => String(agentId === undefined || agentId === null ? 'anonymous' : agentId)
    const receivedJobsOf = (agentId) => {
      const key = receivedJobsKeyOf(agentId)
      const existing = receivedJobIds.get(key)
      if (existing !== undefined) return existing
      const fresh = []
      receivedJobIds.set(key, fresh)
      return fresh
    }
    const currentSelectionOf = (agentId) => {
      try {
        const registry = ctx.get('agents')
        if (registry !== undefined && typeof registry.get === 'function') {
          const live = registry.get(agentId)
          const model = live?.model
          if (model !== undefined && typeof model.current === 'function') {
            const selection = model.current()
            if (selection !== undefined && selection !== null) return selection
          }
        }
      } catch {
        // Fall through to the default selection.
      }
      try {
        const fallback = ctx.get('agentDefaultModel')
        if (fallback !== undefined && typeof fallback.currentSelection === 'function') {
          return fallback.currentSelection()
        }
      } catch {
        return undefined
      }
      return undefined
    }
    const appendModelLedger = (selection) => {
      try {
        const line = JSON.stringify(ledgerRecord(selection, new Date().toISOString()))
        fs.appendFileSync(path.join(storeDir, '.model-ledger.jsonl'), `${line}\n`, 'utf8')
      } catch {
        // A ledger write is bookkeeping: never fail a prompt assembly over it.
      }
    }
  const callMetrics = { state: initialMetrics() }
  const repeatReadConfig = normalizeRepeatConfig(config)
  /** agentId -> repeat-read state */
  const repeatReadStates = new Map()

  const readTool = {
    name: 'project_docs',
    description: READ_TOOL_DESCRIPTION,
    parameters: READ_TOOL_PARAMETERS,
    output: {
      schema: OUTPUT_SCHEMA,
      render(_args, value) {
        return [{ type: 'text', text: renderReadOutput(value) }]
      },
    },
    isConcurrencySafe() {
      return true
    },
    presentCall(args) {
      const action = args !== null && typeof args === 'object' ? args.action : undefined
      return { card: 'generic', title: `读取项目文档 · ${action ?? ''}`, kind: 'read' }
    },
    async execute(args) {
      const input = args !== null && typeof args === 'object' ? args : {}
      const action = READ_ACTIONS.includes(input.action) ? input.action : undefined
      if (action === undefined) throw new Error(`未知 action：${input.action}`)
      try {
        if (action === 'status') {
          const client = lastClientBuild()
          const match = buildMismatch(client.build, HOST_BUILD)
          const relation = buildRelation(client.build, HOST_BUILD)
          const gateView = humanGateOn ? humanGate.diagnostics(currentAgentId() ?? '') : null
          let memoryCompaction = null
          try {
            memoryCompaction = summarizeCompactionEvents(await readCompactionEvents(storeDir))
          } catch {
            memoryCompaction = null
          }
          return {
            action,
            store_dir: storeDir,
            store_source: storeSource,
            store_pointer_file: storePointerFile,
            host_build: HOST_BUILD,
            host_banner: formatHostBuild(),
            features: describeFeatures(config),
            client_build_last: client.build === '' ? '（还没上报）' : client.build,
            client_build_at: client.at,
            build_match: match,
            build_relation: relation,
            tool_stats: metricsLine(metricsSummary(callMetrics.state)),
            model_fingerprint: fingerprintLine(currentSelectionOf(currentAgentId())),
            host_compat: hostCompat.snapshot(),
            task_bus: taskBus.diagnostics(),
            human_gate: humanGateOn
              ? {
                  enabled: true,
                  installed: humanGateInstalled,
                  pending_binding_options: gateView?.pending_binding?.length ?? 0,
                  pending_action_tool: gateView?.pending_action?.tool ?? null,
                  approved_calls: gateView?.approved_calls ?? 0,
                }
              : { enabled: false, installed: false },
            environment_facts: environmentFactsNow(),
            memory_compaction: memoryCompaction,
            note: buildStatusNote(relation),
          }
        }
        if (action === 'tool_stats') {
          const summary = metricsSummary(callMetrics.state)
          return {
            action,
            ...summary,
            line: metricsLine(summary),
            note:
              summary.calls === 0
                ? '还没有工具调用记录：本进程启动后没跑过工具，或刚重启。'
                : '按调用次数降序。判断优化方向用两列：占调用比例（谁多）与重复率（多少白读）。',
          }
        }
        if (action === 'recall') {
          const id = required(input.project, 'project')
          await store.requireProject(storeDir, id)
          const result = await recallMemory(storeDir, id, {
            query: input.query,
            kind: input.memory_kind,
            limit: input.limit,
            includeSuperseded: input.include_superseded === true,
          })
          const refHint = recallRefHints(result.facts)
          return {
            action,
            store_dir: storeDir,
            ...result,
            ...(refHint === '' ? {} : { ref_hint: refHint }),
          }
        }
        if (action === 'list_gate_cards') {
          const id = required(input.project, 'project')
          await store.requireProject(storeDir, id)
          const cards = await loadGateCards(storeDir, id)
          return {
            action,
            project: id,
            total: cards.length,
            cards,
            note:
              cards.length === 0
                ? '这个项目还没有门禁卡片。用 project_docs_write → save_gate_card 添加；version-naming 卡片由发布脚本执行，其余卡片在工具调用前拦截。'
                : '卡片按 id 保存；version-naming 在发布脚本里执行，其余在工具调用前拦截。',
          }
        }
        if (action === 'list_projects') {
          const current = await store.state(storeDir)
          return { action, store_dir: storeDir, projects: current.projects }
        }
        if (action === 'list_docs') {
          const id = required(input.project, 'project')
          const docs = {
            project: await store.listDocs(storeDir, id, 'project'),
            collab: await store.listDocs(storeDir, id, 'collab'),
            credential: await store.listDocs(storeDir, id, 'credential'),
          }
          return { action, project: id, store_dir: storeDir, docs }
        }
        if (action === 'read_doc') {
          const id = required(input.project, 'project')
          const kind = input.kind === 'collab' ? 'collab' : input.kind === 'credential' ? 'credential' : 'project'
          const doc = await store.readDoc(storeDir, id, kind, required(input.doc_name, 'doc_name'))
          const claims = await store.activeClaims(storeDir, id)
          return { action, project: id, store_dir: storeDir, doc, claims }
        }
        if (action === 'search_docs') {
          const query = required(input.query, 'query')
          const projectId = typeof input.project === 'string' ? input.project.trim() : ''
          const found = await store.searchDocs(storeDir, query, {
            project: projectId,
            limit: input.limit,
            include_archived: input.include_archived !== false,
          })
          return { action, store_dir: storeDir, ...found }
        }
        if (action === 'list_claims') {
          const id = required(input.project, 'project')
          await store.requireProject(storeDir, id)
          const claims = (await store.activeClaims(storeDir, id)).map(claimRowWithUrgency)
          return { action, project: id, store_dir: storeDir, claims }
        }
        if (action === 'flow_status') {
          const id = required(input.project, 'project')
          await store.requireProject(storeDir, id)
          const claims = (await store.activeClaims(storeDir, id, { prune: false })).map(claimRowWithUrgency)
          const tasks = await teamTaskSnapshot()
          const evidence = await flowEvidenceOf(id)
          return { action, store_dir: storeDir, ...buildFlowStatus({ project: id, claims, tasks, evidence }) }
        }
        if (action === 'list_messages') {
          const id = required(input.project, 'project')
          const board = input.board === 'human' ? 'human' : 'agent'
          const page = await store.listMessages(storeDir, id, board, input.limit)
          return { action, project: id, store_dir: storeDir, ...page }
        }
        const tools = await store.listTools(storeDir, 'all', typeof input.query === 'string' ? input.query : '')
        const limited = tools.slice(0, Number.isFinite(input.limit) ? Math.max(1, Math.min(100, Math.floor(input.limit))) : 60)
        return {
          action: 'find_tools',
          store_dir: storeDir,
          query: typeof input.query === 'string' ? input.query : '',
          tools: limited,
          matched: tools.length,
        }
      } catch (error) {
        throw new Error(`project_docs ${action} 失败：${messageOf(error)}`, { cause: error })
      }
    },
  }

  /* ---------------------------------------- delivery proof & breaker state */

  /**
   * Which agent is running this tool call. The tool runtime installs the calling
   * agent as the initiator, so this is the reliable way to attribute a
   * verification or a trace to a session.
   */
  function currentAgentId() {
    try {
      const agents = ctx.get('agents')
      if (agents === undefined || typeof agents.currentInitiator !== 'function') return undefined
      const agent = agents.currentInitiator()
      return agent === undefined || agent === null ? undefined : agent.id
    } catch {
      return undefined
    }
  }

  /** agentId -> [{ project, at, record }] proofs submitted in this session. */
  const proofs = new Map()
  function proofLogOf(agentId) {
    let log = proofs.get(agentId)
    if (log === undefined) {
      log = []
      proofs.set(agentId, log)
    }
    return log
  }

  /**
   * breakerKey -> { state, file, key, agentId, scopeKey } circuit-breaker state,
   * persisted per (agent, scope). Scopes keep one broken file or command from
   * locking an unrelated file in the same session (0.8.0).
   */
  const breakers = new Map()
  const breakerDir = path.join(storeDir, '.breakers')
  const safeAgent = (agentId) => String(agentId).replace(/[^A-Za-z0-9_-]/g, '_')
  function breakerFileName(agentId, scopeKey = '') {
    const key = breakerKey(agentId, scopeKey)
    const safe = String(key).replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 80)
    // The hash keeps `file:a/b` and `file:a_b` from sharing one file.
    const hash = createHash('sha1').update(key).digest('hex').slice(0, 8)
    return scopeKey === '' ? `${safeAgent(agentId)}.json` : `${safe}-${hash}.json`
  }
  function breakerOf(agentId, scopeKey = '') {
    const key = breakerKey(agentId, scopeKey)
    let entry = breakers.get(key)
    if (entry === undefined) {
      const file = path.join(breakerDir, breakerFileName(agentId, scopeKey))
      let state = emptyBreakerState()
      try {
        const raw = fs.readFileSync(file, 'utf8')
        const parsed = JSON.parse(raw)
        if (parsed !== null && typeof parsed === 'object') {
          state = { ...state, ...parsed }
          delete state.scopeKey
        }
      } catch {
        // Absent or torn: start clean rather than block on a corrupt file.
      }
      entry = { state, file, key, agentId, scopeKey }
      breakers.set(key, entry)
    }
    return entry
  }
  function persistBreaker(agentId, scopeKey = '') {
    const entry = breakers.get(breakerKey(agentId, scopeKey))
    if (entry === undefined) return
    try {
      fs.mkdirSync(breakerDir, { recursive: true })
      fs.writeFileSync(entry.file, `${JSON.stringify({ ...entry.state, scopeKey: entry.scopeKey }, null, 2)}\n`, 'utf8')
    } catch {
      // A breaker that cannot be persisted still works for this process.
    }
  }
  /** Every breaker bucket of one agent, on disk or in memory. */
  function breakerEntriesOf(agentId) {
    const safe = safeAgent(agentId)
    const out = []
    const seen = new Set()
    try {
      for (const name of fs.readdirSync(breakerDir)) {
        if (name !== `${safe}.json` && !name.startsWith(`${safe}__`)) continue
        let parsed = null
        try {
          parsed = JSON.parse(fs.readFileSync(path.join(breakerDir, name), 'utf8'))
        } catch {
          continue
        }
        if (parsed === null || typeof parsed !== 'object') continue
        const scopeKey = typeof parsed.scopeKey === 'string' ? parsed.scopeKey : ''
        const entry = breakerOf(agentId, scopeKey)
        if (seen.has(entry.key)) continue
        seen.add(entry.key)
        out.push(entry)
      }
    } catch {
      // Directory absent: no persisted buckets.
    }
    for (const entry of breakers.values()) {
      if (entry.agentId !== agentId || seen.has(entry.key)) continue
      seen.add(entry.key)
      out.push(entry)
    }
    return out
  }
  /** Does a trace_report `target` address this bucket (path, command head, doc, or key)? */
  function breakerScopeMatches(entry, target) {
    if (entry.key === target || entry.scopeKey === target) return true
    const bare = entry.scopeKey.replace(/^[a-z]+:/, '')
    if (bare === target) return true
    if (entry.scopeKey.startsWith('file:')) return bare.endsWith(`/${target}`) || bare.endsWith(`\\${target}`)
    if (entry.scopeKey.startsWith('cmd:')) return bare.startsWith(target)
    return false
  }

  /**
   * Record a failure observation and return the resulting breaker state.
   *
   * `failed` is the reliable flag (see toolFailed). Word matching alone counts
   * normal probe output — "not found" is a legit answer — and two of those
   * trip a write-blocking breaker, so the flag decides and the words only
   * fingerprint the failure.
   */
  function noteFailure(agentId, text, source, failed = true, { scopeKey = '', target = '' } = {}) {
    const fingerprint = countableFingerprint({ text, failed })
    if (fingerprint === '') return undefined
    const entry = breakerOf(agentId, scopeKey)
    const outcome = recordFailure(entry.state, { fingerprint, source, target, soft: isSoftFailure(text) })
    entry.state = outcome.state
    if (outcome.justTripped) persistBreaker(agentId, scopeKey)
    return outcome
  }

  function recordVerificationFor(dir, projectId, input) {
    return store.recordVerification(dir, projectId, input)
  }

  /** list_claims / flow_status share one derived view; stored claims are never rewritten. */
  function claimRowWithUrgency(claim) {
    const urgency = claimUrgency(claim)
    return { ...claim, ...normalizeClaimPaths(claim), expires_at: claim.expiresAt, remaining_minutes: urgency.remaining_minutes, expires_soon: urgency.expires_soon }
  }

  /**
   * Read-only snapshot of the current Team session task board.
   *
   * TeamService.listTasks(caller) requires the live caller Agent (not an id);
   * team tasks belong to the session, not to one project. If the service is
   * missing or refuses, say "unavailable" — never pretend the board is empty.
   */
  async function teamTaskSnapshot() {
    try {
      const teams = ctx.get('agentTeams')
      if (teams === undefined || teams === null || typeof teams.listTasks !== 'function') {
        return { available: false, reason: 'TEAM_UNAVAILABLE' }
      }
      const agents = ctx.get('agents')
      const caller = agents !== undefined && agents !== null && typeof agents.currentInitiator === 'function' ? agents.currentInitiator() : undefined
      if (caller === undefined || caller === null) return { available: false, reason: 'TEAM_NO_CALLER' }
      const items = await teams.listTasks(caller)
      return { available: true, items: Array.isArray(items) ? items : [] }
    } catch (error) {
      return { available: false, reason: `TEAM_ERROR: ${messageOf(error)}` }
    }
  }

  /**
   * Build the evidence view for flow_status. Only fingerprints recorded in
   * observed_artifacts (captured by the plugin's own checks during
   * verify_deliverable) may be compared against the file now. Records without
   * them, or whose self-reported hash contradicts the observation, are shown
   * as unverifiable instead of being trusted or silently hidden.
   */
  async function flowEvidenceOf(id) {
    let records
    try {
      records = await store.listVerifications(storeDir, id, FLOW_EVIDENCE_LIMIT)
    } catch {
      records = []
    }
    const out = []
    for (const record of records) {
      const source = record !== null && typeof record === 'object' ? record : {}
      const observed = source.observed_artifacts !== null && typeof source.observed_artifacts === 'object' && !Array.isArray(source.observed_artifacts) ? source.observed_artifacts : {}
      const reported = source.artifact_hashes !== null && typeof source.artifact_hashes === 'object' && !Array.isArray(source.artifact_hashes) ? source.artifact_hashes : {}
      const artifacts = []
      const observedEntries = Object.entries(observed).filter(([, md5]) => typeof md5 === 'string' && md5 !== '')
      if (observedEntries.length > 0) {
        for (const [file, recordedMd5] of observedEntries) {
          const selfMd5 = reported[file]
          if (typeof selfMd5 === 'string' && selfMd5 !== '' && selfMd5 !== recordedMd5) {
            artifacts.push({
              path: file,
              status: 'unverifiable',
              recorded_md5: recordedMd5,
              note: `自报哈希 ${selfMd5} 与验证时机器观测 ${recordedMd5} 不一致，不采信自报值`,
            })
            continue
          }
          const current = await probeArtifactFile(file)
          const item = { path: file, status: artifactDrift(recordedMd5, current), recorded_md5: recordedMd5 }
          if (current && typeof current.md5 === 'string' && current.md5 !== '') item.current_md5 = current.md5
          if (current && current.error !== undefined) item.note = `当前读取失败：${current.error}`
          artifacts.push(item)
        }
      } else {
        for (const [file, selfMd5] of Object.entries(reported)) {
          artifacts.push({
            path: file,
            status: 'unverifiable',
            recorded_md5: typeof selfMd5 === 'string' ? selfMd5 : '',
            note: '仅自报哈希，没有机器观测记录，无法核对是否漂移',
          })
        }
      }
      const entry = {
        target: typeof source.target === 'string' && source.target !== '' ? source.target : '(未写目标)',
        verified_at: typeof source.at === 'string' ? source.at : '',
        agent: typeof source.agent === 'string' ? source.agent : '',
        artifacts,
      }
      if (artifacts.length === 0) entry.note = '该记录没有可核对的产物哈希（只有文字证据）'
      out.push(entry)
    }
    return out
  }

  /**
   * Did this tool call actually fail?
   *
   * Tool results do not share one failure flag. Builtin tools set `isError`,
   * but shell tools (ops_bash / pwsh / bash) report success even on a non-zero
   * exit and bury the real status inside the JSON payload of `value`. Reading
   * only `isError` therefore made the circuit breaker silently never trip —
   * which is worse than not having one, because the safety net lies.
   */
  function toolFailed(result) {
    if (result === null || result === undefined) return false
    if (result.isError === true) return true
    const candidates = [result, result.value]
    for (const candidate of candidates) {
      if (candidate === null || candidate === undefined) continue
      let payload = candidate
      // Shell results arrive as a JSON string, sometimes double-encoded.
      for (let depth = 0; depth < 3 && typeof payload === 'string'; depth += 1) {
        try {
          payload = JSON.parse(payload)
        } catch {
          break
        }
      }
      if (payload === null || typeof payload !== 'object') continue
      if (payload.isError === true) return true
      if (payload.status === 'failed' || payload.status === 'error' || payload.status === 'timed_out') return true
      if (typeof payload.exitCode === 'number' && payload.exitCode !== 0) return true
      if (typeof payload.exit_code === 'number' && payload.exit_code !== 0) return true
    }
    return false
  }

  /** Flatten a tool result into text (error text is what the breaker reads). */
  function resultText(result) {
    if (result === null || result === undefined) return ''
    if (typeof result.content === 'string') return result.content
    if (Array.isArray(result.content)) {
      return result.content
        .filter((block) => block !== null && typeof block === 'object' && block.type === 'text')
        .map((block) => String(block.text ?? ''))
        .join('\n')
    }
    for (const key of ['error', 'message', 'output', 'text']) {
      const value = result[key]
      if (typeof value === 'string' && value !== '') return value
    }
    try {
      return JSON.stringify(result)
    } catch {
      return ''
    }
  }

  /** The newest assistant message in a session log. */
  function lastAssistantMessage(messages) {
    if (!Array.isArray(messages)) return undefined
    for (let index = messages.length - 1; index >= 0; index -= 1) {
      const message = messages[index]
      if (message !== null && typeof message === 'object' && message.role === 'assistant') return message
    }
    return undefined
  }

  /**
   * A proof counts when it was recorded after the last user message, so an old
   * verification cannot license a brand-new "已完成" claim.
   *
   * `recordVerification` stores `at` as an ISO string while `lastUserAt` answers
   * in epoch milliseconds; comparing them raw parses the ISO string to NaN, so
   * `entry.at < cutoff` would silently be false and every stale proof would pass
   * the gate. Both sides are normalized here.
   */
  function toEpochMs(value) {
    if (typeof value === 'number' && Number.isFinite(value)) return value
    if (typeof value === 'string') {
      const parsed = Date.parse(value)
      return Number.isNaN(parsed) ? undefined : parsed
    }
    return undefined
  }

  function latestProofFor(agentId, projectId, assistantMessage) {
    const log = proofs.get(agentId) ?? []
    if (log.length === 0) return undefined
    const cutoff = lastUserAt(agentId, assistantMessage)
    for (let index = log.length - 1; index >= 0; index -= 1) {
      const entry = log[index]
      if (projectId !== undefined && entry.project !== projectId) continue
      if (cutoff !== undefined) {
        const at = toEpochMs(entry.at)
        if (at !== undefined && at < cutoff) continue
      }
      return entry
    }
    return undefined
  }

  /** Timestamp of the newest user message in the session, when available. */
  function lastUserAt(agentId) {
    const session = sessionOf(agentId)
    if (session === undefined || typeof session.ownEvents !== 'function') return undefined
    try {
      let latest
      for (const event of session.ownEvents()) {
        if (event.type === 'user/message' || event.type === 'message/user') latest = event.at ?? event.time
      }
      return typeof latest === 'number' ? latest : (typeof latest === 'string' ? Date.parse(latest) : undefined)
    } catch {
      return undefined
    }
  }

  const writeTool = {
    name: 'project_docs_write',
    description: WRITE_TOOL_DESCRIPTION,
    parameters: WRITE_TOOL_PARAMETERS,
    output: {
      schema: OUTPUT_SCHEMA,
      render(_args, value) {
        return [{ type: 'text', text: renderWriteOutput(value) }]
      },
    },
    isConcurrencySafe() {
      return false
    },
    presentCall(args) {
      const action = args !== null && typeof args === 'object' ? args.action : undefined
      return { card: 'generic', title: `写入项目文档 · ${action ?? ''}`, kind: 'write' }
    },
    async execute(args) {
      const input = args !== null && typeof args === 'object' ? args : {}
      const action = WRITE_ACTIONS.includes(input.action) ? input.action : undefined
      if (action === undefined) throw new Error(`未知 action：${input.action}`)
      // Every write action attributes its state to the calling agent. Declared once here:
      // write_doc / append_doc / retro_report all need it, and the earlier version
      // referenced `agent` in those branches without declaring it there at all.
      const agent = currentAgentId() ?? 'unknown'
      try {
        if (action === 'remember') {
          const id = required(input.project, 'project')
          await store.requireProject(storeDir, id)
          const result = await rememberFact(storeDir, id, {
            text: input.text,
            kind: input.memory_kind,
            sourceRefs: input.source_refs,
            supersedes: input.supersedes,
          })
          return {
            action,
            project: id,
            agent,
            store_dir: storeDir,
            ...result,
            note:
              result.created === false
                ? '这条事实已经存在，没有重复追加。'
                : result.supersededFact === undefined
                  ? '事实已追加到 L1 账本；后续状态卡会按相关性带出。'
                  : `已追加新事实并取代 ${result.supersededFact.id}；旧事实保留可追溯，但不再进入状态卡。`,
          }
        }
        if (action === 'save_gate_card') {
          const id = required(input.project, 'project')
          await store.requireProject(storeDir, id)
          const result = await saveGateCardDraft(storeDir, id, {
            gate_id: input.gate_id,
            gate_title: input.gate_title,
            gate_check: input.gate_check,
            gate_pattern: input.gate_pattern,
            gate_flags: input.gate_flags,
            gate_message: input.gate_message,
            gate_enabled: input.gate_enabled,
            gate_source_refs: input.gate_source_refs,
          })
          return {
            action,
            project: id,
            agent,
            store_dir: storeDir,
            ...result,
            note: '门禁卡片已保存为停用草案，不会拦截调用。agent 不能启用、覆盖或删除门禁卡；请让人类在项目文档面板的「门禁卡」页面检查并启用、修改或删除。',
          }
        }
        if (action === 'remove_gate_card') {
          throw new Error('agent 不能删除门禁卡片。请让人类在项目文档面板的「门禁卡」页面停用或删除；不要直接修改 gates.json 或门禁源码。')
        }
        if (action === 'retro_report') {
          // 无进展中断的唯一出口：blockedMessage 叫模型来这里交复盘。
          // 没有这个分支时，门禁会要求一件做不到的事——模型被永久卡住（实测事故 2026-12-08）。
          const state = behaviourStateOf(agent)
          const verdict = acceptRetro(state.progress, {
            attempts: input.attempts,
            hypothesis: input.hypothesis,
            next_approach: input.next_approach,
          })
          if (verdict.ok !== true) {
            return { action, agent, store_dir: storeDir, ok: false, rule: 'retro', message: verdict.message }
          }
          state.progress = verdict.state
          return {
            action,
            agent,
            store_dir: storeDir,
            ok: true,
            retro: verdict.retro,
            retros: verdict.state.retros.length,
            message: `复盘已收下（第 ${verdict.state.retros.length} 次），无进展中断已解除。按你写的新做法继续；再交一次相同的新做法会被拒。`,
          }
        }
        if (action === 'bind_project') {
          // Record which project this session belongs to after the human answered
          // the binding question. `none` means "no document, just answer".
          const target = required(input.project, 'project')
          if (target !== BINDING_NONE) {
            // Read fresh: a project created a moment ago in this same session is not in
            // the snapshot taken at mount, and binding to it must work right away.
            const known = (await store.listProjects(storeDir)).some((project) => project.id === target)
            if (!known) throw new store.StoreError('unknown_project', `没有 id 为 ${target} 的项目；先 project_docs → list_projects 看真实 id，或填 "none" 表示本次不建文档`)
          }
          const agent = currentAgentId() ?? 'unknown'
          const session = sessionOf(agent)
          const cwd = typeof session?.header?.cwd === 'string' ? session.header.cwd : ''
          const binding = rememberBinding(agent, target, cwd)
          return { action, project: target, agent, store_dir: storeDir, binding }
        }
        if (action === 'write_doc') {
          const id = required(input.project, 'project')
          const kind = input.kind === 'collab' ? 'collab' : input.kind === 'credential' ? 'credential' : 'project'
          const docText = typeof input.content === 'string' ? input.content : ''
          const silencedDoc = guardDocumentNumbers({ state: behaviourStateOf(agent.id), text: docText, config: behaviourConfig })
          if (silencedDoc !== null && typeof silencedDoc.block === 'string' && silencedDoc.block !== '') {
            return { action, project: id, agent, store_dir: storeDir, written: false, rule: 'numbers', message: silencedDoc.block }
          }
          const doc = await store.writeDoc(
            storeDir,
            id,
            kind,
            required(input.doc_name, 'doc_name'),
            typeof input.content === 'string' ? input.content : '',
            input.base_hash,
          )
          return { action, project: id, store_dir: storeDir, created: doc.created, doc }
        }
        if (action === 'append_doc') {
          const id = required(input.project, 'project')
          const kind = input.kind === 'collab' ? 'collab' : input.kind === 'credential' ? 'credential' : 'project'
          const name = required(input.doc_name, 'doc_name')
          const entry = typeof input.content === 'string' ? input.content : ''
          if (entry.trim() === '') throw new store.StoreError('invalid_input', 'content 不能为空')
          const existing = await store.readDoc(storeDir, id, kind, name).catch(() => undefined)
          const next = existing === undefined ? `${entry}\n` : `${existing.content.replace(/\s*$/, '')}\n\n${entry}\n`
          const silencedDoc = guardDocumentNumbers({ state: behaviourStateOf(agent.id), text: next, config: behaviourConfig })
          if (silencedDoc !== null && typeof silencedDoc.block === 'string' && silencedDoc.block !== '') {
            return { action, project: id, agent, store_dir: storeDir, written: false, rule: 'numbers', message: silencedDoc.block }
          }
          const doc = await store.writeDoc(storeDir, id, kind, name, next, existing?.hash)
          return { action, project: id, store_dir: storeDir, created: doc.created, doc }
        }
        if (action === 'post_message') {
          const id = required(input.project, 'project')
          const entry = await store.postMessage(storeDir, id, 'agent', {
            text: input.text,
            author: input.author,
            kind: input.message_kind,
            to: input.to,
          })
          return { action, project: id, store_dir: storeDir, entry }
        }
        if (action === 'claim_work') {
          const id = required(input.project, 'project')
          const claim = await store.claimWork(storeDir, id, {
            agent: input.agent,
            scope: input.scope,
            note: input.note,
            progress: input.progress,
            next_step: input.next_step,
            ttl_minutes: input.ttl_minutes,
            session_id: input.session_id,
            claim_id: input.claim_id,
            paths: input.paths,
          })
          const others = (await store.activeClaims(storeDir, id)).filter((peer) => peer.agent !== claim.agent)
          return { action, project: id, store_dir: storeDir, claim, peers: others }
        }
        if (action === 'release_claim') {
          const id = required(input.project, 'project')
          const result = await store.releaseClaim(storeDir, id, {
            agent: input.agent,
            claim_id: input.claim_id,
          })
          return { action, store_dir: storeDir, ...result }
        }
        if (action === 'verify_deliverable') {
          // `required` is the module-level validator, so the local list needs another name.
          const id = required(input.project, 'project')
          const evidence = required(input.evidence, 'evidence')
          const deliverableType = typeof input.deliverable_type === 'string' ? input.deliverable_type.trim().toLowerCase() : ''
          const wanted = Array.isArray(input.dimensions) && input.dimensions.length > 0
            ? input.dimensions
            : requiredDimensions(deliverableType)
          const verdict = evidenceVerdict({ text: evidence, provided: {}, required: wanted, deliverableType })
          if (!verdict.satisfied) {
            throw new store.StoreError(
              'invalid_input',
              verifyFailureMessage(verdict, { projectId: id, claimKind: '已交付', deliverableType }),
            )
          }
          // 机器取证（0.5.0）：文字只能证明「你写了什么」，checks 才是「插件自己看到了什么」。
          let observed = ''
          let observedArtifacts = {}
          if (behaviourConfig.evidence.enabled && Array.isArray(input.checks) && input.checks.length > 0) {
            const audit = await auditEvidence({ checks: input.checks, dimensionText: wanted })
            if (audit.message !== '') {
              throw new store.StoreError('invalid_input', `${audit.message}\n\n机器观测结果：\n${audit.report}`)
            }
            observed = `\n\n机器观测：\n${audit.report}`
            observedArtifacts = audit.artifact_hashes !== null && typeof audit.artifact_hashes === 'object' && !Array.isArray(audit.artifact_hashes) ? audit.artifact_hashes : {}
          }
          const dimensions = Object.keys(verdict.dimensions).filter((key) => verdict.dimensions[key] === true)
          const record = await recordVerificationFor(storeDir, id, {
            summary: input.summary,
            evidence: `${evidence}${observed}`,
            dimensions,
            deliverable_type: deliverableType,
            changed_paths: Array.isArray(input.changed_paths) ? input.changed_paths.map((entry) => String(entry)) : [],
            commands: Array.isArray(input.commands) ? input.commands.map((entry) => String(entry)) : [],
            exit_code: Number.isInteger(input.exit_code) ? input.exit_code : undefined,
            artifact_hashes: input.artifact_hashes !== null && typeof input.artifact_hashes === 'object' && !Array.isArray(input.artifact_hashes) ? input.artifact_hashes : {},
            observed_artifacts: observedArtifacts,
            agent: input.agent,
            target: input.target,
          })
          const agentId = currentAgentId()
          if (agentId !== undefined) proofLogOf(agentId).push({ project: id, at: Date.now(), record })
          return { action, project: id, store_dir: storeDir, verification: record }
        }
        if (action === 'trace_report') {
          const id = required(input.project, 'project')
          const evidence = required(input.evidence, 'evidence')
          const agentId = currentAgentId()
          if (agentId === undefined) throw new store.StoreError('invalid_input', 'trace_report 需要当前 Agent 上下文')
          const ruleId = typeof input.rule_id === 'string' ? input.rule_id.trim() : ''
          if (ruleId !== '' && ruleId !== BREAKER_RULE_ID) {
            throw new store.StoreError('invalid_input', `未知的规则 ID：${ruleId}（当前断路器规则为 ${BREAKER_RULE_ID}）`)
          }
          const triggerId = typeof input.trigger_id === 'string' ? input.trigger_id.trim() : ''
          if (triggerId === '') {
            throw new store.StoreError(
              'invalid_input',
              'trace_report 缺少 trigger_id：请把报错信息里给出的 trigger_id 原样带上，用它指明要清除哪一个断路器桶（桶现在按 Agent × 规则 × 目标分开计）。',
            )
          }
          const entries = breakerEntriesOf(agentId)
          const tripped = entries.filter((entry) => isWriteBlocked(entry.state))
          const candidates = tripped.filter((entry) => triggerIdOf(entry.state) === triggerId)
          if (candidates.length === 0) {
            throw new store.StoreError(
              'invalid_input',
              `trigger_id 不匹配任何已触发的桶：${triggerId}。当前已触发：${tripped.map((entry) => triggerIdOf(entry.state)).join('、') || '无'}`,
            )
          }
          const requestedTarget = typeof input.target === 'string' ? input.target.trim() : ''
          let targetEntry
          if (requestedTarget !== '') {
            targetEntry = candidates.find((entry) => breakerScopeMatches(entry, requestedTarget))
            if (targetEntry === undefined) {
              throw new store.StoreError(
                'invalid_input',
                `trace_report target 不匹配该 trigger_id 的桶：${requestedTarget}。可选目标：${candidates.map((entry) => entry.scopeKey || entry.key).join('、')}`,
              )
            }
          } else if (candidates.length === 1) {
            targetEntry = candidates[0]
          } else {
            throw new store.StoreError(
              'invalid_input',
              `该 trigger_id 命中多个目标桶，请填写 target 只清除一个：${candidates.map((entry) => entry.scopeKey || entry.key).join('、')}`,
            )
          }
          // Validate before mutating anything: an evidence rejection must leave
          // every bucket exactly as it was.
          const probe = tryClear(targetEntry.state, evidence)
          if (!probe.cleared) {
            const detail = probe.missing?.length
              ? `缺少：${probe.missing.join('、')}。建议补成：${probe.fix}`
              : '请提供可复核的消费端源码行、真实日志、请求 / 抓包或调用栈。'
            throw new store.StoreError(
              'invalid_input',
              `trace_report 未通过：${detail}`,
            )
          }
          const result = tryClear(targetEntry.state, evidence)
          targetEntry.state = result.state
          persistBreaker(agentId, targetEntry.scopeKey)
          return {
            action,
            project: id,
            store_dir: storeDir,
            cleared: true,
            targets: [targetEntry.scopeKey || targetEntry.key],
            markers: probe.markers,
          }
        }
        if (action === 'bundle_check') {
          const id = required(input.project, 'project')
          const sourceTree = Array.isArray(input.source_tree) ? input.source_tree.map(String) : []
          const archiveTree = Array.isArray(input.archive_tree) ? input.archive_tree.map(String) : []
          if (sourceTree.length === 0) throw new store.StoreError('invalid_input', 'source_tree 不能为空（先列出源目录的条目）')
          if (archiveTree.length === 0) throw new store.StoreError('invalid_input', 'archive_tree 不能为空（列出压缩包内的条目，不是 zip 文件本身）')
          const requiredCategories = Array.isArray(input.required_categories) ? input.required_categories.map(String) : []
          const result = diffTrees({
            source: sourceTree,
            archive: archiveTree,
            ignoreCase: input.ignore_case !== false,
            requiredCategories,
          })
          return {
            action,
            project: id,
            store_dir: storeDir,
            target: typeof input.target === 'string' ? input.target : '',
            integrity: result,
            report: integrityReport(result, { source: '源目录', archive: '压缩包' }),
          }
        }
        if (action === 'register_tool') {
          const id = required(input.project, 'project')
          // Name the real fields. Measured: an agent guessed
          // name+description → tool_name+description → tool_name+purpose →
          // tool_name+summary → tool_name+one_liner, four wasted turns, because
          // the old error only said「一句话用途 不能为空」without the field name.
          const fieldProblem = toolFieldReport('register_tool', input)
          if (fieldProblem !== '') throw new store.StoreError('missing_field', fieldProblem)
          const tool = await store.registerTool(storeDir, id, {
            name: input.tool_name,
            summary: input.tool_summary,
            command: input.tool_command,
            usage: input.tool_usage,
            tags: input.tool_tags,
          })
          return { action, project: id, store_dir: storeDir, tool }
        }
        // A new project must not be built on top of an existing one. Measured live:
        // a project was created with its root inside another project's directory, and
        // the two started sharing documents. Refuse instead of silently allowing it.
        // Read the projects fresh: a project created earlier in this same session is
        // not in the snapshot taken when the plugin mounted.
        const knownProjects = await store.listProjects(storeDir)
        const overlap = rootOverlapVerdict({ root: input.root, projects: knownProjects })
        if (overlap.state === 'overlap') throw new store.StoreError('root_overlap', rootOverlapMessage(overlap))
        const result = await store.createProject(storeDir, {
          id: input.id,
          title: input.title,
          root: input.root,
          summary: input.summary,
          seed: input.seed,
        })
        // Creating a project IS the human-approved answer to "which project is this?",
        // so bind this session to it: the next write must not land somewhere else.
        const creator = currentAgentId()
        const humanConfirmedCreate = humanGateOn && creator !== undefined && humanCreateApprovals.delete(creator)
        if (creator !== undefined) {
          const creatorSession = sessionOf(creator)
          humanCreateAllowed.delete(creator)
          rememberBinding(
            creator,
            typeof result?.project?.id === 'string' ? result.project.id : required(input.id, 'id'),
            typeof creatorSession?.header?.cwd === 'string' ? creatorSession.header.cwd : '',
            humanConfirmedCreate ? { userConfirmed: true, gateId: humanGateId } : undefined,
          )
        }
        // Refresh the cached snapshot right away: the project gate reads it, and a
        // stale cache would make the gate keep asking about a project that now exists
        // (measured on a fresh install: the agent created the project, the gate still asked).
        await refreshProjects()
        return { action, store_dir: storeDir, ...result }
      } catch (error) {
        throw new Error(`project_docs_write ${action} 失败：${messageOf(error)}`, { cause: error })
      }
    },
  }

  const kbTool = {
    name: 'kb',
    description: KB_TOOL_DESCRIPTION,
    parameters: KB_TOOL_PARAMETERS,
    output: {
      schema: { type: 'object' },
      render(_args, value) {
        return [{ type: 'text', text: renderKbOutput(value) }]
      },
    },
    isConcurrencySafe() {
      return true
    },
    presentCall(args) {
      const action = args !== null && typeof args === 'object' ? args.action : undefined
      return { card: 'generic', title: `统一信息库 · ${action ?? ''}`, kind: 'read' }
    },
    async execute(args) {
      const input = args !== null && typeof args === 'object' ? args : {}
      const action = KB_ACTIONS.includes(input.action) ? input.action : undefined
      if (action === undefined) throw new Error(`未知 action：${input.action}（可用：${KB_ACTIONS.join(' / ')}）`)
      try {
        if (action === 'status') {
          return { action, ...(await kb.kbStatus(storeDir)) }
        }
        if (action === 'list') {
          const listed = await kb.listResources(storeDir, {
            query: input.query,
            project: input.project,
            kind: input.kind,
            risk: input.risk,
            status: input.status,
          })
          return { action, ...listed }
        }
        if (action === 'get') {
          return { action, ...(await kb.getResource(storeDir, { key: required(input.key, 'key') })) }
        }
        if (action === 'history') {
          return {
            action,
            ...(await kb.getResource(storeDir, {
              key: required(input.key, 'key'),
              history_limit: input.limit,
            })),
          }
        }
        if (action === 'view') {
          return { action, ...(await kb.projectView(storeDir, required(input.project, 'project'))) }
        }
        if (action === 'create_resource') {
          const result = await kb.createResource(storeDir, {
            key: required(input.key, 'key'),
            title: required(input.title, 'title'),
            kind: input.kind,
            value: required(input.value, 'value'),
            risk: input.risk,
            status: input.status,
            owner_project: input.project,
            reason: input.reason,
            notes: input.notes,
            sources: input.sources,
            projects: input.projects,
            tags: input.tags,
            author: required(input.author, 'author'),
          })
          await kb.refreshAllViews(storeDir)
          return { action, ...result }
        }
        if (action === 'record_change') {
          const result = await kb.recordChange(storeDir, {
            key: required(input.key, 'key'),
            author: required(input.author, 'author'),
            reason: required(input.reason, 'reason'),
            value: input.value,
            notes: input.notes,
            sources: input.sources,
            status: input.status,
            risk: input.risk,
            projects: input.projects,
            expect_revision: input.expect_revision,
          })
          await kb.refreshAllViews(storeDir)
          return { action, ...result }
        }
        if (action === 'audit') {
          const author = required(input.author, 'author')
          const target = typeof input.project === 'string' ? input.project.trim() : ''
          const result = await kb.auditSlice(storeDir, {
            author,
            project: target,
            keys: input.keys,
            stage: required(input.stage, 'stage'),
            note: input.note,
          })
          // Refresh the audited project's consumer view so the doc on disk shows
          // what the agent actually read against.
          if (target !== '') await kb.writeView(storeDir, target)
          return { action, ...result }
        }
        if (action === 'gate') {
          return {
            action,
            ...(await kb.gateStatus(storeDir, {
              author: required(input.author, 'author'),
              project: input.project,
              keys: input.keys,
            })),
          }
        }
        if (action === 'refresh_views') {
          const wanted = Array.isArray(input.project_list) ? input.project_list : []
          const projects = wanted.length > 0
            ? wanted
            : (await store.state(storeDir)).projects.map((project) => project.id)
          const written = await kb.refreshAllViews(storeDir, projects)
          return { action, written, count: written.length }
        }
        return { action }
      } catch (error) {
        throw new Error(`kb ${action} 失败：${messageOf(error)}`, { cause: error })
      }
    },
  }

  safeRegisterTool(ctx, readTool, hostCompat, 'project-docs: read tool')
  safeRegisterTool(ctx, writeTool, hostCompat, 'project-docs: write tool')
  safeRegisterTool(ctx, kbTool, hostCompat, 'project-docs: unified kb tool')

  if (disciplinePrompt) {
    const systemPrompt = safeGet(ctx, 'systemPrompt', (svc) => typeof svc.section === 'function', hostCompat).service
    if (systemPrompt !== undefined) {
      safeSection(systemPrompt, { name: 'project-docs-discipline', order: 900, text: DISCIPLINE_PROMPT }, hostCompat, ctx)
    }
  }

  /* ------------------------------- development workflow (superpowers) */
  // Superpowers' bootstrap is a session-scoped mandate to follow a composable
  // workflow. DSH has no SessionStart hook, so the equivalent persistent
  // channel is a system-prompt section: the harness reassembles it before
  // every model request, which also makes it immune to compaction.
  const workflowPrompt = !(config !== null && typeof config === 'object' && config.workflowPrompt === false)
  if (workflowPrompt) {
    const systemPrompt = safeGet(ctx, 'systemPrompt', (svc) => typeof svc.section === 'function', hostCompat).service
    if (systemPrompt !== undefined) {
      safeSection(systemPrompt, { name: 'project-docs-workflow', order: 800, text: WORKFLOW_PROMPT }, hostCompat, ctx)
    }
  }

  /* ------------------------------------------------- discipline guard */
  /**
   * Guard failures that have already been reported, so a broken gate logs once
   * per site instead of on every tool call.
   */
  const reportedGuardFailures = new Set()
  // The result event receives the same execution object as the guards.
  const guardRefusals = new WeakSet()
  const humanGateOn = !(config !== null && typeof config === 'object' && config.humanGate === false)
  const humanGate = humanGateOn ? createHumanGate() : null
  // A random per-process id makes every trusted binding from an earlier Host
  // process stale. Restarting DSH therefore requires a new human confirmation.
  const humanGateId = randomUUID()
  const humanApprovedExecutions = new WeakSet()
  // Host-issued run tokens for a human-approved run_code program. Nested
  // tool calls inherit only the approval of the parent execution that the
  // human actually confirmed; the token is removed as soon as that outer
  // execution reports its result.
  const humanApprovedRuns = new Map()
  const humanCreateApprovals = new Set()
  let humanGateInstalled = false
  /**
   * Register a gate that fails open.
   *
   * A guard runs in front of every tool execution: when one throws, the throw
   * propagates as the tool's own failure and the whole tool channel dies — you
   * lose the ability to even read the file you would need to fix it. A gate
   * exists to veto *one* call, so "could not form an opinion" must mean "allow",
   * never "deny". Losing one check is a downgrade; losing every tool is a dead
   * session.
   *
   * @param {string} label identifies the site in the warning log
   * @param {(execution: unknown) => unknown} guard
   */
  const safeGuard = (label, guard) => registerHostGuard(ctx, label, (execution) => {
    try {
      // The human confirmed this exact call. Skip every remaining gate for
      // this one execution; the next call needs a fresh confirmation code.
      if (humanApprovedExecutions.has(execution)) return undefined
      const decision = guard(execution)
      if (typeof decision === 'string' || typeof decision?.reason === 'string') guardRefusals.add(execution)
      return decision
    } catch (error) {
      if (!reportedGuardFailures.has(label)) {
        reportedGuardFailures.add(label)
        const detail = error instanceof Error ? error.message : String(error)
        console.warn(`project-docs: 门禁「${label}」抛出异常，已放行本次调用：${detail}`)
      }
      return undefined
    }
  }, hostCompat)
  // Unlike the advisory guards, the human gate must never fail open. If its
  // decision throws, the call is refused and the refusal is marked so the
  // breaker/behaviour ledgers do not count a gate fault as a failed action.
  const humanGateGuard = (execution) => {
    try {
      const decision = humanGateDecision(execution)
      if (typeof decision === 'string' || typeof decision?.reason === 'string') guardRefusals.add(execution)
      return decision
    } catch (error) {
      if (!reportedGuardFailures.has('human gate')) {
        reportedGuardFailures.add('human gate')
        const detail = error instanceof Error ? error.message : String(error)
        console.error(`project-docs: 人类确认门禁内部错误，已按 fail-closed 拒绝本次调用：${detail}`)
      }
      guardRefusals.add(execution)
      return [
        '【nextAction】人类确认门禁内部出错，本次非只读调用已被安全拒绝（fail-closed）。',
        '不要重试、换工具或试图绕过；请直接告诉用户门禁出现内部错误，需要检查 Host 日志并重启 DSH。',
        '只读工具仍可使用，但在问题修复前不要继续任何非只读操作。',
      ].join('\n')
    }
  }
  if (humanGateOn) {
    ctx.effect(() => {
      try {
        if (!ctx.tools || typeof ctx.tools.guard !== 'function') throw new Error('ctx.tools.guard is not a function')
        const dispose = ctx.tools.guard(humanGateGuard)
        humanGateInstalled = true
        hostCompat.record('tools.guard:human gate', 'ok', '')
        return typeof dispose === 'function' ? dispose : () => {}
      } catch (error) {
        humanGateInstalled = false
        const detail = error instanceof Error ? error.message : String(error)
        hostCompat.record('tools.guard:human gate', 'degraded', detail)
        console.warn(`project-docs: 人类确认门禁注册失败，当前没有保护：${detail}`)
        return () => {}
      }
    }, 'project-docs: human gate')
    onHost('tools/result', (execution) => {
      if (execution === null || typeof execution !== 'object') return
      const runGrant = grantOf(execution)
      if (runGrant === '') return
      const agentId =
        typeof execution.agent?.id === 'string' && execution.agent.id !== '' ? execution.agent.id : currentAgentId()
      if (typeof agentId === 'string' && agentId !== '') humanApprovedRuns.delete(humanApprovedRunKey(agentId, runGrant))
    })
  }
  const disciplineGuard = !(config !== null && typeof config === 'object' && config.disciplineGuard === false)
  if (disciplineGuard) {
    // 'early' intercepts the first tool call of a fresh agent, i.e. before any
    // exploration or file mutation; 'write' keeps the older behaviour of
    // intercepting only write/edit.
    const guardMode = config !== null && typeof config === 'object' && config.disciplineGuardMode === 'write' ? 'write' : 'early'
    const GUARDED_TOOLS = ['write', 'edit']
    const stateFile = path.join(storeDir, '.discipline-guard.json')
    const MAX_TRACKED = 500
    /** agentId -> { consulted, warned } — at most one interception per agent. */
    const agentState = new Map()

    const persist = () => {
      try {
        const out = {}
        for (const [id, state] of [...agentState.entries()].slice(-MAX_TRACKED)) {
          out[id] = { consulted: state.consulted === true, warned: state.warned === true }
        }
        const tmp = `${stateFile}.tmp`
        const handle = fs.openSync(tmp, 'w')
        fs.writeFileSync(handle, JSON.stringify(out, null, 2))
        fs.fsyncSync(handle)
        fs.closeSync(handle)
        fs.renameSync(tmp, stateFile)
      } catch {
        // Best effort only: an unwritable store must never break tool calls.
      }
    }

    try {
      const raw = JSON.parse(fs.readFileSync(stateFile, 'utf8'))
      if (raw !== null && typeof raw === 'object') {
        for (const [id, value] of Object.entries(raw)) {
          if (value === null || typeof value !== 'object') continue
          agentState.set(id, { consulted: value.consulted === true, warned: value.warned === true })
        }
      }
    } catch {
      // No persisted state yet.
    }

    const sessions = safeGet(ctx, 'sessions', undefined, hostCompat).service
    const sessionOf = (agentId) => {
      if (sessions === undefined || typeof sessions.get !== 'function') return undefined
      try {
        return sessions.get(agentId)
      } catch {
        return undefined
      }
    }
    // Subagents inherit direction from their parent; warning each of them would
    // turn one fan-out into a burst of pointless document lookups.
    const isSubagent = (agentId) => {
      const session = sessionOf(agentId)
      return session !== undefined && session.header !== undefined && session.header.origin === 'subagent'
    }
    // An HMR reload loses the in-memory map, so also believe the session log:
    // an agent that already used project_docs earlier in its life is consulted.
    const consultedInHistory = (agentId) => {
      const session = sessionOf(agentId)
      if (session === undefined || typeof session.ownEvents !== 'function') return false
      try {
        for (const event of session.ownEvents()) {
          if (event.type !== 'tool/call') continue
          const name = event.data?.name
          if (typeof name === 'string' && name.startsWith('project_docs')) return true
        }
      } catch {
        return false
      }
      return false
    }
    const stateOf = (agentId) => {
      let state = agentState.get(agentId)
      if (state === undefined) {
        state = { consulted: false, warned: false }
        agentState.set(agentId, state)
      }
      return state
    }

    // Sessions that were already live when this plugin registered keep their
    // current turn uninterrupted instead of getting a surprise interception.
    const liveAgents = safeGet(ctx, 'agents', undefined, hostCompat).service
    if (liveAgents !== undefined && typeof liveAgents.list === 'function') {
      try {
        for (const agent of liveAgents.list()) {
          if (!agentState.has(agent.id)) agentState.set(agent.id, { consulted: true, warned: true })
        }
      } catch {
        // A list failure only costs the exemption, never correctness.
      }
    }

    const GUARD_MESSAGE =
      '项目文档纪律：本会话第一次调用工具前，先调用 project_docs → list_projects 找到当前项目（没有就 create_project 建库），' +
      '再读该项目的「项目文档」和「合作文档」，并用 list_claims 看有没有别的 agent 正在做同一件事；' +
      '要动手就先用 project_docs_write → claim_work 登记「谁 / 做什么 / 只动哪里」。本次拦截只发生一次，完成上述一步后继续即可。'

    ctx.effect(
      () =>
        onHost('agent/created', (payload) => {
          if (payload === null || payload === undefined || payload.agent === undefined) return
          if (!agentState.has(payload.agent.id)) agentState.set(payload.agent.id, { consulted: false, warned: false })
        }),
      'project-docs: discipline guard agent init',
    )
    ctx.effect(
      () =>
        onHost('agent/disposed', (payload) => {
          if (payload === null || payload === undefined || payload.agent === undefined) return
          const state = agentState.get(payload.agent.id)
          // Keep consulted agents recorded so a reload never nags them twice.
          if (state !== undefined && state.consulted !== true) agentState.delete(payload.agent.id)
          persist()
        }),
      'project-docs: discipline guard agent cleanup',
    )
    ctx.effect(
      () =>
        onHost('tools/result', (execution, result) => {
          if (execution === null || execution === undefined) return
          if (execution.agent === undefined) return
          if (typeof execution.name !== 'string' || !execution.name.startsWith('project_docs')) return
          if (result !== null && result !== undefined && result.isError === true) return
          const state = stateOf(execution.agent.id)
          if (state.consulted !== true) {
            state.consulted = true
            persist()
          }
        }),
      'project-docs: discipline guard observation',
    )
    ctx.effect(
      () =>
        safeGuard('discipline guard', (execution) => {
          const agent = execution.agent
          if (agent === undefined) return undefined
          const name = typeof execution.name === 'string' ? execution.name : ''
          if (name.startsWith('project_docs')) return undefined
          if (guardMode === 'write' && !GUARDED_TOOLS.includes(name)) return undefined
          const state = stateOf(agent.id)
          if (state.consulted === true || state.warned === true) return undefined
          if (isSubagent(agent.id)) return undefined
          if (state.checkedHistory !== true) {
            state.checkedHistory = true
            if (consultedInHistory(agent.id)) {
              state.consulted = true
              persist()
              return undefined
            }
          }
          state.warned = true
          persist()
          return GUARD_MESSAGE
        }),
      'project-docs: discipline guard',
    )
  }

  /* ------------------------------- shared project snapshot & tool sets */
  const MUTATING_TOOLS = ['write', 'edit', 'multi_edit', 'apply_patch', 'ops_bash', 'pwsh', 'bash']
  /** Members of MUTATING_TOOLS that take a `command` argument and may be read-only. */
  const SHELL_TOOLS = ['ops_bash', 'pwsh', 'bash']
  /**
   * Pull the shell command out of an execution without assuming one tool shape.
   * Returns '' when the call carries no recognisable command.
   */
  const shellCommandOf = (execution) => {
    const args =
      execution !== null && typeof execution === 'object' ? execution.arguments : undefined
    if (args === null || typeof args !== 'object') return ''
    for (const key of ['command', 'cmd', 'script']) {
      const value = args[key]
      if (typeof value === 'string' && value.trim() !== '') return value
    }
    return ''
  }
  const sessionsSvc = safeGet(ctx, 'sessions', undefined, hostCompat).service
  const sessionOf = (agentId) => {
    if (sessionsSvc === undefined || typeof sessionsSvc.get !== 'function') return undefined
    try {
      return sessionsSvc.get(agentId)
    } catch {
      return undefined
    }
  }
  const isSubagent = (agentId) => {
    const session = sessionOf(agentId)
    return session !== undefined && session.header !== undefined && session.header.origin === 'subagent'
  }
  /** Stable session label: origin + cwd basename + 6-char hash of (cwd + origin). */
  const sessionLabel = (agentId) => {
    const session = sessionOf(agentId)
    if (session === undefined || session.header === undefined) return ''
    const origin = session.header.origin === 'subagent' ? 'subagent' : '主会话'
    const cwd = typeof session.header.cwd === 'string' ? session.header.cwd : ''
    const basename = cwd !== '' ? path.basename(cwd) : 'root'
    const digest = createHash('sha256').update(cwd + '\0' + origin).digest('hex').slice(0, 6)
    return `${origin}·${basename}·${digest}`
  }
  /** Cached [{ id, root, claims }] snapshot; refreshed in the background. */
  let projectSnapshot = []
  const refreshProjects = async () => {
    try {
      const snapshot = await store.state(storeDir)
      projectSnapshot = snapshot.projects.map((project) => ({
        id: project.id,
        title: typeof project.title === 'string' && project.title !== '' ? project.title : project.id,
        root: typeof project.root === 'string' ? project.root : '',
        claims: Array.isArray(project.claims) ? project.claims : [],
        counts: project.counts !== null && typeof project.counts === 'object' ? project.counts : {},
      }))
    } catch {
      // Keep the last good snapshot; a stale cache only weakens the guards.
    }
  }
  ctx.effect(() => {
    void refreshProjects()
    const timer = setInterval(() => {
      void refreshProjects()
    }, 20_000)
    return () => clearInterval(timer)
  }, 'project-docs: project snapshot')

  /* ------------------------------------------- 用户确认（0.8.0 §4.4） */
  // plan gate / claim guard 的「用户已确认」豁免：只认用户消息里的短确认 +
  // 上一轮 agent 给出的方案摘要，记录落在 storeDir/.confirmations.json。
  // 记录入口只有 agent/pre-step 的用户消息事件——LLM 没有工具能写它。
  const confirmationGate =
    !humanGateOn && !(config !== null && typeof config === 'object' && config.confirmationGate === false)
  const CONFIRMATION_WINDOW_HOURS = 24
  const confirmedFor = (agentId, projectId) => {
    if (!confirmationGate) return false
    const id = typeof projectId === 'string' ? projectId.trim() : ''
    if (id === '') return false
    try {
      return hasConfirmation({
        storeDir,
        project: id,
        scopeKey: scopeKeyForProject(id),
        withinHours: CONFIRMATION_WINDOW_HOURS,
      })
    } catch {
      return false
    }
  }
  if (humanGateOn) {
    ctx.effect(
      () =>
        onHost('agent/pre-step', async (payload, next) => {
          try {
            const messages = Array.isArray(payload?.messages) ? payload.messages : []
            for (const message of messages) {
              if (!isTrustedHumanMessage(message)) continue
              const blocks = Array.isArray(message.content) ? message.content : []
              const text = (
                typeof message.content === 'string'
                  ? message.content
                  : blocks
                      .filter((block) => block !== null && typeof block === 'object' && block.type === 'text')
                      .map((block) => String(block.text ?? ''))
                      .join('\n')
              ).trim()
              if (text === '') continue
              const outcome = humanGate.consumeUserMessage(text)
              if (outcome.kind === 'bind') {
                const targetAgent = outcome.agentId
                const targetSession = sessionOf(targetAgent)
                const cwd = typeof targetSession?.header?.cwd === 'string' ? targetSession.header.cwd : ''
                if (outcome.projectId === HUMAN_CREATE_CHOICE) {
                  humanCreateAllowed.add(targetAgent)
                } else {
                  humanCreateAllowed.delete(targetAgent)
                  trustedHumanBinding(targetAgent, outcome.projectId, cwd)
                }
              }
            }
          } catch {
            // Observing a user reply must never break the turn; an unread code
            // simply leaves the gate closed.
          }
          return next()
        }),
      'project-docs: human gate observe',
    )
  } else if (confirmationGate) {
    ctx.effect(
      () =>
        onHost('agent/pre-step', async (payload, next) => {
          try {
            const agent = payload === null || payload === undefined ? undefined : payload.agent
            const messages = Array.isArray(payload?.messages) ? payload.messages : []
            if (agent !== undefined && agent !== null && messages.length > 0) {
              const session = sessionOf(agent.id)
              const cwd = typeof session?.header?.cwd === 'string' ? session.header.cwd : ''
              const projectId = projectForContext(projectSnapshot, cwd, {})
              if (typeof projectId === 'string' && projectId !== '') {
                const previous = session !== undefined && typeof session.deriveMessages === 'function' ? session.deriveMessages() : []
                const plan = hasPlanSummary(assistantText(lastAssistantMessage(previous)))
                for (const message of messages) {
                  const blocks = Array.isArray(message?.content) ? message.content : []
                  const text = blocks
                    .filter((block) => block !== null && typeof block === 'object' && block.type === 'text')
                    .map((block) => String(block.text ?? ''))
                    .join('\n')
                    .trim()
                  if (text === '' || !isConfirmingText(text) || !plan) continue
                  recordConfirmation({
                    storeDir,
                    project: projectId,
                    scopeKey: scopeKeyForProject(projectId),
                    text,
                    at: Date.now(),
                    windowHours: CONFIRMATION_WINDOW_HOURS,
                  })
                }
              }
            }
          } catch {
            // 观察失败不影响任何一步。
          }
          return next()
        }),
      'project-docs: confirmation observe',
    )
  }

  /* --------------------------------------------------- project binding gate */
  // Which project does this session belong to? Guessing is exactly what merged
  // ten independent projects into one document ("工作区总览"), so when the answer
  // is not unique the plugin stops before the first write and makes the agent ask
  // the human once, with a short ordered list: best guess, second guess, "no
  // document at all", and free text. The answer is recorded so it is asked once.
  //
  // The recorded value `none` is a promise: the session only answers a question
  // and writes nothing, so every project-scoped gate steps aside for it.
  const bindingsFile = path.join(storeDir, 'bindings.json')
  const readBindings = () => {
    try {
      const parsed = JSON.parse(fs.readFileSync(bindingsFile, 'utf8'))
      return parsed !== null && typeof parsed === 'object' ? parsed : {}
    } catch {
      return {}
    }
  }
  const bindingFor = (agentId) => {
    const record = readBindings()[agentId]
    if (record === null || typeof record !== 'object') return undefined
    // With the human gate on, only a binding created from a real user's
    // confirmation line in this Host process counts. A legacy record written by
    // the agent itself, or any record from before a restart, is ignored.
    if (humanGateOn && (record.userConfirmed !== true || record.gateId !== humanGateId)) return undefined
    return record
  }
  const rememberBinding = (agentId, projectId, cwd, extra = undefined) => {
    const all = readBindings()
    all[agentId] = {
      projectId,
      cwd,
      at: new Date().toISOString(),
      ...(extra !== null && typeof extra === 'object' ? extra : {}),
    }
    try {
      fs.mkdirSync(path.dirname(bindingsFile), { recursive: true })
      fs.writeFileSync(bindingsFile, `${JSON.stringify(all, null, 2)}\n`, 'utf8')
    } catch {
      // A read-only store must not turn into a crash; the gate just asks again.
    }
    return all[agentId]
  }
  /** `true` when the human said "no project, just answer" for this session. */
  const bindingIsNone = (agentId) => bindingFor(agentId)?.projectId === BINDING_NONE
  const recentForBinding = () => {
    const touched = (project) => (project.counts?.agent ?? 0) + (project.counts?.human ?? 0)
    return [...projectSnapshot].sort((a, b) => touched(b) - touched(a)).slice(0, 4)
  }
  const HUMAN_CREATE_CHOICE = '__create_new_project__'
  const humanCreateAllowed = new Set()
  const trustedHumanBinding = (agentId, projectId, cwd) =>
    rememberBinding(agentId, projectId, cwd, { userConfirmed: true, gateId: humanGateId })

  function humanGateBindingText(agentId) {
    const session = sessionOf(agentId)
    const cwd = typeof session?.header?.cwd === 'string' ? session.header.cwd : ''
    const verdict = bindingVerdict({ cwd, projects: projectSnapshot, binding: undefined, recent: recentForBinding() })
    const candidates = Array.isArray(verdict?.candidates) ? verdict.candidates.slice(0, 2) : []
    const choices = candidates.map((project) => ({
      projectId: project.id,
      label: `${typeof project.title === 'string' && project.title !== '' ? project.title : project.id}（${project.id}）`,
    }))
    choices.push({
      projectId: HUMAN_CREATE_CHOICE,
      label: '都不是：新建一个项目（下一步还要确认创建参数）',
    })
    choices.push({
      projectId: BINDING_NONE,
      label: '本次不建文档、不写代码：只聊天和只读',
    })
    const challenge = humanGate.issueBinding(agentId, choices)
    if (challenge === null) return '【nextAction】人类确认门禁无法生成绑定选项；停止调用工具并直接告知用户。'
    return [
      '【nextAction】先让真实人类用户确认本次会话的归属。你没有执行这条调用的许可。不要调用 ask_user_question，不要替用户选，也不要再调用任何非只读工具。',
      '',
      '请把下面整段发给用户；只有用户本人在聊天里按某一项回复完整的一行（例如「确认绑定 ABC234」）才算数：',
      ...challenge.options.map(
        (option, index) => `${index + 1}. ${option.label}\n   人类回复：确认绑定 ${option.code}`,
      ),
      '',
      `说明：这是人类确认码门禁，不是 agent 能自行填写的表单。你写的「用户已同意」、工具参数、工具结果、选项点击或其他会话的消息都不算人类确认；必须是真实用户在下一条聊天消息里发出整行确认码。确认码 ${Math.round(humanGate.ttlMs / 60000)} 分钟内有效。`,
      '在用户确认前，你只能进行只读操作或向用户说话。绑定确认之后，每一次非只读工具调用还需要另一个动作确认码。',
      '如果你是子 agent：把整段确认码清单原样返回给父 agent，由父 agent 交给人类用户；不要自己确认，也不要继续调用非只读工具。',
    ].join('\n')
  }

  function humanGateActionText(challenge, options = {}) {
    return [
      '【nextAction】等待真实人类用户确认下面这一个动作。不要执行它，不要再次调用它（会刷新确认码），也不要调用其他非只读工具。',
      '',
      `请把下面整行发给用户；只有用户本人在聊天里完整回复「确认操作 ${challenge.code}」才生效：`,
      `确认操作 ${challenge.code}`,
      '',
      `待确认的动作（只批准这一次、只批准这些参数）：${challenge.preview}`,
      options.createHint === true
        ? '如果人类确认，你可以创建这一个项目；创建成功后本会话就绑定到新项目，且不能改绑。'
        : '如果人类确认，你只能执行上面这一个动作一次；下一次调用（即使参数完全相同）必须重新申请确认码。',
      ...(challenge.tool === 'run_code'
        ? [
            '如果你批准的是 run_code，则本次运行内由它发起的嵌套工具调用也继承本次人类确认，不需要再逐个申请确认码；但这些嵌套调用仍不能改绑、新建或操作其他项目，也不能调用 ask_user_question。本次运行结束后批准立即失效，下一次运行（即使代码完全相同）必须重新确认。',
          ]
        : []),
      '',
      `不要调用 ask_user_question 或任何选项工具来索取确认码；不要替用户回复；不要在你的文字、工具参数或代码里伪造确认码。agent 自己说「用户已同意」不生效。确认码 ${Math.round(humanGate.ttlMs / 60000)} 分钟内有效。确认前只能只读或向用户说话。`,
      '如果你是子 agent：把上面的整行确认码原样返回给父 agent，由父 agent 请人类用户在聊天中回复；不要自己确认，也不要继续调用非只读工具。',
    ].join('\n')
  }

  function humanGateLockedText(binding, attempted) {
    if (binding.projectId === BINDING_NONE) {
      return [
        '【nextAction】停止调用任何非只读工具。本次会话已由人类确认「不建文档、不写代码」，绑定已锁定，不能通过重试、create_project 或 bind_project 改绑。',
        '',
        `被拒绝的调用：${attempted}。`,
        '请直接用文字回答用户，或只用允许的只读工具收集信息。如果确实需要改代码或写文档，请让用户开启新的会话并重新给出人类确认码。',
      ].join('\n')
    }
    return [
      `【nextAction】停止尝试改绑。本次会话已由人类确认绑定到项目 ${binding.projectId}，绑定已锁定；不能 create_project 或 bind_project 到其他项目。`,
      '',
      `被拒绝的调用：${attempted}。`,
      `请把项目参数改为已绑定的 ${binding.projectId}，或在已绑定项目内工作；修改绑定只能由用户开启新会话后重新确认。`,
    ].join('\n')
  }

  function grantOf(execution) {
    const value = execution && typeof execution === 'object' ? execution['token'] : undefined
    return typeof value === 'string' ? value : ''
  }

  function humanApprovedRunKey(agentId, token) {
    return `${agentId}\u0000${token}`
  }

  function grantHumanApprovedRun(agentId, execution) {
    const runGrant = grantOf(execution)
    if (runGrant === '' || !humanGateOn) return
    humanApprovedRuns.set(humanApprovedRunKey(agentId, runGrant), Date.now() + humanGate.ttlMs)
  }

  function inheritsHumanApprovedRun(agentId, execution) {
    const parentToken = typeof execution?.parent?.token === 'string' ? execution.parent.token : ''
    if (parentToken === '' || !humanGateOn) return false
    const key = humanApprovedRunKey(agentId, parentToken)
    const expiresAt = humanApprovedRuns.get(key)
    if (typeof expiresAt !== 'number') return false
    if (expiresAt <= Date.now()) {
      humanApprovedRuns.delete(key)
      return false
    }
    // Allow further nested calls made inside this approved program, but
    // only until each execution reports its result (see tools/result above).
    grantHumanApprovedRun(agentId, execution)
    return true
  }

  function humanGateDecision(execution) {
    const agentId =
      typeof execution?.agent?.id === 'string' && execution.agent.id !== '' ? execution.agent.id : currentAgentId()
    if (typeof agentId !== 'string' || agentId === '') {
      return '【nextAction】无法识别当前会话身份，人类确认门禁不能签发确认码；停止调用工具并直接告诉用户。'
    }
    const name = typeof execution.name === 'string' ? execution.name : ''
    const rawArgs = execution.arguments
    const argsAreObject = rawArgs !== null && typeof rawArgs === 'object' && !Array.isArray(rawArgs)
    const args = argsAreObject ? rawArgs : {}
    if (isReadOnlyToolCall(name, args)) return undefined
    if (!argsAreObject) {
      return [
        `【nextAction】工具 ${name || '（未知）'} 的参数不是可核验的对象，人类确认门禁不能安全地预览或批准这次调用。`,
        '本次调用已被拒绝。请停止调用，直接把“工具参数格式异常，无法申请人类确认码”告诉用户；不要重试或换工具绕过。',
      ].join('\n')
    }
    if (name === 'ask_user_question') {
      return [
        '【nextAction】停止使用 ask_user_question。人类确认码门禁只接受真实用户在普通聊天中发出的整行确认码，禁止用问答工具、选项、表单或任何工具代替。',
        '',
        '请直接用普通文字把当前需要人类确认的内容（若是绑定或动作确认，包含给出的整行「确认绑定/确认操作 确认码」）发给用户，然后等待用户在聊天中回复。用户通过问答工具作出的选项也不算确认。',
      ].join('\n')
    }
    if (humanGate.consumeApproval(agentId, name, args)) {
      if (name === 'project_docs_write' && args.action === 'create_project') humanCreateApprovals.add(agentId)
      humanApprovedExecutions.add(execution)
      grantHumanApprovedRun(agentId, execution)
      return undefined
    }
    const binding = bindingFor(agentId)
    const action = name === 'project_docs_write' && typeof args.action === 'string' ? args.action : ''
    if (binding === undefined) {
      if (name === 'project_docs_write' && action === 'create_project') {
        return humanGateActionText(humanGate.issueAction(agentId, name, args), { createHint: true })
      }
      if (humanCreateAllowed.has(agentId)) {
        if (name !== 'project_docs_write' || action !== 'create_project') {
          return [
            '【nextAction】人类已同意新建项目，但还没有创建和绑定。不要调用其他非只读工具；下一步只能调用 project_docs_write → action: "create_project" 来创建这个新项目。',
            '',
            'create_project 本身还会要求人类输入另一个动作确认码；创建成功并绑定后，其他工具才可逐次申请动作确认码。',
          ].join('\n')
        }
      }
      return humanGateBindingText(agentId)
    }
    if (binding.projectId === BINDING_NONE) return humanGateLockedText(binding, `${name}${action === '' ? '' : ` · ${action}`}`)
    if (name === 'project_docs_write' && (action === 'bind_project' || action === 'create_project')) {
      return humanGateLockedText(binding, `${name} · ${action}`)
    }
    if (name === 'project_docs_write' && action !== 'trace_report' && action !== 'retro_report') {
      const target = typeof args.project === 'string' ? args.project.trim() : ''
      if (target !== '' && target !== binding.projectId) return humanGateLockedText(binding, `${name} · ${action} → ${target}`)
    }
    if (inheritsHumanApprovedRun(agentId, execution)) return undefined
    return humanGateActionText(humanGate.issueAction(agentId, name, args))
  }

  const projectBindingOn = !(config !== null && typeof config === 'object' && config.projectBinding === false)
  if (projectBindingOn) {
    ctx.effect(
      () =>
        safeGuard('project binding', (execution) => {
          const agent = execution.agent
          if (agent === undefined) return undefined
          if (isSubagent(agent.id)) return undefined
          if (bindingIsNone(agent.id)) return undefined
          const name = typeof execution.name === 'string' ? execution.name : ''
          const args = execution.arguments !== null && typeof execution.arguments === 'object' ? execution.arguments : {}
          // These three actions ARE the way out of the gate, so they must never be
          // blocked by it: `bind_project` records the answer, `create_project` is how a
          // human-approved "this deserves its own project" gets created, and
          // `trace_report` is the breaker's own escape hatch. Blocking them deadlocks
          // the session (verified live: the breaker demanded trace_report while the
          // binding gate refused trace_report).
          const action = typeof args.action === 'string' ? args.action : ''
          // retro_report 是「解除无进展中断」的唯一出口：它不写任何文档、不改任何项目，
          // 所以不能要求先绑定项目——否则没绑定项目的 agent 又被关在没有出口的房间里。
          const exempt = name === 'project_docs_write' && (action === 'bind_project' || action === 'create_project' || action === 'trace_report' || action === 'retro_report')
          const touchesDocs = name === 'project_docs_write' && !exempt
          if (!MUTATING_TOOLS.includes(name) && !touchesDocs) return undefined
          // Even an already-bound session must not write into a DIFFERENT project: the
          // binding says where this session belongs, not where this one call points.
          if (touchesDocs) {
            const target = writeTargetVerdict({ project: args.project, binding: bindingFor(agent.id) })
            if (target.state === 'mismatch') return targetMismatchMessage(target)
          }
          const session = sessionOf(agent.id)
          const cwd = typeof session?.header?.cwd === 'string' ? session.header.cwd : ''
          const verdict = bindingVerdict({ cwd, projects: projectSnapshot, binding: bindingFor(agent.id), recent: recentForBinding() })
          if (verdict.state !== 'ask') return undefined
          return bindingMessage({ verdict, plan: questionPlan(verdict) })
        }),
      'project-docs: project binding gate',
    )
  }

  /**
   * Replay the session log to recover the claims this agent still holds, with
   * the agent names it registered under. Used when the in-memory claim registry
   * is empty (fresh plugin, reload) — the supervisor's collaboration reminder
   * must not silently disappear after a reload.
   */
  const claimedAgentsFromHistory = (agentId) => {
    const out = new Map()
    const session = sessionOf(agentId)
    if (session === undefined || typeof session.ownEvents !== 'function') return out
    try {
      for (const event of session.ownEvents()) {
        if (event.type !== 'tool/call') continue
        const data = event.data
        if (data === undefined || data.name !== 'project_docs_write') continue
        // session 日志里的 data.arguments 是 JSON 字符串（真实日志验证，0.8.4 修复）。
        let args = data.arguments
        if (typeof args === 'string') {
          try {
            args = JSON.parse(args)
          } catch {
            args = undefined
          }
        } else if (args === null || typeof args !== 'object') args = undefined
        if (args === undefined) continue
        const action = typeof args.action === 'string' ? args.action : ''
        const projectId = typeof args.project === 'string' ? args.project : ''
        if (projectId === '') continue
        if (action === 'claim_work') out.set(projectId, typeof args.agent === 'string' ? args.agent : '')
        else if (action === 'release_claim') out.delete(projectId)
      }
    } catch {
      // A damaged session log only degrades the reminder, never the tools.
    }
    return out
  }

  /* ------------------------------------------------------- plan gate */
  // Superpowers treats `writing-plans` as mandatory: every task carries exact
  // file paths and verification steps. This gate is the one-time nudge that
  // turns that mandate into something the agent cannot skip — before the first
  // mutating tool call of an agent, unless a plan has already been produced for
  // this session.
  //
  // The gate is registered *after* the discipline guard, so on a session whose
  // very first mutation is a write/edit the discipline reminder (which wins the
  // single rejection `tools.checkGuards` can return) takes that call; this
  // reminder then lands on the agent's next mutating call. Both are one-time.
  const planGate = !(config !== null && typeof config === 'object' && config.planGate === false)
  if (planGate) {
    const stateFile = path.join(storeDir, '.plan-gate.json')
    const MAX_TRACKED = 500
    /** agentId -> { planned, warned, checkedHistory } — at most one reminder per agent. */
    const agentState = new Map()

    const persist = () => {
      try {
        const out = {}
        for (const [id, state] of [...agentState.entries()].slice(-MAX_TRACKED)) {
          out[id] = {
            planned: state.planned === true,
            warned: state.warned === true,
            checkedHistory: state.checkedHistory === true,
          }
        }
        const tmp = `${stateFile}.tmp`
        const handle = fs.openSync(tmp, 'w')
        fs.writeFileSync(handle, JSON.stringify(out, null, 2))
        fs.fsyncSync(handle)
        fs.closeSync(handle)
        fs.renameSync(tmp, stateFile)
      } catch {
        // Best effort only: an unwritable store must never break tool calls.
      }
    }

    try {
      const raw = JSON.parse(fs.readFileSync(stateFile, 'utf8'))
      if (raw !== null && typeof raw === 'object') {
        for (const [id, value] of Object.entries(raw)) {
          if (value === null || typeof value !== 'object') continue
          agentState.set(id, {
            planned: value.planned === true,
            warned: value.warned === true,
            checkedHistory: value.checkedHistory === true,
          })
        }
      }
    } catch {
      // No persisted state yet.
    }

    const stateOf = (agentId) => {
      let state = agentState.get(agentId)
      if (state === undefined) {
        state = { planned: false, warned: false, checkedHistory: false }
        agentState.set(agentId, state)
      }
      return state
    }

    // An HMR reload loses the in-memory map, so also believe the session log:
    // an agent that already wrote a plan doc earlier in its life is planned.
    const plannedInHistory = (agentId) => {
      const session = sessionOf(agentId)
      if (session === undefined || typeof session.ownEvents !== 'function') return false
      try {
        for (const event of session.ownEvents()) {
          if (event.type !== 'tool/call') continue
          const data = event.data
          if (data === undefined || data.name !== 'project_docs_write') continue
          const args = data.arguments !== null && typeof data.arguments === 'object' ? data.arguments : undefined
          if (args === undefined) continue
          const action = typeof args.action === 'string' ? args.action : ''
          if (action !== 'write_doc' && action !== 'append_doc') continue
          if (typeof args.project === 'string' && args.project !== '') return true
        }
      } catch {
        return false
      }
      return false
    }

    // Sessions already live when the plugin registered keep their current turn
    // uninterrupted instead of getting a surprise interception.
    const liveAgents = safeGet(ctx, 'agents', undefined, hostCompat).service
    if (liveAgents !== undefined && typeof liveAgents.list === 'function') {
      try {
        for (const agent of liveAgents.list()) {
          if (!agentState.has(agent.id)) agentState.set(agent.id, { planned: true, warned: true, checkedHistory: true })
        }
      } catch {
        // A list failure only costs the exemption, never correctness.
      }
    }

    ctx.effect(
      () =>
        onHost('agent/created', (payload) => {
          if (payload === null || payload === undefined || payload.agent === undefined) return
          if (!agentState.has(payload.agent.id)) {
            agentState.set(payload.agent.id, { planned: false, warned: false, checkedHistory: false })
          }
        }),
      'project-docs: plan gate agent init',
    )
    ctx.effect(
      () =>
        onHost('agent/disposed', (payload) => {
          if (payload === null || payload === undefined || payload.agent === undefined) return
          const state = agentState.get(payload.agent.id)
          // Keep planned agents recorded so a reload never nags them twice.
          if (state !== undefined && state.planned !== true) agentState.delete(payload.agent.id)
          persist()
        }),
      'project-docs: plan gate agent cleanup',
    )
    ctx.effect(
      () =>
        onHost('tools/result', (execution, result) => {
          if (execution === null || execution === undefined) return
          if (execution.agent === undefined) return
          if (typeof execution.name !== 'string' || execution.name !== 'project_docs_write') return
          if (result !== null && result !== undefined && result.isError === true) return
          const args = execution.arguments
          if (args === null || typeof args !== 'object') return
          const action = typeof args.action === 'string' ? args.action : ''
          if (action !== 'write_doc' && action !== 'append_doc') return
          const state = stateOf(execution.agent.id)
          if (state.planned !== true) {
            state.planned = true
            persist()
          }
        }),
      'project-docs: plan gate observation',
    )
    ctx.effect(
      () =>
        safeGuard('plan gate', (execution) => {
          const agent = execution.agent
          if (agent === undefined) return undefined
          const name = typeof execution.name === 'string' ? execution.name : ''
          if (!MUTATING_TOOLS.includes(name)) return undefined
          const state = stateOf(agent.id)
          if (state.planned === true || state.warned === true) return undefined
          if (isSubagent(agent.id)) return undefined
          if (confirmationGate) {
            const session = sessionOf(agent.id)
            const cwd = typeof session?.header?.cwd === 'string' ? session.header.cwd : ''
            const confirmedProject = projectForContext(projectSnapshot, cwd, execution.arguments)
            if (confirmedFor(agent.id, confirmedProject)) {
              state.planned = true
              persist()
              noteGate(agent.id, {
                kind: 'confirm',
                message: `已确认，范围复用：项目 ${confirmedProject} 的用户确认仍在 ${CONFIRMATION_WINDOW_HOURS} 小时有效期内，本次不再要求方案摘要。`,
              })
              return undefined
            }
          }
          if (state.checkedHistory !== true) {
            state.checkedHistory = true
            if (plannedInHistory(agent.id)) {
              state.planned = true
              persist()
              return undefined
            }
          }
          state.warned = true
          persist()
          return PLAN_GATE_MESSAGE
        }),
      'project-docs: plan gate',
    )
  }

  /* ------------------------------------------------------- claim guard */
  // Second line of defence for parallel agents: once a project has an active
  // claim, a session that holds none may not run mutating tools there. This is
  // the "two netdisk agents found each other at push time" incident turned into
  // a hard stop: the blocker names the other agent and its scope.
  //
  // The same registry feeds the supervisor's collaboration reminder, so it lives
  // outside the claimGuard block.
  /** agentId -> Map(projectId -> { expiresAt, agent, sessionLabel }) */
  const heldClaims = new Map()
  /** Live session registry: agentId -> { label, cwd, origin, createdAt, lastSeen } */
  const sessionRegistry = new Map()
  /** `${sessionId}\0${projectId}` prompted once */
  const prompted = new Set()
  const claimGuard = !(config !== null && typeof config === 'object' && config.claimGuard === false)
  if (claimGuard) {
    const CLAIM_TTL_FALLBACK_MS = 120 * 60_000

    const keyFor = (agentId, projectId) => `${agentId}\u0000${projectId}`
    const heldExpiry = (agentId, projectId) => {
      const mine = heldClaims.get(agentId)
      if (mine === undefined) return undefined
      const entry = mine.get(projectId)
      if (entry === undefined) return undefined
      if (entry.expiresAt > Date.now()) return entry.expiresAt
      mine.delete(projectId)
      return undefined
    }
    const heldAgent = (agentId, projectId) => {
      const mine = heldClaims.get(agentId)
      const entry = mine?.get(projectId)
      if (entry === undefined || entry.expiresAt <= Date.now()) return undefined
      return typeof entry.agent === 'string' && entry.agent !== '' ? entry.agent : undefined
    }
    // Replay the session log in order: a later release_claim invalidates an
    // earlier claim_work, so "claimed at some point" is not enough. The same
    // replay recovers the agent name, because memory is lost on restart/HMR
    // and the store's claim for that name must not be mistaken for a peer's
    // (0.8.4: G-RISK-CLAIM-OTHER deadlock where the "other" was the caller).
    const claimHistory = (agentId, projectId) => {
      const session = sessionOf(agentId)
      if (session === undefined || typeof session.ownEvents !== 'function') return { claimed: false, agent: '' }
      try {
        return claimHistoryOf(session.ownEvents(), projectId)
      } catch {
        return { claimed: false, agent: '' }
      }
    }
    const rememberClaim = (agentId, projectId, expiresAt, agentName) => {
      let mine = heldClaims.get(agentId)
      if (mine === undefined) {
        mine = new Map()
        heldClaims.set(agentId, mine)
      }
      mine.set(projectId, {
        expiresAt: Number.isFinite(expiresAt) ? expiresAt : Date.now() + CLAIM_TTL_FALLBACK_MS,
        agent: typeof agentName === 'string' ? agentName : '',
        sessionLabel: sessionLabel(agentId) || '',
      })
    }

    ctx.effect(
      () =>
        onHost('tools/result', (execution, result) => {
          if (execution === null || execution === undefined || execution.agent === undefined) return
          if (execution.name !== 'project_docs_write') return
          if (result !== null && result !== undefined && result.isError === true) return
          const args = execution.arguments
          if (args === null || typeof args !== 'object') return
          const projectId = typeof args.project === 'string' ? args.project : ''
          if (projectId === '') return
          if (args.action === 'claim_work') {
            const claim = result?.value?.claim ?? result?.claim
            const agentName = typeof claim?.agent === 'string' && claim.agent !== ''
              ? claim.agent
              : (typeof args.agent === 'string' ? args.agent : '')
            rememberClaim(execution.agent.id, projectId, Date.parse(claim?.expiresAt), agentName)
            void refreshProjects()
            return
          }
          // Releasing is the one operation that must clear the in-memory record:
          // otherwise this session would keep writing as if still covered.
          if (args.action === 'release_claim') {
            const mine = heldClaims.get(execution.agent.id)
            if (mine !== undefined) mine.delete(projectId)
            void refreshProjects()
          }
        }),
      'project-docs: claim guard recording',
    )
    ctx.effect(
      () =>
        onHost('agent/disposed', (payload) => {
          if (payload === null || payload === undefined || payload.agent === undefined) return
          heldClaims.delete(payload.agent.id)
          for (const key of [...prompted]) {
            if (key.startsWith(`${payload.agent.id}\u0000`)) prompted.delete(key)
          }
        }),
      'project-docs: claim guard cleanup',
    )

    const blockMessage = (projectId, claims) => {
      const scope = claims.map((claim) => `${claim.agent} → ${claim.scope}`).join('；')
      return `**${'【nextAction】'} 先协商或改范围，再登记认领**（下方可直接复制调用）。\n` +
        `占用认领拦截：项目 ${projectId} 正被其他 Agent 认领——${scope}。` +
        '先用 project_docs → list_claims 看清范围；确认与你不重叠后，用 project_docs_write → claim_work 登记你自己的 scope 再动手；' +
        '重叠就先 post_message（message_kind: "claim"）协商。只发留言不登记认领不算数。' +
        '认领不是分地盘：同项目并行时要 post_message（to: 对方 agent）同步你动哪一块，并用 claim_work（claim_id + progress + next_step）更新进度，别各干各的。\n' +
        '可直接复制的调用：\n' +
        claimExampleCall({ projectId })
    }
    const promptMessage = (projectId) =>
      `**${'【nextAction】'} 先调用 project_docs_write → claim_work 登记认领，再动手**（下方可直接复制调用）。\n` +
      `占用认领提示：项目 ${projectId} 还没有任何活跃认领。动手前先 project_docs → list_claims 确认没人撞车，` +
      '再用 project_docs_write → claim_work（agent / scope / ttl_minutes）登记「谁 / 做什么 / 只动哪里」；本次提示只出现一次。' +
      '登记后用 claim_work（claim_id + progress + next_step）持续更新进度与下一步，必要时 post_message（to: 对方 agent）同步。\n' +
      '可直接复制的调用：\n' +
      claimExampleCall({ projectId })
    const riskGuard = !(config !== null && typeof config === 'object' && config.riskGuard === false)
    const riskMessage = (projectId, risk) =>
      `风险拦截（${risk.ruleId}）：项目 ${projectId} · 目标 ${risk.target || '（无）'}。\n` +
      `恢复步骤：${risk.recovery}\n` +
      '规则只看认领路径与动作，不看模型名——soft 提示不打断，hard 才拒；需要改范围就 claim_work 更新 scope/paths，需要协商就 post_message。'

    ctx.effect(
      () =>
        safeGuard('claim guard', (execution) => {
          const agent = execution.agent
          if (agent === undefined) return undefined
          // The human said "no project, just answer": there is nothing to claim.
          if (bindingIsNone(agent.id)) return undefined
          const name = typeof execution.name === 'string' ? execution.name : ''
          if (name.startsWith('project_docs')) return undefined
          if (!MUTATING_TOOLS.includes(name)) return undefined
          if (isSubagent(agent.id)) return undefined
          const session = sessionOf(agent.id)
          if (session === undefined || session.header === undefined) return undefined
          const cwd = typeof session.header.cwd === 'string' ? session.header.cwd : ''
          const projectId = projectForContext(projectSnapshot, cwd, execution.arguments)
          if (projectId === undefined) return undefined
          const project = projectSnapshot.find((entry) => entry.id === projectId)
          const claims = activeOnly(project === undefined ? [] : project.claims)
          const history = claimHistory(agent.id, projectId)
          const claimed = heldExpiry(agent.id, projectId) !== undefined || history.claimed
          const warned = prompted.has(keyFor(agent.id, projectId))
          // Memory first; after a restart the name comes from the session log,
          // so the store claim for that name is recognized as our own.
          const ownAgent = heldAgent(agent.id, projectId) ?? (history.agent !== '' ? history.agent : undefined)
          const ownClaim = ownAgent === undefined ? undefined : claims.find((claim) => claim.agent === ownAgent)
          const others = claims.filter((claim) => claim !== ownClaim)
          if (riskGuard) {
            const root = project !== undefined && typeof project.root === 'string' ? project.root : ''
            const existing = targetsOf(name, execution.arguments)
              .map((target) => targetOfPath(target, root))
              .filter((target) => target !== '' && fs.existsSync(path.resolve(root, target)))
            const risk = classifyRisk({
              toolName: name,
              args: execution.arguments,
              claim: ownClaim,
              existing,
              others,
              projectRoot: root,
            })
            if (risk.level === 'hard') return riskMessage(projectId, risk)
          }
          const verdict = claimDecision({ claimed, warned, others, self: ownClaim !== undefined })
          if (verdict === 'prompt') {
            prompted.add(keyFor(agent.id, projectId))
            if (confirmedFor(agent.id, projectId)) {
              noteGate(agent.id, {
                kind: 'confirm',
                message: `已确认，范围复用：项目 ${projectId} 的用户确认仍在 ${CONFIRMATION_WINDOW_HOURS} 小时有效期内，跳过本次认领提示（他人认领与覆盖旧稿仍会硬拦）。`,
              })
              return undefined
            }
            if (ownClaim !== undefined) {
              noteGate(agent.id, { kind: 'claim', message: selfClaimMessage(projectId, agent.id) })
            }
            return promptMessage(projectId)
          }
          if (verdict === 'block') return blockMessage(projectId, claims)
          return undefined
        }),
      'project-docs: claim guard',
    )
  }

  /* ------------------------------- docs supervisor (periodic review) */
  // A fresh agent that never reads the project docs does not know the project's
  // operating background (for example that everything here sits behind a campus
  // LAN). The supervisor keeps that fact in front of every agent: a per-agent
  // dynamic prompt context re-evaluated before each model step, plus a hard gate
  // on the first mutation of a project in a session.
  // Conclusion-first: text gates no longer steer a follow-up turn (that made
  // humans read a gate answer instead of the conclusion). They record one line
  // here, and superviserText speaks it once on the next turn.
  // Declared outside the `supervisorOn` block: plan gate / claim guard are
  // registered earlier and call noteGate on confirmation reuse and self-claim.
  const silentStates = new Map()
  const silentKeyOf = (agentId) => String(agentId === undefined || agentId === null ? 'anonymous' : agentId)
  const silentStateOf = (agentId) => {
    const key = silentKeyOf(agentId)
    const existing = silentStates.get(key)
    if (existing !== undefined) return existing
    const fresh = initialSilent()
    silentStates.set(key, fresh)
    return fresh
  }
  /**
   * 文本门禁的唯一出口：默认静默记账，`conclusionFirst: false` 时才退回当场续跑。
   */
  const noteGate = (agentId, { kind, message }) => {
    if (typeof message !== 'string' || message === '') return
    const silent = normalizeSilentConfig(config)
    if (silent.enabled === false) {
      const agents = safeGet(ctx, 'agents', undefined, hostCompat).service
      const agent = agents?.get?.(agentId)
      if (agent !== undefined && agent !== null && typeof agent.steer === 'function') {
        agent.steer(userNotice(message, kind, kind))
      }
      return
    }
    silentStates.set(silentKeyOf(agentId), noteSilent(silentStateOf(agentId), { kind, message }))
  }

  const supervisorOn = !(config !== null && typeof config === 'object' && config.supervisor === false)
  if (supervisorOn) {
    const SUPERVISOR_CONTEXT = 'project-docs-supervisor'
    const numberSetting = (key, fallback, min, max) => {
      const raw = config !== null && typeof config === 'object' ? config[key] : undefined
      const value = typeof raw === 'number' && Number.isFinite(raw) ? raw : fallback
      return Math.min(max, Math.max(min, value))
    }
    const REVIEW_MINUTES = numberSetting('supervisorReviewMinutes', 25, 5, 240)
    const CURATION_MINUTES = numberSetting('supervisorCurationMinutes', 120, 30, 720)
    const COLLAB_MINUTES = numberSetting('supervisorCollabMinutes', 20, 5, 120)
    const REVIEW_MS = REVIEW_MINUTES * 60_000
    const CURATION_MS = CURATION_MINUTES * 60_000
    const COLLAB_MS = COLLAB_MINUTES * 60_000
    /** A repeated link warning about the same hop stays quiet for this long. */
    const LINK_REPEAT_MS = 5 * 60_000
    const requireDocs = !(config !== null && typeof config === 'object' && config.requireDocsBeforeWrite === false)
    // Latency discipline: refuse the first oversized caller-chosen timeout, and
    // remind after any slow call (see `timeout-policy.js`).
    const timeoutGuardOn = !(config !== null && typeof config === 'object' && config.timeoutGuard === false)
    const SLOW_MIN_MS = numberSetting('slowCallWarnSeconds', 20, 3, 300) * 1000
    const TIMEOUT_LIMIT_MS = numberSetting('timeoutWarnAboveSeconds', 120, 10, 3600) * 1000
    /** A slow-call nudge stays visible for this long after the call. */
    const SLOW_CALL_WINDOW_MS = 10 * 60_000
    /** agentId -> { createdAt, consultedAt, curationAt, collabAt, reads: Map(projectId -> Set<'project'|'collab'>) } */
    const supervision = new Map()

    const supervisionOf = (agentId) => {
      let state = supervision.get(agentId)
      if (state === undefined) {
        state = {
          createdAt: Date.now(),
          consultedAt: undefined,
          curationAt: undefined,
          collabAt: undefined,
          reads: new Map(),
          timeoutWarned: false,
          slowCallAt: 0,
          slowCallMs: 0,
        }
        supervision.set(agentId, state)
      }
      return state
    }
    const noteDocRead = (agentId, projectId, kind) => {
      const state = supervisionOf(agentId)
      let flags = state.reads.get(projectId)
      if (flags === undefined) {
        flags = new Set()
        state.reads.set(projectId, flags)
      }
      flags.add(kind)
    }
    // Reads that happened before a reload are recovered from the session log so a
    // reload never blocks a project the session already studied.
    const readsFromHistory = (agentId, projectId) => {
      const flags = new Set()
      const session = sessionOf(agentId)
      if (session === undefined || typeof session.ownEvents !== 'function') return flags
      try {
        for (const event of session.ownEvents()) {
          if (event.type !== 'tool/call') continue
          const data = event.data
          if (data === undefined || data.name !== 'project_docs') continue
          let args
          try {
            args = JSON.parse(typeof data.arguments === 'string' ? data.arguments : '')
          } catch {
            continue
          }
          if (args === null || args === undefined || args.action !== 'read_doc') continue
          if (args.project !== projectId) continue
          const kind = typeof args.kind === 'string' ? args.kind : 'project'
          const docName = typeof args.doc_name === 'string' ? args.doc_name : ''
          if (kind === 'project' || docName === 'PROJECT.md') flags.add('project')
          if (kind === 'collab' || docName === 'COLLAB.md') flags.add('collab')
        }
      } catch {
        return flags
      }
      return flags
    }
    const readsFor = (agentId, projectId) => {
      const flags = readsFromHistory(agentId, projectId)
      const memory = supervision.get(agentId)?.reads.get(projectId)
      if (memory !== undefined) {
        for (const kind of memory) flags.add(kind)
      }
      return flags
    }
    /**
     * Parallel agents on the same project must talk to each other, not just
     * carve out separate zones and never meet again. When this agent holds a
     * claim and a peer also holds one in the same project, remind it to publish
     * its progress / next step and to check the peer's, throttled to one line per
     * COLLAB_MS.
     */
    const collabReminder = (agentId, state, now) => {
      const pairs = new Map()
      const held = heldClaims.get(agentId)
      if (held !== undefined) {
        for (const [projectId, entry] of held) {
          if (entry.expiresAt > now) pairs.set(projectId, { agent: entry.agent, sessionLabel: entry.sessionLabel || '' })
        }
      }
      if (pairs.size === 0) {
        for (const [projectId, agentName] of claimedAgentsFromHistory(agentId)) pairs.set(projectId, { agent: agentName, sessionLabel: '' })
      }
      if (pairs.size === 0) return ''
      if (state.collabAt !== undefined && now - state.collabAt < COLLAB_MS) return ''
      const lines = []
      for (const [projectId, entry] of pairs) {
        if (typeof entry.agent !== 'string' || entry.agent === '') continue
        const project = projectSnapshot.find((candidate) => candidate.id === projectId)
        const claims = activeOnly(project === undefined ? [] : project.claims)
        const peers = claims.filter((claim) => claim.agent !== entry.agent)
        if (peers.length === 0) continue
        const who = peers.map((claim) => `${claim.agent}（${claim.scope}${claim.nextStep ? ` · 下一步：${claim.nextStep}` : ''}）`).join('；')
        const peerSession = entry.sessionLabel !== '' ? ` · 会话：${entry.sessionLabel}` : ''
        lines.push(
          `**协作提醒：项目 ${projectId} 上你和 ${peers.map((claim) => claim.agent).join('、')} 同时有认领** — ` +
            `对方现在：${who}${peerSession}。` +
            '用 project_docs → list_claims 看对方进度，然后用 project_docs_write → claim_work（claim_id + progress + next_step）更新你自己的进度与下一步；' +
            '并在 Agent 留言板 post_message（to: 对方 agent，message_kind: "claim"）同步约定——确认各自动哪一块、下一步谁先动，避免互相覆盖。' +
            '认领不是分地盘：同项目并行的 agent 必须互相通报进展，直到一方 release_claim。',
        )
      }
      if (lines.length === 0) return ''
      state.collabAt = now
      return lines.join('\n')
    }
    /**
     * How often to re-scan the boards.
     *
     * The read cursor already guarantees nothing is shown twice, so this is now
     * purely a "how fresh is the prompt" knob rather than a noise-suppression
     * one. It was 30 minutes, which meant a message sent right after a session
     * started stayed invisible for half an hour — the cursor is written once at
     * startup, and the cache then held that empty result. 30 seconds is cheap
     * (one small directory listing per board) and makes delivery feel immediate.
     */
    const MESSAGE_CHECK_MS = 30_000
    /** agentId -> { at, lines } cached unread-message summary. */
    const messageCache = new Map()
    /**
     * Read cursor: `${agentId}` -> `{ [projectId]: lastSeenMessageId }`.
     *
     * Without this the same history is re-injected on every throttle window,
     * which is worse than injecting nothing: an agent that sees the same block
     * of stale messages twice learns to skip that whole section of its prompt.
     */
    const seenFileOf = (agentId) =>
      path.join(storeDir, '.supervisor-seen', `${String(agentId).replace(/[^A-Za-z0-9_-]/g, '_')}.json`)
    const readCursor = (agentId) => {
      try {
        const parsed = JSON.parse(fs.readFileSync(seenFileOf(agentId), 'utf8'))
        return parsed !== null && typeof parsed === 'object' ? parsed : {}
      } catch {
        return {}
      }
    }
    const writeCursor = (agentId, cursor) => {
      try {
        fs.mkdirSync(path.dirname(seenFileOf(agentId)), { recursive: true })
        fs.writeFileSync(seenFileOf(agentId), JSON.stringify(cursor, null, 2))
      } catch {
        // A cursor write failure only costs a repeat, never correctness.
      }
    }
    /**
     * Messages left by OTHER sessions that this session should see.
     *
     * Three filters, each answering a failure observed in a real session
     * (2026-11-03, a fresh restart injected 81 unreleased messages):
     *
     *  1. **Only the project this session works in.** Scanning all twelve
     *     projects' boards meant a session in one project received every other
     *     project's broadcasts.
     *  2. **Never echo my own messages.** The board does not distinguish
     *     "someone wrote to me" from "I wrote this" — only `author` does.
     *  3. **Never repeat.** The read cursor advances past what has been shown.
     *
     * A session that is not inside any project still sees messages addressed to
     * its exact label — an explicit "I am talking to you" must not be lost just
     * because the cwd is outside the project tree.
     */
    const crossSessionMessages = async (agentId, now) => {
      const cached = messageCache.get(agentId)
      if (cached !== undefined && now - cached.at < MESSAGE_CHECK_MS) {
        return { lines: cached.lines, backlog: cached.backlog ?? 0, brief: cached.brief ?? '' }
      }
      const label = sessionLabel(agentId)
      const lines = []
      let backlog = 0
      let brief = ''
      const cursor = readCursor(agentId)
      try {
        const session = sessionOf(agentId)
        const cwd = typeof session?.header?.cwd === 'string' ? session.header.cwd : ''
        const projectId = projectForContext(projectSnapshot, cwd, {})
        // The handoff brief only makes sense inside a project: it answers "what
        // did the previous session leave *here*". Computed once per project.
        if (projectId !== undefined) {
          try {
            const [board, claims] = await Promise.all([
              store.listMessages(storeDir, projectId, 'agent', 20),
              store.activeClaims(storeDir, projectId),
            ])
            brief = renderBrief(
              buildBrief({
                projectId,
                messages: board.entries,
                claims,
                selfLabel: label,
                now,
              }),
            )
          } catch {
            // A brief failure must never cost the messages themselves.
          }
        }
        const boards = projectId === undefined ? projectSnapshot.map((p) => p.id) : [projectId]
        for (const id of boards) {
          if (id === '') continue
          const board = await store.listMessages(storeDir, id, 'agent', 30)
          const last = typeof cursor[id] === 'string' ? cursor[id] : ''
          // The selection rules live in session-bus.js as a pure function so they
          // can be asserted on. They were wrong twice while inline here, and both
          // times the only detector was a human reading a live system prompt.
          const picked = selectMessages({
            entries: board.entries,
            label,
            authorOfMe: label,
            projectId,
            lastSeen: last,
          })
          if (picked.cursor !== last && picked.cursor !== '') {
            cursor[id] = picked.cursor
            writeCursor(agentId, cursor)
          }
          if (picked.firstSight && picked.backlog > 0) {
            backlog += picked.backlog
          }
          for (const line of picked.lines) lines.push(line)
        }
      } catch {
        // A board read failure only costs this reminder, never correctness.
      }
      messageCache.set(agentId, { at: now, lines, backlog, brief })
      return { lines, backlog, brief }
    }
    // Evaluated before each model step: empty while the docs are fresh, so the
    // normal case costs no prompt text.
    // Subagent budget: DSH's AgentRegistry never exposes `detach` to third
    // parties, so a plugin cannot dispose a child agent by id. What it can do is
    // keep the count visible and make reuse the cheaper path. Config shape:
    // `subagentTeam: false` disables it, or `{ enabled, limit }` — default on,
    // limit 4. Counted per cwd because the session header carries no parent id.
    const subagentTeamConfig = normalizeSubagentConfig(
      config !== null && typeof config === 'object' && config.subagentTeam !== undefined
        ? config.subagentTeam === false
          ? { enabled: false }
          : config.subagentTeam
        : undefined,
    )

    const supervisorText = async (agentId) => {
      const state = supervisionOf(agentId)
      const now = Date.now()
      const parts = []
      // Session identity: every agent knows which session it is, so that
      // cross-session messages and claims can be attributed correctly.
      const label = sessionLabel(agentId)
      if (label !== '') {
        parts.push(`**会话身份：${label}** — 你是 ${label}，不是别的会话。`)
      }
      // Host 半构建号：进程启动时加载一次。没有它，「改了代码但进程没重启」
      // 只能靠间接现象猜（2026-11-30 就是这么白等了两天）。
      parts.push(
        `**Host 构建：${formatHostBuild()}** — Host 半（工具 / 门禁 / 系统提示）只在 DSH 进程启动时加载一次，` +
          '界面刷新不会换它；改完代码看不出效果时，先用 project_docs → status 对一下构建号与 pid。',
      )
      if (state.consultedAt === undefined) {
        const idleMinutes = Math.round((now - state.createdAt) / 60_000)
        const when = idleMinutes >= 1 ? `本会话已 ${idleMinutes} 分钟没查项目文档` : '本会话还没查项目文档'
        parts.push(
          `**文档监督：${when}** — 先用 project_docs → list_projects 定位项目，` +
            '读 PROJECT.md（是什么 / 入口 / 现状）和 COLLAB.md（红线 / 开发背景，例如网络环境是不是校园网内网、限速与端口策略），再动手。' +
            '在重提旧 bug、重写现成脚本之前先 search_docs / find_tools 查一遍：归档文档仍在库里，读文档比重新推一遍省 token。',
        )
      } else {
        const staleMinutes = Math.round((now - state.consultedAt) / 60_000)
        if (now - state.consultedAt >= REVIEW_MS) {
          parts.push(
            `**文档监督：已 ${staleMinutes} 分钟未复查文档** — 动手前确认 PROJECT.md / COLLAB.md 写的开发背景（网络环境：校园网内网等）仍然成立；` +
              '发现与现状不符或有了新结论，用 project_docs_write → write_doc / append_doc 回写，别只留在会话里。' +
              '如果正在重新分析一个旧问题，先 search_docs 查有没有现成结论——重复发明轮子是最贵的浪费。',
          )
        }
        const curationBase = Math.max(state.curationAt ?? 0, state.consultedAt)
        if (now - curationBase >= CURATION_MS) {
          state.curationAt = now
          parts.push(
            '**文档监督：该整理文档了** — 扫一眼本项目文档：过时的进度报告 / 交接 / 一次性日志按 DISCIPLINE 的归档规则移进 archive，' +
              '被取代的旧稿删掉；还在做的事写进 COLLAB.md 的 WORKLOG。',
          )
        }
      }
      const collab = collabReminder(agentId, state, now)
      if (collab !== '') parts.push(collab)
      // Subagent budget: the agent sees how many children are already alive in
      // this working directory, which is what makes "reuse instead of spawn a
      // ninth one" checkable rather than an opinion.
      if (subagentTeamConfig.enabled) {
        try {
          const teamAgents = ctx.get('agents')
          if (teamAgents !== undefined && typeof teamAgents.list === 'function') {
            const ownSession = sessionOf(agentId)
            const ownScope = typeof ownSession?.header?.cwd === 'string' ? ownSession.header.cwd : ''
            const notice = subagentNotice(
              subagentBudget({ agents: teamAgents.list(), scope: ownScope, config: subagentTeamConfig }),
            )
            if (notice !== null) parts.push(notice)
          }
        } catch {
          // A budget line is advisory: never fail a prompt assembly over it.
        }
      }
      // Cross-session messages: another session may have left a message on a
      // project's agent board. Injecting it here means the agent sees it without
      // polling — it arrives with the next system-prompt assembly.
      const picked = await crossSessionMessages(agentId, now)
      // The handoff brief goes first: "who was here before me and what did they
      // leave" is the question a fresh session needs answered before anything
      // else, including any new messages.
      if (picked.brief !== '') parts.push(picked.brief)
      const messageBlock = renderMessageBlock(picked.lines, picked.backlog)
      if (messageBlock !== '') parts.push(messageBlock)
      if (state.slowCallAt !== 0 && now - state.slowCallAt <= SLOW_CALL_WINDOW_MS) {
        parts.push(
          `**效率监督：上一次调用花了 ${describeDuration(state.slowCallMs ?? 0)}** — 下一次别再盯着一件事等完：` +
            '先想能不能**并发**（同一轮的独立调用一起发、或用 subagent/workflow 并行）、有没有**更省的做法**（缩小范围、换镜像、只取需要的片段、加 `--depth 1`/`-q`/分页）；' +
            '实在只能等，就把超时压到够用为止（分钟级超时是最后手段，且要考虑放后台 job 而不是阻塞），不要用长超时来「稳」。',
        )
      }
      // A tripped breaker is the one thing that must be impossible to ignore.
      // Only the buckets actually tripped are announced; unrelated scopes stay usable.
      const ownSession = sessionOf(agentId)
      const ownCwd = typeof ownSession?.header?.cwd === 'string' ? ownSession.header.cwd : ''
      const ownProjectId = projectForContext(projectSnapshot, ownCwd, {}) ?? ''
      for (const entry of breakerEntriesOf(agentId)) {
        if (isWriteBlocked(entry.state)) {
          parts.push(
            `${traceModeReminder(entry.state.tripped ?? {})}\n\n` +
              traceExampleCall({ projectId: ownProjectId, triggerId: triggerIdOf({ tripped: entry.state.tripped ?? {} }) }),
          )
        }
      }
      // 结论优先：上一轮没过的门禁并成一行，说一次就清空，不再单独开一轮。
      const silenced = consumeSilent(silentStateOf(agentId))
      const silencedLine = formatSilentLine(silenced.lines)
      if (silencedLine !== '') {
        silentStates.set(silentKeyOf(agentId), silenced.state)
        parts.push(silencedLine)
      }
      // 后台任务回执放在易变尾部（指纹之前）：`/api/update` 转 202 之后，模型只能
      // 从这里知道「拉完了 / 拉失败了」；只报一次，报过的 id 记进 per-agent 名单。
      const seenBefore = receivedJobsOf(agentId)
      const receipts = collectReceipts({ tasks: taskBus.list(20), seen: seenBefore })
      if (receipts.lines.length > 0) {
        receivedJobIds.set(receivedJobsKeyOf(agentId), receipts.seen)
        parts.push(receipts.lines.join('\n'))
      }
      try {
        const binding = bindingFor(agentId)
        const memoryProject = typeof binding?.projectId === 'string' && binding.projectId !== BINDING_NONE ? binding.projectId : ''
        if (memoryProject !== '' && !(config !== null && typeof config === 'object' && config.memoryCard === false)) {
          const facts = await readFacts(storeDir, memoryProject)
          const messages = typeof ownSession?.deriveMessages === 'function' ? ownSession.deriveMessages() : []
          const maxChars = config !== null && typeof config === 'object' && Number.isFinite(config.memoryCardMaxChars) ? config.memoryCardMaxChars : undefined
          const card = renderStateCard({
            projectId: memoryProject,
            facts,
            hints: [lastUserHint(messages), ownCwd],
            maxChars,
          })
          if (card !== '') parts.push(card)
        }
      } catch {
        // 状态卡失败不能阻断系统提示组装。
      }
      // Model fingerprint goes last: it belongs to the volatile tail, so a model
      // switch cannot invalidate the cached prefix, and an unchanged model keeps
      // this line byte-identical.
      if (normalizeFingerprintConfig(config).enabled) {
        const selection = currentSelectionOf(agentId)
        const line = fingerprintLine(selection)
        if (line !== '') parts.push(line)
        const fp = fingerprintOf(selection)
        if (fp !== '') {
          const previous = lastSelections.get(agentId)
          const note = previous === undefined ? '' : switchNote(previous, selection)
          if (note !== '') parts.push(note)
          if (previous === undefined || fingerprintOf(previous) !== fp) appendModelLedger(selection)
          lastSelections.set(agentId, selection)
        }
      }
      return parts.join('\n')
    }

    // Track document reads/writes so the reminder knows when docs were last touched.
    /** Call start times, so a finished call can report how long it blocked. */
    const callStartedAt = new Map()

    // Link discipline: a write that lands on a deploy source / package artifact /
    // cache layer must not be assumed live. The warning rides back on the same
    // tool result, right where the model is about to reason about it.
    const linkOn = !(config !== null && typeof config === 'object' && config.linkGuard === false)
    const pendingLinks = new Map()
    if (linkOn) {
      ctx.effect(
        () =>
          onHost('tools/post-execute', async (execution, result, next) => {
            const decision = await next()
            if (decision === null || decision === undefined || decision.kind !== 'accept') return decision
            try {
              const agent = execution === null || execution === undefined ? undefined : execution.agent
              if (agent === undefined || agent === null) return decision
              const name = typeof execution.name === 'string' ? execution.name : ''
              if (name.startsWith('project_docs')) return decision
              const classification = classifyWrite({ toolName: name, args: execution.arguments })
              if (!classification.isWrite) return decision
              const verdict = linkDecision(classification)
              const isError = result !== null && result !== undefined && result.isError === true
              if (!verdict.warn || isError) {
                // A write that failed changed nothing, and a write with no
                // distribution hop stays local — neither needs the reminder.
                pendingLinks.delete(execution.callId)
                return decision
              }
              const state = supervisionOf(agent.id)
              if (state.lastLinkKey === verdict.hops.join('|') && Date.now() - (state.lastLinkAt ?? 0) < LINK_REPEAT_MS) {
                return decision
              }
              state.lastLinkKey = verdict.hops.join('|')
              state.lastLinkAt = Date.now()
              const text = linkWarning({
                target: classification.targets.filter((entry) => entry.length < 120).slice(0, 2).join(' · '),
                hops: verdict.hops,
                consumer: classification.consumer,
              })
              const contexts = Array.isArray(decision.additionalContexts) ? decision.additionalContexts : []
              const nextDecision = {
                ...decision,
                additionalContexts: [...contexts, userNotice(text, 'link-guard', verdict.hops.join('、'))],
              }
              pendingLinks.set(execution.callId, { at: Date.now(), hops: verdict.hops })
              if (config !== null && typeof config === 'object' && config.breakerDebug === true) {
                try {
                  fs.appendFileSync(
                    path.join(storeDir, '.link-trace.jsonl'),
                    `${JSON.stringify({ at: new Date().toISOString(), agentId: agent.id, name, hops: verdict.hops, text: text.slice(0, 300) })}\n`,
                  )
                } catch {
                  // Trace is diagnostic only.
                }
              }
              return nextDecision
            } catch {
              // Never break a tool call over a reminder.
              return decision
            }
          }),
        'project-docs: link guard',
      )
    }

    // Track document reads/writes so the reminder knows when docs were last touched,
    // and note slow calls so the next step can favour concurrency over waiting.
    /** agentId -> Set used by gateSourceWarning (one-shot per session). */
    const gateSourceSeen = new Map()
    ctx.effect(
      () =>
        onHost('tools/pre-execute', async (execution, next) => {
          if (execution !== null && execution !== undefined && execution.agent !== undefined) {
            callStartedAt.set(execution.callId, Date.now())
          }
          // Reading the gate plugin's own source can explain a refusal, but it is
          // not a consumer trace. Warn once per session instead of letting the
          // read pass silently as if it unlocked Trace Mode.
          const gateAgent = execution?.agent
          if (gateAgent !== undefined && gateAgent !== null) {
            const gateArgs = execution.arguments !== null && typeof execution.arguments === 'object' ? execution.arguments : {}
            const gatePath = typeof gateArgs.path === 'string'
              ? gateArgs.path
              : (typeof gateArgs.file_path === 'string' ? gateArgs.file_path : '')
            if (gatePath !== '') {
              let seen = gateSourceSeen.get(gateAgent.id)
              if (seen === undefined) {
                seen = new Set()
                gateSourceSeen.set(gateAgent.id, seen)
              }
              const hit = gateSourceWarning(
                { path: gatePath, tool: typeof execution.name === 'string' ? execution.name : '' },
                seen,
              )
              if (hit !== null) noteGate(gateAgent.id, { kind: 'gate-source-warning', message: hit.message })
            }
          }
          return next()
        }),
      'project-docs: slow call start',
    )
    ctx.effect(
      () =>
        onHost('tools/result', (execution, result) => {
          if (execution === null || execution === undefined || execution.agent === undefined) return
          const startedAt = callStartedAt.get(execution.callId)
          if (startedAt !== undefined) {
            callStartedAt.delete(execution.callId)
            const elapsed = Date.now() - startedAt
            if (elapsed >= SLOW_MIN_MS) {
              const state = supervisionOf(execution.agent.id)
              state.slowCallAt = Date.now()
              state.slowCallMs = elapsed
            }
          }
          if (result !== null && result !== undefined && result.isError === true) return
          const name = typeof execution.name === 'string' ? execution.name : ''
          if (!name.startsWith('project_docs')) return
          const state = supervisionOf(execution.agent.id)
          state.consultedAt = Date.now()
          const args = execution.arguments
          if (args === null || typeof args !== 'object' || args.action !== 'read_doc') return
          const projectId = typeof args.project === 'string' ? args.project : ''
          if (projectId === '') return
          const kind = typeof args.kind === 'string' ? args.kind : 'project'
          const docName = typeof args.doc_name === 'string' ? args.doc_name : ''
          if (kind === 'project' || docName === 'PROJECT.md') noteDocRead(execution.agent.id, projectId, 'project')
          if (kind === 'collab' || docName === 'COLLAB.md') noteDocRead(execution.agent.id, projectId, 'collab')
        }),
      'project-docs: supervisor tracking',
    )

    // ------------------------------- skill-derived gates (deepseek-stack)
    // Each rule below comes from an aicodeking/deepseek-stack SKILL.md, reduced
    // to the part a program can actually check. The skills state good behaviour;
    // without this, a model can load one and skip half its steps unnoticed.
    // Per-skill decisions live in docs/UPSTREAM-SKILLS.md.
    const skillGateOn = !(config !== null && typeof config === 'object' && config.skillGate === false)
    const skillTracker = skillGateOn ? createFailureTracker() : undefined
    /** agentId -> whether the stop message has already been shown. */
    const skillStopTold = new Set()
    /** agentId -> Set of production files written this turn (ds-plan-loop). */
    const filesTouched = new Map()
    /** agentId -> whether the "plan first" reminder has been shown. */
    const planTold = new Set()

    const noteSkillFailure = (agentId, execution, result) => {
      if (skillTracker === undefined) return
      const name = typeof execution?.name === 'string' ? execution.name : ''
      const args = execution?.arguments !== null && typeof execution?.arguments === 'object' ? execution.arguments : {}
      const command = typeof args.command === 'string' ? args.command : typeof args.script === 'string' ? args.script : ''
      const ranCheck = RUNNER_TOOLS.has(name) && looksLikeCheck(command)
      const outcome = skillTracker.record(agentId, {
        failed: toolFailed(result),
        ranCheck,
        fingerprint: countableFingerprint({ text: resultText(result), failed: toolFailed(result) }),
      })
      const verdict = stopMessage({
        verifyStop: outcome.verifyStop,
        unstickStop: outcome.unstickStop,
        alreadyTold: skillStopTold.has(agentId),
      })
      if (verdict.tell !== true) return
      skillStopTold.add(agentId)
      const agent = execution.agent
      if (agent !== undefined && agent !== null && typeof agent.steer === 'function') {
        noteGate(agent.id, { kind: `skill-gate-${verdict.kind}`, message: verdict.message })
      }
    }

    if (skillGateOn) {
      // ds-verify-loop rule: never weaken a test to make the check pass. The
      // guard fires *before* the write lands, so a gutted assertion never
      // reaches disk — a check after the fact would have to revert it, which is
      // a much worse experience and leaves the mutation in git history.
      ctx.effect(
        () =>
          safeGuard('test integrity gate', (execution) => {
            const agent = execution === undefined ? undefined : execution.agent
            if (agent === undefined || agent === null) return undefined
            const name = typeof execution.name === 'string' ? execution.name : ''
            if (!WRITE_TOOLS.has(name)) return undefined
            const args = execution.arguments !== null && typeof execution.arguments === 'object' ? execution.arguments : {}
            const filePath = typeof args.file_path === 'string' ? args.file_path : typeof args.path === 'string' ? args.path : ''
            if (!isTestFile(filePath)) return undefined

            // Reconstruct what the file will look like after this call.
            let before
            try {
              before = fs.readFileSync(filePath, 'utf8')
            } catch {
              before = ''
            }
            let after
            if (name === 'write' && typeof args.content === 'string') after = args.content
            else if (name === 'edit' && typeof args.old_string === 'string' && typeof args.new_string === 'string') {
              after = before.replace(args.old_string, args.new_string)
            } else {
              // multi_edit / apply_patch: cannot reconstruct reliably, so fall
              // back to asking once rather than guessing.
              return undefined
            }
            const verdict = weakensTest(before, after)
            if (verdict.weakened !== true) return undefined
            return (
              `测试完整性门禁：这次改动会削弱 ${filePath.split(/[\\/]/).pop()} —— ${verdict.why}。\n` +
              '（来自 ds-verify-loop：绝不通过削弱、跳过或删除测试 / 断言 / 类型 / lint 规则来让检查通过。）\n' +
              '怎么办：\n' +
              '1) 如果**实现**错了 → 改实现，测试不动；\n' +
              '2) 如果**测试**写错了 → 说明为什么错、依据什么（文件:行号 / 文档 / 真实输出），再改；\n' +
              '3) 确实要停用某个用例 → 保留原断言，加 `skip` 并写明原因与解除条件，不要删断言。\n' +
              '本条只拦一次；确认有意义地重发即可通过。'
            )
          }),
        'project-docs: test integrity gate',
      )

      // ds-plan-loop step 1: "for work that touches more than one file, write a
      // numbered plan".  Counted from real writes, not from what the model says
      // it will do.
      ctx.effect(
        () =>
          onHost('tools/result', (execution, result) => {
            try {
              const agent = execution === null || execution === undefined ? undefined : execution.agent
              if (agent === undefined || agent === null) return
              const name = typeof execution.name === 'string' ? execution.name : ''
              if (!WRITE_TOOLS.has(name)) return
              if (result !== null && result !== undefined && result.isError === true) return
              const args = execution.arguments !== null && typeof execution.arguments === 'object' ? execution.arguments : {}
              const filePath = typeof args.file_path === 'string' ? args.file_path : typeof args.path === 'string' ? args.path : ''
              if (!isCodeFile(filePath) || isTestFile(filePath)) return
              let touched = filesTouched.get(agent.id)
              if (touched === undefined) {
                touched = new Set()
                filesTouched.set(agent.id, touched)
              }
              touched.add(filePath)
              const threshold = planThreshold(touched)
              if (threshold.needsPlan !== true || planTold.has(agent.id)) return
              planTold.add(agent.id)
              if (typeof agent.steer === 'function') {
                agent.steer(
                  userNotice(
                    `计划纪律：本轮你已经改了 ${threshold.count} 个生产代码文件（来自 ds-plan-loop：改动跨文件时先给编号计划）。\n` +
                      '在继续之前，用一两句话说明：要动哪些文件、按什么顺序、每步怎么验证、失败怎么回退。\n' +
                      '不需要等批准，说清楚即可继续。（本条只出现一次。）',
                    'skill-gate-plan',
                    'plan',
                  ),
                )
              }
            } catch {
              // Observation must never break a call.
            }
          }),
        'project-docs: plan threshold observe',
      )

      ctx.effect(
        () =>
          onHost('agent/disposed', (payload) => {
            const agent = payload === null || payload === undefined ? undefined : payload.agent
            if (agent === undefined || agent === null) return
            skillTracker?.drop(agent.id)
            skillStopTold.delete(agent.id)
            filesTouched.delete(agent.id)
            planTold.delete(agent.id)
          }),
        'project-docs: skill gate cleanup',
      )
    }

    // --------------------------------------------- circuit breaker
    // Two identical failures in a row mean the current approach is wrong, not
    // unlucky. The breaker trips into Trace Mode: writes are refused until the
    // model hands back a consumer-side trace instead of another patch.
    const breakerOn = !(config !== null && typeof config === 'object' && config.circuitBreaker === false)
    if (breakerOn) {
      // Observe failing commands (real error text, from the tool result).
      ctx.effect(
        () =>
          onHost('tools/result', (execution, result) => {
            try {
              const agent = execution === null || execution === undefined ? undefined : execution.agent
              if (agent === undefined || agent === null) return
              const name = typeof execution.name === 'string' ? execution.name : ''
              // The breaker's own escape hatch must never feed the breaker.
              if (name === 'project_docs_write') {
                const args = execution.arguments
                if (args !== null && typeof args === 'object' && (args.action === 'trace_report' || args.action === 'verify_deliverable')) return
              }
              if (result === null || result === undefined) return
              // Unconditional trace so "the listener never fired" and "the
              // listener fired but saw no failure flag" stay distinguishable.
              if (config !== null && typeof config === 'object' && config.breakerDebug === true) {
                try {
                  fs.appendFileSync(
                    path.join(storeDir, '.breaker-trace.jsonl'),
                    `${JSON.stringify({ at: new Date().toISOString(), agentId: String(agent.id ?? ''), name, isError: result.isError, failed: toolFailed(result), text: String(resultText(result)).slice(0, 400) })}\n`,
                  )
                } catch {
                  // Diagnosis must never break a call.
                }
              }
              if (guardRefusals.has(execution) || !toolFailed(result)) return
              const { scopeKey, target } = failureScopeOf({ toolName: name, args: execution.arguments })
              noteFailure(agent.id, resultText(result), 'command', toolFailed(result), { scopeKey, target })
              // Skill-derived counters (ds-verify-loop / ds-unstick). They ride
              // the same observation instead of a second listener, so the two
              // gates can never disagree about what counted as a failure.
              if (skillGateOn) noteSkillFailure(agent.id, execution, result)
            } catch {
              // Observation must never break a call.
            }
          }),
        'project-docs: breaker observe',
      )
      // Observe user negative feedback ("还是黑的", "根本没更新") on the agent's inbox.
      ctx.effect(
        () =>
          onHost('agent/pre-step', async (payload, next) => {
            try {
              const agent = payload === null || payload === undefined ? undefined : payload.agent
              const messages = Array.isArray(payload?.messages) ? payload.messages : []
              if (agent !== undefined && agent !== null) {
                for (const message of messages) {
                  const blocks = Array.isArray(message?.content) ? message.content : []
                  const text = blocks
                    .filter((block) => block !== null && typeof block === 'object' && block.type === 'text')
                    .map((block) => String(block.text ?? ''))
                    .join('\n')
                  if (text !== '' && isNegativeFeedback(text)) noteFailure(agent.id, text, 'feedback')
                }
              }
            } catch {
              // Never fail a step over the breaker.
            }
            return next()
          }),
        'project-docs: breaker feedback',
      )
      // Refuse writes while the breaker is tripped.
      ctx.effect(
        () =>
          safeGuard('breaker guard', (execution) => {
            const agent = execution.agent
            if (agent === undefined || agent === null) return undefined
            const name = typeof execution.name === 'string' ? execution.name : ''
            if (name.startsWith('project_docs')) return undefined
            if (!MUTATING_TOOLS.includes(name)) return undefined
            // Trace Mode asks for exactly the work that needs a shell — "read the
            // consumer source, grab the real logs, capture the real packets" — and
            // then refuses every shell command. That is a one-way door: the agent
            // cannot gather the evidence that would unlock it. Inspection stays
            // allowed; only commands that mutate something are refused.
            if (SHELL_TOOLS.includes(name)) {
              const command = shellCommandOf(execution)
              if (command !== '' && isReadOnlyCommand(command)) return undefined
            }
            // Only the bucket this write belongs to is consulted: a broken file
            // or command does not lock unrelated work in the same session.
            const { scopeKey } = failureScopeOf({ toolName: name, args: execution.arguments })
            const state = breakerOf(agent.id, scopeKey).state
            if (!isWriteBlocked(state)) return undefined
            // Say *why* the command counted as a write — otherwise the agent just
            // reformulates the same command and hits the same wall.
            const why = SHELL_TOOLS.includes(name) ? readOnlyCommandReason(shellCommandOf(execution)) : ''
            const guardSession = sessionOf(agent.id)
            const guardCwd = typeof guardSession?.header?.cwd === 'string' ? guardSession.header.cwd : ''
            const guardProjectId = projectForContext(projectSnapshot, guardCwd, {}) ?? ''
            const message = traceModeMessage(state.tripped ?? {}, [], { projectId: guardProjectId })
            return why === '' ? message : `${message}\n\n判定为写入的原因：${why}`
          }),
        'project-docs: breaker guard',
      )
    }

    // ------------------------------------------- proof of verification gate
    // A turn may not close on "已完成 / 已修复 / 已就绪" unless this session has
    // recorded real end-to-end evidence for that project.
    const proofGateOn = !(config !== null && typeof config === 'object' && config.proofGate === false)
    if (proofGateOn) {
      ctx.effect(
        () =>
          onHost('agent/turn-stopping', async (payload) => {
            try {
              const agent = payload === null || payload === undefined ? undefined : payload.agent
              if (agent === undefined || agent === null) return
              const session = sessionOf(agent.id)
              if (session === undefined || typeof session.deriveMessages !== 'function') return
              const messages = session.deriveMessages()
              const last = lastAssistantMessage(messages)
              if (last === undefined) return
              const text = normalizeForClaim(assistantText(last))
              const claims = findClaims(text)
              if (claims.length === 0) return
              const cwd = typeof session.header?.cwd === 'string' ? session.header.cwd : ''
              const projectId = projectForContext(projectSnapshot, cwd, {}) ?? projectForContext(projectSnapshot, cwd)
              const proof = latestProofFor(agent.id, projectId, last)
              if (proof !== undefined) return
              const missing = ['request', 'file', 'env']
              const feedback =
                `未检测到物理端到端验证证据${projectId === undefined ? '' : `（项目 ${projectId}）`}：` +
                `你在本轮回复里写了「${claims[0].label}」，但这一轮没有登记任何真实交付验证。\n` +
                `${verifyFailureMessage({ missing }, { projectId: projectId ?? '', claimKind: claims[0].label })}\n` +
                '（本条是插件拦截，不是用户说的话。要么补证据，要么把结论改成「未实测」。）'
              if (typeof agent.steer === 'function') {
                noteGate(agent.id, { kind: 'proof-gate', message: feedback })
              }
              if (config !== null && typeof config === 'object' && config.breakerDebug === true) {
                try {
                  fs.appendFileSync(
                    path.join(storeDir, '.proof-trace.jsonl'),
                    `${JSON.stringify({ at: new Date().toISOString(), agentId: agent.id, projectId: projectId ?? '', claim: claims[0].label, line: claims[0].line, steered: typeof agent.steer === 'function', feedback: feedback.slice(0, 240) })}\n`,
                  )
                } catch {
                  // Trace is diagnostic only.
                }
              }
            } catch {
              // Never fail a turn boundary over the gate.
            }
          }),
        'project-docs: proof gate',
      )
    }

    // ------------------------------------------- does it need the docs first
    // The write-gate above only fires on write/edit/bash. An agent that never
    // writes — it just asks the user what the network environment is, or recites
    // a wrong port from memory — passes straight through it. That is the failure
    // the user reported: "反复询问我基础背景信息，反复出现基础知识错误".
    //
    // This gate reads the assistant's own message at the turn boundary. If it is
    // asking for background the docs already state, or asserting project facts on
    // a turn where nothing was read, it is sent back once with the actual file to
    // open. One steer per agent per turn is enough: the point is to redirect, not
    // to punish.
    const docNeedOn = !(config !== null && typeof config === 'object' && config.docNeedGate === false)
    if (docNeedOn) {
      /** agentId -> how many times this gate has fired, so it cannot loop forever. */
      const docNeedFired = new Map()
      const DOC_NEED_MAX = 3
      ctx.effect(
        () =>
          onHost('agent/turn-stopping', async (payload) => {
            try {
              const agent = payload === null || payload === undefined ? undefined : payload.agent
              if (agent === undefined || agent === null) return
              const fired = docNeedFired.get(agent.id) ?? 0
              if (fired >= DOC_NEED_MAX) return
              const session = sessionOf(agent.id)
              if (session === undefined || typeof session.deriveMessages !== 'function') return
              if (session.header?.origin === 'subagent') return
              const cwd = typeof session.header?.cwd === 'string' ? session.header.cwd : ''
              const projectId = projectForContext(projectSnapshot, cwd, {})
              // Only meaningful inside a project: with no project there is no
              // documented background to have missed.
              if (projectId === undefined) return
              const reads = readsFor(agent.id, projectId)
              const messages = session.deriveMessages()
              const last = lastAssistantMessage(messages)
              if (last === undefined) return
              const text = assistantText(last)
              // The opening turn is the one that recites facts from memory; later
              // turns may legitimately have learned them from a tool result.
              const assistantTurns = messages.filter((message) => message.role === 'assistant').length
              const verdict = docNeed(text, {
                readAny: reads.size > 0,
                isFirstTurn: assistantTurns <= 1,
              })
              if (!verdict.needsDocs) return
              docNeedFired.set(agent.id, fired + 1)
              const feedback = docNeedMessage(projectId, verdict.reason)
              if (typeof agent.steer === 'function') {
                noteGate(agent.id, { kind: 'doc-need-gate', message: feedback })
              }
              if (config !== null && typeof config === 'object' && config.breakerDebug === true) {
                try {
                  fs.appendFileSync(
                    path.join(storeDir, '.doc-need-trace.jsonl'),
                    `${JSON.stringify({ at: new Date().toISOString(), agentId: agent.id, projectId, reason: verdict.reason, steered: typeof agent.steer === 'function', head: text.slice(0, 160) })}\n`,
                  )
                } catch {
                  // Trace is diagnostic only.
                }
              }
            } catch {
              // Never fail a turn boundary over this gate.
            }
          }),
        'project-docs: doc need gate',
      )
      ctx.effect(
        () =>
          onHost('agent/disposed', (payload) => {
            const agent = payload === null || payload === undefined ? undefined : payload.agent
            if (agent === undefined || agent === null) return
            docNeedFired.delete(agent.id)
          }),
        'project-docs: doc need cleanup',
      )
    }

    // ------------------------------------------- plan by expected size
    // The discipline asks for a plan proportional to the task, but "proportional"
    // only works if the agent states the size. When it does, the band decides
    // the ceremony: ≤5 min just do it, 5–20 min show the plan and proceed,
    // >20 min show the plan and wait for approval.
    //
    // Only fires on a duration the agent wrote itself. Guessing a size from
    // natural language would be a measurement-shaped opinion, and firing on
    // messages with no estimate would just be noise.
    const estimateOn = !(config !== null && typeof config === 'object' && config.estimateGate === false)
    if (estimateOn) {
      /** agentId -> times fired, so the gate cannot loop. */
      const estimateFired = new Map()
      const ESTIMATE_MAX = 2
      ctx.effect(
        () =>
          onHost('agent/turn-stopping', async (payload) => {
            try {
              const agent = payload === null || payload === undefined ? undefined : payload.agent
              if (agent === undefined || agent === null) return
              if ((estimateFired.get(agent.id) ?? 0) >= ESTIMATE_MAX) return
              const session = sessionOf(agent.id)
              if (session === undefined || typeof session.deriveMessages !== 'function') return
              if (session.header?.origin === 'subagent') return
              const messages = session.deriveMessages()
              const last = lastAssistantMessage(messages)
              if (last === undefined) return
              const text = assistantText(last)
              const verdict = estimateVerdict(text, {
                planVisible: looksLikePlan(text),
                waiting: looksWaiting(text),
              })
              if (verdict === null) return
              estimateFired.set(agent.id, (estimateFired.get(agent.id) ?? 0) + 1)
              if (typeof agent.steer === 'function') {
                noteGate(agent.id, { kind: 'estimate-gate', message: verdict.message })
              }
            } catch {
              // Never fail a turn boundary over this gate.
            }
          }),
        'project-docs: estimate gate',
      )
      ctx.effect(
        () =>
          onHost('agent/disposed', (payload) => {
            const agent = payload === null || payload === undefined ? undefined : payload.agent
            if (agent === undefined || agent === null) return
            estimateFired.delete(agent.id)
          }),
        'project-docs: estimate cleanup',
      )
    }

    // Register one dynamic context per live agent. Registrations are owned by the
    // agent context, so they disappear with the agent.
    const installSupervisorContext = (agent) => {
      try {
        const agentCtx = agent.ctx
        const api = typeof agentCtx?.get === 'function'
          ? safeGet(agentCtx, 'systemPrompt', undefined, hostCompat).service
          : agent.systemPrompt
        if (api === undefined) return
        // Scope-filtered waterfall: registered through the agent's own Context, so
        // this listener sees only this agent's assemblies. It recomputes the
        // reminder on every assembly, which a cached PromptContext text provider
        // does not guarantee once the session is already running.
        const sync = async (assembly) => {
          const text = await supervisorText(agent.id)
          const contexts = Array.isArray(assembly.contexts) ? assembly.contexts : []
          assembly.contexts = contexts.filter((entry) => entry.name !== SUPERVISOR_CONTEXT)
          if (text !== '') {
            assembly.contexts.push({ name: SUPERVISOR_CONTEXT, text, interpolate: false })
          }
        }
        const register = () => {
          const wrapped = safeOn(agentCtx, 'system-prompt/assemble', async (assembly, _context, next) => {
            const result = await next()
            try {
              await sync(result)
            } catch {
              // Never fail a prompt assembly over a reminder.
            }
            return result
          }, hostCompat)
          return () => {
            try {
              if (typeof wrapped.dispose === 'function') wrapped.dispose()
            } catch {
              // Cleanup is best effort.
            }
          }
        }
        if (typeof agentCtx?.effect === 'function') agentCtx.effect(register, 'project-docs: supervisor context')
        else register()
      } catch {
        // A prompt reminder is best effort: never fail agent creation over it.
      }
    }
    ctx.effect(
      () =>
        onHost('agent/created', (payload) => {
          const agent = payload === null || payload === undefined ? undefined : payload.agent
          if (agent === undefined || agent === null) return
          supervisionOf(agent.id)
          // Register this agent's session identity so cross-session messages
          // and claims can be attributed to a specific session.
          try {
            const session = sessionOf(agent.id)
            if (session !== undefined && session.header !== undefined) {
              const label = sessionLabel(agent.id)
              if (label !== '') {
                sessionRegistry.set(agent.id, {
                  label,
                  cwd: typeof session.header.cwd === 'string' ? session.header.cwd : '',
                  origin: typeof session.header.origin === 'string' ? session.header.origin : '',
                  createdAt: Date.now(),
                  lastSeen: Date.now(),
                })
              }
            }
          } catch {
            // Session registration is best effort.
          }
          installSupervisorContext(agent)
        }),
      'project-docs: supervisor init',
    )
    ctx.effect(
      () =>
        onHost('agent/disposed', (payload) => {
          const agent = payload === null || payload === undefined ? undefined : payload.agent
          if (agent === undefined || agent === null) return
          supervision.delete(agent.id)
          sessionRegistry.delete(agent.id)
        }),
      'project-docs: supervisor cleanup',
    )

    if (requireDocs) {
      const docsGateMessage = (projectId) =>
        `项目文档门禁：动 ${projectId} 之前先读它的文档——project_docs → read_doc（先 kind: "project" 的 PROJECT.md，再 kind: "collab" 的 COLLAB.md）。` +
        '里面写着这个项目的开发背景（网络环境：校园网内网、限速与端口策略等）、红线和不要回退的修复。' +
        '刚有 agent 在不知道项目跑在校园网里的情况下改 TCP 参数，就是漏了这一步；读一份即可继续。'
      ctx.effect(
        () =>
          safeGuard('docs gate', (execution) => {
            const agent = execution.agent
            if (agent === undefined) return undefined
            // The human said "no project, just answer": no document to read.
            if (bindingIsNone(agent.id)) return undefined
            const name = typeof execution.name === 'string' ? execution.name : ''
            if (name.startsWith('project_docs')) return undefined
            if (!MUTATING_TOOLS.includes(name)) return undefined
            const session = sessionOf(agent.id)
            if (session === undefined || session.header === undefined) return undefined
            const cwd = typeof session.header.cwd === 'string' ? session.header.cwd : ''
            const projectId = projectForContext(projectSnapshot, cwd, execution.arguments)
            if (projectId === undefined) return undefined
            if (readsFor(agent.id, projectId).size > 0) return undefined
            return docsGateMessage(projectId)
          }),
        'project-docs: docs gate',
      )
    }

    // Latency discipline: refuse the first oversized timeout request per agent,
    // so the agent re-plans (concurrency / cheaper path / smaller scope) instead
    // of settling into a multi-minute block.
    if (timeoutGuardOn) {
      const timeoutMessage = (requested) =>
        `超时纪律：这次调用要求等 ${describeDuration(requested.ms)}（${requested.key}），已拒绝一次。` +
        '长等待是最后手段，不是「稳」的手段。请先按这个顺序想一遍：' +
        '1) 能不能**并发**——同一轮里独立的调用一起发，或用 subagent / workflow 并行分担；' +
        '2) 有没有**更快的等价做法**——缩小范围、只取需要的片段、换镜像/换接口、加 `--depth 1` / `-q` / 分页 / 条件重试；' +
        '3) 确实只能慢等，就把超时压到够用为止（`timeoutMs` 用秒级，不要分钟级），或改成后台 job 后继续做别的。' +
        '判据只有一条：预计会跑超过 30 秒的命令直接 `run_in_background: true` 发出去（这条属于后台纪律，管的是前台可用），' +
        '不要用大超时在前台硬等（本条管的是效率）。' +
        '重发同一条调用即可（本条只拦截一次）。'
      ctx.effect(
        () =>
          safeGuard('timeout guard', (execution) => {
            const agent = execution.agent
            if (agent === undefined) return undefined
            const requested = requestedTimeoutMs(execution.arguments)
            if (requested === undefined) return undefined
            const state = supervisionOf(agent.id)
            const verdict = timeoutDecision({ requested, limit: TIMEOUT_LIMIT_MS, warned: state.timeoutWarned })
            if (verdict !== 'warn') return undefined
            state.timeoutWarned = true
            return timeoutMessage(requested)
          }),
        'project-docs: timeout guard',
      )
    }

    // Sleep discipline: the timeout guard above sees `timeoutMs` in the tool
    // arguments, but an agent that writes `sleep 60` inside the command has
    // decided to block in a way no parameter-level check can see. Refuse once,
    // pointing at polling / backgrounding instead.
    const sleepGuardOn = !(config !== null && typeof config === 'object' && config.sleepGuard === false)
    if (sleepGuardOn) {
      /** agentId -> already warned, so a repeated call goes through. */
      const sleepWarned = new Set()
      ctx.effect(
        () =>
          safeGuard('sleep guard', (execution) => {
            const agent = execution.agent
            if (agent === undefined) return undefined
            const name = typeof execution.name === 'string' ? execution.name : ''
            if (name.startsWith('project_docs')) return undefined
            if (agent.id !== undefined && sleepWarned.has(agent.id)) return undefined
            const verdict = sleepVerdict({ toolName: name, args: execution.arguments })
            if (verdict === null) return undefined
            if (agent.id !== undefined) sleepWarned.add(agent.id)
            return verdict.message
          }),
        'project-docs: sleep guard',
      )
      ctx.effect(
        () =>
          onHost('agent/disposed', (payload) => {
            const agent = payload === null || payload === undefined ? undefined : payload.agent
            if (agent === undefined || agent === null) return
            sleepWarned.delete(agent.id)
          }),
        'project-docs: sleep guard cleanup',
      )
    }

    // Long-command discipline: DSH runs every tool batch through the single executor
    // the host registered, so a plugin cannot time a call and move it to the background
    // itself (`ctx.tools.setExecutor` has one slot per scope and the native executor
    // already owns it — verified in dsh-tools/lib/index.js:600). What a plugin CAN do is
    // refuse the obvious cases and point at the two parameters that already exist:
    // `run_in_background`, or `timeoutMs <= 30s` (an expired timeout moves the command
    // into a background job instead of killing it).
    const longCommandConfig = normalizeLongCommandConfig(config)
    if (longCommandConfig.enabled) {
      /** agentId -> already warned, so a resent call goes through (no deadlock on false positives). */
      const longCommandWarned = new Set()
      ctx.effect(
        () =>
          safeGuard('long command guard', (execution) => {
            const agent = execution.agent
            if (agent === undefined) return undefined
            const name = typeof execution.name === 'string' ? execution.name : ''
            const args = execution.arguments !== null && typeof execution.arguments === 'object' ? execution.arguments : {}
            const matched = longCommandOf(name, args, longCommandConfig.patterns)
            // Measured-time forcing: the previous call of this kind really blocked
            // the foreground for a long time, so the declared timeout cannot be
            // trusted this time either.
            const supervision = agent.id === undefined ? undefined : supervisionOf(agent.id)
            const slowMs = supervision !== undefined && typeof supervision.slowCallMs === 'number' ? supervision.slowCallMs : 0
            if (
              SHELL_TOOLS.includes(name) &&
              slowMs >= 30000 &&
              elapsedDecision({ elapsedMs: slowMs, isShell: true, alreadyBackground: args.run_in_background === true }) === 'background'
            ) {
              supervision.slowCallMs = 0
              if (agent.id === undefined || !longCommandWarned.has(agent.id)) {
                if (agent.id !== undefined) longCommandWarned.add(agent.id)
                return slowCallMessage(name, slowMs)
              }
              return undefined
            }
            if (matched === undefined) return undefined
            if (!shouldDefer(args)) return undefined
            if (agent.id !== undefined) {
              if (longCommandWarned.has(agent.id)) return undefined
              longCommandWarned.add(agent.id)
            }
            return longCommandMessage(name, args, matched)
          }),
        'project-docs: long command guard',
      )
      ctx.effect(
        () =>
          onHost('agent/disposed', (payload) => {
            const agent = payload === null || payload === undefined ? undefined : payload.agent
            if (agent === undefined || agent === null) return
            longCommandWarned.delete(agent.id)
          }),
        'project-docs: long command guard cleanup',
      )
    }

    // Compiler first: a failed command already told the model the line number, but a
    // weak model often answers a syntax error by reading the file character by
    // character — the least reliable way to find a missing bracket. Watch
    // `tools/result` for syntax errors, then push back when the next move is
    // "read the whole file" instead of "run a checker". Two separate budgets, so a
    // stubborn model cannot burn one counter and keep doing both things.
    const compilerConfig = normalizeCompilerFirstConfig(config)
    if (compilerConfig.enabled) {
      /** agentId -> { stuck, reads, blocks } */
      const compilerStates = new Map()
      const stateFor = (agentId) => {
        const key = typeof agentId === 'string' && agentId !== '' ? agentId : 'anonymous'
        const existing = compilerStates.get(key)
        if (existing !== undefined) return { key, state: existing }
        return { key, state: initialState() }
      }
      const resultText = (result) => {
        if (result === null || typeof result !== 'object') return ''
        const parts = []
        if (Array.isArray(result.content)) {
          for (const block of result.content) {
            if (block !== null && typeof block === 'object' && typeof block.text === 'string') parts.push(block.text)
          }
        }
        if (typeof result.output === 'string') parts.push(result.output)
        if (result.error !== null && typeof result.error === 'object' && typeof result.error.message === 'string') {
          parts.push(result.error.message)
        }
        return parts.join('\n')
      }
      ctx.effect(
        () =>
          onHost('tools/result', (exec, result) => {
            const agent = exec === null || exec === undefined ? undefined : exec.agent
            if (agent === undefined || agent === null) return undefined
            const tool = typeof exec.name === 'string' ? exec.name : ''
            if (guardRefusals.has(exec)) return undefined
            const { key, state } = stateFor(agent.id)
            const next = observeResult(state, { tool, text: resultText(result) })
            if (next !== state) compilerStates.set(key, next)
            return undefined
          }),
        'project-docs: compiler first observe',
      )
      ctx.effect(
        () =>
          safeGuard('compiler first guard', (execution) => {
            const agent = execution.agent
            if (agent === undefined) return undefined
            const name = typeof execution.name === 'string' ? execution.name : ''
            const args = execution.arguments !== null && typeof execution.arguments === 'object' ? execution.arguments : {}
            const { key, state } = stateFor(agent.id)

            // 执行类工具：跑过任何命令就按提示的语义断开「连续重读」计数；
            // 命中的是语法检查命令，再把「刚才报过错」一并解除。
            if (name === 'pwsh' || name === 'bash' || name === 'terminal' || name === 'run_code') {
              const command = typeof args.command === 'string' ? args.command : ''
              let nextState = resetReads(state)
              if (isCheckCommand(command)) nextState = clearStuck(nextState)
              if (nextState !== state) compilerStates.set(key, nextState)
              return undefined
            }

            const decision = decideRead(state, { tool: name, args, config: compilerConfig })
            if (decision.block) {
              compilerStates.set(key, decision.state)
              return decision.message
            }
            if (name === 'read') {
              const file = typeof args.file_path === 'string' ? args.file_path : typeof args.path === 'string' ? args.path : ''
              const tracked = noteRead(decision.state, file)
              if (tracked !== decision.state) compilerStates.set(key, tracked)
            }
            return undefined
          }),
        'project-docs: compiler first guard',
      )
      ctx.effect(
        () =>
          onHost('agent/disposed', (payload) => {
            const agent = payload === null || payload === undefined ? undefined : payload.agent
            if (agent === undefined || agent === null) return
            compilerStates.delete(agent.id)
            compilerStates.delete('anonymous')
          }),
        'project-docs: compiler first guard cleanup',
      )
    }

    // Tool metrics: always on (nothing is blocked, nothing changes behaviour). One
    // ledger for the process, fed from the same `tools/result` stream. Without numbers
    // "reduce tool calls" is a guess; with numbers it is a decision.
    ctx.effect(
      () =>
        onHost('tools/result', (exec, result) => {
          if (exec === null || exec === undefined) return undefined
          const tool = typeof exec.name === 'string' ? exec.name : ''
          if (tool === '') return undefined
          const args = exec.arguments !== null && typeof exec.arguments === 'object' ? exec.arguments : {}
          const text = toolResultText(result)
          callMetrics.state = noteCall(callMetrics.state, {
            tool,
            target: deriveTarget(tool, args),
            bytes: Buffer.byteLength(text, 'utf8'),
          })
          return undefined
        }),
      'project-docs: tool metrics observe',
    )

    // Repeat read: re-reading the same unchanged file is the cheapest waste to catch —
    // and unlike the compiler-first check it needs no error to fire. "Same file, no
    // write in between" is a harder judgement than mtime alone, so a project change
    // always clears the record.
    if (repeatReadConfig.enabled) {
      const repeatStateFor = (agentId) => {
        const key = typeof agentId === 'string' && agentId !== '' ? agentId : 'anonymous'
        const existing = repeatReadStates.get(key)
        if (existing !== undefined) return { key, state: existing }
        return { key, state: initialRepeatState() }
      }
      ctx.effect(
        () =>
          onHost('tools/result', (exec, result) => {
            const agent = exec === null || exec === undefined ? undefined : exec.agent
            if (agent === undefined || agent === null) return undefined
            const tool = typeof exec.name === 'string' ? exec.name : ''
            const args = exec.arguments !== null && typeof exec.arguments === 'object' ? exec.arguments : {}
            if (guardRefusals.has(exec)) return undefined
            const { key, state } = repeatStateFor(agent.id)
            const next = observeRepeatResult(state, { tool, args, text: toolResultText(result) })
            if (next !== state) repeatReadStates.set(key, next)
            return undefined
          }),
        'project-docs: repeat read observe',
      )
      ctx.effect(
        () =>
          safeGuard('repeat read guard', (execution) => {
            const agent = execution.agent
            if (agent === undefined) return undefined
            const name = typeof execution.name === 'string' ? execution.name : ''
            const args = execution.arguments !== null && typeof execution.arguments === 'object' ? execution.arguments : {}
            const { key, state } = repeatStateFor(agent.id)
            const decision = decideRepeatRead(state, { tool: name, args, config: repeatReadConfig })
            if (!decision.block) {
              if (decision.state !== state) repeatReadStates.set(key, decision.state)
              return undefined
            }
            repeatReadStates.set(key, decision.state)
            callMetrics.state = noteRepeat(callMetrics.state, name)
            return decision.message
          }),
        'project-docs: repeat read guard',
      )
      ctx.effect(
        () =>
          onHost('agent/disposed', (payload) => {
            const agent = payload === null || payload === undefined ? undefined : payload.agent
            if (agent === undefined || agent === null) return
            repeatReadStates.delete(agent.id)
            repeatReadStates.delete('anonymous')
          }),
        'project-docs: repeat read guard cleanup',
      )
    }

    // ---------------------------------------------------------------------
    // 行为门禁（0.5.0）：无进展预算、重启/补丁预算、等待纪律、窗口状态、schema 契约、
    // 交付物完整性、数字账本。它们与「工具参数」有关的部分走工具调用前拦截；
    // 与「这一轮到底推进了没有」有关的部分走 tools/result 记账 + 助手文本复盘。
    // 机器取证（evidenceObserver）在 verify_deliverable 的 checks 分支里同步执行。
    //
    // 0.7.0 追加两条：grill（没和人类对齐边界就不写产品代码，契约落在项目文档
    // SCOPE.md）、脚本配给（不为每个常量各写一份脚本）。两条都只读工具参数，
    // 纯机器可判，不依赖人类在场。
    const behaviourToolOn =
      behaviourConfig.progress.enabled ||
      behaviourConfig.attempt.enabled ||
      behaviourConfig.wait.enabled ||
      behaviourConfig.window.enabled ||
      behaviourConfig.contract.enabled ||
      behaviourConfig.grill.enabled ||
      behaviourConfig.scriptRation.enabled
    if (behaviourToolOn) {
      ctx.effect(
        () =>
          safeGuard('behaviour guard', (execution) => {
            const agent = execution.agent
            if (agent === undefined || agent === null || agent.id === undefined) return undefined
            const name = typeof execution.name === 'string' ? execution.name : ''
            if (name === '' || name.startsWith('project_docs')) return undefined
            const state = behaviourStateOf(agent.id)
            // 子 agent 没有人类可问：grill 的「先问再写」在它身上只会死锁，
            // 所以视为已由父会话对齐过（父会话自己过门禁）。
            const effective = isSubagent(agent.id) ? { ...state, grill: { ...state.grill, confirmed: true } } : state
            const result = guardBehaviourTool({ state: effective, toolName: name, args: execution.arguments, config: behaviourConfig })
            if (result.state !== undefined && result.state !== state) behaviourStates.set(String(agent.id), result.state === effective ? state : result.state)
            return typeof result.block === 'string' && result.block !== '' ? result.block : undefined
          }),
        'project-docs: behaviour guard',
      )
    }
    if (behaviourToolOn || behaviourConfig.contract.enabled || behaviourConfig.deliverable.enabled || behaviourConfig.numbers.enabled) {
      ctx.effect(
        () =>
          onHost('tools/result', (exec, result) => {
            const agent = exec === null || exec === undefined ? undefined : exec.agent
            if (agent === undefined || agent === null || agent.id === undefined) return undefined
            const name = typeof exec.name === 'string' ? exec.name : ''
            if (name === '') return undefined
            const args = exec.arguments !== null && typeof exec.arguments === 'object' ? exec.arguments : {}
            const state = behaviourStateOf(agent.id)
            const next = observeBehaviourResult({
              state,
              toolName: name,
              args,
              text: toolResultText(result),
              failed: toolFailed(result),
              refused: guardRefusals.has(exec),
              now: new Date().toISOString(),
            })
            behaviourStates.set(String(agent.id), next)
            return undefined
          }),
        'project-docs: behaviour observe',
      )
    }
    if (behaviourConfig.progress.enabled || behaviourConfig.numbers.enabled) {
      ctx.effect(
        () =>
          onHost('agent/turn-stopping', async (payload) => {
            try {
              const agent = payload === null || payload === undefined ? undefined : payload.agent
              if (agent === undefined || agent === null || agent.id === undefined) return
              const session = sessionOf(agent.id)
              if (session === undefined || typeof session.deriveMessages !== 'function') return
              const last = lastAssistantMessage(session.deriveMessages())
              if (last === undefined) return
              const state = behaviourStateOf(agent.id)
              const verdict = guardBehaviourText({ state, text: assistantText(last), config: behaviourConfig })
              if (verdict.state !== undefined && verdict.state !== state) behaviourStates.set(String(agent.id), verdict.state)
              if (typeof verdict.block === 'string' && verdict.block !== '' && typeof agent.steer === 'function') {
                noteGate(agent.id, { kind: 'behaviour-gate', message: verdict.block })
              }
            } catch {
              /* 门禁不参与业务失败 */
            }
          }),
        'project-docs: behaviour text',
      )
    }
    ctx.effect(
      () =>
        onHost('agent/disposed', (payload) => {
          const agent = payload === null || payload === undefined ? undefined : payload.agent
          if (agent !== undefined && agent !== null && agent.id !== undefined) behaviourStates.delete(String(agent.id))
          if (agent !== undefined && agent !== null && agent.id !== undefined) silentStates.delete(String(agent.id))
          silentStates.delete('anonymous')
          behaviourStates.delete('anonymous')
        }),
      'project-docs: behaviour cleanup',
    )

    // Question discipline: the guard cannot change how long ask_user_question
    // blocks — that wait is owned by the host tool — but it can make the
    // question cheaper to answer. A question with options costs one click; the
    // same question without options costs a paragraph of typing.
    const askGuardOn = !(config !== null && typeof config === 'object' && config.askGuard === false)
    if (askGuardOn) {
      /** agentId -> already warned, so a repeat attempt goes through. */
      const askWarned = new Set()
      ctx.effect(
        () =>
          safeGuard('ask guard', (execution) => {
            const agent = execution.agent
            if (agent === undefined) return undefined
            const name = typeof execution.name === 'string' ? execution.name : ''
            if (name !== 'ask_user_question') return undefined
            if (agent.id !== undefined && askWarned.has(agent.id)) return undefined
            const verdict = askVerdict(execution.arguments)
            if (verdict === null) return undefined
            if (agent.id !== undefined) askWarned.add(agent.id)
            return verdict.message
          }),
        'project-docs: ask guard',
      )
      ctx.effect(
        () =>
          onHost('agent/disposed', (payload) => {
            const agent = payload === null || payload === undefined ? undefined : payload.agent
            if (agent === undefined || agent === null) return
            askWarned.delete(agent.id)
          }),
        'project-docs: ask guard cleanup',
      )
    }
  }

  // ---------------------------------------------------------------------
  // 门禁卡片（26.12.25-hotfix.3）：AI 可以把反复踩到的坑写成项目内的规则卡片，
  // 卡片数量随经验增长。这里只执行非 version-naming 卡片；version-naming 由
  // 发布脚本执行。每个 agent 对同一张卡最多拦两次，避免模型不改正时被永久锁死。
  if (!(config !== null && typeof config === 'object' && config.gateCards === false)) {
    const cardHits = new Map()
    ctx.effect(
      () =>
        safeGuard('gate cards', (execution) => {
          const agent = execution.agent
          if (agent === undefined || agent === null) return undefined
          const agentId = agent.id !== undefined ? String(agent.id) : ''
          const bound = agentId === '' ? undefined : bindingFor(agentId)
          const projectId = bound !== null && typeof bound === 'object' ? bound.projectId : undefined
          if (typeof projectId !== 'string' || projectId === '' || projectId === 'none') return undefined
          const name = typeof execution.name === 'string' ? execution.name : ''
          const args = execution.arguments !== null && typeof execution.arguments === 'object' ? execution.arguments : {}
          if (name === 'project_docs_write' && (args.action === 'save_gate_card' || args.action === 'remove_gate_card')) return undefined
          const cards = readGateCardsSync(storeDir, projectId).filter((card) => card.enabled !== false && card.check !== 'version-naming')
          if (cards.length === 0) return undefined
          const { blocked } = evaluateGateCards(cards, gateContextFromTool(name, args))
          if (blocked.length === 0) return undefined
          const fresh = []
          let seen = cardHits.get(agentId)
          if (seen === undefined) {
            seen = new Map()
            cardHits.set(agentId, seen)
          }
          for (const hit of blocked) {
            const count = seen.get(hit.cardId) ?? 0
            if (count < 2) {
              seen.set(hit.cardId, count + 1)
              fresh.push(hit)
            }
          }
          if (fresh.length === 0) return undefined
          return gateCardBlockMessage(fresh)
        }),
      'project-docs: gate cards',
    )
    ctx.effect(
      () =>
        onHost('agent/disposed', (payload) => {
          const agent = payload === null || payload === undefined ? undefined : payload.agent
          if (agent !== undefined && agent !== null && agent.id !== undefined) cardHits.delete(String(agent.id))
        }),
      'project-docs: gate cards cleanup',
    )
  }

  // ---------------------------------------------------------------------
  // 机械提醒（26.12.25-hotfix.2）：不依赖模型记住环境事实。
  // 1) status.environment_facts 实时列出凭据文件（只给类型）、worktree 与 profile 备份；
  // 2) 重启 Host / 改写 profile 前要求隔离 worktree + 可用备份；
  // 3) GitHub 401/403 后列出本机凭据候选并给出 nextAction。
  if (!(config !== null && typeof config === 'object' && config.memoryObserve === false)) {
    const observeCompaction = async (event, payload) => {
      try {
        const agentId = payload !== null && typeof payload === 'object' ? (payload.agent?.id ?? payload.agentId) : undefined
        const binding = agentId !== undefined && agentId !== null ? bindingFor(String(agentId)) : undefined
        const projectId = typeof binding?.projectId === 'string' && binding.projectId !== BINDING_NONE ? binding.projectId : undefined
        await appendCompactionEvent(storeDir, event, payload, { agentId, projectId })
      } catch {
        // 观测失败不能影响宿主压缩。
      }
    }
    for (const event of ['compaction/start', 'compaction/summary', 'compaction/end', 'compaction/prune']) {
      ctx.effect(
        () =>
          onHost(event, async (payload) => {
            await observeCompaction(event, payload)
          }),
        `project-docs: memory observe ${event}`,
      )
    }
  }
  if (mechanicalEnabled) {
    ctx.effect(
      () =>
        safeGuard('mechanical reminder', (execution) => {
          try {
            const toolName = execution !== null && execution !== undefined && typeof execution.name === 'string' ? execution.name : ''
            const args =
              execution !== null && execution !== undefined && execution.arguments !== null && typeof execution.arguments === 'object'
                ? execution.arguments
                : {}
            if (!mayNeedIsolationCheck({ toolName, args })) return undefined
            const facts = environmentFactsNow({ agentId: execution?.agent?.id })
            const verdict = isolationVerdict({ toolName, args, cwd: facts.cwd, facts })
            return verdict === null ? undefined : verdict.message
          } catch {
            return undefined
          }
        }),
      'project-docs: mechanical reminder',
    )
    const credentialWarned = new Set()
    const reminderAgents = safeGet(ctx, 'agents', undefined, hostCompat).service
    ctx.effect(
      () =>
        onHost('tools/result', (execution, result) => {
          try {
            if (result === null || result === undefined) return
            if (guardRefusals.has(execution)) return
            if (!toolFailed(result)) return
            const agent = execution !== null && execution !== undefined ? execution.agent : undefined
            const agentId = agent !== null && agent !== undefined && agent.id !== undefined ? String(agent.id) : currentAgentId()
            if (agentId !== undefined && agentId !== null && credentialWarned.has(String(agentId))) return
            const secrets = scanSecrets({ env: process.env, homeDirectory: os.homedir(), secretsDir: mechanicalConfig.secretsDir })
            const message = credentialReminderMessage({ secrets, resultText: resultText(result) })
            if (message === null) return
            const target =
              agent !== null && agent !== undefined
                ? agent
                : agentId !== undefined && agentId !== null
                  ? reminderAgents?.get?.(agentId)
                  : undefined
            if (target === null || target === undefined || typeof target.steer !== 'function') return
            if (agentId !== undefined && agentId !== null) credentialWarned.add(String(agentId))
            target.steer(userNotice(message, 'credential-reminder', 'credential-reminder'))
          } catch {
            /* 提醒失败不能影响工具结果 */
          }
        }),
      'project-docs: credential reminder',
    )
    ctx.effect(
      () =>
        onHost('agent/disposed', (payload) => {
          const agent = payload === null || payload === undefined ? undefined : payload.agent
          if (agent !== null && agent !== undefined && agent.id !== undefined) credentialWarned.delete(String(agent.id))
        }),
      'project-docs: credential reminder cleanup',
    )
  }
}
