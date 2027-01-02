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
  HUMAN_TTL_8H,
  HUMAN_TTL_24H,
  TASK_DENY,
  TASK_GRANT_8H,
  TASK_GRANT_24H,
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
  const routes = []
  const toolMap = new Map()
  const services = {}
  const env = { currentAgentId: 'agent-main' }
  const sessions = {
    'agent-main': { header: { origin: 'main', cwd: pluginDir }, ownEvents: () => [], deriveMessages: () => [] },
    'agent-other': { header: { origin: 'main', cwd: pluginDir }, ownEvents: () => [], deriveMessages: () => [] },
  }
  const ctx = {
    get(name) {
      if (services[name] !== undefined) return services[name]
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
    webServer: { register: (route) => { routes.push(route); return () => {} }, getOrigin: () => 'http://127.0.0.1:0' },
    getOrigin: () => 'http://127.0.0.1:0',
  }
  return { ctx, env, events, effects, guards, sections, routes, toolMap, services }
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
  const approved = gate.answerQuestion('a', TASK_GRANT_24H)
  eq(approved.kind, 'task')
  eq(gate.activeGrant('a').scopes.join(','), 'edit')
  eq(gate.activeGrant('a').expiresAt - clock, 5000)
  clock += 4999
  ok(gate.activeGrant('a') !== undefined)
  clock += 1
  eq(gate.activeGrant('a'), undefined, '24 小时档在到期点失效')
  gate.issueTask('a', { goal: 'g2', plan: 'p2', scopes: ['shell'] })
  const short = gate.answerQuestion('a', TASK_GRANT_8H)
  eq(short.kind, 'task')
  eq(gate.activeGrant('a').expiresAt - clock, 1000)
  clock += 1000
  eq(gate.activeGrant('a'), undefined, '8 小时档在到期点失效')
  ok(denied !== null && first.code !== denied.code, '不同申请会更新待确认内容')
  eq(HUMAN_TTL_8H, 8 * 60 * 60 * 1000)
  eq(HUMAN_TTL_24H, 24 * 60 * 60 * 1000)
})

await test('挂起的操作申请无限期保留；回答后从回答时刻起计时', () => {
  let clock = 1000
  const gate = createHumanGate({ now: () => clock, taskTtlMs: 1000, longTtlMs: 5000, codeFor: () => 'pend23' })
  const pending = gate.issueTask('a', { goal: 'g', plan: 'p', scopes: ['edit'] })
  eq(pending.expiresAt, undefined, '挂起申请不再带过期时间')
  eq(pending.status, 'pending')
  clock += 365 * 24 * 60 * 60 * 1000
  ok(gate.pendingTask('a') !== undefined, '一年后申请仍在，不会自动过期')
  const approved = gate.answerQuestion('a', TASK_GRANT_8H)
  eq(approved.kind, 'task')
  eq(gate.activeGrant('a').expiresAt - clock, 1000, '授权从人类回答的时刻开始算')
})

await test('挂起申请持久化到 stateFile，重启后恢复；批准/拒绝/取消清理', () => {
  const dir = path.join(tempStore, 'persist-flow')
  fs.mkdirSync(dir, { recursive: true })
  const file = path.join(dir, 'human-gate-pending.json')
  const events = []
  const gate = createHumanGate({ now: () => 1000, codeFor: () => 'pers01', stateFile: file, onChange: (event) => events.push(event.type) })
  gate.issueTask('a', { goal: 'g', plan: 'p', scopes: ['edit', 'shell'] })
  ok(fs.existsSync(file))
  eq(JSON.parse(fs.readFileSync(file, 'utf8')).pending.a.status, 'pending')
  eq(events.join(','), 'issued')
  const restored = createHumanGate({ now: () => 1000, stateFile: file })
  ok(restored.pendingTask('a') !== undefined, '新实例从磁盘恢复挂起申请')
  eq(restored.pendingTask('a').scopes.join(','), 'edit,shell')
  eq(restored.activeGrant('a'), undefined, '重启不恢复 active grant')
  const approved = restored.answerQuestion('a', TASK_GRANT_24H)
  eq(approved.kind, 'task')
  ok(restored.activeGrant('a') !== undefined)
  eq(JSON.parse(fs.readFileSync(file, 'utf8')).pending.a, undefined, '批准后从磁盘移除')
  restored.issueTask('b', { goal: 'g', plan: 'p', scopes: ['edit'] })
  eq(restored.cancelPending('b').kind, 'cancel')
  eq(JSON.parse(fs.readFileSync(file, 'utf8')).pending.b, undefined, '取消后从磁盘移除')
  restored.issueTask('c', { goal: 'g', plan: 'p', scopes: ['edit'] })
  eq(restored.answerQuestion('c', TASK_DENY).kind, 'deny')
  eq(JSON.parse(fs.readFileSync(file, 'utf8')).pending.c, undefined, '拒绝后从磁盘移除')
})

