/**
 * Mechanical reminders that do not depend on the model remembering.
 *
 * Two layers:
 *   1. environment facts (see environment-facts.js) shown in status;
 *   2. action-time guards: restart/profile writes need a profile backup and an
 *      isolated worktree; GitHub 401/403 results list the local credential files.
 *
 * The guard only blocks the dangerous call and always leads with a nextAction
 * line, matching the other gates in this bundle.
 */
import path from 'node:path'

export const MIN_PROFILE_BACKUP_BYTES = 1024

const SHELL_TOOLS = new Set(['pwsh', 'bash', 'ops_bash', 'shell', 'powershell', 'cmd', 'terminal_send', 'fl_bash'])
const FILE_WRITE_TOOLS = new Set(['write', 'edit', 'multi_edit'])

const RESTART_RE = /(?:dsh-restart\.ps1\b|\bStop-Process\b|\btaskkill(?:\.exe)?\b|\bpkill\b|\bkill\s+(?:-\w+\s+)?\d+)/i
const PROFILE_FILE_RE = /cordis\.patch\.yml/i
const PROFILE_WRITE_RE = new RegExp(
  [
    '(?:Set-Content|Add-Content|Out-File|WriteAllText|WriteAllLines|writeFileSync|fs\\.writeFileSync|fs\\.writeFile|sed\\s+-i)[^\\n]*cordis\\.patch\\.yml',
    'cordis\\.patch\\.yml[^\\n]*(?:Set-Content|Out-File|WriteAllText|WriteAllLines|writeFileSync|fs\\.writeFileSync)',
    '(?:^|[^=])>\\s*[^\\s&]*cordis\\.patch\\.yml',
  ].join('|'),
  'i',
)
const HOST_RECOVERY_RE = /host-recovery\/restore/i

const AUTH_FAILURE_RE = /(?:Resource not accessible by personal access token|Bad credentials|Requires authentication|HTTP[^\n]{0,20}\b(?:401|403)\b|status[^\n]{0,20}\b(?:401|403)\b)/i
const GITHUB_CONTEXT_RE = /(?:github|personal access token|pull request|api\.github\.com|awesome-dsh-plugin)/i

