import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as plugin from '../lib/index.js'
import { claimHistoryOf } from '../lib/claims-guard.js'

const results = []
let failures = 0
async function test(name, fn) {
  try {
    await fn()
    results.push(`  ok  ${name}`)
  } catch (error) {
    failures += 1
    results.push(`FAIL  ${name}\n        ${error instanceof Error ? error.message.split('\n')[0] : String(error)}`)
  }
}

/* ------------------------------------------- pure: replay the session log */

const call = (args, name = 'project_docs_write') => ({ type: 'tool/call', data: { name, arguments: args } })

await test('claimHistoryOf：从日志还原认领人（进程重启后内存丢失）', () => {
  const events = [
    { type: 'user/message', data: { text: 'hi' } },
    call({ action: 'claim_work', project: 'p1', agent: 'lead', scope: 'lib 门禁', paths: ['lib/**'] }),
    call({ action: 'read', project: 'p1' }, 'read'),
  ]
  assert.deepEqual(claimHistoryOf(events, 'p1'), { claimed: true, agent: 'lead' })
})

await test('claimHistoryOf：之后 release_claim 则不再算已认领', () => {
  const events = [
    call({ action: 'claim_work', project: 'p1', agent: 'lead', scope: 'x' }),
    call({ action: 'release_claim', project: 'p1', agent: 'lead' }),
  ]
  assert.deepEqual(claimHistoryOf(events, 'p1'), { claimed: false, agent: '' })
})

await test('claimHistoryOf：别的项目 / 别的工具不算', () => {
  const events = [
    call({ action: 'claim_work', project: 'p2', agent: 'lead', scope: 'x' }),
    call({ action: 'claim_work', project: 'p1', agent: 'other', scope: 'y' }, 'project_docs'),
  ]
  assert.deepEqual(claimHistoryOf(events, 'p1'), { claimed: false, agent: '' })
})

await test('claimHistoryOf：claim_id 续期仍记得认领人', () => {
  const events = [
    call({ action: 'claim_work', project: 'p1', agent: 'lead', scope: 'x' }),
    call({ action: 'claim_work', project: 'p1', agent: 'lead', claim_id: 'c1', progress: '一半', next_step: '继续' }),
  ]
  assert.deepEqual(claimHistoryOf(events, 'p1'), { claimed: true, agent: 'lead' })
})

await test('claimHistoryOf：真实 session 日志里 arguments 是 JSON 字符串', () => {
  // 取自真实 session.v4.jsonl：data.arguments 是字符串，不是对象。
  const events = [
    { type: 'tool/call', seq: 1, data: { name: 'project_docs_write', arguments: JSON.stringify({ action: 'claim_work', project: 'p1', agent: 'lead', scope: '0.8.4', paths: ['lib/**'] }) } },
    { type: 'tool/call', seq: 2, data: { name: 'project_docs_write', arguments: JSON.stringify({ action: 'claim_work', project: 'p2', agent: 'other', scope: 'x' }) } },
  ]
  assert.deepEqual(claimHistoryOf(events, 'p1'), { claimed: true, agent: 'lead' })
  events.push({ type: 'tool/call', seq: 3, data: { name: 'project_docs_write', arguments: JSON.stringify({ action: 'release_claim', project: 'p1', agent: 'lead' }) } })
  assert.deepEqual(claimHistoryOf(events, 'p1'), { claimed: false, agent: '' })
})

await test('claimHistoryOf：损坏的 JSON 字符串不算认领', () => {
  const events = [{ type: 'tool/call', data: { name: 'project_docs_write', arguments: '{"action":"claim_work","project":"p1"' } }]
  assert.deepEqual(claimHistoryOf(events, 'p1'), { claimed: false, agent: '' })
})

await test('claimHistoryOf：畸形事件不抛异常', () => {
  const events = [null, { type: 'tool/call' }, { type: 'tool/call', data: { name: 'project_docs_write', arguments: null } }]
  assert.deepEqual(claimHistoryOf(events, 'p1'), { claimed: false, agent: '' })
  assert.deepEqual(claimHistoryOf(undefined, 'p1'), { claimed: false, agent: '' })
})

/* ------------------------------------------- integration: restart the plugin */

function fakeCtx({ agent, session }) {
  const registered = new Map()
  const guards = []
  const cleanups = []
  const ctx = {
    effect(fn) { const cleanup = fn(); if (typeof cleanup === 'function') cleanups.push(cleanup); return () => {} },
    get(name) {
      if (name === 'agents') return { currentInitiator: () => agent, list: () => [], get: () => agent }
      if (name === 'systemPrompt') return { section: () => () => {}, context: () => () => {} }
      if (name === 'sessions') return { get: (id) => (id === agent.id ? session : undefined) }
      if (name === 'agentDefaultModel') return { currentSelection: () => undefined }
      return undefined
    },
    on() { return () => {} },
    once() { return () => {} },
    emit() {},
    tools: {
      register(tool) { registered.set(tool.name, tool); return () => registered.delete(tool.name) },
      guard(fn) { guards.push(fn); return () => {} },
      restrict() { return () => {} },
    },
    webServer: { register: () => () => {}, getOrigin: () => 'http://127.0.0.1:0' },
    logger: { warn() {}, info() {}, error() {} },
  }
  return { ctx, registered, guards, cleanup: () => cleanups.forEach((fn) => fn()) }
}