await test('stateFile 损坏或字段不全时降级为空队列，不阻断挂载', () => {
  const dir = path.join(tempStore, 'corrupt-flow')
  fs.mkdirSync(dir, { recursive: true })
  const file = path.join(dir, 'human-gate-pending.json')
  fs.writeFileSync(file, '{not json', 'utf8')
  const warnings = []
  const gate = createHumanGate({ stateFile: file, logger: { warn: (message) => warnings.push(message) } })
  eq(gate.pendingCount(), 0)
  ok(warnings.length === 1 && warnings[0].includes('无法读取'))
  ok(gate.issueTask('a', { goal: 'g', plan: 'p', scopes: ['edit'] }) !== null, '损坏后仍可继续工作')
  fs.writeFileSync(file, JSON.stringify({ version: 1, pending: { a: { agentId: 'a', goal: 'g', plan: 'p', scopes: ['edit'], code: 'ABCDEF', questionId: 'q', status: 'pending' }, b: { agentId: 'b', status: 'done', goal: 'g', plan: 'p', scopes: ['edit'], code: 'GHIJKL', questionId: 'q2' } } }), 'utf8')
  const partial = createHumanGate({ stateFile: file })
  ok(partial.pendingTask('a') !== undefined, '字段完整的条目恢复')
  eq(partial.pendingTask('b'), undefined, '非 pending 条目被忽略')
})

await test('聊天兜底：只有真实用户消息里的确认任务码能产生 8 小时授权，且一次性', async () => {
  const gate = createHumanGate({ now: () => 1000, codeFor: () => 'xyz789' })
  gate.issueTask('a', { goal: 'g', plan: 'p', scopes: ['edit'] })
  eq(gate.consumeUserMessage('确认任务 234567').kind, 'invalid')
  eq(gate.activeGrant('a'), undefined)
  eq(gate.consumeUserMessage(`${CONFIRM_TASK_PREFIX} xyz789`).kind, 'task')
  ok(gate.activeGrant('a') !== undefined)
  eq(gate.activeGrant('a').expiresAt - 1000, HUMAN_TTL_8H)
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
  ok(firstBlock.includes('不需要复制确认码') && firstBlock.includes('8 小时') && firstBlock.includes('不批准'))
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
  await answerWith(env, questionExecution, `用户已回答：\n已选择：${TASK_GRANT_8H}`)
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
  await answerWith(env, { ...execution, arguments: { questions: [{ id: 'other', question: '今天吃什么' }] } }, `已选择：${TASK_GRANT_8H}`)
  ok(runGuards(env, write).includes('待人类确认'), '无关问题不能授权')
  for (const handler of env.events.get('tools/result') || []) {
    await handler(execution, { isError: true, content: [{ type: 'text', text: `已选择：${TASK_GRANT_8H}` }] })
  }
  ok(runGuards(env, write).includes('待人类确认'), '错误结果不能授权')
  await answerWith(env, execution, '还没有选择任何标签，只是一段说明')
  ok(runGuards(env, write).includes('待人类确认'), '答案不包含任何选项时保持待确认')
  await answerWith(env, execution, `已选择：${TASK_GRANT_8H}`)
  eq(runGuards(env, write), undefined)
})

