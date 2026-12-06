/**
 * 《dsh-project-docs 改进建议》七条改动的回归测试。
 *
 * 每一条都对应一个真实浪费：被门禁拦住却拿不到证据、猜字段名浪费四次调用、
 * 把 `2>&1` 当成写文件、同一文件另一段被当成重复读。
 */

import assert from 'node:assert/strict'

import { countableFingerprint, isReadOnlyCommand, readOnlyCommandReason } from '../lib/link-policy.js'
import { emptyState, recordFailure, traceEvidence, tryClear } from '../lib/circuit-breaker.js'
import { elapsedDecision, timeoutDecision } from '../lib/timeout-policy.js'
import { questionPlan } from '../lib/project-binding.js'
import { BINDING_NONE } from '../lib/project-binding.js'
import {
  decideRepeatRead,
  initialRepeatState,
  normalizeRepeatConfig,
  observeRepeatResult,
} from '../lib/repeat-read.js'

let passed = 0
let failed = 0

async function test(name, fn) {
  try {
    await fn()
    passed += 1
    console.log(`ok ${name}`)
  } catch (error) {
    failed += 1
    console.log(`FAIL ${name}`)
    console.log(`  ${error && error.message ? error.message : error}`)
  }
}

// ---------------------------------------------------------------- 第 2a 条
await test('2>&1 是文件描述符合并，不算写重定向', () => {
  assert.equal(isReadOnlyCommand('Get-ChildItem -Recurse | Select-String error 2>&1'), true)
  assert.equal(readOnlyCommandReason('tasklist /FI "IMAGENAME eq app.exe" 2>&1'), '')
  assert.equal(isReadOnlyCommand('type app.log >&1'), true)
})

await test('真正的重定向仍然拦下：>、>>、2>', () => {
  assert.notEqual(readOnlyCommandReason('Get-Content app.log > out.txt'), '')
  assert.notEqual(readOnlyCommandReason('echo hi >> app.log'), '')
  assert.notEqual(readOnlyCommandReason('run.exe 2> err.log'), '')
})

await test('重定向判定不受 fd 合并影响，混用时仍拦', () => {
  assert.notEqual(readOnlyCommandReason('run.exe 2>&1 > out.txt'), '')
  assert.notEqual(readOnlyCommandReason('run.exe 2>&1 >> out.txt'), '')
})

// ---------------------------------------------------------------- 第 2b 条
await test('按命令词匹配，不再按前缀：Copy-Item 只作为命令词时才拦', () => {
  // 段首是读取命令，后面只是字符串参数，不该被判为写。
  assert.equal(readOnlyCommandReason('Select-String -Pattern "Copy-Item" app.log'), '')
  assert.equal(readOnlyCommandReason('Get-Content -Path "New-Item.txt"'), '')
  // 真正的写命令，即使不在第一段也要拦。
  assert.notEqual(readOnlyCommandReason('Get-Date; New-Item -ItemType Directory out'), '')
})

await test('双词条目仍能匹配（git add / docker run）', () => {
  assert.notEqual(readOnlyCommandReason('git add .'), '')
  assert.notEqual(readOnlyCommandReason('docker run --rm image'), '')
  assert.equal(readOnlyCommandReason('git log --oneline'), '')
})

// ---------------------------------------------------------------- 第 3 条
await test('Trace Mode 接受「门禁误判」证据：规则层问题不是源码 bug', () => {
  const text = [
    '这次失败不是源码 bug，是门禁误判：lib/link-policy.js:257 的 hasRedirection',
    '把 2>&1 当成写重定向，规则命中与命令真实意图不符。',
    '反证：同一条命令去掉 2>&1 后可以正常执行。',
  ].join('\n')
  const evidence = traceEvidence(text)
  assert.equal(evidence.ok, true)
  assert.ok(evidence.markers.some((label) => /误判/.test(label)))
})

await test('Trace Mode 拒绝时回传可复核的信息，而不是只丢一个 false', () => {
  const state = recordFailure(emptyState(), { fingerprint: 'boom', at: '2026-12-06T00:00:00.000Z' }).state
  const tripped = recordFailure(state, { fingerprint: 'boom', at: '2026-12-06T00:00:01.000Z' }).state
  const result = tryClear(tripped, '我改了一下代码，应该好了')
  assert.equal(result.cleared, false)
  assert.ok(Array.isArray(result.markers), '被拒时也要给出标记数组，让调用方能说明「已识别到什么」')
  assert.ok(typeof result.rejected === 'string' && result.rejected.includes('改了一下代码'), '把被拒的原文前 200 字回传，agent 才知道差在哪')
})

// ---------------------------------------------------------------- 第 4 条
await test('fingerprint 只在真失败时计入：探测输出的 not found 不算', () => {
  // 工具成功返回、文本里只是碰巧有 not found —— 这是探测输出，不是失败。
  assert.equal(countableFingerprint({ text: 'probe --help: option not found', failed: false }), '')
  assert.notEqual(countableFingerprint({ text: 'Error: cannot open app.asar', failed: true }), '')
  assert.equal(countableFingerprint({ text: '', failed: true }), '')
})

