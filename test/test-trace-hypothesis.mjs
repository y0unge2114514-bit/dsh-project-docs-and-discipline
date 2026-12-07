// 假设登记：同一条假设不许二次解锁断路器。
import assert from 'node:assert/strict'
import { HISTORY_LIMIT, duplicateMessage, hypothesisOf, registerHypothesis } from '../lib/trace-hypothesis.js'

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

const first = 'Program.cs:2841 只读 configs.zip，而当前 zip 内缺少 assets/kubejs → 资源缺失 → 黑屏'

await test('抽出「文件:行号」', () => {
  assert.equal(hypothesisOf(first).fileLine, 'Program.cs:2841')
})

await test('同一段证据两次得到同一枚指纹', () => {
  assert.equal(hypothesisOf(first).key, hypothesisOf(first).key)
})

await test('换措辞但同一处机制：文件行相同、结论归一化后相同', () => {
  const a = hypothesisOf('Program.cs:2841 只读 configs.zip，而当前 zip 内缺少 assets/kubejs')
  const b = hypothesisOf('Program.cs:2841  只读 configs.zip  而当前 zip 内缺少 assets kubejs')
  assert.equal(a.fileLine, b.fileLine)
  assert.equal(a.key, b.key)
})

await test('换了另一处代码就是另一条假设', () => {
  const a = hypothesisOf(first)
  const b = hypothesisOf('Launcher.cs:120 启动前没有解压 assets 目录，直接加载导致资源缺失')
  assert.notEqual(a.key, b.key)
})

await test('第一次登记成功', () => {
  const result = registerHypothesis([], hypothesisOf(first), '2026-12-07T00:00:00.000Z')
  assert.equal(result.ok, true)
  assert.equal(result.history.length, 1)
})

await test('同一条假设第二次提交被拒', () => {
  const seed = registerHypothesis([], hypothesisOf(first))
  const again = registerHypothesis(seed.history, hypothesisOf(first))
  assert.equal(again.ok, false)
  assert.equal(again.duplicate.fileLine, 'Program.cs:2841')
})

await test('拒绝时不丢历史', () => {
  const seed = registerHypothesis([], hypothesisOf(first))
  const again = registerHypothesis(seed.history, hypothesisOf(first))
  assert.equal(again.history.length, 1)
})

await test('换一处代码的假设能通过', () => {
  const seed = registerHypothesis([], hypothesisOf(first))
  const other = registerHypothesis(seed.history, hypothesisOf('Launcher.cs:120 启动前没有解压 assets 目录'))
  assert.equal(other.ok, true)
  assert.equal(other.history.length, 2)
})

await test('历史有上限', () => {
  let history = []
  for (let index = 0; index < HISTORY_LIMIT + 5; index += 1) {
    const result = registerHypothesis(history, hypothesisOf(`File${index}.js:${index + 1} 第 ${index} 处机制说明`))
    history = result.history
  }
  assert.equal(history.length, HISTORY_LIMIT)
})

await test('拒绝说明里带着历史假设清单', () => {
  const seed = registerHypothesis([], hypothesisOf(first))
  const again = registerHypothesis(seed.history, hypothesisOf(first))
  const message = duplicateMessage(again.duplicate, again.history)
  assert.match(message, /Program\.cs:2841/)
  assert.match(message, /不会因为换措辞就重置/)
})

console.log(`\ntrace-hypothesis: ${passed} passed, ${failed} failed`)
if (failed > 0) process.exit(1)
