/**
 * 前端退避轮询（0.6.0 4.5）：`nextPollDelay(attempt)`。
 *
 * 为什么单独测这个纯函数：0.5.2 之前 `checkVersion` 在版本服务冷启动时无超时地等
 * ——实测那次请求 8348 ms，面板打开就卡住。修法不是「加个 try/catch」，而是把
 * 「还要不要再问一次、隔多久问」变成可以断言的序列：2 s → 4 s → 8 s，第 4 次停。
 * 序列写死成常量表而不是 `2 ** attempt`，是因为总预算必须可预算（≈14 s），
 * 指数公式在 attempt 变大时会自己失控。
 *
 * 载入方式与 test-doc-tree.mjs 一致：不启动浏览器，用 `new Function('window', source)`
 * 跑一遍真实的 client.js，从 `__test` 钩子里取函数。
 */

import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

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

const source = await readFile(new URL('../lib/client.js', import.meta.url), 'utf8')

let spec = null
new Function('window', source)({
  __ModuleLoader__: {
    load(options) {
      spec = options
    },
  },
})

assert.ok(spec !== null, 'client.js 没有调用 __ModuleLoader__.load')

const plugin = spec.factory((name) => {
  if (name === 'react') return { createElement: () => null, useCallback: (fn) => fn, useEffect: () => {} }
  throw new Error(`client.js 请求了未预期的模块：${name}`)
})

const nextPollDelay = plugin.__test?.nextPollDelay
const pollsLeft = plugin.__test?.pollsLeft
const needsBackoff = plugin.__test?.needsBackoff
const jobVerdict = plugin.__test?.jobVerdict
const MAX_POLLS = plugin.__test?.MAX_POLLS

await test('nextPollDelay：退避序列是 2 s / 4 s / 8 s，第 4 次返回 null（停）', () => {
  assert.equal(typeof nextPollDelay, 'function', 'client.js 没暴露 nextPollDelay')
  assert.equal(nextPollDelay(0), 2000, `第 1 次应等 2000 ms，实际 ${nextPollDelay(0)}`)
  assert.equal(nextPollDelay(1), 4000, `第 2 次应等 4000 ms，实际 ${nextPollDelay(1)}`)
  assert.equal(nextPollDelay(2), 8000, `第 3 次应等 8000 ms，实际 ${nextPollDelay(2)}`)
  assert.equal(nextPollDelay(3), null, `第 4 次应停止轮询，实际 ${nextPollDelay(3)}`)
})

await test('nextPollDelay：越界与非法输入一律停，不返回负数或 NaN', () => {
  assert.equal(nextPollDelay(4), null)
  assert.equal(nextPollDelay(99), null)
  assert.equal(nextPollDelay(-1), null, '负数 attempt 不能当第 0 次重来')
  assert.equal(nextPollDelay(1.5), null, '小数 attempt 不该退化成别的次数')
  assert.equal(nextPollDelay('2'), null, '字符串 attempt 不能靠隐式转换通过')
  assert.equal(nextPollDelay(null), null)
  assert.equal(nextPollDelay(undefined), null)
})

await test('nextPollDelay：返回的每个值都是安全整数毫秒', () => {
  for (let attempt = 0; attempt < 12; attempt += 1) {
    const delay = nextPollDelay(attempt)
    if (delay === null) continue
    assert.equal(Number.isSafeInteger(delay), true, `attempt=${attempt} 返回了 ${delay}`)
    assert.ok(delay > 0, `attempt=${attempt} 返回了非正数 ${delay}`)
  }
})

await test('总预算：三次退避加起来不超过 15 秒', () => {
  const total = [0, 1, 2].reduce((sum, attempt) => sum + nextPollDelay(attempt), 0)
  assert.ok(total <= 15_000, `总预算 ${total} ms 超出 15 秒，前端会等太久`)
})

await test('pollsLeft：从当前已轮询次数算出还剩几次', () => {
  assert.equal(typeof pollsLeft, 'function', 'client.js 没暴露 pollsLeft')
  assert.equal(MAX_POLLS, 3, `最多轮询 3 次，实际 ${MAX_POLLS}`)
  assert.equal(pollsLeft(0), 3)
  assert.equal(pollsLeft(2), 1)
  assert.equal(pollsLeft(3), 0, '轮满 3 次后不应再剩')
  assert.equal(pollsLeft(7), 0, '越界不能返回负数')
})

await test('needsBackoff：只有「还没算出来」才继续问，真出错与已就绪都停', () => {
  assert.equal(typeof needsBackoff, 'function', 'client.js 没暴露 needsBackoff')
  assert.equal(needsBackoff({ source: 'timeout' }), true, '冷启动超时该继续问')
  assert.equal(needsBackoff({ source: 'checking' }), true)
  assert.equal(needsBackoff({ source: 'cache' }), false, '缓存命中就别再打远端')
  assert.equal(needsBackoff({ source: 'fresh' }), false)
  assert.equal(needsBackoff({ source: 'stale' }), false, '有旧值可显示，不必为它再轮询')
  assert.equal(needsBackoff({ source: 'timeout', error: 'boom' }), false, '有真错误就别拿轮询掩盖')
  assert.equal(needsBackoff(null), false, 'null 不能当成立')
  assert.equal(needsBackoff('timeout'), false, '字符串不能靠隐式匹配通过')
  assert.equal(needsBackoff({}), false)
})

await test('jobVerdict：把 /api/jobs 的任务状态翻成「还在跑 / 成功 / 失败」', () => {
  assert.equal(typeof jobVerdict, 'function', 'client.js 没暴露 jobVerdict')
  assert.deepEqual(jobVerdict({ status: 'queued' }), { done: false, failed: false })
  assert.deepEqual(jobVerdict({ status: 'running' }), { done: false, failed: false })
  assert.deepEqual(jobVerdict({ status: 'done', ok: true }), { done: true, failed: false })
  assert.deepEqual(jobVerdict({ status: 'failed', ok: false }), { done: true, failed: true })
  assert.deepEqual(jobVerdict({ status: 'failed', ok: true }), { done: true, failed: true }, 'status 说失败就是失败，不看 ok')
  assert.deepEqual(jobVerdict({ status: 'done', ok: false }), { done: true, failed: true }, 'done 但 ok:false 也是失败')
  assert.deepEqual(jobVerdict(null), { done: true, failed: true }, '拿不到任务不能当成还在跑（否则永远转圈）')
  assert.deepEqual(jobVerdict({}), { done: true, failed: true })
})

console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed > 0 ? 1 : 0)