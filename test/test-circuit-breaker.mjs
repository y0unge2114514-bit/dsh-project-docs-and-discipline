/**
 * Tests for lib/circuit-breaker.js (0.8.0 4.2).
 *
 * 两个 0.7.0 的真实缺陷：
 * 1) 断路器按 agent 全局分桶：改 A 文件失败两次，连改 B 文件也被锁死；
 * 2) 参数校验失败（invalid arguments / missing required / 参数错误）也被计数，
 *    两次手滑就把自己关进 Trace Mode。
 * 还有 curl/wget 的只读判定：`curl -X POST`、`curl -o file` 会改远端或写文件，
 * 不能因为命令词是 curl 就放行。
 */
import assert from 'node:assert/strict'
import {
  emptyState,
  failureScopeOf,
  formatTrigger,
  isSoftFailure,
  isWriteBlocked,
  recordFailure,
  traceEvidence,
  traceModeMessage,
  triggerId,
  tryClear,
  breakerKey,
} from '../lib/circuit-breaker.js'
import { isReadOnlyCommand, readOnlyCommandReason } from '../lib/link-policy.js'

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

const SAMPLE = 'Error: connect ETIMEDOUT 10.0.0.1:443 after 30000ms (pid 111)'
const fp = (text) => text

console.log('circuit-breaker.js')

test('isSoftFailure: 参数校验类错误不计入', () => {
  assert.equal(isSoftFailure('invalid arguments: project is required'), true)
  assert.equal(isSoftFailure('missing required parameter: evidence'), true)
  assert.equal(isSoftFailure('参数错误：project 不能为空'), true)
  assert.equal(isSoftFailure('project_docs_write claim_work 失败：认领人（agent） 不能为空'), true)
  assert.equal(isSoftFailure('schema validation failed for input'), true)
  assert.equal(isSoftFailure('unknown action: foo'), true)
})

test('isSoftFailure: 真实运行失败仍要计数', () => {
  assert.equal(isSoftFailure(SAMPLE), false)
  assert.equal(isSoftFailure('Error: ENOENT no such file config.json'), false)
  assert.equal(isSoftFailure('还是黑的，根本没有更新'), false)
})

test('soft 失败不推进计数、不触发断路器', () => {
  let state = emptyState()
  const soft = recordFailure(state, { fingerprint: fp(SAMPLE), at: '2026-12-17T00:00:00.000Z', soft: true })
  state = soft.state
  assert.equal(soft.tripped, false)
  assert.equal(soft.count, 0)
  assert.equal(isWriteBlocked(state), false)
  // 软失败之后，真正的第一次失败只算第 1 次
  const first = recordFailure(state, { fingerprint: fp(SAMPLE), at: '2026-12-17T00:00:01.000Z' })
  assert.equal(first.tripped, false)
  assert.equal(first.count, 1)
})

test('两次相同失败触发，并记录来源与目标', () => {
  let state = emptyState()
  const first = recordFailure(state, {
    fingerprint: fp(SAMPLE),
    at: '2026-12-17T00:00:00.000Z',
    source: 'command',
    target: 'lib/x.js',
  })
  state = first.state
  assert.equal(first.tripped, false)
  const second = recordFailure(state, {
    fingerprint: fp(SAMPLE),
    at: '2026-12-17T00:00:05.000Z',
    source: 'command',
    target: 'lib/x.js',
  })
  state = second.state
  assert.equal(second.tripped, true)
  assert.equal(isWriteBlocked(state), true)
  assert.equal(state.tripped.source, 'command')
  assert.equal(state.tripped.target, 'lib/x.js')
})

test('不同失败不触发（各算各的）', () => {
  let state = emptyState()
  state = recordFailure(state, { fingerprint: fp('Error: 502 Bad Gateway'), at: '2026-12-17T00:00:00.000Z' }).state
  const other = recordFailure(state, { fingerprint: fp('Error: ENOENT no such file config.json'), at: '2026-12-17T00:00:01.000Z' })
  assert.equal(other.tripped, false)
})

test('failureScopeOf: 文件写入按文件路径分桶', () => {
  const scope = failureScopeOf({ toolName: 'edit', args: { file_path: 'lib/x.js' } })
  assert.equal(scope.scopeKey, 'file:lib/x.js')
  assert.equal(scope.target, 'lib/x.js')
  const scope2 = failureScopeOf({ toolName: 'write', args: { path: 'docs/a.md' } })
  assert.equal(scope2.scopeKey, 'file:docs/a.md')
})

