// 无进展预算：换多少种报错形态，都算同一条链。
import assert from 'node:assert/strict'
import {
  MAX_BAD_IN_WINDOW,
  acceptRetro,
  blockedMessage,
  classifyCall,
  emptyBudget,
  noteCall,
  noteProgress,
  passingTest,
} from '../lib/progress-budget.js'

import { initialBehaviourState, observeToolResult } from '../lib/behaviour-guards.js'

let passed = 0
let failed = 0

await test('交叠和包含的问答按区间并集扣时', () => {
  for (const intervals of [[[100, 700], [400, 1000]], [[400, 700], [100, 1000]]]) {
    let state = initialBehaviourState()
    const read = s => observeToolResult({ state, toolName: 'read', now: new Date(s * 1000).toISOString() })
    for (let i = 0; i < 5; i++) state = read(i)
    for (const [start, end] of intervals) state = observeToolResult({ state, toolName: 'ask_user_question', waitStartedAt: start * 1000, now: new Date(end * 1000).toISOString() })
    assert.equal(read(1079).progress.blocked, false)
    assert.equal(read(1080).progress.blocked, true)
  }
})

await test('人工等待只扣除实测等待时长，不清除已有空转', () => {
  let state = initialBehaviourState()
  const read = ms => observeToolResult({ state, toolName: 'read', now: new Date(ms).toISOString() })
  for (let i = 0; i < 5; i++) state = read(i * 1000)
  state = observeToolResult({ state, toolName: 'ask_user_question', now: new Date(605000).toISOString(), waitStartedAt: 5000 })
  assert.equal(read(605001).progress.blocked, false)
  assert.equal(read(779999).progress.blocked, false)
  assert.equal(read(780000).progress.blocked, true)
})
await test('可信新请求隔离未阻塞窗口，同请求和未知来源不清窗', () => {
  let state = initialBehaviourState()
  const read = (requestId, ms) => observeToolResult({ state, requestId, toolName: 'read', now: new Date(ms).toISOString() })
  for (let i = 0; i < 5; i++) state = read('first', i)
  assert.equal(read('second', 180000).progress.window.length, 1)
  assert.equal(read(undefined, 180000).progress.blocked, true)
  state = read('first', 180000)
  assert.equal(state.progress.blocked, true)
  assert.equal(read('second', 180001).progress.blocked, true)
})

await test('人工问答成功或超时都不计作工具空转', () => {
  const state = initialBehaviourState()
  for (const failed of [true, false]) {
    const next = observeToolResult({ state, toolName: 'ask_user_question', failed })
    assert.deepEqual(next.progress, state.progress)
  }
})



async function test(name, fn) {
  try {
    await fn()
    passed += 1
    console.log(`  ok  ${name}`)
  } catch (error) {
    failed += 1
    console.error(`  FAIL ${name}`)
    console.error(`       ${error && error.message}`)
  }
}

await test('写成功算推进', () => {
  assert.equal(classifyCall({ toolName: 'write', failed: false }), 'progress')
})

await test('写失败算失败', () => {
  assert.equal(classifyCall({ toolName: 'edit', failed: true }), 'failure')
})

await test('被门禁打回算无效动作', () => {
  assert.equal(classifyCall({ toolName: 'pwsh', refused: true }), 'refusal')
})

await test('长阻塞等待算无效动作（不是推进）', () => {
  assert.equal(classifyCall({ toolName: 'job_output', args: { wait: true, timeout_ms: 180000 } }), 'wait')
})

await test('测试全绿算推进', () => {
  assert.equal(classifyCall({ toolName: 'pwsh', text: '  29 项通过 / 525 项 passed\n', failed: false }), 'progress')
})

await test('有失败用例的测试输出不算推进', () => {
  assert.equal(passingTest({ text: '520 passed, 5 failed' }), false)
  assert.equal(classifyCall({ toolName: 'pwsh', text: '520 passed, 5 failed' }), 'read')
})

await test('0 passed 不算推进', () => {
  assert.equal(passingTest({ text: '0 passed' }), false)
})

await test('纯读取既不算推进也不算无效', () => {
  assert.equal(classifyCall({ toolName: 'read', failed: false }), 'read')
})

await test('换着花样失败六次就硬中断', () => {
  const categories = ['failure', 'failure', 'refusal', 'failure', 'refusal', 'failure']
  let state = emptyBudget()
  let outcome = null
  for (const category of categories) {
    outcome = noteCall(state, category)
    state = outcome.state
  }
  assert.equal(outcome.justBlocked, true)
  assert.equal(outcome.blocked, true)
})

await test('中间有推进就不中断', () => {
  let state = emptyBudget()
  for (const category of ['failure', 'failure', 'refusal', 'progress', 'failure', 'failure', 'refusal', 'failure']) {
    state = noteCall(state, category).state
  }
  assert.equal(state.blocked, false)
})

await test('窗口里无效动作不够多也不中断', () => {
  let state = emptyBudget()
  for (const category of ['failure', 'read', 'read', 'read', 'read']) {
    state = noteCall(state, category).state
  }
  assert.equal(state.blocked, false)
})

