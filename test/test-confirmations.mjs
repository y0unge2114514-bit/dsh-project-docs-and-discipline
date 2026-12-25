/**
 * Tests for user-confirmation persistence (0.8.0 4.4).
 *
 * 问题：plan gate 与 claim guard 会在「用户已经看过方案并说继续」之后再次打断。
 * 0.8.0 把用户确认落盘成有作用域、有过期时间的记录：
 * 1) 判定：短确认词 + 否定排除 + 上一轮方案摘要（isConfirmingText / hasPlanSummary）；
 * 2) 落盘：按 project + scopeKey 覆盖、全局 LRU 200、过期不生效、损坏文件不抛错；
 * 3) 接线：agent/pre-step 只读用户消息记录确认；plan gate / claim guard 复用并输出
 *    「已确认，范围复用」；LLM 没有工具能写确认记录；confirmationGate:false 可关回。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { promises as fsp } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  CONFIRMATION_CONSTANTS,
  confirmationFile,
  hasConfirmation,
  hasPlanSummary,
  isConfirmingText,
  latestConfirmation,
  readConfirmations,
  recordConfirmation,
  scopeKeyForProject,
} from '../lib/confirmations.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const indexSource = fs.readFileSync(path.join(here, '..', 'lib', 'index.js'), 'utf8')

const root = path.resolve('.tmp-confirmations-test')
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

console.log('confirmations')

// ---------- 判定 ----------
await test('短确认词：继续 / 按这个做 / 可以 / 确认 / 好的 / OK', async () => {
  for (const text of ['继续', '按这个做', '可以', '确认', '好的', 'OK', 'go ahead', '没问题，继续']) {
    assert.equal(isConfirmingText(text), true, `应判为确认：${text}`)
  }
})

await test('否定与迟疑不算确认：不要继续 / 先等等 / 算了', async () => {
  for (const text of ['不要继续', '先等等', '算了', '先别改', '暂停一下', '取消']) {
    assert.equal(isConfirmingText(text), false, `不应判为确认：${text}`)
  }
})

await test('长句里顺带「可以」不算确认；带转折也不算', async () => {
  assert.equal(isConfirmingText('这个方案可以，但先补测试再改'), false)
  assert.equal(
    isConfirmingText('我觉得整体方向没问题，不过接口命名和缓存配额这两处还得再对齐一下，然后再动手吧'),
    false,
  )
  assert.equal(isConfirmingText(''), false)
})

await test('方案摘要：有步骤/编号/先…再 才算；短句与随口一句不算', async () => {
  assert.equal(hasPlanSummary('好的'), false)
  assert.equal(hasPlanSummary('这个我来处理一下，稍等'), false)
  assert.equal(hasPlanSummary('计划：1. 改 lib/index.js 接线；2. 写测试；3. 跑全量。'), true)
  assert.equal(hasPlanSummary('我先读代码，再改实现，最后跑测试验证'), true)
  assert.equal(hasPlanSummary('步骤：先加模块，再接线'), true)
})

// ---------- 落盘 ----------
await test('同项目同范围二次写入命中；不同范围 / 不同项目不命中', async () => {
  const at = Date.now()
  recordConfirmation({ storeDir, project: 'proj-a', scopeKey: 'proj-a', text: '继续', at })
  assert.equal(hasConfirmation({ storeDir, project: 'proj-a', scopeKey: 'proj-a', now: at + 1000 }), true)
  assert.equal(hasConfirmation({ storeDir, project: 'proj-a', scopeKey: 'proj-a/src', now: at + 1000 }), false)
  assert.equal(hasConfirmation({ storeDir, project: 'proj-b', scopeKey: 'proj-b', now: at + 1000 }), false)
})

await test('同项目同范围只保留最新一条（覆盖而非堆积）', async () => {
  const dir = path.join(root, 'store-overwrite')
  recordConfirmation({ storeDir: dir, project: 'p', scopeKey: 'p', text: '继续', at: 1000 })
  recordConfirmation({ storeDir: dir, project: 'p', scopeKey: 'p', text: '按这个做', at: 2000 })
  const entries = readConfirmations(dir)
  assert.equal(entries.length, 1)
  assert.equal(entries[0].text, '按这个做')
  assert.equal(latestConfirmation({ storeDir: dir, project: 'p', scopeKey: 'p' }).text, '按这个做')
})

await test('过期后不生效：默认 24 小时；withinHours 可收紧', async () => {
  const dir = path.join(root, 'store-expiry')
  const now = 10_000_000
  recordConfirmation({ storeDir: dir, project: 'p', scopeKey: 'p', text: '继续', at: now - 25 * 3600 * 1000 })
  assert.equal(hasConfirmation({ storeDir: dir, project: 'p', scopeKey: 'p', now }), false)
  recordConfirmation({ storeDir: dir, project: 'p', scopeKey: 'p', text: '继续', at: now - 2 * 3600 * 1000 })
  assert.equal(hasConfirmation({ storeDir: dir, project: 'p', scopeKey: 'p', now }), true)
  assert.equal(hasConfirmation({ storeDir: dir, project: 'p', scopeKey: 'p', now, withinHours: 1 }), false)
})

await test('全局 LRU 200：超过后最旧的被淘汰，最新的保留', async () => {
  const dir = path.join(root, 'store-lru')
  for (let i = 0; i < 205; i += 1) {
    recordConfirmation({ storeDir: dir, project: `p-${i}`, scopeKey: `p-${i}`, text: '继续', at: 1000 + i })
  }
  const entries = readConfirmations(dir)
  assert.equal(entries.length, CONFIRMATION_CONSTANTS.MAX_ENTRIES)
  assert.equal(entries.some((entry) => entry.project === 'p-0'), false)
  assert.equal(entries.some((entry) => entry.project === 'p-204'), true)
})

await test('文件损坏时不抛错：读作空、写能自愈', async () => {
  const dir = path.join(root, 'store-corrupt')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(confirmationFile(dir), 'not-json{{{', 'utf8')
  assert.deepEqual(readConfirmations(dir), [])
  assert.equal(hasConfirmation({ storeDir: dir, project: 'p', scopeKey: 'p' }), false)
  recordConfirmation({ storeDir: dir, project: 'p', scopeKey: 'p', text: '继续', at: Date.now() })
  assert.equal(hasConfirmation({ storeDir: dir, project: 'p', scopeKey: 'p' }), true)
})

await test('缺 project/scopeKey 不写入；scopeKeyForProject 去空白', async () => {
  const dir = path.join(root, 'store-empty')
  assert.equal(recordConfirmation({ storeDir: dir, project: '', scopeKey: 'x', text: '继续' }), undefined)
  assert.equal(recordConfirmation({ storeDir: dir, project: 'x', scopeKey: '  ', text: '继续' }), undefined)
  assert.equal(fs.existsSync(confirmationFile(dir)), false)
  assert.equal(scopeKeyForProject('  proj  '), 'proj')
  assert.equal(scopeKeyForProject(undefined), '')
})

// ---------- 接线 ----------
await test('index.js 导入 confirmations 并受 confirmationGate 开关控制', async () => {
  assert.match(indexSource, /from '\.\/confirmations\.js'/)
  for (const name of ['hasConfirmation', 'hasPlanSummary', 'isConfirmingText', 'recordConfirmation', 'scopeKeyForProject']) {
    assert.ok(indexSource.includes(name), `缺少 ${name}`)
  }
  assert.ok(indexSource.includes("config.confirmationGate === false"), '缺少 confirmationGate 开关')
  assert.ok(indexSource.includes("'project-docs: confirmation observe'"), '缺少确认观察 effect')
})

await test('确认记录只来自 agent/pre-step 的用户消息事件（LLM 无法伪造）', async () => {
  const occurrences = indexSource.split('recordConfirmation(').length - 1
  assert.equal(occurrences, 1, 'recordConfirmation 只应有一个调用点')
  const start = indexSource.indexOf('const confirmationGate')
  const end = indexSource.indexOf("'project-docs: confirmation observe'")
  assert.ok(start > 0 && end > start, '找不到确认观察块')
  const block = indexSource.slice(start, end)
  assert.ok(block.includes("onHost('agent/pre-step'") || block.includes("ctx.on('agent/pre-step'"), '观察点必须是 agent/pre-step')
  assert.ok(block.includes('recordConfirmation({'), '确认记录必须在观察块内写入')
  assert.ok(block.includes('isConfirmingText(text)'), '必须过短确认判定')
  assert.ok(block.includes('hasPlanSummary('), '必须过方案摘要判定')
  // 没有任何工具 schema / action 暴露确认写入入口。
  const schemaBlock = indexSource.slice(indexSource.indexOf('inputSchema'))
  assert.equal(schemaBlock.includes('recordConfirmation'), false, '工具 schema 不应暴露确认写入')
})

await test('plan gate 命中用户确认时放行并提示「已确认，范围复用」', async () => {
  const planBlock = indexSource.slice(indexSource.indexOf("safeGuard('plan gate'"), indexSource.indexOf("'project-docs: plan gate'"))
  assert.ok(planBlock.includes('confirmedFor(agent.id, confirmedProject)'), 'plan gate 未接 confirmedFor')
  assert.ok(planBlock.includes("kind: 'confirm'"), 'plan gate 未走 noteGate')
  assert.ok(planBlock.includes('已确认，范围复用'), 'plan gate 缺少复用提示')
})

await test('claim guard 只在 prompt 分支复用确认；block/hard 仍硬拦', async () => {
  const claimBlock = indexSource.slice(indexSource.indexOf("safeGuard('claim guard'"), indexSource.indexOf("'project-docs: claim guard'"))
  assert.ok(claimBlock.includes('confirmedFor(agent.id, projectId)'), 'claim guard 未接 confirmedFor')
  assert.ok(claimBlock.includes('已确认，范围复用'), 'claim guard 缺少复用提示')
  // 复用必须发生在 prompt 分支内、block 与 hard 拦截之前没有放行。
  const promptAt = claimBlock.indexOf("if (verdict === 'prompt')")
  const confirmAt = claimBlock.indexOf('confirmedFor(agent.id, projectId)')
  assert.ok(promptAt >= 0 && confirmAt > promptAt, '确认复用必须在 prompt 分支内')
  assert.ok(claimBlock.indexOf("if (risk.level === 'hard')") < confirmAt, 'hard 拦截必须早于确认复用')
  // prompt 与 block 是 claimDecision 的互斥返回值：复用只在 prompt 分支内，
  // 走到 block 分支时永远不会经过确认放行。
  assert.ok(claimBlock.includes("if (verdict === 'block') return blockMessage(projectId, claims)"), '他人认领拦截必须保留')
})

await fsp.rm(root, { recursive: true, force: true })

console.log('')
if (failed > 0) {
  console.log(`${passed} passed, ${failed} failed`)
  for (const failure of failures) console.log(`- ${failure.name}: ${failure.error && failure.error.stack}`)
  process.exitCode = 1
} else {
  console.log(`${passed} passed, 0 failed`)
}
