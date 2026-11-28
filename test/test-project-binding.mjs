import assert from 'node:assert/strict'

// 项目归属判定：决定「这次会话到底属于哪个项目」。历史上十个独立项目被并进同一个
// 项目文档，就是因为会话按父目录一猜就中。这里的规则是：能唯一确定就直接放行，
// 不确定一律要求去问人类，绝不自选。

const SEP = String.fromCharCode(92)
const ROOT = 'D' + ':' + SEP + 'WorkArea'
const win = (...parts) => [ROOT, ...parts].join(SEP)

const mod = await import('../lib/project-binding.js')
const {
  foldPath,
  isInside,
  isOverviewProject,
  childrenOf,
  classifyMatches,
  bindingVerdict,
  questionPlan,
  questionText,
  bindingMessage,
  fallbackProjects,
  BINDING_NONE,
} = mod

let passed = 0
let failed = 0
const test = async (name, fn) => {
  try {
    await fn()
    passed += 1
    console.log(`  ok  ${name}`)
  } catch (error) {
    failed += 1
    console.log(`FAIL  ${name}`)
    console.log(`      ${String(error?.message ?? error).split('\n')[0]}`)
  }
}

const project = (id, root, title) => ({ id, root, title: title ?? id })

// 真实出事的形状：一个「总览」项目，root 是下面十个真项目的父目录。
const overview = project('overview', 'D' + ':' + SEP + 'SharedParent', '总览')
const deck = project('deck', win('deckDir'), '演示项目甲')
const kidA = project('kid-a', win('deckDir', 'a'), '演示项目 A')
const kidB = project('kid-b', win('deckDir', 'b'), '演示项目 B')
const solo = project('solo', win('soloDir'), '演示项目丁')
const projects = [overview, deck, kidA, kidB, solo]

await test('路径折叠：分隔符统一、末尾分隔符与大小写都吃掉', () => {
  assert.equal(foldPath('D:/WorkArea/Proj/'), 'd:\\workarea\\proj')
  assert.equal(foldPath(null), '')
})

await test('归属判定按路径边界，不做子串匹配', () => {
  assert.equal(isInside(win('work'), win('work', 'lib')), true)
  assert.equal(isInside(win('work'), win('work')), true)
  assert.equal(isInside(win('work'), win('workspace', 'x')), false)
})

await test('父目录被识别成总览项目', () => {
  assert.equal(isOverviewProject(deck, projects), true)
  assert.equal(isOverviewProject(kidA, projects), false)
})

await test('总览项目的孩子按标题排序', () => {
  assert.deepEqual(childrenOf(deck, projects).map((entry) => entry.id), ['kid-a', 'kid-b'])
})

await test('目录里同时有总览项目和具体项目时，两者被分开', () => {
  const { specific, overview: parents } = classifyMatches(win('deckDir', 'a'), projects)
  assert.deepEqual(specific.map((entry) => entry.id), ['kid-a'])
  assert.deepEqual(parents.map((entry) => entry.id), ['deck'])
})

await test('只有一个项目覆盖当前目录时，不需要问', () => {
  const verdict = bindingVerdict({ cwd: win('soloDir', 'src'), projects })
  assert.equal(verdict.state, 'ok')
  assert.equal(verdict.bound.id, 'solo')
  assert.equal(verdict.reason, 'unique_match')
})

await test('当前目录只落在总览项目里时必须问，选项是它下面的具体项目', () => {
  const verdict = bindingVerdict({ cwd: win('deckDir'), projects })
  assert.equal(verdict.state, 'ask')
  assert.equal(verdict.reason, 'overview_only')
  assert.deepEqual(verdict.candidates.map((entry) => entry.id), ['kid-a', 'kid-b'])
})

await test('两个项目争同一目录时也问，不自己挑一个', () => {
  const twin = project('twin', win('deckDir'), '同目录的第二个项目')
  const verdict = bindingVerdict({ cwd: win('deckDir'), projects: [...projects, twin] })
  assert.equal(verdict.state, 'ask')
  assert.ok(verdict.reason === 'siblings' || verdict.reason === 'overview_only')
  assert.ok(verdict.candidates.length >= 2)
})

