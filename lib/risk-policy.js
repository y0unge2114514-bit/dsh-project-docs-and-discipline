/**
 * Risk policy (0.8.0 4.1): one rule set for every model — no model-name grading.
 *
 * Three levels:
 *  - `read`  read-only tools / read-only shell commands — always allowed;
 *  - `soft`  new independent file inside the caller's own machine-readable
 *            claim (or a new unclaimed file, or a build command with no path)
 *            — allowed, no one-off reminder;
 *  - `hard`  write into another agent's claim, overwrite an existing delivery
 *            you have not claimed, modify shared key files (PROJECT.md /
 *            COLLAB.md / existing docs/), write outside the caller's claim, or
 *            a claim without machine-readable `paths` — refused with rule ID +
 *            target + recovery.
 *
 * Every hard refusal must ship a recovery that actually works (0.8.1 red line):
 * overwriting a file that already exists inside your own machine-readable claim
 * is normal work and stays `soft` (rule `G-RISK-OVERWRITE-IN-CLAIM`); for a file
 * that is not claimed yet the recovery is a concrete `claim_work` call on that
 * exact path, which turns the same write into `soft` on retry.
 *
 * Claims become machine-readable through `claim_work → paths` (relative paths
 * or globs). When `paths` is missing the policy falls back to parsing path
 * tokens out of the free-text `scope`, but marks the claim `machineReadable:
 * false`: a fallback parse is a guess, so writes are still hard-refused with a
 * "please fill paths" recovery instead of silently trusting the guess.
 */
import { execTextOf, isMutatingExec, SHELL_LIKE_TOOLS } from './exec-policy.js'

export const RISK_RULE_IDS = {
  read: 'G-RISK-READ',
  claimOther: 'G-RISK-CLAIM-OTHER',
  outsideClaim: 'G-RISK-OUTSIDE-CLAIM',
  overwrite: 'G-RISK-OVERWRITE',
  overwriteInClaim: 'G-RISK-OVERWRITE-IN-CLAIM',
  shared: 'G-RISK-SHARED',
  noPaths: 'G-RISK-NO-PATHS',
  newInClaim: 'G-RISK-NEW-IN-CLAIM',
  newUnclaimed: 'G-RISK-NEW-UNCLAIMED',
  command: 'G-RISK-COMMAND',
}

const READ_TOOLS = new Set([
  'read',
  'grep',
  'glob',
  'web_search',
  'web_fetch',
  'list_claims',
  'list_agents',
  'job_list',
  'job_output',
  'acp_status',
])

const SHELL_TOOLS = new Set([...SHELL_LIKE_TOOLS, 'run_code', 'terminal'])
const PATH_KEYS = ['file_path', 'path', 'path_b', 'target']
const SHARED_BASENAMES = new Set(['project.md', 'collab.md'])
const PATH_EXTENSION = /\.(?:js|mjs|cjs|ts|tsx|json|md|txt|html|css|svg|png|jpe?g|webp|gif|pdf|pptx?|docx?|xlsx?|csv|zip|exe|dll|py|sh|ps1|ya?ml|toml|ini|log|mp4|mov|mp3|wav)$/i

function foldCase() {
  return process.platform === 'win32' || process.platform === 'darwin'
}

function safeString(value) {
  return typeof value === 'string' ? value : ''
}

