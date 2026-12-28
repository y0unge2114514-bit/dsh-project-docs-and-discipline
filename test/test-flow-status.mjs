/**
 * Tests for flow_status (26.12.23, S1/S3/S4) and claim expiry advisories (S2).
 *
 * The board is what an agent reads before deciding what to do next. It must be
 * honest about what it cannot see: a missing team service is "unavailable",
 * never an empty board. Evidence drift is judged only from fingerprints that
 * verify_deliverable observed itself.
 */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, writeFile, readFile, readdir, stat, appendFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as store from '../lib/store.js'
import * as plugin from '../lib/index.js'
import { CLAIM_EXPIRING_MINUTES, remainingMinutes, claimUrgency, artifactDrift, buildFlowStatus } from '../lib/flow-status.js'
import { probeArtifactFile } from '../lib/evidence-observer.js'
import { HOST_BUILD } from '../lib/build-info.js'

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

const NOW = Date.parse('2026-12-23T08:00:00.000Z')

console.log('flow-status: pure rules')

await test('CLAIM_EXPIRING_MINUTES 默认 15 分钟', () => {
  assert.equal(CLAIM_EXPIRING_MINUTES, 15)
})

await test('remainingMinutes：向上取整、过期归零、无效为 null', () => {
  const claim = (expiresAt) => ({ expiresAt })
  assert.equal(remainingMinutes(claim('2026-12-23T08:07:01.000Z'), NOW), 8)
  assert.equal(remainingMinutes(claim('2026-12-23T08:00:00.001Z'), NOW), 1)
  assert.equal(remainingMinutes(claim('2026-12-23T08:00:00.000Z'), NOW), 0)
  assert.equal(remainingMinutes(claim('2026-12-23T07:00:00.000Z'), NOW), 0)
  assert.equal(remainingMinutes(claim('not-a-date'), NOW), null)
  assert.equal(remainingMinutes(claim(undefined), NOW), null)
  assert.equal(remainingMinutes(null, NOW), null)
})

await test('claimUrgency：临期边界含 15 分钟，不含 16 分钟；无效到期时间不报临期', () => {
  const base = { id: 7, agent: 'alice', scope: 'lib/**', expiresAt: '2026-12-23T08:15:00.000Z' }
  assert.deepEqual(claimUrgency(base, NOW), {
    claim_id: 7, agent: 'alice', scope: 'lib/**', expires_at: '2026-12-23T08:15:00.000Z', remaining_minutes: 15, expires_soon: true,
  })
  assert.equal(claimUrgency({ ...base, expiresAt: '2026-12-23T08:16:00.000Z' }, NOW).expires_soon, false)
  assert.equal(claimUrgency({ ...base, expiresAt: '2026-12-23T08:00:20.000Z' }, NOW).expires_soon, true)
  const bad = claimUrgency({ ...base, expiresAt: 'garbage' }, NOW)
  assert.equal(bad.remaining_minutes, null)
  assert.equal(bad.expires_soon, false)
  assert.equal(claimUrgency({ ...base, expiresAt: '2026-12-23T08:05:00.000Z' }, NOW, 3).expires_soon, false)
})

await test('artifactDrift：fresh / stale / missing / unreadable / unverifiable', () => {
  assert.equal(artifactDrift('abc', { md5: 'abc' }), 'fresh')
  assert.equal(artifactDrift('abc', { md5: 'def' }), 'stale')
  assert.equal(artifactDrift('abc', { missing: true }), 'missing')
  assert.equal(artifactDrift('abc', { error: 'EACCES' }), 'unreadable')
  assert.equal(artifactDrift('', { md5: 'abc' }), 'unverifiable')
  assert.equal(artifactDrift(undefined, { md5: 'abc' }), 'unverifiable')
  assert.equal(artifactDrift('abc', undefined), 'unverifiable')
})

