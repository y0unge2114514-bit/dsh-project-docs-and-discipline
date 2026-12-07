// 交付物契约：要的是代码，就别只交报告。
import assert from 'node:assert/strict'
import {
  MIN_FILES,
  deliverableMessage,
  deliverableVerdict,
  extensionOf,
  initialState,
  noteWrite,
} from '../lib/deliverable-contract.js'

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

function writeAll(paths) {
  let state = initialState()
  for (const path of paths) state = noteWrite(state, path)
  return state
}

await test('后缀识别：Windows 路径与无后缀都能处理', () => {
  assert.equal(extensionOf('D:\\a\\report.HTML'), '.html')
  assert.equal(extensionOf('/tmp/x/lib/index.js'), '.js')
  assert.equal(extensionOf('Makefile'), '')
  assert.equal(extensionOf('.gitignore'), '')
  assert.equal(extensionOf(null), '')
})

await test('空路径 / 未知后缀不计数', () => {
  let state = initialState()
  state = noteWrite(state, '')
  state = noteWrite(state, 'notes')
  state = noteWrite(state, 'x.unknownext')
  assert.equal(state.files, 0)
})

await test('少于阈值不拦', () => {
  const state = writeAll(['a.md', 'b.csv', 'c.txt'])
  assert.equal(deliverableVerdict(state).block, false)
  assert.ok(state.files < MIN_FILES)
})

await test('>=5 个全是报告 → 拦住', () => {
  const state = writeAll(['report.html', 'a.csv', 'b.csv', 'c.csv', 'd.csv'])
  const verdict = deliverableVerdict(state)
  assert.equal(state.codeFiles, 0)
  assert.equal(verdict.block, true)
  assert.equal(verdict.files, 5)
  assert.equal(verdict.reportFiles, 5)
})

await test('只要有一个代码文件就永不拦', () => {
  const state = writeAll(['a.csv', 'b.csv', 'c.csv', 'd.csv', 'report.html', 'lib/plugin.js'])
  assert.equal(state.codeFiles, 1)
  assert.equal(deliverableVerdict(state).block, false)
})

await test('已警告过就不再拦（只拦一次）', () => {
  const base = writeAll(['a.md', 'b.md', 'c.md', 'd.md', 'e.md'])
  assert.equal(deliverableVerdict(base).block, true)
  const warned = { ...base, warned: true }
  assert.equal(deliverableVerdict(warned).block, false)
})

await test('自定义阈值生效', () => {
  const state = writeAll(['a.md', 'b.md', 'c.md'])
  assert.equal(deliverableVerdict(state).block, false)
  assert.equal(deliverableVerdict(state, { minFiles: 3 }).block, true)
})

await test('提示里点名「没有代码文件」并列出样例', () => {
  const state = writeAll(['report.html', 'a.csv', 'b.csv', 'c.csv', 'd.csv'])
  const message = deliverableMessage(deliverableVerdict(state), state)
  assert.match(message, /没有一个是代码文件/)
  assert.match(message, /report\.html/)
  assert.match(message, /报告不等于实现/)
})

console.log(`\ndeliverable-contract: ${passed} passed, ${failed} failed`)
if (failed > 0) process.exit(1)
