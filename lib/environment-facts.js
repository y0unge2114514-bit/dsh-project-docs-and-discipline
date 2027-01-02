/**
 * Mechanical environment facts for the project-docs status card.
 *
 * The point is not to make the model remember where credentials, worktrees and
 * profile backups live: scan the real filesystem and git state on every call.
 * Secrets are classified from their prefix only: the file is read (bounded by
 * MAX_SECRET_BYTES) just enough to see the prefix, and the token value is never
 * returned or logged — only the derived kind / likely_scopes leave this module.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFile, execFileSync } from 'node:child_process'
import { promisify } from 'node:util'

const MAX_SECRET_BYTES = 1024 * 1024
const MAX_SECRET_FILES = 30
const MAX_BACKUPS = 8

/** Classify a token by its public prefix, never by echoing its contents. */
export function classifySecretText(text) {
  const value = typeof text === 'string' ? text.trim() : ''
  if (value.startsWith('github_pat_')) {
    return { kind: 'fine-grained', likely_scopes: '取决于仓库授权（Contents / Pull requests 等）' }
  }
  if (value.startsWith('ghp_')) {
    return { kind: 'classic', likely_scopes: 'classic（常见 repo scope；以 GitHub 响应头为准）' }
  }
  if (value.startsWith('gho_')) {
    return { kind: 'oauth', likely_scopes: 'OAuth access token' }
  }
  if (value.startsWith('ghu_')) {
    return { kind: 'app-user', likely_scopes: 'GitHub App user token' }
  }
  if (value.startsWith('ghs_')) {
    return { kind: 'app-server', likely_scopes: 'GitHub App server token' }
  }
  if (value.startsWith('ghr_')) {
    return { kind: 'refresh', likely_scopes: 'GitHub refresh token' }
  }
  return { kind: 'unknown', likely_scopes: '未知（仅按前缀识别）' }
}

function dshHomeOf({ env = {}, homeDirectory = os.homedir() } = {}) {
  if (typeof env.DSH_HOME === 'string' && env.DSH_HOME.trim() !== '') return env.DSH_HOME.trim()
  // The Host process normally does not export DSH_HOME; DSH still lives under ~/.dsh.
  return homeDirectory ? path.join(homeDirectory, '.dsh') : ''
}

function secretsDirOf({ env = {}, homeDirectory = os.homedir() } = {}) {
  const home = dshHomeOf({ env, homeDirectory })
  return home ? path.join(home, 'secrets') : ''
}

/** List credential files with size/type only; never return their contents. */
export function scanSecrets({ env = process.env, homeDirectory = os.homedir(), secretsDir } = {}) {
  const dir = typeof secretsDir === 'string' && secretsDir.trim() !== '' ? secretsDir.trim() : secretsDirOf({ env, homeDirectory })
  if (dir === '') return { dir: '', files: [], note: '未找到 secrets 目录' }
  let names
  try {
    names = fs.readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => entry.name)
      .sort()
  } catch {
    return { dir, files: [], note: '目录不可读或不存在' }
  }
  const files = []
  for (const name of names.slice(0, MAX_SECRET_FILES)) {
    const full = path.join(dir, name)
    let stat
    try {
      stat = fs.statSync(full)
    } catch {
      continue
    }
    if (stat.size > MAX_SECRET_BYTES) continue
    let text = ''
    let fd
    try {
      fd = fs.openSync(full, 'r')
      const prefix = Buffer.alloc(64)
      const size = fs.readSync(fd, prefix, 0, prefix.length, 0)
      text = prefix.toString('utf8', 0, size)
    } catch {
      // Keep metadata even if classification failed.
    } finally {
      if (fd !== undefined) fs.closeSync(fd)
    }
    const info = classifySecretText(text)
    files.push({
      name,
      bytes: stat.size,
      kind: info.kind,
      likely_scopes: info.likely_scopes,
      mtime: new Date(stat.mtimeMs).toISOString(),
    })
  }
  return {
    dir,
    files,
    note: '只读文件名、大小与令牌前缀类型，不返回令牌内容；scope 以 GitHub API 响应为准。',
  }
}

function runGit(args, cwd, env, timeoutMs) {
  return execFileSync('git', args, {
    cwd,
    env,
    timeout: timeoutMs,
    encoding: 'utf8',
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'ignore'],
  }).trim()
}

const gitAsync = promisify(execFile)
const metaArgs = ['rev-parse', '--show-toplevel', '--absolute-git-dir', '--git-common-dir', '--short', 'HEAD']
const branchArgs = ['branch', '--show-current']
const statusArgs = ['status', '--porcelain']

