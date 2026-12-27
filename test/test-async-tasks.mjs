/**
 * lib/async-tasks.js 的测试。
 *
 * 只验证契约：宿主 jobs 可用时透传、不可用时降级、本地状态机、
 * 回执文案。宿主 jobs 的真实实现由 DSH 保证，这里全部用 stub。
 */

import assert from 'node:assert/strict'
import {
  normalizeAsyncConfig,
  createTaskBus,
  taskLine,
} from '../lib/async-tasks.js'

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

/** 假宿主 jobs 服务：记录 spec，按 dsh-jobs-local 的方式同步调用 spec.run。 */
function fakeHostJobs({ failWith = null, id = 'update-abc123' } = {}) {
  const calls = []
  const hooks = []
  return {
    calls,
    hooks,
    start(spec) {
      calls.push(spec)
      if (failWith) {
        const error = new Error('no job controller serves this agent')
        error.code = failWith
        throw error
      }
      // 真实 registry 在 start() 内同步调用 spec.run(handle)（dsh-jobs-local :445）
      hooks.push(spec.run({ append() {}, updateProgress() {} }))
      return id
    },
  }
}

// ---------- normalizeAsyncConfig ----------

await test('normalizeAsyncConfig: 默认开启', () => {
  const config = normalizeAsyncConfig({})
  assert.equal(config.enabled, true)
})

await test('normalizeAsyncConfig: asyncTasks:false 关闭', () => {
  const config = normalizeAsyncConfig({ asyncTasks: false })
  assert.equal(config.enabled, false)
})

await test('normalizeAsyncConfig: 非对象输入不抛', () => {
  assert.equal(normalizeAsyncConfig(null).enabled, true)
  assert.equal(normalizeAsyncConfig(undefined).enabled, true)
})

// ---------- 宿主路径 ----------

await test('start: 走宿主 jobs 时透传 kind 与 label 并回 host 模式', async () => {
  const hostJobs = fakeHostJobs()
  const bus = createTaskBus({ hostJobs })
  const task = bus.start({ kind: 'update', label: 'pull update', run: async () => 'ok' })

  assert.equal(task.mode, 'host')
  assert.equal(task.id, 'update-abc123')
  assert.equal(hostJobs.calls.length, 1)
  assert.equal(hostJobs.calls[0].kind, 'update')
  assert.equal(hostJobs.calls[0].label, 'pull update')
  await task.done
})

await test('host: hooks.done 返回 rc1 JobOutcome，对象结果收窄为字符串', async () => {
  const hostJobs = fakeHostJobs({ id: 'update-rc1' })
  const bus = createTaskBus({ hostJobs })
  const task = bus.start({
    kind: 'update',
    label: 'pull update',
    run: async () => ({ ok: true, head: 'abc123' }),
  })

  const hooks = hostJobs.hooks[0]
  assert.equal(typeof hooks.cancel, 'function', '宿主 JobHooks 必须带 cancel')
  const outcome = await hooks.done
  assert.equal(outcome.status, 'completed')
  assert.equal(typeof outcome.result, 'string')
  assert.match(outcome.result, /abc123/)
  const settled = await task.done
  assert.equal(settled.state, 'done')
  assert.deepEqual(settled.result, { ok: true, head: 'abc123' })
})

await test('host: 失败时 JobOutcome.status=failed 且 detail 带原因', async () => {
  const hostJobs = fakeHostJobs()
  const bus = createTaskBus({ hostJobs })
  const task = bus.start({
    kind: 'update',
    label: 'boom',
    run: async () => { throw new Error('fetch failed') },
  })

  const outcome = await hostJobs.hooks[0].done
  assert.equal(outcome.status, 'failed')
  assert.match(outcome.detail, /fetch failed/)
  assert.equal((await task.done).state, 'failed')
})

await test('host: 任务可被 bus.get/list 看见，但不占本地 LRU', async () => {
  const hostJobs = fakeHostJobs({ id: 'update-visible' })
  const bus = createTaskBus({ hostJobs })
  const task = bus.start({ kind: 'update', label: 'visible', run: async () => 'ok' })
  await task.done
  await hostJobs.hooks[0].done

  assert.equal(bus.get('update-visible').label, 'visible')
  assert.equal(bus.get('update-visible').mode, 'host')
  assert.deepEqual(bus.list(10).map((row) => row.id), ['update-visible'])
  assert.equal(bus.localSize(), 0)
})

await test('host: cancel 立即结算 JobOutcome 为 killed，并让任务失败结束', async () => {
  let release
  const hostJobs = fakeHostJobs({ id: 'update-cancel' })
  const bus = createTaskBus({ hostJobs })
  const task = bus.start({
    kind: 'update',
    label: 'cancel me',
    run: () => new Promise((resolve) => { release = resolve }),
  })

  const hooks = hostJobs.hooks[0]
  await new Promise((resolve) => setImmediate(resolve))
  hooks.cancel('用户取消')
  const outcome = await hooks.done
  assert.equal(outcome.status, 'killed')
  assert.match(outcome.detail, /用户取消|取消/)
  const settled = await task.done
  assert.equal(settled.state, 'failed')
  assert.match(settled.error, /cancel|取消/)
  release('late result')
  await Promise.resolve()
  assert.equal(bus.get('update-cancel').state, 'failed', '取消后迟到的结果不能把状态改回 done')
})