await test('buildFlowStatus：汇总认领、证据、任务并给出下一步', () => {
  const status = buildFlowStatus({
    project: 'p1',
    nowMs: NOW,
    claims: [{ id: 3, agent: 'bob', scope: 'docs/**', expiresAt: '2026-12-23T08:06:00.000Z' }],
    tasks: { available: true, items: [
      { id: 'T1', subject: '搭骨架', status: 'in_progress', owner: 'bob', ready: false, blocked_by: [] },
      { id: 'T2', subject: '接门禁', status: 'pending', owner: 'alice', ready: false, blocked_by: ['T1'] },
    ] },
    evidence: [
      { target: 'dist/app.js', verified_at: '2026-12-23T07:50:00.000Z', agent: 'bob', artifacts: [{ path: 'dist/app.js', status: 'stale', recorded_md5: 'aaa', current_md5: 'bbb' }] },
      { target: 'https://example.test/', verified_at: '2026-12-23T07:40:00.000Z', agent: 'bob', artifacts: [] },
    ],
  })
  assert.equal(status.ok, true)
  assert.equal(status.generated_at, '2026-12-23T08:00:00.000Z')
  assert.equal(status.project, 'p1')
  assert.equal(status.claims.count, 1)
  assert.deepEqual(status.claims.items[0], { claim_id: 3, agent: 'bob', scope: 'docs/**', expires_at: '2026-12-23T08:06:00.000Z', remaining_minutes: 6, expires_soon: true })
  assert.equal(status.tasks.scope, 'team-session')
  assert.equal(status.tasks.available, true)
  assert.equal(status.tasks.items.length, 2)
  assert.equal(status.evidence.length, 2)
  const actions = status.next_actions.join('\n')
  assert.match(actions, /#3/)
  assert.match(actions, /6 分钟/)
  assert.match(actions, /dist\/app\.js/)
  assert.match(actions, /重验|重新验证|重新运行/)
  assert.match(actions, /接门禁/)
  assert.match(actions, /T1/)
})

await test('buildFlowStatus：无临期/无漂移/无阻塞时 next_actions 为空，且不伪造任务板', () => {
  const status = buildFlowStatus({
    project: 'p1', nowMs: NOW,
    claims: [{ id: 4, agent: 'a', scope: 'x', expiresAt: '2026-12-23T09:00:00.000Z' }],
    tasks: { available: false, reason: 'TEAM_UNAVAILABLE' },
    evidence: [{ target: 't', verified_at: '2026-12-23T07:00:00.000Z', agent: 'a', artifacts: [{ path: 'x.txt', status: 'fresh', recorded_md5: 'aa', current_md5: 'aa' }] }],
  })
  assert.deepEqual(status.next_actions, [])
  assert.equal(status.tasks.available, false)
  assert.equal(status.tasks.reason, 'TEAM_UNAVAILABLE')
  assert.deepEqual(status.tasks.items, [])
  assert.equal(status.claims.items[0].expires_soon, false)
})

console.log('flow-status: artifact probing')

await test('probeArtifactFile：文件存在返回 md5，不存在返回 missing，读不了返回 error', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'flow-probe-'))
  const file = join(dir, 'a.txt')
  await writeFile(file, 'hello', 'utf8')
  const md5 = createHash('md5').update('hello').digest('hex')
  assert.deepEqual(await probeArtifactFile(file), { md5 })
  assert.deepEqual(await probeArtifactFile(join(dir, 'missing.txt')), { missing: true })
  const denied = await probeArtifactFile(file, {
    statFile: async () => { const error = new Error('denied'); error.code = 'EACCES'; throw error },
  })
  assert.equal(denied.error, 'EACCES')
})

console.log('flow-status: plugin integration')

