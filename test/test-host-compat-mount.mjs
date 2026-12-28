/**
 * host-compat mount tests — plugin still loads when host capabilities degrade.
 *
 * Simulates a DSH major update that renamed/removed services or changed a
 * registration method. The plugin must keep its core document tools alive and
 * report what degraded in `project_docs status.host_compat`.
 */
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import * as store from '../lib/store.js'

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

function assertLossless(value, label) {
  assert.deepEqual(
    JSON.parse(JSON.stringify(value)),
    value,
    `${label} 含 undefined，宿主会报 value is not lossless JSON`,
  )
}

function fakeCtx(options = {}) {
  const registered = new Map()
  const sections = []
  const routes = []
  const guards = []
  const handlers = []
  const ctx = {
    effect(fn) {
      const dispose = fn()
      // Cordis rejects any effect result that is not a function, nullish, or thenable.
      if (dispose !== undefined && dispose !== null && typeof dispose !== 'function' && typeof dispose?.then !== 'function') {
        throw new TypeError('Invalid effect')
      }
      return () => {
        if (typeof dispose === 'function') dispose()
      }
    },
    get(service) {
      if (service === 'sessions' && options.sessionsThrows) throw new Error('sessions service renamed')
      if (service === 'systemPrompt') {
        if (options.noSystemPrompt) return undefined
        return {
          section(definition) {
            if (options.sectionThrows) throw new TypeError('section order changed')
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
        return {
          currentInitiator: () => options.initiator,
          list: () => options.agentsList ?? [],
          get: (id) => (options.agentsGet ?? {})[id],
        }
      }
      if (service === 'agentDefaultModel') {
        return { currentSelection: () => options.selection }
      }
      if (service === 'jobs') return options.jobs
      if (service === 'sessions') {
        return { get: (id) => (options.sessions ?? {})[id] }
      }
      return undefined
    },
    on(name, fn) {
      handlers.push({ name, fn })
      return () => {}
    },
    once() {
      return () => {}
    },
    emit() {},
    tools: {
      register(tool) {
        if (options.registerThrowsFor === tool.name) throw new Error(`ToolCompositionError: duplicate ${tool.name}`)
        registered.set(tool.name, tool)
        return () => registered.delete(tool.name)
      },
      ...(options.noGuard
        ? {}
        : {
            guard(fn) {
              if (options.guardThrows) throw new Error('tools.guard renamed')
              guards.push(fn)
              return () => {}
            },
          }),
      restrict() {
        return () => {}
      },
    },
    logger: { warn() {}, info() {}, error() {} },
  }
  if (!options.noWebServer) {
    ctx.webServer = {
      register(route) {
        if (options.routeThrows) throw new Error('duplicate route')
        routes.push(route)
        return () => {}
      },
      getOrigin() {
        return 'http://127.0.0.1:0'
      },
    }
  }
  return { ctx, registered, sections, routes, guards, handlers }
}

console.log('test-host-compat-mount.mjs')
const plugin = await import('../lib/index.js')

await test('宿主缺 webServer/systemPrompt、tools.guard 缺失、kb 注册抛错时 apply 不抛且核心工具仍注册', async () => {
  const { ctx, registered } = fakeCtx({
    noWebServer: true,
    noSystemPrompt: true,
    noGuard: true,
    registerThrowsFor: 'kb',
  })
  assert.doesNotThrow(() => plugin.apply(ctx, { humanGate: false,}))
  assert.ok(registered.has('project_docs'), 'project_docs 应继续注册')
  assert.ok(registered.has('project_docs_write'), 'project_docs_write 应继续注册')
  assert.equal(registered.has('kb'), false, '失败的工具不应被登记')
})

await test('宿主路由重复、systemPrompt.section 抛错、sessions 获取抛错时 apply 不抛', async () => {
  const { ctx, registered } = fakeCtx({
    routeThrows: true,
    sectionThrows: true,
    sessionsThrows: true,
  })
  assert.doesNotThrow(() => plugin.apply(ctx, { humanGate: false,}))
  assert.ok(registered.has('project_docs'))
  assert.ok(registered.has('project_docs_write'))
  assert.ok(registered.has('kb'))
})

await test('tools.guard 缺失时 status.host_compat 如实标记降级', async () => {
  const { ctx, registered } = fakeCtx({ noGuard: true, noWebServer: true })
  plugin.apply(ctx, { humanGate: false,})
  const status = await registered.get('project_docs').execute({ action: 'status' })
  assert.ok(Array.isArray(status.host_compat), 'status 应包含 host_compat 数组')
  const guard = status.host_compat.find((item) => item.capability === 'tools.guard')
  assert.ok(guard, `host_compat 缺 tools.guard：${JSON.stringify(status.host_compat)}`)
  assert.equal(guard.status, 'degraded')
  const route = status.host_compat.find((item) => item.capability === 'webServer.register')
  assert.ok(route, 'host_compat 缺 webServer.register')
  assert.equal(route.status, 'degraded')
})

await test('status 返回值是无损 JSON（不含 undefined）', async () => {
  const { ctx, registered } = fakeCtx({ noGuard: true, noWebServer: true })
  plugin.apply(ctx, { humanGate: false,})
  const status = await registered.get('project_docs').execute({ action: 'status' })
  assertLossless(status, 'status')
})

await test('agent/created 监听器收到畸形载荷也不向外抛', async () => {
  const { ctx, handlers } = fakeCtx()
  plugin.apply(ctx, { humanGate: false,})
  for (const entry of handlers.filter((item) => item.name === 'agent/created')) {
    assert.doesNotThrow(() => entry.fn(undefined), 'agent/created 监听器不应因空载荷抛错')
    assert.doesNotThrow(() => entry.fn({ agent: null }), 'agent/created 监听器不应因空 agent 抛错')
    assert.doesNotThrow(() => entry.fn({ agent: { id: 'a1' } }), 'agent/created 监听器不应因缺方法抛错')
  }
})

await test('路由显式声明 auth:"required"，不依赖已移除的 authorizeIndex', async () => {
  const { ctx, routes } = fakeCtx()
  plugin.apply(ctx, { humanGate: false,})
  assert.equal(routes.length, 1, '应注册一条 project-docs 路由')
  assert.equal(routes[0].auth, 'required')
})

await test('package.json 声明 engines.dsh >=0.2.3', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  assert.equal(pkg.engines?.dsh, '>=0.2.3')
})

await test('配置缺失且默认库为空时回退指针库，status 暴露 store_source', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'pd-mount-locator-'))
  const oldHome = process.env.DSH_HOME
  const oldPointer = process.env.DSH_PROJECT_DOCS_POINTER
  try {
    const real = path.join(root, 'real-store')
    mkdirSync(path.join(real, 'projects', 'p1'), { recursive: true })
    const pointer = path.join(root, 'pointer.json')
    writeFileSync(pointer, JSON.stringify({ storeDir: real }), 'utf8')
    process.env.DSH_HOME = path.join(root, 'profile')
    process.env.DSH_PROJECT_DOCS_POINTER = pointer
    const { ctx, registered } = fakeCtx()
    plugin.apply(ctx, { humanGate: false,})
    const status = await registered.get('project_docs').execute({ action: 'status' })
    assert.equal(status.store_source, 'pointer')
    assert.equal(status.store_dir, path.resolve(real))
    assert.equal(status.store_pointer_file, pointer)
  } finally {
    if (oldHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = oldHome
    if (oldPointer === undefined) delete process.env.DSH_PROJECT_DOCS_POINTER
    else process.env.DSH_PROJECT_DOCS_POINTER = oldPointer
    rmSync(root, { recursive: true, force: true })
  }
})

