/**
 * lib/behaviour-guards.js 的测试。
 *
 * 走真实聚合契约：normalizeBehaviourConfig / initialBehaviourState /
 * guardToolCall / observeToolResult / guardAssistantText / auditEvidence。
 * 底层九个模块自身的语义由它们各自的测试保证，这里只验证「接线正确」。
 */

import assert from 'node:assert/strict'
import {
  normalizeBehaviourConfig,
  initialBehaviourState,
  guardToolCall,
  observeToolResult,
  guardAssistantText,
  guardDocumentNumbers,
  auditEvidence,
} from '../lib/behaviour-guards.js'
import * as progressBudget from '../lib/progress-budget.js'
import * as attemptBudget from '../lib/attempt-budget.js'
import * as contractFirst from '../lib/contract-first.js'
import * as numberLedger from '../lib/number-ledger.js'

let passed = 0
let failed = 0

async function test(name, fn) {
  try {
    await fn()
    passed += 1
    console.log(`ok - ${name}`)
  } catch (error) {
    failed += 1
    console.error(`not ok - ${name}`)
    console.error(error && error.stack ? error.stack : error)
  }
}

const NINE = ['progress', 'trace', 'attempt', 'wait', 'window', 'evidence', 'contract', 'deliverable', 'numbers']

// ---------- normalizeBehaviourConfig ----------

await test('normalizeBehaviourConfig: 九项齐全、默认全部 enabled', () => {
  const config = normalizeBehaviourConfig({})
  for (const key of NINE) {
    assert.ok(config[key] && typeof config[key] === 'object', `缺少 ${key}`)
    assert.equal(config[key].enabled, true, `${key} 应默认启用`)
  }
  assert.equal(config.deliverable.minFiles, 5, 'deliverable 默认 minFiles=5')
})

await test('normalizeBehaviourConfig: behaviourGuards:false 关掉全部', () => {
  const config = normalizeBehaviourConfig({ behaviourGuards: false })
  for (const key of NINE) {
    assert.equal(config[key].enabled, false, `${key} 应被总开关关掉`)
  }
})

await test('normalizeBehaviourConfig: 单模块开关与 normalize 透传', () => {
  const config = normalizeBehaviourConfig({
    progressBudget: false,
    contractFirst: false,
    deliverableMinFiles: 2,
    numberLedger: false,
  })
  assert.equal(config.progress.enabled, false)
  assert.equal(config.contract.enabled, false)
  assert.equal(config.deliverable.enabled, true)
  assert.equal(config.deliverable.minFiles, 2)
  assert.equal(config.numbers.enabled, false)
  assert.equal(config.attempt.enabled, true, '未关闭的模块保持启用')
})

// ---------- initialBehaviourState ----------

await test('initialBehaviourState: 七个状态键与空值', () => {
  const state = initialBehaviourState()
  for (const key of ['progress', 'trace', 'attempt', 'wait', 'contract', 'deliverable', 'numbers']) {
    assert.ok(key in state, `缺少状态键 ${key}`)
  }
  assert.deepEqual(state.progress, progressBudget.emptyBudget())
  assert.deepEqual(state.attempt, attemptBudget.emptyAttempts())
  assert.deepEqual(state.contract, contractFirst.initialState())
  assert.deepEqual(state.numbers, numberLedger.initialState())
  assert.equal(state.deliverable.files, 0)
  assert.ok(Array.isArray(state.trace.history), 'trace.history 应是数组')
})

// ---------- guardToolCall ----------

await test('guardToolCall: 连续重启无验证时拒绝重启命令', () => {
  let attempt = attemptBudget.emptyAttempts()
  for (let i = 0; i < 3; i += 1) attempt = attemptBudget.noteStep(attempt, 'restart')
  const state = { ...initialBehaviourState(), attempt }
  const result = guardToolCall({ state, toolName: 'pwsh', args: { command: 'npm start' }, config: {} })
  assert.equal(typeof result.block, 'string')
  assert.ok(result.block.includes('尝试预算'), '应返回尝试预算提示')
  assert.equal(result.state, state, '门禁判定不改状态')
})

await test('guardToolCall: 同一文件连改 3 次后拒绝写入', () => {
  let attempt = attemptBudget.emptyAttempts()
  for (let i = 0; i < 3; i += 1) attempt = attemptBudget.noteStep(attempt, 'patch', { file: 'lib/a.js' })
  const state = { ...initialBehaviourState(), attempt }
  const result = guardToolCall({ state, toolName: 'edit', args: { path: 'lib/a.js' }, config: { grillGate: false } })
  assert.equal(typeof result.block, 'string')
  assert.ok(result.block.includes('lib/a.js'))
})

