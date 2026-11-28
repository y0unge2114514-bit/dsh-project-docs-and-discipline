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
    console.log(`      ${String(error && error.message ? error.message : error).split('\n')[0]}`)
  }
}

const mod = await import('../lib/subagent-policy.js')

function agent(id, origin, cwd, createdAt = 1_700_000_000_000) {
  return { id, session: { header: { origin, cwd, createdAt } } }
}

console.log('subagent-policy')

await test('默认配置：开关默认开启，上限 4', () => {
  const config = mod.normalizeSubagentConfig(undefined)
  assert.equal(config.enabled, true)
  assert.equal(config.limit, 4)
})

await test('配置可关闭开关', () => {
  const config = mod.normalizeSubagentConfig({ enabled: false })
  assert.equal(config.enabled, false)
  assert.equal(config.limit, 4)
})

await test('上限被夹到合法区间', () => {
  assert.equal(mod.normalizeSubagentConfig({ limit: 0 }).limit, 1)
  assert.equal(mod.normalizeSubagentConfig({ limit: 999 }).limit, 32)
  assert.equal(mod.normalizeSubagentConfig({ limit: 2.7 }).limit, 2)
})

await test('只有 origin=subagent 的 agent 被计数', () => {
  const list = [agent('main-1', undefined, 'D:\\work'), agent('child-a', 'subagent', 'D:\\work'), agent('child-b', 'subagent', 'D:\\work')]
  const subs = mod.liveSubagents(list)
  assert.equal(subs.length, 2)
  assert.deepEqual(subs.map((entry) => entry.id), ['child-a', 'child-b'])
})

await test('按 cwd 分组，不同目录互不影响', () => {
  const list = [
    agent('main-1', undefined, 'D:\\work'),
    agent('child-a', 'subagent', 'D:\\work'),
    agent('main-2', undefined, 'D:\\other'),
    agent('child-b', 'subagent', 'D:\\other'),
    agent('child-c', 'subagent', 'D:\\other'),
  ]
  const work = mod.subagentBudget({ agents: list, scope: 'D:\\work', config: {} })
  const other = mod.subagentBudget({ agents: list, scope: 'D:\\other', config: {} })
  assert.equal(work.used, 1)
  assert.equal(other.used, 2)
})

await test('路径分隔符与大小写不影响分组', () => {
  const list = [agent('child-a', 'subagent', 'D:/Work/'), agent('child-b', 'subagent', 'd:\\work')]
  const budget = mod.subagentBudget({ agents: list, scope: 'D:\\work', config: {} })
  assert.equal(budget.used, 2)
})

await test('未达上限时 level=ok，并列出可复用的存活子 agent', () => {
  const list = [agent('child-a', 'subagent', 'D:\\work'), agent('child-b', 'subagent', 'D:\\work')]
  const budget = mod.subagentBudget({ agents: list, scope: 'D:\\work', config: { limit: 4 } })
  assert.equal(budget.level, 'ok')
  assert.equal(budget.remaining, 2)
  const text = mod.subagentNotice(budget)
  assert.ok(text.includes('child-a'))
  assert.ok(text.includes('复用'))
})

await test('剩最后一个名额时 level=warn', () => {
  const list = []
  for (let index = 0; index < 3; index += 1) list.push(agent(`child-${index}`, 'subagent', 'D:\\work'))
  const budget = mod.subagentBudget({ agents: list, scope: 'D:\\work', config: { limit: 4 } })
  assert.equal(budget.level, 'warn')
  assert.equal(budget.remaining, 1)
})

await test('达到上限时 level=full 且提示禁止新开', () => {
  const list = []
  for (let index = 0; index < 4; index += 1) list.push(agent(`child-${index}`, 'subagent', 'D:\\work'))
  const budget = mod.subagentBudget({ agents: list, scope: 'D:\\work', config: { limit: 4 } })
  assert.equal(budget.level, 'full')
  assert.equal(budget.remaining, 0)
  const text = mod.subagentNotice(budget)
  assert.ok(text.includes('已达上限'))
  assert.ok(text.includes('禁止'))
})

await test('开关关闭时不产生任何提示', () => {
  const list = []
  for (let index = 0; index < 6; index += 1) list.push(agent(`child-${index}`, 'subagent', 'D:\\work'))
  const budget = mod.subagentBudget({ agents: list, scope: 'D:\\work', config: { enabled: false } })
  assert.equal(budget.enabled, false)
  assert.equal(mod.subagentNotice(budget), null)
})

await test('子 agent 列表过长时只列前若干个，避免提示膨胀', () => {
  const list = []
  for (let index = 0; index < 9; index += 1) list.push(agent(`child-${index}`, 'subagent', 'D:\\work'))
  const budget = mod.subagentBudget({ agents: list, scope: 'D:\\work', config: { limit: 32 } })
  const text = mod.subagentNotice(budget)
  assert.ok(text.includes('child-0'))
  assert.ok(text.includes('等 9 个'))
})

await test('agents 读取失败或非数组时安全降级', () => {
  assert.deepEqual(mod.liveSubagents(undefined), [])
  assert.deepEqual(mod.liveSubagents(null), [])
  assert.deepEqual(mod.liveSubagents('nope'), [])
  const budget = mod.subagentBudget({ agents: undefined, scope: 'D:\\work', config: {} })
  assert.equal(budget.used, 0)
  assert.equal(budget.level, 'ok')
})

console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed > 0 ? 1 : 0)
