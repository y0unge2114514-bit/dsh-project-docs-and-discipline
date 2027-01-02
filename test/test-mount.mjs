/**
 * Mount test — prove `lib/index.js` can be loaded and applied at all.
 *
 * WHY THIS EXISTS
 * ---------------
 * A missing import (`WRITE_TOOLS`) shipped once and took the entire session
 * down: the skill-gate guard threw a `ReferenceError` on *every* tool call, so
 * the agent could not even read the file it needed to fix. The unit tests were
 * all green, because they only exercise pure modules and never load `index.js`.
 *
 * The `kb-mount-smoke.mjs` script did catch it — but only when someone ran it by
 * hand, and nobody did after wiring the guard. This file exists so the check
 * runs as part of `npm test`: a plugin that cannot mount must fail CI, not the
 * user's conversation.
 *
 * What it asserts, in order of how badly each failure hurts:
 *   1. importing the module does not throw at load time
 *   2. `apply(fakeCtx)` completes without throwing
 *   3. the tools that must exist are registered
 *   4. every registered tool's schema is a usable object
 *   5. the discipline prompt was injected
 *   6. the HTTP route was registered
 *   7. `apply` works with no config and with every gate disabled
 */
import assert from 'node:assert/strict'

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

/** A fake Cordis context that mirrors exactly what `apply` touches. */
function fakeCtx(options = {}) {
  const registered = new Map()
  const sections = []
  const routes = []
  const effects = []
  const guards = []
  const handlers = []
  const ctx = {
    effect(fn, label) {
      effects.push(label)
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
        return {
          currentInitiator: () => options.initiator,
          list: () => options.agentsList ?? [],
          get: (id) => (options.agentsGet ?? {})[id],
        }
      }
      if (service === 'agentDefaultModel') {
        return { currentSelection: () => options.selection }
      }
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
        registered.set(tool.name, tool)
        return () => registered.delete(tool.name)
      },
      guard(fn) {
        guards.push(fn)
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
    logger: {
      warn() {},
      info() {},
      error() {},
    },
  }
  return { ctx, registered, sections, routes, effects, guards, handlers }
}

console.log('test-mount.mjs')

/* ------------------------------------------------------- 1. module load */

let plugin
await test('模块可被 import，加载期不抛异常', async () => {
  plugin = await import('../lib/index.js')
  assert.equal(typeof plugin.apply, 'function', 'apply 必须是函数')
  assert.equal(plugin.name, 'project-docs')
  assert.ok(Array.isArray(plugin.inject))
})

/* -------------------------------------------------------- 2. plain apply */

await test('apply(fakeCtx) 不抛异常', async () => {
  const { ctx } = fakeCtx()
  assert.doesNotThrow(() => plugin.apply(ctx, { humanGate: false,}))
})

await test('三个工具都注册了', async () => {
  const { ctx, registered } = fakeCtx()
  plugin.apply(ctx, { humanGate: false,})
  for (const tool of ['project_docs', 'project_docs_write', 'kb']) {
    assert.ok(registered.has(tool), `${tool} 未注册；已注册：${[...registered.keys()].join(', ')}`)
  }
})

await test('每个工具的 schema 是可用的 object', async () => {
  const { ctx, registered } = fakeCtx()
  plugin.apply(ctx, { humanGate: false,})
  for (const [name, tool] of registered) {
    assert.equal(typeof tool.description, 'string', `${name} 缺 description`)
    assert.ok(tool.description.length > 20, `${name} 的 description 太短`)
    assert.equal(tool.parameters?.type, 'object', `${name} 的 parameters 不是 object schema`)
    assert.ok(Array.isArray(tool.parameters?.required), `${name} 缺 required 列表`)
    assert.equal(typeof tool.execute, 'function', `${name} 缺 execute`)
  }
})

await test('纪律提示已注入系统提示', async () => {
  const { ctx, sections } = fakeCtx()
  plugin.apply(ctx, { humanGate: false,})
  assert.ok(
    sections.some((section) => section.name === 'project-docs-discipline'),
    `未注入纪律段；实际：${sections.map((s) => s.name).join(', ')}`,
  )
})

await test('HTTP 路由已注册', async () => {
  const { ctx, routes } = fakeCtx()
  plugin.apply(ctx, { humanGate: false,})
  assert.ok(routes.length >= 1, '没有注册任何路由')
  assert.ok(routes.some((route) => route.path === '/project-docs'), '缺 /project-docs 路由')
})

/* ------------------------------------------------- 3. guards are callable */

await test('注册的 guard 都能被调用而不抛异常', async () => {
  // This is the exact failure that shipped: a guard referencing an undefined
  // symbol only throws when *invoked*, which is every tool call in real use.
  const { ctx, guards } = fakeCtx({ initiator: { id: 'agent-x' } })
  plugin.apply(ctx, { humanGate: false,})
  assert.ok(guards.length > 0, '没有注册任何 guard')

  const fakeExecution = {
    name: 'read',
    callId: 'call-1',
    arguments: { file_path: 'D:\\work\\example.txt' },
    agent: { id: 'agent-x', steer() {} },
  }
  for (let i = 0; i < guards.length; i += 1) {
    const guard = guards[i]
    let result
    assert.doesNotThrow(() => {
      result = guard(fakeExecution)
    }, `第 ${i + 1} 个 guard 调用时抛异常`)
    assert.ok(
      result === undefined || typeof result === 'string' || (typeof result === 'object' && result !== null),
      `第 ${i + 1} 个 guard 返回值类型异常：${typeof result}`,
    )
  }
})

await test('guard 对写工具也不抛异常', async () => {
  const { ctx, guards } = fakeCtx({ initiator: { id: 'agent-y' } })
  plugin.apply(ctx, { humanGate: false,})
  const writeExecution = {
    name: 'write',
    callId: 'call-2',
    arguments: { file_path: 'D:\\work\\example.js', content: 'const a = 1' },
    agent: { id: 'agent-y', steer() {} },
  }
  for (let i = 0; i < guards.length; i += 1) {
    assert.doesNotThrow(() => guards[i](writeExecution), `第 ${i + 1} 个 guard 对 write 抛异常`)
  }
})

/* ------------------------------------- 3b. long command guard is wired */
// The long-command gate exists so a slow foreground command cannot hold the whole
// turn hostage. These two cases pin the wiring (not just the pure logic): the guard
// must actually be registered, must fire on a naked `npm install`, and must stay out
// of the way once the caller passes the background parameter.
function longCommandVerdict(guards, execution) {
  const messages = []
  for (const guard of guards) {
    const result = guard(execution)
    if (typeof result === 'string' && result.includes('长命令')) messages.push(result)
  }
  return messages
}

await test('长命令门禁：前台 npm install 被打回并给出后台改法', async () => {
  const { ctx, guards } = fakeCtx({ initiator: { id: 'agent-long' } })
  plugin.apply(ctx, { humanGate: false,})
  const messages = longCommandVerdict(guards, {
    name: 'pwsh',
    callId: 'call-long',
    arguments: { command: 'npm install' },
    agent: { id: 'agent-long', steer() {} },
  })
  assert.ok(messages.length > 0, '前台 npm install 没有被任何 guard 打回')
  assert.match(messages[0], /run_in_background: true/, messages[0])
  assert.match(messages[0], /timeoutMs: 30000/, messages[0])
})

await test('长命令门禁：带 run_in_background 或 30 秒超时后放行', async () => {
  const cases = [
    { command: 'npm install', run_in_background: true },
    { command: 'pnpm build', timeoutMs: 30000 },
    { command: 'git status' },
  ]
  for (const args of cases) {
    const { ctx, guards } = fakeCtx({ initiator: { id: 'agent-long-ok' } })
    plugin.apply(ctx, { humanGate: false,})
    const messages = longCommandVerdict(guards, {
      name: 'pwsh',
      callId: 'call-long-ok',
      arguments: args,
      agent: { id: 'agent-long-ok', steer() {} },
    })
    assert.deepEqual(messages, [], `不该打回：${JSON.stringify(args)}`)
  }
})

await test('长命令门禁覆盖当前 Harness 的 fl_bash / run_code（旧实现只认 pwsh/batch/terminal）', async () => {
  const { ctx, guards } = fakeCtx({ initiator: { id: 'agent-long-fl' } })
  plugin.apply(ctx, { humanGate: false })
  const long = [{
    name: 'fl_bash', callId: 'call-fl', arguments: { command: 'npm install' }, agent: { id: 'agent-long-fl', steer() {} },
  }, {
    name: 'run_code', callId: 'call-rc', arguments: { code: 'npm install && npm run build' }, agent: { id: 'agent-long-rc', steer() {} },
  }]
  for (const execution of long) {
    const messages = longCommandVerdict(guards, execution)
    assert.ok(messages.length > 0, execution.name + ' 的前台长命令没有被拦截')
  }
})

await test('长命令门禁：longCommandGuard: false 时完全关闭', async () => {
  const { ctx, guards } = fakeCtx({ initiator: { id: 'agent-long-off' } })
  plugin.apply(ctx, { humanGate: false, longCommandGuard: false })
  const messages = longCommandVerdict(guards, {
    name: 'pwsh',
    callId: 'call-long-off',
    arguments: { command: 'npm install' },
    agent: { id: 'agent-long-off', steer() {} },
  })
  assert.deepEqual(messages, [], '关掉开关后仍在打回')
})

