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
await test('列表回包按最新选择定位，项目消失才回退', () => {
  const { selectionAfterRefresh } = plugin.__test
  const projects = [{ id: 'old' }, { id: 'new' }]
  assert.equal(selectionAfterRefresh(projects, 'new'), 'new')
  assert.equal(selectionAfterRefresh(projects, 'missing'), 'old')
  assert.equal(selectionAfterRefresh([], 'old'), null)
})
await test('详情与选择不一致时不展示旧数据或旧错误', () => {
  const state = { projectId: 'old', data: { docs: {} }, error: 'old', loading: false }
  assert.equal(plugin.__test.detailForSelection(state, 'old'), state)
  assert.deepEqual(plugin.__test.detailForSelection(state, 'new'), { data: null, error: null, loading: true })
})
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

/** 用可控 fetch / React 替身重新载入 client.js，断言请求协调的真实行为。 */
function loadClient({ fetchImpl, windowStub, reactStub }) {
  let loaded = null
  const win = windowStub ?? { location: { origin: 'http://localhost' }, setTimeout, clearTimeout }
  new Function('window', 'fetch', source)({ ...win, __ModuleLoader__: { load(options) { loaded = options } } }, fetchImpl)
  return loaded.factory((name) => {
    if (name === 'react') return reactStub ?? { createElement: () => null, useCallback: (fn) => fn, useEffect: () => {} }
    throw new Error(`client.js 请求了未预期的模块：${name}`)
  })
}

function jsonResponse(body) {
  return { ok: true, status: 200, json: async () => body }
}

await test('createLatestSeq：旧读回序列不会覆盖新状态', () => {
  const seq = plugin.__test.createLatestSeq()
  const first = seq.next()
  const second = seq.next()
  assert.equal(first, 1)
  assert.equal(second, 2)
  assert.equal(seq.isLatest(first), false, '迟到的旧响应必须被丢弃')
  assert.equal(seq.isLatest(second), true)
})

await test('createActionLock：同步互斥，释放后可再次获取', () => {
  const lock = plugin.__test.createActionLock()
  assert.equal(lock.acquire(), true)
  assert.equal(lock.acquire(), false, '同一渲染帧内的第二次点击必须被挡住')
  lock.release()
  assert.equal(lock.acquire(), true)
  lock.release()
})

await test('apiGet：同一在途 GET 只发一次，结束后不缓存旧值', async () => {
  const calls = []
  let seqNo = 0
  const client = loadClient({
    fetchImpl: async (url) => {
      calls.push(url)
      seqNo += 1
      return jsonResponse({ ok: true, seq: seqNo })
    },
  })
  const [first, second] = await Promise.all([client.__test.apiGet('state'), client.__test.apiGet('state')])
  assert.equal(calls.length, 1, `并发同 URL 请求应合并为 1 次，实际 ${calls.length}`)
  assert.equal(calls[0], 'http://localhost/project-docs/api/state')
  assert.deepEqual(first, second)
  assert.equal(client.__test.inflightGetCount(), 0, '请求结束后必须释放在途表')
  await client.__test.apiGet('state')
  assert.equal(calls.length, 2, '后续新请求不应命中永久缓存')
})

await test('无响应请求超时后释放合并表，写请求不自动重试', async () => {
  let calls = 0
  const client = loadClient({
    windowStub: { location: { origin: 'http://localhost' }, setTimeout: fn => setTimeout(fn, 5), clearTimeout },
    fetchImpl: (url, { signal }) => new Promise((resolve, reject) => {
      calls++
      signal.addEventListener('abort', () => reject(signal.reason), { once: true })
    }),
  }).__test
  await assert.rejects(client.apiGet('state'), /超时/)
  assert.equal(client.inflightGetCount(), 0)
  await assert.rejects(client.apiPost('doc', {}), /确认/)
  assert.equal(calls, 2)
})

await test('托管面板隐藏时暂停，同步期间不重叠，卸载后不再调度', async () => {
  let timer, visible, done, count = 0
  const doc = { hidden: false, addEventListener: (_, cb) => { visible = cb }, removeEventListener: () => { visible = null } }
  const clock = { setTimeout: fn => { timer = fn; return 1 }, clearTimeout: () => { timer = null } }
  const stop = plugin.__test.watchMandate(() => { count++; return new Promise(resolve => { done = resolve }) }, doc, clock)
  assert.equal(count, 0)
  doc.hidden = true
  visible()
  assert.equal(timer, null)
  doc.hidden = false
  visible()
  visible()
  assert.equal(count, 1)
  stop()
  done()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(timer, null)
  assert.equal(visible, null)
})