await test('3 分钟内读 6 个文件不算空转（正常调查）', () => {
  let state = emptyBudget()
  let outcome = null
  for (let i = 0; i < 6; i += 1) {
    outcome = noteCall(state, 'read', new Date(Date.UTC(2027, 0, 1, 9, 0, i * 10)).toISOString())
    state = outcome.state
  }
  assert.equal(outcome.blocked, false, '快速只读调查不应被误判')
})

await test('只读无产出持续超过 3 分钟才算空转并中断', () => {
  let state = emptyBudget()
  let outcome = null
  for (let i = 0; i < 6; i += 1) {
    outcome = noteCall(state, 'read', new Date(Date.UTC(2027, 0, 1, 9, 0, i * 60)).toISOString())
    state = outcome.state
  }
  assert.equal(outcome.blocked, true, '6 次只读跨 5 分钟应判空转')
})

await test('只中断一次（justBlocked 只在触发那一发为真）', () => {
  let state = emptyBudget()
  const outcomes = []
  for (const category of ['failure', 'failure', 'refusal', 'failure', 'refusal', 'failure', 'failure']) {
    const outcome = noteCall(state, category)
    state = outcome.state
    outcomes.push(outcome.justBlocked)
  }
  assert.equal(outcomes.filter((flag) => flag === true).length, 1)
})

await test('真进展会清空窗口并解除中断', () => {
  let state = emptyBudget()
  for (const category of ['failure', 'failure', 'refusal', 'failure', 'refusal', 'failure']) {
    state = noteCall(state, category).state
  }
  assert.equal(state.blocked, true)
  const cleared = noteProgress(state)
  assert.equal(cleared.blocked, false)
  assert.equal(cleared.window.length, 0)
})

await test('三段式太短会被拒', () => {
  const result = acceptRetro(
    { window: [], blocked: true, retros: [] },
    { attempts: '改了 main.js', hypothesis: '缓存', next_approach: '再试一次' },
  )
  assert.equal(result.ok, false)
  assert.match(result.message, /attempts/)
})

await test('合格的三段式会解锁', () => {
  const result = acceptRetro(
    { window: [], blocked: true, retros: [] },
    {
      attempts: '把 lib/main.js 的 publish 分支改成先同步 accounts 再发布，重启两次都没生效',
      hypothesis: 'state.accounts 是同步循环里后填的，存档数据没进发布对象',
      next_approach: '先用 node 直连读档打印条数与第一条记录，确认数据进没进对象，再改发布分支',
    },
  )
  assert.equal(result.ok, true)
  assert.equal(result.state.blocked, false)
})

await test('「下一步做法」字面重复会被拒', () => {
  const first = acceptRetro(
    { window: [], blocked: true, retros: [] },
    {
      attempts: '把 lib/main.js 的 publish 分支改成先同步 accounts 再发布，重启两次都没生效',
      hypothesis: '数据没进发布对象',
      next_approach: '先用 node 直连读档打印条数与第一条记录，确认数据进没进对象',
    },
  )
  assert.equal(first.ok, true)
  const second = acceptRetro(first.state, {
    attempts: '又改了一遍 publish 分支并且重启了一次应用看结果',
    hypothesis: '还是数据没进对象',
    next_approach: '先用 node 直连读档打印条数与第一条记录，确认数据进没进对象',
  })
  assert.equal(second.ok, false)
  assert.match(second.message, /字面相同/)
})

await test('三次复盘之后不再自助解锁，要求交回人类', () => {
  let state = { window: [], blocked: true, retros: [] }
  const approaches = [
    '先用 node 直连读档打印条数与第一条记录，确认数据进没进对象',
    '把存档里的 accounts 单独 dump 成 JSON 文件再看字段名对不对得上',
    '改成在 publish 前直接断言 accounts 长度并打印，重启一次验证',
  ]
  for (const next_approach of approaches) {
    const result = acceptRetro(state, {
      attempts: '反复改 lib/main.js 的发布分支并重启应用观察输出',
      hypothesis: '存档数据没有进入发布对象导致列表为空',
      next_approach,
    })
    assert.equal(result.ok, true)
    state = result.state
  }
  const message = blockedMessage(state, { bad: MAX_BAD_IN_WINDOW })
  assert.match(message, /ask_user_question/)
})

await test('中断说明明确写着「不看报错文字」', () => {
  const message = blockedMessage({ window: [{ c: 'failure' }], blocked: true, retros: [] }, { bad: 4 })
  assert.match(message, /不看报错文字/)
  assert.match(message, /retro_report/)
})

await test('代码型宿主：只有写入迹象或测试通过才算进展，成功只读算 read', () => {
  // 8 分钟空转实测：一连串成功的只读 run_code（grep/读文件）被算成 progress，
  // 窗口里 progress>0 → 永不触发。现在只有参数里出现写入迹象才算进展。
  assert.equal(classifyCall({ toolName: 'run_code', args: { code: "fs.writeFileSync('a', 'b')" }, text: 'done' }), 'progress')
  assert.equal(classifyCall({ toolName: 'pwsh', args: { command: 'Set-Content a.txt hi' }, text: 'ok' }), 'progress')
  assert.equal(classifyCall({ toolName: 'run_code', args: { code: 'fs.readFileSync("a")' }, text: 'content' }), 'read')
  assert.equal(classifyCall({ toolName: 'pwsh', args: { command: 'Get-ChildItem' }, text: 'list' }), 'read')
  assert.equal(classifyCall({ toolName: 'run_code', text: 'Error: x', failed: true }), 'failure')
})