/** Normalize a relative path for matching: `/` separators, no `./`, no trailing `/`. */
export function normalizeRelative(value) {
  let text = safeString(value).trim().replace(/\\/g, '/').replace(/\/+/g, '/')
  text = text.replace(/^\.\//, '').replace(/\/+$/, '')
  if (text === '.') text = ''
  return foldCase() ? text.toLowerCase() : text
}

function normalizeRoot(value) {
  let text = safeString(value).trim().replace(/\\/g, '/').replace(/\/+/g, '/').replace(/\/+$/, '')
  return foldCase() ? text.toLowerCase() : text
}

/**
 * Resolve an argument path to a project-relative target.
 * Paths inside `projectRoot` are made relative; absolute paths outside the
 * root stay absolute so they can never match a relative claim pattern.
 */
export function targetOfPath(value, projectRoot = '') {
  let text = safeString(value).trim().replace(/\\/g, '/')
  if (text === '') return ''
  const root = normalizeRoot(projectRoot)
  const folded = foldCase() ? text.toLowerCase() : text
  if (/^[a-z]:\//i.test(folded) || folded.startsWith('/')) {
    if (root !== '' && (folded === root || folded.startsWith(`${root}/`))) {
      text = text.slice(root.length).replace(/^\/+/, '')
    } else {
      return folded
    }
  }
  return normalizeRelative(text)
}

function escapeRegExp(text) {
  return text.replace(/[.+^${}()|[\]\\]/g, '\\$&')
}

/** Glob / prefix match: `**` any depth, `*` one segment, plain path = dir or file. */
export function pathMatchesPattern(pattern, target) {
  const raw = normalizeRelative(pattern)
  const path = normalizeRelative(target)
  if (raw === '' || path === '') return false
  if (!/[*?]/.test(raw)) return path === raw || path.startsWith(`${raw}/`)
  let source = ''
  for (let index = 0; index < raw.length; index += 1) {
    const char = raw[index]
    if (char === '*') {
      if (raw[index + 1] === '*') {
        source += '.*'
        index += 1
      } else {
        source += '[^/]*'
      }
    } else if (char === '?') {
      source += '[^/]'
    } else {
      source += escapeRegExp(char)
    }
  }
  try {
    return new RegExp(`^${source}$`).test(path)
  } catch {
    return false
  }
}

function pathsOfClaim(claim) {
  if (claim === null || typeof claim !== 'object') return { paths: [], machineReadable: false }
  const declared = Array.isArray(claim.paths)
    ? claim.paths.filter((entry) => typeof entry === 'string' && entry.trim() !== '')
    : []
  if (declared.length > 0) {
    return { paths: declared.map((entry) => normalizeRelative(entry)).filter(Boolean), machineReadable: true }
  }
  return { paths: parseScopePaths(claim.scope), machineReadable: false }
}

/** Extract path-like tokens from free-text scope: backticked tokens first, then bare path tokens. */
function parseScopePaths(scope) {
  const text = safeString(scope)
  if (text.trim() === '') return []
  const found = []
  const seen = new Set()
  const add = (raw, quoted = false) => {
    const value = normalizeRelative(raw)
    if (value === '' || seen.has(value)) return
    const looksPath = /[\\/]/.test(raw) || /[*?]/.test(raw) || PATH_EXTENSION.test(raw)
    if (!quoted && !looksPath) return
    seen.add(value)
    found.push(value)
  }
  for (const match of text.matchAll(/`([^`]+)`/g)) add(match[1], true)
  for (const match of text.matchAll(/(?:^|[\s（(，,、；;：:])([A-Za-z0-9_.\-*?/\\]+)/g)) {
    add(match[1])
  }
  return found
}

/** Normalize a claim into `{ paths, machineReadable }` for guard and `list_claims`. */
export function normalizeClaimPaths(claim) {
  const { paths, machineReadable } = pathsOfClaim(claim)
  return { paths: [...paths], machineReadable }
}

function claimsCover(claim, target) {
  const { paths, machineReadable } = pathsOfClaim(claim)
  if (!machineReadable) return false
  return paths.some((pattern) => pathMatchesPattern(pattern, target))
}

function isSharedCritical(target, existing) {
  const base = target.slice(target.lastIndexOf('/') + 1).toLowerCase()
  if (SHARED_BASENAMES.has(base)) return true
  return target.startsWith('docs/') && existing.includes(target)
}

const SHELL_MIME = /^(?:application|text|audio|image|video|font|message|multipart)\/[A-Za-z0-9.+-]+(?:;[A-Za-z0-9=._+-]+)*$/i
// Bare module specifiers are not filesystem write targets. They are common in
// `node -e` / inline scripts, which share a shell command with real paths.
const SHELL_MODULE_SPECIFIERS = new Set([
  'assert/strict',
  'dns/promises',
  'fs/promises',
  'path/posix',
  'path/win32',
  'readline/promises',
  'stream/consumers',
  'stream/promises',
  'stream/web',
  'timers/promises',
  'util/types',
])
const SHELL_SEGMENT = /^[A-Za-z0-9_.*?@%+~-]+$/
const SHELL_CANDIDATE = /[A-Za-z]:[\\/][^\s"'`<>|;]+|[A-Za-z0-9_.+@%\\/-]+/g
// `node -e "..."` / `node --eval '...'`: the script body is code and data, not
// a list of shell path arguments. Only concrete write calls inside it count.
const INLINE_NODE_SCRIPT = /(?:^|[\s;&|])(?:node|nodejs)(?:\.exe)?\s+(?:--?[A-Za-z][A-Za-z0-9-]*(?:=\S+)?\s+)*(?:-e|--eval|-p|--print)\s+(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|`((?:[^`\\]|\\.)*)`)/g
const JS_WRITE_CALL = /\b(?:writeFileSync|writeFile|appendFileSync|appendFile|createWriteStream|copyFileSync|copyFile|renameSync|rename|mkdirSync|mkdir|rmSync|rmdirSync|rmdir|rm|unlinkSync|unlink|truncateSync|truncate)\s*\(([^)]*)\)/g

function javascriptStringLiterals(text) {
  const values = []
  for (let index = 0; index < text.length; index += 1) {
    const quote = text[index]
    if (quote !== "'" && quote !== '"' && quote !== '`') continue
    let value = ''
    let closed = false
    for (let cursor = index + 1; cursor < text.length; cursor += 1) {
      const char = text[cursor]
      if (char === '\\' && cursor + 1 < text.length) {
        value += text[cursor + 1]
        cursor += 1
        continue
      }
      if (char === quote) {
        closed = true
        index = cursor
        break
      }
      value += char
    }
    if (closed) values.push(value)
  }
  return values
}