function fakeCtx({ agent, services = {} } = {}) {
  const registered = new Map()
  const session = { header: { origin: 'main', cwd: process.cwd() }, ownEvents: () => [] }
  const ctx = {
    effect(fn) { const cleanup = fn(); return () => { if (typeof cleanup === 'function') cleanup() } },
    get(name) {
      if (name === 'agents') return { currentInitiator: () => agent, list: () => [], get: () => agent }
      if (name === 'systemPrompt') return { section: () => () => {}, context: () => () => {} }
      if (name === 'sessions') return { get: () => session }
      if (name === 'agentDefaultModel') return { currentSelection: () => undefined }
      return services[name]
    },
    on() { return () => {} },
    once() { return () => {} },
    emit() {},
    tools: {
      register(tool) { registered.set(tool.name, tool); return () => registered.delete(tool.name) },
      guard() { return () => {} },
      restrict() { return () => {} },
    },
    webServer: { register: () => () => {}, getOrigin: () => 'http://127.0.0.1:0' },
    logger: { warn() {}, info() {}, error() {} },
  }
  return { ctx, registered }
}

const baseConfig = {
  disciplineGuard: false, projectBinding: false, planGate: false,
  requireDocsBeforeWrite: false, skillGate: false, supervisor: false,
}
const dir = await mkdtemp(join(tmpdir(), 'flow-status-'))
const storeDir = join(dir, 'store')
const projRoot = join(dir, 'proj')
await mkdir(join(projRoot, 'dist'), { recursive: true })
const artifact = join(projRoot, 'dist', 'app.js')
await writeFile(artifact, 'console.log(1)\n', 'utf8')

const { ctx, registered } = fakeCtx({ agent: { id: 'session-flow' } })
plugin.apply(ctx, { humanGate: false, ...baseConfig, storeDir })
const read = registered.get('project_docs')
const write = registered.get('project_docs_write')

await test('读工具声明 flow_status，且参数说明提示只读与不能替代实际写入', () => {
  assert.ok(read, 'project_docs 应已注册')
  assert.match(read.description, /flow_status/)
  assert.match(read.description, /只读/)
  assert.ok(JSON.stringify(read.parameters).includes('flow_status'))
})

await test('flow_status：无认领、无证据、无任务服务时如实报告不可用', async () => {
  const created = await write.execute({ action: 'create_project', id: 'p1', title: 'P1', root: projRoot, seed: false })
  assert.equal(created.created, true)
  const status = await read.execute({ action: 'flow_status', project: 'p1' })
  assert.equal(status.ok, true)
  assert.equal(status.project, 'p1')
  assert.equal(status.claims.count, 0)
  assert.equal(status.tasks.scope, 'team-session')
  assert.equal(status.tasks.available, false)
  assert.equal(status.tasks.reason, 'TEAM_UNAVAILABLE')
  assert.deepEqual(status.tasks.items, [])
  assert.deepEqual(status.evidence, [])
  assert.deepEqual(status.next_actions, [])
})

await test('status：build_match 为 mismatch 时按 build_relation 给方向，host-ahead 不说 Host 旧', async () => {
  const file = join(storeDir, '.client-build.jsonl')
  const setClientBuild = async (build) => {
    await appendFile(file, `${JSON.stringify({ build, at: new Date().toISOString() })}\n`, 'utf8')
  }
  await setClientBuild('00000001-1')
  let status = await read.execute({ action: 'status' })
  assert.equal(status.build_match, 'mismatch')
  assert.equal(status.build_relation, 'host-ahead')
  assert.match(status.note, /Host 构建号比界面新/)
  assert.match(status.note, /不要凭这条差异判断 Host 没生效/)
  assert.doesNotMatch(status.note, /仍是旧进程/)

  await setClientBuild('99999999-9')
  status = await read.execute({ action: 'status' })
  assert.equal(status.build_relation, 'client-ahead')
  assert.match(status.note, /Host 半仍是旧进程加载的代码/)

  await setClientBuild(HOST_BUILD)
  status = await read.execute({ action: 'status' })
  assert.equal(status.build_match, 'match')
  assert.equal(status.build_relation, 'match')
  assert.match(status.note, /只在 DSH 进程启动时加载一次/)
})