await test('status 暴露 environment_facts，机械提醒门禁在缺备份时拦截重启', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'pd-mount-mechanical-'))
  const oldHome = process.env.DSH_HOME
  const oldProfile = process.env.DSH_PROFILE_DIR
  try {
    process.env.DSH_HOME = path.join(root, 'home')
    process.env.DSH_PROFILE_DIR = path.join(root, 'profile')
    mkdirSync(process.env.DSH_PROFILE_DIR, { recursive: true })
    writeFileSync(path.join(process.env.DSH_PROFILE_DIR, 'cordis.patch.yml'), 'a: 1\n', 'utf8')
    const { ctx, registered, guards } = fakeCtx()
    plugin.apply(ctx, { humanGate: false, storeDir: path.join(root, 'store') })
    const status = await registered.get('project_docs').execute({ action: 'status' })
    assert.ok(status.environment_facts, 'status 应包含 environment_facts')
    assert.equal(status.environment_facts.profile.patch.exists, true)
    assert.ok(Array.isArray(status.environment_facts.secrets.files))
    const mechanical = guards[guards.length - 1]
    const decision = mechanical({ name: 'pwsh', arguments: { command: 'Stop-Process -Id 1234' }, agent: { id: 'a1' } })
    assert.equal(typeof decision, 'string')
    assert.match(decision, /^【nextAction】/)
    assert.match(decision, /隔离 worktree/)
  } finally {
    if (oldHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = oldHome
    if (oldProfile === undefined) delete process.env.DSH_PROFILE_DIR
    else process.env.DSH_PROFILE_DIR = oldProfile
    rmSync(root, { recursive: true, force: true })
  }
})