test('failureScopeOf: project_docs_write 按 doc / write 分桶', () => {
  assert.equal(
    failureScopeOf({ toolName: 'project_docs_write', args: { action: 'read_doc', project: 'demo', doc_name: 'PROJECT.md' } }).scopeKey,
    'doc:demo/PROJECT.md',
  )
  assert.equal(
    failureScopeOf({ toolName: 'project_docs_write', args: { action: 'verify_deliverable', project: 'demo' } }).scopeKey,
    'write:verify_deliverable',
  )
})

test('failureScopeOf: shell 命令按命令头分桶', () => {
  const scope = failureScopeOf({ toolName: 'pwsh', args: { command: 'node test/test-x.mjs' } })
  assert.equal(scope.scopeKey, 'cmd:node test/test-x.mjs')
  assert.equal(scope.target, 'node test/test-x.mjs')
  assert.equal(failureScopeOf({ toolName: 'pwsh', args: { command: 'npm test' } }).scopeKey, 'cmd:npm test')
  assert.equal(failureScopeOf({ toolName: 'pwsh', args: { command: 'git status' } }).scopeKey, 'cmd:git status')
  assert.equal(failureScopeOf({ toolName: 'read', args: { file_path: 'x.js' } }).scopeKey, '')
})

test('failureScopeOf: fl_bash / run_code 也按命令头分桶，不再落进全局桶', () => {
  assert.equal(failureScopeOf({ toolName: 'fl_bash', args: { command: 'node test/x.mjs' } }).scopeKey, 'cmd:node test/x.mjs')
  assert.equal(failureScopeOf({ toolName: 'run_code', args: { code: 'node test/x.mjs' } }).scopeKey, 'cmd:node test/x.mjs')
  assert.equal(failureScopeOf({ toolName: 'run_code', args: { code: 'npm install' } }).scopeKey, 'cmd:npm install')
  assert.equal(failureScopeOf({ toolName: 'run_code', args: {} }).scopeKey, '')
})

test('breakerKey: 无 scope 时保持 agent 全局，有 scope 时拼接', () => {
  assert.equal(breakerKey('agent-1', ''), 'agent-1')
  assert.equal(breakerKey('agent-1', 'file:lib/x.js'), 'agent-1::file:lib/x.js')
})

test('formatTrigger / triggerId 供 trace_report 关联', () => {
  let state = emptyState()
  state = recordFailure(state, {
    fingerprint: fp(SAMPLE),
    at: '2026-12-17T00:00:00.000Z',
    source: 'command',
    target: 'lib/x.js',
  }).state
  state = recordFailure(state, {
    fingerprint: fp(SAMPLE),
    at: '2026-12-17T00:00:05.000Z',
    source: 'command',
    target: 'lib/x.js',
  }).state
  const trigger = formatTrigger(state)
  assert.match(trigger, /触发事件/)
  assert.match(trigger, /lib\/x\.js/)
  assert.match(trigger, /command/)
  assert.match(trigger, /第 2 次/)
  assert.equal(triggerId(state), `${fp(SAMPLE)}@2026-12-17T00:00:05.000Z`)
  assert.equal(formatTrigger(emptyState()), '')
  assert.equal(triggerId(emptyState()), '')
})

test('traceModeMessage: 含规则 ID / 触发事件 / 目标 / 恢复步骤', () => {
  let state = emptyState()
  state = recordFailure(state, {
    fingerprint: fp(SAMPLE),
    at: '2026-12-17T00:00:00.000Z',
    source: 'command',
    target: 'lib/x.js',
  }).state
  state = recordFailure(state, {
    fingerprint: fp(SAMPLE),
    at: '2026-12-17T00:00:05.000Z',
    source: 'command',
    target: 'lib/x.js',
  }).state
  const message = traceModeMessage(state.tripped, [])
  assert.match(message, /死循环断路器已触发/)
  assert.match(message, /禁止继续写补丁/)
  assert.match(message, /规则 ID/)
  assert.match(message, /G-CIRCUIT/)
  assert.match(message, /触发事件/)
  assert.match(message, /目标/)
  assert.match(message, /恢复/)
  assert.match(message, /trace_report/)
  assert.match(message, /trigger_id/)
})

