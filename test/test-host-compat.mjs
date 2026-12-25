/**
 * host-compat unit tests — host API fallbacks.
 *
 * Why: DSH is about to receive a major update. A renamed or missing host
 * service must degrade one capability, never abort plugin apply or break
 * every tool. These tests pin the fallback contract before wiring it into
 * lib/index.js.
 */
import assert from 'node:assert/strict'
import {
  createHostCompat,
  safeCall,
  safeGet,
  safeGuard,
  safeOn,
  safeRegisterRoute,
  safeRegisterTool,
  safeSection,
} from '../lib/host-compat.js'

let passed = 0
let failed = 0
const failures = []

async function test(name, fn) {
  try {
    await fn()
    passed += 1
    console.log(`  ok  ${name}`)
  } catch (error) {
    failed += 1
    failures.push({ name, error })
    console.log(`FAIL  ${name}`)
    console.log(`      ${error instanceof Error ? error.message.split('\n')[0] : String(error)}`)
  }
}

const silentLogger = { warn() {}, info() {}, error() {} }

console.log('test-host-compat.mjs')

await test('safeGet 把 ctx.get 抛错变成 unavailable 结果', () => {
  const compat = createHostCompat({ logger: silentLogger })
  const ctx = { get() { throw new Error('service renamed') } }
  let result
  assert.doesNotThrow(() => { result = safeGet(ctx, 'sessions', undefined, compat) })
  assert.equal(result.ok, false)
  assert.match(result.reason, /service renamed/)
  const entry = compat.snapshot().find((item) => item.capability === 'get:sessions')
  assert.equal(entry.status, 'unavailable')
})

await test('safeGet 把 undefined 与校验失败判为 unavailable', () => {
  const compat = createHostCompat({ logger: silentLogger })
  const empty = safeGet({ get: () => undefined }, 'webServer', undefined, compat)
  assert.equal(empty.ok, false)
  const invalid = safeGet({ get: () => ({}) }, 'tools', (svc) => typeof svc.register === 'function', compat)
  assert.equal(invalid.ok, false)
  assert.match(invalid.reason, /validate/)
})

await test('safeGet 正常时返回 service 并记录 ok', () => {
  const compat = createHostCompat({ logger: silentLogger })
  const service = { list() { return [] } }
  const result = safeGet({ get: () => service }, 'agents', undefined, compat)
  assert.equal(result.ok, true)
  assert.equal(result.service, service)
  assert.equal(compat.snapshot().find((item) => item.capability === 'get:agents').status, 'ok')
})

await test('safeRegisterTool 单工具失败不抛且记录 degraded，后续工具仍可注册', () => {
  const compat = createHostCompat({ logger: silentLogger })
  const registered = []
  const ctx = {
    effect(fn) { return fn() },
    tools: {
      register(tool) {
        if (tool.name === 'bad') throw new Error('ToolCompositionError: duplicate bad')
        registered.push(tool.name)
        return () => {}
      },
    },
  }
  assert.doesNotThrow(() => safeRegisterTool(ctx, { name: 'bad' }, compat, 'project-docs: bad'))
  assert.doesNotThrow(() => safeRegisterTool(ctx, { name: 'good' }, compat, 'project-docs: good'))
  assert.deepEqual(registered, ['good'])
  const entry = compat.snapshot().find((item) => item.capability.includes('tools.register'))
  assert.ok(entry, '应记录 tools.register 诊断')
  assert.equal(entry.status, 'degraded')
  assert.match(entry.reason, /ToolCompositionError/)
})

await test('safeGuard 在 tools.guard 缺失或抛错时不抛并记录 degraded', () => {
  const compat = createHostCompat({ logger: silentLogger })
  const missing = { effect(fn) { return fn() }, tools: {} }
  assert.doesNotThrow(() => safeGuard(missing, 'missing guard', () => undefined, compat))
  const throwing = { effect(fn) { return fn() }, tools: { guard() { throw new Error('guard API changed') } } }
  assert.doesNotThrow(() => safeGuard(throwing, 'throwing guard', () => undefined, compat))
  const entry = compat.snapshot().find((item) => item.capability === 'tools.guard')
  assert.equal(entry.status, 'degraded')
})

await test('safeGuard 返回 disposer 函数，可作为 Cordis effect 的返回值', () => {
  const compat = createHostCompat({ logger: silentLogger })
  const ctx = {
    effect(fn) {
      const result = fn()
      if (result !== undefined && result !== null && typeof result !== 'function') {
        throw new TypeError('Invalid effect')
      }
      return typeof result === 'function' ? result : () => {}
    },
    tools: { guard() { return () => {} } },
  }
  let result
  assert.doesNotThrow(() => { result = ctx.effect(() => safeGuard(ctx, 'guard', () => undefined, compat)) })
  assert.equal(typeof result, 'function')
})

