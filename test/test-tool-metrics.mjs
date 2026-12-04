// 工具调用度量：先看清「谁占大头、有多少是重复」，再优化。
import assert from 'node:assert/strict'
import {
  deriveTarget,
  initialMetrics,
  metricsLine,
  metricsSummary,
  noteCall,
  noteRepeat,
} from '../lib/tool-metrics.js'

let passed = 0
let failed = 0
const test = async (name, fn) => {
  try {
    await fn()
    passed += 1
    console.log('  ok  ' + name)
  } catch (error) {
    failed += 1
    console.log('  FAIL ' + name)
    console.log('       ' + (error && error.message))
    process.exitCode = 1
  }
}

await test('初始状态是空账本', async () => {
  const state = initialMetrics()
  assert.equal(state.calls, 0)
  assert.equal(state.repeats, 0)
  assert.deepEqual(state.tools, {})
})

await test('一次调用累加次数与返回字节数', async () => {
  let state = initialMetrics()
  state = noteCall(state, { tool: 'read', target: 'a.js', bytes: 1200 })
  assert.equal(state.calls, 1)
  assert.equal(state.tools.read.calls, 1)
  assert.equal(state.tools.read.bytes, 1200)
  assert.equal(state.tools.read.targets['a.js'], 1)
})

await test('同一工具多次调用聚合到一行，目标计数分开记', async () => {
  let state = initialMetrics()
  state = noteCall(state, { tool: 'read', target: 'a.js', bytes: 100 })
  state = noteCall(state, { tool: 'read', target: 'b.js', bytes: 200 })
  state = noteCall(state, { tool: 'read', target: 'a.js', bytes: 100 })
  assert.equal(state.tools.read.calls, 3)
  assert.equal(state.tools.read.bytes, 400)
  assert.equal(state.tools.read.targets['a.js'], 2)
  assert.equal(state.tools.read.targets['b.js'], 1)
})

await test('派生目标：文件、模式、命令、项目各取各的', async () => {
  assert.equal(deriveTarget('read', { file_path: 'x/y.js' }), 'x/y.js')
  assert.equal(deriveTarget('read', { path: 'x/y.js' }), 'x/y.js')
  assert.equal(deriveTarget('grep', { pattern: 'foo' }), 'foo')
  assert.equal(deriveTarget('pwsh', { command: 'npm test' }), 'npm test')
  assert.equal(deriveTarget('project_docs', { project: 'deck', action: 'read_doc' }), 'deck')
  assert.equal(deriveTarget('glob', {}), '')
  assert.equal(deriveTarget('unknown', { x: 1 }), '')
})

await test('重复调用计数', async () => {
  let state = initialMetrics()
  state = noteCall(state, { tool: 'read', target: 'a.js', bytes: 10 })
  state = noteRepeat(state, 'read')
  state = noteRepeat(state, 'read')
  assert.equal(state.repeats, 2)
  assert.equal(state.tools.read.repeats, 2)
  assert.equal(state.calls, 1)
})

await test('汇总按调用次数降序，并给出占比', async () => {
  let state = initialMetrics()
  for (let i = 0; i < 3; i += 1) state = noteCall(state, { tool: 'read', target: 'a.js', bytes: 100 })
  state = noteCall(state, { tool: 'grep', target: 'x', bytes: 50 })
  const summary = metricsSummary(state)
  assert.equal(summary.calls, 4)
  assert.equal(summary.rows[0].tool, 'read')
  assert.equal(summary.rows[0].calls, 3)
  assert.equal(summary.rows[0].share, 75)
  assert.equal(summary.rows[1].tool, 'grep')
  assert.equal(summary.totalBytes, 350)
})

await test('重复率：没有调用时为 0，有重复时按比例算', async () => {
  assert.equal(metricsSummary(initialMetrics()).repeatRate, 0)
  let state = initialMetrics()
  state = noteCall(state, { tool: 'read', target: 'a.js', bytes: 1 })
  state = noteCall(state, { tool: 'read', target: 'a.js', bytes: 1 })
  state = noteRepeat(state, 'read')
  assert.equal(metricsSummary(state).repeatRate, 50)
})

await test('汇总行数可截断', async () => {
  let state = initialMetrics()
  for (const tool of ['a', 'b', 'c', 'd']) state = noteCall(state, { tool, target: '', bytes: 1 })
  assert.equal(metricsSummary(state, { limit: 2 }).rows.length, 2)
})

await test('一行摘要含总数、重复率与占比最高的工具', async () => {
  let state = initialMetrics()
  state = noteCall(state, { tool: 'read', target: 'a.js', bytes: 2048 })
  const line = metricsLine(metricsSummary(state))
  assert.match(line, /read/)
  assert.match(line, /1 次/)
  assert.match(line, /占 100%/)
})

await test('空账本的一行摘要不报错', async () => {
  const line = metricsLine(metricsSummary(initialMetrics()))
  assert.match(line, /还没有工具调用记录/)
})

console.log('\n' + passed + ' passed, ' + failed + ' failed')
if (failed > 0) process.exitCode = 1
