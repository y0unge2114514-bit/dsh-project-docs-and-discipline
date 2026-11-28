/**
 * 文档树（DocTreeTab）组件测试。
 *
 * 这里不启动浏览器，也不假装有 DOM：用一个只实现组件里真正用到的那几个 hook
 * 的 React 替身，直接把组件函数渲染成普通对象树，「点一下再渲染一次」就是一次
 * 真实的状态迁移。它验证的是这个视图会不会崩、三种看法是否真的切换、折叠与搜索
 * 是否真的过滤 —— 比在源码里搜字符串有意义得多。每个用例都用全新实例，避免上
 * 一个用例留下的折叠/搜索状态污染下一个（那是上一版用例失败的真实原因：折叠与
 * 搜索状态被后续用例继承）。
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

console.log('test-doc-tree.mjs')

const source = await readFile(new URL('../lib/client.js', import.meta.url), 'utf8')

/* ------------------------------------------------------- 渲染替身 */

function createRuntime() {
  const slots = []
  let cursor = 0
  const React = {
    createElement(type, props, ...children) {
      const flat = []
      for (const child of children.flat()) {
        if (child === null || child === undefined || child === false || child === true) continue
        flat.push(child)
      }
      return { type, props: props ?? {}, children: flat }
    },
    useState(initial) {
      const index = cursor
      cursor += 1
      if (!(index in slots)) slots[index] = typeof initial === 'function' ? initial() : initial
      return [
        slots[index],
        (next) => {
          slots[index] = typeof next === 'function' ? next(slots[index]) : next
        },
      ]
    },
    useMemo(factory) {
      cursor += 1
      return factory()
    },
    useCallback(fn) {
      cursor += 1
      return fn
    },
    useEffect() {
      cursor += 1
    },
  }
  return {
    React,
    render(component, props) {
      cursor = 0
      return component(props)
    },
  }
}

function walk(node, visit) {
  if (node === null || node === undefined || typeof node !== 'object') return
  visit(node)
  for (const child of node.children ?? []) walk(child, visit)
}

function collect(node, predicate) {
  const hits = []
  walk(node, (element) => {
    if (predicate(element)) hits.push(element)
  })
  return hits
}

function textOf(node) {
  if (typeof node === 'string') return node
  if (node === null || node === undefined || typeof node !== 'object') return ''
  return (node.children ?? []).map(textOf).join(' ')
}

function byClass(node, className) {
  // 精确到 class token：`pd-tree-leaf` 不能顺手把 `pd-tree-leaf-name` 也算进来。
  return collect(node, (element) => String(element.props.className ?? '').split(/\s+/).includes(className))
}

function buttonByText(node, text) {
  return collect(node, (element) => element.type === 'button' && String(textOf(element)).trim() === text)[0]
}

/* ------------------------------------------------------------- 载入 */

let spec
new Function('window', source)({
  __ModuleLoader__: {
    load(options) {
      spec = options
    },
  },
})

const t = (key) => key

const groups = [
  {
    kind: 'project',
    docs: [
      { name: 'PROJECT.md', title: '项目说明', hash: 'h1', updatedAt: '2026-11-27T10:00:00.000Z' },
      { name: 'DEPLOY.md', title: '部署说明', hash: 'h2', updatedAt: '2026-11-26T09:00:00.000Z' },
    ],
  },
  {
    kind: 'collab',
    docs: [{ name: 'WORKLOG.md', title: '工作日志', hash: 'h3', updatedAt: '2026-11-25T08:00:00.000Z' }],
  },
]

const baseProps = { t, projectId: 'demo', groups }

/** 每次返回一个全新组件实例（状态干净），render() 相当于重新渲染一次。 */
function makeTree() {
  const runtime = createRuntime()
  const plugin = spec.factory((name) => {
    if (name === 'react') return runtime.React
    throw new Error(`client.js 请求了未预期的模块：${name}`)
  })
  const component = plugin.__test?.DocTreeTab
  return { component, render: (props = baseProps) => runtime.render(component, props) }
}

