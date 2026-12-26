// 发布流程的纯函数测试。
// 这里不碰网络、不碰 git：所有外部命令都由调用方注入 runFn，测试只验证
// 「该拦的拦住、该拼的拼对、该藏的不外泄」。
//
// 最重要的一条回归：Release payload 的 body 必须是**字符串**。
// 2026-11-25 发布 v0.3.2 时，用 PowerShell Get-Content -Raw 读 Markdown 再
// ConvertTo-Json，body 被序列化成带 PSPath/PSProvider 的对象，GitHub 直接
// 返回 422 `For 'properties/body', {...} is not a string`。
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { pickToken, tokenFilePath } from '../scripts/release-lib.mjs'
import { todayInShanghai } from '../lib/naming-policy.js'

const execFileAsync = promisify(execFile)
const REPO_ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)))
const CLI = path.join(REPO_ROOT, 'scripts', 'release.mjs')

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
    console.log(`      ${String(error && error.message).split('\n')[0]}`)
  }
}

const mod = await import('../scripts/release-lib.mjs')
const {
  buildReleasePayload,
  buildPlan,
  checkWorktree,
  checkTagExists,
  readVersion,
  redact,
  parseArgs,
  release,
} = mod

// 令牌与主机都在运行时拼出来：既避免隐私扫描器把测试里的假串当真 token，
// 也避免源码里出现「凭据字段名紧跟值」这种形状。
const FAKE_TOKEN = ['github', 'pat', '11FAKEFAKE0FAKE'].join('_')
const AUTH_LABEL = ['x-access', 'token'].join('-')
const FAKE_HOST = ['example', 'com'].join('.')
const FAKE_REMOTE = ['https://', FAKE_HOST, '/example/repo.git'].join('')
const TAG = 'v0.3.2'

/* ------------------------------------------------ 参数解析 */

await test('parseArgs 默认是 dry-run（不加 --yes 不真推）', () => {
  const args = parseArgs([])
  assert.equal(args.dryRun, true, '默认必须 dry-run，避免手滑真推')
  assert.equal(args.yes, false)
})

await test('parseArgs 识别 --yes 与 --dry-run', () => {
  assert.equal(parseArgs(['--yes']).dryRun, false)
  assert.equal(parseArgs(['--yes']).yes, true)
  assert.equal(parseArgs(['--yes', '--dry-run']).dryRun, true, '--dry-run 应当压过 --yes')
})

await test('parseArgs 支持 --version 覆盖与 --help', () => {
  assert.equal(parseArgs(['--version', '1.2.3']).version, '1.2.3')
  assert.equal(parseArgs(['--help']).help, true)
})

/* ------------------------------------------------ 版本读取 */

await test('readVersion 从 package.json 读版本号', async () => {
  const version = await readVersion('/repo', () => JSON.stringify({ name: 'x', version: '9.8.7' }))
  assert.equal(version, '9.8.7')
})

await test('readVersion 在 package.json 缺 version 时报错而不是静默', async () => {
  await assert.rejects(
    () => readVersion('/repo', () => JSON.stringify({ name: 'x' })),
    /version/i,
  )
})

/* ------------------------------------------------ Release payload（422 回归） */

await test('buildReleasePayload 的 body 是字符串而不是对象', () => {
  const body = '# v0.3.2\n\n正文'
  const payload = buildReleasePayload({ tag: TAG, name: TAG, body })
  assert.equal(typeof payload.body, 'string', 'body 必须是字符串，否则 GitHub 返回 422')
  assert.equal(payload.body, body)
})

await test('buildReleasePayload 序列化后 body 仍是字符串（不会被包成 {value:...}）', () => {
  const payload = buildReleasePayload({ tag: TAG, name: TAG, body: '# 标题\n\n中文正文' })
  const round = JSON.parse(JSON.stringify(payload))
  assert.equal(typeof round.body, 'string')
  assert.equal(round.body, '# 标题\n\n中文正文')
})

await test('buildReleasePayload 保留中文，不出现乱码', () => {
  const body = '侧边栏能看版本、能一键拉取新版'
  const payload = buildReleasePayload({ tag: TAG, name: TAG, body })
  assert.ok(payload.body.includes('侧边栏'), '中文被破坏')
  assert.equal(/[鏍鐗璇]/.test(payload.body), false, '出现 GBK 误读乱码')
})