/* ---------------------------------- 3c. compiler-first guard is wired */
// The gate exists because a failed command already carries the line number, yet a
// weak model still answers a syntax error by reading the file character by
// character. These cases pin the end-to-end wiring: a syntax error observed through
// `tools/result` must make the very next `read` come back with the checker command.
const SEP = String.fromCharCode(92)
const SYNTAX_FILE = 'D:' + SEP + 'work' + SEP + 'a.js'

await test('预算阻塞时固定裁决问答可达，附加语句和普通调用仍被拒', async () => {
  const agent = { id: 'budget-decision' }
  const fixture = fakeCtx({ initiator: agent })
  const { ctx, guards, handlers } = fixture
  plugin.apply(ctx, { humanGate: false, disciplineGuard: false, circuitBreaker: false })
  for (let i = 0; i < 6; i++) for (const h of handlers.filter(x => x.name === 'tools/result')) {
    await h.fn({ agent, name: 'read', callId: 'failure-' + i, arguments: {} }, { isError: true })
  }
  const check = (code, timeoutMs = 30000) => guards.map(g => g({ agent, name: 'run_code', arguments: { code, timeoutMs } })).filter(Boolean).join(' ')
  const question = 'inspect(await tools.ask_user_question({"questions":[{"id":"progress-decision","question":"无进展中断：请查看上方复盘记录，决定下一步。","options":[{"label":"继续（推荐）"},{"label":"换方案"},{"label":"停止"}]}]}))'
  assert.match(check('1'), /无进展预算/)
  assert.equal(check(question, 600000), '')
  assert.match(check(question + ';true'), /无进展预算/)
  const { registered } = fixture
  for (let i = 1; i <= 3; i++) {
    const result = await registered.get('project_docs_write').execute({ action: 'retro_report', attempts: '已核对实际执行结果及等待时间', hypothesis: '计时窗口重复记录人工等待' + i, next_approach: '下一步分离等待计时并逐项核对' + i })
    assert.equal(result.ok, true)
  }
  for (let i = 0; i < 6; i++) for (const h of handlers.filter(x => x.name === 'tools/result')) {
    await h.fn({ agent, name: 'read', callId: 'failure-' + i, arguments: {} }, { isError: true })
  }
  const dynamic = check('1').split(String.fromCharCode(10)).at(-1)
  for (let i = 1; i <= 3; i++) assert.ok(dynamic.includes('人工等待' + i))
  assert.equal(check(dynamic, 600000), '')
  assert.match(check(dynamic + ';true'), /无进展预算/)
  assert.match(check(dynamic.replace('人工等待1', '其他文字')), /无进展预算/)
  const args = JSON.parse(dynamic.slice('inspect(await tools.ask_user_question('.length, -2))
  const answer = async (label, id = 'progress-decision') => {
    for (const h of handlers.filter(x => x.name === 'tools/result')) {
      await h.fn({ agent, name: 'ask_user_question', arguments: args }, { value: { answers: [{ id, selected: [label] }] } })
    }
  }
  await answer('停止')
  await answer('继续（推荐）', 'other')
  assert.match(check('1'), /无进展预算/)
  await answer('继续（推荐）')
  assert.doesNotMatch(check('1'), /无进展预算/)
})

function compilerVerdict(guards, execution) {
  const messages = []
  for (const guard of guards) {
    const result = guard(execution)
    if (typeof result === 'string' && result.includes('编译器优先')) messages.push(result)
  }
  return messages
}

await test('编译器优先：命令报过语法错后，下一次 read 被打回并给出检查命令', async () => {
  const { ctx, guards, handlers } = fakeCtx({ initiator: { id: 'agent-syntax' } })
  plugin.apply(ctx, { humanGate: false,})
  const observers = handlers.filter((entry) => entry.name === 'tools/result')
  assert.ok(observers.length > 0, '没有订阅 tools/result')

  // 一条失败的检查命令：真实结果形状是 { content: [{ type, text }], isError }。
  for (const observer of observers) {
    await observer.fn(
      { name: 'pwsh', callId: 'call-1', agent: { id: 'agent-syntax' } },
      {
        content: [{ type: 'text', text: SYNTAX_FILE + ":12\n    }\nSyntaxError: missing ) after argument list" }],
        isError: true,
      },
    )
  }

  const messages = compilerVerdict(guards, {
    name: 'read',
    callId: 'call-2',
    arguments: { file_path: SYNTAX_FILE },
    agent: { id: 'agent-syntax', steer() {} },
  })
  assert.ok(messages.length > 0, '报了语法错之后的 read 没有被拦')
  assert.match(messages[0], /node --check/, messages[0])
  assert.match(messages[0], /1\/5/, messages[0])
})

await test('编译器优先：跑过检查命令就解除，之后的 read 放行', async () => {
  const { ctx, guards, handlers } = fakeCtx({ initiator: { id: 'agent-syntax-ok' } })
  plugin.apply(ctx, { humanGate: false,})
  const observers = handlers.filter((entry) => entry.name === 'tools/result')
  for (const observer of observers) {
    await observer.fn(
      { name: 'pwsh', agent: { id: 'agent-syntax-ok' } },
      { content: [{ type: 'text', text: 'SyntaxError: Unexpected token }' }], isError: true },
    )
  }
  // 先跑检查命令
  for (const guard of guards) {
    guard({ name: 'pwsh', callId: 'c-check', arguments: { command: 'node --check ' + SYNTAX_FILE }, agent: { id: 'agent-syntax-ok' } })
  }
  const messages = compilerVerdict(guards, {
    name: 'read',
    callId: 'c-read',
    arguments: { file_path: SYNTAX_FILE },
    agent: { id: 'agent-syntax-ok', steer() {} },
  })
  assert.deepEqual(messages, [], '跑过 node --check 之后仍在打回')
})

await test('编译器优先：compilerFirstGuard: false 时完全关闭', async () => {
  const { ctx, guards, handlers } = fakeCtx({ initiator: { id: 'agent-syntax-off' } })
  plugin.apply(ctx, { humanGate: false, compilerFirstGuard: false })
  const observers = handlers.filter((entry) => entry.name === 'tools/result')
  for (const observer of observers) {
    await observer.fn(
      { name: 'pwsh', agent: { id: 'agent-syntax-off' } },
      { content: [{ type: 'text', text: 'SyntaxError: missing ) after argument list' }], isError: true },
    )
  }
  const messages = compilerVerdict(guards, {
    name: 'read',
    callId: 'c-read-off',
    arguments: { file_path: SYNTAX_FILE },
    agent: { id: 'agent-syntax-off', steer() {} },
  })
  assert.deepEqual(messages, [], '关掉开关后仍在打回')
})

await test('重复读取：同一文件内容没变时第二次 read 被打回，写操作后放行', async () => {
  const { ctx, guards, handlers } = fakeCtx({ initiator: { id: 'agent-repeat' } })
  plugin.apply(ctx, { humanGate: false,})
  const observers = handlers.filter((entry) => entry.name === 'tools/result')
  const REPORT_FILE = 'D:' + SEP + 'work' + SEP + 'b.mjs'
  const readResult = { content: [{ type: 'text', text: 'export const x = 1' }], isError: false }

  // 第一条 read 的真实结果被观察到
  for (const observer of observers) {
    await observer.fn({ name: 'read', agent: { id: 'agent-repeat' }, arguments: { file_path: REPORT_FILE } }, readResult)
  }
  const messages = []
  for (const guard of guards) {
    const result = guard({
      name: 'read',
      callId: 'c-read-repeat',
      arguments: { file_path: REPORT_FILE },
      agent: { id: 'agent-repeat', steer() {} },
    })
    if (typeof result === 'string' && result.includes('重复读取')) messages.push(result)
  }
  assert.ok(messages.length > 0, '第二次读同一个没变过的文件没有被拦')
  assert.match(messages[0], /grep/, messages[0])

  // 中间发生过写操作 → 内容可能变了，必须放行
  for (const observer of observers) {
    await observer.fn({ name: 'write', agent: { id: 'agent-repeat' }, arguments: { file_path: REPORT_FILE } }, readResult)
  }
  let blockedAfterWrite = 0
  for (const guard of guards) {
    const result = guard({
      name: 'read',
      callId: 'c-read-after-write',
      arguments: { file_path: REPORT_FILE },
      agent: { id: 'agent-repeat', steer() {} },
    })
    if (typeof result === 'string' && result.includes('重复读取')) blockedAfterWrite += 1
  }
  assert.equal(blockedAfterWrite, 0, '写操作之后仍在拦重复读')
})

