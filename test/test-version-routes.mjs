/**
 * 0.6.0 4.3：版本 / 更新 / 任务三个 HTTP 接口的接线测试。
 *
 * 这里不重复 test-mount.mjs 的整套 fakeCtx —— 只造 apply 真正会碰的那几个服务，
 * 然后用真实 HTTP 请求对象打 prefixed 路由。WHY 这么做：这些接口的问题从来不是
 * 「函数算错了」，而是「请求路径上还在 await 网络」——只有真的发一次请求并计时，
 * 才能证明它不再卡住。
 */

import assert from 'node:assert/strict'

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

/** 只实现 apply 真正用到的服务，别的一律 undefined。 */
function fakeCtx(options = {}) {
  const registered = new Map()
  const routes = []
  const sections = []
  const ctx = {
    effect(fn) {
      const dispose = fn()
      return () => {
        if (typeof dispose === 'function') dispose()
      }
    },
    get(service) {
      if (service === 'systemPrompt') {
        return {
          section(definition) {
            sections.push(definition)
            return () => {}
          },
          context(definition) {
            sections.push(definition)
            return () => {}
          },
        }
      }
      if (service === 'agents') {
        return { currentInitiator: () => options.initiator, list: () => [], get: () => undefined }
      }
      if (service === 'agentDefaultModel') {
        return { currentSelection: () => undefined }
      }
      if (service === 'sessions') {
        return { get: () => undefined }
      }
      if (service === 'jobs') return options.jobs
      if (service === 'fetch') return options.fetch
      return undefined
    },
    on() {
      return () => {}
    },
    once() {
      return () => {}
    },
    emit() {},
    tools: {
      register(tool) {
        registered.set(tool.name, tool)
        return () => registered.delete(tool.name)
      },
      guard() {
        return () => {}
      },
      restrict() {
        return () => {}
      },
    },
    webServer: {
      register(route) {
        routes.push(route)
        return () => {}
      },
      getOrigin() {
        return 'http://127.0.0.1:0'
      },
    },
    logger: { warn() {}, info() {}, error() {} },
  }
  return { ctx, registered, routes, sections }
}

/** 打一次 prefixed 路由，返回 {status, body, ms}。 */
async function call(references, { method = 'GET', path, body }) {
  const prefix = references.routes.find((route) => route.path === '/project-docs')
  assert.ok(prefix, '没有注册 /project-docs 前缀路由')
  const chunks = body === undefined ? [] : [Buffer.from(JSON.stringify(body))]
  const request = {
    method,
    url: `/project-docs${path}`,
    headers: { 'sec-fetch-site': 'same-origin', 'x-project-docs': '1' },
    async *[Symbol.asyncIterator]() {
      for (const chunk of chunks) yield chunk
    },
  }
  let text = ''
  const response = {
    statusCode: 0,
    setHeader() {},
    end(value) {
      text = String(value ?? '')
    },
  }
  const started = Date.now()
  await prefix.handler(request, response)
  const ms = Date.now() - started
  let parsed
  try {
    parsed = JSON.parse(text)
  } catch {
    parsed = null
  }
  return { status: response.statusCode, body: parsed, raw: text, ms }
}

const plugin = await import('../lib/index.js')

/**
 * 假的远端：立刻回一个 package.json。**绝不能让测试打真实网络** ——
 * 真去打 GitHub 会先等 4 秒 fetch 再退 curl 等 8 秒，测试就成了「测网速」。
 */
function fakeFetch({ version = '9.9.9', fail = false } = {}) {
  const calls = []
  const impl = async (url) => {
    calls.push(String(url))
    if (fail) throw new Error('offline')
    return {
      ok: true,
      status: 200,
      async json() {
        return { name: '@local/dsh-project-docs', version }
      },
      async text() {
        return JSON.stringify({ version })
      },
    }
  }
  return { impl, calls }
}

/**
 * 假的拉取更新。**绝不能让测试跑真实 git**：`pullUpdate` 内部 `git fetch` 的
 * execFile 超时是 15 秒，测试会变成「测网速」并且挂住整轮。
 */
