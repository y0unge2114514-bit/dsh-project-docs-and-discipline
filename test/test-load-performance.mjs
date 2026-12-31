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
const originalReadFile = fs.readFile
fs.readFile = async function patchedReadFile(file, ...rest) {
  if (typeof file === 'string' && file.toLowerCase().endsWith('.md')) mdReads += 1
  return originalReadFile.call(this, file, ...rest)
}

const root = path.resolve(`.tmp-project-docs-perf-${process.pid}-${Date.now()}`)
const storeDir = path.join(root, 'store')
await fs.rm(root, { recursive: true, force: true })

try {
  await store.createProject(storeDir, { title: 'Alpha', root: 'C:/work/alpha', summary: 'alpha' })
  await store.createProject(storeDir, { title: 'Beta', root: 'C:/work/beta', summary: 'beta' })
  await store.writeDoc(storeDir, 'alpha', 'project', 'GUIDE.md', '# 使用指南\n\n正文内容\n')
  await store.postMessage(storeDir, 'alpha', 'human', { text: '第一条留言', author: 'human' })
  await store.postMessage(storeDir, 'alpha', 'human', { text: '第二条留言', author: 'human' })
  await store.postMessage(storeDir, 'alpha', 'agent', { text: 'Agent 留言', author: 'lead', kind: 'note' })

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
} finally {
  fs.readFile = originalReadFile
  await fs.rm(root, { recursive: true, force: true })
}

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exit(1)
