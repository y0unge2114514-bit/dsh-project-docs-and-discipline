/**
 * 文档章节拆分测试。
 *
 * 背景：多个独立项目被写进了同一个项目的文档里（例如《键语之间》短视频的全部
 * 记录躺在「数学教学 HTML 课件」项目的 COLLAB.md 与 WORKLOG.md 里）。要拆就得
 * 按二级标题切段，切得准才不会把别人的正文一起搬走，也不会把代码块里的 `##`
 * 当成标题。
 *
 * 这里测的是纯逻辑：分段（含代码围栏识别）、按标题选段、原地替换为指针、合并到
 * 目标文档、以及「同一份文本跑两次结果不变」的幂等性 —— 幂等最关键，拆分工具
 * 一旦不幂等，重跑就会把正文复制两遍。
 */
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
  }
}

console.log('test-split-sections.mjs')

const mod = await import('../lib/split-sections.js')

const SAMPLE = [
  '# 标题',
  '',
  '导言段落。',
  '',
  '## 2026-10-20 · 数学课件视觉改版',
  '',
  '课件正文。',
  '',
  '## 2026-10-21 · 电子书调研 C 线',
  '',
  '调研正文。',
  '',
  '## 2026-11-12 · 《键语之间》制作说明',
  '',
  '视频正文。',
  '',
  '```bash',
  '## 这不是标题，是脚本里的注释',
  'ffmpeg -i in.mp4 out.mp4',
  '```',
  '',
  '## 2026-11-13 · 又一个课件笔记',
  '',
  '更多课件正文。',
  '',
].join('\n')

/* ------------------------------------------------------------- 分段 */

await test('按二级标题分段，导言单独保留', async () => {
  const parsed = mod.parseSections(SAMPLE)
  assert.equal(parsed.preamble.length, 1)
  assert.match(parsed.preamble[0], /导言段落/)
  assert.equal(parsed.sections.length, 4, `应分出 4 段，实际 ${parsed.sections.length}`)
  assert.match(parsed.sections[0].heading, /数学课件视觉改版/)
})

await test('代码围栏里的 ## 不算标题', async () => {
  const parsed = mod.parseSections(SAMPLE)
  assert.ok(
    !parsed.sections.some((section) => section.heading.includes('这不是标题')),
    '代码块里的 ## 被误当成标题，会把围栏切断',
  )
  const video = parsed.sections.find((section) => section.heading.includes('键语之间'))
  assert.match(video.body, /ffmpeg -i in\.mp4/, '视频段落应包含代码块正文')
})

await test('每段正文不包含下一个标题', async () => {
  const parsed = mod.parseSections(SAMPLE)
  const ebook = parsed.sections.find((section) => section.heading.includes('电子书调研'))
  assert.ok(ebook.body.includes('调研正文'))
  assert.ok(!ebook.body.includes('视频正文'), '电子书段落把下一段正文也吃进去了')
})

/* ----------------------------------------------------------- 选段与替换 */

await test('按标题正则选段', async () => {
  const parsed = mod.parseSections(SAMPLE)
  const picked = mod.selectSections(parsed.sections, [/键语之间/])
  assert.equal(picked.length, 1)
  assert.match(picked[0].heading, /键语之间/)
})

await test('多条正则可以命中多段，顺序保持原文顺序', async () => {
  const parsed = mod.parseSections(SAMPLE)
  const picked = mod.selectSections(parsed.sections, [/键语之间/, /电子书调研/])
  assert.equal(picked.length, 2)
  assert.ok(picked[0].heading.includes('电子书调研'))
  assert.ok(picked[1].heading.includes('键语之间'))
})