await test('纯读类工具不算推进', () => {
  for (const name of ['read', 'read_image', 'grep', 'glob', 'list_projects', 'read_doc', 'search_docs', 'search_context']) {
    assert.equal(classifyCall({ toolName: name, text: 'content' }), 'read', `${name} 不该算推进`)
  }
  assert.equal(classifyCall({ toolName: 'read', text: 'EACCES', failed: true }), 'failure')
})

await test('连续只读/只查不算进展：成功但只读的 run_code 也要看产出', () => {
  // 8 分钟空转实测：全部是成功的只读调查（grep/read/run_code 读文件），
  // 旧实现把它们算成 progress，窗口里 progress>0 → 永不触发。
  const categories = []
  for (let i = 0; i < 8; i += 1) {
    categories.push(classifyCall({ toolName: 'run_code', text: 'file content ' + i, failed: false }))
  }
  assert.ok(categories.every((c) => c !== 'progress'), '只读 run_code 不应算进展：' + categories.join(','))
  let state = emptyBudget()
  let outcome = null
  categories.forEach((c, i) => {
    outcome = noteCall(state, c, new Date(Date.UTC(2027, 0, 1, 9, 0, i * 60)).toISOString())
    state = outcome.state
  })
  assert.equal(outcome.blocked, true, '连续 8 次只读调用跨 7 分钟应触发无进展中断')
})

await test('真进展（写文件/写文档）必须解除无进展中断，不能只靠 passingTest', () => {
  let state = emptyBudget()
  for (let i = 0; i < 6; i += 1) {
    state = noteCall(state, 'read', new Date(Date.UTC(2027, 0, 1, 9, 0, i * 60)).toISOString()).state
  }
  assert.equal(state.blocked, true, '前置：只读 6 次跨 5 分钟应已阻塞')
  const afterWrite = noteCall(state, 'progress', new Date(Date.UTC(2027, 0, 1, 9, 10, 0)).toISOString())
  assert.equal(afterWrite.blocked, false, '写文件这种真进展必须解除中断')
  assert.equal(afterWrite.state.blocked, false)
})

await test('插件写工具（project_docs_write / kb 写动作）必须算进展', () => {
  assert.equal(classifyCall({ toolName: 'project_docs_write', args: { action: 'write_doc' }, text: '{"ok":true}' }), 'progress')
  assert.equal(classifyCall({ toolName: 'kb', args: { action: 'create_resource' }, text: '{"ok":true}' }), 'progress')
  // 只读动作不算进展
  assert.equal(classifyCall({ toolName: 'project_docs', args: { action: 'status' }, text: '{}' }), 'read')
  assert.equal(classifyCall({ toolName: 'kb', args: { action: 'status' }, text: '{}' }), 'read')
  assert.equal(classifyCall({ toolName: 'kb', args: { action: 'list' }, text: '{}' }), 'read')
  // 子 agent 委派本身不是产出
  assert.equal(classifyCall({ toolName: 'subagent', args: { prompt: 'x' }, text: 'ok' }), 'read')
  // 复盘/自审/记账类 action 不算产出，否则能靠反复调用绕过预算
  for (const action of ['retro_report', 'trace_report', 'drift_review', 'drift_appeal', 'bundle_check', 'verify_deliverable']) {
    assert.equal(classifyCall({ toolName: 'project_docs_write', args: { action }, text: '{"ok":true}' }), 'read', action + ' 不该算产出')
  }
  assert.equal(classifyCall({ toolName: 'kb', args: { action: 'gate' }, text: '{"ok":true}' }), 'read')
  assert.equal(classifyCall({ toolName: 'kb', args: { action: 'record_change' }, text: '{"ok":true}' }), 'progress')
})

await test('箭头函数/比较里的 > 不算写入迹象', () => {
  assert.equal(classifyCall({ toolName: 'run_code', args: { code: 'if (a => b) {}' }, text: 'ok' }), 'read')
  assert.equal(classifyCall({ toolName: 'run_code', args: { code: 'if (a >= b) {}' }, text: 'ok' }), 'read')
  assert.equal(classifyCall({ toolName: 'run_code', args: { code: 'grep foo a.js > out.txt' }, text: 'ok' }), 'progress')
})

await test('有写操作/测试通过才算进展', () => {
  assert.equal(classifyCall({ toolName: 'write', text: 'ok' }), 'progress')
  assert.equal(classifyCall({ toolName: 'run_code', text: '29 passed', failed: false }), 'progress')
  assert.equal(classifyCall({ toolName: 'pwsh', args: { command: 'node test/x.mjs' }, text: '29 passed', failed: false }), 'progress')
})

console.log(`\nprogress-budget: ${passed} passed, ${failed} failed`)
if (failed > 0) process.exit(1)