await test('guardToolCall: job_output 长等待被拒', () => {
  const result = guardToolCall({
    state: initialBehaviourState(),
    toolName: 'job_output',
    args: { wait: true, timeout_ms: 60000 },
    config: {},
  })
  assert.equal(typeof result.block, 'string')
  assert.ok(result.block.includes('等待纪律'))
})

await test('guardToolCall: 写入引用账本里没有的列被拒', () => {
  const contract = contractFirst.observeProbe(contractFirst.initialState(), {
    command: 'PRAGMA table_info(usage_records)',
    text: '0|id|INTEGER\n1|workspace_id|TEXT\n2|pages|INTEGER',
  })
  const state = { ...initialBehaviourState(), contract }
  const result = guardToolCall({
    state,
    toolName: 'pwsh',
    args: { command: 'sqlite3 app.db "INSERT INTO usage_records (id, user_id) VALUES (1, 2)"' },
    config: {},
  })
  assert.equal(typeof result.block, 'string')
  assert.ok(result.block.includes('usage_records'))
})

await test('guardToolCall: 正常调用放行', () => {
  const result = guardToolCall({
    state: initialBehaviourState(),
    toolName: 'read',
    args: { file_path: 'lib/index.js' },
    config: {},
  })
  assert.equal(result.block, undefined)
})

await test('guardToolCall: 单模块开关关闭后不再拦截', () => {
  const result = guardToolCall({
    state: initialBehaviourState(),
    toolName: 'job_output',
    args: { wait: true, timeout_ms: 60000 },
    config: { waitPolicy: false },
  })
  assert.equal(result.block, undefined)
})

await test('guardToolCall: behaviourGuards:false 时全部放行', () => {
  let attempt = attemptBudget.emptyAttempts()
  for (let i = 0; i < 3; i += 1) attempt = attemptBudget.noteStep(attempt, 'restart')
  const state = { ...initialBehaviourState(), attempt }
  const result = guardToolCall({ state, toolName: 'pwsh', args: { command: 'npm start' }, config: { behaviourGuards: false } })
  assert.equal(result.block, undefined)
})

// ---------- observeToolResult ----------

await test('observeToolResult: 测试真通过会解除阻塞并记一次验证', () => {
  let progress = initialBehaviourState().progress
  for (let i = 0; i < 6; i += 1) progress = progressBudget.noteCall(progress, 'failure', '').state
  assert.equal(progress.blocked, true, '前置：应已阻塞')
  const state = { ...initialBehaviourState(), progress }
  const next = observeToolResult({
    state,
    toolName: 'pwsh',
    args: { command: 'node test/test-x.mjs' },
    text: '12 passed, 0 failed',
    failed: false,
  })
  assert.equal(next.progress.blocked, false)
  assert.equal(next.progress.window.length, 0)
  assert.equal(next.attempt.verified, 1, 'passingTest 应记一次 verify')
})

await test('observeToolResult: 记录交付物写入与数字实测', () => {
  const writeNext = observeToolResult({
    state: initialBehaviourState(),
    toolName: 'write',
    args: { path: 'report.html' },
    text: 'ok',
    failed: false,
  })
  assert.equal(writeNext.deliverable.files, 1)
  assert.equal(writeNext.deliverable.reportFiles, 1)

  const numNext = observeToolResult({
    state: initialBehaviourState(),
    toolName: 'pwsh',
    args: { command: 'wc -l report' },
    text: '共 357 页',
    failed: false,
  })
  assert.equal(numNext.numbers.seen['页'].value, 357)
})

await test('observeToolResult: 探测输出记进 schema 账本', () => {
  const next = observeToolResult({
    state: initialBehaviourState(),
    toolName: 'pwsh',
    args: { command: 'PRAGMA table_info(users)' },
    text: '0|id|INTEGER\n1|email|TEXT',
    failed: false,
  })
  assert.equal(next.contract.probed, true)
  assert.deepEqual(next.contract.tables.users, ['id', 'email'])
})

// ---------- guardAssistantText ----------

await test('guardAssistantText: 连续无进展要求先复盘', () => {
  let progress = initialBehaviourState().progress
  for (let i = 0; i < 6; i += 1) progress = progressBudget.noteCall(progress, 'failure', '').state
  const state = { ...initialBehaviourState(), progress }
  const result = guardAssistantText({ state, text: '我再改一次 lib/a.js:10 试试', config: {} })
  assert.equal(typeof result.block, 'string')
  assert.ok(result.block.includes('无进展预算'))
  assert.equal(result.block, result.message)
})

await test('guardAssistantText: 同一条复盘的假设重复提交被拒', () => {
  let progress = initialBehaviourState().progress
  for (let i = 0; i < 6; i += 1) progress = progressBudget.noteCall(progress, 'failure', '').state
  const state = { ...initialBehaviourState(), progress }
  const text = '结论是 lib/a.js:10 的缓存没刷新'
  const first = guardAssistantText({ state, text, config: {} })
  const second = guardAssistantText({ state: first.state, text, config: {} })
  assert.ok(second.block.includes('你已经提交过'), '第二次同一假设应被识别为重复')
})