/** Path literals passed to write-like fs calls inside an inline JS body. */
function inlineJavaScriptTargets(body) {
  const found = []
  for (const call of body.matchAll(JS_WRITE_CALL)) {
    const name = call[0].slice(0, call[0].indexOf('(')).trim()
    const literals = javascriptStringLiterals(call[1])
    // copyFile(src, dest) / rename(src, dest): the destination is the write.
    const destinationOnly = /^(?:copyFileSync|copyFile|renameSync|rename)$/.test(name)
    const value = destinationOnly ? literals[1] : literals[0]
    if (typeof value === 'string' && value.trim() !== '' && !found.includes(value.trim())) found.push(value.trim())
  }
  return found
}

/**
 * Extract only plausible filesystem write targets from shell text.
 *
 * The old whitespace splitter treated MIME values (`application/json`), HTTP
 * header payloads, JavaScript regex literals (`/\\s+$/`) and ordinary prose
 * such as `文档/记忆` as paths. Those are data, not writes. We now scan for
 * ASCII path-shaped runs, drop URLs / module specifiers / MIME types and
 * validate each segment so regex escapes and code punctuation cannot become
 * a false "outside your claim" refusal. Real targets — including quoted
 * paths and inline script strings — are still returned.
 */
function shellTargets(command) {
  const found = []
  const original = safeString(command)
  const inlineTargets = []
  let remaining = ''
  let cursor = 0
  for (const match of original.matchAll(INLINE_NODE_SCRIPT)) {
    remaining += `${original.slice(cursor, match.index)} `
    cursor = match.index + match[0].length
    const body = match[1] ?? match[2] ?? match[3] ?? ''
    for (const target of inlineJavaScriptTargets(body)) {
      if (!inlineTargets.includes(target)) inlineTargets.push(target)
    }
  }
  remaining += original.slice(cursor)
  const withoutUrls = remaining.replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s"'`<>|]+/gi, ' ')
  for (const match of withoutUrls.matchAll(SHELL_CANDIDATE)) {
    let raw = match[0]
    const following = withoutUrls[match.index + raw.length] || ''
    if (following === '(') continue
    if (raw === '' || raw.startsWith('-') || raw.startsWith('@')) continue
    if (SHELL_MIME.test(raw)) continue
    if (/^[A-Za-z0-9_-]+\.exe$/i.test(raw)) continue
    raw = raw.replace(/[.,;:]+$/, '')
    if (raw === '') continue
    const drive = /^[A-Za-z]:[\\/]/.test(raw)
    if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(raw) && !drive) continue
    const unc = raw.startsWith('\\\\')
    const normalized = raw.replace(/\\/g, '/')
    if (normalized.startsWith('//') && !unc) continue
    // `/pattern/flags` is a regex literal, not a POSIX path.
    if (normalized.startsWith('/') && /^\/.+\/[dgimsuvy]+$/.test(normalized)) continue
    const body = normalized.replace(/^[A-Za-z]:\//, '').replace(/^\/+/, '').replace(/\/+$/, '')
    if (body === '') continue
    const segments = body.split('/')
    if (segments.some((segment) => segment === '' || !SHELL_SEGMENT.test(segment))) continue
    if (SHELL_MODULE_SPECIFIERS.has(body.toLowerCase())) continue
    const explicitRelative = /^(?:\.{1,2}|~)[\\/]/.test(raw)
    const absolute = drive || unc
    const hasExtension = PATH_EXTENSION.test(normalized)
    const slashSeparated = normalized.includes('/')
    if (!absolute && !explicitRelative && !hasExtension) {
      // Ambiguous `a/b` (prose, ratios, expression fragments) only counts
      // when it has at least two real segments. A bare `word/` does not.
      if (!slashSeparated || normalized.endsWith('/') || segments.length < 2) continue
    }
    if (normalized.startsWith('/') && !explicitRelative && segments.length < 2) continue
    if (!found.includes(raw)) found.push(raw)
  }
  for (const target of inlineTargets) {
    if (!found.includes(target)) found.push(target)
  }
  return found
}

