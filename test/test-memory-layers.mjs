/**
 * L1/L3/L4 记忆闭环单元测试。
 * 覆盖追加账本、supersede 链、召回排序、状态卡预算与压缩观测。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { factsFile, memorySummary, readFacts, recallFacts, rememberFact } from '../lib/memory-ledger.js'
import { lastUserHint, renderStateCard, stateCardDigest } from '../lib/context-card.js'
import { recallMemory, recallRefHints } from '../lib/memory-recall.js'
import {
  appendCompactionEvent,
  compactionRecord,
  readCompactionSummary,
  compactionLogPath,
  readCompactionEvents,
  summarizeCompactionEvents,
} from '../lib/memory-observer.js'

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

async function tempStore() {
  return fs.mkdtemp(path.join(os.tmpdir(), 'dsh-memory-'))
}

console.log('test-memory-layers.mjs')

await test('账本缓存隔离调用方修改，外部替换或删除立即失效', async () => {
  const dir = await tempStore()
  const open = fs.open
  try {
    await rememberFact(dir, 'demo', { text: 'old', sourceRefs: ['one'] })
    const file = factsFile(dir, 'demo')
    const first = await readFacts(dir, 'demo')
    first[0].sourceRefs.push('mutated')
    let opens = 0
    fs.open = (...args) => { opens++; return open(...args) }
    assert.deepEqual((await readFacts(dir, 'demo'))[0].sourceRefs, ['one'])
    assert.equal(opens, 0)
    await fs.writeFile(file + '.next', JSON.stringify({ id: 'new', text: 'updated' }))
    await fs.rename(file + '.next', file)
    assert.equal((await readFacts(dir, 'demo'))[0].text, 'updated')
    await fs.unlink(file)
    assert.deepEqual(await readFacts(dir, 'demo'), [])
  } finally {
    fs.open = open
    await fs.rm(dir, { recursive: true, force: true })
  }
})

await test('万行压缩日志流式计数与全量一致，坏行跳过且追加可见', async () => {
  const dir = await tempStore()
  try {
    const file = compactionLogPath(dir)
    const line = JSON.stringify({ event: 'compaction/end', at: 'demo', source: '测试' })
    await fs.writeFile(file, (line + '\n').repeat(10000) + '{bad\n')
    const expected = summarizeCompactionEvents(await readCompactionEvents(dir))
    assert.deepEqual(await readCompactionSummary(dir), expected)
    await appendCompactionEvent(dir, 'compaction/start', {})
    assert.equal((await readCompactionSummary(dir)).total, 10001)
    await fs.truncate(file)
    assert.deepEqual(await readCompactionSummary(dir), summarizeCompactionEvents([]))
  } finally { await fs.rm(dir, { recursive: true, force: true }) }
})

await test('rememberFact 追加写入，readFacts 读出 active 事实', async () => {
  const storeDir = await tempStore()
  const result = await rememberFact(storeDir, 'demo', {
    kind: 'constraint',
    text: '不得删除用户未跟踪文件',
    sourceRefs: ['m00001', 'docs/COLLAB.md'],
  })
  assert.equal(result.created, true)
  const facts = await readFacts(storeDir, 'demo')
  assert.equal(facts.length, 1)
  assert.equal(facts[0].status, 'active')
  assert.equal(facts[0].kind, 'constraint')
  assert.deepEqual(facts[0].sourceRefs, ['m00001', 'docs/COLLAB.md'])
})

await test('相同 active 事实不重复追加', async () => {
  const storeDir = await tempStore()
  const first = await rememberFact(storeDir, 'demo', { text: '使用 Node 20', kind: 'fact' })
  const second = await rememberFact(storeDir, 'demo', { text: '使用 Node 20', kind: 'fact' })
  assert.equal(first.created, true)
  assert.equal(second.created, false)
  assert.equal(second.reason, 'duplicate')
  assert.equal((await readFacts(storeDir, 'demo')).length, 1)
})

await test('supersedes 链：A<-B<-C 时只有 C 有效，A/B 保留可追溯', async () => {
  const storeDir = await tempStore()
  const a = await rememberFact(storeDir, 'demo', { text: '端口 8080', kind: 'fact' })
  const b = await rememberFact(storeDir, 'demo', { text: '端口 9090', kind: 'fact', supersedes: a.fact.id })
  const c = await rememberFact(storeDir, 'demo', { text: '端口 10086', kind: 'fact', supersedes: b.fact.id })
  const facts = await readFacts(storeDir, 'demo')
  const byId = new Map(facts.map((fact) => [fact.id, fact]))
  assert.equal(byId.get(a.fact.id).status, 'superseded')
  assert.equal(byId.get(b.fact.id).status, 'superseded')
  assert.equal(byId.get(c.fact.id).status, 'active')
  assert.equal(byId.get(a.fact.id).supersededBy, b.fact.id)
})

await test('supersedes 指向不存在的事实会报错', async () => {
  const storeDir = await tempStore()
  await assert.rejects(() => rememberFact(storeDir, 'demo', { text: 'x', supersedes: 'mem-nope' }), /找不到/)
})

await test('recall 返回值是无损 JSON（active 事实的 supersededBy 为 null 而非 undefined）', async () => {
  const storeDir = await tempStore()
  await rememberFact(storeDir, 'demo', { text: '端口 8080', kind: 'fact' })
  const result = await recallMemory(storeDir, 'demo', { query: '端口' })
  assert.equal(result.facts.length, 1)
  assert.equal(result.facts[0].supersededBy, null)
  assert.deepEqual(JSON.parse(JSON.stringify(result)), result)
})

await test('recallFacts 按查询与 kind 排序，默认排除 superseded', async () => {
  const storeDir = await tempStore()
  await rememberFact(storeDir, 'demo', { text: '构建命令是 npm test', kind: 'fact' })
  await rememberFact(storeDir, 'demo', { text: '构建命令必须使用 pnpm build', kind: 'constraint' })
  const old = await rememberFact(storeDir, 'demo', { text: '旧构建命令是 make', kind: 'fact' })
  await rememberFact(storeDir, 'demo', { text: '新的构建命令是 pnpm build', kind: 'fact', supersedes: old.fact.id })
  const result = await recallFacts(storeDir, 'demo', { query: '构建命令' })
  assert.equal(result.total, 4)
  assert.equal(result.active, 3)
  assert.equal(result.superseded, 1)
  assert.equal(result.facts[0].kind, 'constraint')
  assert.ok(result.facts.every((fact) => fact.status === 'active'))
  const onlyConstraints = await recallFacts(storeDir, 'demo', { query: '构建', kind: 'constraint' })
  assert.equal(onlyConstraints.facts.length, 1)
  const withOld = await recallFacts(storeDir, 'demo', { query: '旧构建', includeSuperseded: true })
  assert.ok(withOld.facts.some((fact) => fact.status === 'superseded'))
})

await test('renderStateCard 只展示有效事实并受 maxChars 约束', async () => {
  const storeDir = await tempStore()
  await rememberFact(storeDir, 'demo', { text: '不要改用户未跟踪文件', kind: 'constraint' })
  const old = await rememberFact(storeDir, 'demo', { text: '旧结论：用 8080 端口', kind: 'fact' })
  await rememberFact(storeDir, 'demo', { text: '新结论：用 9090 端口', kind: 'fact', supersedes: old.fact.id })
  const facts = await readFacts(storeDir, 'demo')
  const card = renderStateCard({ projectId: 'demo', facts, hints: '端口', maxChars: 320 })
  assert.match(card, /状态卡/)
  assert.match(card, /新结论：用 9090 端口/)
  assert.doesNotMatch(card, /旧结论：用 8080 端口/)
  assert.ok(card.length <= 320)
  assert.equal(stateCardDigest(card).length, 12)
  assert.equal(renderStateCard({ projectId: 'demo', facts: [] }), '')
})

await test('lastUserHint 取最近一条 user 文本', () => {
  const hint = lastUserHint([
    { role: 'assistant', content: 'old' },
    { role: 'user', content: [{ type: 'text', text: '继续研究压缩失忆' }] },
    { role: 'assistant', content: 'working' },
  ])
  assert.equal(hint, '继续研究压缩失忆')
})

await test('recallMemory 返回 note 与旧消息 ref 提示', async () => {
  const storeDir = await tempStore()
  await rememberFact(storeDir, 'demo', { text: '采用五层记忆架构', kind: 'decision', sourceRefs: ['m62575'] })
  const result = await recallMemory(storeDir, 'demo', { query: '五层记忆' })
  assert.equal(result.facts.length, 1)
  assert.match(result.note, /sourceRefs/)
  assert.match(recallRefHints(result.facts), /m62575/)
  const empty = await recallMemory(storeDir, 'demo', { query: '不存在的关键词' })
  assert.match(empty.note, /没有命中/)
})

await test('memorySummary 统计 active/superseded 与 kind', async () => {
  const storeDir = await tempStore()
  const a = await rememberFact(storeDir, 'demo', { text: 'a', kind: 'fact' })
  await rememberFact(storeDir, 'demo', { text: 'b', kind: 'decision', supersedes: a.fact.id })
  const summary = await memorySummary(storeDir, 'demo')
  assert.equal(summary.total, 2)
  assert.equal(summary.active, 1)
  assert.equal(summary.superseded, 1)
  assert.equal(summary.kinds.decision, 1)
})

await test('非法项目 id 被拒绝，避免路径穿越', async () => {
  await assert.rejects(async () => rememberFact(await tempStore(), '../escape', { text: 'x' }), /项目 id/)
})

await test('compactionRecord 提取 shadowedRange 并截断大 payload', () => {
  const record = compactionRecord('compaction/end', {
    compactionId: 'c1',
    shadowedRange: { startSeq: 10, endSeq: 20 },
    shadowedTokenCount: 999,
    summary: 'x'.repeat(900),
  })
  assert.equal(record.compactionId, 'c1')
  assert.deepEqual(record.shadowedRange, { startSeq: 10, endSeq: 20 })
  assert.equal(record.shadowedTokenCount, 999)
  assert.equal(record.payload.summary, '[text 900 chars]')
})

await test('压缩观测追加、读回并标记来源不明的 compaction/end', async () => {
  const storeDir = await tempStore()
  await appendCompactionEvent(storeDir, 'compaction/start', { compactionId: 'c1' })
  await appendCompactionEvent(storeDir, 'compaction/end', { compactionId: 'c1', shadowedTokenCount: 1234 })
  const records = await readCompactionEvents(storeDir)
  assert.equal(records.length, 2)
  const summary = summarizeCompactionEvents(records)
  assert.equal(summary.starts, 1)
  assert.equal(summary.ends, 1)
  assert.equal(summary.unexpectedEnds, 1)
  assert.match(summary.note, /来源不明|没有 sourceCommandId/)
  const expected = summarizeCompactionEvents([
    { event: 'compaction/end', sourceCommandId: 'cmd-1' },
  ])
  assert.equal(expected.unexpectedEnds, 0)
})

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) {
  for (const { name, error } of failures) console.error(`\n${name}\n${error?.stack ?? error}`)
  process.exit(1)
}