await test('guardToolCall: 含 SW_MAXIMIZE 的 shell 调用被拒', () => {
  const result = guardToolCall({
    state: initialBehaviourState(),
    toolName: 'pwsh',
    args: { command: 'powershell -Command "$h=[Win32]::ShowWindow($w, [SW_MAXIMIZE])"' },
    config: {},
  })
  assert.equal(typeof result.block, 'string')
  assert.ok(result.block.includes('窗口状态'))
})

await test('guardAssistantText: 同样 SW_MAXIMIZE 文字出现在回复里不被拦', () => {
  const result = guardAssistantText({
    state: initialBehaviourState(),
    text: '取证时不要用 SW_MAXIMIZE 去改用户窗口。',
    config: {},
  })
  assert.equal(result.block, undefined)
})

await test('guardAssistantText: 含 window.maximize() 代码块的回复不被拦', () => {
  const text = '示例：\n```js\nwindow.maximize()\n```\n这段只是文档说明。'
  const result = guardAssistantText({ state: initialBehaviourState(), text, config: {} })
  assert.equal(result.block, undefined)
})

await test('guardAssistantText: 数字不一致不再当场拦（改到写文档时拦）', () => {
  const numbers = numberLedger.observeNumbers(numberLedger.initialState(), { text: '共 357 页' })
  const state = { ...initialBehaviourState(), numbers }
  const result = guardAssistantText({ state, text: '报告里写的是 189 页', config: {} })
  assert.equal(result.block, undefined)
})

// ---------- guardDocumentNumbers（前移到工具调用） ----------

await test('guardDocumentNumbers: 写文档时数字与实测不一致被拒', () => {
  const numbers = numberLedger.observeNumbers(numberLedger.initialState(), { text: '共 357 页' })
  const state = { ...initialBehaviourState(), numbers }
  const result = guardDocumentNumbers({ state, text: '# 报告\n\n共写 189 页', config: {} })
  assert.equal(typeof result.block, 'string')
  assert.ok(result.block.includes('189') || result.block.includes('357'))
})

await test('guardDocumentNumbers: 数字一致放行', () => {
  const numbers = numberLedger.observeNumbers(numberLedger.initialState(), { text: '共 357 页' })
  const state = { ...initialBehaviourState(), numbers }
  const result = guardDocumentNumbers({ state, text: '一共 357 页，没有转义。', config: {} })
  assert.equal(result.block, undefined)
})

await test('guardDocumentNumbers: 文档里没有数字也放行', () => {
  const result = guardDocumentNumbers({ state: initialBehaviourState(), text: '先写背景，再写结论。', config: {} })
  assert.equal(result.block, undefined)
})

await test('guardDocumentNumbers: behaviourGuards 关掉后放行', () => {
  const numbers = numberLedger.observeNumbers(numberLedger.initialState(), { text: '共 357 页' })
  const state = { ...initialBehaviourState(), numbers }
  const result = guardDocumentNumbers({ state, text: '共写 189 页', config: { behaviourGuards: false } })
  assert.equal(result.block, undefined)
})

await test('guardAssistantText: 正常文本放行', () => {
  const result = guardAssistantText({ state: initialBehaviourState(), text: '任务已经完成，测试全绿。', config: {} })
  assert.equal(result.block, undefined)
  assert.equal(result.message, undefined)
})

// ---------- auditEvidence ----------

await test('auditEvidence: 有机器观测撑腰的维度通过', async () => {
  const result = await auditEvidence({
    checks: [{ kind: 'file', path: '/tmp/x.txt', dimension: 'file' }],
    deps: {
      statFile: async () => ({ size: 123, mtimeMs: 1 }),
      hashFile: async () => 'abc123',
    },
    dimensionText: ['file'],
  })
  assert.deepEqual(result.missing, [])
  assert.equal(result.dimensions.file.passed, 1)
  assert.ok(result.report.includes('/tmp/x.txt'))
  assert.equal(result.message, '')
})

await test('auditEvidence: 维度缺观测时给出缺失说明', async () => {
  const result = await auditEvidence({
    checks: [{ kind: 'http', url: 'http://127.0.0.1:1/x', dimension: 'request' }],
    deps: { request: async () => ({ status: 500, bytes: 0, headers: {} }) },
    dimensionText: ['request'],
  })
  assert.deepEqual(result.missing, ['request'])
  assert.ok(result.message.includes('机器取证未通过'))
})

await test('auditEvidence: checks 本身有问题会被指出', async () => {
  const result = await auditEvidence({ checks: [{ kind: 'file' }], deps: {} })
  assert.ok(result.message.includes('checks 本身有问题'))
})

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exit(1)