await test('safeOn 吞掉同步异常，waterfall 出错后仍调用 next 一次', async () => {
  const compat = createHostCompat({ logger: silentLogger })
  let nextCalls = 0
  const wrapped = safeOn({ on() { return () => {} } }, 'agent/pre-step', () => { throw new Error('boom') }, compat)
  const result = await wrapped({ agent: {} }, () => { nextCalls += 1; return 'downstream' })
  assert.equal(nextCalls, 1)
  assert.equal(result, 'downstream')
  const entry = compat.snapshot().find((item) => item.capability === 'event:agent/pre-step')
  assert.equal(entry.status, 'degraded')
  assert.match(entry.reason, /boom/)
})

await test('safeOn 吞掉异步 reject，普通事件不向外抛', async () => {
  const compat = createHostCompat({ logger: silentLogger })
  const wrapped = safeOn({ on() { return () => {} } }, 'tools/result', async () => { throw new Error('async boom') }, compat)
  let result
  await assert.doesNotReject(async () => { result = await wrapped({}, {}) })
  assert.equal(result, undefined)
  const entry = compat.snapshot().find((item) => item.capability === 'event:tools/result')
  assert.equal(entry.status, 'degraded')
})

await test('safeOn 对已调用 next 后抛错不重复调用 next', async () => {
  const compat = createHostCompat({ logger: silentLogger })
  let nextCalls = 0
  const wrapped = safeOn({ on() { return () => {} } }, 'agent/pre-step', async (_payload, next) => {
    nextCalls += 1
    await next()
    throw new Error('after next')
  }, compat)
  await assert.doesNotReject(async () => wrapped({}, () => 'ok'))
  assert.equal(nextCalls, 1)
})

await test('safeOn 在 ctx 缺 on 时仍返回可调用 wrapped 且不抛', () => {
  const compat = createHostCompat({ logger: silentLogger })
  let wrapped
  assert.doesNotThrow(() => { wrapped = safeOn(null, 'tools/result', () => 'ok', compat) })
  assert.equal(typeof wrapped, 'function')
  assert.equal(typeof wrapped.dispose, 'function')
  assert.doesNotThrow(() => wrapped({}))
  const entry = compat.snapshot().find((item) => item.capability === 'event:tools/result')
  assert.equal(entry.status, 'degraded')
  assert.match(entry.reason, /ctx\.on/)
})

await test('safeRegisterRoute 在 webServer 缺失或重复注册时不抛', () => {
  const compat = createHostCompat({ logger: silentLogger })
  assert.doesNotThrow(() => safeRegisterRoute({ effect(fn) { return fn() } }, { kind: 'prefix', path: '/x' }, compat, 'route'))
  const throwing = { effect(fn) { return fn() }, webServer: { register() { throw new Error('duplicate route') } } }
  assert.doesNotThrow(() => safeRegisterRoute(throwing, { kind: 'prefix', path: '/x' }, compat, 'route'))
  const entry = compat.snapshot().find((item) => item.capability === 'webServer.register')
  assert.equal(entry.status, 'degraded')
})

await test('safeSection 在 section 缺失或抛错时不抛', () => {
  const compat = createHostCompat({ logger: silentLogger })
  assert.doesNotThrow(() => safeSection(undefined, { name: 'x', order: 1, text: 'x' }, compat))
  assert.doesNotThrow(() => safeSection({ section() { throw new TypeError('bad order') } }, { name: 'x', order: NaN, text: 'x' }, compat))
  const entry = compat.snapshot().find((item) => item.capability === 'systemPrompt.section')
  assert.equal(entry.status, 'degraded')
})

await test('safeCall 捕获同步与异步异常并返回 fallback', async () => {
  const compat = createHostCompat({ logger: silentLogger })
  assert.equal(safeCall('sync label', () => { throw new Error('sync') }, 'fallback', compat), 'fallback')
  const asyncResult = await safeCall('async label', async () => { throw new Error('async') }, 'fallback', compat)
  assert.equal(asyncResult, 'fallback')
  assert.equal(compat.snapshot().find((item) => item.capability === 'sync label').status, 'degraded')
})

await test('诊断快照有条目上限且是副本', () => {
  const compat = createHostCompat({ logger: silentLogger, limit: 5 })
  for (let i = 0; i < 12; i += 1) compat.record(`cap-${i}`, 'ok', '')
  const snapshot = compat.snapshot()
  assert.equal(snapshot.length, 5)
  snapshot[0].status = 'mutated'
  assert.notEqual(compat.snapshot()[0].status, 'mutated')
})

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) {
  for (const item of failures) console.error(`\n[${item.name}]\n${item.error instanceof Error ? item.error.stack : item.error}`)
  process.exit(1)
}
