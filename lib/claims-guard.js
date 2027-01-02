/**
 * Pure helpers for the "no claim, no mutation" guard.
 *
 * The guard has two jobs:
 *  1. work out which project an execution belongs to, from the session cwd and
 *     the tool arguments (an agent may `cd` elsewhere or pass absolute paths);
 *  2. decide what to do: allow / prompt once / block because someone else holds
 *     an active claim.
 *
 * Identity is per session: a claim taken through `project_docs_write →
 * claim_work` is remembered for the session id that issued it.
 */

/**
 * Normalize a path for prefix comparison on the platform that produced it.
 *
 * Why the platform matters:
 *   - On Windows both separators are real, and the filesystem is
 *     case-insensitive, so folding to `\` + lowercase is correct there.
 *   - On macOS the filesystem is case-insensitive too (by default).
 *   - On Linux neither is true: `\` is a legal filename character and
 *     `/srv/App` is a different directory from `/srv/app`. Folding case there
 *     would make two distinct projects collide.
 */
export function normalizePath(value, platform = process.platform) {
  const raw = String(value ?? '')
  const foldCase = platform === 'win32' || platform === 'darwin'
  let text = foldCase ? raw.replace(/[\\/]+/g, '\\') : raw.replace(/\/+/g, '/')
  // Trailing whitespace and separators both go: `D:\work\proj\  ` is the same
  // directory as `D:\work\proj`, and a trailing blank comes from copy-paste.
  text = text.replace(/[\\/\s]+$/, '')
  return foldCase ? text.toLowerCase() : text
}

function separatorOf(platform) {
  return platform === 'win32' || platform === 'darwin' ? '\\' : '/'
}

/**
 * True when `haystack` contains `needle` as a whole path component run.
 *
 * Substring matching is what made the old version wrong: project root
 * `/srv/app/lib` matched `/srv/app/library/x`, so a write into a *different*
 * project was attributed to this one and the claim guard silently passed it.
 * Require the match to start at a separator (or index 0) and to end at a
 * separator (or end of string).
 */
function containsPath(haystack, needle, platform) {
  const sep = separatorOf(platform)
  let from = 0
  for (;;) {
    const at = haystack.indexOf(needle, from)
    if (at === -1) return false
    const before = at === 0 ? sep : haystack[at - 1]
    const afterIndex = at + needle.length
    const after = afterIndex >= haystack.length ? sep : haystack[afterIndex]
    const startOk = before === sep || before === '\n' || before === '"' || before === ' '
    const endOk = after === sep || after === '"' || after === '\n' || after === ',' || after === ' '
    if (startOk && endOk) return true
    from = at + 1
  }
}

function safeJson(value) {
  try {
    return JSON.stringify(value ?? '')
  } catch {
    return ''
  }
}

/** Longest matching project root wins, so nested projects beat their parent. */
export function projectForContext(roots, cwd, args, platform = process.platform) {
  if (!Array.isArray(roots) || roots.length === 0) return undefined
  const haystack = `${normalizePath(cwd, platform)}\n${normalizePath(safeJson(args), platform)}`
  if (haystack.trim() === '') return undefined
  let best
  let bestLength = -1
  for (const entry of roots) {
    const root = normalizePath(entry?.root, platform)
    if (root === '' || !containsPath(haystack, root, platform)) continue
    if (root.length > bestLength) {
      best = entry
      bestLength = root.length
    }
  }
  return best === undefined ? undefined : best.id
}

/** Drop claims that already expired (the store does this too, but caches age). */
export function activeOnly(claims, now = Date.now()) {
  if (!Array.isArray(claims)) return []
  return claims.filter((claim) => Number.isFinite(Date.parse(claim?.expiresAt)) && Date.parse(claim.expiresAt) > now)
}

/**
 * Replay the session log for one project (0.8.4): did this session call
 * `claim_work`, and under which agent name?
 *
 * Why the log instead of memory: `heldClaims` lives in the Host process and
 * is gone after a restart or HMR reload, while the store still lists our live
 * claim. Without the name the risk guard treated our own claim as "someone
 * else's" and hard-refused every write — even `claim_work(claim_id)` renewals
 * could not get back in without releasing first. A later `release_claim`
 * clears it, matching the old "claimed at some point is not enough" rule.
 *
 * @param {Array<{type?: string, data?: {name?: string, arguments?: object}}>} events
 * @param {string} projectId
 * @returns {{ claimed: boolean, agent: string }}
 */