function gitFacts(cwd, paths, branchName, porcelain) {
  const [repo, gitDir, commonRaw, head] = paths.split(/\r?\n/)
  if (!head) return null
  const branch = branchName || '(detached)'
  const commonDir = path.resolve(cwd, commonRaw)
  // Compare canonical paths: on Windows CI the temp directory can come back
  // as an 8.3 short path (RUNNER~1) while git resolves it to the long name.
  // realpath folds short names, junctions, symlinks and drive-letter casing.
  const canonical = (value) => {
    const resolved = path.resolve(value)
    try {
      return fs.realpathSync.native(resolved)
    } catch {
      return resolved
    }
  }
  const left = canonical(gitDir)
  const right = canonical(commonDir)
  const same = process.platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right
  const changed = porcelain === '' ? 0 : porcelain.split(/\r?\n/).filter(Boolean).length
  return {
    repo,
    branch,
    head,
    is_worktree: !same,
    dirty: changed > 0,
    changed_files: changed,
  }
}

/** Read the current git worktree state. Returns null outside a repository. */
export function collectGitFacts({ cwd = process.cwd(), env = process.env, timeoutMs = 1500 } = {}) {
  try {
    const run = args => runGit(args, cwd, env, timeoutMs)
    return gitFacts(cwd, run(metaArgs), run(branchArgs), run(statusArgs))
  } catch {
    return null
  }
}

// Status is asynchronous; synchronous tool guards still need an immediate verdict.
export async function collectGitFactsAsync({ cwd = process.cwd(), env = process.env, timeoutMs = 1500 } = {}) {
  try {
    const run = async args => (await gitAsync('git', args, { cwd, env, timeout: timeoutMs, windowsHide: true })).stdout.trim()
    const paths = await run(metaArgs)
    const [branch, status] = await Promise.all([run(branchArgs), run(statusArgs)])
    return gitFacts(cwd, paths, branch, status)
  } catch {
    return null
  }
}

function profileDirOf({ env = {}, homeDirectory = os.homedir(), profileDir } = {}) {
  if (typeof profileDir === 'string' && profileDir.trim() !== '') return profileDir.trim()
  if (typeof env.DSH_PROFILE_DIR === 'string' && env.DSH_PROFILE_DIR.trim() !== '') return env.DSH_PROFILE_DIR.trim()
  const home = dshHomeOf({ env, homeDirectory })
  return home ? path.join(home, 'profiles', 'desktop') : ''
}

/** Read cordis.patch.yml size/mtime and list sibling .bak-* candidates. */
export function collectProfileFacts({ env = process.env, homeDirectory = os.homedir(), profileDir } = {}) {
  const dir = profileDirOf({ env, homeDirectory, profileDir })
  const patchPath = dir ? path.join(dir, 'cordis.patch.yml') : ''
  let patch = { path: patchPath, exists: false, bytes: 0, lines: 0, mtime: '' }
  try {
    const stat = fs.statSync(patchPath)
    const text = fs.readFileSync(patchPath, 'utf8')
    patch = {
      path: patchPath,
      exists: true,
      bytes: stat.size,
      lines: text.split(/\r?\n/).length,
      mtime: new Date(stat.mtimeMs).toISOString(),
    }
  } catch {
    /* missing patch is a fact, not an error */
  }
  let backups
  try {
    backups = fs.readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.startsWith('cordis.patch.yml.bak'))
      .map((entry) => {
        const full = path.join(dir, entry.name)
        try {
          const stat = fs.statSync(full)
          return { name: entry.name, bytes: stat.size, mtime: new Date(stat.mtimeMs).toISOString(), mtimeMs: stat.mtimeMs }
        } catch {
          return null
        }
      })
      .filter(Boolean)
      .sort((a, b) => b.mtimeMs - a.mtimeMs)
      .slice(0, MAX_BACKUPS)
      .map((entry) => ({ name: entry.name, bytes: entry.bytes, mtime: entry.mtime }))
  } catch {
    backups = []
  }
  return { dir, patch, backups, backup_count: backups.length }
}

/** One call returns the whole mechanical fact card used by status and guards. */
export function collectEnvironmentFacts({
  cwd = process.cwd(),
  env = process.env,
  homeDirectory = os.homedir(),
  profileDir,
  secretsDir,
  includeSecrets = true,
  gitTimeoutMs = 1500,
  gitReader = collectGitFacts,
} = {}) {
  return {
    generated_at: new Date().toISOString(),
    cwd,
    ...(includeSecrets ? { secrets: scanSecrets({ env, homeDirectory, secretsDir }) } : {}),
    git: gitReader({ cwd, env, timeoutMs: gitTimeoutMs }),
    profile: collectProfileFacts({ env, homeDirectory, profileDir }),
  }
}

export async function collectEnvironmentFactsAsync(options = {}) {
  const facts = collectEnvironmentFacts({ ...options, gitReader: collectGitFactsAsync })
  return { ...facts, git: await facts.git }
}