await test('重复读取：repeatReadGuard: false 时完全关闭', async () => {
  const { ctx, guards, handlers } = fakeCtx({ initiator: { id: 'agent-repeat-off' } })
  plugin.apply(ctx, { humanGate: false, repeatReadGuard: false })
  const observers = handlers.filter((entry) => entry.name === 'tools/result')
  const file = 'D:' + SEP + 'work' + SEP + 'c.md'
  for (const observer of observers) {
    await observer.fn({ name: 'read', agent: { id: 'agent-repeat-off' }, arguments: { file_path: file } }, { content: [{ type: 'text', text: '# doc' }] })
  }
  let blocked = 0
  for (const guard of guards) {
    const result = guard({ name: 'read', arguments: { file_path: file }, agent: { id: 'agent-repeat-off', steer() {} } })
    if (typeof result === 'string' && result.includes('重复读取')) blocked += 1
  }
  assert.equal(blocked, 0, '关掉开关后仍在拦重复读')
})

await test('工具台账：tools/result 累加后 status 与 tool_stats 能看到数字', async () => {
  const { ctx, handlers, registered } = fakeCtx({ initiator: { id: 'agent-metrics' } })
  plugin.apply(ctx, { humanGate: false,})
  const observers = handlers.filter((entry) => entry.name === 'tools/result')
  for (const observer of observers) {
    await observer.fn({ name: 'read', agent: { id: 'agent-metrics' }, arguments: { file_path: 'D:' + SEP + 'work' + SEP + 'd.txt' } }, {
      content: [{ type: 'text', text: 'hello' }],
    })
  }
  const readTool = registered.get('project_docs')
  const status = await readTool.execute({ action: 'status' })
  assert.match(String(status.tool_stats), /read/, 'status 里没有工具统计')
  const stats = await readTool.execute({ action: 'tool_stats' })
  assert.equal(stats.calls, 1, '调用次数没被记下来')
  assert.ok(Array.isArray(stats.rows) && stats.rows[0].tool === 'read', '统计行不对')
})

await test('guard denials do not trip the breaker; actual failures still do', async () => {
  const fs = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const storeDir = await fs.mkdtemp(join(tmpdir(), 'pd-refusal-test-'))
  try {
    const agent = { id: 'agent-refusal', steer() {} }
    const { ctx, guards, handlers } = fakeCtx({ initiator: agent })
    plugin.apply(ctx, { humanGate: false, storeDir, disciplineGuard: false, projectBinding: false, planGate: false, claimGuard: false, requireDocsBeforeWrite: false, skillGate: false })
    const observers = handlers.filter(({ name }) => name === 'tools/result')
    const args = { file_path: 'lib/fixture.js', content: 'export {}' }
    const dispatch = async (execution, text) => {
      const result = { isError: true, content: [{ type: 'text', text }] }
      for (const { fn } of observers) await fn(execution, result)
    }
    const breakerFiles = async () => fs.readdir(join(storeDir, '.breakers')).catch((error) => {
      if (error.code === 'ENOENT') return []
      throw error
    })
    for (const callId of ['denied-first', 'denied-second']) {
      const execution = { agent, name: 'write', callId, arguments: args }
      let refusal
      for (const guard of guards) {
        refusal = guard(execution)
        if (typeof refusal === 'string') break
      }
      assert.equal(typeof refusal, 'string', 'fixture must reach a refusing guard')
      await dispatch(execution, `Error: ${refusal}`)
    }
    assert.deepEqual(await breakerFiles(), [], 'a pre-execution denial must not trip the breaker')
    for (const callId of ['failed-first', 'failed-second']) {
      await dispatch({ agent, name: 'write', callId, arguments: args }, 'Error: fixture write failed: disk unavailable')
    }
    assert.equal((await breakerFiles()).length, 1, 'two identical execution failures still trip the breaker')
  } finally {
    await fs.rm(storeDir, { recursive: true, force: true })
  }
})

/* ------------------------------------------------- 4. guards fail open */

await test('guard 内部抛错时放行本次调用（fail-open）', async () => {
  // A guard sits in front of *every* tool execution, so one throwing gate kills
  // the whole tool channel — including `read`, which is the tool you would need
  // to diagnose it. A gate may veto a call or say nothing; it may never escalate
  // a bug in itself into a session that cannot act at all.
  const { ctx, guards } = fakeCtx({ initiator: { id: 'agent-z' } })
  plugin.apply(ctx, { humanGate: false,})
  assert.ok(guards.length > 0, '没有注册任何 guard')

  // Make every guard explode by removing the agent's session and any object the
  // guards reach through. Whatever the cause, the wrappers must absorb it.
  const hostile = {
    name: 'read',
    callId: 'call-boom',
    arguments: { file_path: 'D:\\work\\example.txt' },
    get agent() {
      throw new Error('boom: agent 已失效')
    },
  }
  for (let i = 0; i < guards.length; i += 1) {
    let result
    assert.doesNotThrow(() => {
      result = guards[i](hostile)
    }, `第 ${i + 1} 个 guard 把异常泄漏给了调用方`)
    assert.equal(result, undefined, `第 ${i + 1} 个 guard 抛错后应放行（返回 undefined）`)
  }
})

/* ------------------------------------------------------- 5. config shapes */

await test('所有门禁关闭时也能挂载', async () => {
  const { ctx, registered } = fakeCtx()
  const allOff = {
    disciplinePrompt: false,
    disciplineGuard: false,
    claimGuard: false,
    supervisor: false,
    requireDocsBeforeWrite: false,
    timeoutGuard: false,
    linkGuard: false,
    circuitBreaker: false,
    proofGate: false,
    workflowPrompt: false,
    planGate: false,
    skillGate: false,
    humanGate: false,
  }
  assert.doesNotThrow(() => plugin.apply(ctx, allOff))
  assert.ok(registered.has('project_docs'), '关掉门禁后工具仍应注册')
})

await test('storeDir 配置被接受', async () => {
  const { ctx } = fakeCtx()
  assert.doesNotThrow(() => plugin.apply(ctx, { humanGate: false, storeDir: 'D:\\work\\docs' }))
})

/* ------------------------------------------- 4b. version / update surface */

await test('版本接口与更新接口都已挂在同一个 prefix 路由上', async () => {
  // 路由是按前缀注册的（`{ kind: 'prefix', path: '/project-docs' }`），
  // 不是逐条路径注册 —— 所以只能断言 prefix 存在，接口由真实请求验证。
  const { ctx, routes } = fakeCtx()
  plugin.apply(ctx, { humanGate: false,})
  const prefix = routes.find((route) => route.path === '/project-docs')
  assert.ok(prefix, `未注册 /project-docs 路由；已注册：${routes.map((r) => r.path).join(', ')}`)
  assert.equal(typeof prefix.handler, 'function', '/project-docs 路由缺少 handler')
})

await test('更新接口在没有 confirm 时拒绝执行', async () => {
  // 拉取新版会动插件自己的源码，必须由用户显式确认，不能由页面加载或误点触发。
  const { ctx, routes } = fakeCtx()
  plugin.apply(ctx, { humanGate: false,})
  const prefix = routes.find((route) => route.path === '/project-docs')
  const calls = []
  const request = {
    method: 'POST',
    url: '/project-docs/api/update',
    headers: { 'sec-fetch-site': 'same-origin', 'x-project-docs': '1' },
    async *[Symbol.asyncIterator]() {
      yield Buffer.from(JSON.stringify({ confirm: false }))
    },
  }
  const response = {
    statusCode: 0,
    setHeader() {},
    end(text) { calls.push({ status: this.statusCode, text }) },
  }
  await prefix.handler(request, response)
  assert.equal(response.statusCode, 400, `没有 confirm 时应返回 400，实际 ${response.statusCode}`)
  assert.match(String(calls[0]?.text ?? ''), /confirm_required/)
})

await test('客户端面板带有版本徽章与拉取按钮', async () => {
  const { readFile } = await import('node:fs/promises')
  const text = await readFile(new URL('../lib/client.js', import.meta.url), 'utf8')
  assert.match(text, /version\.badge/, '缺少版本徽章文案')
  assert.match(text, /version\.update/, '缺少拉取新版按钮文案')
  assert.match(text, /apiGet\('version'\)/, '面板没有调用版本接口')
})