const baseConfig = {
  disciplineGuard: false, projectBinding: false, planGate: false,
  requireDocsBeforeWrite: false, skillGate: false, supervisor: false,
  // supervisor:false 现在只关监督提示；本测试只测认领与风险，显式关掉其余门禁
  grillGate: false, behaviourGuards: false,
}
const editExecution = (id, root, file) => ({
  agent: { id },
  name: 'edit',
  arguments: { file_path: join(root, file), old_string: 'old', new_string: 'new' },
})
/** Wait until the plugin's async project snapshot includes our project. */
async function waitSnapshot(guards, execution, root) {
  const probe = editExecution(execution.agent.id, root, 'probe/outside-claim.md')
  for (let i = 0; i < 100; i += 1) {
    const verdict = guards.map((fn) => fn(probe)).find((value) => typeof value === 'string')
    if (verdict !== undefined) return verdict
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
  throw new Error('project snapshot never loaded')
}

const dir = await mkdtemp(join(tmpdir(), 'claim-restart-'))
try {
  const root = join(dir, 'proj')
  const storeDir = join(dir, 'store')
  await mkdir(join(root, 'lib'), { recursive: true })
  await mkdir(join(root, 'probe'), { recursive: true })
  await writeFile(join(root, 'lib', 'a.js'), 'old\n', 'utf8')
  await writeFile(join(root, 'probe', 'outside-claim.md'), 'x\n', 'utf8')

  /* first process: create project + claim */
  const first = fakeCtx({ agent: { id: 'session-1' }, session: { header: { origin: 'main', cwd: root }, ownEvents: () => [] } })
  plugin.apply(first.ctx, { humanGate: false, ...baseConfig, storeDir })
  const tool1 = first.registered.get('project_docs_write')
  await tool1.execute({ action: 'create_project', id: 'p1', title: 'P1', root })
  const claim = await tool1.execute({ action: 'claim_work', project: 'p1', agent: 'lead', scope: 'lib 门禁', paths: ['lib/**'], ttl_minutes: 120 })
  assert.equal(claim.claim.agent, 'lead')
  first.cleanup()

  /* second process (Host restart): in-memory claim bookkeeping is gone */
  const historyEvents = [
    call({ action: 'create_project', project: 'p1' }),
    call({ action: 'claim_work', project: 'p1', agent: 'lead', scope: 'lib 门禁', paths: ['lib/**'], ttl_minutes: 120 }),
  ]
  const second = fakeCtx({ agent: { id: 'session-1' }, session: { header: { origin: 'main', cwd: root }, ownEvents: () => historyEvents } })
  plugin.apply(second.ctx, { humanGate: false, ...baseConfig, storeDir })

  await waitSnapshot(second.guards, editExecution('session-1', root, 'lib/a.js'), root)

  await test('重启后：自己在认领范围内的既有文件可改写（不再误报 G-RISK-CLAIM-OTHER）', () => {
    const verdict = second.guards.map((fn) => fn(editExecution('session-1', root, 'lib/a.js'))).find((value) => typeof value === 'string')
    assert.equal(verdict, undefined, `实际被拦截：${String(verdict).slice(0, 160)}`)
  })

  await test('重启后：认领范围外/别人的文件仍被拦截（修复没有放宽）', () => {
    const verdict = second.guards.map((fn) => fn(editExecution('session-1', root, 'probe/outside-claim.md'))).find((value) => typeof value === 'string')
    assert.ok(verdict !== undefined, '认领外目标不应放行')
    assert.match(String(verdict), /G-RISK-(OUTSIDE-CLAIM|OVERWRITE)/)
  })

  await test('重启后：store 里没有自己活跃认领时，历史日志不能冒充认领（他人认领仍硬拦）', async () => {
    const third = fakeCtx({
      agent: { id: 'session-2' },
      session: {
        header: { origin: 'main', cwd: root },
        // 日志说 session-2 认领过，但 store 里的活跃认领其实是别人的；
        // 这里用 release + other claim 的真实 store 状态验证。
        ownEvents: () => [
          call({ action: 'claim_work', project: 'p1', agent: 'ghost', scope: 'lib 门禁', paths: ['lib/**'] }),
        ],
      },
    })
    plugin.apply(third.ctx, { humanGate: false, ...baseConfig, storeDir })
    // 先等快照加载：探针是认领外的既有文件（按 risk-policy.js:280-282 应为 OVERWRITE），
    // 只用来确认快照已就绪，不在这里断言具体规则。
    const verdict = await waitSnapshot(third.guards, editExecution('session-2', root, 'lib/a.js'), root)
    assert.ok(verdict !== undefined, '快照就绪探针应有裁决')
    // claims 里只有 'lead'；'ghost' 不是活跃认领 → ownClaim undefined → 'lead' 算他人。
    const real = third.guards.map((fn) => fn(editExecution('session-2', root, 'lib/a.js'))).find((value) => typeof value === 'string')
    assert.ok(real !== undefined, '他人活跃认领应拦截')
    assert.match(String(real), /G-RISK-CLAIM-OTHER/)
    third.cleanup()
  })

  second.cleanup()
} finally {
  await rm(dir, { recursive: true, force: true })
}

console.log('test-claim-restart-084.mjs')
for (const line of results) console.log(line)
if (failures > 0) {
  console.log(`\n${failures} failed`)
  process.exit(1)
}
console.log('\nall passed')