await test('托管表单只提交当前会话、原授权和受限路径', () => {
  const fields = { goal: '测试', paths: 'lib, test', minutes: '10', steps: '20', failures: '2' }
  const body = plugin.__test.mandateStart('s1', 'demo', { grantId: 'g', expiresAt: 1000000 }, fields, 1000)
  assert.deepEqual(body.paths, ['lib', 'test'])
  assert.deepEqual(body.scopes, ['edit'])
  assert.equal(body.session_id, 's1')
  assert.equal(body.grantId, 'g')
  assert.equal(body.until, 601000)
  assert.equal(body.nestedEdit, false)
  const grant = { grantId: 'g', scopes: ['shell', 'edit'], expiresAt: 1000000 }
  assert.equal(plugin.__test.mandateStart('s1', 'demo', grant, fields, 1000, 'g').nestedEdit, true)
  assert.equal(plugin.__test.mandateStart('s1', 'demo', grant, fields, 1000, 'old').nestedEdit, false)
})

await test('SessionProjectView：托管暂停携带会话和版本并防止重复提交', async () => {
  const calls = []
  const reactStub = {
    createElement(type, props, ...children) {
      return { type, props: props ?? {}, children: children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false && c !== true) }
    },
    useState(initial) {
      const slot = reactStub.__slot++
      if (slot === 0) {
        return [{
          loading: false,
          error: null,
          data: {
            human_gate: { enabled: true, installed: true, pending_task: null, active_grant: null, delivery: null },
            project: null, session_id: 's1', mandate: { status: 'running', revision: 'r1', files: ['src/visible.js'], paths: ['src'] },
            pending_requests: [{ kind: 'human-grant', id: 'q-1', goal: 'g', plan: 'p', scopes: ['edit'] }],
          },
        }, () => {}]
      }
      return [typeof initial === 'function' ? initial() : initial, () => {}]
    },
    useCallback(fn) { return fn },
    useEffect() {},
    __slot: 0,
  }
  const client = loadClient({
    reactStub,
    fetchImpl: async (url, init) => {
      calls.push({ url, method: init?.method ?? 'GET', body: init?.body })
      if (init?.method === 'POST') return jsonResponse({ ok: true, outcome: 'approved' })
      return jsonResponse({ ok: true, pending_requests: [] })
    },
  })
  const tree = client.__test.SessionProjectView({ t: (key) => key, sessionId: 's1' })
  const buttons = []
  const walk = (node) => {
    if (node === null || typeof node !== 'object') return
    if (node.type === 'button' && typeof node.props.onClick === 'function') buttons.push(node)
    for (const child of node.children ?? []) walk(child)
  }
  walk(tree)
  assert.ok(JSON.stringify(tree).includes('src/visible.js'))
  const pause = buttons.find(node => node.children.includes('sv.m.pause'))
  assert.ok(pause)
  pause.props.onClick()
  pause.props.onClick()
  await new Promise(resolve => setImmediate(resolve))
  const posts = calls.filter(c => c.method === 'POST')
  assert.equal(posts.length, 1)
  assert.ok(posts[0].url.endsWith('/api/mandate'))
  assert.deepEqual(JSON.parse(posts[0].body), { action: 'pause', session_id: 's1', revision: 'r1' })
})

await test('SessionProjectView：同一帧连点批准只发一次 human-gate POST', async () => {
  const calls = []
  const reactStub = {
    createElement(type, props, ...children) {
      return { type, props: props ?? {}, children: children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false && c !== true) }
    },
    useState(initial) {
      const slot = reactStub.__slot++
      if (slot === 0) {
        return [{
          loading: false,
          error: null,
          data: {
            human_gate: { enabled: true, installed: true, pending_task: null, active_grant: null, delivery: null },
            project: null,
            pending_requests: [{ kind: 'human-grant', id: 'q-1', goal: 'g', plan: 'p', scopes: ['edit'] }],
          },
        }, () => {}]
      }
      return [typeof initial === 'function' ? initial() : initial, () => {}]
    },
    useCallback(fn) { return fn },
    useEffect() {},
    __slot: 0,
  }
  const client = loadClient({
    reactStub,
    fetchImpl: async (url, init) => {
      calls.push({ url, method: init?.method ?? 'GET' })
      if (init?.method === 'POST') return jsonResponse({ ok: true, outcome: 'approved' })
      return jsonResponse({ ok: true, pending_requests: [] })
    },
  })
  const tree = client.__test.SessionProjectView({ t: (key) => key, sessionId: 's1' })
  const buttons = []
  const walk = (node) => {
    if (node === null || typeof node !== 'object') return
    if (node.type === 'button' && typeof node.props.onClick === 'function') buttons.push(node)
    for (const child of node.children ?? []) walk(child)
  }
  walk(tree)
  assert.ok(buttons.length >= 4, `应渲染 8h/24h/拒绝/取消按钮，实际 ${buttons.length}`)
  const approve = buttons.find(node => node.children.includes('sv.approve8h'))
  assert.ok(approve)
  approve.props.onClick()
  approve.props.onClick()
  await new Promise((resolve) => setImmediate(resolve))
  const posts = calls.filter((c) => c.method === 'POST')
  assert.equal(posts.length, 1, `连点两次应只发一次 POST，实际 ${posts.length}`)
  assert.equal(posts[0].url, 'http://localhost/project-docs/api/human-gate')
})

console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed > 0 ? 1 : 0)