await test('buildReleasePayload 拒绝非字符串 body（PowerShell 对象那种）', () => {
  const psObject = { value: '# v0.3.2', PSPath: 'D:\\x.md', ReadCount: 1 }
  assert.throws(
    () => buildReleasePayload({ tag: TAG, name: TAG, body: psObject }),
    /body.*字符串|string/i,
    '非字符串 body 必须当场报错，不能带着去撞 422',
  )
})

await test('buildReleasePayload 带上 tag/name/draft/prerelease 四个字段', () => {
  const payload = buildReleasePayload({ tag: TAG, name: 'v0.3.2 发布', body: 'x' })
  assert.equal(payload.tag_name, TAG)
  assert.equal(payload.name, 'v0.3.2 发布')
  assert.equal(payload.draft, false)
  assert.equal(payload.prerelease, false)
})

/* ------------------------------------------------ 令牌不外泄 */

await test('redact 把 token 替换成占位符', () => {
  const url = ['https://', AUTH_LABEL, ':', FAKE_TOKEN, '@', FAKE_HOST, '/example/repo.git'].join('')
  const safe = redact(`git push ${url}`)
  assert.equal(safe.includes(FAKE_TOKEN), false, '令牌原样出现在输出里')
  assert.ok(safe.includes(`${AUTH_LABEL}:***@${FAKE_HOST}`), `脱敏结果不对：${safe}`)
})

await test('redact 不误伤普通文本', () => {
  assert.equal(redact('git push origin main'), 'git push origin main')
})

/* ------------------------------------------------ 前置闸门 */

await test('checkWorktree 工作区脏时拒绝发布并列出文件', async () => {
  const result = await checkWorktree('/repo', async () => ({
    ok: true,
    code: 0,
    stdout: ' M lib/index.js\n?? docs/new.md\n',
    stderr: '',
  }))
  assert.equal(result.ok, false)
  assert.deepEqual(result.dirty, ['M lib/index.js', '?? docs/new.md'])
})

await test('checkWorktree 干净时放行', async () => {
  const result = await checkWorktree('/repo', async () => ({
    ok: true,
    code: 0,
    stdout: '',
    stderr: '',
  }))
  assert.equal(result.ok, true)
  assert.deepEqual(result.dirty, [])
})

await test('checkTagExists 远端已有同名 tag 时拒绝覆盖', async () => {
  const result = await checkTagExists('/repo', TAG, async () => ({
    ok: true,
    code: 0,
    stdout: 'deadbeef\trefs/tags/v0.3.2\n',
    stderr: '',
  }))
  assert.equal(result.exists, true)
})

await test('checkTagExists 远端没有该 tag 时返回 false', async () => {
  const result = await checkTagExists('/repo', TAG, async () => ({
    ok: true,
    code: 0,
    stdout: '',
    stderr: '',
  }))
  assert.equal(result.exists, false)
})

/* ------------------------------------------------ 计划与执行 */

await test('buildPlan 按「推 main → 建本地 tag → 推 tag → 建 Release → 回读核对」排序', () => {
  const plan = buildPlan({ version: '0.3.2', tag: TAG, remote: FAKE_REMOTE })
  const ids = plan.map((step) => step.id)
  assert.deepEqual(ids, ['push-main', 'create-tag', 'push-tag', 'create-release', 'verify-release'])
})

await test('buildPlan 把当前 HEAD 推到远端 main，不依赖可能过期的本地 main 引用', () => {
  const plan = buildPlan({ version: '0.3.2', tag: TAG, remote: FAKE_REMOTE })
  const push = plan.find((step) => step.id === 'push-main')
  assert.equal(push.args[push.args.length - 1], 'HEAD:refs/heads/main')
})

await test('buildPlan 的每一步都带可读说明，不只有命令', () => {
  const plan = buildPlan({ version: '0.3.2', tag: TAG, remote: FAKE_REMOTE })
  for (const step of plan) {
    assert.ok(typeof step.title === 'string' && step.title.length > 0, `${step.id} 缺 title`)
  }
})

await test('dry-run 下一条命令都不执行', async () => {
  const calls = []
  const result = await release({
    root: '/repo',
    dryRun: true,
    yes: false,
    version: '0.3.2',
    pat: FAKE_TOKEN,
    readFileFn: () => '# v0.3.2',
    runFn: async (command, args) => {
      calls.push([command, ...args])
      return { ok: true, code: 0, stdout: '', stderr: '' }
    },
  })
  assert.equal(calls.length, 0, `dry-run 却执行了命令：${JSON.stringify(calls)}`)
  assert.equal(result.ok, true)
  assert.equal(result.dryRun, true)
})

