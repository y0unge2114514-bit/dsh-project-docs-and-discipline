/**
 * lib/version-service.js 的测试。
 *
 * 契约：把「远端版本查询」从请求路径上摘下来。
 * - 冷启动：最多等 coldTimeoutMs 拿真实结果（用户裁定 B：4 秒）
 * - 命中缓存：立即返回，不触发刷新
 * - 缓存过期：先返回旧值，同时后台刷新（stale-while-revalidate）
 * - 刷新失败：保留上一次好值，不把错误抛给调用方
 * - 单飞：同一时刻只允许一次刷新在跑
 */

import assert from 'node:assert/strict'
import { normalizeVersionConfig, createVersionService } from '../lib/version-service.js'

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

/** 可手动控制的刷新函数。 */
function manualRefresh() {
  const state = { calls: 0, resolvers: [] }
  const refresh = () => {
    state.calls += 1
    return new Promise((resolve, reject) => {
      state.resolvers.push({ resolve, reject })
    })
  }
  return { state, refresh }
}

const V1 = { version: '0.5.2', latest: '0.6.0', updateAvailable: true }

await test('normalizeVersionConfig: 默认 ttl 5 分钟、冷启动 4 秒', () => {
  const config = normalizeVersionConfig({})
  assert.equal(config.ttlMs, 300000)
  assert.equal(config.coldTimeoutMs, 4000)
})

await test('normalizeVersionConfig: 可覆盖，且 0 是合法值', () => {
  const config = normalizeVersionConfig({ versionTtlMs: 0, versionColdTimeoutMs: 1500 })
  assert.equal(config.ttlMs, 0)
  assert.equal(config.coldTimeoutMs, 1500)
})

await test('冷启动：刷得快就拿到真实值，source 为 fresh', async () => {
  const service = createVersionService({ refresh: async () => V1 })
  const result = await service.read()
  assert.equal(result.source, 'fresh')
  assert.equal(result.value.version, '0.5.2')
})

await test('冷启动：刷新期间 inflight 为 1，结束后归零', async () => {
  const { state, refresh } = manualRefresh()
  const service = createVersionService({ refresh, coldTimeoutMs: 5000 })
  const pending = service.read()
  await Promise.resolve()
  assert.equal(service.inflight(), 1)
  state.resolvers[0].resolve(V1)
  await pending
  assert.equal(service.inflight(), 0)
})

await test('冷启动：超时后返回空值，source 为 timeout，且不挂住调用方', async () => {
  const { state, refresh } = manualRefresh()
  const service = createVersionService({ refresh, coldTimeoutMs: 10 })
  const result = await service.read()
  assert.equal(result.source, 'timeout')
  assert.equal(result.value, null)
  assert.equal(state.calls, 1)
})

await test('命中缓存：ttl 内再读不触发刷新', async () => {
  let clock = 1000
  let calls = 0
  const service = createVersionService({
    refresh: async () => { calls += 1; return V1 },
    now: () => clock,
  })
  await service.read()
  assert.equal(calls, 1)
  clock += 1000
  const second = await service.read()
  assert.equal(second.source, 'cache')
  assert.equal(calls, 1)
  assert.equal(second.value.version, '0.5.2')
})

await test('缓存过期：先返回旧值（stale），同时后台刷新', async () => {
  let clock = 1000
  const { state, refresh } = manualRefresh()
  const service = createVersionService({ refresh, now: () => clock, ttlMs: 100 })

  // 先灌一个值
  const cold = service.read()
  await Promise.resolve()
  state.resolvers[0].resolve(V1)
  await cold

  clock += 500
  const stale = await service.read()
  assert.equal(stale.source, 'stale')
  assert.equal(stale.value.version, '0.5.2')
  // 后台刷新已经被踢起来
  await Promise.resolve()
  assert.equal(state.calls, 2)
})

await test('刷新失败：保留上一次好值，并记下错误', async () => {
  let clock = 1000
  let attempt = 0
  const service = createVersionService({
    refresh: async () => {
      attempt += 1
      if (attempt === 1) return V1
      throw new Error('network down')
    },
    now: () => clock,
    ttlMs: 100,
  })

  await service.read()
  clock += 500
  await service.read()
  await service.settle()
  const after = await service.read()
  assert.equal(after.value.version, '0.5.2')
  assert.match(String(service.snapshot().lastError), /network down/)
})

await test('单飞：并发读只触发一次刷新', async () => {
  const { state, refresh } = manualRefresh()
  const service = createVersionService({ refresh, coldTimeoutMs: 5000 })
  const a = service.read()
  const b = service.read()
  const c = service.read()
  await Promise.resolve()
  assert.equal(state.calls, 1)
  state.resolvers[0].resolve(V1)
  const results = await Promise.all([a, b, c])
  for (const result of results) assert.equal(result.value.version, '0.5.2')
})

await test('invalidate: 清掉缓存后下次读重新刷新', async () => {
  let clock = 1000
  let calls = 0
  const service = createVersionService({
    refresh: async () => { calls += 1; return V1 },
    now: () => clock,
  })
  await service.read()
  assert.equal(calls, 1)
  service.invalidate()
  await service.read()
  assert.equal(calls, 2)
})

await test('snapshot: 汇总缓存年龄与最近错误，供 /api/jobs 类端点使用', async () => {
  let clock = 5000
  const service = createVersionService({
    refresh: async () => V1,
    now: () => clock,
  })
  await service.read()
  clock += 2000
  const snap = service.snapshot()
  assert.equal(snap.value.version, '0.5.2')
  assert.equal(snap.ageMs, 2000)
  assert.equal(snap.lastError, null)
})

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exit(1)