await test('status 暴露 task_bus 诊断：无 jobs 服务时为 local，并记入 host_compat', async () => {
  const { ctx, registered } = fakeCtx()
  plugin.apply(ctx, { humanGate: false, storeDir: path.join(tmpdir(), 'pd-task-bus-local-none') })
  const status = await registered.get('project_docs').execute({ action: 'status' })
  assert.equal(status.task_bus.host_jobs_available, false)
  assert.equal(status.task_bus.preferred_mode, 'local')
  const probe = status.host_compat.find((item) => item.capability === 'get:jobs')
  assert.ok(probe, `host_compat 缺 get:jobs：${JSON.stringify(status.host_compat)}`)
  assert.equal(probe.status, 'unavailable')
})

await test('status 暴露 task_bus 诊断：jobs.start 可用时优先 host', async () => {
  const { ctx, registered } = fakeCtx({ jobs: { start() { return 'job-1' } } })
  plugin.apply(ctx, { humanGate: false, storeDir: path.join(tmpdir(), 'pd-task-bus-host-ok') })
  const status = await registered.get('project_docs').execute({ action: 'status' })
  assert.equal(status.task_bus.host_jobs_available, true)
  assert.equal(status.task_bus.preferred_mode, 'host')
  const probe = status.host_compat.find((item) => item.capability === 'get:jobs')
  assert.ok(probe, 'host_compat 缺 get:jobs')
  assert.equal(probe.status, 'ok')
})

await test('jobs 服务形状不符时安全降级并记录，不影响注册', () => {
  const { ctx, registered } = fakeCtx({ jobs: { start: 'not-a-function' } })
  assert.doesNotThrow(() => plugin.apply(ctx, { humanGate: false, storeDir: path.join(tmpdir(), 'pd-task-bus-bad-shape') }))
  assert.ok(registered.has('project_docs'))
})