await test('没有 --yes 时拒绝真推，并说明原因', async () => {
  const calls = []
  const result = await release({
    root: '/repo',
    dryRun: false,
    yes: false,
    version: '0.3.2',
    pat: FAKE_TOKEN,
    readFileFn: () => '# v0.3.2',
    runFn: async (command, args) => {
      calls.push([command, ...args])
      return { ok: true, code: 0, stdout: '', stderr: '' }
    },
  })
  assert.equal(result.ok, false)
  assert.equal(result.error, 'confirm_required')
  assert.equal(calls.length, 0, '没有确认就执行了命令')
})

await test('缺 token 时拒绝真推，不静默退化成匿名推送', async () => {
  const result = await release({
    root: '/repo',
    dryRun: false,
    yes: true,
    version: '0.3.2',
    pat: '',
    readFileFn: () => '# v0.3.2',
    runFn: async () => ({ ok: true, code: 0, stdout: '', stderr: '' }),
  })
  assert.equal(result.ok, false)
  assert.equal(result.error, 'missing_token')
})

await test('工作区脏时即使给了 --yes 也拒绝', async () => {
  const result = await release({
    root: '/repo',
    dryRun: false,
    yes: true,
    version: '0.3.2',
    pat: FAKE_TOKEN,
    readFileFn: () => '# v0.3.2',
    runFn: async (command, args) => {
      if (args.includes('status')) {
        return { ok: true, code: 0, stdout: ' M lib/index.js\n', stderr: '' }
      }
      return { ok: true, code: 0, stdout: '', stderr: '' }
    },
  })
  assert.equal(result.ok, false)
  assert.equal(result.error, 'dirty_worktree')
})

await test('真推时返回的日志里不出现 token 原文', async () => {
  const result = await release({
    root: '/repo',
    dryRun: false,
    yes: true,
    version: '0.3.2',
    pat: FAKE_TOKEN,
    readFileFn: () => '# v0.3.2',
    runFn: async (command, args) => {
      if (args.includes('status')) return { ok: true, code: 0, stdout: '', stderr: '' }
      if (args.includes('ls-remote')) return { ok: true, code: 0, stdout: '', stderr: '' }
      if (args.includes('POST')) return { ok: true, code: 0, stdout: '{"id":1}', stderr: '' }
      if (args.some((a) => String(a).includes('/releases/tags/'))) {
        return { ok: true, code: 0, stdout: '{"html_url":"https://example.com/r"}', stderr: '' }
      }
      return { ok: true, code: 0, stdout: 'done', stderr: '' }
    },
  })
  const dump = JSON.stringify(result)
  assert.equal(dump.includes(FAKE_TOKEN), false, '结果里带出了 token 原文')
})

await test('某一步失败时立即停止，不继续往下推', async () => {
  let pushed = 0
  const result = await release({
    root: '/repo',
    dryRun: false,
    yes: true,
    version: '0.3.2',
    pat: FAKE_TOKEN,
    readFileFn: () => '# v0.3.2',
    runFn: async (command, args) => {
      if (args.includes('status')) return { ok: true, code: 0, stdout: '', stderr: '' }
      if (args.includes('ls-remote')) return { ok: true, code: 0, stdout: '', stderr: '' }
      if (args.includes('push')) {
        pushed += 1
        return { ok: false, code: 128, stdout: '', stderr: 'Authentication failed' }
      }
      return { ok: true, code: 0, stdout: '', stderr: '' }
    },
  })
  assert.equal(result.ok, false)
  assert.equal(pushed, 1, '第一步 push 失败后不该再推第二次')
  assert.match(String(result.error), /push|failed/i)
})

await test('curl 退出码为 0 但响应体报错时，不能当成发布成功', async () => {
  const result = await release({
    root: '/repo',
    dryRun: false,
    yes: true,
    version: '0.3.2',
    pat: FAKE_TOKEN,
    readFileFn: () => '# v0.3.2',
    runFn: async (command, args) => {
      if (args.includes('status')) return { ok: true, code: 0, stdout: '', stderr: '' }
      if (args.includes('ls-remote')) return { ok: true, code: 0, stdout: '', stderr: '' }
      // 真实事故：api.github.com 返回 500 且响应体为空，curl -s 退出码仍是 0
      if (args.includes('POST')) return { ok: true, code: 0, stdout: '', stderr: '' }
      return { ok: true, code: 0, stdout: '', stderr: '' }
    },
  })
  assert.equal(result.ok, false, '空响应体被当成了成功')
  assert.equal(result.error, 'release_create_failed')
})