/** Pull candidate write targets out of tool arguments (never scans file contents). */
export function targetsOf(toolName, args) {
  const source = args !== null && typeof args === 'object' ? args : {}
  const targets = []
  const add = (value) => {
    const text = safeString(value).trim()
    if (text !== '' && !targets.includes(text)) targets.push(text)
  }
  for (const key of PATH_KEYS) {
    if (typeof source[key] === 'string') add(source[key])
  }
  if (toolName === 'project_docs_write') {
    const action = safeString(source.action)
    if (action === 'write_doc' || action === 'append_doc') {
      const doc = safeString(source.doc_name)
      if (doc !== '') add(doc)
    }
  }
  if (SHELL_TOOLS.has(toolName)) {
    const command = execTextOf(source)
    for (const target of shellTargets(command)) add(target)
  }
  return targets
}

function recoveryFor(ruleId, target, context) {
  switch (ruleId) {
    case RISK_RULE_IDS.claimOther:
      return `规则 ${ruleId}：目标 ${target} 在他人活跃认领范围内（${context.other.agent} → ${context.other.scope}）。` +
        `恢复：1) project_docs → list_claims 确认；2) post_message（to: "${context.other.agent}", message_kind: "claim"）协商；3) 或改写到你自己认领的路径（claim_work + paths）。`
    case RISK_RULE_IDS.outsideClaim:
      return `规则 ${ruleId}：目标 ${target} 不在你当前认领的路径内。` +
        '恢复：用 claim_work（claim_id + paths: ["…/**"]）把该路径加入认领范围，或改写到已认领目录内后重试。'
    case RISK_RULE_IDS.overwrite:
      return `规则 ${ruleId}：目标 ${target} 已存在且不在你机读认领的路径内，直接覆盖可能冲掉别人的交付。` +
        `恢复（二选一，都能走通）：1) 用 claim_work 认领该路径后重试 —— paths: ["${target}" 或所含目录]; ` +
        '2) 换新文件名/新修订号（如 v2）保留旧稿后再写。'
    case RISK_RULE_IDS.overwriteInClaim:
      return `规则 ${ruleId}：目标 ${target} 已存在，但在你自己的机读认领范围内 —— 允许改写（保留 git 历史即可）。`
    case RISK_RULE_IDS.shared:
      return `规则 ${ruleId}：目标 ${target} 是共享关键文件（PROJECT.md / COLLAB.md / docs/ 既有版本），改动会影响其他 Agent。` +
        '恢复：先确认项目负责人/认领覆盖（claim_work 的 paths 明确包含该文件），或改用 append_doc 追加 WORKLOG 记录。'
    case RISK_RULE_IDS.noPaths:
      return `规则 ${ruleId}：认领 #${context.claimId} 未填机读 paths（scope 是自由文本，无法可靠判断范围）。` +
        `恢复：用 claim_work（claim_id: "${context.claimId}", paths: ["…/**"]）补填机读路径后重试。`
    default:
      return ''
  }
}