/* ------------------------------------------------------------- 用例 */

await test('组件可被导出并在默认视图下渲染', async () => {
  const tree = makeTree()
  assert.equal(typeof tree.component, 'function', 'DocTreeTab 没有被导出')
  const view = tree.render()
  assert.ok(String(view.props.className).split(/\s+/).includes('pd-tree-pane'), '根容器不是 pd-tree-pane')
})

await test('文件夹视图：两个分组各有标题与数量', async () => {
  const tree = makeTree()
  const view = tree.render()
  const heads = byClass(view, 'pd-tree-folder-head')
  assert.equal(heads.length, 2, `分组数量应为 2，实际 ${heads.length}`)
  const text = textOf(view)
  assert.ok(text.includes('group.project'), '缺少项目文档分组标题')
  assert.ok(text.includes('group.collab'), '缺少合作文档分组标题')
  const counts = byClass(view, 'pd-tree-count').map((element) => textOf(element).trim())
  assert.deepEqual(counts, ['2', '1'], `分组数量显示不对：${counts.join('/')}`)
})

await test('文件夹视图：每份文档都作为一行出现', async () => {
  const tree = makeTree()
  const view = tree.render()
  const leaves = byClass(view, 'pd-tree-leaf')
  assert.equal(leaves.length, 3, `文档行数量应为 3，实际 ${leaves.length}`)
  const text = textOf(view)
  for (const title of ['项目说明', '部署说明', '工作日志']) assert.ok(text.includes(title), `缺少文档 ${title}`)
})

await test('点「卡片」真的切到卡片网格', async () => {
  const tree = makeTree()
  const first = tree.render()
  const button = buttonByText(first, 'tree.mode.grid')
  assert.ok(button, '找不到「卡片」按钮')
  button.props.onClick()

  const second = tree.render()
  const cards = byClass(second, 'pd-tree-card')
  assert.equal(cards.length, 3, `卡片数量应为 3，实际 ${cards.length}`)
  assert.equal(byClass(second, 'pd-tree-leaf').length, 0, '切到卡片视图后不应再有文件夹行')
})

await test('点「按时间」真的按更新时间倒序分组', async () => {
  const tree = makeTree()
  buttonByText(tree.render(), 'tree.mode.recent').props.onClick()

  const second = tree.render()
  const days = byClass(second, 'pd-tree-day-head').map((element) => textOf(element).trim())
  assert.deepEqual(days, ['2026-11-27', '2026-11-26', '2026-11-25'], `日期分组不对：${days.join(',')}`)
  const leaves = byClass(second, 'pd-tree-leaf')
  assert.equal(leaves.length, 3, `按时间视图也要列出全部 3 份，实际 ${leaves.length}`)
  assert.ok(textOf(leaves[0]).includes('项目说明'), '最新的一份应排在最前')
})

await test('折叠分组后该组文档不再出现', async () => {
  const tree = makeTree()
  const projectHead = byClass(tree.render(), 'pd-tree-folder-head')[0]
  projectHead.props.onClick()

  const collapsed = tree.render()
  const leaves = byClass(collapsed, 'pd-tree-leaf')
  assert.equal(leaves.length, 1, `折叠一组后应只剩 1 行，实际 ${leaves.length}`)
  assert.ok(textOf(collapsed).includes('工作日志'), '折叠掉的应是项目文档组')
})

await test('搜索框按标题过滤', async () => {
  const tree = makeTree()
  byClass(tree.render(), 'pd-tree-search')[0].props.onChange({ target: { value: '部署' } })

  const second = tree.render()
  const leaves = byClass(second, 'pd-tree-leaf')
  assert.equal(leaves.length, 1, `搜索「部署」应只剩 1 行，实际 ${leaves.length}`)
  assert.ok(textOf(second).includes('部署说明'))
})