function normalizeForCompare(value) {
  const resolved = path.resolve(String(value || ''))
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

function isProfilePatchPath(target, facts) {
  const expected = facts?.profile?.patch?.path
  if (typeof target !== 'string' || target.trim() === '' || typeof expected !== 'string' || expected.trim() === '') return false
  return normalizeForCompare(target) === normalizeForCompare(expected)
}

function patchPathsOf(text) {
  if (typeof text !== 'string') return []
  const paths = []
  const re = /^\*\*\* (?:Update|Add|Delete) File:\s*(.+?)\s*$/gm
  let match
  while ((match = re.exec(text)) !== null) paths.push(match[1])
  return paths
}

/** Cheap prefilter so ordinary tool calls never touch the filesystem/git. */
export function mayNeedIsolationCheck({ toolName, args } = {}) {
  const name = typeof toolName === 'string' ? toolName : ''
  const safeArgs = args !== null && typeof args === 'object' ? args : {}
  if (FILE_WRITE_TOOLS.has(name)) {
    const target = safeArgs.file_path ?? safeArgs.path ?? safeArgs.target_file
    return typeof target === 'string' && /cordis\.patch\.yml$/i.test(target.trim())
  }
  if (name === 'apply_patch') {
    const text = typeof safeArgs.patch === 'string' ? safeArgs.patch : typeof safeArgs.input === 'string' ? safeArgs.input : ''
    return patchPathsOf(text).some((target) => /cordis\.patch\.yml$/i.test(target.trim()))
  }
  const text = name === 'run_code'
    ? (typeof safeArgs.code === 'string' ? safeArgs.code : '')
    : SHELL_TOOLS.has(name)
      ? (typeof safeArgs.command === 'string' ? safeArgs.command : typeof safeArgs.text === 'string' ? safeArgs.text : '')
      : ''
  if (text === '') return false
  return RESTART_RE.test(text) || HOST_RECOVERY_RE.test(text) || (PROFILE_FILE_RE.test(text) && PROFILE_WRITE_RE.test(text))
}

/**
 * 命令开头如果显式 cd <dir>（或 Set-Location / chdir），返回该目录；
 * 含变量/表达式或没有 cd 时返回空串。
 */
export function commandCwdOf(command) {
  const text = typeof command === 'string' ? command.trim() : ''
  if (text === '') return ''
  const match = /^(?:cd|Set-Location|chdir)(?:\s+\/d)?\s+(?:"([^"]+)"|'([^']+)'|([^\s;&|]+))/i.exec(text)
  if (match === null) return ''
  const target = match[1] ?? match[2] ?? match[3] ?? ''
  if (target === '' || /[$`]/.test(target)) return ''
  return target
}

/** Return what kind of dangerous action this tool call represents, or null. */
export function classifyDangerousAction({ toolName, args, facts } = {}) {
  const name = typeof toolName === 'string' ? toolName : ''
  const safeArgs = args !== null && typeof args === 'object' ? args : {}
  if (FILE_WRITE_TOOLS.has(name)) {
    const target = safeArgs.file_path ?? safeArgs.path ?? safeArgs.target_file
    if (isProfilePatchPath(target, facts)) {
      return { kind: 'profile-write', label: '写入 profile 配置 cordis.patch.yml' }
    }
    return null
  }
  if (name === 'apply_patch') {
    const text = typeof safeArgs.patch === 'string' ? safeArgs.patch : typeof safeArgs.input === 'string' ? safeArgs.input : ''
    if (patchPathsOf(text).some((target) => isProfilePatchPath(target, facts))) {
      return { kind: 'profile-write', label: '用补丁修改 profile 配置 cordis.patch.yml' }
    }
    return null
  }
  const text = name === 'run_code'
    ? (typeof safeArgs.code === 'string' ? safeArgs.code : '')
    : SHELL_TOOLS.has(name)
      ? (typeof safeArgs.command === 'string' ? safeArgs.command : typeof safeArgs.text === 'string' ? safeArgs.text : '')
      : ''
  if (text === '') return null
  if (RESTART_RE.test(text)) {
    return { kind: 'restart', label: '结束进程 / 重启 DSH Host' }
  }
  if (HOST_RECOVERY_RE.test(text)) {
    return { kind: 'profile-write', label: '调用宿主恢复接口改写 profile' }
  }
  if (PROFILE_FILE_RE.test(text) && PROFILE_WRITE_RE.test(text)) {
    return { kind: 'profile-write', label: '写入 profile 配置 cordis.patch.yml' }
  }
  return null
}

/**
 * Decide whether a dangerous call may proceed.
 * Returns null when allowed, otherwise {reason, message}.
 */
export function isolationVerdict({ toolName, args, cwd = process.cwd(), facts } = {}) {
  const action = classifyDangerousAction({ toolName, args, cwd, facts })
  if (action === null) return null
  const backups = Array.isArray(facts?.profile?.backups) ? facts.profile.backups : []
  const usable = backups.filter((backup) => Number(backup.bytes) >= MIN_PROFILE_BACKUP_BYTES)
  const hasBackup = usable.length > 0
  const git = facts?.git ?? null
  const inRepo = git !== null && typeof git.repo === 'string' && git.repo !== ''
  const isWorktree = inRepo && git.is_worktree === true
  if (hasBackup && (!inRepo || isWorktree)) return null

  const reasons = []
  if (!hasBackup) reasons.push(`未找到 ≥${MIN_PROFILE_BACKUP_BYTES} B 的 cordis.patch.yml.bak*`)
  if (inRepo && !isWorktree) reasons.push(`当前是主工作树 ${git.repo}（${git.branch}），不是隔离 worktree`)
  if (!inRepo) reasons.push('未检测到 git 仓库')
  const profileDir = facts?.profile?.dir || '未知'
  const message = [
    `【nextAction】先满足隔离条件，再重试「${action.label}」：建隔离 worktree + 备份 cordis.patch.yml。`,
    `机械提醒：检测到危险操作（${action.kind}），但条件未满足：${reasons.join('；')}。`,
    `profile 目录：${profileDir}。`,
    '做法：1) 在仓库里 `git worktree add .agents/worktrees/<name> -b <name>` 并进入该目录；',
    '2) 把 `cordis.patch.yml` 复制为同目录 `cordis.patch.yml.bak-manual-<时间>`，核对字节数与行数；',
    '3) 在隔离 worktree 中重试本操作。不要直接杀承载当前会话的 DSH Host；若配置已被重置，先找同目录 `.bak-<epoch>` 中体积最大的备份恢复，再确认 storeDir 指向真实库。',
  ].join('\n')
  return { reason: 'mechanical-isolation', message }
}

/** Build a reminder when a GitHub 401/403 happens and other local tokens exist. */
export function credentialReminderMessage({ secrets, resultText } = {}) {
  const text = typeof resultText === 'string' ? resultText : ''
  if (!AUTH_FAILURE_RE.test(text) || !GITHUB_CONTEXT_RE.test(text)) return null
  const files = Array.isArray(secrets?.files) ? secrets.files : []
  if (files.length === 0) return null
  const classic = files.find((file) => file.kind === 'classic')
  const dir = typeof secrets?.dir === 'string' ? secrets.dir : ''
  const lines = files.map((file) => `- ${file.name}（${file.kind}：${file.likely_scopes}）`)
  const action = classic
    ? `若目标是上游仓库或跨仓库 PR，改用 classic 令牌：设置 GITHUB_TOKEN_FILE=${path.join(dir, classic.name)} 后重试（不要打印令牌内容）。`
    : '当前未发现 classic 令牌；若目标是上游仓库，请给 fine-grained PAT 授予 Pull requests: Read and write，或放入 classic 令牌文件后重试。'
  return [
    `【nextAction】GitHub 返回 401/403；本机凭据候选如下，先换用匹配目标仓库的令牌再重试。`,
    ...lines,
    action,
  ].join('\n')
}
