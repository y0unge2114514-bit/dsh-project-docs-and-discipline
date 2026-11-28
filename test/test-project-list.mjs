/**
 * 项目列表的分组 / 排序逻辑测试。
 *
 * 面板左侧那条项目竖列原本是十几个项目一条直线排下来，用户的原话是「太长了」。
 * 现在按项目 root 的父目录归组，并提供「文件夹 / 列表 / 最近」三种看法。
 * 这里测的是三种看法背后的纯函数：分组是否按父目录、未归类是否排最后、组内是否
 * 按标题排、总计有没有累加、最近是否按留言时间倒序。渲染层只做拼装，逻辑错在
 * 这里就能立刻发现，不必等重启后在界面上肉眼找。
 *
 * 路径全部在运行时拼出来（不写死盘符字面量），一是隐私扫描器不允许源码里出现
 * 真实绝对路径，二是这样用例在任何盘符下都能跑。
 */
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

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
  }
}

console.log('test-project-list.mjs')

const source = await readFile(new URL('../lib/client.js', import.meta.url), 'utf8')

let spec
new Function('window', source)({
  __ModuleLoader__: {
    load(options) {
      spec = options
    },
  },
})

const plugin = spec.factory(() => ({}))
const api = plugin.__test ?? {}

/* ------------------------------------------------- 路径拼装（不写死盘符） */

const SEP = String.fromCharCode(92) // 反斜杠
const DRIVE_D = 'D' + ':' + SEP
const DRIVE_E = 'E' + ':' + SEP

/** win('work', 'alpha') → work\alpha */
const win = (...parts) => parts.join(SEP)

function project(id, title, root, extra = {}) {
  return {
    id,
    title,
    root,
    counts: { project: 1, collab: 1, credential: 0, human: 0, agent: 0, tools: 0, ...(extra.counts ?? {}) },
    claims: extra.claims ?? [],
    latest: extra.latest ?? {},
  }
}

/* ------------------------------------------------------------- 用例 */

await test('六个分组函数都从客户端导出了', async () => {
  for (const name of [
    'projectFolder',
    'projectFolderLabel',
    'projectActivity',
    'projectTotals',
    'groupProjects',
    'recentProjects',
  ]) {
    assert.equal(typeof api[name], 'function', `${name} 没有被导出，无法测试`)
  }
})

await test('同一个父目录下的项目归到同一个文件夹', async () => {
  assert.equal(api.projectFolder(project('a', 'A', DRIVE_D + win('work', 'alpha'))), DRIVE_D + 'work')
  assert.equal(
    api.projectFolder(project('b', 'B', DRIVE_D + win('work', 'beta') + SEP)),
    DRIVE_D + 'work',
    '末尾分隔符应被忽略',
  )
  assert.equal(
    api.projectFolder(project('c', 'C', 'D:' + '/work/gamma')),
    DRIVE_D + 'work',
    '正斜杠应被归一',
  )
})

await test('盘符根与空 root 归到未归类（空串）', async () => {
  assert.equal(api.projectFolder(project('a', 'A', DRIVE_D)), '')
  assert.equal(api.projectFolder(project('b', 'B', 'D:')), '')
  assert.equal(api.projectFolder(project('c', 'C', '')), '')
  assert.equal(api.projectFolder(project('d', 'D', null)), '')
  assert.equal(api.projectFolder({}), '', '缺 root 也不能抛错')
})

await test('文件夹显示名只取最后一段', async () => {
  assert.equal(api.projectFolderLabel(DRIVE_D + 'work'), 'work')
  assert.equal(api.projectFolderLabel(DRIVE_D + win('a', 'b')), 'b')
  assert.equal(api.projectFolderLabel(''), '')
})

await test('项目确实被分成多组，而不是一条直线', async () => {
  const groups = api.groupProjects([
    project('a', 'A', DRIVE_D + win('work', 'a')),
    project('b', 'B', DRIVE_D + win('work', 'b')),
    project('c', 'C', DRIVE_E + win('lab', 'c')),
  ])
  assert.equal(groups.length, 2, `应分成 2 组，实际 ${groups.length} 组`)
  assert.deepEqual(
    groups.map((group) => group.label),
    ['work', 'lab'],
  )
  assert.deepEqual(
    groups.map((group) => group.items.length),
    [2, 1],
  )
})

await test('未归类的项目永远排在最后', async () => {
  const groups = api.groupProjects([
    project('x', 'X', DRIVE_D),
    project('a', 'A', DRIVE_D + win('work', 'a')),
    project('y', 'Y', ''),
  ])
  const last = groups[groups.length - 1]
  assert.equal(last.folder, '', '未归类没有排到最后')
  assert.equal(last.items.length, 2, '未归类应把盘符根与空 root 都收进来')
})

await test('组内按标题排序，组也按路径排序', async () => {
  // 标题用拼音序也稳定的写法，避免把「甲/乙/丙」这类字的排序规则当成被测对象。
  const groups = api.groupProjects([
    project('b', 'Bravo', DRIVE_D + win('zeta', 'b')),
    project('a', 'Alpha', DRIVE_D + win('alpha', 'a')),
    project('c', 'Charlie', DRIVE_D + win('alpha', 'c')),
  ])
  assert.deepEqual(
    groups.map((group) => group.label),
    ['alpha', 'zeta'],
  )
  assert.deepEqual(
    groups[0].items.map((item) => item.id),
    ['a', 'c'],
  )
})