function fakeUpdate({ ok = true, delayMs = 50 } = {}) {
  const calls = []
  const runner = async () => {
    calls.push(Date.now())
    if (delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs))
    return ok ? { ok: true, reason: 'updated', head: 'abc1234', message: '' } : { ok: false, reason: 'dirty_worktree', message: 'x' }
  }
  return Object.assign(runner, { calls })
}

/* ---------------------------------------- 1. 版本接口不再等网络 */

await test('版本接口：冷启动最多等 coldTimeoutMs，超时就立刻回，不让请求挂住', async () => {
  const references = fakeCtx({ fetch: fakeFetch().impl })
  // coldTimeoutMs: 0 → 不等待，立刻回 { source: 'timeout' }，刷新在后台继续跑。
  plugin.apply(references.ctx, { humanGate: false, versionColdTimeoutMs: 0 })
  const result = await call(references, { path: '/api/version' })
  assert.equal(result.status, 200, `版本接口应回 200，实际 ${result.status}：${result.raw.slice(0, 200)}`)
  assert.equal(result.body?.ok, true, '响应缺少 ok:true')
  assert.equal(result.body?.source, 'timeout', `冷启动超时应报 source=timeout，实际 ${result.body?.source}`)
  assert.ok(result.ms < 500, `版本接口耗时 ${result.ms} ms，超时后应立即返回`)
})

await test('版本接口：第二次读命中缓存，不再发起网络请求', async () => {
  const remote = fakeFetch()
  const references = fakeCtx({ fetch: remote.impl })
  plugin.apply(references.ctx, { humanGate: false, versionColdTimeoutMs: 0 })
  await call(references, { path: '/api/version' })
  // 后台刷新要读本地版本号 + 一次假的远端请求，实测 160–260 ms，固定 sleep 200ms 会偶发抖动。
  // 轮询到缓存落地（上限 2s），不让测试依赖机器速度。
  const deadline = Date.now() + 2000
  let warmed = null
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 25))
    warmed = await call(references, { path: '/api/version' })
    if (warmed.body?.source === 'cache' || warmed.body?.source === 'stale') break
  }
  const before = remote.calls.length
  const second = warmed && (warmed.body?.source === 'cache' || warmed.body?.source === 'stale')
    ? warmed
    : await call(references, { path: '/api/version' })
  assert.equal(second.status, 200)
  assert.ok(
    second.body?.source === 'cache' || second.body?.source === 'stale',
    `第二次读应命中缓存或旧值，实际 ${second.body?.source}`,
  )
  assert.ok(second.ms < 500, `缓存命中耗时 ${second.ms} ms，不该再等网络`)
  assert.equal(remote.calls.length, before, '缓存命中时不该再打远端')
})

await test('版本接口：响应里带 local 或 error 之一，前端能显示', async () => {
  const references = fakeCtx({ fetch: fakeFetch().impl })
  plugin.apply(references.ctx, { humanGate: false, versionColdTimeoutMs: 0 })
  await call(references, { path: '/api/version' })
  await new Promise((resolve) => setTimeout(resolve, 200))
  const result = await call(references, { path: '/api/version' })
  const body = result.body ?? {}
  assert.ok(body.source !== undefined, '响应里应说明来源（cache/stale/fresh/timeout）')
  assert.ok('local' in body || body.error !== undefined, `响应里既没有 local 也没有 error：${result.raw.slice(0, 200)}`)
})

/* -------------------------------- 2. 更新接口立刻返回任务号 */

await test('更新接口：确认后立刻回 202 和 jobId，拉取在后台跑', async () => {
  const references = fakeCtx()
  plugin.apply(references.ctx, { humanGate: false, updateRunner: fakeUpdate() })
  const result = await call(references, { method: 'POST', path: '/api/update', body: { confirm: true } })
  assert.equal(result.status, 202, `更新接口应回 202，实际 ${result.status}：${result.raw.slice(0, 200)}`)
  assert.equal(result.body?.ok, true)
  assert.equal(typeof result.body?.jobId, 'string', `响应缺少 jobId：${result.raw.slice(0, 200)}`)
  assert.ok(result.body.jobId !== '', 'jobId 不能是空字符串')
  assert.ok(result.ms < 2000, `更新接口耗时 ${result.ms} ms，应在启动任务后立刻返回`)
})