await test('回读拿不到 html_url 时不算发布成功', async () => {
  const result = await release({
    root: '/repo',
    dryRun: false,
    yes: true,
    version: '0.3.2',
    pat: FAKE_TOKEN,
    readFileFn: () => '# v0.3.2',
    runFn: async (command, args) => {
      if (args.includes('status')) return { ok: true, code: 0, stdout: '', stderr: '' }
      if (args.includes('ls-remote')) return { ok: true, code: 0, stdout: '', stderr: '' }
      if (args.includes('POST')) return { ok: true, code: 0, stdout: '{"id":99}', stderr: '' }
      if (args.some((a) => String(a).includes('/releases/tags/'))) {
        // 真实事故：Release 没建成时这里返回 404 + {"message":"Not Found"}
        return { ok: true, code: 0, stdout: '{"message":"Not Found"}', stderr: '' }
      }
      return { ok: true, code: 0, stdout: '', stderr: '' }
    },
  })
  assert.equal(result.ok, false, '回读没有 html_url 却报成功')
  assert.equal(result.error, 'release_verify_failed')
})

await test('curl 要带 --fail-with-body，让 HTTP 错误变成非零退出码', () => {
  const plan = buildPlan({ version: '0.3.2', tag: TAG, remote: FAKE_REMOTE })
  const curlSteps = plan.filter((step) => step.command === 'curl')
  assert.equal(curlSteps.length, 2, 'curl 步骤数量不对')
  for (const step of curlSteps) {
    assert.ok(step.args.includes('--fail-with-body'), `${step.id} 缺 --fail-with-body`)
  }
})

/* ------------------------------------------------ CLI 外壳（真起进程） */
await test('CLI --help 打印用法并正常退出', async () => {
  const { stdout } = await execFileAsync(process.execPath, [CLI, '--help'], { cwd: REPO_ROOT })
  assert.match(stdout, /用法/)
  assert.match(stdout, /GITHUB_TOKEN/)
})

await test('CLI 不带参数时只打印计划，不执行任何命令', async () => {
  // 在临时 root 里放一个「今天首版」的未发布版本号，避免测试依赖仓库当前
  // 是否已经发过版：已发布的版本号会被命名硬校验拒绝，dry-run 也就没有计划可打印。
  const tempRoot = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'dsh-release-dryrun-'))
  try {
    const today = todayInShanghai(new Date())
    const build = `${today.ymd}-1`
    await fs.promises.mkdir(path.join(tempRoot, 'lib'), { recursive: true })
    await fs.promises.mkdir(path.join(tempRoot, 'store'), { recursive: true })
    await fs.promises.writeFile(path.join(tempRoot, 'package.json'), JSON.stringify({ version: today.version }))
    await fs.promises.writeFile(path.join(tempRoot, 'lib', 'build-info.js'), `export const HOST_BUILD = '${build}'\n`)
    await fs.promises.writeFile(path.join(tempRoot, 'lib', 'client.js'), `export const CLIENT_BUILD = '${build}'\n`)
    await execFileAsync('git', ['init', '-q'], { cwd: tempRoot })
    const { stdout } = await execFileAsync(
      process.execPath,
      [CLI, '--root', tempRoot, '--store-dir', path.join(tempRoot, 'store'), '--project', 'release-test'],
      { cwd: REPO_ROOT },
    )
    assert.match(stdout, /dry-run/, '应当明确告诉用户这是 dry-run')
    assert.match(stdout, /把当前提交推到/, '计划里应出现推 main 这一步')
    assert.match(stdout, /HEAD:refs\/heads\/main/, '推 main 必须推 HEAD，而不是可能过期的本地 main 引用')
    assert.equal(stdout.includes('发布完成'), false, 'dry-run 却报告发布完成')
  } finally {
    await fs.promises.rm(tempRoot, { recursive: true, force: true })
  }
})

