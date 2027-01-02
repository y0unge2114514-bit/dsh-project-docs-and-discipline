#!/usr/bin/env node
/**
 * Auxiliary-model drift review.
 *
 * Unit tests pin the state machine (turn cadence, light/heavy challenges,
 * independent audit, hold, appeal, fail-open). Integration tests mount the
 * real plugin with a fake llm service and drive the pre-step hook, the guard,
 * the drift_appeal/drift_review actions and the /api/drift-hold route.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  DRIFT_CONFIG_DEFAULTS,
  createDriftReview,
  messageText,
  normalizeDriftConfig,
  parseVerdict,
  parseYesNo,
  toolActivityOf,
  transcriptOf,
} from '../lib/drift-review.js'
import { TASK_GRANT_8H } from '../lib/human-gate.js'
import { apply } from '../lib/index.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const pluginDir = path.resolve(here, '..')
const tempStore = path.join(pluginDir, '.drift-review-test-store')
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
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function fakeLlm(answerFor) {
  const calls = []
  return {
    calls,
    service: {
      async prepareCall(config, signal, configure) {
        calls.push({ config })
        const model = { defaultMaxTokens: 16384 }
        const controls = {}
        const configured = typeof configure === 'function' ? configure(controls, model) : { ...config }
        return {
          config: { ...config, ...configured },
          stream(options) {
            const text = typeof answerFor === 'function' ? answerFor(options) : String(answerFor ?? '')
            const chunks = [{ type: 'text-delta', index: 0, text }, { type: 'finish', reason: { kind: 'stop' } }]
            return (async function* () {
              for (const chunk of chunks) yield chunk
            })()
          },
        }
      },
    },
  }
}

function makeCtx(storeDir, history = () => []) {
  const events = new Map()
  const effects = []
  const guards = []
  const sections = []
  const routes = []
  const toolMap = new Map()
  const services = {}
  const delivered = []
  const agent = {
    id: 'agent-main',
    session: { header: { origin: 'main', cwd: pluginDir }, ownEvents: () => [], deriveMessages: () => history() },
    model: { current: () => ({ provider: 'deepseek', model: 'deepseek-chat' }) },
    followup(message) { delivered.push({ via: 'followup', message }) },
    steer(message) { delivered.push({ via: 'steer', message }) },
  }
  const env = { currentAgentId: 'agent-main', delivered, agent }
  const sessions = {
    'agent-main': agent.session,
    'agent-other': { header: { origin: 'main', cwd: pluginDir }, ownEvents: () => [], deriveMessages: () => [] },
  }
  const ctx = {
    get(name) {
      if (services[name] !== undefined) return services[name]
      if (name === 'projectDocs') return { storeDir, config: {} }
      if (name === 'agents') {
        return {
          list: () => [agent],
          get: (id) => (id === 'agent-main' ? agent : undefined),
          currentInitiator: () => agent,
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
  return { ctx, env, events, effects, guards, sections, routes, toolMap, services, delivered }
}

function mountDrift(storeDir, options = {}) {
  const env = makeCtx(storeDir, options.history)
  if (options.llm !== undefined) env.services.llm = options.llm
  if (options.auxiliaryModel !== undefined) env.services.auxiliaryModel = options.auxiliaryModel
  if (options.userQuestions !== undefined) env.services.userQuestions = options.userQuestions
  const config = {
    storeDir,
    humanGate: options.humanGate !== false,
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
    driftReview: options.driftReview ?? { lightEveryTurns: 2, heavyEveryTurns: 4, auditEveryTurns: 3 },
  }
  apply(env.ctx, config)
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

async function preStep(env, messages = [], agentId = 'agent-main') {
  const payload = { agent: { id: agentId }, messages }
  let nextCalls = 0
  for (const handler of env.events.get('agent/pre-step') || []) {
    await handler(payload, async () => {
      nextCalls += 1
      return undefined
    })
  }
  return nextCalls
}

await test('审核互斥、清理取消与旧抗辩不得释放新挂起', async () => {
  const pending = []
  const r = createDriftReview({ review: () => new Promise(resolve => pending.push(resolve)) })
  const audit = r.audit('a', { goal: 'g' })
  eq((await r.audit('a', { goal: 'g' })).error, 'review_in_flight')
  r.clear('a')
  eq((await audit).error, 'stale')
  pending[0]('{"drift":true}')
  r.holdFor('a', 'first')
  const appeal = r.appeal('a', { reason: 'why' })
  await Promise.resolve()
  r.decide('a', 'approve')
  const next = r.holdFor('a', 'second')
  pending[1]('{"drift":false}')
  eq((await appeal).error, 'stale')
  eq(r.holdOf('a').id, next.id)
})

await test('不响应取消的审核也会超时；抗辩失败不永久挂起', async () => {
  const r = createDriftReview({ config: { reviewTimeoutMs: 500 }, review: () => new Promise(() => {}) })
  r.holdFor('a', 'first')
  const result = await r.appeal('a', { reason: 'why' })
  eq(result.reviewed, false)
  eq(r.holdOf('a'), null)
  ok(r.diagnostics('a').last_error.includes('review_timeout'))
})

await test('toolActivityOf: 统计连续只读调用与跨度，只读判定走能力划分', () => {
  const events = [
    { type: 'tool/call', data: { name: 'write', arguments: { file_path: 'a.txt' } }, at: '2027-01-01T00:00:00Z' },
    { type: 'tool/call', data: { name: 'read', arguments: { file_path: 'a.txt' } }, at: '2027-01-01T00:01:00Z' },
    { type: 'tool/call', data: { name: 'grep', arguments: { pattern: 'foo' } }, at: '2027-01-01T00:04:00Z' },
    { type: 'tool/call', data: { name: 'read', arguments: JSON.stringify({ file_path: 'b.txt' }) }, at: '2027-01-01T00:06:00Z' },
  ]
  const scopesOf = (name) => (name === 'write' ? ['edit'] : [])
  const activity = toolActivityOf(events, { scopesOf })
  eq(activity.readOnlyRun, 3)
  eq(activity.spanMinutes, 5)
  ok(!activity.text.includes('a.txt') && !activity.text.includes('b.txt'))
  const ids = activity.text.match(/#[a-f0-9]{8}/g)
  eq(ids.length, 4)
  eq(ids[0], ids[1])
  ok(ids[0] !== ids[3])
  const long = Array(2100).fill(events[0]).concat(events.slice(1))
  const tail = toolActivityOf(long.values(), { scopesOf })
  eq(tail.readOnlyRun, 3)
  eq(tail.text.split('\n').length, 30)
})

fs.rmSync(tempStore, { recursive: true, force: true })
fs.mkdirSync(tempStore, { recursive: true })

console.log('auxiliary-model drift review')

await test('配置归一化：默认间隔、非法值回退、关闭开关', () => {
  const d = normalizeDriftConfig({})
  eq(d.enabled, true)
  eq(d.lightEveryTurns, DRIFT_CONFIG_DEFAULTS.lightEveryTurns)
  eq(d.heavyEveryTurns, DRIFT_CONFIG_DEFAULTS.heavyEveryTurns)
  eq(d.auditEveryTurns, DRIFT_CONFIG_DEFAULTS.auditEveryTurns)
  eq(normalizeDriftConfig({ lightEveryTurns: 0, heavyEveryTurns: 'x', auditEveryTurns: 999 }).lightEveryTurns, DRIFT_CONFIG_DEFAULTS.lightEveryTurns)
  eq(normalizeDriftConfig({ enabled: false }).enabled, false)
  eq(normalizeDriftConfig({ lightEveryTurns: 5, heavyEveryTurns: 20, auditEveryTurns: 7 }).auditEveryTurns, 7)
})

await test('文本工具：消息抽取、对话摘要与 JSON 裁决解析', () => {
  eq(messageText({ role: 'user', content: 'hi' }), 'hi')
  eq(messageText({ role: 'assistant', content: [{ type: 'text', text: 'a' }, { type: 'image' }, { type: 'text', text: 'b' }] }), 'a\nb')
  const t = transcriptOf([
    { role: 'user', source: { kind: 'user' }, content: '修插件' },
    { role: 'assistant', content: '好' },
    { role: 'user', source: { kind: 'drift-review' }, content: '质询' },
  ])
  ok(t.includes('人类: 修插件') && t.includes('主 agent: 好') && t.includes('注入(drift-review): 质询'))
  eq(parseVerdict('{"drift": true, "reason": "跑题", "evidence": "x"}').drift, true)
  eq(parseVerdict('```json\n{"drift": false, "reason": "ok"}\n```').drift, false)
  eq(parseVerdict('这不是 JSON'), null)
  eq(parseVerdict('{"foo":1}'), null)
  eq(parseYesNo('是'), true)
  eq(parseYesNo('否'), false)
  eq(parseYesNo('是的，仍在目标上'), true)
  eq(parseYesNo('maybe'), null)
})

await test('状态机：每 n 轮轻度质询、每 N 轮重度质询、重度需自审后才清除等待', () => {
  const review = createDriftReview({ config: { lightEveryTurns: 2, heavyEveryTurns: 4, auditEveryTurns: 100 } })
  eq(review.tick('a').light, false)
  eq(review.takeChallenge('a'), null, '第 1 轮没有质询')
  eq(review.tick('a').light, true)
  ok(review.takeChallenge('a').includes('轻度'))
  eq(review.takeChallenge('a'), null, '同一次质询只发一次')
  review.tick('a')
  const fourth = review.tick('a')
  eq(fourth.heavy, true)
  const heavy = review.takeChallenge('a', 'm-baseline')
  ok(heavy.includes('重度') && !heavy.includes('轻度'))
  eq(review.stateOf('a').awaitingSelfReview.baselineMessageId, 'm-baseline')
  eq(review.observeAssistant('a', 'm-baseline', '旧消息'), false, '基线消息不算自审')
  eq(review.observeAssistant('a', 'm-new', '① 目标 ② 进度 ③ 下一步'), true)
  eq(review.stateOf('a').awaitingSelfReview, null)
})

await test('独立审核：偏离则挂起；未偏离不挂起；模型失败 fail-open', async () => {
  const answers = ['{"drift": true, "reason": "在改无关的样式", "evidence": "最近 5 步都在调颜色"}']
  const review = createDriftReview({ config: { lightEveryTurns: 99, heavyEveryTurns: 99, auditEveryTurns: 1 }, review: async () => answers.shift() })
  const events = []
  const r2 = createDriftReview({ config: { lightEveryTurns: 99, heavyEveryTurns: 99, auditEveryTurns: 1 }, review: async () => '{"drift": true, "reason": "跑题", "evidence": "e"}', onEvent: (e) => events.push(e.type) })
  r2.tick('a')
  eq(r2.takeAudit('a'), true)
  const out = await r2.audit('a', { goal: '修插件', transcript: '主 agent: 调颜色' })
  eq(out.ok, true)
  eq(out.verdict.drift, true)
  eq(r2.isHeld('a'), true)
  eq(r2.holdOf('a').reason, '跑题')
  ok(events.includes('hold'))
  // 未偏离
  const okReview = createDriftReview({ config: { auditEveryTurns: 1 }, review: async () => '{"drift": false, "reason": "仍在目标上"}' })
  okReview.tick('a')
  okReview.takeAudit('a')
  eq((await okReview.audit('a', { goal: 'g', transcript: 't' })).ok, true)
  eq(okReview.isHeld('a'), false)
  // 失败 fail-open
  const failing = createDriftReview({ config: { auditEveryTurns: 1 }, review: async () => { throw new Error('provider down') } })
  failing.tick('a')
  failing.takeAudit('a')
  eq((await failing.audit('a', { goal: 'g', transcript: 't' })).ok, false)
  eq(failing.isHeld('a'), false, '模型失败不能误挂起')
  eq(failing.stateOf('a').lastError, 'provider down')
  // 无法解析也 fail-open
  const garbage = createDriftReview({ config: { auditEveryTurns: 1 }, review: async () => '抱歉我不能判断' })
  garbage.tick('a')
  garbage.takeAudit('a')
  eq((await garbage.audit('a', { goal: 'g', transcript: 't' })).ok, false)
  eq(garbage.isHeld('a'), false)
  // 缺少目标跳过
  const noGoal = createDriftReview({ config: {}, review: async () => '{"drift":true}' })
  eq((await noGoal.audit('a', { goal: '', transcript: 't' })).error, 'no_goal')
  eq(review.tick('a').audit, true)
})

await test('抗辩：接受或拒绝都解除挂起（一次性）；无模型时记录后解除；次数上限', async () => {
  const replies = [
    '{"drift": false, "reason": "确实在为目标服务"}',
    '{"drift": true, "reason": "跑题", "evidence": "e"}',
  ]
  const review = createDriftReview({ config: { maxAppeals: 1 }, review: async () => replies.shift() })
  review.holdFor('a', '跑题', 'e', { goal: 'g' })
  const accepted = await review.appeal('a', { reason: '我在修复依赖', transcript: 't' })
  eq(accepted.ok, true)
  eq(accepted.accepted, true)
  eq(review.isHeld('a'), false, '接受抗辩后解除')
  // 拒绝：挂起也必须解除，不能等人
  const rejected = createDriftReview({ config: { maxAppeals: 3 }, review: async () => '{"drift": true, "reason": "仍然偏离"}' })
  rejected.holdFor('a', '跑题', 'e', { goal: 'g' })
  const no = await rejected.appeal('a', { reason: '不是' })
  eq(no.accepted, false)
  eq(no.status, 'rejected')
  eq(rejected.isHeld('a'), false, '拒绝抗辩后也要自动解除，不能卡住主 agent')
  eq(rejected.diagnostics('a').last_hold.appeal.status, 'rejected')
  eq(rejected.diagnostics('a').last_hold.releasedBy, 'appeal-rejected')
  // 次数上限
  const limited = createDriftReview({ config: { maxAppeals: 1 }, review: async () => '{"drift": true, "reason": "x"}' })
  limited.holdFor('a', 'r', 'e')
  await limited.appeal('a', { reason: '一' })
  eq((await limited.appeal('a', { reason: '二' })).error, 'no_hold')
  // 空理由
  const empty = createDriftReview({ config: {} })
  empty.holdFor('a', 'r', 'e')
  eq((await empty.appeal('a', { reason: '  ' })).error, 'invalid_reason')
  eq(empty.isHeld('a'), true, '无效抗辩不清挂起')
  // 无模型 -> 记录后解除，不永远挂起
  const noModel = createDriftReview({ config: {} })
  noModel.holdFor('a', 'r', 'e')
  const pending = await noModel.appeal('a', { reason: '理由' })
  eq(pending.reviewed, false)
  eq(pending.status, 'pending_human')
  eq(noModel.isHeld('a'), false, '无模型时抗辩后也必须回归正轨')
  eq(noModel.diagnostics('a').last_hold.appeal.status, 'awaiting_human')
  // 新挂起重置次数上限，旧 hold 不会污染
  const again = createDriftReview({ config: { maxAppeals: 1 }, review: async () => '{"drift": true, "reason": "x"}' })
  again.holdFor('a', 'r', 'e')
  await again.appeal('a', { reason: '一' })
  again.holdFor('a', 'r2', 'e2')
  eq(again.stateOf('a').appeals, 0, '新挂起重置抗辩计数')
})

await test('人类决定（异步）：批准或拒绝都解除挂起；拒绝只改为提醒回到目标', () => {
  const review = createDriftReview({ config: {} })
  review.holdFor('a', 'r', 'e')
  eq(review.decide('a', 'deny').status, 'denied')
  eq(review.isHeld('a'), false, '人类拒绝也必须解除，不能永久卡住')
  eq(review.diagnostics('a').last_hold.releasedBy, 'human-deny')
  review.holdFor('a', 'r2', 'e')
  eq(review.decide('a', 'approve').status, 'released')
  eq(review.isHeld('a'), false)
  eq(review.decide('a', 'approve').error, 'no_hold')
  eq(review.decide('b', 'nope').error, 'no_hold')
  // 一次性：guard 拒绝后自动解除，人类之后到达只得到 no_hold
  review.holdFor('a', 'r3', 'e')
  review.release('a', 'guard')
  eq(review.isHeld('a'), false)
  eq(review.diagnostics('a').last_hold.releasedBy, 'guard')
  eq(review.decide('a', 'approve').error, 'no_hold')
})

await test('辅助模型来源：优先 auxiliaryModel.select；不可用时回退主模型；都没有则记录错误', async () => {
  let seen = null
  const llm = fakeLlm(() => '{"drift": false, "reason": "ok"}')
  const env = mountDrift(path.join(tempStore, 'route-aux'), {
    llm: llm.service,
    auxiliaryModel: {
      async select(task, warn, primary) {
        seen = { task, primary }
        return { route: { provider: 'aux-provider', model: 'aux-model' }, configure: (c) => c }
      },
    },
  })
  await preStep(env, [])
  await preStep(env, [])
  await preStep(env, [])
  await sleep(30)
  ok(seen !== null, '应调用 auxiliaryModel.select')
  eq(seen.task.id, 'drift-review')
  eq(seen.task.defaultModel, 'primary')
  eq(seen.primary.provider, 'deepseek')
  ok(llm.calls.length >= 1, '应通过 ctx.llm 发起审核调用')
  eq(llm.calls[0].config.provider, 'aux-provider')
  eq(llm.calls[0].config.model, 'aux-model')
})

await test('接线：独立审核材料带上工具调用指纹与连续只读步数', async () => {
  const seen = []
  const llm = {
    calls: [],
    service: {
      async prepareCall(config, signal, configure) {
        const model = { defaultMaxTokens: 16384 }
        const controls = {}
        const configured = typeof configure === 'function' ? configure(controls, model) : { ...config }
        return {
          config: { ...config, ...configured },
          stream(options) {
            seen.push(options.messages[0].content[0].text)
            const text = '{"drift": false, "reason": "ok"}'
            return (async function* () {
              yield { type: 'text-delta', index: 0, text }
              yield { type: 'finish', reason: { kind: 'stop' } }
            })()
          },
        }
      },
    },
  }
  const events = [
    { type: 'tool/call', data: { name: 'read', arguments: { file_path: 'a.txt' } }, at: '2027-01-01T00:00:00Z' },
    { type: 'tool/call', data: { name: 'read', arguments: { file_path: 'b.txt' } }, at: '2027-01-01T00:03:00Z' },
  ]
  const env = mountDrift(path.join(tempStore, 'activity-flow'), { llm: llm.service, humanGate: false })
  env.env.agent.session.ownEvents = () => events
  for (let i = 0; i < 3; i += 1) await preStep(env, [{ id: `m${i}`, role: 'assistant', content: '在推进' }])
  await sleep(40)
  ok(seen.length >= 1, '应发起审核调用')
  const prompt = seen[0]
  ok(prompt.includes('工具调用'), '审核材料应包含工具调用指纹：' + prompt.slice(0, 300))
  ok(prompt.includes('连续只读调用：2 次'), '应统计连续只读调用次数：' + prompt.slice(0, 500))
  ok(prompt.includes('跨度约 3 分钟'), '应给出跨度：' + prompt.slice(0, 500))
})

await test('接线：第 3 步触发独立审核并挂起；非只读调用被拒绝一次后自动回归，不等人', async () => {
  const llm = fakeLlm('{"drift": true, "reason": "在改无关文件", "evidence": "改了 styles.css"}')
  const env = mountDrift(path.join(tempStore, 'hold-flow'), { llm: llm.service, humanGate: false })
  eq(runGuards(env, call('write', { file_path: 'a.txt', content: 'x' })), undefined, '挂起前有授权可放行')
  await preStep(env, [{ id: 'm0', role: 'assistant', content: '开始工作' }])
  await preStep(env, [{ id: 'm1', role: 'assistant', content: '继续' }])
  await preStep(env, [{ id: 'm2', role: 'assistant', content: '还在做' }])
  await sleep(40)
  eq(llm.calls.length, 1, '第 3 步触发一次独立审核')
  const blocked = runGuards(env, call('write', { file_path: 'a.txt', content: 'x' }))
  ok(typeof blocked === 'string' && blocked.includes('偏离'), '挂起后第一次非只读调用被拒绝')
  ok(blocked.includes('drift_appeal'), '拒绝文案给出抗辩入口')
  ok(blocked.includes('自动解除'), '拒绝文案说明是一次性、不等待人类')
  eq(runGuards(env, call('write', { file_path: 'a.txt', content: 'x' })), undefined, '下一次同调用自动放行（一次性纠正，不是死锁）')
  eq(runGuards(env, call('read', { file_path: 'a.txt' })), undefined, '只读工具不受影响')
  const delivered = env.delivered.filter((d) => d.message?.source?.summary === 'hold')
  ok(delivered.length >= 1, '挂起后向会话投递通知')
  ok(delivered[0].message.content.some((b) => b.type === 'text' && b.text.includes('一次性')), '通知说明是一次性纠正')
})

await test('接线：挂起后即使不调用任何工具，下一步边界也会自动解除；drift_appeal 入口始终可用', async () => {
  const llm = fakeLlm('{"drift": true, "reason": "跑题", "evidence": "e"}')
  const env = mountDrift(path.join(tempStore, 'step-release'), { llm: llm.service, humanGate: false })
  for (let i = 0; i < 3; i += 1) await preStep(env, [{ id: `m${i}`, role: 'assistant', content: 'x' }])
  await sleep(40)
  const tool = env.toolMap.get('project_docs_write')
  const diag = await tool.execute({ action: 'drift_review' })
  ok(diag.hold !== null, '审核后应处于挂起')
  eq(runGuards(env, call('project_docs_write', { action: 'drift_appeal', reason: '在修依赖' })) === undefined, true, '挂起期间抗辩入口不被拦')
  // 下一步边界：自动解除，不计数被阻断
  await preStep(env, [{ id: 'm3', role: 'assistant', content: '回到目标继续' }])
  eq(runGuards(env, call('write', { file_path: 'a.txt', content: 'x' })), undefined, '步边界自动解除')
  const after = await tool.execute({ action: 'drift_review' })
  eq(after.hold, null)
  eq(after.last_hold.releasedBy, 'step')
})

await test('接线：drift_appeal 提交抗辩，模型接受后解除挂起', async () => {
  let mode = 'audit'
  const llm = fakeLlm(() => mode === 'audit' ? '{"drift": true, "reason": "跑题", "evidence": "e"}' : '{"drift": false, "reason": "抗辩成立"}')
  const env = mountDrift(path.join(tempStore, 'appeal-flow'), { llm: llm.service, humanGate: false })
  for (let i = 0; i < 3; i += 1) await preStep(env, [{ id: `m${i}`, role: 'assistant', content: 'x' }])
  await sleep(40)
  const tool = env.toolMap.get('project_docs_write')
  eq((await tool.execute({ action: 'drift_review' })).hold !== null, true, '先被挂起')
  mode = 'appeal'
  const outcome = await tool.execute({ action: 'drift_appeal', reason: '我在修复目标里的依赖' })
  eq(outcome.ok, true)
  eq(outcome.accepted, true)
  eq(runGuards(env, call('write', { file_path: 'a.txt', content: 'x' })), undefined, '抗辩成立后恢复')
})

await test('接线：人类通过 /api/drift-hold 异步批准或拒绝；批准/拒绝都解除，过期卡片返回 200 none', async () => {
  const llm = fakeLlm('{"drift": true, "reason": "跑题", "evidence": "e"}')
  const env = mountDrift(path.join(tempStore, 'route-flow'), { llm: llm.service, humanGate: false })
  for (let i = 0; i < 3; i += 1) await preStep(env, [{ id: `m${i}`, role: 'assistant', content: 'x' }])
  await sleep(40)
  const prefix = env.routes.find((route) => route.path === '/project-docs')
  ok(prefix !== undefined)
  const post = async (headers, payload) => {
    const calls = []
    const request = {
      method: 'POST', url: '/project-docs/api/drift-hold', headers,
      async *[Symbol.asyncIterator]() { yield Buffer.from(JSON.stringify(payload)) },
    }
    const response = { statusCode: 0, setHeader() {}, end(text) { calls.push({ status: this.statusCode, text }) } }
    await prefix.handler(request, response)
    return { status: response.statusCode, body: JSON.parse(calls[0].text) }
  }
  const headers = { 'sec-fetch-site': 'same-origin', 'x-project-docs': '1' }
  const noHeader = await post({ 'sec-fetch-site': 'same-origin' }, { session_id: 'agent-main', action: 'approve' })
  eq(noHeader.status, 400)
  eq(noHeader.body.error, 'missing_action_header')
  const missingId = await post(headers, { session_id: 'agent-main', action: 'approve' })
  eq(missingId.status, 400, '缺少 request_id 应拒绝：' + JSON.stringify(missingId.body))
  eq(missingId.body.error, 'missing_request_id')
  const mismatch = await post(headers, { session_id: 'agent-main', action: 'approve', request_id: 'wrong' })
  eq(mismatch.status, 409)
  eq(mismatch.body.error, 'hold_mismatch')
  const badAction = await post(headers, { session_id: 'agent-main', action: 'nope' })
  eq(badAction.status, 400)
  const sessionCalls = []
  const sessionRequest = { method: 'GET', url: '/project-docs/api/session?id=agent-main', headers: {} }
  const sessionResponse = { statusCode: 0, setHeader() {}, end(text) { sessionCalls.push({ status: this.statusCode, text }) } }
  await prefix.handler(sessionRequest, sessionResponse)
  const sessionView = JSON.parse(sessionCalls[0].text)
  eq(sessionView.drift_review.hold.reason, '跑题')
  ok(sessionView.pending_requests.some((r) => r.kind === 'drift-hold'))
  const holdId = sessionView.pending_requests.find((r) => r.kind === 'drift-hold').id
  const denied = await post(headers, { session_id: 'agent-main', action: 'deny', request_id: holdId })
  eq(denied.status, 200)
  eq(denied.body.outcome, 'denied')
  eq(runGuards(env, call('write', { file_path: 'a.txt', content: 'x' })), undefined, '人类拒绝也解除挂起，只提醒回到目标')
  ok(env.delivered.some((d) => d.message?.source?.summary === 'denied'), '拒绝后投递回到目标提醒')
  // 挂起已解除：过期卡片再点批准得到 200 none，不是 409
  const stale = await post(headers, { session_id: 'agent-main', action: 'approve', request_id: holdId })
  eq(stale.status, 200)
  eq(stale.body.outcome, 'none')
  ok(typeof stale.body.message === 'string' && stale.body.message.includes('自动解除'))
  // 新挂起后批准
  await preStep(env, [{ id: 'm3', role: 'assistant', content: 'x' }])
  await preStep(env, [{ id: 'm4', role: 'assistant', content: 'x' }])
  await preStep(env, [{ id: 'm5', role: 'assistant', content: 'x' }])
  await sleep(40)
  const view2Calls = []
  const view2Req = { method: 'GET', url: '/project-docs/api/session?id=agent-main', headers: {} }
  const view2Res = { statusCode: 0, setHeader() {}, end(text) { view2Calls.push({ status: this.statusCode, text }) } }
  await prefix.handler(view2Req, view2Res)
  const holdId2 = JSON.parse(view2Calls[0].text).pending_requests.find((r) => r.kind === 'drift-hold').id
  const hold2 = await post(headers, { session_id: 'agent-main', action: 'approve', request_id: holdId2 })
  eq(hold2.status, 200)
  eq(hold2.body.outcome, 'released')
  eq(runGuards(env, call('write', { file_path: 'a.txt', content: 'x' })), undefined, '批准后正常执行')
  ok(env.delivered.some((d) => d.message?.source?.summary === 'released'), '批准后投递恢复消息')
})

await test('接线：重度质询后，用会话历史中新的 assistant 消息识别自审并清除等待', async () => {
  const history = [{ id: 'h0', role: 'assistant', content: '开始' }]
  const env = mountDrift(path.join(tempStore, 'self-review'), { history: () => history, humanGate: false })
  // 第 2 步轻度、第 4 步重度
  for (let i = 1; i <= 4; i += 1) await preStep(env, [])
  const diag = env.toolMap.get('project_docs_write')
  const before = await diag.execute({ action: 'drift_review' })
  ok(before.awaiting_self_review !== null, '第 4 步应等待自审')
  eq(before.awaiting_self_review.baselineMessageId, 'h0', '基线是质询前最后一条 assistant 消息')
  // 旧消息（基线）不算自审
  await preStep(env, [])
  const still = await diag.execute({ action: 'drift_review' })
  ok(still.awaiting_self_review !== null, '只有基线消息时仍等自审')
  // 出现新的 assistant 消息 -> 记为自审
  history.push({ id: 'h1', role: 'assistant', content: '① 目标是 X ② 已完成 Y ③ 下一步仍在目标上' })
  await preStep(env, [])
  const after = await diag.execute({ action: 'drift_review' })
  eq(after.awaiting_self_review, null, '新 assistant 消息视为自审并清除等待')
})

await test('辅助模型不可用：审核跳过且不挂起，drift_review 动作暴露诊断', async () => {
  const env = mountDrift(path.join(tempStore, 'no-llm-flow'), { humanGate: false })
  for (let i = 0; i < 3; i += 1) await preStep(env, [{ id: `m${i}`, role: 'assistant', content: 'x' }])
  await sleep(30)
  eq(runGuards(env, call('write', { file_path: 'a.txt', content: 'x' })), undefined, '无模型时不能误挂起')
  const tool = env.toolMap.get('project_docs_write')
  const status = await tool.execute({ action: 'drift_review' })
  eq(status.drift_review, true)
  eq(status.turns, 3)
  ok(status.last_error.includes('llm') || status.last_error.includes('辅助模型'), '记录降级原因：' + status.last_error)
})

await test('driftReview:false 时不注册守卫与动作', async () => {
  const llm = fakeLlm('{"drift": true, "reason": "x"}')
  const env = mountDrift(path.join(tempStore, 'off-flow'), { llm: llm.service, driftReview: false })
  for (let i = 0; i < 3; i += 1) await preStep(env, [{ id: `m${i}`, role: 'assistant', content: 'x' }])
  await sleep(20)
  eq(llm.calls.length, 0)
  const tool = env.toolMap.get('project_docs_write')
  const status = await tool.execute({ action: 'drift_review' })
  eq(status.drift_review, false)
})

await test('与 humanGate 叠加：挂起时人类授权仍然生效，但偏离守卫优先拦截非只读工具', async () => {
  const llm = fakeLlm('{"drift": true, "reason": "跑题", "evidence": "e"}')
  const env = mountDrift(path.join(tempStore, 'overlap-flow'), { llm: llm.service })
  // 先通过人类问答授予 8 小时
  env.services.userQuestions = { ask: async (request) => ({ answers: [{ id: request.questions[0].id, selected: [TASK_GRANT_8H], custom: '' }] }) }
  const blocked = runGuards(env, call('write', { file_path: 'a.txt', content: 'x' }))
  ok(typeof blocked === 'string' && blocked.includes('待人类确认'))
  await sleep(20)
  eq(runGuards(env, call('write', { file_path: 'a.txt', content: 'x' })), undefined, '人类授权后放行')
  for (let i = 0; i < 3; i += 1) await preStep(env, [{ id: `m${i}`, role: 'assistant', content: 'x' }])
  await sleep(40)
  const held = runGuards(env, call('write', { file_path: 'a.txt', content: 'x' }))
  ok(typeof held === 'string' && held.includes('偏离'), '偏离挂起优先于人类授权')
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