await test('更新接口：没确认时仍然拒绝', async () => {
  const references = fakeCtx()
  plugin.apply(references.ctx, { humanGate: false, updateRunner: fakeUpdate() })
  const result = await call(references, { method: 'POST', path: '/api/update', body: { confirm: false } })
  assert.equal(result.status, 400)
  assert.match(result.raw, /confirm_required/)
})

await test('更新接口：asyncTasks:false 时退回原来的同步行为', async () => {
  const references = fakeCtx()
  plugin.apply(references.ctx, { humanGate: false, asyncTasks: false, updateRunner: fakeUpdate() })
  const result = await call(references, { method: 'POST', path: '/api/update', body: { confirm: true } })
  assert.equal(result.status, 200, `关掉后台任务后应回 200，实际 ${result.status}`)
  assert.equal(result.body?.jobId, undefined, '关掉后不该再返回 jobId')
})

/* ------------------------------------------ 3. 任务列表可查 */

await test('任务列表：能看到刚启动的更新任务', async () => {
  const references = fakeCtx()
  plugin.apply(references.ctx, { humanGate: false, updateRunner: fakeUpdate() })
  const started = await call(references, { method: 'POST', path: '/api/update', body: { confirm: true } })
  const jobId = started.body?.jobId
  let found = null
  for (let i = 0; i < 40; i += 1) {
    const listed = await call(references, { path: '/api/jobs' })
    assert.equal(listed.status, 200, `任务列表应回 200，实际 ${listed.status}`)
    const rows = Array.isArray(listed.body?.jobs) ? listed.body.jobs : []
    found = rows.find((row) => row.id === jobId) ?? null
    if (found !== null) break
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  assert.ok(found !== null, `任务列表里找不到 jobId=${jobId}`)
  assert.ok(['queued', 'running', 'done', 'failed'].includes(found.state), `状态值异常：${found.state}`)
  assert.equal(typeof found.label, 'string', '任务缺少 label')
})

await test('任务列表：空的时候也回 200 和空数组', async () => {
  const references = fakeCtx()
  plugin.apply(references.ctx, { humanGate: false, updateRunner: fakeUpdate() })
  const result = await call(references, { path: '/api/jobs' })
  assert.equal(result.status, 200)
  assert.ok(Array.isArray(result.body?.jobs), `jobs 不是数组：${result.raw.slice(0, 120)}`)
  assert.equal(result.body.jobs.length, 0)
})

await test('任务列表：limit 参数被尊重', async () => {
  const references = fakeCtx()
  plugin.apply(references.ctx, { humanGate: false, updateRunner: fakeUpdate() })
  for (let i = 0; i < 3; i += 1) {
    await call(references, { method: 'POST', path: '/api/update', body: { confirm: true } })
  }
  const result = await call(references, { path: '/api/jobs?limit=1' })
  assert.equal(result.status, 200)
  assert.equal(result.body.jobs.length, 1, `limit=1 应只回 1 条，实际 ${result.body.jobs.length}`)
})

/* ------------------------------------ 4. 宿主 jobs 可用时走宿主 */

await test('任务总线：宿主提供 jobs 服务时 mode=host', async () => {
  const started = []
  const hostJobs = {
    start(spec) {
      const id = `host-job-${started.length + 1}`
      spec.run({ append() {} })
      started.push(id)
      return id
    },
  }
  const references = fakeCtx({ jobs: hostJobs })
  plugin.apply(references.ctx, { humanGate: false, updateRunner: fakeUpdate() })
  const result = await call(references, { method: 'POST', path: '/api/update', body: { confirm: true } })
  assert.equal(result.status, 202)
  assert.equal(result.body?.mode, 'host', `应有宿主模式，实际 ${result.body?.mode}`)
  assert.ok(started.length === 1, '宿主 start 应被调用一次')
})

console.log(`\n${passed} passed, ${failed} failed`)
// 显式退出，与 test-mount.mjs 一致：这里 import 了 lib/index.js，它会牵起
// 一个留在事件循环里的句柄（Node 侧 fd=2 的 Socket），不 exit 就永远不返回，
// 跑全套时看起来像「卡死」。测试结果本身在上一行已经打印完了。
process.exit(failed > 0 ? 1 : 0)
