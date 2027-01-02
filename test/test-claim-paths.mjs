/**
 * Tests for machine-readable claim paths (0.8.0 4.3).
 *
 * 0.7.0 的认领范围只有一段自由文本 scope，门禁无法可靠判断「目标在不在范围内」，
 * 只能一律拦截。0.8.0 给 claim_work 加了机读的 `paths`（相对路径 / glob）：
 * 1) store 落盘 paths，activeClaims 原样读回；
 * 2) 更新认领时 paths 可替换、缺省则保留；
 * 3) list_claims 输出 paths + machineReadable；
 * 4) claim guard 调用 classifyRisk：hard 才拒、soft 放行，规则不看模型名。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { promises as fsp } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import * as store from '../lib/store.js'
import { classifyRisk, normalizeClaimPaths, RISK_RULE_IDS } from '../lib/risk-policy.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const indexSource = fs.readFileSync(path.join(here, '..', 'lib', 'index.js'), 'utf8')

const root = path.resolve('.tmp-claim-paths-test')
await fsp.rm(root, { recursive: true, force: true })
const storeDir = path.join(root, 'store')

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

async function expectReject(run, code) {
  try {
    await run()
  } catch (error) {
    assert.equal(error.code, code, `expected code ${code}, got ${error.code} (${error.message})`)
    return
  }
  throw new Error(`expected rejection with ${code}`)
}

await store.createProject(storeDir, { title: 'demo', seed: false })

console.log('claim paths')

await test('claim_work 落盘 paths，activeClaims 原样读回', async () => {
  const created = await store.claimWork(storeDir, 'demo', {
    agent: 'agent-a',
    scope: '只动 out/deliverables/',
    paths: ['out/deliverables/**', 'outbox/'],
  })
  assert.deepEqual(created.paths, ['out/deliverables/**', 'outbox/'])
  const active = await store.activeClaims(storeDir, 'demo')
  const mine = active.find((claim) => claim.agent === 'agent-a')
  assert.deepEqual(mine.paths, ['out/deliverables/**', 'outbox/'])
})

await test('更新认领：带 paths 则替换，不带则保留', async () => {
  const first = (await store.activeClaims(storeDir, 'demo')).find((claim) => claim.agent === 'agent-a')
  const updated = await store.claimWork(storeDir, 'demo', {
    agent: 'agent-a',
    claim_id: first.id,
    progress: '已做一半',
    paths: ['out/deliverables/**'],
  })
  assert.deepEqual(updated.paths, ['out/deliverables/**'])
  const kept = await store.claimWork(storeDir, 'demo', {
    agent: 'agent-a',
    claim_id: first.id,
    next_step: '继续',
  })
  assert.deepEqual(kept.paths, ['out/deliverables/**'])
})

await test('非法 paths 被拒绝（非数组 / 空项）', async () => {
  await expectReject(
    () => store.claimWork(storeDir, 'demo', { agent: 'agent-b', scope: 'x', paths: 'outbox/' }),
    'invalid_input',
  )
  await expectReject(
    () => store.claimWork(storeDir, 'demo', { agent: 'agent-b', scope: 'x', paths: ['outbox/', '  '] }),
    'invalid_input',
  )
})

await test('list_claims 输出 paths 与 machineReadable（旧认领缺 paths → false）', async () => {
  await store.claimWork(storeDir, 'demo', { agent: 'agent-old', scope: '只动 outbox/' })
  const active = await store.activeClaims(storeDir, 'demo')
  const annotated = active.map((claim) => ({ ...claim, ...normalizeClaimPaths(claim) }))
  const fresh = annotated.find((claim) => claim.agent === 'agent-a')
  const legacy = annotated.find((claim) => claim.agent === 'agent-old')
  assert.deepEqual(fresh.paths, ['out/deliverables/**'])
  assert.equal(fresh.machineReadable, true)
  assert.deepEqual(legacy.paths, ['outbox'])
  assert.equal(legacy.machineReadable, false)
})

await test('index.js: claim_work 把 paths 传给 store，list_claims 标注 machineReadable', async () => {
  assert.match(indexSource, /paths:\s*input\.paths/)
  assert.match(indexSource, /normalizeClaimPaths\(claim\)/)
  const { WRITE_TOOL_PARAMETERS } = await import('../lib/tool-schema.js')
  const { renderReadOutput } = await import('../lib/tool-render.js')
  assert.equal(WRITE_TOOL_PARAMETERS.properties.paths.type, 'array')
  const render = paths => renderReadOutput({ action: 'list_claims', project: 'demo', claims: [{ paths, scope: 'out/' }] })
  assert.ok(render(['out/**']).includes('机读范围：out/**'))
  assert.ok(render(undefined).includes('机读范围：未填'))
})

await test('index.js: claim guard 调 classifyRisk，hard 才拒、soft 放行', async () => {
  assert.match(indexSource, /import \{[\s\S]{0,400}classifyRisk[\s\S]{0,400}from '\.\/risk-policy\.js'/)
  assert.match(indexSource, /classifyRisk\(\{/)
  assert.match(indexSource, /risk\.level === 'hard'/)
  assert.match(indexSource, /riskGuard/)
})

await test('规则不看模型名：soft 放行与模型无关，hard 带规则 ID 与恢复步骤', async () => {
  const soft = classifyRisk({
    toolName: 'write',
    args: { file_path: 'out/deliverables/deck.pptx' },
    claim: { id: 'c1', agent: 'a', scope: '只动 out/deliverables/', paths: ['out/deliverables/**'] },
    others: [],
    existing: [],
    projectRoot: '',
  })
  assert.equal(soft.level, 'soft')
  assert.equal(soft.ruleId, RISK_RULE_IDS.newInClaim)
  const hard = classifyRisk({
    toolName: 'write',
    args: { file_path: 'outbox/batch.json' },
    claim: { id: 'c1', agent: 'a', scope: '只动 out/deliverables/', paths: ['out/deliverables/**'] },
    others: [{ id: 'c2', agent: 'b', scope: '只动 outbox/', paths: ['outbox/**'] }],
    existing: [],
    projectRoot: '',
  })
  assert.equal(hard.level, 'hard')
  assert.equal(hard.ruleId, RISK_RULE_IDS.claimOther)
  assert.match(hard.recovery, /list_claims|post_message/)
})

await fsp.rm(root, { recursive: true, force: true })

console.log(`\n${passed} passed, ${failed} failed`)
if (failures.length > 0) {
  console.log('\n失败详情：')
  for (const { name, error } of failures) {
    console.log(`\n${name}\n${error.message}`)
  }
}
process.exit(failed > 0 ? 1 : 0)
