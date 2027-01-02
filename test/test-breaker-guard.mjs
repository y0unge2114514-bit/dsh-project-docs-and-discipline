/**
 * Tests for the breaker guard's recovery text and scoping (0.8.0 4.2).
 *
 * 0.7.0 的 Trace Mode 只告诉 agent「你被锁了」，不告诉它「哪个目标、哪条规则、
 * 下一步点哪里」。这里锁死三件事：
 * 1) 报错文本必须含 规则 ID / 触发事件 / 目标 / 可执行恢复；
 * 2) 分桶是「agent + 目标」：A 目标触发不锁死 B 目标；
 * 3) index.js 的 guard / 观察者确实把 scopeKey 传给了 breakerOf / noteFailure。
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  breakerKey,
  emptyState,
  formatTrigger,
  isWriteBlocked,
  recordFailure,
  traceModeMessage,
  traceModeReminder,
  triggerId,
} from '../lib/circuit-breaker.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const indexSource = fs.readFileSync(path.join(here, '..', 'lib', 'index.js'), 'utf8')

let passed = 0
let failed = 0
const failures = []

function test(name, fn) {
  try {
    fn()
    passed += 1
    console.log(`  ok  ${name}`)
  } catch (error) {
    failed += 1
    failures.push({ name, error })
    console.log(`FAIL  ${name}`)
    console.log(`      ${error.message.split('\n')[0]}`)
  }
}

function trippedState(target = 'lib/x.js', source = 'command') {
  let state = emptyState()
  state = recordFailure(state, {
    fingerprint: 'ETIMEDOUT 10.0.0.1:443',
    at: '2026-12-17T00:00:00.000Z',
    source,
    target,
  }).state
  state = recordFailure(state, {
    fingerprint: 'ETIMEDOUT 10.0.0.1:443',
    at: '2026-12-17T00:00:05.000Z',
    source,
    target,
  }).state
  return state
}

console.log('breaker guard / recovery')

test('恢复文本含 规则 ID / 触发事件 / 目标 / 恢复步骤', () => {
  const state = trippedState('lib/x.js', 'command')
  const message = traceModeMessage(state.tripped, [])
  assert.match(message, /规则 ID：G-CIRCUIT/)
  assert.match(message, /触发事件：/)
  assert.match(message, /目标：lib\/x\.js/)
  assert.match(message, /可执行恢复/)
  assert.match(message, /trace_report/)
  assert.match(message, /trigger_id/)
  assert.match(message, /只读诊断不受影响/)
})

test('traceModeReminder 也带规则与触发事件，不再只说「你被锁了」', () => {
  const state = trippedState('lib/x.js')
  const reminder = traceModeReminder(state.tripped)
  assert.match(reminder, /G-CIRCUIT/)
  assert.match(reminder, /触发事件/)
  assert.match(reminder, /lib\/x\.js/)
})

test('分桶：A 目标触发不锁死 B 目标', () => {
  const a = trippedState('lib/a.js')
  const b = emptyState()
  assert.equal(isWriteBlocked(a), true)
  assert.equal(isWriteBlocked(b), false)
  // 两个目标对应两个不同的持久化 key
  assert.notEqual(breakerKey('agent-1', 'file:lib/a.js'), breakerKey('agent-1', 'file:lib/b.js'))
  // 全局桶（用户负面反馈）单独存在
  assert.notEqual(breakerKey('agent-1', 'file:lib/a.js'), breakerKey('agent-1', ''))
})

test('formatTrigger 在 tripped 缺字段时不崩', () => {
  const legacy = { fingerprint: 'x', count: 2, at: '2026-12-17T00:00:00.000Z' }
  const text = formatTrigger({ tripped: legacy })
  assert.match(text, /触发事件/)
  assert.match(text, /未指定目标/)
  assert.equal(triggerId({ tripped: legacy }), 'x@2026-12-17T00:00:00.000Z')
})

test('index.js: guard 与观察者都把 scopeKey 传给 breakerOf / noteFailure', () => {
  assert.match(indexSource, /failureScopeOf\(/)
  assert.match(indexSource, /breakerOf\(agent\.id,\s*scopeKey\)/)
  assert.match(indexSource, /breakerOf\(agentId,\s*scopeKey\)/)
  assert.match(indexSource, /noteFailure\(agent\.id,\s*resultText\(result\),\s*'command',\s*toolFailed\(result\),\s*\{/)
  assert.match(indexSource, /isSoftFailure\(/)
})

test('scopedBreaker: false 时 scopeKey 强制为空（全局桶），开关真的被读取', () => {
  assert.match(indexSource, /scopedBreaker/)
  assert.match(indexSource, /scopedBreaker === false/)
})

test('index.js: 系统提示会列出该 agent 所有被触发的桶', () => {
  assert.match(indexSource, /breakerEntriesOf\(agentId\)/)
})

test('index.js: trace_report 恢复只改精确匹配的目标桶', () => {
  assert.match(indexSource, /const candidates = tripped\.filter\(\(entry\) => triggerIdOf\(entry\.state\) === triggerId\)/)
  assert.match(indexSource, /targetEntry = candidates\.find\(\(entry\) => breakerScopeMatches\(entry, requestedTarget\)\)/)
  assert.match(indexSource, /persistBreaker\(agentId, targetEntry\.scopeKey\)/)
  assert.doesNotMatch(indexSource, /for \(const entry of candidates\)\s*\{\s*entry\.state = result\.state/)
})

console.log(`\n${passed} passed, ${failed} failed`)
if (failures.length > 0) {
  console.log('\n失败详情：')
  for (const { name, error } of failures) {
    console.log(`\n${name}\n${error.message}`)
  }
}
process.exit(failed > 0 ? 1 : 0)