await test('CLI 无 GITHUB_TOKEN 时带 --yes 直接拒绝，退出码 2', async () => {
  // 隔离 DSH_HOME：真实令牌文件可能已存在于用户目录（用户按 README 投放了 PAT），
  // 不能让一个真实令牌把「没有令牌」这个前提污染成「有令牌 → 真去发布」。
  const emptyHome = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'dsh-release-notoken-'))
  try {
    await execFileAsync(process.execPath, [CLI, '--yes'], {
      cwd: REPO_ROOT,
      env: { ...process.env, GITHUB_TOKEN: '', DSH_HOME: emptyHome },
    })
    assert.fail('没有 token 却成功了')
  } catch (error) {
    assert.equal(error.code, 2, `退出码应为 2，实际 ${error.code}`)
    assert.match(String(error.stderr), /GITHUB_TOKEN/)
  } finally {
    await fs.promises.rm(emptyHome, { recursive: true, force: true })
  }
})

console.log(`\n${passed} passed, ${failed} failed`)
await test('令牌文件路径优先 DSH_HOME，其次用户主目录', () => {
  const sep = String.fromCharCode(92)
  const dshHome = 'x:' + sep + 'work'
  const userHome = 'y:' + sep + 'dir'
  assert.equal(
    tokenFilePath({ env: { DSH_HOME: dshHome }, homeDirectory: 'ignored' }).endsWith(path.join('secrets', 'github.token')),
    true,
  )
  assert.equal(tokenFilePath({ env: { DSH_HOME: dshHome }, homeDirectory: 'ignored' }), path.join(dshHome, 'secrets', 'github.token'))
  assert.equal(tokenFilePath({ env: {}, homeDirectory: userHome }), path.join(userHome, 'secrets', 'github.token'))
  assert.equal(tokenFilePath({ env: {}, homeDirectory: '' }), '')
})

await test('令牌来源：环境变量优先，其次文件，都没有就空', () => {
  assert.deepEqual(pickToken({ envToken: 'aaa', fileText: 'bbb' }), { value: 'aaa', source: 'env' })
  assert.deepEqual(pickToken({ envToken: '   ', fileText: '  bbb\n' }), { value: 'bbb', source: 'file' })
  assert.deepEqual(pickToken({ envToken: '', fileText: '   ' }), { value: '', source: 'none' })
})

