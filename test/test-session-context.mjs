#!/usr/bin/env node
/**
 * 会话顶部「项目」视图的纯数据契约。
 * 不启动浏览器：只验证本会话绑定、项目摘要、在用门禁卡与挂起申请的投影。
 */
import assert from 'node:assert/strict'
import { boundProjectId, buildSessionContext } from '../lib/session-context.js'

const winArea = 'D:' + String.fromCharCode(92) + 'WorkArea'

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
  }
}

console.log('test-session-context.mjs')

await test('绑定解析：空白、none、非对象都不当成项目', () => {
  assert.equal(boundProjectId({ projectId: 'demo' }), 'demo')
  assert.equal(boundProjectId({ projectId: ' none ' }), ' none ', '不替宿主修剪项目 id')
  assert.equal(boundProjectId({ projectId: 'none' }), null)
  assert.equal(boundProjectId({ projectId: '' }), null)
  assert.equal(boundProjectId(null), null)
})

await test('已绑定：输出项目摘要、门禁卡与挂起申请且不泄露原始引用', () => {
  const pending = { questionId: 'q-1', goal: '整理项目页', plan: '先读再改', scopes: ['edit', 'docs'], status: 'pending', issuedAt: 100, updatedAt: 120 }
  const grant = { grantId: 'g-1', goal: '改页面', plan: '小步改', scopes: ['edit'], approvedAt: 90, expiresAt: 5000 }
  const card = { id: 'draft-1', title: '草案卡', check: 'command-regex', pattern: 'deploy', flags: 'i', message: '先测试', enabled: false }
  const input = {
    sessionId: 'session-a',
    binding: { projectId: 'demo', cwd: winArea, at: '2026-12-30T00:00:00Z', userConfirmed: true },
    projects: [{ id: 'demo', title: '演示项目', root: winArea, summary: '摘要', overview: false, counts: { project: 2, collab: 1, human: 1, agent: 0, tools: 3 } }],
    gateCards: [card],
    humanGate: { enabled: true, installed: true, pending_task: pending, active_grant: grant, last_invalid_at: null },
    generatedAt: '2026-12-30T00:00:01Z',
  }
  const ctx = buildSessionContext(input)
  assert.equal(ctx.session_id, 'session-a')
  assert.equal(ctx.binding.project_id, 'demo')
  assert.equal(ctx.binding.user_confirmed, true)
  assert.equal(ctx.project.id, 'demo')
  assert.equal(ctx.project.counts.project, 2)
  assert.equal(ctx.project_missing, false)
  assert.equal(ctx.gate_cards.length, 1)
  assert.equal(ctx.human_gate.pending_task.goal, '整理项目页')
  assert.equal(ctx.human_gate.active_grant.grantId, 'g-1')
  assert.deepEqual(ctx.pending_requests.map((item) => item.kind), ['human-grant', 'gate-card-draft'])
  assert.equal(ctx.pending_requests[0].id, 'q-1')
  assert.equal(ctx.pending_requests[0].expires_at, undefined, '挂起申请不再有到期时间')
  assert.equal(ctx.pending_requests[0].status, 'pending')
  assert.equal(ctx.pending_requests[0].issued_at, 100)
  assert.equal(ctx.pending_requests[0].updated_at, 120)
  assert.equal(ctx.pending_requests[1].id, 'draft-1')
  ctx.pending_requests[0].scopes.push('shell')
  ctx.human_gate.pending_task.scopes.push('coordinate')
  assert.deepEqual(pending.scopes, ['edit', 'docs'], '视图拷贝不应改写门禁内状态')
  assert.equal(ctx.generated_at, '2026-12-30T00:00:01Z')
})

await test('未绑定 / none：不按 cwd 猜项目，本会话的诊断原样呈现', () => {
  const ctx = buildSessionContext({
    sessionId: 'session-b',
    binding: { projectId: 'none', cwd: winArea, at: null, userConfirmed: true },
    projects: [{ id: 'demo', title: '演示项目' }],
    gateCards: [],
    humanGate: { enabled: true, installed: true, pending_task: null, active_grant: { grantId: 'other' } },
  })
  assert.equal(ctx.project, null)
  assert.equal(ctx.project_missing, false)
  assert.equal(ctx.binding.project_id, 'none')
  assert.deepEqual(ctx.pending_requests, [])
  assert.equal(ctx.human_gate.active_grant.grantId, 'other', '路由只传 diagnostics(本会话)，投影不自行跨会话取授权')
})

await test('绑定指向已删除项目：project_missing 明确为 true', () => {
  const ctx = buildSessionContext({ binding: { projectId: 'gone' }, projects: [], gateCards: [], humanGate: { enabled: false } })
  assert.equal(ctx.project, null)
  assert.equal(ctx.project_missing, true)
  assert.equal(ctx.human_gate.enabled, false)
  assert.equal(ctx.human_gate.pending_task, null)
  assert.equal(ctx.human_gate.active_grant, null)
})

await test('挂起申请缺字段也有稳定形状；启用卡片不算待办', () => {
  const ctx = buildSessionContext({
    binding: { projectId: 'demo' },
    projects: [{ id: 'demo', title: '演示项目' }],
    gateCards: [{ id: 'on', title: '在用', enabled: true }, { id: 'off', enabled: false, updatedAt: 'x' }],
    humanGate: { enabled: true, pending_task: { questionId: 'q', goal: 'g', plan: 'p' }, active_grant: null },
  })
  assert.deepEqual(ctx.pending_requests, [
    { kind: 'human-grant', id: 'q', goal: 'g', plan: 'p', scopes: [], status: 'pending', issued_at: null, updated_at: null },
    { kind: 'gate-card-draft', id: 'off', title: 'off', check: '', pattern: '', flags: '', message: '', updated_at: 'x' },
  ])
})

await test('偏离挂起进入 pending_requests，drift_review 投影稳定', () => {
  const ctx = buildSessionContext({
    binding: { projectId: 'demo' },
    projects: [{ id: 'demo', title: '演示项目' }],
    gateCards: [],
    humanGate: { enabled: true, installed: true, pending_task: null, active_grant: null },
    driftReview: {
      enabled: true,
      turns: 4,
      light_every: 2,
      heavy_every: 4,
      audit_every: 3,
      hold: { id: 'drift-1', questionId: 'q-hold', goal: '修插件', reason: '跑题', evidence: 'e', status: 'pending', issuedAt: 10, updatedAt: 20, appeal: null },
      awaiting_self_review: null,
      last_audit: { drift: true },
      last_error: '',
    },
  })
  assert.equal(ctx.drift_review.enabled, true)
  assert.equal(ctx.drift_review.turns, 4)
  assert.equal(ctx.drift_review.hold.reason, '跑题')
  const hold = ctx.pending_requests.find((r) => r.kind === 'drift-hold')
  assert.ok(hold)
  assert.equal(hold.id, 'q-hold')
  assert.equal(hold.reason, '跑题')
  assert.equal(hold.updated_at, 20)
  const empty = buildSessionContext({ binding: null, projects: [], gateCards: [], humanGate: { enabled: false } })
  assert.equal(empty.drift_review, null)
  assert.deepEqual(empty.pending_requests, [])
})

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) {
  for (const failure of failures) {
    console.error(`\n--- ${failure.name} ---`)
    console.error(failure.error)
  }
  process.exitCode = 1
}