await test('选段结果可以直接还原成 markdown', async () => {
  const parsed = mod.parseSections(SAMPLE)
  const picked = mod.selectSections(parsed.sections, [/键语之间/])
  const text = mod.renderSections(picked)
  assert.match(text, /^## 2026-11-12 · 《键语之间》制作说明/)
  assert.match(text, /ffmpeg -i in\.mp4/)
})

await test('原地替换为指针，正文不再留在原文件', async () => {
  const parsed = mod.parseSections(SAMPLE)
  const picked = mod.selectSections(parsed.sections, [/键语之间/])
  const next = mod.replaceWithPointers(SAMPLE, parsed, picked, (section) => `## 已移出：${section.heading.replace(/^##\s*/, '')}`)
  assert.ok(!next.includes('视频正文'), '被搬走的正文仍留在原文件')
  assert.match(next, /## 已移出：2026-11-12 · 《键语之间》制作说明/)
  assert.ok(next.includes('课件正文'), '不该动的段落被删掉了')
  assert.ok(next.includes('更多课件正文'))
})

await test('幂等：同一份文本连拆两次，结果一致', async () => {
  const parsed = mod.parseSections(SAMPLE)
  const picked = mod.selectSections(parsed.sections, [/键语之间/])
  const pointer = (section) => `## 已移出：${section.heading.replace(/^##\s*/, '')}`
  const once = mod.replaceWithPointers(SAMPLE, parsed, picked, pointer)
  const twice = mod.replaceWithPointers(once, mod.parseSections(once), mod.selectSections(mod.parseSections(once).sections, [/键语之间/]), pointer)
  assert.equal(twice, once, '不幂等：重跑会继续改文件')
})

await test('第二次运行时已经找不到可搬的段落（正文已走、指针不含关键词正文）', async () => {
  const parsed = mod.parseSections(SAMPLE)
  const picked = mod.selectSections(parsed.sections, [/视频正文/])
  assert.equal(picked.length, 0, '正文关键词不该命中标题')
  const moved = mod.replaceWithPointers(SAMPLE, parsed, mod.selectSections(parsed.sections, [/键语之间/]), () => '## 已移出')
  const again = mod.selectSections(mod.parseSections(moved).sections, [/键语之间/])
  assert.equal(again.length, 0, '指针里还带着关键词，会被反复搬')
})

await test('指针标题沿用原标题也不算待搬段落（指针正文带标记即可）', async () => {
  // 真实场景：指针保留了原标题（`## 2026-11-12 · 《键语之间》…`），只在正文写
  // 「本节已移出到项目 …」。如果只按标题排除指针，重跑会把指针本身再搬一次，
  // 目标文档里就会多出一条孤零零的指针。
  const withPointer = [
    '# T',
    '',
    '## 2026-11-12 · 《键语之间》制作说明',
    '',
    '本节已移出到项目 `keyu-zhijian`（《键语之间》短视频），原文见该项目的 collab/COLLAB.md。',
    '',
    '## 2026-11-13 · 数学课件',
    '',
    '课件正文。',
    '',
  ].join('\n')
  const parsed = mod.parseSections(withPointer)
  const picked = mod.selectSections(parsed.sections, [/键语之间/])
  assert.equal(picked.length, 0, '把指针又当成待搬段落了，重跑会重复搬运')
})

/* ------------------------------------------------------------- 合并 */

await test('合并到目标文档时保留双方内容并加来源标注', async () => {
  const parsed = mod.parseSections(SAMPLE)
  const picked = mod.selectSections(parsed.sections, [/键语之间/])
  const merged = mod.mergeSections('# 目标文档\n\n已有内容。\n', picked, {
    from: 'teaching-area',
    doc: 'collab/COLLAB.md',
  })
  assert.match(merged, /已有内容/)
  assert.match(merged, /《键语之间》制作说明/)
  assert.match(merged, /来自项目 teaching-area 的 collab\/COLLAB\.md/)
})

await test('空目标文档也能合并（不留多余空行）', async () => {
  const parsed = mod.parseSections(SAMPLE)
  const merged = mod.mergeSections('', mod.selectSections(parsed.sections, [/键语之间/]), { from: 'x', doc: 'd' })
  assert.ok(!merged.startsWith('\n\n\n'), '开头堆了多余空行')
  assert.match(merged, /《键语之间》制作说明/)
})

await test('统计信息能报出搬了多少行多少字', async () => {
  const parsed = mod.parseSections(SAMPLE)
  const picked = mod.selectSections(parsed.sections, [/键语之间/, /电子书调研/])
  const stats = mod.summarize(picked)
  assert.equal(stats.sections, 2)
  assert.ok(stats.lines > 4, `行数统计不对：${stats.lines}`)
  assert.ok(stats.chars > 20, `字数统计不对：${stats.chars}`)
})

await test('没有命中任何段落时是空操作', async () => {
  const parsed = mod.parseSections(SAMPLE)
  const picked = mod.selectSections(parsed.sections, [/不存在的关键词/])
  assert.equal(picked.length, 0)
  const next = mod.replaceWithPointers(SAMPLE, parsed, picked, () => '## 不该出现')
  assert.equal(next, SAMPLE)
})

/* ------------------------------------------------------------- 汇总 */

console.log(`\n${passed} passed, ${failed} failed`)
for (const failure of failures) {
  console.log(`\n${failure.name}\n${String(failure.error?.message ?? failure.error).split('\n')[0]}`)
}
process.exit(failed > 0 ? 1 : 0)