await test('范围升级：只批准 edit 时命令被拒并说明缺什么；重新申请获批后可用，旧授权不扩建', async () => {
  const env = mountHumanGate(path.join(tempStore, 'scope-flow'))
  const firstPlan = await env.toolMap.get('project_docs_write').execute(requestArgs(['edit']))
  await answerWith(env, await getUserAnswer(env, 'agent-main', firstPlan.questionPlan.questions), `已选择：${TASK_GRANT_8H}`)
  eq(runGuards(env, call('edit', { file_path: 'a.txt' })), undefined)
  const shellBlock = runGuards(env, call('pwsh', { command: 'node -v' }))
  ok(typeof shellBlock === 'string' && shellBlock.includes('还没有覆盖') && shellBlock.includes('shell'))
  eq(runGuards(env, call('edit', { file_path: 'b.txt' })), undefined, '被拒的越界调用不会撤销已有 edit 授权')
  const secondPlan = await env.toolMap.get('project_docs_write').execute({ ...requestArgs(['edit', 'shell']), goal: '在已有授权上增加命令执行' })
  await answerWith(env, await getUserAnswer(env, 'agent-main', secondPlan.questionPlan.questions), `已选择：${TASK_GRANT_24H}`)
  eq(runGuards(env, call('pwsh', { command: 'node -v' })), undefined)
  eq(runGuards(env, call('edit', { file_path: 'c.txt' })), undefined)
})