function verdict(level, ruleId, target, recovery = '') {
  return { level, ruleId, target, recovery }
}

function classifyTarget(target, { claim, existing, others }) {
  const own = claim !== null && typeof claim === 'object' ? claim : undefined
  const othersList = Array.isArray(others) ? others : []
  const existingList = Array.isArray(existing) ? existing.map((entry) => normalizeRelative(entry)) : []

  const other = othersList.find((peer) => claimsCover(peer, target))
  if (other !== undefined) {
    return verdict('hard', RISK_RULE_IDS.claimOther, target, recoveryFor(RISK_RULE_IDS.claimOther, target, { other }))
  }

  const ownPaths = own === undefined ? { paths: [], machineReadable: false } : pathsOfClaim(own)
  const ownCovers = own !== undefined && claimsCover(own, target)
  if (isSharedCritical(target, existingList) && !ownCovers) {
    return verdict('hard', RISK_RULE_IDS.shared, target, recoveryFor(RISK_RULE_IDS.shared, target, {}))
  }

  const exists = existingList.includes(target)
  if (own !== undefined) {
    if (!ownPaths.machineReadable) {
      return verdict(
        'hard',
        RISK_RULE_IDS.noPaths,
        target,
        recoveryFor(RISK_RULE_IDS.noPaths, target, { claimId: own.id ?? own.claim_id ?? '' }),
      )
    }
    if (!ownCovers) {
      return verdict('hard', RISK_RULE_IDS.outsideClaim, target, recoveryFor(RISK_RULE_IDS.outsideClaim, target, {}))
    }
    if (exists) {
      return verdict('soft', RISK_RULE_IDS.overwriteInClaim, target)
    }
    return verdict('soft', RISK_RULE_IDS.newInClaim, target)
  }

  if (exists) {
    return verdict('hard', RISK_RULE_IDS.overwrite, target, recoveryFor(RISK_RULE_IDS.overwrite, target, {}))
  }
  return verdict('soft', RISK_RULE_IDS.newUnclaimed, target)
}

/**
 * Classify one tool call.
 *
 * @param {object} input
 * @param {string} input.toolName
 * @param {object} input.args
 * @param {object} [input.claim]   the caller's own active claim
 * @param {object[]} [input.others] other agents' active claims
 * @param {string[]|boolean} [input.existing] existing relative paths (or a single boolean)
 * @param {string} [input.projectRoot]
 * @returns {{ level: 'hard'|'soft'|'read', ruleId: string, target: string, recovery: string }}
 */
export function classifyRisk({ toolName = '', args = {}, claim, existing, others = [], projectRoot = '' } = {}) {
  const name = safeString(toolName)
  const source = args !== null && typeof args === 'object' ? args : {}
  const rawTargets = targetsOf(name, source)

  if (READ_TOOLS.has(name) || name.startsWith('list_') || name.startsWith('read_')) {
    return verdict('read', RISK_RULE_IDS.read, rawTargets[0] === undefined ? '' : targetOfPath(rawTargets[0], projectRoot))
  }
  if (SHELL_TOOLS.has(name)) {
    const command = execTextOf(source)
    if (command.trim() === '' || !isMutatingExec(name, source)) {
      return verdict('read', RISK_RULE_IDS.read, '')
    }
  }

  const targets = rawTargets.map((raw) => targetOfPath(raw, projectRoot)).filter((entry) => entry !== '')
  if (targets.length === 0) return verdict('soft', RISK_RULE_IDS.command, '')

  let softest = undefined
  for (const target of targets) {
    const result = classifyTarget(target, { claim, existing, others })
    if (result.level === 'hard') return result
    softest = result
  }
  return softest ?? verdict('soft', RISK_RULE_IDS.command, '')
}
