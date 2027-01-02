// 等待纪律 + 只读取证：工具参数里的等待、以及会动用户窗口的取证。
import assert from 'node:assert/strict'
import { MAX_POLLS_PER_JOB, notePoll, waitVerdict } from '../lib/wait-policy.js'
import { windowStateChange, windowStateVerdict } from '../lib/window-state-policy.js'

let passed = 0
let failed = 0

async function test(name, fn) {
  try {
    await fn()
    passed += 1
    console.log(`  ok  ${name}`)
  } catch (error) {
    failed += 1
    console.error(`  FAIL ${name}`)
    console.error(`       ${error && error.message}`)
  }
}

await test('180 秒阻塞等待被拒', () => {
  const verdict = waitVerdict({ toolName: 'job_output', args: { job_id: 'job-1', wait: true, timeout_ms: 180000 } })
  assert.notEqual(verdict, null)
  assert.match(verdict.message, /短轮询/)
})

await test('30 秒以内的等待放行', () => {
  assert.equal(waitVerdict({ toolName: 'job_output', args: { wait: true, timeout_ms: 30000 } }), null)
})

await test('非阻塞轮询放行', () => {
  assert.equal(waitVerdict({ toolName: 'job_output', args: { job_id: 'j', wait: false } }), null)
})

await test('别的工具不受这条管', () => {
  assert.equal(waitVerdict({ toolName: 'pwsh', args: { command: 'ls', timeoutMs: 60000 } }), null)
})

await test('没写超时的阻塞等待按 30 秒上限算，放行', () => {
  assert.equal(waitVerdict({ toolName: 'job_output', args: { wait: true } }), null)
})

await test('同一个 job 连查 5 次不拦', () => {
  let state = {}
  for (let index = 0; index < MAX_POLLS_PER_JOB; index += 1) {
    const outcome = notePoll(state, 'job-9')
    state = outcome.state
    assert.equal(outcome.message, null)
  }
})

await test('第 6 次轮询提醒去干别的', () => {
  let state = {}
  for (let index = 0; index < MAX_POLLS_PER_JOB; index += 1) state = notePoll(state, 'job-9').state
  const outcome = notePoll(state, 'job-9')
  assert.notEqual(outcome.message, null)
  assert.match(outcome.message, /轮询/)
})

await test('换一个 job 重新计数', () => {
  let state = {}
  for (let index = 0; index < MAX_POLLS_PER_JOB; index += 1) state = notePoll(state, 'job-9').state
  assert.equal(notePoll(state, 'job-10').message, null)
})

await test('SW_MAXIMIZE 被认出是改窗口状态', () => {
  const change = windowStateChange('powershell -c "[Win32]::ShowWindow($h, 3) # SW_MAXIMIZE"')
  assert.notEqual(change, null)
  assert.match(change.label, /SW_/)
})

await test('SetForegroundWindow 被认出', () => {
  assert.notEqual(windowStateChange('SetForegroundWindow($handle)'), null)
})

await test('PrintWindow 后台截图不拦', () => {
  assert.equal(windowStateChange('PrintWindow($h, $hdc, 0)'), null)
})

await test('run_code 的 code 里改窗口状态也被认出（code 参数）', () => {
  const verdict = windowStateVerdict({ toolName: 'run_code', args: { code: 'ShowWindow($h, 3)' } })
  assert.notEqual(verdict, null)
  assert.match(verdict.message, /只读/)
})

await test('普通截图命令不拦', () => {
  assert.equal(windowStateVerdict({ toolName: 'pwsh', args: { command: 'Add-Type -AssemblyName System.Drawing; $bmp.Save("a.png")' } }), null)
})

await test('改窗口状态的取证给出只读替代', () => {
  const verdict = windowStateVerdict({ toolName: 'pwsh', args: { command: 'ShowWindow($h, 3)' } })
  assert.notEqual(verdict, null)
  assert.match(verdict.message, /PrintWindow/)
  assert.match(verdict.message, /只读/)
})

console.log(`\nwait-window: ${passed} passed, ${failed} failed`)
if (failed > 0) process.exit(1)