await test('remember/recall 工具动作读写 L1 账本，压缩事件进入 status', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'pd-mount-memory-'))
  try {
    const storeDir = path.join(root, 'store')
    await store.createProject(storeDir, { id: 'demo', title: 'Demo', seed: false })
    const { ctx, registered, handlers } = fakeCtx()
    plugin.apply(ctx, { humanGate: false, storeDir })
    const written = await registered.get('project_docs_write').execute({
      action: 'remember',
      project: 'demo',
      text: '采用五层记忆架构',
      memory_kind: 'decision',
      source_refs: ['m62575'],
    })
    assertLossless(written, 'remember')
    assert.equal(written.action, 'remember')
    assert.equal(written.created, true)
    const replaced = await registered.get('project_docs_write').execute({
      action: 'remember',
      project: 'demo',
      text: '采用分层记忆架构（含 L1/L3/L4）',
      memory_kind: 'decision',
      source_refs: ['m62575'],
      supersedes: written.fact.id,
    })
    assertLossless(replaced, 'remember with supersedes')
    assert.equal(replaced.created, true)
    assert.equal(replaced.supersededFact.id, written.fact.id)
    const recalled = await registered.get('project_docs').execute({
      action: 'recall',
      project: 'demo',
      query: '分层记忆',
    })
    assertLossless(recalled, 'recall')
    assert.equal(recalled.action, 'recall')
    assert.equal(recalled.facts.length, 1)
    assert.match(recalled.ref_hint, /m62575/)
    const compactionHandlers = handlers.filter((item) => item.name === 'compaction/end')
    assert.ok(compactionHandlers.length >= 1, '应注册 compaction/end 观测器')
    for (const entry of compactionHandlers) {
      await entry.fn({ compactionId: 'c1', shadowedTokenCount: 2048 })
    }
    const status = await registered.get('project_docs').execute({ action: 'status' })
    assert.equal(status.memory_compaction.ends, 1)
    assert.equal(status.memory_compaction.unexpectedEnds, 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

await test('门禁卡片动作与运行时 guard 生效，且同一张卡最多拦两次', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'pd-mount-gates-'))
  try {
    const storeDir = path.join(root, 'store')
    await store.createProject(storeDir, { id: 'demo', title: 'Demo', seed: false })
    const { ctx, registered, guards } = fakeCtx({ initiator: { id: 'a1' } })
    plugin.apply(ctx, { humanGate: false, storeDir })
    await registered.get('project_docs_write').execute({ action: 'bind_project', project: 'demo' })
    const saved = await registered.get('project_docs_write').execute({
      action: 'save_gate_card',
      project: 'demo',
      gate_id: 'no-tag',
      gate_title: '不要手写 tag',
      gate_check: 'command-regex',
      gate_pattern: 'git\\s+tag',
      gate_message: '发布由脚本统一打 tag',
    })
    assertLossless(saved, 'save_gate_card')
    assert.equal(saved.action, 'save_gate_card')
    assert.equal(saved.card.id, 'no-tag')
    const listed = await registered.get('project_docs').execute({ action: 'list_gate_cards', project: 'demo' })
    assertLossless(listed, 'list_gate_cards')
    assert.equal(listed.cards.length, 1)
    const execution = { name: 'pwsh', arguments: { command: 'git tag --list' }, agent: { id: 'a1' } }
    let hit
    let gateGuard
    for (const guard of guards) {
      let decision
      try {
        decision = guard(execution)
      } catch {
        decision = undefined
      }
      if (typeof decision === 'string' && decision.includes('门禁卡片')) {
        hit = decision
        gateGuard = guard
        break
      }
    }
    assert.ok(hit, '应有一条 gate cards guard 命中')
    assert.match(hit, /no-tag/)
    const second = gateGuard(execution)
    assert.equal(typeof second, 'string')
    assert.equal(gateGuard(execution), undefined, '同一张卡第三次应放行，避免永久锁死')
    const removed = await registered.get('project_docs_write').execute({ action: 'remove_gate_card', project: 'demo', gate_id: 'no-tag' })
    assertLossless(removed, 'remove_gate_card')
    assert.equal(removed.removed, true)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

await test('status.environment_facts.cwd 优先使用当前会话绑定的项目目录', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'pd-mount-env-cwd-'))
  try {
    const storeDir = path.join(root, 'store')
    const projectCwd = path.join(root, 'project')
    mkdirSync(storeDir, { recursive: true })
    mkdirSync(projectCwd, { recursive: true })
    writeFileSync(
      path.join(storeDir, 'bindings.json'),
      JSON.stringify({ a1: { projectId: 'demo', cwd: projectCwd, at: new Date().toISOString() } }),
      'utf8',
    )
    const { ctx, registered } = fakeCtx({ initiator: { id: 'a1' } })
    plugin.apply(ctx, { humanGate: false, storeDir })
    const status = await registered.get('project_docs').execute({ action: 'status' })
    assert.equal(status.environment_facts.cwd, projectCwd)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) {
  for (const item of failures) console.error(`\n[${item.name}]\n${item.error instanceof Error ? item.error.stack : item.error}`)
}
process.exit(failed > 0 ? 1 : 0)