let claimId
await test('list_claims 派生剩余分钟与临期；claim_work 回执给出续租提醒', async () => {
  const claimed = await write.execute({ action: 'claim_work', project: 'p1', agent: 'alice', scope: 'dist/**', paths: ['dist/**'], ttl_minutes: 5 })
  claimId = claimed.claim.id
  const listed = await read.execute({ action: 'list_claims', project: 'p1' })
  assert.equal(listed.claims.length, 1)
  const row = listed.claims[0]
  assert.equal(row.id, claimId)
  assert.ok(row.remaining_minutes >= 1 && row.remaining_minutes <= 5, `remaining=${row.remaining_minutes}`)
  assert.equal(row.expires_soon, true)
  assert.equal(row.expires_at, row.expiresAt)
  assert.equal(row.remaining_minutes, Math.ceil((Date.parse(row.expiresAt) - Date.now()) / 60000))
  const claimedText = write.output.render({}, claimed)[0].text
  assert.match(claimedText, /剩余 \d+ 分钟/)
  assert.match(claimedText, /临期|即将到期|续租/)
})

await test('flow_status：认领在板上可见，临期给出续租动作', async () => {
  const status = await read.execute({ action: 'flow_status', project: 'p1' })
  assert.equal(status.claims.count, 1)
  const item = status.claims.items[0]
  assert.deepEqual(Object.keys(item).sort(), ['agent', 'claim_id', 'expires_at', 'expires_soon', 'remaining_minutes', 'scope'])
  assert.equal(item.claim_id, claimId)
  assert.equal(item.agent, 'alice')
  assert.equal(item.expires_at, status.claims.items[0].expires_at)
  assert.ok(!Number.isNaN(Date.parse(item.expires_at)), 'expires_at 必须是可解析的时间')
  assert.equal(item.expires_soon, true)
  assert.match(status.next_actions.join('\n'), new RegExp(`#${claimId}`))
  assert.match(status.next_actions.join('\n'), /续租|claim_work/)
})

await test('flow_status：机器观测的产物被改动→stale，删除→missing，提示重新登记证据', async () => {
  // Release alice's expiring claim first: this test is about artifact drift and
  // expects no unrelated next_actions (an expiring claim would legitimately add one).
  const released = await write.execute({ action: 'release_claim', project: 'p1', agent: 'alice', claim_id: claimId })
  assert.ok(released.ok !== false)
  const verified = await write.execute({
    action: 'verify_deliverable', project: 'p1', target: 'dist/app.js 构建产物',
    summary: '构建完成', evidence: '-rw-r--r-- 1 user 197121 15 Dec 23 16:00 dist/app.js\nmd5: ' + createHash('md5').update('console.log(1)\n').digest('hex'), exit_code: 0,
    dimensions: ['file'], commands: ['node --check dist/app.js'],
    checks: [{ kind: 'file', path: artifact, dimension: 'file' }],
  })
  assert.ok(verified.ok !== false, JSON.stringify(verified).slice(0, 300))
  let status = await read.execute({ action: 'flow_status', project: 'p1' })
  assert.equal(status.evidence.length, 1)
  let entry = status.evidence.find((e) => e.target === 'dist/app.js 构建产物')
  assert.ok(entry, '证据条目应出现')
  const md5 = createHash('md5').update('console.log(1)\n').digest('hex')
  assert.equal(entry.artifacts.length, 1)
  assert.equal(entry.artifacts[0].path, artifact)
  assert.equal(entry.artifacts[0].status, 'fresh')
  assert.equal(entry.artifacts[0].current_md5, md5)
  assert.equal(status.next_actions.length, 0)

  await writeFile(artifact, 'console.log(2)\n', 'utf8')
  status = await read.execute({ action: 'flow_status', project: 'p1' })
  entry = status.evidence.find((e) => e.target === 'dist/app.js 构建产物')
  assert.equal(entry.artifacts[0].status, 'stale')
  assert.notEqual(entry.artifacts[0].current_md5, md5)
  assert.match(status.next_actions.join('\n'), /dist\/app\.js 构建产物/)
  assert.match(status.next_actions.join('\n'), /重新运行 verify_deliverable|重验|重新验证/)

  const { rm } = await import('node:fs/promises')
  await rm(artifact)
  status = await read.execute({ action: 'flow_status', project: 'p1' })
  entry = status.evidence.find((e) => e.target === 'dist/app.js 构建产物')
  assert.equal(entry.artifacts[0].status, 'missing')
  assert.match(status.next_actions.join('\n'), /重新运行 verify_deliverable|重验|重新验证/)
})