await test('没有匹配时给出空态而不是空白', async () => {
  const tree = makeTree()
  byClass(tree.render(), 'pd-tree-search')[0].props.onChange({ target: { value: '不存在的文档' } })

  const second = tree.render()
  assert.equal(byClass(second, 'pd-tree-leaf').length, 0)
  assert.ok(textOf(second).includes('tree.noMatch'), '缺少「没有匹配的文档」提示')
})

await test('未选中文档时右侧是提示，不是空白', async () => {
  const tree = makeTree()
  const view = tree.render()
  const preview = byClass(view, 'pd-tree-preview')[0]
  assert.ok(preview, '缺少预览区')
  const text = textOf(preview)
  assert.ok(text.includes('tree.pick'), '缺少「在左侧选一份文档」提示')
  assert.ok(text.includes('tree.pick.hint'), '缺少只读说明')
})

/* ------------------------------------------- 文档页自带的视图切换 */

/** DocTab 也需要一个干净实例；它比 DocTreeTab 多几个 state，替身照样够用。 */
function makeDocTab() {
  const runtime = createRuntime()
  const plugin = spec.factory((name) => {
    if (name === 'react') return runtime.React
    throw new Error(`client.js 请求了未预期的模块：${name}`)
  })
  const component = plugin.__test?.DocTab
  return { component, render: (props = baseProps) => runtime.render(component, props) }
}

await test('文档页左栏有三个视图切换按钮', async () => {
  const tab = makeDocTab()
  const view = tab.render()
  const buttons = byClass(view, 'pd-doclist-views')[0]
  assert.ok(buttons, '左栏头部没有 pd-doclist-views 这一排切换按钮')
  const labels = buttons.children.map((child) => textOf(child).trim())
  assert.deepEqual(labels, ['docs.view.list', 'docs.view.card', 'docs.view.day'], `切换按钮不对：${labels.join(',')}`)
})

await test('默认是列表，点「卡片」后换成一格格的卡片', async () => {
  const tab = makeDocTab()
  const first = tab.render()
  assert.equal(byClass(first, 'pd-docitem').length, 3, '默认列表应列出全部 3 份文档')
  assert.equal(byClass(first, 'pd-tree-card').length, 0, '默认不该出现卡片')

  buttonByText(first, 'docs.view.card').props.onClick()
  const second = tab.render()
  assert.equal(byClass(second, 'pd-tree-card').length, 3, `切到卡片应渲染 3 张，实际 ${byClass(second, 'pd-tree-card').length}`)
  assert.equal(byClass(second, 'pd-docitem').length, 0, '卡片视图不该再渲染列表行')
  assert.ok(textOf(second).includes('项目说明'), '卡片里也要有标题')
})

await test('点「按天」后按日期分组倒序', async () => {
  const tab = makeDocTab()
  buttonByText(tab.render(), 'docs.view.day').props.onClick()

  const second = tab.render()
  const days = byClass(second, 'pd-tree-day-head').map((element) => textOf(element).trim())
  assert.deepEqual(days, ['2026-11-27', '2026-11-26', '2026-11-25'], `日期分组不对：${days.join(',')}`)
  assert.equal(byClass(second, 'pd-tree-leaf').length, 3, '按天视图也要列出全部 3 份')
})

await test('切换按钮自身标出当前选中的是哪一个', async () => {
  const tab = makeDocTab()
  buttonByText(tab.render(), 'docs.view.day').props.onClick()

  const second = tab.render()
  const active = byClass(second, 'pd-doclist-views')[0].children.filter(
    (child) => child.props['data-active'] === 'true',
  )
  assert.equal(active.length, 1, `同一时刻只该有一个按钮处于选中态，实际 ${active.length}`)
  assert.equal(textOf(active[0]).trim(), 'docs.view.day', '选中的应是「按天」')
})

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) {
  for (const failure of failures) {
    console.error(`\n--- ${failure.name} ---`)
    console.error(failure.error)
  }
  process.exitCode = 1
}
