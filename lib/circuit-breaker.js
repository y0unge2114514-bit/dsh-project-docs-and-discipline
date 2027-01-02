/**
 * Circuit breaker for repeated failed attempts (pure functions, no Cordis, no I/O).
 *
 * The failure this targets: a model keeps patching the same symptom (黑屏 / 没更新
 * / 下载慢) in the same wrong direction dozens of times, never reading the code
 * that actually consumes the artifact. After two identical failure fingerprints
 * the breaker trips into **Trace Mode**: writes are refused until the model
 * produces evidence that it traced the real consumer path.
 *
 * 0.8.0: the breaker is now keyed by **agent + failure scope** (file / command /
 * doc target) instead of agent alone. 0.7.0 locked the whole agent after two
 * failures on one file, so an unrelated fix in another file was refused too.
 * Argument-validation failures (`invalid arguments`, `missing required`, …) are
 * soft: they are the model's own typo, not a failing system, and never count.
 *
 * @module @local/dsh-project-docs/circuit-breaker
 */

import { execTextOf } from './exec-policy.js'

/** The two ways a failure gets reported: user feedback, or a failing command. */
export const FAILURE_SOURCES = ['feedback', 'command']

/** How many identical fingerprints before the breaker trips. */
export const TRIP_THRESHOLD = 2

/** Stable rule id used to correlate breaker refusals with trace_report records. */
export const BREAKER_RULE_ID = 'G-CIRCUIT'

/** Machine-readable top-of-message tag: the unlock action goes first. */
export const NEXT_ACTION_TAG = '【nextAction】'

/**
 * Paths that belong to the gate plugin itself, not to the project whose failure
 * is being traced. Reading these can explain *why the gate refused*, but it
 * never unlocks Trace Mode: the breaker asks for the consumer chain of the
 * artifact that failed (0.8.1).
 */
export const GATE_SOURCE_FILES = [
  'lib/index.js',
  'lib/circuit-breaker.js',
  'lib/claims-guard.js',
  'lib/evidence-policy.js',
  'lib/link-policy.js',
  'lib/risk-policy.js',
  'lib/store.js',
  'lib/kb.js',
  'test/',
]

/** Directory markers that identify a path as living inside the gate plugin. */
const GATE_REPO_MARKERS = ['dsh-project-docs', '.dsh-docs']

/** True for the rule-level account ("the gate itself misjudged"). */
const RULE_LEVEL_PATTERN = /(?:误判|false[\s-]?positive|门禁本身|规则命中|命中(?:了)?规则|hasRedirection|readOnlyCommandReason|link-policy\.js)/i

/**
 * Which gate-plugin source entry (if any) a path points at.
 *
 * `requireRepo` separates the two questions this answers:
 *  - a *file read* (`gateSourceWarning`): `<drive>:/work/my-app/lib/index.js`
 *    is an ordinary project file, so the path must sit inside the plugin repo first;
 *  - a *trace citation* (`traceEvidence`): an agent working on the plugin cites
 *    `lib/index.js:2930` relative to the plugin root, so a bare relative path
 *    matching a gate file is already the gate's own source.
 *
 * @param {string} filePath
 * @param {{ requireRepo?: boolean }} [options]
 * @returns {string} matched entry, or ''
 */