await test('客户端会上报自己的构建号，宿主能把它记下来', async () => {
  // WHY: 改了 lib/client.js 之后，浏览器/桌面窗口可能仍在跑旧 bundle（缓存、
  // 未重载、或宿主按旧 rev 服务）。只看磁盘文件无法判断窗口里到底是哪一版，
  // 于是让客户端主动上报构建号：文件里有了记录，才证明「窗口执行的是这版代码」。
  const { mkdtemp, readFile, rm } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const dir = await mkdtemp(join(tmpdir(), 'pd-beacon-'))
  try {
    const { ctx, routes } = fakeCtx()
    plugin.apply(ctx, { humanGate: false, storeDir: dir })
    const prefix = routes.find((route) => route.path === '/project-docs')
    const calls = []
    const request = {
      method: 'POST',
      url: '/project-docs/api/beacon',
      headers: { 'sec-fetch-site': 'same-origin', 'x-project-docs': '1' },
      async *[Symbol.asyncIterator]() {
        yield Buffer.from(JSON.stringify({ build: 'build-test-1', surface: 'desktop' }))
      },
    }
    const response = {
      statusCode: 0,
      setHeader() {},
      end(text) { calls.push({ status: this.statusCode, text }) },
    }
    await prefix.handler(request, response)
    assert.equal(response.statusCode, 200, `上报应返回 200，实际 ${response.statusCode}`)
    const log = await readFile(join(dir, '.client-build.jsonl'), 'utf8')
    assert.match(log, /build-test-1/, '宿主没有把构建号写进 .client-build.jsonl')
    assert.match(log, /desktop/, '宿主没有记下客户端形态')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('项目确认：绑定结果写进 bindings.json，且能记下「不建文档」', async () => {
  // WHY: 项目归属靠猜是「十个项目被并进一个文档」的根源。门禁拦下来之后，人类
  // 的答案必须有地方落盘 —— 只放内存等于进程一重启又问一遍。
  const { mkdtemp, readFile, rm } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const dir = await mkdtemp(join(tmpdir(), 'pd-bind-'))
  try {
    const { ctx, registered } = fakeCtx({ initiator: { id: 'agent-bind' }, sessions: { 'agent-bind': { header: { cwd: 'D:\\work' } } } })
    plugin.apply(ctx, { humanGate: false, storeDir: dir })
    const writeTool = registered.get('project_docs_write')
    assert.ok(writeTool !== undefined, '没有注册 project_docs_write')
    const result = await writeTool.execute({ action: 'bind_project', project: 'none' })
    assert.equal(result.binding.projectId, 'none')
    const file = await readFile(join(dir, 'bindings.json'), 'utf8')
    assert.match(file, /agent-bind/, 'bindings.json 里没有这个会话')
    assert.match(file, /"projectId": "none"/, '没有记下「不建文档」')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('项目确认：绑定一个不存在的项目会被拒绝', async () => {
  const { mkdtemp, rm } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const dir = await mkdtemp(join(tmpdir(), 'pd-bind2-'))
  try {
    const { ctx, registered } = fakeCtx({ initiator: { id: 'agent-bind' } })
    plugin.apply(ctx, { humanGate: false, storeDir: dir })
    const writeTool = registered.get('project_docs_write')
    await assert.rejects(
      () => writeTool.execute({ action: 'bind_project', project: 'no-such-project' }),
      /no-such-project/,
      '绑定不存在的项目应当报错，否则又回到「猜一个」',
    )
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('项目确认：写工具声明了 bind_project 动作', async () => {
  const { ctx, registered } = fakeCtx()
  plugin.apply(ctx, { humanGate: false,})
  const writeTool = registered.get('project_docs_write')
  const schema = JSON.stringify(writeTool.parameters)
  assert.match(schema, /bind_project/, 'parameters 里没有 bind_project，模型不会知道有这个动作')
})

await test('Host 构建号：读工具能自报运行中进程加载的 build 与功能开关', async () => {
  const { ctx, registered } = fakeCtx()
  plugin.apply(ctx, { humanGate: false,})
  const readTool = registered.get('project_docs')
  const schema = JSON.stringify(readTool.parameters)
  assert.match(schema, /"status"/, 'parameters 里没有 status 动作，没法自查 Host 是否重启过')
  const status = await readTool.execute({ action: 'status' })
  assert.match(status.host_build, /^\d{8}-\d+$/, 'status 没给出构建号')
  assert.equal(status.host_banner.includes(String(process.pid)), true, 'status 没给出进程 pid')
  assert.match(status.features, /项目归属确认：开/, 'status 没报告生效的功能开关')
  assert.equal(['match', 'mismatch', 'unknown'].includes(status.build_match), true, 'build_match 取值异常')
})

await test('KB 自动初始化：全新 store 首次 status 后已有 kb 空索引', async () => {
  const fs = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const dir = await fs.mkdtemp(join(tmpdir(), 'pd-kb-init-'))
  try {
    const { ctx, registered } = fakeCtx()
    plugin.apply(ctx, { humanGate: false, storeDir: dir })
    const status = await registered.get('project_docs').execute({ action: 'status' })
    assert.equal(status.kb.initialized, true, 'status 没报告 KB 已初始化')
    assert.equal(status.kb.empty, true, '空库应报告 empty:true')
    assert.match(status.kb.hint, /create_resource/)
    const index = JSON.parse(await fs.readFile(join(dir, 'kb', 'RESOURCES.json'), 'utf8'))
    assert.deepEqual(index.resources, {}, '空索引不该包含编造的资源')
    const kbResult = await registered.get('kb').execute({ action: 'status' })
    assert.equal(kbResult.initialized, true)
    assert.equal(kbResult.empty, true)
    assert.equal(kbResult.resources, 0)
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
})

await test('客户端源码里带着可上报的构建号', async () => {
  const { readFile } = await import('node:fs/promises')
  const text = await readFile(new URL('../lib/client.js', import.meta.url), 'utf8')
  assert.match(text, /CLIENT_BUILD/, '客户端缺少 CLIENT_BUILD 常量')
  assert.match(text, /apiPost\('beacon'/, '客户端没有上报构建号')
  assert.match(text, /c-\$\{CLIENT_BUILD\}/, '面板没有显示构建号')
})

/* ---------------------------------- 4c. subagent budget reaches the prompt */

await test('系统提示带出子 agent 用量与复用提示', async () => {
  const cwd = 'D:\\work'
  const subs = [0, 1, 2].map((index) => ({ id: `child-${index}`, session: { header: { origin: 'subagent', cwd } } }))
  const { ctx, handlers } = fakeCtx({ agentsList: subs, sessions: { 'agent-main': { header: { cwd } } } })
  plugin.apply(ctx, { humanGate: false,})

  const agentHandlers = []
  const agent = {
    id: 'agent-main',
    ctx: {
      get: (name) => (name === 'systemPrompt' ? {} : undefined),
      on: (name, fn) => {
        agentHandlers.push({ name, fn })
      },
      effect: (fn) => {
        fn()
      },
    },
  }
  for (const entry of handlers.filter((item) => item.name === 'agent/created')) await entry.fn({ agent })

  const assemble = agentHandlers.find((entry) => entry.name === 'system-prompt/assemble')
  assert.ok(assemble, '没有注册 system-prompt/assemble 处理器')

  const assembly = { contexts: [] }
  await assemble.fn(assembly, {}, async () => assembly)
  const supervisor = assembly.contexts.find((entry) => entry.name === 'project-docs-supervisor')
  assert.ok(
    supervisor,
    `系统提示缺少监督段；实际：${assembly.contexts.map((entry) => entry.name).join(', ') || '(空)'}`,
  )
  assert.match(supervisor.text, /子 agent 预算 3\/4/, `未带出用量；实际：${supervisor.text.slice(0, 400)}`)
  assert.match(supervisor.text, /child-0/)
  assert.match(supervisor.text, /复用/)
})

/* ------------------------------- 4c-2. model fingerprint rides the prompt tail */

await test('模型指纹进系统提示，换模型时给换轨提示并写台账', async () => {
  const { mkdtemp, readFile, rm } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const storeDir = await mkdtemp(join(tmpdir(), 'pd-fp-'))
  try {
    const cwd = String.fromCharCode(68, 58) + String.fromCharCode(92) + 'work'
    let selection = { provider: 'deepseek', model: 'deepseek-chat' }
    const { ctx, handlers } = fakeCtx({ sessions: { 'agent-fp': { header: { cwd } } } })
    const originalGet = ctx.get
    ctx.get = (name) =>
      name === 'agentDefaultModel' ? { currentSelection: () => selection } : originalGet(name)
    plugin.apply(ctx, { humanGate: false, storeDir })

    const agentHandlers = []
    const agent = {
      id: 'agent-fp',
      ctx: {
        get: (name) => (name === 'systemPrompt' ? {} : undefined),
        on: (name, fn) => {
          agentHandlers.push({ name, fn })
        },
        effect: (fn) => {
          fn()
        },
      },
    }
    for (const entry of handlers.filter((item) => item.name === 'agent/created')) await entry.fn({ agent })

    const assemble = agentHandlers.find((entry) => entry.name === 'system-prompt/assemble')
    assert.ok(assemble, '没有注册 system-prompt/assemble 处理器')
    const once = async () => {
      const assembly = { contexts: [] }
      await assemble.fn(assembly, {}, async () => assembly)
      return assembly.contexts.find((entry) => entry.name === 'project-docs-supervisor')?.text ?? ''
    }

    const first = await once()
    assert.match(first, /模型指纹：mf-[0-9a-f]{6}/, `首轮没有指纹：${first.slice(0, 300)}`)
    assert.equal(/模型指纹变了/.test(first), false, '同一模型首轮不该出现换轨提示')

    selection = { provider: 'minimax', model: 'abab7-chat' }
    const second = await once()
    assert.match(second, /模型指纹变了/, `换模型后没有换轨提示：${second.slice(-400)}`)
    assert.match(second, /客观事实可以继承/)

    const ledger = await readFile(join(storeDir, '.model-ledger.jsonl'), 'utf8')
    const lines = ledger.trim().split('\n')
    assert.ok(lines.length >= 2, `台账行数 ${lines.length}`)
    assert.equal(JSON.parse(lines.at(-1)).model, 'abab7-chat')
  } finally {
    await rm(storeDir, { recursive: true, force: true })
  }
})

/* --------------------------------------- 4d. doc tree tab and slim layout */

await test('文档树标签页、三种看法与样式都齐备', async () => {
  const { readFile } = await import('node:fs/promises')
  const text = await readFile(new URL('../lib/client.js', import.meta.url), 'utf8')

  assert.match(text, /function DocTreeTab\(/, '缺少 DocTreeTab 组件')
  assert.match(text, /\[\s*'tree',\s*t\('tab\.tree'\)/, '标签栏没有加入「文档树」')
  for (const mode of ['tree', 'grid', 'recent']) {
    assert.match(text, new RegExp(`modeButton\\('${mode}'`), `缺少 ${mode} 视图入口`)
  }
  for (const key of ['tree.search', 'tree.mode.tree', 'tree.mode.grid', 'tree.mode.recent', 'tree.pick', 'tree.readonly']) {
    const hits = text.split(`'${key}'`).length - 1
    assert.ok(hits >= 2, `i18n 缺 ${key}（中英应各一份，实际 ${hits} 处）`)
  }
  // 用到的类名必须在 CSS 里有规则，否则这一页渲染出来是裸的
  for (const name of [
    'pd-tree-pane',
    'pd-tree-browser',
    'pd-tree-toolbar',
    'pd-tree-search',
    'pd-tree-modes',
    'pd-tree-folder-head',
    'pd-tree-caret',
    'pd-tree-count',
    'pd-tree-leaf',
    'pd-tree-leaf-name',
    'pd-tree-leaf-meta',
    'pd-tree-day-head',
    'pd-tree-grid',
    'pd-tree-grid-head',
    'pd-tree-cards',
    'pd-tree-card',
    'pd-tree-card-name',
    'pd-tree-card-kind',
    'pd-tree-card-meta',
    'pd-tree-preview',
  ]) {
    assert.ok(text.includes(`.${name} {`), `样式缺少 .${name}`)
  }
})

await test('固定占用被收紧（侧栏 244→208，文档列 236→196）', async () => {
  // 依据：1440 宽窗口里 244 + 236 = 480px 常驻，占三分之一，且项目列与文档列是
  // 两级纵向重复。收紧后 208 + 196 = 404px，把省下的横向空间让给正文。
  const { readFile } = await import('node:fs/promises')
  const text = await readFile(new URL('../lib/client.js', import.meta.url), 'utf8')
  assert.match(text, /\.pd-side \{ width: 208px/, '侧栏宽度未收紧到 208px')
  assert.match(text, /\.pd-doclist \{ width: 196px/, '文档列宽度未收紧到 196px')
  assert.ok(!/width: 244px/.test(text), '还残留 244px 的旧宽度')
})

await test('项目栏按文件夹分组，并给出文件夹/列表/最近三种看法与收起按钮', async () => {
  const { readFile } = await import('node:fs/promises')
  const text = await readFile(new URL('../lib/client.js', import.meta.url), 'utf8')

  // 三种看法的入口与折叠结构
  for (const view of ['folder', 'list', 'recent']) {
    assert.match(text, new RegExp(`\\['${view}', t\\('projects\\.view\\.${view}'\\)\\]`), `缺少 ${view} 看法入口`)
  }
  for (const name of ['pd-side-head', 'pd-side-views', 'pd-proj-group', 'pd-proj-group-head', 'pd-proj-caret', 'pd-proj-count']) {
    assert.ok(text.includes(`.${name} {`), `样式缺少 .${name}`)
  }
  // 收起项目栏的开关：侧栏必须真的能被关掉，而不只是画一个按钮
  assert.match(text, /sideOpen\s*\?\s*h\(\s*'aside'/, '侧栏没有受 sideOpen 控制')
  assert.match(text, /onClick: \(\) => setSideOpen\(!sideOpen\)/, '缺少收起/展开项目栏的按钮')

  // i18n 中英各一份
  for (const key of [
    'projects.view.folder',
    'projects.view.list',
    'projects.view.recent',
    'projects.folder.other',
    'projects.side.hide',
    'projects.side.show',
    'projects.side.title',
  ]) {
    const hits = text.split(`'${key}'`).length - 1
    assert.ok(hits >= 2, `i18n 缺 ${key}（中英应各一份，实际 ${hits} 处）`)
  }
})

/* --------------------------------------------------- 5. cleanup contract */

await test('effect 都返回了可清理的函数或 undefined', async () => {
  const { ctx, effects } = fakeCtx()
  plugin.apply(ctx, { humanGate: false,})
  assert.ok(effects.length > 0, '没有注册任何 effect')
  assert.ok(effects.every((label) => typeof label === 'string'), '有 effect 缺 label')
})

await test('新建项目：root 撞上已有项目会被拒绝，成功时自动绑定到新项目', async () => {
  // WHY: 实测事故——新项目 root 指进了旧项目目录，两个项目在磁盘上叠成一层，
  // 文档开始互相引用。新建项目本身就是「人类已经确认这次属于哪个项目」，
  // 所以创建成功要顺手把会话绑过去，下一次写才不会又落到旧项目上。
  const { mkdtemp, readFile, rm } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const dir = await mkdtemp(join(tmpdir(), 'pd-root-'))
  try {
    const { ctx, registered } = fakeCtx({ initiator: { id: 'agent-root' }, sessions: { 'agent-root': { header: { cwd: 'D:\\work' } } } })
    plugin.apply(ctx, { humanGate: false, storeDir: dir })
    const writeTool = registered.get('project_docs_write')
    const workDir = 'D:' + SEP + 'work'
    const oldRoot = workDir + SEP + 'old'
    await writeTool.execute({ action: 'create_project', id: 'old-one', title: 'Old', root: oldRoot })
    await assert.rejects(
      () => writeTool.execute({ action: 'create_project', id: 'new-one', title: 'New', root: oldRoot + SEP + 'inside' }),
      /新建项目门禁|root_overlap|old-one/,
      'root 落在旧项目目录里必须被拒绝',
    )
    const created = await writeTool.execute({ action: 'create_project', id: 'fresh-one', title: 'Fresh', root: workDir + SEP + 'fresh' })
    assert.equal(created.project.id, 'fresh-one')
    const bindings = await readFile(join(dir, 'bindings.json'), 'utf8')
    assert.match(bindings, /"projectId": "fresh-one"/, '建完项目没有把会话绑过去，下一次写还会乱落')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('写入目标：绑定了 A 却写 B 会被门禁拦下', async () => {
  // WHY: 只校验 cwd 归属是不够的——绑定只说明「本会话属于 A」，不说明「这次调用写哪」。
  const { mkdtemp, rm } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const dir = await mkdtemp(join(tmpdir(), 'pd-target-'))
  try {
    const { ctx, registered, guards } = fakeCtx({ initiator: { id: 'agent-target' }, sessions: { 'agent-target': { header: { cwd: 'D:\\work' } } } })
    plugin.apply(ctx, { humanGate: false, storeDir: dir })
    const writeTool = registered.get('project_docs_write')
    await writeTool.execute({ action: 'create_project', id: 'bound-a', title: 'A', root: 'D:\\work\\a' })
    await writeTool.execute({ action: 'create_project', id: 'other-b', title: 'B', root: 'D:\\work\\b' })
    await writeTool.execute({ action: 'bind_project', project: 'bound-a' })
    const verdicts = guards
      .map((guard) => guard({ agent: { id: 'agent-target' }, name: 'project_docs_write', arguments: { action: 'write_doc', project: 'other-b' } }))
      .filter((message) => typeof message === 'string')
    assert.ok(verdicts.some((message) => /写入目标门禁/.test(message)), `绑定 A 写 B 没有被拦：${JSON.stringify(verdicts)}`)
    const sameTarget = guards
      .map((guard) => guard({ agent: { id: 'agent-target' }, name: 'project_docs_write', arguments: { action: 'write_doc', project: 'bound-a' } }))
      .filter((message) => typeof message === 'string' && /写入目标门禁/.test(message))
    assert.equal(sameTarget.length, 0, '写自己绑定的项目不该被写入目标门禁拦')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('全新机器：无项目、无绑定也能建项目，建完自动绑定不再问', async () => {
  // WHY: 另一台设备的 agent 报告说「门禁不给建库入口」，只能退到「不建文档」。
  // 根因是引导路径自己把引导路径拦住了：create_project 被拦 → 永远建不出项目。
  const { mkdtemp, rm } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const dir = await mkdtemp(join(tmpdir(), 'pd-fresh-'))
  try {
    const { ctx, registered, guards } = fakeCtx({ initiator: { id: 'agent-fresh' }, sessions: { 'agent-fresh': { header: { cwd: 'D:\\elsewhere' } } } })
    plugin.apply(ctx, { humanGate: false, storeDir: dir })
    const gateOf = (args) =>
      guards
        .map((guard) => guard({ agent: { id: 'agent-fresh' }, name: 'project_docs_write', arguments: args }))
        .filter((message) => typeof message === 'string' && /项目确认门禁/.test(message))
    // 空库 + 未绑定：普通写操作必须先问，而且问题里要给出「新建项目」这条出路。
    const asked = gateOf({ action: 'write_doc', project: 'brand-new', kind: 'project', name: 'PROJECT.md' })
    assert.equal(asked.length, 1, '空库且未绑定时，普通写操作必须先问项目')
    assert.match(asked[0], /新建项目/, '问题里必须给「新建项目」的选项，否则 agent 只能乱挑一个已有项目')
    assert.match(asked[0], /create_project/, '拦截文案要教清楚怎么建项目')
    // 但 create_project 自己不能被拦，否则永远建不出项目（引导路径互锁）。
    assert.equal(gateOf({ action: 'create_project', id: 'brand-new', title: '新项目', root: 'D:\\work\\z' }).length, 0, 'create_project 不能被项目归属门禁拦住')
    const writeTool = registered.get('project_docs_write')
    await writeTool.execute({ action: 'create_project', id: 'brand-new', title: '新项目', root: 'D:\\work\\z' })
    // 建完自动绑定，后续写同一个项目不该再问。
    assert.equal(gateOf({ action: 'write_doc', project: 'brand-new', kind: 'project', name: 'PROJECT.md' }).length, 0, '建完项目应自动绑定，后续写入不再追问')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

// A missing required field must name the field. Measured: an agent burned four
// calls guessing name/description/purpose/one_liner before grepping the source.
await test('register_tool 少字段时，错误里带真实字段名', async () => {
  const { mkdtemp, rm } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const storeDir = await mkdtemp(join(tmpdir(), 'pd-fields-'))
  const { ctx, registered } = fakeCtx({ initiator: { id: 'agent-fields' }, sessions: { 'agent-fields': { header: { cwd: 'D:\\elsewhere' } } } })
  plugin.apply(ctx, { humanGate: false, storeDir })
  const tool = registered.get('project_docs_write')
  await assert.rejects(
    () => tool.execute({ action: 'register_tool', project: 'p', name: 'x', description: 'y' }),
    (error) => {
      const text = String(error && error.message ? error.message : error)
      assert.ok(text.includes('tool_name'), `要点出 tool_name：${text}`)
      assert.ok(text.includes('tool_summary'), `要点出 tool_summary：${text}`)
      return true
    },
  )
  await rm(storeDir, { recursive: true, force: true })
})

// blockedMessage 叫模型去调 project_docs_write → retro_report。这个 action 必须真的
// 存在，否则「交复盘解锁」没有入口，任何宿主都会被永久卡在无进展中断里（死锁）。
await test('riskGuard 独立于 claimGuard：claimGuard:false 时风险硬拦仍生效', async () => {
  const { mkdtemp, rm, writeFile } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const storeDir = await mkdtemp(join(tmpdir(), 'pd-risk-'))
  const rootDir = await mkdtemp(join(tmpdir(), 'pd-risk-proj-'))
  try {
    const store = await import('../lib/store.js')
    const created = await store.createProject(storeDir, { title: 'Risk', root: rootDir, summary: 'risk test' })
    const project = created.project
    const target = join(rootDir, 'old.txt')
    await writeFile(target, 'old', 'utf8')
    await store.claimWork(storeDir, project.id, { agent: 'peer', scope: 'old', paths: ['old.txt'], ttl_minutes: 30 })
    const { ctx, guards } = fakeCtx({ initiator: { id: 'agent-risk', steer() {} }, sessions: { 'agent-risk': { header: { cwd: rootDir } } } })
    plugin.apply(ctx, { humanGate: false, storeDir, disciplineGuard: false, projectBinding: false, planGate: false, claimGuard: false, supervisor: false })
    // 等项目快照的异步刷新落地（apply 里是 void refreshProjects()）
    await new Promise((resolve) => setTimeout(resolve, 80))
    const execution = { agent: { id: 'agent-risk', steer() {} }, name: 'write', callId: 'risk-1', arguments: { file_path: target, content: 'new' } }
    const refusals = []
    for (const guard of guards) {
      const r = guard(execution)
      if (typeof r === 'string') refusals.push(r)
    }
    assert.ok(refusals.some((m) => /风险拦截/.test(m)), 'claimGuard 关掉后 riskGuard 仍应拦截他人认领路径的覆盖写：' + JSON.stringify(refusals).slice(0, 300))
  } finally {
    await rm(storeDir, { recursive: true, force: true })
    await rm(rootDir, { recursive: true, force: true })
  }
})

await test('数字账本按 agent 隔离：write_doc 用调用者自己的实测数字', async () => {
  const { mkdtemp, rm } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const storeDir = await mkdtemp(join(tmpdir(), 'pd-num-'))
  try {
    const store = await import('../lib/store.js')
    await store.createProject(storeDir, { id: 'p-num', title: 'Num' })
    const agentA = { id: 'agent-num-a', steer() {} }
    const agentB = { id: 'agent-num-b', steer() {} }
    let current = agentA
    const { ctx, registered, handlers } = fakeCtx({ initiator: agentA })
    const originalGet = ctx.get.bind(ctx)
    ctx.get = (name) => name === 'agents' ? { currentInitiator: () => current } : originalGet(name)
    plugin.apply(ctx, { humanGate: false, storeDir, disciplineGuard: false, projectBinding: false, planGate: false, claimGuard: false })
    const writeTool = registered.get('project_docs_write')
    const observers = handlers.filter(({ name }) => name === 'tools/result')
    for (const { fn } of observers) await fn({ agent: agentA, name: 'run_code', callId: 'num-a', arguments: { code: 'node count.mjs' } }, { isError: false, content: [{ type: 'text', text: '共 357 页' }] })
    const aBlocked = await writeTool.execute({ action: 'write_doc', project: 'p-num', doc_name: 'REPORT.md', content: '共 189 页' })
    assert.equal(aBlocked.rule, 'numbers', 'A 自己写错数字应被拦：' + JSON.stringify(aBlocked).slice(0, 200))
    current = agentB
    const bResult = await writeTool.execute({ action: 'write_doc', project: 'p-num', doc_name: 'REPORT.md', content: '共 189 页' })
    assert.notEqual(bResult.rule, 'numbers', 'B 不应被 A 的数字账本串扰：' + JSON.stringify(bResult).slice(0, 200))
  } finally {
    await rm(storeDir, { recursive: true, force: true })
  }
})

await test('execution.arguments 为 JSON 字符串时门禁仍生效（behaviour guard 收到字符串参数）', async () => {
  const { mkdtemp, rm } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const storeDir = await mkdtemp(join(tmpdir(), 'pd-strargs-'))
  try {
    const agent = { id: 'agent-strargs', steer() {} }
    const { ctx, guards, handlers } = fakeCtx({ initiator: agent })
    plugin.apply(ctx, { humanGate: false, storeDir, disciplineGuard: false, projectBinding: false, planGate: false, claimGuard: false })
    const observers = handlers.filter(({ name }) => name === 'tools/result')
    for (const name of ['a.md', 'b.csv', 'c.txt', 'd.html', 'e.json']) {
      for (const { fn } of observers) await fn({ agent, name: 'write', callId: 'w-' + name, arguments: JSON.stringify({ file_path: name, content: 'x' }) }, { isError: false, content: [{ type: 'text', text: 'ok' }] })
    }
    const execution = { agent, name: 'write', callId: 'w-f', arguments: JSON.stringify({ file_path: 'f.md', content: 'x' }) }
    const refusals = []
    for (const guard of guards) {
      const r = guard(execution)
      if (typeof r === 'string') refusals.push(r)
    }
    assert.ok(refusals.some((m) => m.includes('没有一个是代码文件')), '字符串 arguments 下交付物契约也应拦住：' + JSON.stringify(refusals).slice(0, 200))
  } finally {
    await rm(storeDir, { recursive: true, force: true })
  }
})

await test('supervisor:false 只关监督提示：其余独立门禁仍生效（sleepGuard 仍拦长 sleep）', async () => {
  const { mkdtemp, rm } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const dir = await mkdtemp(join(tmpdir(), 'pd-supoff-'))
  try {
    const agent = { id: 'agent-supoff', steer() {} }
    const { ctx, guards } = fakeCtx({ initiator: agent })
    plugin.apply(ctx, { humanGate: false, storeDir: dir, supervisor: false, disciplineGuard: false, projectBinding: false, planGate: false, claimGuard: false })
    const execution = { agent, name: 'pwsh', callId: 'sleep-1', arguments: { command: 'Start-Sleep -Seconds 120' } }
    const refusals = []
    for (const guard of guards) {
      const r = guard(execution)
      if (typeof r === 'string') refusals.push(r)
    }
    assert.ok(refusals.some((m) => /sleep|睡眠|等待/.test(m)), 'supervisor:false 不应关掉 sleepGuard：' + JSON.stringify(refusals).slice(0, 200))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('项目快照：并发刷新串行合并，过期结果不发布，失败后可重试', async () => {
  const { serializedRefresh } = await import('../lib/project-runtime.js')
  const seen = []
  let scans = 0
  let release
  const first = new Promise((resolve) => { release = resolve })
  const refresh = serializedRefresh(async () => {
    scans += 1
    if (scans === 1) await first
    if (scans === 3) throw new Error('temporary')
    return scans
  }, (n) => seen.push(n))
  const pending = refresh()
  await Promise.resolve()
  for (let i = 0; i < 20; i += 1) assert.equal(refresh(), pending)
  assert.equal(scans, 1)
  release()
  await pending
  assert.deepEqual(seen, [2])
  await refresh()
  await refresh()
  assert.deepEqual(seen, [2, 4])
})

await test('嵌套读文档：只有固定读取可进入，实际成功前不能写入', async () => {
  const fs = (await import('node:fs/promises')).default
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const storeDir = await fs.mkdtemp(join(tmpdir(), 'pd-nested-'))
  try {
    const agent = { id: 'demo' }
    const session = { header: { cwd: storeDir, origin: 'main' }, ownEvents: () => [] }
    const { ctx, registered, guards } = fakeCtx({ initiator: agent, sessions: { demo: session } })
    plugin.apply(ctx, { storeDir, humanGate: false, disciplineGuard: false, claimGuard: false, planGate: false, skillGate: false, projectBinding: false })
    await registered.get('project_docs_write').execute({ action: 'create_project', id: 'alpha', title: 'Alpha', root: storeDir })
    const check = code => {
      const call = { agent, name: 'run_code', arguments: { code } }
      for (const guard of guards) { const result = guard(call); if (result !== undefined) return result }
    }
    const args = { action: 'read_doc', project: 'alpha', kind: 'project', doc_name: 'PROJECT.md' }
    const code = `inspect(await tools.project_docs(${JSON.stringify(args)}))`
    const write = 'await tools.write({file_path: "a.txt", content: "x"})'
    assert.match(check(write), /项目文档门禁/)
    assert.equal(check(code), undefined)
    const retro = { action: 'retro_report', attempts: '已经核对主入口调用顺序但仍然被拦截', hypothesis: '外层执行器比内部工具更早触发守卫', next_approach: '改用仅包含一个工具的固定调用来复现' }
    const rescue = `inspect(await tools.project_docs_write(${JSON.stringify(retro)}))`
    const trace = 'inspect(await tools.project_docs_write({"action":"trace_report","project":"alpha","trigger_id":"x","evidence":"pending"}))'
    assert.equal(check(rescue), undefined)
    assert.equal(check(trace), undefined)
    for (const bad of [code + ';' + write, code.replace('alpha', 'beta'), code.replace('project"', 'credential"'), rescue + ';' + write, rescue.replace('retro_report', 'write_doc'), write]) {
      assert.match(check(bad), /项目文档门禁|风险拦截/)
    }
    await assert.rejects(registered.get('project_docs').execute({ ...args, doc_name: 'missing.md' }))
    assert.match(check(write), /项目文档门禁/)
    session.ownEvents = () => [{ type: 'tool/call', data: { name: 'project_docs', arguments: args } }]
    assert.match(check(write), /项目文档门禁/)
    const doc = await registered.get('project_docs').execute(args)
    assert.ok(doc.doc.content)
    assert.equal(check(write), undefined)
  } finally { await fs.rm(storeDir, { recursive: true, force: true }) }
})

await test('默认组合：有他人认领时允许读取，但不能借读取模板写入；未授权仍需 shell', async () => {
  const fs = (await import('node:fs/promises')).default
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const storeDir = await fs.mkdtemp(join(tmpdir(), 'pd-nested-'))
  try {
    const agent = { id: 'demo' }
    const sessions = { demo: { header: { cwd: storeDir, origin: 'main' }, ownEvents: () => [] } }
    const store = await import('../lib/store.js')
    await store.createProject(storeDir, { id: 'alpha', title: 'Alpha', root: storeDir })
    await store.claimWork(storeDir, 'alpha', { agent: 'other', scope: 'src/', paths: ['src/**'] })
    const { docBootstrap } = await import('../lib/recovery-call.js')
    const code = docBootstrap('alpha', 'project')
    for (const humanGate of [true, false]) {
      const { ctx, guards, registered } = fakeCtx({ initiator: agent, sessions })
      plugin.apply(ctx, { storeDir, humanGate })
      await registered.get('project_docs_write').execute({ action: 'create_project', id: humanGate ? 'beta' : 'gamma', title: humanGate ? 'Beta' : 'Gamma' })
      const check = code => {
        const call = { agent, name: 'run_code', arguments: JSON.stringify({ code }) }
        for (const guard of guards) { const result = guard(call); if (result !== undefined) return result }
      }
      if (humanGate) assert.match(check(code), /授权|确认/)
      else {
        assert.equal(check(code), undefined)
        assert.equal(check(docBootstrap('alpha', 'collab')), undefined)
        assert.equal(check('inspect(await tools.project_docs({"action":"status"}))'), undefined)
        assert.equal(check('inspect(await tools.project_docs({"action":"list_claims","project":"alpha"}))'), undefined)
        assert.match(check('inspect(await tools.project_docs_write({"action":"claim_work","project":"alpha","agent":"demo","scope":"docs/"}))'), /写入目标门禁/)
        const bind = { action: 'bind_project', project: 'alpha' }
        assert.equal(check(`inspect(await tools.project_docs_write(${JSON.stringify(bind)}))`), undefined)
        await registered.get('project_docs_write').execute(bind)
        assert.equal(check('inspect(await tools.project_docs_write({"action":"claim_work","project":"alpha","agent":"demo","scope":"docs/"}))'), undefined)
        assert.ok(check(code + ';await tools.write({file_path:"src/x.js",content:"x"})'))
      }
    }
  } finally { await fs.rm(storeDir, { recursive: true, force: true }) }
})

await test('会话路由：无绑定不扫库、绑定只读目标项目，外部切换立即生效', async () => {
  const fs = (await import('node:fs/promises')).default
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const storeDir = await fs.mkdtemp(join(tmpdir(), 'pd-route-'))
  const store = await import('../lib/store.js')
  const original = fs.readdir
  try {
    const { ctx, routes, registered } = fakeCtx({ initiator: { id: 'demo' } })
    plugin.apply(ctx, { storeDir, humanGate: false })
    await registered.get('project_docs_write').execute({ action: 'create_project', id: 'alpha', title: 'Alpha' })
    await store.createProject(storeDir, { id: 'beta', title: 'Beta' })
    const route = routes.find((item) => item.path === '/project-docs')
    const dirs = []
    fs.readdir = async (path, ...args) => { dirs.push(String(path)); return original(path, ...args) }
    async function query(id) {
      let result
      await route.handler({ method: 'GET', url: '/project-docs/api/session?id=' + id, headers: {} }, {
        setHeader() {}, end(text) { result = JSON.parse(text) },
      })
      assert.equal(result.ok, true)
      return result
    }
    assert.equal((await query('other')).project, null)
    assert.equal(dirs.length, 0)
    assert.equal((await query('demo')).project.title, 'Alpha')
    assert.ok(!dirs.some((p) => p.includes('beta') || p === join(storeDir, 'projects')))
    await fs.writeFile(join(storeDir, 'bindings.json'), JSON.stringify({ demo: { projectId: 'beta' } }))
    assert.equal((await query('demo')).project.id, 'beta')
    await fs.writeFile(join(storeDir, 'bindings.json'), JSON.stringify({ demo: { projectId: 'missing' } }))
    assert.equal((await query('demo')).project_missing, true)
  } finally {
    fs.readdir = original
    await fs.rm(storeDir, { recursive: true, force: true })
  }
})

await test('/api/health 只允许 GET 且先过 action header / 同源校验', async () => {
  const { mkdtemp, rm } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const dir = await mkdtemp(join(tmpdir(), 'pd-health-'))
  try {
    const { ctx, routes } = fakeCtx()
    plugin.apply(ctx, { humanGate: false, storeDir: dir })
    const prefix = routes.find((route) => route.path === '/project-docs')
    {
      const calls = []
      const request = { method: 'POST', url: '/project-docs/api/health', headers: {}, async *[Symbol.asyncIterator]() { yield Buffer.from('{}') } }
      const response = { statusCode: 0, setHeader() {}, end(text) { calls.push({ status: this.statusCode, text }) } }
      await prefix.handler(request, response)
      assert.equal(response.statusCode, 400, '无头 POST /api/health 应被拒：' + calls[0]?.text)
    }
    {
      const calls = []
      const request = { method: 'GET', url: '/project-docs/api/health', headers: {} }
      const response = { statusCode: 0, setHeader() {}, end(text) { calls.push({ status: this.statusCode, text }) } }
      await prefix.handler(request, response)
      assert.equal(response.statusCode, 200)
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('retro_report 入口存在：缺段会点名，合格会解锁', async () => {
  const { mkdtemp, rm } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const storeDir = await mkdtemp(join(tmpdir(), 'pd-retro-'))
  const { ctx, registered } = fakeCtx({ initiator: { id: 'agent-retro' }, sessions: { 'agent-retro': { header: { cwd: 'D:\\elsewhere' } } } })
  plugin.apply(ctx, { humanGate: false, storeDir })
  const tool = registered.get('project_docs_write')
  const blocked = await tool.execute({ action: 'retro_report', attempts: '改了 lib/main.js 的发布分支并重启两次' })
  assert.equal(blocked.rule, 'retro', '缺段时要给 rule: retro，不能抛未知 action')
  assert.match(String(blocked.message), /hypothesis/, '要点出缺的是哪一段')
  const unlocked = await tool.execute({
    action: 'retro_report',
    attempts: '改了 lib/main.js 的发布分支并重启两次，界面还是空列表',
    hypothesis: '存档数据在发布前还没写进 state.accounts',
    next_approach: '先把存档 dump 成 JSON 看 accounts 字段，再改发布分支',
  })
  assert.equal(unlocked.ok, true, `合格复盘要能解锁：${JSON.stringify(unlocked)}`)
  await rm(storeDir, { recursive: true, force: true })
})

// 后台任务回执：`/api/update` 转成 202 + jobId 之后，「拉完了」这件事必须由某一轮
// 系统提示带回给模型 —— 否则模型永远不知道后台任务已经结束，前端也只是转圈。
// 同时它只能报一次：没有去重的话，之后每轮都重复报同一个旧任务，白烧上下文预算。
await test('后台任务结束后，回执进系统提示且只报一次', async () => {
  const { mkdtemp, rm } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const storeDir = await mkdtemp(join(tmpdir(), 'pd-receipt-'))
  try {
    const cwd = 'D:\\work'
    const { ctx, routes, handlers } = fakeCtx({ sessions: { 'agent-job': { header: { cwd } } } })
    plugin.apply(ctx, { humanGate: false,
      storeDir,
      // 绝不能让测试真跑 git：15 s 超时会把整套测试挂死。
      updateRunner: async () => ({ ok: true, restart_required: true }),
    })
    const prefix = routes.find((route) => route.path === '/project-docs')
    assert.ok(prefix, '未注册 /project-docs 路由')

    const post = async (path, body) => {
      const chunks = [Buffer.from(JSON.stringify(body))]
      const request = {
        method: 'POST',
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
      await prefix.handler(request, response)
      return { status: response.statusCode, body: JSON.parse(text || 'null') }
    }
    const get = async (path) => {
      const request = {
        method: 'GET',
        url: `/project-docs${path}`,
        headers: { 'sec-fetch-site': 'same-origin', 'x-project-docs': '1' },
        async *[Symbol.asyncIterator]() {},
      }
      let text = ''
      const response = {
        statusCode: 0,
        setHeader() {},
        end(value) {
          text = String(value ?? '')
        },
      }
      await prefix.handler(request, response)
      return { status: response.statusCode, body: JSON.parse(text || 'null') }
    }

    const started = await post('/api/update', { confirm: true })
    assert.equal(started.status, 202, `拉取应立刻放人（202），实际 ${started.status}`)
    assert.equal(typeof started.body?.jobId, 'string', `没有回 jobId：${JSON.stringify(started.body)}`)

    // 轮询到终态；不用长等待，任务本身就是毫秒级。
    let jobs = []
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const listed = await get('/api/jobs')
      jobs = Array.isArray(listed.body?.jobs) ? listed.body.jobs : []
      const task = jobs.find((job) => job.id === started.body.jobId)
      if (task !== undefined && (task.state === 'done' || task.state === 'failed')) break
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    const task = jobs.find((job) => job.id === started.body.jobId)
    assert.equal(task?.state, 'done', `任务没到终态：${JSON.stringify(task)}`)

    const agentHandlers = []
    const agent = {
      id: 'agent-job',
      ctx: {
        get: (name) => (name === 'systemPrompt' ? {} : undefined),
        on: (name, fn) => {
          agentHandlers.push({ name, fn })
        },
        effect: (fn) => {
          fn()
        },
      },
    }
    for (const entry of handlers.filter((item) => item.name === 'agent/created')) await entry.fn({ agent })
    const assemble = agentHandlers.find((entry) => entry.name === 'system-prompt/assemble')
    assert.ok(assemble, '没有注册 system-prompt/assemble 处理器')

    const readPrompt = async () => {
      const assembly = { contexts: [] }
      await assemble.fn(assembly, {}, async () => assembly)
      return assembly.contexts.find((entry) => entry.name === 'project-docs-supervisor')?.text ?? ''
    }
    const first = await readPrompt()
    assert.match(first, /后台任务回执/, `回执没进系统提示；实际：${first.slice(-400)}`)
    assert.match(first, /完成/, '回执要说明结果')

    const second = await readPrompt()
    assert.doesNotMatch(second, /后台任务回执/, '同一个任务被重复报了两次')
  } finally {
    await rm(storeDir, { recursive: true, force: true })
  }
})

await test('按交付类型验收：deck 缺渲染证据被拒，并点名「渲染」', async () => {
  const { mkdtemp, rm } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const dir = await mkdtemp(join(tmpdir(), 'pd-typed-'))
  try {
    const { ctx, registered } = fakeCtx({ initiator: { id: 'agent-typed' } })
    plugin.apply(ctx, { humanGate: false, storeDir: dir })
    const writeTool = registered.get('project_docs_write')
    const evidence = 'dist/deck.pdf 2.4 MB\n-rw-r--r-- 1 u u 2400000 deck.pdf\n同尺寸对照：1280×720 与 1280×720 一致'
    await assert.rejects(
      () => writeTool.execute({ action: 'verify_deliverable', project: 'p-typed', evidence, deliverable_type: 'deck' }),
      /渲染/,
      'deck 缺渲染产物时应当被拒并点名「渲染」',
    )
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('按交付类型验收：deck 给齐渲染 + 同尺寸对照才通过，并记录交接事实', async () => {
  const { mkdtemp, rm } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const dir = await mkdtemp(join(tmpdir(), 'pd-typed2-'))
  try {
    const { ctx, registered } = fakeCtx({ initiator: { id: 'agent-typed' } })
    plugin.apply(ctx, { humanGate: false, storeDir: dir })
    const writeTool = registered.get('project_docs_write')
    const evidence = [
      'dist/deck.pdf 2.4 MB',
      '-rw-r--r-- 1 u u 2400000 deck.pdf',
      '渲染产物 dist/deck.png 1280×720 256 KB',
      '同尺寸对照：渲染图 1280×720 与源稿 1280×720 一致',
    ].join('\n')
    const result = await writeTool.execute({
      action: 'verify_deliverable',
      project: 'p-typed2',
      summary: 'deck 渲染与同尺寸对照验收通过',
      evidence,
      deliverable_type: 'deck',
      changed_paths: ['lib/evidence-policy.js'],
      commands: ['node test/test-evidence-policy.mjs'],
      exit_code: 0,
    })
    const record = result.verification
    assert.equal(record.deliverable_type, 'deck', '记录里应带 deliverable_type')
    assert.deepEqual(record.changed_paths, ['lib/evidence-policy.js'])
    assert.deepEqual(record.commands, ['node test/test-evidence-policy.mjs'])
    assert.equal(record.exit_code, 0)
    assert.ok(record.dimensions.includes('render'), `dimensions 应含 render：${JSON.stringify(record.dimensions)}`)
    assert.ok(record.dimensions.includes('file'), `dimensions 应含 file：${JSON.stringify(record.dimensions)}`)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('typedEvidence: false 时 deck 不再要求渲染证据（开关真的生效）', async () => {
  const { mkdtemp, rm } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const dir = await mkdtemp(join(tmpdir(), 'pd-typed-off-'))
  try {
    const { ctx, registered } = fakeCtx({ initiator: { id: 'agent-typed-off' } })
    plugin.apply(ctx, { humanGate: false, storeDir: dir, typedEvidence: false })
    const writeTool = registered.get('project_docs_write')
    // 0.7.0 的三类基础证据（请求 / 文件 / 环境），不含任何渲染证据
    const evidence = 'HTTP/1.1 200 OK\nContent-Length: 2400000\ndist/deck.pdf 2.4 MB\nmd5: 一致'
    const result = await writeTool.execute({ action: 'verify_deliverable', project: 'p-typed-off', summary: '关闭 typedEvidence 后按基础三类证据验收', evidence, deliverable_type: 'deck' })
    assert.equal(result.verification.deliverable_type, 'deck')
    assert.ok(!result.verification.dimensions.includes('render'), '关掉 typedEvidence 后不应强制 render 维度')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('trace_report 无 trigger_id 被拒（需与断路器桶一致）', async () => {
  const { mkdtemp, rm } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const dir = await mkdtemp(join(tmpdir(), 'pd-trace-'))
  try {
    const { ctx, registered } = fakeCtx({ initiator: { id: 'agent-trace' } })
    plugin.apply(ctx, { humanGate: false, storeDir: dir })
    const writeTool = registered.get('project_docs_write')
    const evidence = 'lib/app.js:42 → 读取了旧配置 → 导致缓存按 40G 计算。'
    await assert.rejects(
      () => writeTool.execute({ action: 'trace_report', project: 'p-trace', evidence }),
      /trigger_id/,
      'trace_report 没有 trigger_id 应当被拒',
    )
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) {
  for (const failure of failures) {
    console.error(`\n--- ${failure.name} ---`)
    console.error(failure.error)
  }
  process.exitCode = 1
}

// `apply()` registers a 20 s snapshot interval; without an explicit exit the
// test process would hang until the runner kills it, which reads as a failure.
process.exit(failed > 0 ? 1 : 0)