test('trace_report 用真实 trace 仍可清空', () => {
  let state = emptyState()
  state = recordFailure(state, { fingerprint: fp(SAMPLE), at: '2026-12-17T00:00:00.000Z' }).state
  state = recordFailure(state, { fingerprint: fp(SAMPLE), at: '2026-12-17T00:00:05.000Z' }).state
  // 0.8.2：traceEvidence 只查结构；清桶还要求「文件:行号 → 它做了什么 → 为什么导致当前结果」的因果链
  assert.equal(traceEvidence('lib/x.js:12 读取 config.json').ok, true)
  assert.equal(traceEvidence('lib/x.js:12 读取 config.json → 读到空数组 → 渲染时越界崩溃').ok, true)
  const cleared = tryClear(state, 'lib/x.js:12 读取 config.json → 读到空数组 → 渲染时越界崩溃')
  assert.equal(cleared.cleared, true)
  assert.equal(isWriteBlocked(cleared.state), false)
})

test('拒绝信息逐项给出 trace 证据缺项与可复制修补结构', () => {
  let state = emptyState()
  state = recordFailure(state, { fingerprint: fp(SAMPLE), at: '2026-12-17T00:00:00.000Z' }).state
  state = recordFailure(state, { fingerprint: fp(SAMPLE), at: '2026-12-17T00:00:05.000Z' }).state
  const result = tryClear(state, 'Program.cs:2841 只读取 configs.zip')
  assert.equal(result.cleared, false)
  assert.deepEqual(result.missing, ['失败因果说明'])
  assert.match(result.fix, /Program\.cs:2841/)
  assert.match(result.fix, /→/)
})

console.log('\nreadOnlyCommand: curl / wget 收紧')

test('curl 只读：GET 且不写文件', () => {
  assert.equal(isReadOnlyCommand('curl -s http://127.0.0.1:8080/api/status'), true)
  assert.equal(isReadOnlyCommand('curl -sS -H "Accept: application/json" https://example.com/x'), true)
  assert.equal(isReadOnlyCommand('curl -s -X GET http://127.0.0.1:8080/api'), true)
  assert.equal(isReadOnlyCommand('curl -s -o - http://127.0.0.1:8080/api'), true)
})

test('curl 写方法 / 请求体 / 文件输出判为写', () => {
  assert.equal(isReadOnlyCommand('curl -s -X POST http://127.0.0.1:8080/api'), false)
  assert.equal(isReadOnlyCommand('curl -XPUT http://127.0.0.1:8080/api'), false)
  assert.equal(isReadOnlyCommand('curl -d "a=1" http://127.0.0.1:8080/api'), false)
  assert.equal(isReadOnlyCommand('curl --data-binary @f.bin http://127.0.0.1:8080/api'), false)
  assert.equal(isReadOnlyCommand('curl -F file=@a.txt http://127.0.0.1:8080/api'), false)
  assert.equal(isReadOnlyCommand('curl -o out.txt http://127.0.0.1:8080/api'), false)
  assert.equal(isReadOnlyCommand('curl -O http://127.0.0.1:8080/api'), false)
  assert.match(readOnlyCommandReason('curl -X POST http://x'), /curl/)
})

test('wget 只读与写', () => {
  assert.equal(isReadOnlyCommand('wget -qO- http://127.0.0.1:8080/api'), true)
  assert.equal(isReadOnlyCommand('wget --spider http://127.0.0.1:8080/api'), true)
  assert.equal(isReadOnlyCommand('wget -O out.html http://127.0.0.1:8080/api'), false)
  assert.equal(isReadOnlyCommand('wget --post-data="a=1" http://127.0.0.1:8080/api'), false)
  // 裸 wget 默认把响应保存成文件，不是只读
  assert.equal(isReadOnlyCommand('wget http://127.0.0.1:8080/api'), false)
})

test('其它只读命令保持放行', () => {
  assert.equal(isReadOnlyCommand('Get-Content lib/x.js'), true)
  assert.equal(isReadOnlyCommand('node --check lib/index.js'), true)
  assert.equal(isReadOnlyCommand('git status'), true)
  assert.equal(isReadOnlyCommand('Set-Content out.txt hi'), false)
})

/* -------------------------------------------------------------- 汇总 */

console.log(`\n${passed} passed, ${failed} failed`)
if (failures.length > 0) {
  console.log('\n失败详情：')
  for (const { name, error } of failures) {
    console.log(`\n${name}\n${error.message}`)
  }
}
process.exit(failed > 0 ? 1 : 0)
