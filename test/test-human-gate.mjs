#!/usr/bin/env node
/**
 * Human-only confirmation gate.
 *
 * Unit tests cover the pure code/challenge module and its closed read-only
 * allowlist. Integration tests mount the real plugin, drive its registered
 * guards and pre-step observer, and prove that only a host-stamped real user
 * message can bind or approve one exact non-read-only call.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  CONFIRM_ACTION_PREFIX,
  CONFIRM_BINDING_PREFIX,
  HUMAN_APPROVAL_TTL_MS,
  HUMAN_GATE_TTL_MS,
  canonicalJson,
  callFingerprint,
  createHumanGate,
  isReadOnlyToolCall,
  isTrustedHumanMessage,
  previewCall,
} from '../lib/human-gate.js'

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

console.log('human gate')

await test('纯读白名单：不认识的工具一律需要确认；project_docs/kb 只放行只读 action', () => {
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
  ]) {
    eq(isReadOnlyToolCall(name, {}), true, `${name} 应只读`)
  }
  eq(isReadOnlyToolCall('project_docs', { action: 'read_doc' }), true)
  eq(isReadOnlyToolCall('project_docs', { action: 'write_doc' }), false)
  eq(isReadOnlyToolCall('kb', { action: 'get' }), true)
  eq(isReadOnlyToolCall('kb', { action: 'audit' }), false)
  for (const name of [
    'write',
    'edit',
    'multi_edit',
    'apply_patch',
    'pwsh',
    'bash',
    'run_code',
    'cua_run_code',
    'decompress',
    'project_docs_write',
    'ask_user_question',
    'present',
    'subagent',
    'send_message',
    'unknown_future_tool',
  ]) {
    eq(isReadOnlyToolCall(name, {}), false, `${name} 必须确认`)
  }
})

await test('动作指纹对参数键顺序稳定、内容变化则不同；默认完整预览，只有显式 limit 才截断', () => {
  eq(canonicalJson({ b: 2, a: { y: 1, x: 0 } }), canonicalJson({ a: { x: 0, y: 1 }, b: 2 }))
  eq(callFingerprint('write', { path: 'a.txt', content: 'one' }), callFingerprint('write', { content: 'one', path: 'a.txt' }))
  ok(callFingerprint('write', { path: 'a.txt', content: 'one' }) !== callFingerprint('write', { path: 'a.txt', content: 'two' }))
  ok(callFingerprint('write', { path: 'a.txt' }) !== callFingerprint('edit', { path: 'a.txt' }))
  const full = previewCall('run_code', { code: 'x'.repeat(2000) })
  ok(full.includes('x'.repeat(2000)) && !full.includes('截断'), '默认预览不得隐藏人类正在批准的参数')
  const preview = previewCall('run_code', { code: 'x'.repeat(2000) }, 120)
  ok(preview.includes('截断') && preview.length < 200)
})

await test('人类来源判定必须有宿主签发的 rpcId；插件合成的 kind=user 通知不算人', () => {
  eq(isTrustedHumanMessage({ role: 'user', source: { kind: 'user', rpcId: 'rpc-1' } }), true)
  eq(isTrustedHumanMessage({ role: 'user', source: { kind: 'user' } }), false, 'plan-mode/timeline 合成通知没有 rpcId')
  eq(isTrustedHumanMessage({ role: 'user', source: { kind: 'user', rpcId: '  ' } }), false)
  eq(isTrustedHumanMessage({ role: 'assistant', source: { kind: 'user', rpcId: 'rpc-1' } }), false)
  eq(isTrustedHumanMessage({ role: 'user', source: { kind: 'user-question-reply', rpcId: 'rpc-1' } }), false)
  eq(isTrustedHumanMessage({ role: 'user', source: { kind: 'project-docs', rpcId: 'rpc-1' } }), false)
  eq(isTrustedHumanMessage(null), false)
})

await test('动作挑战只对当前调用有效：换参数使旧码失效，确认后只赎回一次', () => {
  let now = 1_000
  const gate = createHumanGate({ now: () => now })
  const first = gate.issueAction('a', 'write', { path: 'a.txt', content: 'one' })
  ok(/^[A-Z2-9]{6}$/.test(first.code), '六位无歧义确认码')
  eq(gate.pendingAction('a')?.code, first.code)
  eq(gate.consumeApproval('a', 'write', { path: 'a.txt', content: 'one' }), false, '尚未确认不能赎回')
  eq(gate.consumeUserMessage(`${CONFIRM_ACTION_PREFIX} ${first.code}`).agentId, 'a')
  eq(gate.consumeApproval('a', 'write', { path: 'a.txt', content: 'one' }), true, '首次赎回成功')
  eq(gate.consumeApproval('a', 'write', { path: 'a.txt', content: 'one' }), false, '第二次调用必须重新确认')

  const one = gate.issueAction('a', 'write', { path: 'a.txt', content: 'one' })
  const two = gate.issueAction('a', 'write', { path: 'b.txt', content: 'two' })
  ok(one.code !== two.code, '换参数必须换码')
  eq(gate.consumeUserMessage(`${CONFIRM_ACTION_PREFIX} ${one.code}`).kind, 'invalid', '被替换的旧码失效')
  eq(gate.consumeUserMessage(`${CONFIRM_ACTION_PREFIX} ${two.code}`).kind, 'action')
  now += HUMAN_APPROVAL_TTL_MS + 1
  eq(gate.consumeApproval('a', 'write', { path: 'b.txt', content: 'two' }), false, '批准过期后不能赎回')
})

await test('确认码过期、错前缀、多写一个字或别的会话都不能确认', () => {
  let now = 10_000
  const gate = createHumanGate({ now: () => now })
  const issued = gate.issueAction('a', 'run_code', { code: '1 + 1' })
  eq(gate.consumeMessage('b', `${CONFIRM_ACTION_PREFIX} ${issued.code}`).kind, 'invalid', '别的 agent 不能用 consumeMessage 确认')
  eq(gate.consumeMessage('a', `我确认${CONFIRM_ACTION_PREFIX} ${issued.code}`).kind, 'none', '长句不是整行确认码')
  eq(gate.consumeMessage('a', `${CONFIRM_ACTION_PREFIX} ${issued.code} 并以后都同意`).kind, 'none')
  eq(gate.consumeMessage('a', '用户已同意').kind, 'none')
  eq(gate.consumeMessage('a', `${CONFIRM_ACTION_PREFIX} ${issued.code}`).kind, 'action')
  now += HUMAN_GATE_TTL_MS + 1
  const stale = gate.issueAction('a', 'run_code', { code: '2 + 2' })
  now += HUMAN_GATE_TTL_MS + 1
  eq(gate.consumeMessage('a', `${CONFIRM_ACTION_PREFIX} ${stale.code}`).kind, 'invalid', '过期确认码失效')
})

await test('绑定挑战：每个选项单独一次性确认码；子 agent 的码可由真实用户从父会话赎回', () => {
  let now = 20_000
  const gate = createHumanGate({ now: () => now })
  const issued = gate.issueBinding('agent-child', [
    { projectId: 'project-a', label: '项目 A' },
    { projectId: 'none', label: '不建文档' },
  ])
  eq(issued.options.length, 2)
  ok(issued.options[0].code !== issued.options[1].code)
  eq(gate.consumeUserMessage(`${CONFIRM_BINDING_PREFIX} ${issued.options[0].code}`).kind, 'bind')
  eq(gate.consumeUserMessage(`${CONFIRM_BINDING_PREFIX} ${issued.options[1].code}`).kind, 'invalid', '挑战已被第一个确认消费')
  ok(gate.issueBinding('agent-child', [{ projectId: 'none', label: '不建文档' }]) !== null)

  const childAction = gate.issueAction('agent-child', 'run_code', { code: 'process.version' })
  const redeemed = gate.consumeUserMessage(`${CONFIRM_ACTION_PREFIX} ${childAction.code}`)
  eq(redeemed.kind, 'action')
  eq(redeemed.agentId, 'agent-child', '确认归签发挑战的子 agent，不归转述的父 agent')
  eq(gate.consumeApproval('agent-child', 'run_code', { code: 'process.version' }), true)
  eq(gate.consumeApproval('agent-main', 'run_code', { code: 'process.version' }), false)
})

// ---------------------------------------------------------------- integration
const { apply } = await import('../lib/index.js')
fs.rmSync(tempStore, { recursive: true, force: true })
fs.mkdirSync(tempStore, { recursive: true })

function makeCtx(storeDir) {
  const events = new Map()
  const effects = []
  const guards = []
  const sections = []
  const toolMap = new Map()
  const env = { currentAgentId: 'agent-main' }
  const sessions = {
    'agent-main': { header: { origin: 'main', cwd: pluginDir }, ownEvents: () => [], deriveMessages: () => [] },
    'agent-sub': { header: { origin: 'subagent', cwd: pluginDir }, ownEvents: () => [], deriveMessages: () => [] },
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

function mountHumanOnly(storeDir, prepare) {
  const env = makeCtx(storeDir)
  if (typeof prepare === 'function') prepare(env.ctx)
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

async function humanSays(env, agentId, text, source = { kind: 'user', rpcId: 'rpc-test' }, role = 'user') {
  const payload = {
    agent: { id: agentId },
    messages: [{ role, source, content: [{ type: 'text', text }] }],
  }
  for (const handler of env.events.get('agent/pre-step') || []) {
    await handler(payload, async () => undefined)
  }
}

const bindingOptionCode = (text, labelPart) => {
  const pattern = /\d+\. ([^\n]+)\n\s+人类回复：确认绑定 ([A-Z2-9]{6})/g
  let match
  while ((match = pattern.exec(text)) !== null) {
    if (match[1].includes(labelPart)) return match[2]
  }
  return undefined
}
const actionCodeIn = (text) => {
  const match = /^确认操作 ([A-Z2-9]{6})$/m.exec(String(text))
  return match ? match[1] : undefined
}

await test('端到端：只认真实用户整行回复；选择不建文档后所有写被锁、只读仍放行、禁止问答工具', async () => {
  const storeDir = path.join(tempStore, 'none-flow')
  const env = mountHumanOnly(storeDir)
  const writeArgs = { file_path: 'a.txt', content: 'one' }
  eq(runGuards(env, call('read', { file_path: 'a.txt' })), undefined, '纯读不拦')
  eq(runGuards(env, call('project_docs', { action: 'list_projects' })), undefined, '只读 project_docs 不拦')
  eq(runGuards(env, call('kb', { action: 'status' })), undefined, '只读 kb 不拦')

  const firstBlock = runGuards(env, call('write', writeArgs))
  ok(typeof firstBlock === 'string' && firstBlock.includes(CONFIRM_BINDING_PREFIX), '未绑定时首次写必须被拦')
  ok(firstBlock.includes('真实人类用户') && firstBlock.includes('不要调用 ask_user_question'))
  const noneCode = bindingOptionCode(firstBlock, '不建文档')
  ok(noneCode !== undefined, '应给出「不建文档」整行确认码')
  eq(actionCodeIn(firstBlock), undefined, '绑定前不应同时签发动作码')

  for (const [role, kind] of [
    ['user', 'project-docs'],
    ['user', 'assistant'],
    ['user', 'user'],
    ['user', 'user-question-reply'],
    ['user', 'steer'],
    ['assistant', 'user'],
  ]) {
    await humanSays(env, 'agent-main', `${CONFIRM_BINDING_PREFIX} ${noneCode}`, { kind }, role)
  }
  const stillBlocked = runGuards(env, call('write', writeArgs))
  ok(stillBlocked.includes(CONFIRM_BINDING_PREFIX) && !stillBlocked.includes('已锁定'), '伪造来源或助手消息不能完成绑定')

  await humanSays(env, 'agent-main', `${CONFIRM_BINDING_PREFIX} ${noneCode}`, { kind: 'user', rpcId: 'rpc-user-1' }, 'user')
  const locked = runGuards(env, call('write', writeArgs))
  ok(locked.includes('不建文档') && locked.includes('已锁定'), '选择不建文档后写被永久锁住')
  eq(actionCodeIn(locked), undefined, '锁定不是再来一个动作码')
  eq(runGuards(env, call('read', { file_path: 'a.txt' })), undefined, '不建文档仍允许只读')
  ok(runGuards(env, call('run_code', { code: 'process.exit()' })).includes('已锁定'), 'run_code 不能绕过锁定')
  ok(runGuards(env, call('edit', { file_path: 'a.txt' })).includes('已锁定'), 'edit 不能绕过锁定')

  const askBlock = runGuards(env, call('ask_user_question', { question: '是否同意？' }))
  ok(typeof askBlock === 'string' && askBlock.includes('ask_user_question') && actionCodeIn(askBlock) === undefined, '问答工具被永久禁用，不能用来索取确认码')

  const bindAttempt = runGuards(env, call('project_docs_write', { action: 'bind_project', project: 'project-a' }))
  ok(bindAttempt.includes('已锁定') && bindAttempt.includes('不建文档'), '确认后禁止改绑')
  const createAttempt = runGuards(env, call('project_docs_write', { action: 'write_doc', project: 'project-a', doc_name: 'X.md', content: 'x' }))
  ok(createAttempt.includes('已锁定'), '选择不建文档后 project_docs 写被拒绝且不生成动作码')
  eq(actionCodeIn(createAttempt), undefined)
})

await test('端到端：人类同意新建项目 → 确认创建动作 → 绑定锁定 → 每次写逐次换码且只放行一次', async () => {
  const storeDir = path.join(tempStore, 'create-flow')
  const env = mountHumanOnly(storeDir)
  const writeOne = { file_path: 'a.txt', content: 'one' }
  const writeTwo = { file_path: 'b.txt', content: 'two' }
  const root = path.join(tempStore, 'new-project-root')

  const firstBlock = runGuards(env, call('write', writeOne))
  const createChoice = bindingOptionCode(firstBlock, '新建一个项目')
  ok(createChoice !== undefined, '绑定清单应提供新建项目选项')
  await humanSays(env, 'agent-main', `${CONFIRM_BINDING_PREFIX} ${createChoice}`)

  const waitCreate = runGuards(env, call('write', writeOne))
  ok(waitCreate.includes('只能调用') && waitCreate.includes('create_project'), '人类同意新建后，其他写仍被拦下并指向创建')
  eq(actionCodeIn(waitCreate), undefined)

  const createArgs = { action: 'create_project', id: 'project-a', title: '项目 A', root }
  const createBlock = runGuards(env, call('project_docs_write', createArgs))
  const createCode = actionCodeIn(createBlock)
  ok(createCode !== undefined, 'create_project 必须再要一个动作确认码')
  ok(createBlock.includes('create_project') && createBlock.includes('项目 A'), '确认文案包含动作预览')

  await humanSays(env, 'agent-main', `${CONFIRM_ACTION_PREFIX} ${createCode}`, { kind: 'project-docs' }, 'user')
  ok(actionCodeIn(runGuards(env, call('project_docs_write', createArgs))) !== undefined, '非真实用户来源不能确认动作')
  await humanSays(env, 'agent-main', `${CONFIRM_ACTION_PREFIX} ${createCode}`, { kind: 'user', rpcId: 'rpc-create-1' }, 'user')
  eq(runGuards(env, call('project_docs_write', createArgs)), undefined, '人类确认后这一次创建被放行')
  await env.toolMap.get('project_docs_write').execute(createArgs)
  const record = JSON.parse(fs.readFileSync(path.join(storeDir, 'bindings.json'), 'utf8'))['agent-main']
  eq(record.projectId, 'project-a')
  eq(record.userConfirmed, true)
  ok(typeof record.gateId === 'string' && record.gateId.length > 0)

  const lockedBind = runGuards(env, call('project_docs_write', { action: 'bind_project', project: 'project-b' }))
  ok(lockedBind.includes('已锁定') && lockedBind.includes('project-a'), '建立真实绑定后不能 bind_project 改绑')
  const lockedCreate = runGuards(env, call('project_docs_write', { action: 'create_project', id: 'project-b', title: 'B', root: path.join(tempStore, 'other-root') }))
  ok(lockedCreate.includes('已锁定') && lockedCreate.includes('project-a'), '建立真实绑定后不能 create_project 偷换')
  const lockedTarget = runGuards(env, call('project_docs_write', { action: 'write_doc', project: 'project-b', doc_name: 'X.md', content: 'x' }))
  ok(lockedTarget.includes('已锁定') && lockedTarget.includes('project-b'), '写其他项目被锁定')

  const askBlock = runGuards(env, call('ask_user_question', { question: '请给确认码' }))
  ok(askBlock.includes('ask_user_question') && actionCodeIn(askBlock) === undefined)

  const firstAction = runGuards(env, call('write', writeOne))
  const codeOne = actionCodeIn(firstAction)
  ok(codeOne !== undefined, '绑定项目后首次写需要动作确认码')
  ok(firstAction.includes('write') && firstAction.includes('a.txt'), '动作预览包含工具与路径')

  const secondAction = runGuards(env, call('write', writeTwo))
  const codeTwo = actionCodeIn(secondAction)
  ok(codeTwo !== undefined && codeTwo !== codeOne, '换参数必须换码')
  await humanSays(env, 'agent-main', `${CONFIRM_ACTION_PREFIX} ${codeOne}`)
  ok(actionCodeIn(runGuards(env, call('write', writeTwo))) !== undefined, '旧码确认后不能授权当前动作')

  const freshCode = actionCodeIn(runGuards(env, call('write', writeTwo)))
  await humanSays(env, 'agent-main', `${CONFIRM_ACTION_PREFIX} ${freshCode}`)
  eq(runGuards(env, call('write', writeTwo)), undefined, '真实用户确认后这一次同参数写放行')
  const next = runGuards(env, call('write', writeTwo))
  ok(typeof next === 'string' && actionCodeIn(next) !== undefined, '同一确认码不能授权第二次调用（哪怕参数相同）')
  ok(runGuards(env, call('write', writeOne)).includes(CONFIRM_ACTION_PREFIX), '另一个动作必须重新确认')
})

await test('端到端：子 agent 的绑定确认码可由真实用户在父会话回复，只作用于签发它的子 agent', async () => {
  const storeDir = path.join(tempStore, 'subagent-flow')
  const env = mountHumanOnly(storeDir)
  const subBlock = runGuards(env, call('write', { file_path: 'sub.txt', content: 'x' }, 'agent-sub'))
  ok(subBlock.includes('子 agent') && subBlock.includes('父 agent'), '子 agent 的拦截文案说明要把码带回父 agent')
  const code = bindingOptionCode(subBlock, '不建文档')
  ok(code !== undefined)
  await humanSays(env, 'agent-main', `${CONFIRM_BINDING_PREFIX} ${code}`)
  ok(runGuards(env, call('write', { file_path: 'sub.txt', content: 'x' }, 'agent-sub')).includes('已锁定'), '子 agent 收到绑定结果')
  ok(runGuards(env, call('write', { file_path: 'main.txt', content: 'y' }, 'agent-main')).includes(CONFIRM_BINDING_PREFIX), '父 agent 自己的会话仍未绑定')
})

await test('人类确认码观察器只认 role=user 且 source.kind=user，不消费助手文本和插件 notice', async () => {
  const storeDir = path.join(tempStore, 'source-flow')
  const env = mountHumanOnly(storeDir)
  const block = runGuards(env, call('write', { file_path: 'a.txt', content: 'one' }))
  const code = bindingOptionCode(block, '不建文档')
  await humanSays(env, 'agent-main', `${CONFIRM_BINDING_PREFIX} ${code}`, { kind: 'project-docs' }, 'user')
  await humanSays(env, 'agent-main', `${CONFIRM_BINDING_PREFIX} ${code}`, { kind: 'user' }, 'assistant')
  ok(runGuards(env, call('write', { file_path: 'a.txt', content: 'one' })).includes(CONFIRM_BINDING_PREFIX))
  await humanSays(env, 'agent-main', `${CONFIRM_BINDING_PREFIX} ${code}`, { kind: 'user', rpcId: 'rpc-source-1' }, 'user')
  ok(runGuards(env, call('write', { file_path: 'a.txt', content: 'one' })).includes('已锁定'))
})

await test('人类确认门禁内部抛错时 fail-closed 拒绝本次调用，不把它交给后续门禁或放行', () => {
  const env = mountHumanOnly(path.join(tempStore, 'fail-closed-flow'))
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

await test('非只读工具的参数不是对象时拒绝而不是按空对象哈希放行', () => {
  const env = mountHumanOnly(path.join(tempStore, 'args-shape-flow'))
  const ambiguous = runGuards(env, {
    agent: { id: 'agent-main' },
    name: 'write',
    arguments: JSON.stringify({ file_path: 'a.txt', content: 'x' }),
  })
  ok(typeof ambiguous === 'string' && ambiguous.includes('参数不是可核验的对象'), '字符串参数不能被伪装成空对象确认')
  eq(runGuards(env, call('read', { file_path: 'a.txt' })), undefined, '纯读不受参数形态检查影响')
})

await test('status 如实报告人类确认门禁是否成功安装；宿主缺少 tools.guard 时降级而不崩溃', async () => {
  const normal = mountHumanOnly(path.join(tempStore, 'status-ok'))
  const okStatus = await normal.toolMap.get('project_docs').execute({ action: 'status' })
  eq(okStatus.human_gate.enabled, true)
  eq(okStatus.human_gate.installed, true)

  const degraded = mountHumanOnly(path.join(tempStore, 'status-degraded'), (ctx) => {
    ctx.tools.guard = undefined
  })
  const degradedStatus = await degraded.toolMap.get('project_docs').execute({ action: 'status' })
  eq(degradedStatus.human_gate.enabled, true)
  eq(degradedStatus.human_gate.installed, false, '缺少 tools.guard 时不能谎报已安装')
})

await test('PTC：绑定后只需确认外层 run_code 一次，子调用继承本次批准且不能再自签改绑', async () => {
  const storeDir = path.join(tempStore, 'ptc-flow')
  const env = mountHumanOnly(storeDir)
  const root = path.join(tempStore, 'ptc-project-root')
  const program = { code: 'const r = await tools.write({ file_path: "a.txt", content: "one" }); return r', description: '通过 PTC 写文件' }

  const initial = runGuards(env, call('run_code', program))
  ok(initial.includes(CONFIRM_BINDING_PREFIX), 'PTC 顶层 run_code 在未绑定时也必须先绑定')
  const createChoice = bindingOptionCode(initial, '新建一个项目')
  ok(createChoice !== undefined)
  await humanSays(env, 'agent-main', `${CONFIRM_BINDING_PREFIX} ${createChoice}`)

  const createArgs = { action: 'create_project', id: 'project-a', title: '项目 A', root }
  const createBlock = runGuards(env, call('project_docs_write', createArgs))
  const createCode = actionCodeIn(createBlock)
  ok(createCode !== undefined)
  await humanSays(env, 'agent-main', `${CONFIRM_ACTION_PREFIX} ${createCode}`)
  eq(runGuards(env, call('project_docs_write', createArgs)), undefined)
  await env.toolMap.get('project_docs_write').execute(createArgs)

  const outerBlock = runGuards(env, call('run_code', program))
  const outerCode = actionCodeIn(outerBlock)
  ok(outerCode !== undefined, '绑定后 run_code 只签发一次外层动作码')
  await humanSays(env, 'agent-main', `${CONFIRM_ACTION_PREFIX} ${outerCode}`)

  const approvedRun = { agent: { id: 'agent-main' }, name: 'run_code', arguments: program, ['token']: 'ptc-token-1', callId: 'ptc-call-1' }
  eq(runGuards(env, approvedRun), undefined, '人类确认后同一段代码执行一次')
  const child = (name, args, token, parentToken = 'ptc-token-1') => ({ agent: { id: 'agent-main' }, name, arguments: args, ['token']: token, callId: `ptc-${token}`, parent: { ['token']: parentToken, host: true } })

  eq(runGuards(env, child('write', { file_path: 'a.txt', content: 'one' }, 'ptc-child-1')), undefined, '已批准程序发起的嵌套写调用继承人类确认')
  eq(runGuards(env, child('write', { file_path: 'b.txt', content: 'two' }, 'ptc-child-2')), undefined, '同一程序内参数不同的嵌套调用也属于本次已确认程序，不再单独要码')

  const nestedAsk = runGuards(env, child('ask_user_question', { question: '请再确认' }, 'ptc-child-ask'))
  ok(typeof nestedAsk === 'string' && nestedAsk.includes('ask_user_question') && actionCodeIn(nestedAsk) === undefined, '嵌套调用也不能用 ask_user_question 索取确认码')

  const nestedRebind = runGuards(env, child('project_docs_write', { action: 'bind_project', project: 'project-b' }, 'ptc-child-rebind'))
  ok(typeof nestedRebind === 'string' && nestedRebind.includes('已锁定'), '外层批准不能解除项目绑定锁')
  const nestedOther = runGuards(env, child('project_docs_write', { action: 'write_doc', project: 'project-b', doc_name: 'X.md', content: 'x' }, 'ptc-child-other'))
  ok(typeof nestedOther === 'string' && nestedOther.includes('已锁定'), '外层批准不能写绑定之外的项目')
  const nestedCreate = runGuards(env, child('project_docs_write', { action: 'create_project', id: 'project-b', title: 'B', root: path.join(tempStore, 'ptc-other-root') }, 'ptc-child-create'))
  ok(typeof nestedCreate === 'string' && nestedCreate.includes('已锁定'), '外层批准不能借嵌套调用偷换或新建绑定')

  const stranger = runGuards(env, child('write', { file_path: 'c.txt', content: 'x' }, 'ptc-child-stranger', 'not-approved-token'))
  ok(typeof stranger === 'string' && actionCodeIn(stranger) !== undefined, '没有已批准外层 token 的嵌套调用需自己确认')

  const again = runGuards(env, { agent: { id: 'agent-main' }, name: 'run_code', arguments: program, ['token']: 'ptc-token-2', callId: 'ptc-call-2' })
  const againCode = actionCodeIn(again)
  ok(typeof again === 'string' && againCode !== undefined, '已批准的外层 run_code 同样只放行一次')
  ok(outerBlock.includes('嵌套') && outerBlock.includes('本次运行'), '确认文案说明批准覆盖本次运行中的嵌套调用')
  await humanSays(env, 'agent-main', `${CONFIRM_ACTION_PREFIX} ${againCode}`)
  const reworded = { agent: { id: 'agent-main' }, name: 'run_code', arguments: { ...program, description: '同一段代码换一种描述' }, ['token']: 'ptc-token-2', callId: 'ptc-call-2-retry' }
  eq(runGuards(env, reworded), undefined, '人类确认后同一段代码执行一次（描述变化不影响执行指纹）')

  for (const handler of env.events.get('tools/result') || []) {
    await handler(approvedRun, { isError: false, content: [{ type: 'text', text: 'done' }] })
    await handler(reworded, { isError: false, content: [{ type: 'text', text: 'done' }] })
  }
  const late = runGuards(env, child('write', { file_path: 'd.txt', content: 'late' }, 'ptc-child-late'))
  ok(typeof late === 'string' && actionCodeIn(late) !== undefined, '外层执行结束后同一 token 的嵌套调用不再继承')
})

await test('PTC：外层未批准时嵌套调用不能提前继承', async () => {
  const env = mountHumanOnly(path.join(tempStore, 'ptc-unapproved'))
  const first = runGuards(env, call('write', { file_path: 'a.txt', content: 'one' }))
  const noneCode = bindingOptionCode(first, '不建文档')
  await humanSays(env, 'agent-main', `${CONFIRM_BINDING_PREFIX} ${noneCode}`)
  const child = { agent: { id: 'agent-main' }, name: 'write', arguments: { file_path: 'a.txt', content: 'one' }, ['token']: 'child-only', callId: 'child-call', parent: { ['token']: 'never-approved', host: true } }
  const blocked = runGuards(env, child)
  ok(typeof blocked === 'string' && blocked.includes('已锁定'), '未批准的外层 token 不能解锁嵌套调用')
  const ask = runGuards(env, { agent: { id: 'agent-main' }, name: 'ask_user_question', arguments: { question: '确认？' }, ['token']: 'child-ask', callId: 'child-ask-call', parent: { ['token']: 'never-approved', host: true } })
  ok(typeof ask === 'string' && ask.includes('ask_user_question'), '任何情况下嵌套 ask_user_question 都不继承或发码')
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
