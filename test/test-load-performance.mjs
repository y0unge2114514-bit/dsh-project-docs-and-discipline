/**
 * 项目文档加载性能回归测试。
 *
 * 覆盖：
 * 1. state() 统计项目/文档数量时不得读取任何 .md 正文；
 * 2. listProjects() 的 counts / latest 摘要与真实内容一致；
 * 3. projectDetail() 对未变更文档复用元数据缓存，writeDoc 后缓存失效；
 * 4. readDoc() 永远读取磁盘最新内容，不走元数据缓存；
 * 5. 客户端 Markdown 组件对相同文本复用解析结果。
 */
import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { readFile } from 'node:fs/promises'
import * as store from '../lib/store.js'

let passed = 0
let failed = 0
async function test(name, fn) {
  try {
    await fn()
    passed += 1
    console.log(`  ok  ${name}`)
  } catch (error) {
    failed += 1
    console.log(`FAIL  ${name} — ${error instanceof Error ? error.message : String(error)}`)
  }
}

console.log('test-load-performance.mjs')

/* 统计 .md 正文读取次数（store.js 与测试共用同一个 fs.promises 对象）。 */
let mdReads = 0
let jsonReads = 0
const originalReadFile = fs.readFile
fs.readFile = async function patchedReadFile(file, ...rest) {
  if (typeof file === 'string' && file.toLowerCase().endsWith('.md')) mdReads += 1
  if (typeof file === 'string' && file.toLowerCase().endsWith('.json')) jsonReads += 1
  return originalReadFile.call(this, file, ...rest)
}

const root = path.resolve(`.tmp-project-docs-perf-${process.pid}-${Date.now()}`)
const storeDir = path.join(root, 'store')
await fs.rm(root, { recursive: true, force: true })