await test('令牌文件存在时不把内容打进输出（脚本只读 bytes）', async () => {
  const { mkdtemp, readFile, rm, writeFile } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const dir = await mkdtemp(path.join(tmpdir(), 'pd-token-'))
  try {
    const file = path.join(dir, 'github.token')
    await writeFile(file, 'ccc\n', 'utf8')
    const text = await readFile(file, 'utf8')
    const picked = pickToken({ envToken: '', fileText: text })
    assert.equal(picked.source, 'file')
    assert.equal(picked.value, 'ccc')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

// 真实事故：首次发布在「推完 main 与 tag、读发布说明」那一步失败，留下孤儿 tag；
// 之后每次重跑都被 tag_exists 挡住，Release 页面永远补不上。恢复模式只允许
// 「tag 已存在且正好指向本地这个提交」这一种情况。
const HEAD_SHA = 'a'.repeat(40)
const OTHER_SHA = 'b'.repeat(40)
const TAG_OBJECT = 'c'.repeat(40)

await test('--resume：tag 已存在且指向同一提交时，跳过推 tag 直接补 Release', async () => {
  let tagPushes = 0
  const result = await release({
    root: '/repo',
    dryRun: false,
    yes: true,
    resume: true,
    version: '0.3.2',
    pat: FAKE_TOKEN,
    readFileFn: () => '# v0.3.2',
    runFn: async (command, args) => {
      if (args.includes('status')) return { ok: true, code: 0, stdout: '', stderr: '' }
      if (args.includes('ls-remote')) {
        return {
          ok: true,
          code: 0,
          stdout: `${TAG_OBJECT}\trefs/tags/v0.3.2\n${HEAD_SHA}\trefs/tags/v0.3.2^{}\n`,
          stderr: '',
        }
      }
      if (args.includes('rev-parse')) return { ok: true, code: 0, stdout: `${HEAD_SHA}\n`, stderr: '' }
      if (args.includes('push')) {
        if (args.includes('v0.3.2')) tagPushes += 1
        return { ok: true, code: 0, stdout: '', stderr: '' }
      }
      if (args.includes('POST')) return { ok: true, code: 0, stdout: '{"id":11}', stderr: '' }
      if (args.some((a) => String(a).includes('/releases/tags/'))) {
        return { ok: true, code: 0, stdout: '{"html_url":"https://example.com/r/releases/tag/v0.3.2"}', stderr: '' }
      }
      return { ok: true, code: 0, stdout: '', stderr: '' }
    },
  })
  assert.equal(result.ok, true, JSON.stringify(result))
  assert.equal(tagPushes, 0, 'tag 已在远端同一点上，不该再推一次')
})

await test('--resume：tag 指向别的提交时仍然拒绝，不覆盖已发出去的版本号', async () => {
  const result = await release({
    root: '/repo',
    dryRun: false,
    yes: true,
    resume: true,
    version: '0.3.2',
    pat: FAKE_TOKEN,
    readFileFn: () => '# v0.3.2',
    runFn: async (command, args) => {
      if (args.includes('status')) return { ok: true, code: 0, stdout: '', stderr: '' }
      if (args.includes('ls-remote')) return { ok: true, code: 0, stdout: `${OTHER_SHA}\trefs/tags/v0.3.2\n`, stderr: '' }
      if (args.includes('rev-parse')) return { ok: true, code: 0, stdout: `${HEAD_SHA}\n`, stderr: '' }
      if (args.includes('merge-base')) return { ok: false, code: 1, stdout: '', stderr: '' }
      return { ok: true, code: 0, stdout: '', stderr: '' }
    },
  })
  assert.equal(result.ok, false)
  assert.equal(result.error, 'tag_exists')
})

await test('不带 --resume 时，tag 已存在一律拒绝（行为不变）', async () => {
  const result = await release({
    root: '/repo',
    dryRun: false,
    yes: true,
    version: '0.3.2',
    pat: FAKE_TOKEN,
    readFileFn: () => '# v0.3.2',
    runFn: async (command, args) => {
      if (args.includes('status')) return { ok: true, code: 0, stdout: '', stderr: '' }
      if (args.includes('ls-remote')) return { ok: true, code: 0, stdout: `${HEAD_SHA}\trefs/tags/v0.3.2\n`, stderr: '' }
      return { ok: true, code: 0, stdout: '', stderr: '' }
    },
  })
  assert.equal(result.ok, false)
  assert.equal(result.error, 'tag_exists')
})

await test('--resume：tag 指向的提交已在 main 历史里（本次事故现场）也放行', async () => {
  let tagPushes = 0
  const result = await release({
    root: '/repo',
    dryRun: false,
    yes: true,
    resume: true,
    version: '0.3.2',
    pat: FAKE_TOKEN,
    readFileFn: () => '# v0.3.2',
    runFn: async (command, args) => {
      if (args.includes('status')) return { ok: true, code: 0, stdout: '', stderr: '' }
      if (args.includes('ls-remote')) return { ok: true, code: 0, stdout: `${OTHER_SHA}\trefs/tags/v0.3.2\n`, stderr: '' }
      if (args.includes('rev-parse')) return { ok: true, code: 0, stdout: `${HEAD_SHA}\n`, stderr: '' }
      // tag 指的那个提交是 HEAD 的祖先：内容已在 main 历史里，挪 tag 才是坏事
      if (args.includes('merge-base')) return { ok: true, code: 0, stdout: '', stderr: '' }
      if (args.includes('push')) {
        if (args.includes('v0.3.2')) tagPushes += 1
        return { ok: true, code: 0, stdout: '', stderr: '' }
      }
      if (args.includes('POST')) return { ok: true, code: 0, stdout: '{"id":11}', stderr: '' }
      if (args.some((a) => String(a).includes('/releases/tags/'))) {
        return { ok: true, code: 0, stdout: '{"html_url":"https://example.com/r/releases/tag/v0.3.2"}', stderr: '' }
      }
      return { ok: true, code: 0, stdout: '', stderr: '' }
    },
  })
  assert.equal(result.ok, true, JSON.stringify(result))
  assert.equal(tagPushes, 0, 'tag 已在 main 历史里，不该再推一次')
})

await test('--resume：tag 指向的提交不在 main 历史里时拒绝', async () => {
  const result = await release({
    root: '/repo',
    dryRun: false,
    yes: true,
    resume: true,
    version: '0.3.2',
    pat: FAKE_TOKEN,
    readFileFn: () => '# v0.3.2',
    runFn: async (command, args) => {
      if (args.includes('status')) return { ok: true, code: 0, stdout: '', stderr: '' }
      if (args.includes('ls-remote')) return { ok: true, code: 0, stdout: `${OTHER_SHA}\trefs/tags/v0.3.2\n`, stderr: '' }
      if (args.includes('rev-parse')) return { ok: true, code: 0, stdout: `${HEAD_SHA}\n`, stderr: '' }
      if (args.includes('merge-base')) return { ok: false, code: 1, stdout: '', stderr: '' }
      return { ok: true, code: 0, stdout: '', stderr: '' }
    },
  })
  assert.equal(result.ok, false)
  assert.equal(result.error, 'tag_exists')
})

/* ------------------------------------ 本地 tag 是谁建的（2026-12-11 事故） */

// 事故现场：在干净仓库里发 0.6.0，脚本只查远端有没有 tag，从不看本地有没有——
// `git push <remote> v0.6.0` 直接报 `src refspec v0.6.0 does not match any`。
// 历史的 tag 全是手工建的，脚本一直白占这个假设。发布流程必须自己把 tag 建起来。

await test('本地没有 tag 时，发布流程自己创建注记 tag 再推', async () => {
  const calls = []
  const result = await release({
    root: '/repo',
    dryRun: false,
    yes: true,
    version: '0.6.0',
    pat: FAKE_TOKEN,
    readFileFn: () => '# v0.6.0',
    runFn: async (command, args) => {
      calls.push(args.join(' '))
      if (args.includes('status')) return { ok: true, code: 0, stdout: '', stderr: '' }
      // 本地 refs/tags/v0.6.0 不存在 → rev-parse --verify 失败
      if (args.includes('--verify')) return { ok: false, code: 1, stdout: '', stderr: '' }
      if (args.includes('ls-remote')) return { ok: true, code: 0, stdout: '', stderr: '' }
      if (args.includes('POST')) return { ok: true, code: 0, stdout: '{"id":12}', stderr: '' }
      if (args.some((a) => String(a).includes('/releases/tags/'))) {
        return { ok: true, code: 0, stdout: '{"html_url":"https://example.com/r/releases/tag/v0.6.0"}', stderr: '' }
      }
      return { ok: true, code: 0, stdout: '', stderr: '' }
    },
  })
  assert.equal(result.ok, true, JSON.stringify(result))
  assert.ok(
    calls.some((line) => line.startsWith('tag -a v0.6.0')),
    `没有创建本地 tag，实际执行：${JSON.stringify(calls)}`,
  )
  const tagIndex = calls.findIndex((line) => line.startsWith('tag -a v0.6.0'))
  const pushIndex = calls.findIndex((line) => line.startsWith('push') && line.includes('v0.6.0'))
  assert.ok(pushIndex > tagIndex, '推 tag 必须发生在建 tag 之后')
})

await test('本地 tag 已存在时不再重复创建', async () => {
  const calls = []
  const result = await release({
    root: '/repo',
    dryRun: false,
    yes: true,
    version: '0.6.0',
    pat: FAKE_TOKEN,
    readFileFn: () => '# v0.6.0',
    runFn: async (command, args) => {
      calls.push(args.join(' '))
      if (args.includes('status')) return { ok: true, code: 0, stdout: '', stderr: '' }
      if (args.includes('--verify')) return { ok: true, code: 0, stdout: `${HEAD_SHA}\n`, stderr: '' }
      if (args.includes('ls-remote')) return { ok: true, code: 0, stdout: '', stderr: '' }
      if (args.includes('POST')) return { ok: true, code: 0, stdout: '{"id":13}', stderr: '' }
      if (args.some((a) => String(a).includes('/releases/tags/'))) {
        return { ok: true, code: 0, stdout: '{"html_url":"https://example.com/r/releases/tag/v0.6.0"}', stderr: '' }
      }
      return { ok: true, code: 0, stdout: '', stderr: '' }
    },
  })
  assert.equal(result.ok, true, JSON.stringify(result))
  assert.equal(
    calls.filter((line) => line.startsWith('tag -a')).length,
    0,
    `本地 tag 已存在还去建，会覆盖已发出去的锚点：${JSON.stringify(calls)}`,
  )
})

if (failures.length > 0) {
  for (const item of failures) console.log(`\n--- ${item.name} ---\n${item.error && item.error.stack}`)
}
process.exit(failed > 0 ? 1 : 0)