await test('PTC/嵌套调用：同一任务授权覆盖范围内嵌套调用，不按每次调用重新索码；外部会话不继承', async () => {
  const env = mountHumanGate(path.join(tempStore, 'ptc-flow'))
  const plan = await env.toolMap.get('project_docs_write').execute(requestArgs(['edit', 'shell', 'docs', 'coordinate']))
  await answerWith(env, await getUserAnswer(env, 'agent-main', plan.questionPlan.questions), `已选择：${TASK_GRANT_24H}`)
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
    arguments: '[1,2,3]',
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

await test('同目标换范围后，旧问答或无关联回执不能处理新申请', async () => {
  const env = mountHumanGate(path.join(tempStore, 'replaced-question'))
  const tool = env.toolMap.get('project_docs_write')
  const old = await tool.execute(requestArgs(['edit']))
  const next = await tool.execute(requestArgs(['edit', 'shell']))
  const pending = () => runGuards(env, call('write', { file_path: 'demo.txt' }))
  const question = await getUserAnswer(env, 'agent-main', old.questionPlan.questions)
  await answerWith(env, question, `已选择：${TASK_GRANT_8H}`)
  ok(pending()?.includes('待人类确认'))
  await answerWith(env, { ...question, arguments: {} }, `已选择：${TASK_DENY}`)
  ok(pending()?.includes('待人类确认'))
  await answerWith(env, { ...question, arguments: JSON.stringify(next.questionPlan) }, `已选择：${TASK_GRANT_8H}`)
  eq(pending(), undefined)
})

await test('嵌套恢复：读仍需 shell，认领和绑定还需 docs，追加语句不是恢复动作', async () => {
  const env = mountHumanGate(path.join(tempStore, 'nested-recovery'))
  const { recoveryCall, docBootstrap } = await import('../lib/recovery-call.js')
  const check = code => runGuards(env, call('run_code', { code }))
  const read = docBootstrap('demo', 'project')
  const claim = 'inspect(await tools.project_docs_write({"action":"claim_work","project":"demo","agent":"me","scope":"docs/"}))'
  const bind = 'inspect(await tools.project_docs_write({"action":"bind_project","project":"demo"}))'
  ok(check(read))
  async function grant(scopes) {
    const v = await env.toolMap.get('project_docs_write').execute(requestArgs(scopes))
    await answerWith(env, await getUserAnswer(env, 'agent-main', v.questionPlan.questions), `已选择：${TASK_GRANT_8H}`)
  }
  await grant(['shell'])
  eq(check(read), undefined)
  ok(check(bind))
  ok(check(claim))
  await grant(['shell', 'docs'])
  eq(check(bind), undefined)
  eq(check(claim), undefined)
  for (const bad of [read + ';true', read.replace('PROJECT.md', 'SECRET.md'), claim.replace('claim_work', 'write_doc'), bind.replace('demo', 'x" + fn() + "')]) eq(recoveryCall(bad), null)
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

await test('同一真人请求合并待批范围，不跨请求继承', async () => {
  const env = mountHumanGate(path.join(tempStore, 'pending-union'))
  let rpcId = 'first'
  env.ctx.get('sessions').get('agent-main').deriveMessages = () => [{ role: 'user', source: { kind: 'user', rpcId }, content: '相同标题' }]
  const asked = []
  env.services.userQuestions = { ask: async ({ questions }) => { asked.push(questions[0]); return { answers: [] } } }
  ok(runGuards(env, call('write', { file_path: 'demo.txt' })))
  ok(runGuards(env, call('project_docs_write', { action: 'claim_work' })))
  eq(asked.length, 2)
  ok(asked[1].question.includes('edit') && asked[1].question.includes('docs'))
  ok(asked[0].id !== asked[1].id)
  rpcId = 'second'
  ok(runGuards(env, call('run_code', { code: '1' })))
  ok(asked[2].question.includes('shell') && !asked[2].question.includes('docs'))
})

await test('合并后旧卡批准无效，仅新卡批准才放行两项', async () => {
  const env = mountHumanGate(path.join(tempStore, 'late-union'))
  const rpcId = 'first'
  env.ctx.get('sessions').get('agent-main').deriveMessages = () => [{ role: 'user', source: { kind: 'user', rpcId }, content: '相同标题' }]
  const replies = []
  env.services.userQuestions = { ask: ({ questions }) => new Promise(resolve => {
    replies.push(() => resolve({ answers: [{ id: questions[0].id, selected: [TASK_GRANT_8H] }] }))
  }) }
  const edit = () => runGuards(env, call('write', { file_path: 'demo.txt' }))
  const docs = () => runGuards(env, call('project_docs_write', { action: 'claim_work' }))
  ok(edit())
  ok(docs())
  eq(replies.length, 2)
  replies[0]()
  await new Promise(resolve => setImmediate(resolve))
  ok(edit())
  ok(docs())
  eq(replies.length, 2)
  replies[1]()
  await new Promise(resolve => setImmediate(resolve))
  eq(edit(), undefined)
  eq(docs(), undefined)
})

await test('PTC 死锁修复：被拦的 run_code 仍被拒，同时门禁直接用宿主 userQuestions 弹原生授权问题，点允许后放行', async () => {
  const env = mountHumanGate(path.join(tempStore, 'native-ask-flow'))
  const asked = []
  env.services.userQuestions = {
    ask: async (request) => {
      asked.push(request)
      const question = request.questions[0]
      return { answers: [{ id: question.id, selected: [TASK_GRANT_24H], custom: '' }] }
    },
  }
  const program = { code: 'const fs = await import("node:fs"); inspect(1)', description: '直接系统访问' }
  const blocked = runGuards(env, call('run_code', program))
  ok(typeof blocked === 'string' && blocked.includes('待人类确认'), '无授权时 run_code 仍被拦截，shell 语义未放宽')
  ok(blocked.includes('pendingQuestions'), '拒绝文案附上可直接使用的授权问题')
  eq(asked.length, 1, '门禁应直接调用 userQuestions.ask 发起授权提问')
  eq(asked[0].questions[0].options.map((option) => option.label).join('|'), TASK_OPTION_LABELS.join('|'))
  ok(asked[0].questions[0].id.startsWith('human-gate-'))
  eq(asked[0].agent.id, 'agent-main')
  ok(asked[0].questions[0].question.includes('目标：继续当前任务'))
  await new Promise((resolve) => setTimeout(resolve, 20))
  eq(runGuards(env, call('run_code', program)), undefined, '用户点允许后 run_code 由 shell 授权放行')
  const other = runGuards(env, call('run_code', program, 'agent-other'))
  ok(typeof other === 'string', '另一个会话不继承授权')
})

await test('非只读工具参数为 JSON 字符串：先解析再判范围，合法字符串有授权可放行，坏字符串仍被拒', async () => {
  const env = mountHumanGate(path.join(tempStore, 'string-args-flow'))
  const plan = await env.toolMap.get('project_docs_write').execute(requestArgs(['edit']))
  const questionExecution = await getUserAnswer(env, 'agent-main', plan.questionPlan.questions)
  await answerWith(env, questionExecution, '已选择：' + TASK_GRANT_8H)
  const stringCall = { agent: { id: 'agent-main' }, name: 'write', arguments: JSON.stringify({ file_path: 'a.txt', content: 'x' }) }
  eq(runGuards(env, stringCall), undefined, '字符串参数在有效授权下应放行')
  const bad = runGuards(env, { agent: { id: 'agent-main' }, name: 'write', arguments: '{not-json' })
  ok(typeof bad === 'string' && bad.includes('参数不是对象'), '无法解析的参数仍按形态异常拒绝')
})

await test('死锁修复：request_human_approval 不被项目绑定门禁拦截；retro_report 免 docs 授权', async () => {
  eq(requiredScopesFor('project_docs_write', { action: 'retro_report' }).length, 0, 'retro_report 是恢复入口，不应要求 docs 授权')
  const env = mountHumanGate(path.join(tempStore, 'binding-approval-flow'), { projectBinding: true })
  const approval = call('project_docs_write', { action: 'request_human_approval', goal: 'g', plan: 'p', scopes: ['docs'] })
  eq(runGuards(env, approval), undefined, '未绑定会话也能发出人类授权申请')
  const bind = runGuards(env, call('project_docs_write', { action: 'bind_project', project: 'none' }))
  ok(typeof bind === 'string' && bind.includes('docs'), 'bind_project 仍需 docs 授权，人门禁语义未放宽')
  const retro = runGuards(env, call('project_docs_write', { action: 'retro_report', attempts: 'a', hypothesis: 'b', next_approach: 'c' }))
  eq(retro, undefined, 'retro_report 不被人类授权门禁拦截')
})

await test('批准后向存活会话投递一次恢复消息；不自动重放旧调用；拒绝/取消投递终止说明', async () => {
  const base = path.join(tempStore, 'delivery-flow')
  const delivered = []
  const agent = {
    id: 'agent-main',
    followup(message) { delivered.push({ via: 'followup', message }) },
    steer(message) { delivered.push({ via: 'steer', message }) },
  }
  const env = mountHumanGate(base)
  env.services.agents = {
    currentInitiator: () => ({ id: 'agent-main' }),
    list: () => [agent],
    get: (id) => (id === 'agent-main' ? agent : undefined),
  }
  const plan = await env.toolMap.get('project_docs_write').execute(requestArgs(['edit']))
  eq(delivered.length, 0, '申请阶段不投递')
  // 通过 HTTP 路由批准（界面路径）。
  const prefix = env.routes.find((route) => route.path === '/project-docs')
  ok(prefix !== undefined, '缺少 /project-docs 路由')
  const calls = []
  const request = {
    method: 'POST',
    url: '/project-docs/api/human-gate',
    headers: { 'sec-fetch-site': 'same-origin', 'x-project-docs': '1' },
    async *[Symbol.asyncIterator]() { yield Buffer.from(JSON.stringify({ session_id: 'agent-main', action: 'approve', choice: '8h', request_id: plan.questionPlan.questions[0].id })) },
  }
  const response = { statusCode: 0, setHeader() {}, end(text) { calls.push({ status: this.statusCode, text }) } }
  await prefix.handler(request, response)
  eq(response.statusCode, 200, '批准路由应返回 200：' + calls[0]?.text)
  eq(delivered.length, 1, '批准后投递一次')
  eq(delivered[0].via, 'followup')
  ok(delivered[0].message.content[0].text.includes('人类已批准任务授权'))
  eq(runGuards(env, call('write', { file_path: 'a.txt', content: 'x' })), undefined, '批准后授权生效')
  const body = JSON.parse(calls[0].text)
  eq(body.human_gate.delivery.state, 'delivered')
  eq(body.human_gate.pending_task, null)
})

await test('拒绝与取消：清理 pending、不产生授权，并向会话投递终止说明', async () => {
  const base = path.join(tempStore, 'deny-cancel-flow')
  const delivered = []
  const agent = { id: 'agent-main', followup(message) { delivered.push(message) } }
  const env = mountHumanGate(base)
  env.services.agents = { currentInitiator: () => ({ id: 'agent-main' }), list: () => [agent], get: (id) => (id === 'agent-main' ? agent : undefined) }
  const prefix = env.routes.find((route) => route.path === '/project-docs')
  const post = async (payload) => {
    const calls = []
    const request = {
      method: 'POST', url: '/project-docs/api/human-gate',
      headers: { 'sec-fetch-site': 'same-origin', 'x-project-docs': '1' },
      async *[Symbol.asyncIterator]() { yield Buffer.from(JSON.stringify(payload)) },
    }
    const response = { statusCode: 0, setHeader() {}, end(text) { calls.push({ status: this.statusCode, text }) } }
    await prefix.handler(request, response)
    return { status: response.statusCode, body: JSON.parse(calls[0].text) }
  }
  const plan = await env.toolMap.get('project_docs_write').execute(requestArgs(['edit']))
  const denied = await post({ session_id: 'agent-main', action: 'deny', request_id: plan.questionPlan.questions[0].id })
  eq(denied.status, 200)
  eq(denied.body.outcome, 'deny')
  eq(delivered.length, 1)
  ok(delivered[0].content[0].text.includes('拒绝'))
  ok(runGuards(env, call('write', { file_path: 'a.txt', content: 'x' })).includes('需要人类任务授权'))
  const plan2 = await env.toolMap.get('project_docs_write').execute(requestArgs(['edit']))
  const cancelled = await post({ session_id: 'agent-main', action: 'cancel', request_id: plan2.questionPlan.questions[0].id })
  eq(cancelled.status, 200)
  eq(cancelled.body.outcome, 'cancel')
  eq(delivered.length, 2)
  ok(delivered[1].content[0].text.includes('取消'))
})

await test('夜间托管绑定原授权并拒绝越界、过期和旧操作', async () => {
  const { createMandates } = await import('../lib/mandate.js')
  let time = 1000
  const m = createMandates(() => time)
  const ctx = { id: 'agent-main', project: 'alpha', grant: { grantId: 'g', expiresAt: 8000, scopes: ['edit'] } }
  const start = { action: 'start', project: 'alpha', goal: '整理测试', grantId: 'g', until: 6000, maxSteps: 2, maxFailures: 1, scopes: ['edit'], paths: ['src'] }
  for (const bad of [{ scopes: ['shell'] }, { paths: ['../other'] }, { maxSteps: 0 }, { until: 9000 }]) ok(!m.control(ctx, { ...start, ...bad }).ok)
  ok(!m.control(ctx, { ...start, nestedEdit: true }).ok)
  ok(!m.control({ ...ctx, grant: null }, start).ok)
  const first = m.control(ctx, start).state
  eq(first.status, 'running')
  eq(m.view({ ...ctx, id: 'other' }), null)
  ok(m.block(ctx, ['edit'], 'src2/file.js'))
  ok(m.block(ctx, ['edit'], 'src/../elsewhere'))
  eq(m.block(ctx, ['edit'], 'src/file.js'), undefined)
  const pause = { action: 'pause', revision: first.revision }
  ok(m.control(ctx, pause).ok)
  ok(!m.control(ctx, pause).ok)
  ok(m.block(ctx, ['edit'], 'src/file.js'))
  ok(m.control(ctx, { action: 'resume', revision: m.view(ctx).revision }).ok)
  m.step(ctx)
  m.step(ctx)
  eq(m.view(ctx).status, 'running')
  m.step(ctx)
  eq(m.view(ctx).status, 'exhausted')
  ok(m.control(ctx, { action: 'revoke', revision: m.view(ctx).revision }).ok)
  eq(m.view(ctx).status, 'revoked')
  ok(m.block(ctx, ['edit'], 'src/file.js'))
  time = 6000
  ok(!m.control(ctx, start).ok)
})

await test('托管失败预算、换绑与迟到结果隔离', async () => {
  const { createMandates } = await import('../lib/mandate.js')
  let time = 1000
  const m = createMandates(() => time)
  const ctx = { id: 'agent-main', project: 'alpha', grant: { grantId: 'g', expiresAt: 8000, scopes: ['edit'] } }
  const start = { action: 'start', project: 'alpha', goal: '整理测试', grantId: 'g', until: 6000, maxSteps: 2, maxFailures: 1, scopes: ['edit'], paths: ['src'] }
  const first = m.control(ctx, start).state
  m.result(ctx, first.revision, { failed: true, file: 'src/a' })
  eq(m.view(ctx).status, 'exhausted')
  const next = m.control(ctx, { ...start, revision: m.view(ctx).revision }).state
  m.result(ctx, first.revision, { failed: true })
  eq(m.view(ctx).failures, 0)
  m.result(ctx, next.revision, { file: 'src/a' })
  eq(m.view(ctx).files[0], 'src/a')
  eq(m.view({ ...ctx, project: 'beta' }).status, 'invalidated')
  m.control(ctx, { ...start, revision: m.view(ctx).revision })
  eq(m.view({ ...ctx, grant: { ...ctx.grant, grantId: 'new' } }).status, 'invalidated')
  m.control(ctx, { ...start, revision: m.view(ctx).revision })
  time = start.until
  eq(m.view(ctx).status, 'expired')
  m.dispose(ctx.id)
  eq(m.view(ctx), null)
})

await test('受限单编辑同时要求两项权限和当前托管路径', async () => {
  const env = mountHumanGate(path.join(tempStore, 'single-edit-route'))
  const tool = env.toolMap.get('project_docs_write')
  await tool.execute({ action: 'create_project', id: 'demo', title: 'Demo', root: pluginDir })
  await tool.execute({ action: 'bind_project', project: 'demo' })
  const prefix = env.routes.find((route) => route.path === '/project-docs')
  const plan = await env.toolMap.get('project_docs_write').execute(requestArgs(['edit', 'shell']))
  const post = async (headers, payload) => {
    const calls = []
    const request = {
      method: 'POST', url: '/project-docs/api/mandate', headers,
      async *[Symbol.asyncIterator]() { yield Buffer.from(JSON.stringify(payload)) },
    }
    const response = { statusCode: 0, setHeader() {}, end(text) { calls.push({ status: this.statusCode, text }) } }
    await prefix.handler(request, response)
    return { status: response.statusCode, body: JSON.parse(calls[0].text) }
  }
  const headers = { 'sec-fetch-site': 'same-origin', 'x-project-docs': '1' }
  const session_id = 'agent-main'
  const initial = { nestedEdit: true, session_id, project: 'demo', action: 'start', goal: '测试', scopes: ['edit'], paths: ['lib'], maxSteps: 2, maxFailures: 1, until: Date.now() + 60000 }
  eq((await post({}, initial)).status, 400)
  eq((await post(headers, initial)).body.ok, false)
  await answerWith(env, await getUserAnswer(env, session_id, plan.questionPlan.questions), `已选择：${TASK_GRANT_8H}`)
  const grant = (await env.toolMap.get('project_docs').execute({ action: 'status' })).human_gate.active_grant
  const start = await post(headers, { ...initial, grantId: grant.grantId })
  eq(start.body.ok, true, JSON.stringify(start.body))
  const edit = file_path => runGuards(env, call('edit', { file_path }))
  ok(edit('lib/demo.js')?.includes('认领'))
  await tool.execute({ action: 'claim_work', project: 'demo', agent: 'agent-main', scope: 'lib', paths: ['lib/**'] })
  eq(edit('lib/demo.js'), undefined)
  const nested = code => runGuards(env, call('run_code', { code }))
  const code = `inspect(await tools.edit(${JSON.stringify({ file_path: 'lib/demo.js', old_string: 'before', new_string: 'after' })}))`
  eq(nested(code), undefined)
  ok(nested(code.replace('"file_path"', '"extra":true,"file_path"')))
  ok(nested(code + ';true'))
  ok(nested(code.replace('lib/demo.js', 'elsewhere/demo.js')))
  ok(nested(code.replace('lib/demo.js', '../lib/demo.js')))
  ok(nested(code.replace('tools.edit', 'tools.pwsh')))
  await post(headers, { session_id, action: 'pause', revision: start.body.state.revision })
  ok(nested(code))
})

await test('夜间托管控制接口约束现有授权，不接管其他会话', async () => {
  const env = mountHumanGate(path.join(tempStore, 'mandate-route'))
  const tool = env.toolMap.get('project_docs_write')
  await tool.execute({ action: 'create_project', id: 'demo', title: 'Demo', root: pluginDir })
  await tool.execute({ action: 'bind_project', project: 'demo' })
  const prefix = env.routes.find((route) => route.path === '/project-docs')
  const plan = await env.toolMap.get('project_docs_write').execute(requestArgs(['edit']))
  const post = async (headers, payload) => {
    const calls = []
    const request = {
      method: 'POST', url: '/project-docs/api/mandate', headers,
      async *[Symbol.asyncIterator]() { yield Buffer.from(JSON.stringify(payload)) },
    }
    const response = { statusCode: 0, setHeader() {}, end(text) { calls.push({ status: this.statusCode, text }) } }
    await prefix.handler(request, response)
    return { status: response.statusCode, body: JSON.parse(calls[0].text) }
  }
  const headers = { 'sec-fetch-site': 'same-origin', 'x-project-docs': '1' }
  const session_id = 'agent-main'
  const initial = { session_id, project: 'demo', action: 'start', goal: '测试', scopes: ['edit'], paths: ['lib'], maxSteps: 2, maxFailures: 1, until: Date.now() + 60000 }
  eq((await post({}, initial)).status, 400)
  eq((await post(headers, initial)).body.ok, false)
  await answerWith(env, await getUserAnswer(env, session_id, plan.questionPlan.questions), `已选择：${TASK_GRANT_8H}`)
  const grant = (await env.toolMap.get('project_docs').execute({ action: 'status' })).human_gate.active_grant
  const start = await post(headers, { ...initial, grantId: grant.grantId })
  eq(start.body.ok, true, JSON.stringify(start.body))
  const edit = file_path => runGuards(env, call('edit', { file_path }))
  ok(edit('lib/demo.js')?.includes('认领'))
  await tool.execute({ action: 'claim_work', project: 'demo', agent: 'agent-main', scope: 'lib', paths: ['lib/**'] })
  eq(edit('lib/demo.js'), undefined)
  ok(edit('test/demo.js')?.includes('托管'))
  const nested = code => runGuards(env, call('run_code', { code }))
  const code = `inspect(await tools.edit(${JSON.stringify({ file_path: 'lib/demo.js', old_string: 'before', new_string: 'after' })}))`
  ok(nested(code))
  ok(runGuards(env, call('run_code', { code: '1' }))?.includes('托管'))
  const pause = { session_id, action: 'pause', revision: start.body.state.revision }
  const paused = await post(headers, pause)
  eq(paused.body.ok, true)
  eq((await post(headers, pause)).status, 409)
  ok(edit('lib/demo.js')?.includes('托管'))
  eq(runGuards(env, call('read', { file_path: 'lib/demo.js' })), undefined)
  eq((await post(headers, { session_id, action: 'resume', revision: paused.body.state.revision })).body.ok, true)
  const execution = call('edit', { file_path: 'lib/demo.js' })
  eq(runGuards(env, execution), undefined)
  await answerWith(env, execution, 'ok')
  for (const handler of env.events.get('agent/pre-step') || []) for (let i = 0; i < 3; i++) await handler({ agent: { id: session_id }, messages: [] }, async () => {})
  ok(edit('lib/demo.js')?.includes('托管'))
  const calls = []
  await prefix.handler({ method: 'GET', url: '/project-docs/api/session?id=agent-main', headers }, { setHeader() {}, end(text) { calls.push(JSON.parse(text)) } })
  eq(calls[0].mandate.status, 'exhausted')
  eq(calls[0].mandate.files[0], 'lib/demo.js')
  const revoked = await post(headers, { session_id, action: 'revoke', revision: calls[0].mandate.revision })
  ok(edit('lib/demo.js')?.includes('托管'))
  eq((await post(headers, { session_id, action: 'exit', revision: revoked.body.state.revision })).body.ok, true)
  eq(edit('lib/demo.js'), undefined)
})

await test('HTTP /api/human-gate 校验 action header、request_id 与 choice', async () => {
  const env = mountHumanGate(path.join(tempStore, 'route-check-flow'))
  const prefix = env.routes.find((route) => route.path === '/project-docs')
  const plan = await env.toolMap.get('project_docs_write').execute(requestArgs(['edit']))
  const post = async (headers, payload) => {
    const calls = []
    const request = {
      method: 'POST', url: '/project-docs/api/human-gate', headers,
      async *[Symbol.asyncIterator]() { yield Buffer.from(JSON.stringify(payload)) },
    }
    const response = { statusCode: 0, setHeader() {}, end(text) { calls.push({ status: this.statusCode, text }) } }
    await prefix.handler(request, response)
    return { status: response.statusCode, body: JSON.parse(calls[0].text) }
  }
  const noHeader = await post({ 'sec-fetch-site': 'same-origin' }, { session_id: 'agent-main', action: 'cancel' })
  eq(noHeader.status, 400)
  eq(noHeader.body.error, 'missing_action_header')
  const missingId = await post({ 'sec-fetch-site': 'same-origin', 'x-project-docs': '1' }, { session_id: 'agent-main', action: 'cancel' })
  eq(missingId.status, 400, '缺少 request_id 应拒绝：' + JSON.stringify(missingId.body))
  eq(missingId.body.error, 'missing_request_id')
  const wrongId = await post({ 'sec-fetch-site': 'same-origin', 'x-project-docs': '1' }, { session_id: 'agent-main', action: 'cancel', request_id: 'wrong' })
  eq(wrongId.status, 409)
  eq(wrongId.body.error, 'pending_mismatch')
  const badChoice = await post({ 'sec-fetch-site': 'same-origin', 'x-project-docs': '1' }, { session_id: 'agent-main', action: 'approve', choice: 'nope', request_id: plan.questionPlan.questions[0].id })
  eq(badChoice.status, 400)
  eq(badChoice.body.error, 'invalid_choice')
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
