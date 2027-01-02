/**
 * Mechanical reminder tests: environment facts, isolation guard, credential
 * reminder, and token file discovery. No test writes a real credential or
 * prints a token value.
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs, { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import {
  classifySecretText,
  collectEnvironmentFacts,
  collectGitFacts,
  collectGitFactsAsync,
  collectProfileFacts,
  scanSecrets,
} from '../lib/environment-facts.js'
import {
  commandCwdOf,
  credentialReminderMessage,
  isolationVerdict,
  mayNeedIsolationCheck,
} from '../lib/mechanical-reminder.js'
import { tokenCandidates, tokenFilePath } from '../scripts/release-lib.mjs'

let passed = 0
let failed = 0
const failures = []

async function test(name, fn) {
  try {
    await fn()
    passed += 1
    console.log(`  ok  ${name}`)
  } catch (error) {
    failed += 1
    failures.push({ name, error })
    console.log(`FAIL  ${name}`)
    console.log(`      ${error instanceof Error ? error.message.split('\n')[0] : String(error)}`)
  }
}

function git(args, cwd) {
  execFileSync('git', args, { cwd, env: process.env, encoding: 'utf8', stdio: 'ignore', windowsHide: true })
}

console.log('test-mechanical-reminder.mjs')

await test('按前缀识别 fine-grained / classic / 未知令牌，不回显内容', () => {
  assert.equal(classifySecretText('github_pat_abc123').kind, 'fine-grained')
  assert.equal(classifySecretText('ghp_abc123').kind, 'classic')
  assert.equal(classifySecretText('not-a-token').kind, 'unknown')
  assert.equal(JSON.stringify(classifySecretText('ghp_secret')).includes('secret'), false)
})

await test('scanSecrets 只返回文件名、大小与类型，不包含令牌正文', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'pd-mech-secrets-'))
  try {
    const dir = path.join(root, 'secrets')
    mkdirSync(dir, { recursive: true })
    writeFileSync(path.join(dir, 'github.token'), 'github_pat_fine_secret_value', 'utf8')
    writeFileSync(path.join(dir, 'githubclassic.token'), 'ghp_classic_secret_value' + 'x'.repeat(100000), 'utf8')
    const read = fs.readSync
    let bytes = 0
    let result
    try {
      fs.readSync = (...args) => {
        const size = read(...args)
        bytes += size
        return size
      }
      result = scanSecrets({ secretsDir: dir })
    } finally { fs.readSync = read }
    assert.ok(bytes > 0 && bytes <= 128)
    assert.equal(result.files.length, 2)
    const fine = result.files.find((file) => file.name === 'github.token')
    const classic = result.files.find((file) => file.name === 'githubclassic.token')
    assert.equal(fine.kind, 'fine-grained')
    assert.equal(classic.kind, 'classic')
    const serialized = JSON.stringify(result)
    assert.equal(serialized.includes('fine_secret_value'), false)
    assert.equal(serialized.includes('classic_secret_value'), false)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

await test('collectProfileFacts 读出 patch 大小/行数并列出 .bak-* 备份', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'pd-mech-profile-'))
  try {
    const profile = path.join(root, 'profile')
    mkdirSync(profile, { recursive: true })
    writeFileSync(path.join(profile, 'cordis.patch.yml'), 'a: 1\nb: 2\n', 'utf8')
    writeFileSync(path.join(profile, 'cordis.patch.yml.bak-1000'), 'x'.repeat(1500), 'utf8')
    writeFileSync(path.join(profile, 'cordis.patch.yml.bak-small'), 'x', 'utf8')
    const facts = collectProfileFacts({ profileDir: profile })
    assert.equal(facts.patch.exists, true)
    assert.equal(facts.patch.bytes, 10)
    assert.equal(facts.patch.lines, 3)
    assert.equal(facts.backup_count, 2)
    assert.ok(facts.backups.some((backup) => backup.bytes === 1500))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

await test('collectGitFacts 能区分主工作树与 linked worktree', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'pd-mech-git-'))
  try {
    const repo = path.join(root, 'repo')
    mkdirSync(repo, { recursive: true })
    git(['init', '-q'], repo)
    git(['config', 'user.email', 'test@example.com'], repo)
    git(['config', 'user.name', 'Test'], repo)
    writeFileSync(path.join(repo, 'a.txt'), 'a\n', 'utf8')
    git(['add', '.'], repo)
    git(['commit', '-q', '-m', 'init'], repo)
    const main = collectGitFacts({ cwd: repo })
    assert.ok(main)
    assert.equal(main.is_worktree, false)
    const linked = path.join(root, 'linked')
    git(['worktree', 'add', '-q', '-b', 'linked-branch', linked], repo)
    const linkedFacts = collectGitFacts({ cwd: linked })
    assert.ok(linkedFacts)
    assert.deepEqual(await collectGitFactsAsync({ cwd: linked }), linkedFacts)
    assert.deepEqual(await collectGitFactsAsync({ cwd: repo }), main)
    assert.equal(linkedFacts.is_worktree, true)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

await test('isolationVerdict：普通命令放行，重启在无备份或主工作树时拦截', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'pd-mech-verdict-'))
  try {
    const profile = path.join(root, 'profile')
    mkdirSync(profile, { recursive: true })
    const patchPath = path.join(profile, 'cordis.patch.yml')
    const facts = {
      git: { repo: path.join(root, 'repo'), branch: 'main', is_worktree: false },
      profile: { dir: profile, patch: { path: patchPath }, backups: [{ name: 'cordis.patch.yml.bak-1', bytes: 2048 }] },
    }
    assert.equal(isolationVerdict({ toolName: 'pwsh', args: { command: 'node test.js' }, facts }), null)
    const restart = isolationVerdict({ toolName: 'pwsh', args: { command: 'Stop-Process -Id 1234' }, facts })
    assert.ok(restart)
    assert.match(restart.message, /^【nextAction】/)
    assert.match(restart.message, /隔离 worktree/)
    const noBackup = { ...facts, profile: { ...facts.profile, backups: [] } }
    const blocked = isolationVerdict({ toolName: 'pwsh', args: { command: 'Stop-Process -Id 1234' }, facts: noBackup })
    assert.ok(blocked)
    assert.match(blocked.message, /未找到/)
    const worktreeFacts = { ...facts, git: { ...facts.git, is_worktree: true } }
    assert.equal(isolationVerdict({ toolName: 'pwsh', args: { command: 'Stop-Process -Id 1234' }, facts: worktreeFacts }), null)
    assert.equal(isolationVerdict({ toolName: 'pwsh', args: { command: 'Copy-Item cordis.patch.yml cordis.patch.yml.bak-manual' }, facts: worktreeFacts }), null)
    assert.ok(isolationVerdict({ toolName: 'write', args: { file_path: patchPath }, facts }))
    assert.equal(isolationVerdict({ toolName: 'write', args: { file_path: patchPath }, facts: worktreeFacts }), null)
    assert.equal(isolationVerdict({ toolName: 'write', args: { file_path: path.join(root, 'other.yml') }, facts: worktreeFacts }), null)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

await test('mayNeedIsolationCheck 只对危险面做昂贵检查', () => {
  assert.equal(mayNeedIsolationCheck({ toolName: 'pwsh', args: { command: 'node test.js' } }), false)
  assert.equal(mayNeedIsolationCheck({ toolName: 'pwsh', args: { command: 'Stop-Process -Id 1234' } }), true)
  assert.equal(mayNeedIsolationCheck({ toolName: 'write', args: { file_path: 'docs/a.md' } }), false)
  assert.equal(mayNeedIsolationCheck({ toolName: 'write', args: { file_path: 'profile/cordis.patch.yml' } }), true)
  assert.equal(mayNeedIsolationCheck({ toolName: 'run_code', args: { code: 'fs.writeFileSync("cordis.patch.yml", "x")' } }), true)
})

await test('credentialReminderMessage 在 GitHub 401/403 时列出候选并给出 nextAction', () => {
  const secrets = {
    dir: path.join(tmpdir(), 'pd-mech-secrets-demo'),
    files: [
      { name: 'github.token', kind: 'fine-grained', likely_scopes: '取决于仓库授权' },
      { name: 'githubclassic.token', kind: 'classic', likely_scopes: 'classic' },
    ],
  }
  const message = credentialReminderMessage({
    secrets,
    resultText: 'HTTP 403 Resource not accessible by personal access token',
  })
  assert.ok(message)
  assert.match(message, /^【nextAction】/)
  assert.match(message, /github\.token/)
  assert.match(message, /githubclassic\.token/)
  assert.match(message, /GITHUB_TOKEN_FILE/)
  assert.equal(credentialReminderMessage({ secrets, resultText: 'HTTP 500 boom' }), null)
  assert.equal(credentialReminderMessage({ secrets, resultText: 'HTTP 403' }), null)
})

await test('release 令牌发现支持 GITHUB_TOKEN_FILE 并回退 classic 文件', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'pd-mech-token-'))
  try {
    const custom = path.join(root, 'custom.token')
    assert.equal(tokenFilePath({ env: { GITHUB_TOKEN_FILE: custom }, homeDirectory: 'ignored' }), custom)
    assert.deepEqual(tokenCandidates({ env: { DSH_HOME: root }, homeDirectory: 'ignored' }), [
      path.join(root, 'secrets', 'github.token'),
      path.join(root, 'secrets', 'githubclassic.token'),
    ])
    assert.deepEqual(tokenCandidates({ env: { GITHUB_TOKEN_FILE: custom }, homeDirectory: 'ignored' }), [custom])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

await test('collectEnvironmentFacts 一次返回 secrets / git / profile 事实', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'pd-mech-env-'))
  try {
    const home = path.join(root, 'home')
    const secrets = path.join(home, 'secrets')
    const profile = path.join(home, 'profiles', 'desktop')
    const cwd = path.join(root, 'cwd')
    mkdirSync(secrets, { recursive: true })
    mkdirSync(profile, { recursive: true })
    mkdirSync(cwd, { recursive: true })
    writeFileSync(path.join(secrets, 'github.token'), 'github_pat_demo', 'utf8')
    writeFileSync(path.join(profile, 'cordis.patch.yml'), 'a: 1\n', 'utf8')
    const facts = collectEnvironmentFacts({ cwd, env: { DSH_HOME: home }, homeDirectory: home })
    assert.ok(typeof facts.generated_at === 'string')
    assert.equal(facts.secrets.files.length, 1)
    assert.equal(facts.profile.patch.exists, true)
    assert.equal(facts.git, null)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

await test('collectEnvironmentFacts 未设置 DSH_HOME 时回落到 ~/.dsh', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'pd-mech-env-home-'))
  try {
    const home = path.join(root, 'home')
    const dshHome = path.join(home, '.dsh')
    const secrets = path.join(dshHome, 'secrets')
    const profile = path.join(dshHome, 'profiles', 'desktop')
    const cwd = path.join(root, 'cwd')
    mkdirSync(secrets, { recursive: true })
    mkdirSync(profile, { recursive: true })
    mkdirSync(cwd, { recursive: true })
    writeFileSync(path.join(secrets, 'github.token'), 'github_pat_demo', 'utf8')
    writeFileSync(path.join(profile, 'cordis.patch.yml'), 'a: 1\n', 'utf8')
    const facts = collectEnvironmentFacts({ cwd, env: {}, homeDirectory: home })
    assert.equal(facts.secrets.dir, secrets)
    assert.equal(facts.secrets.files.length, 1)
    assert.equal(facts.profile.dir, profile)
    assert.equal(facts.profile.patch.exists, true)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

await test('commandCwdOf 解析命令开头的静态 cd，忽略变量/非 cd 命令', () => {
  assert.equal(commandCwdOf('cd .agents/worktrees/wt && npm test'), '.agents/worktrees/wt')
  assert.equal(commandCwdOf('cd "C:/tmp/my wt" && node x.js'), 'C:/tmp/my wt')
  assert.equal(commandCwdOf('cd /d C:\\work\\wt && node x.js'), 'C:\\work\\wt')
  assert.equal(commandCwdOf('cd $env:TEMP && node x.js'), '')
  assert.equal(commandCwdOf('node x.js'), '')
  assert.equal(commandCwdOf(''), '')
})

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) {
  for (const item of failures) console.error(`\n[${item.name}]\n${item.error instanceof Error ? item.error.stack : item.error}`)
}
process.exit(failed > 0 ? 1 : 0)
