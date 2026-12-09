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

let passed = 0
let failed = 0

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

function feed(categories) {
  let state = emptyBudget()
  let last = null
  for (const category of categories) last = noteCall(state, category, '2026-12-07T00:00:00.000Z')
  for (const category of categories) {
    const outcome = noteCall(state, category, '2026-12-07T00:00:00.000Z')
    state = outcome.state
    last = outcome
  }
  return last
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
  for (const category of ['failure', 'read', 'read', 'read', 'read', 'read', 'read', 'read']) {
    state = noteCall(state, category).state
  }
  assert.equal(state.blocked, false)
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

await test('代码型宿主的成功调用算推进，不能恒为 0', () => {
  // 实测事故（2026-12-08 另一台设备）：所有改动都发生在 run_code 内部，
  // 而 MUTATING_TOOLS 只认 write/edit/multi_edit/apply_patch，
  // 于是窗口里 progress 恒为 0 → 6 次调用后必然 blocked，且没有解锁入口。
  assert.equal(classifyCall({ toolName: 'run_code', text: 'done' }), 'progress')
  assert.equal(classifyCall({ toolName: 'pwsh', text: 'ok' }), 'progress')
  assert.equal(classifyCall({ toolName: 'bash', text: 'ok' }), 'progress')
  assert.equal(classifyCall({ toolName: 'terminal', text: 'ok' }), 'progress')
  assert.equal(classifyCall({ toolName: 'run_code', text: 'Error: x', failed: true }), 'failure')
})

await test('纯读类工具不算推进', () => {
  for (const name of ['read', 'read_image', 'grep', 'glob', 'list_projects', 'read_doc', 'search_docs', 'search_context']) {
    assert.equal(classifyCall({ toolName: name, text: 'content' }), 'read', `${name} 不该算推进`)
  }
  assert.equal(classifyCall({ toolName: 'read', text: 'EACCES', failed: true }), 'failure')
})

console.log(`\nprogress-budget: ${passed} passed, ${failed} failed`)
if (failed > 0) process.exit(1)