export function claimHistoryOf(events, projectId) {
  let claimed = false
  let agent = ''
  if (!Array.isArray(events)) return { claimed, agent }
  for (const event of events) {
    if (event === null || typeof event !== 'object' || event.type !== 'tool/call') continue
    const data = event.data
    if (data === null || typeof data !== 'object' || data.name !== 'project_docs_write') continue
    // 0.8.4 真实 Host 验收发现：session 日志里 tool/call 的 data.arguments 是
    // **JSON 字符串**（`"{\"action\":\"claim_work\",...}"`），不是已解析对象；
    // 只认 object 会让历史回放在真实日志上永远返回 claimed:false，修复等于没生效。
    const raw = data.arguments
    let args
    if (raw !== null && typeof raw === 'object') args = raw
    else if (typeof raw === 'string') {
      try {
        const parsed = JSON.parse(raw)
        args = parsed !== null && typeof parsed === 'object' ? parsed : undefined
      } catch {
        args = undefined
      }
    }
    const action = typeof args?.action === 'string' ? args.action : ''
    if (action !== 'claim_work' && action !== 'release_claim') continue
    const declared = typeof args.project === 'string' ? args.project : ''
    if (declared !== '') {
      if (declared !== projectId) continue
    } else {
      let text
      try {
        text = JSON.stringify(data) ?? ''
      } catch {
        text = ''
      }
      if (!text.includes(projectId)) continue
    }
    if (action === 'release_claim') {
      claimed = false
      agent = ''
      continue
    }
    claimed = true
    if (typeof args.agent === 'string' && args.agent !== '') agent = args.agent
  }
  return { claimed, agent }
}

/**
 * @returns {'allow' | 'prompt' | 'block'}
 *   allow  — this session already holds a live claim on the project OR is the
 *            claimant itself (`self`): in-memory claim bookkeeping can lag behind
 *            the store (a claim taken in a previous process, an agent name that
 *            differs from the session agent), and the old guard then told the
 *            claimant「还没有任何活跃认领」— a false positive fixed in 0.8.1;
 *   block  — another agent holds a live claim and this session holds none;
 *   prompt — nobody holds a claim yet: warn once, then allow.
 */
export function claimDecision({ claimed = false, warned = false, others = [], self = false } = {}) {
  if (claimed || self) return 'allow'
  if (Array.isArray(others) && others.length > 0) return 'block'
  if (warned) return 'allow'
  return 'prompt'
}

/**
 * Copy-pasteable claim_work call. Mirrors the breaker's trace example: the
 * refusal message carries the exact tool call so the agent does not have to
 * reconstruct the argument shape from prose (0.8.1).
 *
 * @param {{ projectId?: string, agent?: string, scope?: string }} [options]
 * @returns {string}
 */
export function claimExampleCall({ projectId = '', agent = '', scope = '' } = {}) {
  const id = projectId === '' ? '<project-id>' : projectId
  const who = agent === '' ? '<你的 agent 标识>' : agent
  const what = scope === '' ? '<你负责的块，例如 lib/ 门禁>' : scope
  return (
    '嵌套宿主：每次只执行一行，替换实际范围并保留紧凑 JSON。\n' +
    `inspect(await tools.project_docs(${JSON.stringify({ action: 'list_claims', project: id })}))\n` +
    `inspect(await tools.project_docs_write(${JSON.stringify({ action: 'claim_work', project: id, agent: who, scope: what })}))\n` +
    '```json\n' +
    'project_docs_write({\n' +
    '  action: "claim_work",\n' +
    `  project: "${id}",\n` +
    `  agent: "${who}",\n` +
    `  scope: "${what}",\n` +
    '  ttl_minutes: 120\n' +
    '})\n' +
    '```'
  )
}

/**
 * Message shown when the agent asking for a claim is already the claimant: no
 * 「还没有任何活跃认领」 wording, just how to continue (update progress instead
 * of claiming again).
 *
 * @param {string} projectId
 * @param {string} agentName
 * @returns {string}
 */
export function selfClaimMessage(projectId, agentName = '') {
  const who = typeof agentName === 'string' && agentName.trim() !== '' ? agentName.trim() : '你'
  return (
    `认领自检（项目 ${projectId}）：你（${who}）已经认领了该项目/该范围，无需重复认领。` +
    '用 project_docs → list_claims 确认自己的 claim_id 与 scope；' +
    '继续推进时用 project_docs_write → claim_work（claim_id + progress + next_step）更新进度与下一步，' +
    '与同项目其他 Agent 用 post_message（to: 对方 agent）同步。'
  )
}