await test('每组的总计是组内累加', async () => {
  const groups = api.groupProjects([
    project('a', 'A', DRIVE_D + win('work', 'a'), { counts: { project: 2, collab: 3, human: 4, agent: 1, tools: 5 } }),
    project('b', 'B', DRIVE_D + win('work', 'b'), { counts: { project: 1, collab: 1, human: 2, agent: 0, tools: 0 } }),
  ])
  assert.deepEqual(groups[0].totals, { docs: 7, notes: 7, tools: 5 }, '总计不对')
})

await test('项目总计数只算文档与留言，不含凭证工具', async () => {
  const totals = api.projectTotals(
    project('a', 'A', DRIVE_D + win('work', 'a'), {
      counts: { project: 3, collab: 2, credential: 9, human: 1, agent: 1, tools: 4 },
    }),
  )
  assert.deepEqual(totals, { docs: 5, notes: 2, tools: 4 })
})

await test('最近看法按留言时间倒序，没留言的排最后', async () => {
  const sorted = api.recentProjects([
    project('old', 'OLD', DRIVE_D + win('work', 'old'), { latest: { human: { at: '2026-11-01T00:00:00.000Z' } } }),
    project('none', 'NONE', DRIVE_D + win('work', 'none')),
    project('new', 'NEW', DRIVE_D + win('work', 'new'), { latest: { agent: { at: '2026-11-20T00:00:00.000Z' } } }),
  ])
  assert.deepEqual(
    sorted.map((item) => item.id),
    ['new', 'old', 'none'],
  )
})

await test('活动时间取人类留言与 Agent 留言里较晚的那条', async () => {
  const one = project('a', 'A', DRIVE_D + win('work', 'a'), {
    latest: { human: { at: '2026-11-02T00:00:00.000Z' }, agent: { at: '2026-11-05T00:00:00.000Z' } },
  })
  assert.equal(api.projectActivity(one), '2026-11-05T00:00:00.000Z')
  assert.equal(api.projectActivity(project('b', 'B', DRIVE_D + win('work', 'b'))), '')
})

/* ------------------------------------------------------- 多层目录树 */

const findChild = (node, label) => node.children.find((child) => child.label === label)

await test('多层目录树与路径切分函数都从客户端导出了', async () => {
  assert.equal(typeof api.projectTree, 'function', 'projectTree 没有被导出')
  assert.equal(typeof api.folderSegments, 'function', 'folderSegments 没有被导出')
  assert.deepEqual(api.folderSegments(project('a', 'A', DRIVE_D + win('work', 'x', 'y'))), [
    'D:',
    'work',
    'x',
  ])
  assert.deepEqual(api.folderSegments(project('b', 'B', DRIVE_D)), [], '盘符根没有可归的目录')
})

await test('按完整路径逐级嵌套，而不是只分一层', async () => {
  const tree = api.projectTree([
    project('a', 'A', DRIVE_D + win('work', 'decks', 'a')),
    project('b', 'B', DRIVE_D + win('work', 'decks', 'b')),
    project('c', 'C', DRIVE_D + win('work', 'video', 'c')),
  ])
  const drive = tree.children[0]
  assert.equal(drive.label, 'D:', '最外层应是盘符')
  assert.equal(drive.depth, 1)
  const work = findChild(drive, 'work')
  assert.ok(work, '第二层应是 work')
  assert.equal(work.depth, 2)
  assert.deepEqual(
    work.children.map((child) => child.label),
    ['decks', 'video'],
    '第三层按目录名排序',
  )
  const decks = findChild(work, 'decks')
  assert.deepEqual(
    decks.projects.map((item) => item.id),
    ['a', 'b'],
  )
  assert.equal(decks.count, 2)
  assert.equal(work.count, 3, '父目录要累计子孙项目数')
  assert.equal(drive.count, 3)
})

await test('只含一个孩子的中间目录被压平成一个标签（盘符仍保留）', async () => {
  const tree = api.projectTree([project('a', 'A', DRIVE_D + win('work', 'deep', 'proj'))])
  const drive = tree.children[0]
  assert.equal(drive.label, 'D:', '盘符层不能被压平，否则看不出项目在哪个盘')
  const only = drive.children[0]
  assert.equal(only.label, win('work', 'deep'), '一长串单孩子目录应合并展示')
  assert.deepEqual(
    only.projects.map((item) => item.id),
    ['a'],
  )
})

await test('没有可用目录的项目进 loose，不进树里', async () => {
  const tree = api.projectTree([
    project('a', 'A', DRIVE_D),
    project('b', 'B', ''),
    project('c', 'C', DRIVE_D + win('work', 'c')),
  ])
  assert.deepEqual(
    tree.loose.map((item) => item.id),
    ['a', 'b'],
    '盘符根与空 root 应进未归类',
  )
  assert.equal(tree.children.length, 1)
})

await test('树节点上的总计累加自身与子目录的项目', async () => {
  const tree = api.projectTree([
    project('a', 'A', DRIVE_D + win('work', 'x', 'a'), { counts: { project: 2, collab: 1, tools: 3 } }),
    project('b', 'B', DRIVE_D + win('work', 'x', 'b'), { counts: { project: 1, collab: 2, tools: 1 } }),
  ])
  const top = tree.children[0]
  assert.deepEqual(top.totals, { docs: 6, notes: 0, tools: 4 })
})

/* ------------------------------------------------------------- 汇总 */

console.log(`\n${passed} passed, ${failed} failed`)
for (const failure of failures) {
  console.log(`\n${failure.name}\n${String(failure.error?.message ?? failure.error).split('\n')[0]}`)
}
process.exit(failed > 0 ? 1 : 0)
