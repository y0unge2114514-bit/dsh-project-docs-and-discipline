// 数字断言台账：文档里的数字只能来自命令实测。
import assert from 'node:assert/strict'
import {
  MIN_COUNT,
  initialState,
  isDocPath,
  numberMessage,
  numberVerdict,
  observeNumbers,
  scanNumbers,
} from '../lib/number-ledger.js'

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

await test('抽出「数字+单位」断言，含千分位', () => {
  const found = scanNumbers('共 357 页，1,204 条记录，占用 12.5 MB')
  assert.deepEqual(
    found.map((item) => [item.value, item.unit]),
    [
      [357, '页'],
      [1204, '条记录'],
      [12.5, 'MB'],
    ],
  )
})

await test('单位优先长匹配：条记录 不拆成 条', () => {
  const found = scanNumbers('1204 条记录')
  assert.equal(found.length, 1)
  assert.equal(found[0].unit, '条记录')
})

await test('小数与纯数字句子', () => {
  assert.deepEqual(scanNumbers('剩下 35 GB').map((i) => i.unit), ['GB'])
  assert.deepEqual(scanNumbers('没有数字'), [])
})

await test('观测命令输出后记下最新实测值', () => {
  const state = observeNumbers(initialState(), { text: '扫描完成：357 页\n共 1204 条记录' })
  assert.equal(state.seen['页'].value, 357)
  assert.equal(state.seen['条记录'].value, 1204)
})

await test('同单位再次出现 → 覆盖为更新值', () => {
  let state = observeNumbers(initialState(), { text: '189 页' })
  assert.equal(state.seen['页'].value, 189)
  state = observeNumbers(state, { text: '实测 357 页' })
  assert.equal(state.seen['页'].value, 357)
})

await test('小数量（< 阈值）不进台账，避免「3 条建议」噪音', () => {
  const state = observeNumbers(initialState(), { text: '给了 3 条建议、5 行代码' })
  assert.equal(state.seen['条'], undefined)
  assert.equal(state.seen['行'], undefined)
  assert.ok(MIN_COUNT > 5)
})

await test('没台账 → 永不拦', () => {
  assert.equal(numberVerdict(initialState(), { text: '写了 189 页' }).block, false)
})

await test('写 189 页、实测 357 页 → 拦住并给出两边数字', () => {
  const state = observeNumbers(initialState(), { text: '扫描完成：357 页' })
  const verdict = numberVerdict(state, { text: '本次共 189 页，请确认 189 页的统计口径。' })
  assert.equal(verdict.block, true)
  assert.deepEqual(verdict.mismatches, [{ unit: '页', written: '189 页', measured: '357 页' }])
  const message = numberMessage(verdict.mismatches)
  assert.match(message, /你写：189 页/)
  assert.match(message, /命令输出：357 页/)
})

await test('数字一致（含千分位差异）→ 放行', () => {
  const state = observeNumbers(initialState(), { text: '1204 条记录' })
  assert.equal(numberVerdict(state, { text: '共 1,204 条记录' }).block, false)
})

await test('文档类后缀识别', () => {
  assert.equal(isDocPath('D:\\a\\REPORT.MD'), true)
  assert.equal(isDocPath('/x/out.html'), true)
  assert.equal(isDocPath('/x/lib/index.js'), false)
  assert.equal(isDocPath('Makefile'), false)
})

await test('多个单位同时冲突都能列出', () => {
  const state = observeNumbers(initialState(), { text: '357 页 / 1204 条记录' })
  const verdict = numberVerdict(state, { text: '189 页、900 条记录' })
  assert.equal(verdict.mismatches.length, 2)
})

console.log(`\nnumber-ledger: ${passed} passed, ${failed} failed`)
if (failed > 0) process.exit(1)