await test('目录不匹配任何项目时，用最近碰过的项目给选项', () => {
  const recent = [solo, deck]
  assert.deepEqual(fallbackProjects(recent).map((entry) => entry.id), ['solo', 'deck'])
  const verdict = bindingVerdict({ cwd: 'E' + ':' + SEP + 'elsewhere', projects, recent })
  assert.equal(verdict.state, 'ask')
  assert.equal(verdict.reason, 'no_match')
  assert.deepEqual(verdict.candidates.map((entry) => entry.id), ['solo', 'deck'])
})

await test('已经登记过绑定就不再问', () => {
  const verdict = bindingVerdict({ cwd: win('deckDir'), projects, binding: { projectId: 'kid-b' } })
  assert.equal(verdict.state, 'ok')
  assert.equal(verdict.bound.id, 'kid-b')
  assert.equal(verdict.reason, 'recorded')
})

await test('登记成 noe 之后不再发问，也不会被当成某个项目', () => {
  const verdict = bindingVerdict({ cwd: win('deckDir'), projects, binding: { projectId: BINDING_NONE } })
  assert.equal(verdict.state, 'none')
  assert.equal(verdict.bound, undefined)
  assert.equal(verdict.reason, 'human_choice')
})

await test('登记的项目已不存在时退回发问，不静默放行', () => {
  const verdict = bindingVerdict({ cwd: win('deckDir'), projects, binding: { projectId: 'deleted-project' } })
  assert.equal(verdict.state, 'ask')
})

await test('没有 cwd 时不打扰（子 agent 或后台会话）', () => {
  assert.equal(bindingVerdict({ cwd: '', projects }).state, 'ok')
  assert.equal(bindingVerdict({ projects }).state, 'ok')
})

await test('选项顺序固定：最佳可能（推荐）→ 次要可能 → 不建文档 → 自己填', () => {
  const verdict = bindingVerdict({ cwd: win('deckDir'), projects })
  const plan = questionPlan(verdict)
  assert.equal(plan.options.length, 4)
  assert.match(plan.options[0].label, /kid-a/)
  assert.match(plan.options[0].label, /推荐/)
  assert.match(plan.options[1].label, /kid-b/)
  assert.match(plan.options[2].label, /不建文档/)
  assert.match(plan.options[3].label, /自己填/)
})

await test('只有一个候选时仍然给出「不建文档」和「自己填」两条退路', () => {
  const plan = questionPlan({ state: 'ask', candidates: [solo], reason: 'overview_only' })
  assert.equal(plan.options.length, 3)
  assert.match(plan.options[0].label, /solo/)
  assert.match(plan.options[1].label, /不建文档/)
  assert.match(plan.options[2].label, /自己填/)
})

await test('拦截文案里带着可直接复制的选项和登记方法', () => {
  const verdict = bindingVerdict({ cwd: win('deckDir'), projects })
  const plan = questionPlan(verdict)
  const message = bindingMessage({ verdict, plan })
  assert.match(message, /项目确认门禁/)
  assert.match(message, /bind_project/)
  assert.match(message, /1\. .*kid-a/)
  assert.match(message, /3\. .*不建文档/)
  assert.match(message, /4\. .*自己填/)
  assert.equal(questionText(plan).split('\n').length, 1 + plan.options.length)
})

await test('显式总览标记即使没有别的项目登记 root 也算总览', () => {
  const overviewOnly = [{ id: 'overview', title: '总览', root: win('deckDir'), overview: true }]
  assert.equal(isOverviewProject(overviewOnly[0], overviewOnly), true)
  const verdict = bindingVerdict({ cwd: win('deckDir'), projects: overviewOnly })
  assert.equal(verdict.state, 'ask', '标记为总览的项目不能被当成唯一归属直接放行')
  assert.equal(verdict.reason, 'overview_only')
})

console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed > 0 ? 1 : 0)
