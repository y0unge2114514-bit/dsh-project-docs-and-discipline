/**
 * 门禁卡管理页面（GateCardsTab）组件测试。
 *
 * 不启动浏览器：用一个带真实依赖比较与 pending effect 的 React 替身，
 * 把组件渲染成对象树并执行异步加载、点击、表单提交等真实状态迁移。
 * 重点验证人类能新增/启停/编辑/删除，且每个操作走的都是人类专属路由。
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

console.log('test-gate-cards-client.mjs')

const source = await readFile(new URL('../lib/client.js', import.meta.url), 'utf8')
const t = (key, vars) => (vars === undefined ? key : `${key}:${JSON.stringify(vars)}`)

/* ------------------------------------------------------------ 渲染替身 */

function sameDeps(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b)) return false
  if (a.length !== b.length) return false
  for (let index = 0; index < a.length; index += 1) {
    if (!Object.is(a[index], b[index])) return false
  }
  return true
}

function createRuntime() {
  const slots = []
  let cursor = 0
  let dirty = false
  let pending = []
  let view = null
  let component = null
  let props = null

  const React = {
    createElement(type, ownProps, ...children) {
      const flat = []
      for (const child of children.flat(Infinity)) {
        if (child === null || child === undefined || child === false || child === true) continue
        flat.push(child)
      }
      return { type, props: ownProps ?? {}, children: flat }
    },
    useState(initial) {
      const index = cursor
      cursor += 1
      if (!(index in slots)) slots[index] = typeof initial === 'function' ? initial() : initial
      return [
        slots[index],
        (next) => {
          const value = typeof next === 'function' ? next(slots[index]) : next
          if (!Object.is(value, slots[index])) {
            slots[index] = value
            dirty = true
          }
        },
      ]
    },
    useCallback(fn, deps) {
      const index = cursor
      cursor += 1
      const previous = slots[index]
      if (previous === undefined || !sameDeps(previous.deps, deps)) {
        const slot = { deps, fn, wrapper: (...args) => slot.fn(...args) }
        slots[index] = slot
      }
      return slots[index].wrapper
    },
    useEffect(fn, deps) {
      const index = cursor
      cursor += 1
      const previous = slots[index]
      if (previous === undefined || !sameDeps(previous.deps, deps)) {
        slots[index] = { deps }
        pending.push(fn)
      }
    },
  }

  function render() {
    cursor = 0
    view = component(props)
    return view
  }

  /** 排空已经 resolve 的 promise 和由此触发的重渲染，直到树稳定。 */
  async function settle(maxTurns = 80) {
    for (let turn = 0; turn < maxTurns; turn += 1) {
      await new Promise((resolve) => setImmediate(resolve))
      if (dirty) {
        dirty = false
        render()
        continue
      }
      if (pending.length > 0) {
        const jobs = pending
        pending = []
        for (const job of jobs) job()
        continue
      }
      return view
    }
    throw new Error('组件状态在有限步内没有稳定')
  }

  return {
    React,
    mount(nextComponent, nextProps) {
      component = nextComponent
      props = nextProps
      render()
    },
    get view() {
      return view
    },
    settle,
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
  return collect(node, (element) => String(element.props.className ?? '').split(/\s+/).includes(className))
}

function buttonByText(node, text) {
  return collect(node, (element) => element.type === 'button' && String(textOf(element)).trim() === text)[0]
}

/* --------------------------------------------------------------- 载入 */

let spec
const originalWindow = globalThis.window
const originalFetch = globalThis.fetch
let activeHandler = null
globalThis.window = {
  __ModuleLoader__: {
    load(options) {
      spec = options
    },
  },
  location: { origin: 'http://localhost:2557' },
  setTimeout,
  clearTimeout,
  confirm: () => true,
}
globalThis.fetch = (...args) => activeHandler(...args)
new Function('window', source)(globalThis.window)

const helpers = spec.factory((name) => {
  if (name === 'react') return {}
  throw new Error(`client.js 请求了未预期的模块：${name}`)
}).__test

function respond(body, status = 200) {
  return { ok: status >= 200 && status < 300, status, async json() { return body } }
}

const baseCard = {
  id: 'deploy-check',
  title: '部署前先跑测试',
  check: 'command-regex',
  pattern: '^deploy',
  flags: 'i',
  message: '先用 npm test 验证再部署。',
  enabled: false,
  sourceRefs: ['WORKLOG.md'],
  updatedAt: '2026-12-28T12:00:00.000Z',
}

function makeTab({ cards = [baseCard], confirmResult = true } = {}) {
  let state = cards.map((card) => ({ ...card }))
  const requests = []
  let confirms = 0
  globalThis.window.confirm = () => {
    confirms += 1
    return confirmResult
  }
  activeHandler = async (url, init = {}) => {
    requests.push({ url: String(url), init })
    const parsed = new URL(String(url))
    if (parsed.pathname === '/project-docs/api/gate-cards') {
      return respond({ ok: true, project: 'demo', cards: state.map((card) => ({ ...card })) })
    }
    if (parsed.pathname === '/project-docs/api/gate-card' && init.method === 'POST') {
      const body = JSON.parse(init.body)
      const existing = state.find((card) => card.id === body.gate_id)
      const next = {
        id: body.gate_id,
        title: body.gate_title,
        check: body.gate_check,
        pattern: body.gate_pattern,
        flags: body.gate_flags,
        message: body.gate_message,
        enabled: body.gate_enabled === true,
        sourceRefs: body.gate_source_refs ?? [],
        updatedAt: '2026-12-28T13:00:00.000Z',
      }
      if (existing === undefined) state.push(next)
      else Object.assign(existing, next)
      return respond({ ok: true, project: 'demo', card: next })
    }
    if (parsed.pathname === '/project-docs/api/gate-card-remove' && init.method === 'POST') {
      const body = JSON.parse(init.body)
      const before = state.length
      state = state.filter((card) => card.id !== body.gate_id)
      return respond({ ok: true, project: 'demo', removed: state.length !== before })
    }
    throw new Error(`未预期的请求：${parsed.pathname}`)
  }
  const runtime = createRuntime()
  const plugin = spec.factory((name) => {
    if (name === 'react') return runtime.React
    throw new Error(`client.js 请求了未预期的模块：${name}`)
  })
  runtime.mount(plugin.__test.GateCardsTab, { t, projectId: 'demo', onChanged: null })
  return {
    runtime,
    requests,
    state: () => state,
    confirms: () => confirms,
    async load() {
      await runtime.settle()
      assert.ok(runtime.view !== null, '组件没有渲染')
    },
  }
}

/* --------------------------------------------------------------- 用例 */

await test('版本命名卡载荷不携带正则，并保留来源', async () => {
  const payload = helpers.gateCardPayload('demo', {
    id: ' v1 ',
    title: ' 版本命名规范 ',
    check: 'version-naming',
    pattern: '^unused$',
    flags: 'i',
    message: ' 版本必须带日期 ',
    enabled: true,
    sourceRefs: ['docs/RELEASE.md'],
  })
  assert.deepEqual(payload, {
    project: 'demo',
    gate_id: 'v1',
    gate_title: '版本命名规范',
    gate_check: 'version-naming',
    gate_pattern: '',
    gate_flags: '',
    gate_message: '版本必须带日期',
    gate_enabled: true,
    gate_source_refs: ['docs/RELEASE.md'],
  })
  assert.equal(helpers.gateCardRuleLabel(t, { check: 'version-naming' }), 'gatecards.check.version-naming')
  assert.equal(
    helpers.gateCardRuleLabel(t, { check: 'command-regex', pattern: '^deploy', flags: 'i' }),
    'gatecards.check.command-regex · /^deploy/i',
  )
})

await test('列表加载：展示卡片、停用状态与人类操作按钮', async () => {
  const tab = makeTab()
  await tab.load()
  assert.equal(tab.requests.length, 1)
  assert.match(tab.requests[0].url, /\/project-docs\/api\/gate-cards\?id=demo$/)
  const cards = byClass(tab.runtime.view, 'pd-gate-card')
  assert.equal(cards.length, 1)
  assert.equal(cards[0].props['data-enabled'], 'false')
  const text = textOf(tab.runtime.view)
  assert.ok(text.includes('部署前先跑测试'))
  assert.ok(text.includes('deploy-check'))
  assert.ok(text.includes('gatecards.disabled'))
  assert.ok(text.includes('gatecards.check.command-regex · /^deploy/i'))
  assert.ok(buttonByText(tab.runtime.view, 'gatecards.enable'), '没有启用按钮')
  assert.ok(buttonByText(tab.runtime.view, 'gatecards.edit'), '没有编辑按钮')
  assert.ok(buttonByText(tab.runtime.view, 'gatecards.delete'), '没有删除按钮')
})

await test('点击启用：POST 人类路由并重新加载，状态变为已启用', async () => {
  const tab = makeTab()
  await tab.load()
  buttonByText(tab.runtime.view, 'gatecards.enable').props.onClick()
  await tab.runtime.settle()
  assert.equal(tab.state()[0].enabled, true)
  const post = tab.requests.find((request) => request.url.endsWith('/gate-card'))
  assert.ok(post, '没有发出保存请求')
  assert.equal(post.init.headers['x-project-docs'], '1')
  const body = JSON.parse(post.init.body)
  assert.equal(body.gate_id, 'deploy-check')
  assert.equal(body.gate_enabled, true)
  assert.equal(body.gate_pattern, '^deploy')
  assert.equal(body.gate_flags, 'i')
  assert.equal(body.gate_source_refs[0], 'WORKLOG.md')
  assert.equal(byClass(tab.runtime.view, 'pd-gate-card')[0].props['data-enabled'], 'true')
  assert.ok(textOf(tab.runtime.view).includes('gatecards.enabled'))
  assert.ok(buttonByText(tab.runtime.view, 'gatecards.disable'), '启用后应出现停用按钮')
})

await test('新建门禁卡：填写表单并保存后出现在列表', async () => {
  const tab = makeTab({ cards: [] })
  await tab.load()
  assert.ok(textOf(tab.runtime.view).includes('gatecards.empty'))
  buttonByText(tab.runtime.view, 'gatecards.add').props.onClick()
  await tab.runtime.settle()
  let view = tab.runtime.view
  assert.ok(textOf(view).includes('gatecards.newTitle'))
  const inputByPlaceholder = (placeholder) =>
    collect(view, (element) => element.type === 'input' && element.props.placeholder === placeholder)[0]

  inputByPlaceholder('deploy-check').props.onChange({ target: { value: 'tests-pass' } })
  inputByPlaceholder('gatecards.titlePh').props.onChange({ target: { value: '先过测试再继续' } })
  inputByPlaceholder('^git\\s+push').props.onChange({ target: { value: 'git\\s+push' } })
  inputByPlaceholder('i').props.onChange({ target: { value: 'i' } })
  collect(view, (element) => element.type === 'textarea')[0].props.onChange({ target: { value: '先跑 npm test，再推送。' } })
  collect(view, (element) => element.type === 'input' && element.props.type === 'checkbox')[0].props.onChange({ target: { checked: true } })
  await tab.runtime.settle()
  view = tab.runtime.view
  buttonByText(view, 'gatecards.save').props.onClick()
  await tab.runtime.settle()

  const post = tab.requests.find((request) => request.url.endsWith('/gate-card'))
  assert.ok(post, '没有发出保存请求')
  const body = JSON.parse(post.init.body)
  assert.equal(body.project, 'demo')
  assert.equal(body.gate_id, 'tests-pass')
  assert.equal(body.gate_title, '先过测试再继续')
  assert.equal(body.gate_check, 'command-regex')
  assert.equal(body.gate_pattern, 'git\\s+push')
  assert.equal(body.gate_flags, 'i')
  assert.equal(body.gate_message, '先跑 npm test，再推送。')
  assert.equal(body.gate_enabled, true)
  assert.deepEqual(body.gate_source_refs, [])
  view = tab.runtime.view
  assert.equal(byClass(view, 'pd-gate-card').length, 1)
  assert.ok(textOf(view).includes('先过测试再继续'))
  assert.ok(textOf(view).includes('tests-pass'))
})

await test('编辑版本命名卡：隐藏正则输入框并提示使用命名规范', async () => {
  const namingCard = {
    ...baseCard,
    id: 'release-name',
    title: '版本命名规范',
    check: 'version-naming',
    pattern: '',
    flags: '',
    message: '按 CalVer 命名。',
    enabled: true,
  }
  const tab = makeTab({ cards: [namingCard] })
  await tab.load()
  buttonByText(tab.runtime.view, 'gatecards.edit').props.onClick()
  await tab.runtime.settle()
  const view = tab.runtime.view
  assert.ok(textOf(view).includes('gatecards.editTitle'))
  assert.ok(textOf(view).includes('gatecards.versionNamingHint'))
  assert.equal(collect(view, (element) => element.type === 'input' && element.props.placeholder === '^git\\s+push').length, 0)
  assert.equal(collect(view, (element) => element.type === 'input' && element.props.placeholder === 'i').length, 0)
  const idInput = collect(view, (element) => element.type === 'input' && element.props.value === 'release-name')[0]
  assert.equal(idInput.props.disabled, true, '编辑时 id 应锁定，防止改到另一张卡')
})

await test('删除：取消确认不发请求，确认后才 POST 人类删除路由', async () => {
  const cancelled = makeTab({ confirmResult: false })
  await cancelled.load()
  buttonByText(cancelled.runtime.view, 'gatecards.delete').props.onClick()
  await cancelled.runtime.settle()
  assert.equal(cancelled.confirms(), 1)
  assert.equal(cancelled.requests.some((request) => request.url.endsWith('/gate-card-remove')), false)
  assert.equal(cancelled.state().length, 1)

  const confirmed = makeTab({ confirmResult: true })
  await confirmed.load()
  buttonByText(confirmed.runtime.view, 'gatecards.delete').props.onClick()
  await confirmed.runtime.settle()
  assert.equal(confirmed.confirms(), 1)
  const post = confirmed.requests.find((request) => request.url.endsWith('/gate-card-remove'))
  assert.ok(post, '确认后没有发删除请求')
  assert.deepEqual(JSON.parse(post.init.body), { project: 'demo', gate_id: 'deploy-check' })
  assert.equal(confirmed.state().length, 0)
  assert.ok(textOf(confirmed.runtime.view).includes('gatecards.empty'))
})

await test('侧栏不再挂「门禁卡」标签，改为注册会话顶部项目视图', async () => {
  assert.doesNotMatch(source, /\['gatecards', t\('tab\.gatecards'\), null\]/)
  assert.doesNotMatch(source, /tab === 'gatecards'/)
  assert.match(source, /ctx\.slots\.inject\('conversation\.view'/)
  assert.match(source, /label: \(\) => t\('view\.project'\)/)
  assert.match(source, /function SessionProjectView\(\{ t, sessionId \}\)/)
})

globalThis.fetch = originalFetch
if (originalWindow === undefined) delete globalThis.window
else globalThis.window = originalWindow

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) {
  for (const failure of failures) {
    console.error(`\n--- ${failure.name} ---`)
    console.error(failure.error)
  }
  process.exitCode = 1
}
