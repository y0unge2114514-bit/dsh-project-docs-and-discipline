/**
 * grill 门禁：首次写产品代码前，必须先问人类 1–3 个「需要人决定」的问题，
 * 把答案落成项目文档 SCOPE.md，再动手。目的是阻止模型凭幻觉自行扩张工作量。
 *
 * 只测纯模块与聚合层（behaviour-guards），不碰 DSH 运行时。
 */
import assert from 'node:assert/strict'

import {
  SCOPE_DOC_NAME,
  buildScopeContract,
  grillMessage,
  grillVerdict,
  initialGrill,
  isScopeDocName,
  normalizeGrillConfig,
  noteScopeConfirmed,
} from '../lib/grill.js'
import {
  guardToolCall,
  initialBehaviourState,
  normalizeBehaviourConfig,
  observeToolResult,
} from '../lib/behaviour-guards.js'

let passed = 0
let failed = 0

function ok(name, fn) {
  try {
    fn()
    passed += 1
    console.log(`ok - ${name}`)
  } catch (error) {
    failed += 1
    console.log(`not ok - ${name}: ${error.message}`)
  }
}

ok('initialGrill: 未确认', () => {
  const state = initialGrill()
  assert.equal(state.confirmed, false)
  assert.deepEqual(state.askedAt, [])
})

ok('isScopeDocName: 大小写与扩展名不敏感', () => {
  assert.equal(isScopeDocName(SCOPE_DOC_NAME), true)
  assert.equal(isScopeDocName('scope.md'), true)
  assert.equal(isScopeDocName('SCOPE'), true)
  assert.equal(isScopeDocName('  Scope.MD '), true)
  assert.equal(isScopeDocName('PROJECT.md'), false)
  assert.equal(isScopeDocName(''), false)
})

ok('grillVerdict: 未确认 + 写产品代码 → 拦', () => {
  const verdict = grillVerdict({ enabled: true, state: initialGrill(), mutating: true })
  assert.equal(verdict.block, true)
  assert.match(verdict.message, /SCOPE\.md/)
})

ok('grillVerdict: 已确认 → 放', () => {
  const confirmed = noteScopeConfirmed(initialGrill(), { docName: 'SCOPE.md', failed: false })
  assert.equal(confirmed.confirmed, true)
  const verdict = grillVerdict({ enabled: true, state: confirmed, mutating: true })
  assert.equal(verdict.block, false)
})

ok('grillVerdict: 非写工具 / 关闭开关 → 放', () => {
  assert.equal(grillVerdict({ enabled: true, state: initialGrill(), mutating: false }).block, false)
  assert.equal(grillVerdict({ enabled: false, state: initialGrill(), mutating: true }).block, false)
})

ok('noteScopeConfirmed: 失败的写入不算确认；别的文档不算', () => {
  const failedWrite = noteScopeConfirmed(initialGrill(), { docName: 'SCOPE.md', failed: true })
  assert.equal(failedWrite.confirmed, false)
  const otherDoc = noteScopeConfirmed(initialGrill(), { docName: 'PROJECT.md', failed: false })
  assert.equal(otherDoc.confirmed, false)
})

ok('grillMessage: 要求问决策题、给推荐答案、写进 SCOPE.md', () => {
  const message = grillMessage()
  assert.match(message, /ask_user_question/)
  assert.match(message, /SCOPE\.md/)
  // 预防幻觉扩工作量必须落在文案里，否则模型只会把它当成一次「填表」。
  assert.match(message, /推荐/)
  assert.match(message, /明确不做/)
})

ok('buildScopeContract: 四段齐全且带确认行', () => {
  const text = buildScopeContract({
    project: 'demo',
    request: '给图片生成加参数',
    answers: [{ title: '范围', question: '只改数量吗？', answer: '只改数量，别碰样式' }],
    now: '2026-12-12T10:00:00Z',
  })
  assert.match(text, /# SCOPE/)
  assert.match(text, /本轮目标/)
  assert.match(text, /明确不做/)
  assert.match(text, /验收标准/)
  assert.match(text, /决策记录/)
  assert.match(text, /2026-12-12T10:00:00Z/)
})

ok('normalizeGrillConfig: 默认开，grillGate:false 关', () => {
  assert.equal(normalizeGrillConfig({}).enabled, true)
  assert.equal(normalizeGrillConfig({ grillGate: false }).enabled, false)
})

ok('behaviour-guards: 聚合层带 grill 状态与开关', () => {
  const state = initialBehaviourState()
  assert.equal(typeof state.grill, 'object')
  assert.equal(normalizeBehaviourConfig({}).grill.enabled, true)
})

ok('behaviour-guards: 未确认时拦 write，确认后放行', () => {
  const state = initialBehaviourState()
  const blocked = guardToolCall({ state, toolName: 'write', args: { path: 'a.js' }, config: {} })
  assert.equal(typeof blocked.block, 'string')
  assert.match(blocked.block, /SCOPE\.md/)

  const afterDoc = observeToolResult({
    state,
    toolName: 'project_docs_write',
    args: { action: 'write_doc', doc_name: 'SCOPE.md' },
    failed: false,
  })
  const allowed = guardToolCall({ state: afterDoc, toolName: 'write', args: { path: 'a.js' }, config: {} })
  assert.equal(allowed.block, undefined)
})

ok('behaviour-guards: grillGate:false 整条关掉', () => {
  const state = initialBehaviourState()
  const result = guardToolCall({ state, toolName: 'write', args: { path: 'a.js' }, config: { grillGate: false } })
  assert.equal(result.block, undefined)
})

console.log(`\n${passed} passed, ${failed} failed`)
process.exitCode = failed === 0 ? 0 : 1