await test('start: 宿主抛 JOB_CONTROLLER_UNAVAILABLE 时降级为本地', async () => {
  const hostJobs = fakeHostJobs({ failWith: 'JOB_CONTROLLER_UNAVAILABLE' })
  const bus = createTaskBus({ hostJobs })
  const task = bus.start({ kind: 'update', label: 'pull update', run: async () => 'ok' })

  assert.equal(task.mode, 'local')
  const settled = await task.done
  assert.equal(settled.state, 'done')
  assert.equal(settled.result, 'ok')
})

await test('start: 没有宿主 jobs 服务时直接用本地', () => {
  const bus = createTaskBus({})
  const task = bus.start({ kind: 'probe', label: 'probe', run: async () => null })
  assert.equal(task.mode, 'local')
  return task.done
})

await test('start: run 同步抛错不会炸掉 start（宿主契约要求 run 不抛）', async () => {
  const hostJobs = fakeHostJobs()
  const bus = createTaskBus({ hostJobs })
  const task = bus.start({
    kind: 'update',
    label: 'boom',
    run: () => { throw new Error('sync boom') },
  })

  assert.equal(task.mode, 'host')
  const settled = await task.done
  assert.equal(settled.state, 'failed')
  assert.match(settled.error, /sync boom/)
})

// ---------- 本地状态机 ----------

await test('local: 成功后状态为 done 并保留结果与耗时', async () => {
  let clock = 1000
  const bus = createTaskBus({ now: () => clock })
  const task = bus.start({
    kind: 'probe',
    label: 'probe',
    run: async () => { clock += 12; return { checked: 3 } },
  })

  assert.equal(bus.get(task.id).state, 'queued')
  const settled = await task.done
  assert.equal(settled.state, 'done')
  assert.deepEqual(settled.result, { checked: 3 })
  assert.equal(settled.ms, 12)
  assert.equal(bus.get(task.id).state, 'done')
})

await test('local: 失败后状态为 failed 且错误被截断到 200 字', async () => {
  const bus = createTaskBus({})
  const task = bus.start({
    kind: 'update',
    label: 'boom',
    run: async () => { throw new Error('x'.repeat(500)) },
  })

  const settled = await task.done
  assert.equal(settled.state, 'failed')
  assert.equal(settled.error.length, 200)
})

await test('local: append 收集的日志可按 id 读到', async () => {
  const bus = createTaskBus({})
  const task = bus.start({
    kind: 'update',
    label: 'with-log',
    run: async ({ append }) => { append('step 1'); append('step 2'); return null },
  })
  await task.done
  assert.deepEqual(bus.get(task.id).log, ['step 1', 'step 2'])
})

await test('list: 最新的在前，且受 limit 限制', async () => {
  let clock = 0
  const bus = createTaskBus({ now: () => clock })
  for (const name of ['a', 'b', 'c']) {
    clock += 1
    const task = bus.start({ kind: 'probe', label: name, run: async () => name })
    await task.done
  }

  const all = bus.list(10)
  assert.deepEqual(all.map((t) => t.label), ['c', 'b', 'a'])
  assert.equal(bus.list(2).length, 2)
  assert.equal(bus.list(0).length, 0)
})

await test('local: 超过 limit 时淘汰最旧的（LRU 上限）', async () => {
  const bus = createTaskBus({ limit: 2 })
  const ids = []
  for (const name of ['a', 'b', 'c']) {
    const task = bus.start({ kind: 'probe', label: name, run: async () => name })
    ids.push(task.id)
    await task.done
  }
  assert.equal(bus.get(ids[0]), null)
  assert.ok(bus.get(ids[2]))
  assert.equal(bus.list(10).length, 2)
})

await test('get: 未知 id 返回 null', () => {
  const bus = createTaskBus({})
  assert.equal(bus.get('nope'), null)
})

// ---------- 回执文案 ----------

await test('taskLine: 成功回执带 label 与「完成」', () => {
  const line = taskLine({ label: 'pull update', state: 'done', ms: 12400 })
  assert.match(line, /后台任务回执/)
  assert.match(line, /pull update/)
  assert.match(line, /完成/)
  assert.match(line, /12\.4 s/)
})

await test('taskLine: 失败回执带「失败」与原因', () => {
  const line = taskLine({ label: 'pull update', state: 'failed', error: 'git pull 失败' })
  assert.match(line, /失败/)
  assert.match(line, /git pull 失败/)
})

await test('taskLine: 未结束的任务不给回执（null）', () => {
  assert.equal(taskLine({ label: 'x', state: 'running' }), null)
  assert.equal(taskLine({ label: 'x', state: 'queued' }), null)
  assert.equal(taskLine(null), null)
})

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exit(1)
