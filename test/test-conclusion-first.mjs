/**
 * 结论优先：文本门禁不再当场续跑，而是记成一条「门禁回执」，
 * 在下一轮系统提示里说一次。测试只覆盖这个纯模块。
 */
import assert from 'node:assert/strict'

import {
  MAX_NOTES,
  consumeSilent,
  formatSilentLine,
  initialSilent,
  normalizeSilentConfig,
  noteSilent,
  silentLines,
} from '../lib/conclusion-first.js'

let passed = 0
let failed = 0

function ok(name, fn) {
  try {
    fn()
    passed += 1
    console.log(`ok - ${name}`)
  } catch (error) {
    failed += 1
    console.log(`not ok - ${name}: ${error.message}`)
  }
}

ok('initialSilent: 空账本', () => {
  const state = initialSilent()
  assert.deepEqual(state.notes, [])
  assert.deepEqual(silentLines(state), [])
})

ok('noteSilent: 记下 kind 与 message 首行', () => {
  const state = noteSilent(initialSilent(), { kind: 'doc-need-gate', message: '先绑定项目' })
  const lines = silentLines(state)
  assert.equal(lines.length, 1)
  assert.match(lines[0], /doc-need-gate/)
  assert.match(lines[0], /先绑定项目/)
})

ok('noteSilent: 同一 message 重复只记一次', () => {
  const once = noteSilent(initialSilent(), { kind: 'k', message: '重复内容' })
  const twice = noteSilent(once, { kind: 'k', message: '重复内容' })
  assert.equal(twice.notes.length, 1)
})

ok('noteSilent: 超过上限丢最旧的', () => {
  let state = initialSilent()
  for (let i = 0; i < MAX_NOTES + 3; i += 1) state = noteSilent(state, { kind: 'k', message: `第 ${i} 条` })
  assert.equal(state.notes.length, MAX_NOTES)
  assert.match(silentLines(state).join('\n'), /第 7 条/)
  assert.doesNotMatch(silentLines(state).join('\n'), /第 0 条/)
})

ok('noteSilent: 多行长文本只取首行并裁剪', () => {
  const long = `${'x'.repeat(400)}\n第二行不该出现`
  const state = noteSilent(initialSilent(), { kind: 'k', message: long })
  const line = silentLines(state)[0]
  assert.doesNotMatch(line, /第二行不该出现/)
  assert.ok(line.length < 200, `行太长：${line.length}`)
})

ok('silentLines: 每条带「未通过」前缀', () => {
  const state = noteSilent(initialSilent(), { kind: 'estimate-gate', message: '说法缺依据' })
  assert.match(silentLines(state)[0], /^\[未通过·estimate-gate\]/)
})

ok('consumeSilent: 取出后清空，第二次为空', () => {
  const state = noteSilent(initialSilent(), { kind: 'k', message: '一次性' })
  const first = consumeSilent(state)
  assert.equal(first.lines.length, 1)
  assert.deepEqual(first.state.notes, [])
  const second = consumeSilent(first.state)
  assert.deepEqual(second.lines, [])
})

ok('formatSilentLine: 多行拼成一条并限长', () => {
  const line = formatSilentLine(['a'.repeat(120), 'b'.repeat(120), 'c'.repeat(120)])
  assert.ok(line.length <= 240, `拼出来 ${line.length} 字`)
  assert.match(line, /①/)
})

ok('formatSilentLine: 空输入返回空串', () => {
  assert.equal(formatSilentLine([]), '')
  assert.equal(formatSilentLine(['  ']), '')
})

ok('normalizeSilentConfig: 默认开、显式关闭', () => {
  assert.equal(normalizeSilentConfig({}).enabled, true)
  assert.equal(normalizeSilentConfig({ conclusionFirst: false }).enabled, false)
  assert.equal(normalizeSilentConfig({ silentGates: false }).enabled, false)
})

console.log(`\n${passed} passed, ${failed} failed`)
process.exitCode = failed === 0 ? 0 : 1