await test('flow_status：旧记录只有自报哈希→unverifiable；自报与机器观测不一致→unverifiable', async () => {
  // A legacy record: no observed_artifacts at all.
  await store.recordVerification(storeDir, 'p1', {
    target: '旧记录产物', summary: '旧版本登记', evidence: '仅自报', exit_code: 0,
    dimensions: ['file'], artifact_hashes: { [artifact]: 'legacy-self-report' },
  })
  let status = await read.execute({ action: 'flow_status', project: 'p1' })
  let entry = status.evidence.find((e) => e.target === '旧记录产物')
  assert.ok(entry, '旧记录应出现而不是被静默丢弃')
  assert.equal(entry.artifacts[0].status, 'unverifiable')
  assert.ok(entry.artifacts[0].note, '应说明为何无法核对')
  assert.match(status.next_actions.join('\n'), /旧记录产物/)

  // A new record where the self-reported hash disagrees with what the machine saw.
  await writeFile(artifact, 'console.log(3)\n', 'utf8')
  const verified = await write.execute({
    action: 'verify_deliverable', project: 'p1', target: '自报不符产物',
    summary: '构建完成', evidence: '-rw-r--r-- 1 user 197121 15 Dec 23 16:00 dist/app.js\nmd5: ' + createHash('md5').update('console.log(3)\n').digest('hex'), exit_code: 0,
    dimensions: ['file'], commands: ['node --check dist/app.js'],
    checks: [{ kind: 'file', path: artifact, dimension: 'file' }],
    artifact_hashes: { [artifact]: 'mismatch-self-report' },
  })
  assert.ok(verified.ok !== false, JSON.stringify(verified).slice(0, 300))
  status = await read.execute({ action: 'flow_status', project: 'p1' })
  entry = status.evidence.find((e) => e.target === '自报不符产物')
  assert.ok(entry)
  assert.equal(entry.artifacts[0].status, 'unverifiable')
  assert.match(status.next_actions.join('\n'), /自报不符产物/)
})

await test('flow_status：任务板来自 TeamService 真实快照，阻塞任务进入下一步', async () => {
  // Leave one live claim so the failed-team-service path still proves it reports claims.
  await write.execute({ action: 'claim_work', project: 'p1', agent: 'alice', scope: 'src/**', ttl_minutes: 30 })
  const teamAgent = { id: 'session-team' }
  let mode = 'ok'
  const agentTeams = {
    listTasks(caller) {
      assert.equal(caller, teamAgent, '必须用当前存活 agent 身份读任务板')
      if (mode === 'throw') throw new Error('TEAM_NOT_JOINED')
      return [
        { id: 'T1', revision: 2, subject: '搭骨架', description: '', status: 'in_progress', blockedBy: [], writeScopes: [], ownerId: 'session-team', ownerName: 'alice', ready: false, writeScopeWarnings: [] },
        { id: 'T2', revision: 1, subject: '接门禁', description: '', status: 'pending', blockedBy: ['T1'], writeScopes: [], ownerId: 'session-other', ownerName: 'bob', ready: false, writeScopeWarnings: [] },
        { id: 'T3', revision: 1, subject: '写文档', description: '', status: 'pending', blockedBy: [], writeScopes: [], ready: true, writeScopeWarnings: [] },
      ]
    },
  }
  const second = fakeCtx({ agent: teamAgent, services: { agentTeams } })
  plugin.apply(second.ctx, { humanGate: false, ...baseConfig, storeDir })
  const read2 = second.registered.get('project_docs')
  const status = await read2.execute({ action: 'flow_status', project: 'p1' })
  assert.equal(status.tasks.scope, 'team-session')
  assert.equal(status.tasks.available, true)
  assert.deepEqual(status.tasks.items, [
    { id: 'T1', subject: '搭骨架', status: 'in_progress', owner: 'alice', ready: false, blocked_by: [] },
    { id: 'T2', subject: '接门禁', status: 'pending', owner: 'bob', ready: false, blocked_by: ['T1'] },
    { id: 'T3', subject: '写文档', status: 'pending', owner: null, ready: true, blocked_by: [] },
  ])
  const actions = status.next_actions.join('\n')
  assert.match(actions, /接门禁/)
  assert.match(actions, /T1/)
  assert.doesNotMatch(actions, /写文档/)

  mode = 'throw'
  const broken = await read2.execute({ action: 'flow_status', project: 'p1' })
  assert.equal(broken.ok, true)
  assert.equal(broken.tasks.available, false)
  assert.match(broken.tasks.reason, /TEAM_NOT_JOINED/)
  assert.deepEqual(broken.tasks.items, [])
  // Claims and evidence still reported even though the team service failed.
  assert.equal(broken.claims.count, 1)
  assert.ok(broken.evidence.length >= 2)
})