try {
  const alphaRoot = path.join(root, 'work', 'alpha')
  const betaRoot = path.join(root, 'work', 'beta')
  await store.createProject(storeDir, { title: 'Alpha', root: alphaRoot, summary: 'alpha' })
  await store.createProject(storeDir, { title: 'Beta', root: betaRoot, summary: 'beta' })
  await store.writeDoc(storeDir, 'alpha', 'project', 'GUIDE.md', '# 使用指南\n\n正文内容\n')
  await store.postMessage(storeDir, 'alpha', 'human', { text: '第一条留言', author: 'human' })
  await store.postMessage(storeDir, 'alpha', 'human', { text: '第二条留言', author: 'human' })
  await store.postMessage(storeDir, 'alpha', 'agent', { text: 'Agent 留言', author: 'lead', kind: 'note' })

  await test('目录属性查询并发且不超过八路，单文件消失仍返回其余文档', async () => {
    const db = path.join(root, 'dir-test')
    await store.createProject(db, { title: 'demo', root: path.join(root, 'demo'), seed: false })
    for (let i = 0; i < 12; i++) await store.writeDoc(db, 'demo', 'project', `item${i}.md`, `# ${11 - i}`)
    const stat = fs.stat
    let live = 0, peak = 0
    fs.stat = async (file, ...args) => {
      if (!String(file).endsWith('.md')) return stat(file, ...args)
      peak = Math.max(peak, ++live)
      await new Promise(resolve => setImmediate(resolve))
      live--
      if (String(file).endsWith('item2.md')) throw new Error('gone')
      return stat(file, ...args)
    }
    try {
      const rows = await store.listDocs(db, 'demo', 'project')
      assert.equal(rows.length, 11)
      assert.equal(peak, 8)
      assert.deepEqual(rows, [...rows].sort((a, b) => a.title.localeCompare(b.title, 'zh-Hans-CN')))
    } finally { fs.stat = stat }
  })

  await test('工具库元数据并发读取', async () => {
    const db = path.join(root, 'tool-batch')
    await store.createProject(db, { title: 'demo', root: path.join(root, 'tool-root') })
    for (let i = 0; i < 10; i++) await store.registerTool(db, 'demo', { name: `demo${i}`, summary: '测试', command: 'echo demo' })
    const stat = fs.stat
    let live = 0, peak = 0
    fs.stat = async (...args) => {
      peak = Math.max(peak, ++live)
      try { return await stat(...args) } finally { live-- }
    }
    try {
      await store.listTools(db, 'demo', '')
      assert.equal(peak, 8)
    } finally { fs.stat = stat }
  })

  await test('只读认领并发读取', async () => {
    const db = path.join(root, 'claim-batch')
    await store.createProject(db, { title: 'demo', root: path.join(root, 'claim-root') })
    for (let i = 0; i < 10; i++) await store.claimWork(db, 'demo', { agent: `user${i}`, scope: `scope${i}` })
    const stat = fs.stat
    let live = 0, peak = 0
    fs.stat = async (...args) => {
      peak = Math.max(peak, ++live)
      try { return await stat(...args) } finally { live-- }
    }
    try {
      assert.equal((await store.activeClaims(db, 'demo', { prune: false })).length, 10)
      assert.equal(peak, 8)
    } finally { fs.stat = stat }
  })

  await test('分页不截断跨项目命中总数', async () => {
    const db = path.join(root, 'search-page')
    for (const id of ['alpha', 'beta']) {
      await store.createProject(db, { title: id, root: path.join(root, 'search', id) })
      await store.writeDoc(db, id, 'project', 'MATCH.md', 'unique-search-124')
    }
    const page = await store.searchDocs(db, 'unique-search-124', { limit: 1 })
    assert.equal(page.hits.length, 1)
    assert.equal(page.total, 2)
  })

  await test('批量读取最多八路且按输入顺序返回', async () => {
    let live = 0, peak = 0
    const ids = Array.from({ length: 35 }, (_, i) => i)
    const result = await store.mapBounded(ids, async i => {
      peak = Math.max(peak, ++live)
      await new Promise(resolve => setTimeout(resolve, i % 3))
      live--
      return i
    })
    assert.deepEqual(result, ids)
    assert.equal(peak, 8)
  })

  await test('单项目摘要与全库同形，检索不读取留言或认领目录', async () => {
    const original = fs.readdir
    let reads = 0
    fs.readdir = (...args) => { reads++; return original(...args) }
    try {
      const all = await store.listProjects(storeDir)
      const full = reads
      reads = 0
      assert.deepEqual(await store.projectSummary(storeDir, 'alpha'), all.find(p => p.id === 'alpha'))
      const single = reads
      assert.ok(single > 0 && full === 1 + single * all.length)
      reads = 0
      await store.listTools(storeDir, 'all')
      assert.equal(reads, 1 + all.length)
      console.log(`readdir: full=${full}, single=${single}, tools=${reads}`)
    } finally { fs.readdir = original }
  })

  await test('state() 不读取任何 .md 正文', async () => {
    mdReads = 0
    const snapshot = await store.state(storeDir)
    assert.equal(snapshot.projects.length, 2)
    assert.equal(mdReads, 0, `state() 读取了 ${mdReads} 次 .md 正文`)
  })

  await test('listProjects() 的 counts 与 latest 摘要正确', async () => {
    mdReads = 0
    const snapshot = await store.state(storeDir)
    const alpha = snapshot.projects.find((item) => item.id === 'alpha')
    assert.ok(alpha, '找不到 alpha 项目')
    assert.equal(alpha.counts.project, 2)
    assert.equal(alpha.counts.collab, 1)
    assert.equal(alpha.counts.credential, 0)
    assert.equal(alpha.counts.human, 2)
    assert.equal(alpha.counts.agent, 1)
    assert.equal(alpha.counts.tools, 0)
    assert.ok(alpha.latest.human, '缺少人类最新留言')
    assert.equal(alpha.latest.human.preview, '第二条留言')
    assert.ok(alpha.latest.agent, '缺少 Agent 最新留言')
    assert.equal(alpha.latest.agent.preview, 'Agent 留言')
    assert.equal(mdReads, 0, `state() 读取了 ${mdReads} 次 .md 正文`)
  })

  await test('projectDetail() 第二次调用不重读未变更文档', async () => {
    mdReads = 0
    const first = await store.projectDetail(storeDir, 'alpha')
    assert.ok(first.docs.project.length >= 2)
    assert.ok(mdReads > 0, '首次加载应读取文档正文以计算标题与哈希')
    mdReads = 0
    const second = await store.projectDetail(storeDir, 'alpha')
    assert.equal(mdReads, 0, `第二次 projectDetail() 重读了 ${mdReads} 次 .md 正文`)
    assert.deepEqual(second.docs.project.map((d) => d.name), first.docs.project.map((d) => d.name))
  })

  await test('writeDoc 之后缓存失效并返回新标题与 hash', async () => {
    const before = await store.readDoc(storeDir, 'alpha', 'project', 'GUIDE.md')
    const written = await store.writeDoc(storeDir, 'alpha', 'project', 'GUIDE.md', '# 新指南\n\n更新后的正文\n', before.hash)
    mdReads = 0
    const detail = await store.projectDetail(storeDir, 'alpha')
    const guide = detail.docs.project.find((d) => d.name === 'GUIDE.md')
    assert.ok(guide, '找不到更新后的 GUIDE.md')
    assert.equal(guide.title, '新指南')
    assert.equal(guide.hash, written.hash)
    assert.ok(mdReads > 0, 'writeDoc 后应重新读取变更文档')
  })

  await test('readDoc() 始终读取磁盘最新内容', async () => {
    mdReads = 0
    const doc = await store.readDoc(storeDir, 'alpha', 'project', 'GUIDE.md')
    assert.equal(doc.title, '新指南')
    assert.ok(doc.content.includes('更新后的正文'))
    assert.ok(mdReads > 0, 'readDoc() 不应走元数据缓存')
  })

  await test('客户端 Markdown 对相同文本复用解析结果', async () => {
    const source = await readFile(new URL('../lib/client.js', import.meta.url), 'utf8')
    let spec
    new Function('window', source)({ __ModuleLoader__: { load(options) { spec = options } } })
    const React = {
      createElement(type, props, ...children) {
        const flat = []
        for (const child of children.flat(Infinity)) {
          if (child === null || child === undefined || child === false || child === true) continue
          flat.push(child)
        }
        return { type, props: props ?? {}, children: flat }
      },
      useState(value) { return [value, () => {}] },
      useMemo(factory) { return factory() },
      useCallback(fn) { return fn },
      useEffect() {},
    }
    const plugin = spec.factory((name) => {
      if (name === 'react') return React
      throw new Error(`client.js 请求了未预期的模块：${name}`)
    })
    const api = plugin.__test ?? {}
    assert.equal(typeof api.Markdown, 'function', 'Markdown 未从 __test 导出')
    const text = '# 标题\n\n- 条目一\n- 条目二\n\n段落 **加粗** 与 `代码`\n'
    const first = api.Markdown({ text })
    const second = api.Markdown({ text })
    assert.equal(first, second, '相同文本没有复用解析结果')
    const third = api.Markdown({ text: '# 另一个标题\n\n新正文\n' })
    assert.notEqual(first, third, '文本变化后仍返回旧结果')
    const flat = JSON.stringify(third)
    assert.ok(flat.includes('另一个标题') && flat.includes('新正文'), '新文本内容丢失')
  })

  await test('state() 第二次调用复用 JSON 元数据缓存，不重复读盘', async () => {
    await store.state(storeDir)
    jsonReads = 0
    const snapshot = await store.state(storeDir)
    const alpha = snapshot.projects.find((item) => item.id === 'alpha')
    assert.ok(alpha && alpha.latest.human, 'state() 未返回最新留言摘要')
    assert.equal(jsonReads, 0, `state() 重读了 ${jsonReads} 个 JSON 文件`)
  })

  await test('新留言后 state() 立即反映条数与最新摘要', async () => {
    await store.postMessage(storeDir, 'alpha', 'human', { text: '第三条留言', author: 'human' })
    const snapshot = await store.state(storeDir)
    const alpha = snapshot.projects.find((item) => item.id === 'alpha')
    assert.equal(alpha.counts.human, 3)
    assert.equal(alpha.latest.human.preview, '第三条留言')
  })

  await test('listMessages() 复用未变更留言的解析结果并感知新留言', async () => {
    const first = await store.listMessages(storeDir, 'alpha', 'human', 20)
    assert.equal(first.total, 3)
    jsonReads = 0
    const second = await store.listMessages(storeDir, 'alpha', 'human', 20)
    assert.equal(second.entries[0].text, '第三条留言')
    assert.equal(jsonReads, 0, `listMessages() 重读了 ${jsonReads} 个 JSON 文件`)
    await store.postMessage(storeDir, 'alpha', 'human', { text: '第四条留言', author: 'human' })
    const third = await store.listMessages(storeDir, 'alpha', 'human', 20)
    assert.equal(third.total, 4)
    assert.equal(third.entries[0].text, '第四条留言')
  })

  await test('外部直接改写留言文件后缓存失效', async () => {
    const before = await store.listMessages(storeDir, 'alpha', 'human', 20)
    const newest = before.entries[0]
    const file = path.join(storeDir, 'projects', 'alpha', 'board', 'human', `${newest.id}.json`)
    const raw = JSON.parse(await fs.readFile(file, 'utf8'))
    raw.text = '外部改写后的留言内容，长度也不同'
    await fs.writeFile(file, JSON.stringify(raw, null, 2) + '\n', 'utf8')
    const after = await store.listMessages(storeDir, 'alpha', 'human', 20)
    assert.equal(after.entries[0].text, '外部改写后的留言内容，长度也不同')
  })

  await test('listTools() 复用未变更工具定义并反映更新', async () => {
    await store.registerTool(storeDir, 'alpha', { name: 'demo', summary: '旧用途', command: 'echo demo' })
    const first = await store.listTools(storeDir, 'alpha', '')
    assert.equal(first.find((tool) => tool.name === 'demo').summary, '旧用途')
    jsonReads = 0
    await store.listTools(storeDir, 'alpha', '')
    assert.equal(jsonReads, 0, `listTools() 重读了 ${jsonReads} 个 JSON 文件`)
    await store.registerTool(storeDir, 'alpha', { name: 'demo', summary: '新用途', command: 'echo demo' })
    const third = await store.listTools(storeDir, 'alpha', '')
    assert.equal(third.find((tool) => tool.name === 'demo').summary, '新用途')
  })

  await test('projectDetail() 第二次调用不重读 JSON 元数据', async () => {
    await store.projectDetail(storeDir, 'alpha')
    jsonReads = 0
    const detail = await store.projectDetail(storeDir, 'alpha')
    assert.equal(jsonReads, 0, `projectDetail() 重读了 ${jsonReads} 个 JSON 文件`)
    assert.equal(detail.boards.human.total, 4)
    assert.ok(detail.tools.some((tool) => tool.name === 'demo'))
    assert.ok(detail.docs.project.some((doc) => doc.name === 'GUIDE.md'))
  })

  await test('认领文件写入与释放后 state() 立即反映', async () => {
    await store.state(storeDir)
    const claim = await store.claimWork(storeDir, 'alpha', { agent: 'tester', scope: 'cache test' })
    let snapshot = await store.state(storeDir)
    let alpha = snapshot.projects.find((item) => item.id === 'alpha')
    assert.equal(alpha.claims.length, 1)
    await store.state(storeDir)
    jsonReads = 0
    snapshot = await store.state(storeDir)
    alpha = snapshot.projects.find((item) => item.id === 'alpha')
    assert.equal(alpha.claims.length, 1)
    assert.equal(jsonReads, 0, `claims 复用了缓存但仍重读 ${jsonReads} 个 JSON 文件`)
    await store.releaseClaim(storeDir, 'alpha', { agent: 'tester', claim_id: claim.id })
    snapshot = await store.state(storeDir)
    alpha = snapshot.projects.find((item) => item.id === 'alpha')
    assert.equal(alpha.claims.length, 0)
  })
} finally {
  fs.readFile = originalReadFile
  await fs.rm(root, { recursive: true, force: true })
}

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exit(1)
