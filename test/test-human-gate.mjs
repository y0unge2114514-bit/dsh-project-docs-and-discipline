#!/usr/bin/env node
/**
 * Task-level human approval.
 *
 * The unit tests pin the policy and state machine. The integration tests mount
 * the real plugin and drive the registered guards plus tools/result observers:
 * a non-read-only call is blocked until a task grant exists, the grant can only
 * come from a real user answer or host-stamped user message, and calls inside
 * the granted capability set run without another confirmation.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  CONFIRM_TASK_PREFIX,
  HUMAN_GATE_TTL_MS,
  HUMAN_LONG_TTL_MS,
  HUMAN_PENDING_TTL_MS,
  TASK_DENY,
  TASK_GRANT_15,
  TASK_GRANT_60,
  TASK_OPTION_LABELS,
  createHumanGate,
  isReadOnlyToolCall,
  isTrustedHumanMessage,
  questionOf,
  requiredScopesFor,
} from '../lib/human-gate.js'
import { apply } from '../lib/index.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const pluginDir = path.resolve(here, '..')
const tempStore = path.join(pluginDir, '.human-gate-test-store')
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
    console.log(`      ${String(error && error.message).split('\n')[0]}`)
  }
}
const ok = (cond, message) => {
  if (!cond) throw new Error(message || 'assertion failed')
}
const eq = (actual, expected, message) => {
  if (actual !== expected) throw new Error(message || `expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`)
}

function makeCtx(storeDir) {
  const events = new Map()
  const effects = []
  const guards = []
  const sections = []
  const toolMap = new Map()
  const env = { currentAgentId: 'agent-main' }
  const sessions = {
    'agent-main': { header: { origin: 'main', cwd: pluginDir }, ownEvents: () => [], deriveMessages: () => [] },
    'agent-other': { header: { origin: 'main', cwd: pluginDir }, ownEvents: () => [], deriveMessages: () => [] },
  }
  const ctx = {
    get(name) {
      if (name === 'projectDocs') return { storeDir, config: {} }
      if (name === 'agents') {
        return {
          list: () => [],
          get: () => undefined,
          currentInitiator: () => ({ id: env.currentAgentId }),
        }
      }
      if (name === 'sessions') return { get: (id) => sessions[id] }
      if (name === 'systemPrompt') return { section: (section) => sections.push(section) }
      return undefined
    },
    on(name, fn) {
      if (!events.has(name)) events.set(name, [])
      events.get(name).push(fn)
    },
    effect(fn) {
      effects.push(fn)
    },
    tools: {
      register: (tool) => {
        toolMap.set(tool.name, tool)
      },
      guard: (fn) => {
        guards.push(fn)
      },
    },
    webServer: { register: () => {} },
    getOrigin: () => 'http://127.0.0.1:0',
  }
  return { ctx, env, events, effects, guards, sections, toolMap }
}

function mountHumanGate(storeDir, overrides = {}) {
  const env = makeCtx(storeDir)
  apply(env.ctx, {
    storeDir,
    humanGate: true,
    disciplineGuard: false,
    disciplineGuardMode: 'write',
    disciplinePrompt: false,
    workflowPrompt: false,
    supervisor: false,
    requireDocsBeforeWrite: false,
    timeoutGuard: false,
    linkGuard: false,
    circuitBreaker: false,
    proofGate: false,
    projectBinding: false,
    planGate: false,
    confirmationGate: false,
    behaviourGuards: false,
    mechanicalReminders: false,
    askGuard: false,
    repeatRead: false,
    compilerFirst: false,
    longCommand: false,
    testIntegrityGate: false,
    gateCards: false,
    ...overrides,
  })
  for (const fn of env.effects) {
    try {
      fn()
    } catch (error) {
      throw new Error(`effect failed: ${error && error.message}`, { cause: error })
    }
  }
  return env
}

function call(name, args, agentId = 'agent-main') {
  return { agent: { id: agentId }, name, arguments: args }
}

function runGuards(env, execution) {
  for (const guard of env.guards) {
    let result
    try {
      result = guard(execution)
    } catch (error) {
      throw new Error(`guard threw: ${error && error.stack}`, { cause: error })
    }
    if (result !== undefined) return result
  }
  return undefined
}

async function getUserAnswer(env, agentId, questions) {
  const execution = { agent: { id: agentId }, name: 'ask_user_question', arguments: { questions } }
  eq(runGuards(env, execution), undefined, 'ask_user_question 本身必须不需要授权')
  return execution
}

async function answerWith(env, execution, text) {
  const result = { isError: false, content: [{ type: 'text', text }] }
  for (const handler of env.events.get('tools/result') || []) {
    await handler(execution, result)
  }
}

async function humanSays(env, agentId, text, source = { kind: 'user', rpcId: 'rpc-test' }, role = 'user') {
  const payload = {
    agent: { id: agentId },
    messages: [{ role, source, content: [{ type: 'text', text }] }],
  }
  for (const handler of env.events.get('agent/pre-step') || []) {
    await handler(payload, async () => undefined)
  }
}

const requestArgs = (scopes = ['edit', 'shell', 'docs']) => ({
  action: 'request_human_approval',
  goal: '修复项目文档插件的已知提示并发布补丁',
  plan: '修改 lib 与文档，补测试，跑全量验证后提交并发布',
  scopes,
})

console.log('task-level human approval')

await test('策略：只读、上下文压缩与问答工具不需要授权；写与命令按能力分类', () => {
  for (const name of [
    'read',
    'read_image',
    'grep',
    'glob',
    'web_search',
    'web_fetch',
    'list_agents',
    'list_subagent_models',
    'job_output',
    'job_list',
    'skill',
    'timeline_read',
    'timeline_pull',
    'team_task_list',
    'team_task_get',
    'get_goal',
    'acp_status',
    'acp_cache',
    'search_context',
    'compress',
    'decompress',
    'user_terminal_list',
    'user_terminal_read',
    'ask_user_question',
  ]) {
    eq(isReadOnlyToolCall(name, {}), true, `${name} 应不需要授权`)
  }
  eq(isReadOnlyToolCall('project_docs', { action: 'read_doc' }), true)
  eq(isReadOnlyToolCall('project_docs', { action: 'status' }), true)
  eq(isReadOnlyToolCall('kb', { action: 'get' }), true)
  eq(isReadOnlyToolCall('kb', { action: 'audit' }), false)
  eq(isReadOnlyToolCall('project_docs_write', { action: 'request_human_approval' }), true, '申请入口必须免授权')
  eq(isReadOnlyToolCall('project_docs_write', { action: 'write_doc' }), false)
  for (const name of ['write', 'edit', 'multi_edit', 'apply_patch', 'pwsh', 'bash', 'run_code', 'cua_run_code', 'present', 'subagent', 'send_message', 'unknown_future_tool']) {
    eq(isReadOnlyToolCall(name, {}), false, `${name} 必须有任务授权`)
  }
  eq(requiredScopesFor('read', {}).length, 0)
  eq(requiredScopesFor('project_docs_write', { action: 'request_human_approval' }).length, 0)
  eq(requiredScopesFor('write', {}).join(','), 'edit')
  eq(requiredScopesFor('apply_patch', {}).join(','), 'edit')
  eq(requiredScopesFor('pwsh', {}).join(','), 'shell')
  eq(requiredScopesFor('run_code', {}).join(','), 'shell')
  eq(requiredScopesFor('project_docs_write', { action: 'write_doc' }).join(','), 'docs')
  eq(requiredScopesFor('team_task_create', {}).join(','), 'coordinate')
  eq(requiredScopesFor('unknown_future_tool', {}).join(','), 'shell')
})

await test('人类来源判定只认真实 user 消息的 rpcId；合成 kind=user 通知不算人', () => {
  eq(isTrustedHumanMessage({ role: 'user', source: { kind: 'user', rpcId: 'rpc-1' } }), true)
  eq(isTrustedHumanMessage({ role: 'user', source: { kind: 'user' } }), false)
  eq(isTrustedHumanMessage({ role: 'user', source: { kind: 'user', rpcId: '  ' } }), false)
  eq(isTrustedHumanMessage({ role: 'assistant', source: { kind: 'user', rpcId: 'rpc-1' } }), false)
  eq(isTrustedHumanMessage({ role: 'user', source: { kind: 'user-question-reply', rpcId: 'rpc-1' } }), false)
  eq(isTrustedHumanMessage({ role: 'user', source: { kind: 'project-docs', rpcId: 'rpc-1' } }), false)
  eq(isTrustedHumanMessage(null), false)
})

await test('申请需要完整目标、计划和能力；原生选项固定三项，允许后只在所选时限与范围内生效', () => {
  let clock = 1000
  let codeSeq = 0
  const gate = createHumanGate({ now: () => clock, taskTtlMs: 1000, longTtlMs: 5000, codeFor: () => `abc23${++codeSeq}` })
  eq(gate.issueTask('a', { goal: '', plan: 'p', scopes: ['edit'] }), null)
  eq(gate.issueTask('a', { goal: 'g', plan: '', scopes: ['edit'] }), null)
  eq(gate.issueTask('a', { goal: 'g', plan: 'p', scopes: [] }), null)
  const first = gate.issueTask('a', { goal: '修 bug', plan: '改文件再测试', scopes: ['files', 'commands', 'docs'] })
  ok(first !== null)
  eq(first.scopes.join(','), 'edit,shell,docs')
  eq(gate.issueTask('a', { goal: '修 bug', plan: '改文件再测试', scopes: ['files', 'commands', 'docs'] }).code, first.code, '相同申请不刷新码')
  const question = questionOf(first)
  eq(question.options.map((option) => option.label).join('|'), TASK_OPTION_LABELS.join('|'))
  ok(question.question.includes('目标：修 bug') && question.question.includes('改文件再测试'))
  eq(gate.answerQuestion('a', '乱选').kind, 'none')
  ok(gate.pendingTask('a') !== undefined)
  const denied = gate.issueTask('a', { goal: '改计划', plan: '换范围', scopes: ['edit'] })
  const deny = gate.answerQuestion('a', TASK_DENY)
  eq(deny.kind, 'deny')
  eq(gate.pendingTask('a'), undefined)
  eq(gate.activeGrant('a'), undefined)
  gate.issueTask('a', { goal: 'g', plan: 'p', scopes: ['edit'] })
  const approved = gate.answerQuestion('a', TASK_GRANT_60)
  eq(approved.kind, 'task')
  eq(gate.activeGrant('a').scopes.join(','), 'edit')
  eq(gate.activeGrant('a').expiresAt - clock, 5000)
  clock += 4999
  ok(gate.activeGrant('a') !== undefined)
  clock += 1
  eq(gate.activeGrant('a'), undefined, '60 分钟档在到期点失效')
  gate.issueTask('a', { goal: 'g2', plan: 'p2', scopes: ['shell'] })
  const short = gate.answerQuestion('a', TASK_GRANT_15)
  eq(short.kind, 'task')
  eq(gate.activeGrant('a').expiresAt - clock, 1000)
  clock += 1000
  eq(gate.activeGrant('a'), undefined, '15 分钟档在到期点失效')
  ok(denied !== null && first.code !== denied.code, '不同申请会更新待确认内容')
  eq(HUMAN_GATE_TTL_MS, 15 * 60 * 1000)
  eq(HUMAN_LONG_TTL_MS, 60 * 60 * 1000)
})

await test('挂起的操作申请不随授权档过期；回答后从回答时刻起计时', () => {
  let clock = 1000
  const gate = createHumanGate({ now: () => clock, taskTtlMs: 1000, longTtlMs: 5000, codeFor: () => 'pend23' })
  const pending = gate.issueTask('a', { goal: 'g', plan: 'p', scopes: ['edit'] })
  eq(pending.expiresAt - clock, HUMAN_PENDING_TTL_MS)
  eq(HUMAN_PENDING_TTL_MS, 24 * 60 * 60 * 1000)
  clock += 20 * 60 * 1000
  ok(gate.pendingTask('a') !== undefined, '20 分钟后原 15 分钟档已过，但申请仍应在')
  const approved = gate.answerQuestion('a', TASK_GRANT_15)
  eq(approved.kind, 'task')
  eq(gate.activeGrant('a').expiresAt - clock, 1000, '授权从人类回答的时刻开始算')
})

await test('聊天兜底：只有真实用户消息里的确认任务码能产生 15 分钟授权，且一次性', async () => {
  const gate = createHumanGate({ now: () => 1000, codeFor: () => 'xyz789' })
  gate.issueTask('a', { goal: 'g', plan: 'p', scopes: ['edit'] })
  eq(gate.consumeUserMessage('确认任务 234567').kind, 'invalid')
  eq(gate.activeGrant('a'), undefined)
  eq(gate.consumeUserMessage(`${CONFIRM_TASK_PREFIX} xyz789`).kind, 'task')
  ok(gate.activeGrant('a') !== undefined)
  eq(gate.activeGrant('a').expiresAt - 1000, HUMAN_GATE_TTL_MS)
  eq(gate.consumeUserMessage(`${CONFIRM_TASK_PREFIX} xyz789`).kind, 'invalid', '同一个码不能重复授权')

  const env = mountHumanGate(path.join(tempStore, 'chat-fallback'))
  const args = requestArgs()
  const result = await env.toolMap.get('project_docs_write').execute(args)
  const code = /([A-Z2-9]{6})/.exec(result.fallback_text)[1]
  const write = call('write', { file_path: 'a.txt', content: 'one' })
  ok(runGuards(env, write).includes('待人类确认'), '申请后等待用户回答，不重复发码')
  for (const [source, role] of [
    [{ kind: 'project-docs', rpcId: 'rpc-forged-1' }, 'user'],
    [{ kind: 'assistant', rpcId: 'rpc-forged-2' }, 'user'],
    [{ kind: 'user' }, 'user'],
    [{ kind: 'user', rpcId: 'rpc-fake-role' }, 'assistant'],
  ]) {
    await humanSays(env, 'agent-main', `${CONFIRM_TASK_PREFIX} ${code}`, source, role)
  }
  ok(runGuards(env, write).includes('待人类确认'), '合成通知或助手文本不能授权')
  await humanSays(env, 'agent-main', `${CONFIRM_TASK_PREFIX} ${code}`, { kind: 'user', rpcId: 'rpc-real-1' }, 'user')
  eq(runGuards(env, write), undefined, '真实用户确认任务后，同范围内的写直接放行')
  eq(runGuards(env, call('write', { file_path: 'b.txt', content: 'two' })), undefined, '授权是任务级而不是单次调用')
})

await test('端到端：未授权写被拦住并引导申请；原生问答点选允许后按能力放行，越界调用继续拦截', async () => {
  const env = mountHumanGate(path.join(tempStore, 'native-flow'))
  const write = call('write', { file_path: 'a.txt', content: 'one' })
  const firstBlock = runGuards(env, write)
  ok(typeof firstBlock === 'string')
  ok(firstBlock.includes('request_human_approval') && firstBlock.includes('ask_user_question'))
  ok(firstBlock.includes('不需要复制确认码') && firstBlock.includes('15 分钟') && firstBlock.includes('不批准'))
  eq(runGuards(env, call('read', { file_path: 'a.txt' })), undefined)
  eq(runGuards(env, call('project_docs', { action: 'status' })), undefined)

  const args = requestArgs(['edit', 'shell', 'docs'])
  eq(runGuards(env, call('project_docs_write', args)), undefined, '申请入口本身不需要授权')
  const plan = await env.toolMap.get('project_docs_write').execute(args)
  eq(plan.status, 'waiting_for_human')
  eq(plan.questionPlan.questions.length, 1)
  eq(plan.questionPlan.questions[0].options.map((option) => option.label).join('|'), TASK_OPTION_LABELS.join('|'))
  const waiting = runGuards(env, write)
  ok(waiting.includes('待人类确认') && waiting.includes('不要重复申请'))
  ok(!waiting.includes('request_human_approval），'), '待确认时不应再次引导重复申请')

  const questionExecution = await getUserAnswer(env, 'agent-main', plan.questionPlan.questions)
  await answerWith(env, questionExecution, `用户已回答：\n已选择：${TASK_GRANT_15}`)
  eq(runGuards(env, write), undefined, '用户允许后 edit 放行')
  eq(runGuards(env, call('edit', { file_path: 'a.txt' })), undefined)
  eq(runGuards(env, call('pwsh', { command: 'node -v' })), undefined)
  eq(runGuards(env, call('project_docs_write', { action: 'write_doc', project: 'p', doc_name: 'X.md', content: 'x' })), undefined)
  const coordinateBlock = runGuards(env, call('team_task_create', { subject: 'x', description: 'y' }))
  ok(typeof coordinateBlock === 'string' && coordinateBlock.includes('还没有覆盖') && coordinateBlock.includes('coordinate'))
  eq(runGuards(env, call('read', { file_path: 'a.txt' })), undefined, '只读永远不受授权范围限制')

  const other = runGuards(env, call('write', { file_path: 'b.txt', content: 'two' }, 'agent-other'))
  ok(typeof other === 'string' && other.includes('request_human_approval'), '另一个会话不继承授权')
})

await test('不批准后不能执行，需重新发起申请；不批准标签不会产生任何能力', async () => {
  const env = mountHumanGate(path.join(tempStore, 'deny-flow'))
  const plan = await env.toolMap.get('project_docs_write').execute(requestArgs(['edit']))
  const questionExecution = await getUserAnswer(env, 'agent-main', plan.questionPlan.questions)
  await answerWith(env, questionExecution, `用户已回答：\n已选择：${TASK_DENY}`)
  const write = call('write', { file_path: 'a.txt', content: 'one' })
  const blocked = runGuards(env, write)
  ok(typeof blocked === 'string' && blocked.includes('request_human_approval') && !blocked.includes('待人类确认'))
  await answerWith(env, questionExecution, `已选择：${TASK_DENY}`)
  ok(runGuards(env, write).includes('request_human_approval'))
})

await test('问答结果观察器只处理待确认的同一问题，不把普通问答或错误结果当授权', async () => {
  const env = mountHumanGate(path.join(tempStore, 'observer-flow'))
  const plan = await env.toolMap.get('project_docs_write').execute(requestArgs(['edit']))
  const execution = await getUserAnswer(env, 'agent-main', plan.questionPlan.questions)
  const write = call('write', { file_path: 'a.txt', content: 'one' })
  await answerWith(env, { ...execution, arguments: { questions: [{ id: 'other', question: '今天吃什么' }] } }, `已选择：${TASK_GRANT_15}`)
  ok(runGuards(env, write).includes('待人类确认'), '无关问题不能授权')
  for (const handler of env.events.get('tools/result') || []) {
    await handler(execution, { isError: true, content: [{ type: 'text', text: `已选择：${TASK_GRANT_15}` }] })
  }
  ok(runGuards(env, write).includes('待人类确认'), '错误结果不能授权')
  await answerWith(env, execution, '还没有选择任何标签，只是一段说明')
  ok(runGuards(env, write).includes('待人类确认'), '答案不包含任何选项时保持待确认')
  await answerWith(env, execution, `已选择：${TASK_GRANT_15}`)
  eq(runGuards(env, write), undefined)
})

await test('范围升级：只批准 edit 时命令被拒并说明缺什么；重新申请获批后可用，旧授权不扩建', async () => {
  const env = mountHumanGate(path.join(tempStore, 'scope-flow'))
  const firstPlan = await env.toolMap.get('project_docs_write').execute(requestArgs(['edit']))
  await answerWith(env, await getUserAnswer(env, 'agent-main', firstPlan.questionPlan.questions), `已选择：${TASK_GRANT_15}`)
  eq(runGuards(env, call('edit', { file_path: 'a.txt' })), undefined)
  const shellBlock = runGuards(env, call('pwsh', { command: 'node -v' }))
  ok(typeof shellBlock === 'string' && shellBlock.includes('还没有覆盖') && shellBlock.includes('shell'))
  eq(runGuards(env, call('edit', { file_path: 'b.txt' })), undefined, '被拒的越界调用不会撤销已有 edit 授权')
  const secondPlan = await env.toolMap.get('project_docs_write').execute({ ...requestArgs(['edit', 'shell']), goal: '在已有授权上增加命令执行' })
  await answerWith(env, await getUserAnswer(env, 'agent-main', secondPlan.questionPlan.questions), `已选择：${TASK_GRANT_60}`)
  eq(runGuards(env, call('pwsh', { command: 'node -v' })), undefined)
  eq(runGuards(env, call('edit', { file_path: 'c.txt' })), undefined)
})

await test('PTC/嵌套调用：同一任务授权覆盖范围内嵌套调用，不按每次调用重新索码；外部会话不继承', async () => {
  const env = mountHumanGate(path.join(tempStore, 'ptc-flow'))
  const plan = await env.toolMap.get('project_docs_write').execute(requestArgs(['edit', 'shell', 'docs', 'coordinate']))
  await answerWith(env, await getUserAnswer(env, 'agent-main', plan.questionPlan.questions), `已选择：${TASK_GRANT_60}`)
  const program = { code: 'const r = await tools.write({ file_path: "a.txt", content: "one" }); return r', description: '通过 PTC 写文件' }
  eq(runGuards(env, call('run_code', program)), undefined, 'run_code 由 shell 授权放行')
  const child = (name, args) => ({
    agent: { id: 'agent-main' },
    name,
    arguments: args,
    ['token']: 'ptc-child',
    callId: 'ptc-child-call',
    parent: { ['token']: 'outer-token', host: true },
  })
  eq(runGuards(env, child('write', { file_path: 'a.txt', content: 'one' })), undefined)
  eq(runGuards(env, child('write', { file_path: 'b.txt', content: 'two' })), undefined, '同一任务内多次写不再逐个确认')
  eq(runGuards(env, child('project_docs_write', { action: 'write_doc', project: 'p', doc_name: 'X.md', content: 'x' })), undefined)
  eq(runGuards(env, child('ask_user_question', { question: '顺便问一下' })), undefined, '问答本身是只读工具')
  const other = runGuards(env, { ...child('write', { file_path: 'c.txt', content: 'x' }), agent: { id: 'agent-other' } })
  ok(typeof other === 'string' && other.includes('request_human_approval'))
})

await test('人类授权门禁抛错时 fail-closed 拒绝本次调用，不把它交给后续门禁或放行', () => {
  const env = mountHumanGate(path.join(tempStore, 'fail-closed-flow'))
  eq(typeof env.guards[0], 'function', 'human gate 应是第一个注册的工具门禁')
  const poisoned = { agent: { id: 'agent-main' }, name: 'write' }
  Object.defineProperty(poisoned, 'arguments', {
    enumerable: true,
    get() {
      throw new Error('poisoned arguments')
    },
  })
  const result = runGuards(env, poisoned)
  ok(typeof result === 'string' && result.includes('安全拒绝'), '内部错误必须返回拒绝文案')
  ok(result.includes('fail-closed'), '拒绝文案应说明是 fail-closed')
})

await test('非只读工具的参数不是对象时拒绝，不按空对象跳过范围判断', () => {
  const env = mountHumanGate(path.join(tempStore, 'args-shape-flow'))
  const ambiguous = runGuards(env, {
    agent: { id: 'agent-main' },
    name: 'write',
    arguments: JSON.stringify({ file_path: 'a.txt', content: 'x' }),
  })
  ok(typeof ambiguous === 'string' && ambiguous.includes('参数不是对象'))
  eq(runGuards(env, call('read', { file_path: 'a.txt' })), undefined)
})

await test('status 如实报告人类授权门禁安装状态；humanGate:false 时其他工具不受限', async () => {
  const normal = mountHumanGate(path.join(tempStore, 'status-ok'))
  const status = await normal.toolMap.get('project_docs').execute({ action: 'status' })
  eq(status.human_gate.enabled, true)
  eq(status.human_gate.installed, true)
  eq(status.human_gate.pending_task, null)
  eq(status.human_gate.active_grant, null)

  // A fresh mount with tools.guard removed before effects run.
  const unavailable = makeCtx(path.join(tempStore, 'status-degraded-2'))
  unavailable.ctx.tools.guard = undefined
  apply(unavailable.ctx, {
    storeDir: path.join(tempStore, 'status-degraded-2'),
    humanGate: true,
    disciplineGuard: false,
    supervisor: false,
    requireDocsBeforeWrite: false,
    timeoutGuard: false,
    linkGuard: false,
    circuitBreaker: false,
    proofGate: false,
    projectBinding: false,
    planGate: false,
    confirmationGate: false,
    behaviourGuards: false,
    mechanicalReminders: false,
    askGuard: false,
    repeatRead: false,
    compilerFirst: false,
    longCommand: false,
    testIntegrityGate: false,
    gateCards: false,
  })
  for (const fn of unavailable.effects) fn()
  const degradedStatus = await unavailable.toolMap.get('project_docs').execute({ action: 'status' })
  eq(degradedStatus.human_gate.enabled, true)
  eq(degradedStatus.human_gate.installed, false, '缺少 tools.guard 时不能谎报已安装')

  const off = mountHumanGate(path.join(tempStore, 'off-flow'), { humanGate: false })
  eq(runGuards(off, call('write', { file_path: 'a.txt', content: 'x' })), undefined)
})

await test('Trace Mode 逃生动作免 docs 授权，但普通项目文档写入仍需授权', () => {
  const traceArgs = { action: 'trace_report', project: 'p', trigger_id: 'fp@at', evidence: 'trace' }
  const writeArgs = { action: 'write_doc', project: 'p', doc_name: 'PROJECT.md', content: 'x' }
  eq(requiredScopesFor('project_docs_write', traceArgs).length, 0, 'trace_report 必须能解除断路器死锁')
  eq(requiredScopesFor('project_docs_write', writeArgs).join(','), 'docs', '普通文档写入仍需要 docs 能力')

  const env = mountHumanGate(path.join(tempStore, 'trace-escape-flow'))
  eq(runGuards(env, call('project_docs_write', traceArgs)), undefined, '没有 docs grant 时 trace_report 必须通过 humanGate')
  const blocked = runGuards(env, call('project_docs_write', writeArgs))
  ok(typeof blocked === 'string' && blocked.includes('docs'), '同一会话的普通 write_doc 仍被 docs 授权拦截')
})

fs.rmSync(tempStore, { recursive: true, force: true })

console.log('')
if (failed > 0) {
  console.log(`${passed} passed, ${failed} failed`)
  for (const failure of failures) console.log(`- ${failure.name}: ${failure.error && failure.error.stack}`)
  process.exit(1)
} else {
  console.log(`${passed} passed, 0 failed`)
  process.exit(0)
}