await test('flow_status：不存在的项目明确报错，与 list_claims 一致', async () => {
  await assert.rejects(() => read.execute({ action: 'flow_status', project: 'nope' }), /项目 nope 不存在/)
  await assert.rejects(() => read.execute({ action: 'list_claims', project: 'nope' }), /项目 nope 不存在/)
})

await test('flow_status：证据只回看最近 20 条，保留最新的', async () => {
  const manyRoot = join(dir, 'proj-many')
  await mkdir(manyRoot, { recursive: true })
  await write.execute({ action: 'create_project', id: 'p-many', title: 'Many', root: manyRoot, seed: false })
  for (let i = 1; i <= 23; i += 1) {
    await store.recordVerification(storeDir, 'p-many', {
      target: `artifact-${i}`, summary: '构建完成', evidence: `evidence-${i}`, dimensions: ['file'],
    })
    await new Promise((resolve) => setTimeout(resolve, 3))
  }
  const status = await read.execute({ action: 'flow_status', project: 'p-many' })
  assert.equal(status.evidence.length, 20)
  const targets = status.evidence.map((entry) => entry.target)
  assert.ok(targets.includes('artifact-23'))
  assert.ok(targets.includes('artifact-4'))
  assert.ok(!targets.includes('artifact-3'))
  assert.ok(!targets.includes('artifact-1'))
})

await test('flow_status：只读——不删除过期认领，store 文件不变', async () => {
  const claimDir = join(storeDir, 'projects', 'p1', 'claims')
  const expiredFile = join(claimDir, 'expired-readonly-test.json')
  await writeFile(expiredFile, `${JSON.stringify({
    id: 'expired-readonly-test', project: 'p1', agent: 'bob', scope: 'docs/**', note: '', progress: '', nextStep: '',
    startedAt: '2026-12-20T00:00:00.000Z', updatedAt: '2026-12-20T00:00:00.000Z', expiresAt: '2026-12-20T00:01:00.000Z',
    sessionId: '', paths: [],
  }, null, 2)}\n`)
  const snapshot = async (root) => {
    const files = {}
    const walk = async (dir) => {
      for (const entry of await readdir(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name)
        if (entry.isDirectory()) await walk(full)
        else {
          const info = await stat(full)
          files[full] = `${info.size}:${info.mtimeMs}:${await readFile(full, 'utf8')}`
        }
      }
    }
    await walk(root)
    return files
  }
  const before = await snapshot(join(storeDir, 'projects', 'p1'))
  const status = await read.execute({ action: 'flow_status', project: 'p1' })
  assert.ok(status.claims.items.every((item) => item.agent !== 'bob'), '过期认领不应出现在看板上')
  const after = await snapshot(join(storeDir, 'projects', 'p1'))
  assert.deepEqual(after, before, 'flow_status 不得改动或删除任何文件')
})

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) {
  for (const { name, error } of failures) console.error(`\n[${name}]\n${error && error.stack || error}`)
}
// The plugin installs host handles (timers/web server hooks) that keep Node alive on a fake ctx.
process.exit(failed > 0 ? 1 : 0)