// ---------------------------------------------------------------- 第 5 条
await test('没声明超时的调用放行，超限的仍拦', () => {
  assert.equal(timeoutDecision({ requested: undefined, limit: 120000 }), 'allow')
  assert.equal(timeoutDecision({ requested: { ms: 600000, key: 'timeoutMs' }, limit: 120000 }), 'warn')
})

await test('上一次调用实际耗时超 30 秒后，下一条前台命令要求转后台', () => {
  assert.equal(elapsedDecision({ elapsedMs: 45000 }), 'background')
  assert.equal(elapsedDecision({ elapsedMs: 3000 }), 'allow')
  assert.equal(elapsedDecision({ elapsedMs: 45000, alreadyBackground: true }), 'allow')
  assert.equal(elapsedDecision({ elapsedMs: 45000, isShell: false }), 'allow')
})

// ---------------------------------------------------------------- 第 6 条
await test('none 选项文案说清「绑定到占位项目」，不再说「不建文档」', () => {
  const verdict = {
    state: 'ask',
    reason: 'siblings',
    candidates: [{ id: 'deck', title: '演示项目', root: 'D:\\work\\a' }],
    overview: [],
  }
  const plan = questionPlan(verdict)
  const labels = plan.options.map((option) => option.label).join(' | ')
  assert.ok(labels.includes('不会绑定具体项目') || labels.includes('不绑定具体项目'), `文案没改：${labels}`)
  assert.ok(labels.includes(BINDING_NONE), `要写出实际绑定值 ${BINDING_NONE}：${labels}`)
})

// ---------------------------------------------------------------- 第 7 条
await test('同一文件读不同区间不算重复读', () => {
  const config = normalizeRepeatConfig({})
  let state = initialRepeatState()
  state = observeRepeatResult(state, { tool: 'read', args: { file_path: 'src/app.js' }, text: 'aaa' })
  const first = decideRepeatRead(state, { tool: 'read', args: { file_path: 'src/app.js', offset: 1, limit: 200 }, config })
  assert.equal(first.block, false, '另一个区间是新的信息')
  const second = decideRepeatRead(state, { tool: 'read', args: { file_path: 'src/app.js', offset: 250, limit: 200 }, config })
  assert.equal(second.block, false)
})

await test('同一区间重复读仍然拦', () => {
  const config = normalizeRepeatConfig({})
  let state = initialRepeatState()
  state = observeRepeatResult(state, { tool: 'read', args: { file_path: 'src/app.js', offset: 1, limit: 200 }, text: 'aaa' })
  const again = decideRepeatRead(state, { tool: 'read', args: { file_path: 'src/app.js', offset: 1, limit: 200 }, config })
  assert.equal(again.block, true, '同文件同区间、中间没有写操作 = 重复读')
  assert.equal(again.state.blocks, 1, '预算要记一次，否则同一处会无限拦截')
})

// ---------------------------------------------------------------- 第 1 条补充
await test('register_tool 少字段时报错必须点名字段名，不要只说「不能为空」', async () => {
  const { toolFieldReport } = await import('../lib/tool-fields.js')
  const report = toolFieldReport('register_tool', { project: 'p', name: 'x' })
  assert.ok(report.includes('tool_name'), `要点出 tool_name：${report}`)
  assert.ok(report.includes('tool_summary'), `要点出 tool_summary：${report}`)
  assert.ok(report.includes('tool_command'), `要点出 tool_command：${report}`)
  assert.ok(!report.includes('不能为空'), `不要退回模糊文案：${report}`)
  assert.equal(toolFieldReport('register_tool', { project: 'p', tool_name: 'n', tool_summary: 's', tool_command: 'c' }), '')
})

// ---------------------------------------------------------------- 第 5 条补充
await test('实测耗时的打回文案带秒数与后台参数', async () => {
  const { slowCallMessage } = await import('../lib/long-command.js')
  const message = slowCallMessage('pwsh', 95000)
  assert.ok(message.includes('95'), `要写出实测秒数：${message}`)
  assert.ok(message.includes('run_in_background'))
})

// ---------------------------------------------------------------- 第 8 条（自测新增）
await test('报错点的是别的文件时，不要牵连这个文件的 read', async () => {
  const { decideRead, initialState, normalizeCompilerFirstConfig } = await import('../lib/compiler-first.js')
  const config = normalizeCompilerFirstConfig({})
  const SEP = String.fromCharCode(92)
  const repo = 'D:' + SEP + 'repo' + SEP + 'lib'
  const state = {
    ...initialState(),
    stuck: { tool: 'pwsh', excerpt: repo + SEP + 'link-policy.js:311 SyntaxError: missing ) after argument list' },
  }
  const other = decideRead(state, { tool: 'read', args: { file_path: repo + SEP + 'repeat-read.js' }, config })
  assert.equal(other.block, false, '别的文件的语法错不该拦这个文件')
  const same = decideRead(state, { tool: 'read', args: { file_path: repo + SEP + 'link-policy.js' }, config })
  assert.equal(same.block, true, '报错指向的文件仍然要拦')
})

console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed > 0 ? 1 : 0)