export function gateSourceFileOf(filePath, { requireRepo = true } = {}) {
  const raw = String(filePath ?? '')
    .replace(/:\d+$/, '')
    .replace(/\\/g, '/')
    .replace(/\/+/g, '/')
    .replace(/^\.\//, '')
  if (raw === '') return ''
  const lower = raw.toLowerCase()
  if (requireRepo) {
    const inRepo = GATE_REPO_MARKERS.some((marker) => lower.includes(`/${marker}/`) || lower.startsWith(`${marker}/`))
    if (!inRepo) return ''
  }
  for (const entry of GATE_SOURCE_FILES) {
    if (entry.endsWith('/')) {
      if (lower.startsWith(entry) || lower.includes(`/${entry}`)) return entry
    } else if (lower === entry || lower.endsWith(`/${entry}`)) {
      return entry
    }
  }
  return ''
}

/**
 * One-shot warning when an agent reads the gate plugin's own source while a
 * breaker bucket is tripped: that read cannot count as a consumer trace.
 *
 * @param {{ path?: string, tool?: string }} input
 * @param {Set<string>} [state] per-session memory; the caller passes its own Set
 * @returns {{ message: string, path: string, file: string } | null}
 */
export function gateSourceWarning({ path: filePath = '', tool = '' } = {}, state = new Set()) {
  const file = gateSourceFileOf(filePath, { requireRepo: true })
  if (file === '') return null
  if (state !== null && typeof state === 'object' && typeof state.has === 'function' && state.has('gate-source')) {
    return null
  }
  if (state !== null && typeof state === 'object' && typeof state.add === 'function') state.add('gate-source')
  const message = (
    `**${NEXT_ACTION_TAG} 读门禁插件源码不算解锁** — 你刚用 \`${tool || 'read'}\` 读的是门禁插件源码（${file}）。` +
    '门禁插件源码只能帮助理解规则为什么拒绝，不算解锁证据；Trace Mode 要求的是「项目消费端真实源码」的文件:行号。' +
    '请回到项目代码本身，找到真正读取/执行失败产物的那段代码，再用 `project_docs_write → trace_report` 提交。' +
    '本警告每个会话只提示一次。'
  )
  return { message, path: String(filePath ?? ''), file }
}

/** Evidence that counts as "I traced the real consumer". */
const TRACE_MARKERS = [
  { pattern: /\b[A-Za-z0-9_\-./\\]+\.(?:cs|ts|js|tsx|jsx|py|java|kt|go|rs|php|rb|cshtml|lua|sh|ps1)\s*:\s*\d+/,
    label: '真实消费端源码的「文件:行号」' },
  { pattern: /(?:\b|^)(?:access\.log|error\.log|npm-debug|stderr)\b/i, label: '真实日志（access.log / error.log）' },
  { pattern: /\b(?:tcpdump|wireshark|curl\s+-i|ss\s+-tnp|netstat)\b/i, label: '真实网络包 / 真实请求' },
  { pattern: /\bstack(?:\s|-)?trace\b|调用栈|回溯|Traceback \(most recent call last\)/i, label: '真实调用栈' },
  // The four markers above all assume "the failure is a bug in some source file".
  // When the failure is the *gate itself* (a rule false-positives and refuses the
  // very command that would gather evidence) there is no `Program.cs:2841` to
  // cite, so the breaker used to be a one-way door. Accept a rule-level account:
  // which rule fired, where it lives, and a counter-example.
  {
    pattern: /(?:误判|false[\s-]?positive|门禁本身|规则命中|命中(?:了)?规则|hasRedirection|readOnlyCommandReason|link-policy\.js)/i,
    label: '门禁误判说明（规则层问题，不是源码 bug：命中哪条规则 + 可复核反证）',
  },
]

/** Tools whose failures are scoped to a file path. */
const FILE_TOOLS = ['write', 'edit', 'multi_edit', 'apply_patch']
/** Tools whose failures are scoped to the command head. */
// fl_bash / run_code 也是执行工具：旧实现把它们当成无目标，失败全落进 agent
// 全局桶，一个坏命令锁死所有文件。
const SHELL_TOOLS = ['ops_bash', 'pwsh', 'bash', 'fl_bash', 'run_code', 'terminal']
/** project_docs actions that only read; everything else is a write scope. */
const READ_ONLY_DOC_ACTIONS = [
  'status', 'tool_stats', 'list_projects', 'list_docs', 'read_doc', 'search_docs',
  'list_messages', 'find_tools', 'list_claims',
]
/** Executables whose second token identifies *what* is being run. */
const COMMAND_HEADS = [
  'node', 'npm', 'pnpm', 'yarn', 'npx', 'python', 'python3', 'py', 'pwsh', 'powershell',
  'bash', 'sh', 'cmd', 'git', 'docker', 'curl', 'wget', 'ssh', 'scp', 'rsync', 'tar', 'zip',
]

/**
 * Empty breaker state.
 * @returns {{ failures: Record<string, {count: number, firstAt: string, lastAt: string}>,
 *             tripped: null | { fingerprint: string, count: number, at: string, source: string, target: string },
 *             traceSubmitted: boolean }}
 */
export function emptyState() {
  return { failures: {}, tripped: null, traceSubmitted: false }
}

/**
 * The bucket key for one agent + failure scope. An empty scope keeps the 0.7.0
 * agent-global behaviour (user negative feedback).
 *
 * @param {string} agentId
 * @param {string} [scopeKey]
 * @returns {string}
 */
export function breakerKey(agentId, scopeKey = '') {
  const id = String(agentId ?? '')
  const scope = String(scopeKey ?? '')
  return scope === '' ? id : `${id}::${scope}`
}

/**
 * Derive `{ scopeKey, target }` from a tool call, so a failure on file A does not
 * lock file B. Returns empty strings for tools with no meaningful target.
 *
 * @param {{ toolName?: string, args?: object }} call
 * @returns {{ scopeKey: string, target: string }}
 */
export function failureScopeOf({ toolName = '', args = {} } = {}) {
  const name = String(toolName ?? '')
  const input = args !== null && typeof args === 'object' ? args : {}
  if (FILE_TOOLS.includes(name)) {
    const file = firstString(input.file_path, input.path, input.file, input.target, input.target_file, input.filename)
    return file === '' ? { scopeKey: '', target: '' } : { scopeKey: `file:${file}`, target: file }
  }
  if (SHELL_TOOLS.includes(name)) {
    const command = execTextOf(input)
    const head = commandHead(command)
    return head === '' ? { scopeKey: '', target: '' } : { scopeKey: `cmd:${head}`, target: head }
  }
  if (name === 'project_docs_write') {
    const action = firstString(input.action)
    if (action === '') return { scopeKey: '', target: '' }
    if (READ_ONLY_DOC_ACTIONS.includes(action)) {
      const project = firstString(input.project)
      const doc = firstString(input.doc_name, input.doc)
      const target = project === '' ? action : `${project}/${doc === '' ? action : doc}`
      return { scopeKey: `doc:${target}`, target }
    }
    return { scopeKey: `write:${action}`, target: action }
  }
  return { scopeKey: '', target: '' }
}

function firstString(...values) {
  for (const value of values) {
    if (typeof value === 'string' && value.trim() !== '') return value.trim()
  }
  return ''
}

/** First line of a shell command, reduced to `exe` or `exe subcommand`. */
function commandHead(command) {
  const line = String(command ?? '')
    .split(/\r?\n/)
    .map((part) => part.trim())
    .find((part) => part !== '') ?? ''
  const tokens = line.split(/\s+/).filter((token) => token !== '')
  if (tokens.length === 0) return ''
  const base = tokens[0]
    .replace(/^.*[\\/]/, '')
    .toLowerCase()
    .replace(/\.(exe|cmd|bat|ps1)$/, '')
  if (COMMAND_HEADS.includes(base) && tokens[1] !== undefined && !tokens[1].startsWith('-')) {
    return `${base} ${tokens[1].replace(/^["']|["']$/g, '')}`
  }
  return base
}

/**
 * Is this failure just an argument/validation mistake? Those never count toward
 * the breaker: two typos must not lock the agent out of fixing the real bug.
 *
 * @param {string} text
 * @returns {boolean}
 */
export function isSoftFailure(text) {
  const source = String(text ?? '')
  if (source === '') return false
  return (
    /invalid arguments?/i.test(source) ||
    /missing required (?:parameter|argument|field)/i.test(source) ||
    /required (?:parameter|argument|field) (?:is )?(?:missing|required)/i.test(source) ||
    /schema validation (?:failed|error)/i.test(source) ||
    /unknown action/i.test(source) ||
    /invalid_input/i.test(source) ||
    /(?:参数错误|参数校验|参数无效|缺少(?:必填|必需)参数|参数.*不能为空|不能为空)/.test(source)
  )
}

/**
 * Record one failure observation and advance the state machine.
 *
 * @param {object} state previous state (see emptyState)
 * @param {object} input
 * @param {string} input.fingerprint normalized fingerprint ('' = ignore)
 * @param {string|number} input.at timestamp (ISO string; numbers accepted for legacy tests)
 * @param {string} [input.source] 'feedback' | 'command'
 * @param {string} [input.target] the file / command / doc this failure was about
 * @param {boolean} [input.soft] soft failures (argument validation) never count
 * @returns {{ state: object, tripped: boolean, justTripped: boolean, count: number }}
 */
export function recordFailure(state, { fingerprint = '', at = new Date().toISOString(), source = 'command', target = '', soft = false } = {}) {
  const current = normalizeState(state)
  if (fingerprint === '' || soft === true) {
    return { state: current, tripped: current.tripped !== null, justTripped: false, count: 0 }
  }
  const previous = current.failures[fingerprint]
  const count = (previous?.count ?? 0) + 1
  const next = {
    failures: { ...current.failures, [fingerprint]: { count, firstAt: previous?.firstAt ?? at, lastAt: at, source, target } },
    tripped: current.tripped,
    traceSubmitted: current.traceSubmitted,
  }
  let justTripped = false
  if (next.tripped === null && count >= TRIP_THRESHOLD) {
    next.tripped = { fingerprint, count, at, source, target }
    next.traceSubmitted = false
    justTripped = true
  }
  return { state: next, tripped: next.tripped !== null, justTripped, count }
}

function normalizeState(state) {
  const source = state !== null && typeof state === 'object' ? state : {}
  const failures = source.failures !== null && typeof source.failures === 'object' ? { ...source.failures } : {}
  return {
    failures,
    tripped: source.tripped !== null && typeof source.tripped === 'object' ? { ...source.tripped } : null,
    traceSubmitted: source.traceSubmitted === true,
  }
}

/** True when writes must be refused right now. */
export function isWriteBlocked(state) {
  const current = normalizeState(state)
  return current.tripped !== null && current.traceSubmitted !== true
}

/**
 * `触发事件：<fingerprint> 于 <时间> 第 N 次出现（来源：<source>，目标：<target>）`
 * Accepts either the breaker state or `{ tripped }`; returns '' when not tripped.
 *
 * @param {object} state
 * @returns {string}
 */
export function formatTrigger(state) {
  const source = state !== null && typeof state === 'object' ? state : {}
  const tripped = source.tripped !== null && typeof source.tripped === 'object' ? source.tripped : null
  if (tripped === null) return ''
  const fingerprint = typeof tripped.fingerprint === 'string' && tripped.fingerprint !== ''
    ? tripped.fingerprint.slice(0, 100)
    : '（同一失败）'
  const count = Number.isFinite(tripped.count) ? tripped.count : TRIP_THRESHOLD
  const at = tripped.at === undefined || tripped.at === null || tripped.at === '' ? '未知时间' : String(tripped.at)
  const origin = typeof tripped.source === 'string' && tripped.source !== '' ? tripped.source : 'command'
  const target = typeof tripped.target === 'string' && tripped.target !== '' ? tripped.target : '未指定目标'
  return `触发事件：${fingerprint} 于 ${at} 第 ${count} 次出现（来源：${origin}，目标：${target}）`
}

/**
 * Stable id for one trip: `fingerprint@at`. trace_report stores the same value
 * so a report can be matched back to the event that caused the lock.
 *
 * @param {object} state
 * @returns {string}
 */
export function triggerId(state) {
  const source = state !== null && typeof state === 'object' ? state : {}
  const tripped = source.tripped !== null && typeof source.tripped === 'object' ? source.tripped : null
  if (tripped === null) return ''
  const fingerprint = typeof tripped.fingerprint === 'string' ? tripped.fingerprint : ''
  const at = tripped.at === undefined || tripped.at === null ? '' : String(tripped.at)
  return `${fingerprint}@${at}`
}

/** `file.ext:123` citations anywhere in a trace submission (global regex). */
const SOURCE_LINE_PATTERN = /\b[A-Za-z0-9_\-./\\]+\.(?:cs|ts|js|tsx|jsx|py|java|kt|go|rs|php|rb|cshtml|lua|sh|ps1)\s*:\s*\d+/g

/**
 * Does this text look like a real trace of the consumer path?
 *
 * 0.8.1: a `file:line` citation that points at the gate plugin's own source
 * (`lib/index.js:2930`, `lib/circuit-breaker.js:88`, `test/…`) does NOT count.
 * The breaker exists to force a look at the *consumer* side; reading the gate
 * tells you why you were refused, only the consumer chain tells you why the
 * artifact failed. A rule-level account (误判 / false positive) is still
 * accepted — that is the gate-misjudged escape hatch, not a plugin-source trace.
 *
 * @param {string} text
 * @returns {{ ok: boolean, markers: string[], rejectedPaths: string[] }}
 */
export function traceEvidence(text) {
  const source = String(text ?? '')
  const citations = source.match(SOURCE_LINE_PATTERN) ?? []
  const rejectedPaths = []
  const validCitations = []
  for (const citation of citations) {
    const gateFile = gateSourceFileOf(citation, { requireRepo: false })
    if (gateFile !== '') rejectedPaths.push(citation)
    else validCitations.push(citation)
  }
  const markers = []
  for (const [index, entry] of TRACE_MARKERS.entries()) {
    // The first marker is the generic `file:line` citation; it only counts when
    // at least one citation is NOT gate-plugin source.
    if (index === 0 && validCitations.length === 0) continue
    if (entry.pattern.test(source)) markers.push(entry.label)
  }
  // The gate-misjudged path is explicit: keep it even if the only citation is a
  // gate file (e.g. "lib/link-policy.js:257 hasRedirection 误判").
  if (RULE_LEVEL_PATTERN.test(source) && !markers.includes(TRACE_MARKERS[4].label)) {
    markers.push(TRACE_MARKERS[4].label)
  }
  return { ok: markers.length > 0, markers, rejectedPaths }
}

/**
 * Try to clear a tripped breaker with a trace submission.
 *
 * @param {object} state
 * @param {string} text the trace submission
 * @param {string} [at]
 * @returns {{ state: object, cleared: boolean, markers: string[] }}
 */
export function tryClear(state, text, at = new Date().toISOString()) {
  const current = normalizeState(state)
  const source = String(text ?? '')
  const evidence = traceEvidence(source)
  const hasCausalChain = /\s(?:→|->)\s/.test(source)
  const sourceOnly = evidence.markers.length === 1 && evidence.markers[0] === TRACE_MARKERS[0].label
  const missing = sourceOnly && !hasCausalChain ? ['失败因果说明'] : []
  // On refusal, still hand back what *was* recognised: the agent has to be able
  // to see what it already got right instead of rewriting the trace blindly.
  if (!evidence.ok || missing.length > 0) {
    const citation = source.match(SOURCE_LINE_PATTERN)?.[0] ?? '<文件:行号>'
    return {
      state: current,
      cleared: false,
      markers: evidence.markers,
      rejected: source.slice(0, 200),
      missing,
      fix: missing.length > 0 ? `${citation} → 它做了什么 → 为什么导致当前结果` : '',
    }
  }
  return {
    state: { failures: {}, tripped: null, traceSubmitted: true, clearedAt: at },
    cleared: true,
    markers: evidence.markers,
  }
}

/**
 * Copy-pasteable trace_report call. The model should not have to assemble the
 * argument shape from prose; one fenced call with real values is the shortest
 * path out of Trace Mode (0.8.1).
 *
 * @param {{ projectId?: string, triggerId?: string }} [options]
 * @returns {string}
 */
export function traceExampleCall({ projectId = '', triggerId = '' } = {}) {
  const project = projectId === '' ? '<project-id>' : projectId
  const id = triggerId === '' ? '<trigger_id>' : triggerId
  return (
    '嵌套宿主：替换实际证据，单独执行以下紧凑 JSON 调用。\n' +
    `inspect(await tools.project_docs_write(${JSON.stringify({ action: 'trace_report', project, rule_id: BREAKER_RULE_ID, trigger_id: id, evidence: '<真实消费端证据>' })}))\n` +
    '```json\n' +
    'project_docs_write({\n' +
    '  action: "trace_report",\n' +
    `  project: "${project}",\n` +
    `  rule_id: "${BREAKER_RULE_ID}",\n` +
    `  trigger_id: "${id}",\n` +
    '  evidence: `Program.cs:2841 只读 configs.zip，而 zip 内缺少 assets/kubejs → 资源缺失 → 黑屏`\n' +
    '})\n' +
    '```'
  )
}

/** Refusal text shown when a write is attempted inside Trace Mode. */
export function traceModeMessage(tripped = {}, markers = [], { projectId = '' } = {}) {
  const fingerprint = typeof tripped.fingerprint === 'string' ? tripped.fingerprint.slice(0, 100) : '（同一失败）'
  const count = Number.isFinite(tripped.count) ? tripped.count : TRIP_THRESHOLD
  const target = typeof tripped.target === 'string' && tripped.target !== '' ? tripped.target : '未指定目标'
  const trigger = formatTrigger({ tripped })
  const id = triggerId({ tripped })
  const evidenceList = TRACE_MARKERS.map((entry) => `- ${entry.label}`).join('\n')
  const known = markers.length === 0 ? '' : `\n（已识别到的证据类型：${markers.join('、')}——还不够，必须同时给出「文件:行号」级别的消费端逻辑。）`
  return (
    `**${NEXT_ACTION_TAG} 立刻调用 \`project_docs_write → trace_report\` 提交消费端追踪**（见文末可复制调用）；不要继续写补丁。\n` +
    `**死循环断路器已触发：同一失败已经出现 ${count} 次**，失败特征：${fingerprint}${known}\n` +
    `规则 ID：${BREAKER_RULE_ID}\n` +
    `${trigger}\n` +
    `目标：${target}\n` +
    (id === '' ? '' : `trigger_id：${id}\n`) +
    '\n' +
    '现在**禁止继续写补丁**。请先进入「源码与数据流对齐模式（Trace Mode）」，按顺序做完：\n' +
    '1) 读**消费端真实源码**：真正读取/执行这个文件的那段代码（例如 Program.cs、启动器入口、Nginx 实际路由、前端加载器）。不要猜，要打开看。\n' +
    '2) 抓**真实数据**：access.log / error.log / 真实网络包 / 真实请求响应，证明失败发生在哪一层。\n' +
    '3) 写出**消费端逻辑调用栈**，格式必须是「文件:行号 → 它做了什么 → 为什么导致当前结果」，例如：`Program.cs:2841 只读 configs.zip，而当前 zip 内缺少 assets/kubejs → 资源缺失 → 黑屏`。\n\n' +
    '**注意区分源码归属**：要读的是「项目消费端真实源码」——项目自己的 Program.cs / 启动器 / 页面加载器 / 配置读取代码。' +
    '门禁插件源码（lib/index.js、lib/circuit-breaker.js、lib/claims-guard.js、lib/link-policy.js、test/ 等）只能解释「门禁为什么拒绝」，' +
    '不算解锁证据；只引用门禁插件源码的 trace_report 会被拒绝。\n\n' +
    `可接受的证据类型：\n${evidenceList}\n\n` +
    '**可执行恢复**（按顺序）：\n' +
    `1) 调用 \`project_docs_write → trace_report\`，\`evidence:\` 里贴上面三类证据，并带上 \`rule_id: "${BREAKER_RULE_ID}"\` 与 \`trigger_id: "${id}"\`；断路器会自动解锁。\n` +
    '2) 解锁后重跑刚才失败的那条命令 / 测试，确认修复真的生效，再继续写代码。\n' +
    '3) 只读诊断不受影响（read / grep / 只读 shell 仍可使用）；如果只是参数写错，修正参数重试即可。\n\n' +
    `可直接复制的调用：\n${traceExampleCall({ projectId, triggerId: id })}`
  )
}

/** Reminder injected into the runtime context while the breaker is tripped. */
export function traceModeReminder(tripped = {}) {
  const count = Number.isFinite(tripped.count) ? tripped.count : TRIP_THRESHOLD
  const trigger = formatTrigger({ tripped })
  const target = typeof tripped.target === 'string' && tripped.target !== '' ? tripped.target : '未指定目标'
  return (
    `**${NEXT_ACTION_TAG} 立刻调用 \`project_docs_write → trace_report\` 提交消费端追踪**；不要再改代码。\n` +
    `**死循环断路：同一失败已第 ${count} 次**（规则 ID：${BREAKER_RULE_ID}，目标：${target}）— 你现在处于 Trace Mode，写操作会被拒绝。` +
    (trigger === '' ? '' : `${trigger}。`) +
    '先读**消费端真实源码**（项目自己的代码，不是门禁插件源码：lib/index.js、lib/circuit-breaker.js 等门禁插件源码不算解锁证据），' +
    '再抓真实日志/网络包，然后用 `project_docs_write → trace_report` 交出「文件:行号」级的调用栈并带上 `trigger_id`。' +
    `可直接复制的调用：{\n  action: "trace_report",\n  project: "<project-id>",\n  rule_id: "${BREAKER_RULE_ID}",\n  trigger_id: "${triggerId({ tripped })}",\n  evidence: \`...\`\n}`
  )
}
