// 重复读取去重：同一文件在没有任何写操作的情况下再读一次，内容不会变。
import assert from 'node:assert/strict'
import {
  MAX_REPEAT_BLOCKS,
  decideRepeatRead,
  hashText,
  initialRepeatState,
  normalizeRepeatConfig,
  observeRepeatResult,
  repeatReadMessage,
  targetOf,
} from '../lib/repeat-read.js'

let passed = 0
let failed = 0
const test = async (name, fn) => {
  try {
    await fn()
    passed += 1
    console.log('  ok  ' + name)
  } catch (error) {
    failed += 1
    console.log('  FAIL ' + name)
    console.log('       ' + (error && error.message))
    process.exitCode = 1
  }
}

const read = (state, file, text) =>
  observeRepeatResult(state, { tool: 'read', args: { file_path: file }, text })
const decide = (state, file, config) => decideRepeatRead(state, { tool: 'read', args: { file_path: file }, config })

await test('同一文件内容没变，第二次读会被拦，并说明内容不会变', async () => {
  let state = initialRepeatState()
  state = read(state, 'a.js', 'const a = 1\n')
  const decision = decide(state, 'a.js')
  assert.equal(decision.block, true)
  assert.equal(decision.state.blocks, 1)
  assert.match(decision.message, /重复读取/)
  assert.match(decision.message, /grep/)
})

await test('中间发生过写操作，再读就放行（内容可能变了）', async () => {
  let state = initialRepeatState()
  state = read(state, 'a.js', 'const a = 1\n')
  state = observeRepeatResult(state, { tool: 'edit', args: { file_path: 'a.js' }, text: 'ok' })
  assert.deepEqual(state.seen, {})
  assert.equal(decide(state, 'a.js').block, false)
})

await test('跑过任何命令都算「可能变了」', async () => {
  let state = initialRepeatState()
  state = read(state, 'a.js', 'x')
  state = observeRepeatResult(state, { tool: 'pwsh', args: { command: 'npm test' }, text: 'ok' })
  assert.equal(decide(state, 'a.js').block, false)
})

await test('只读的 run_code 不清空去重记录；带写操作的 run_code 才清空', async () => {
  let state = initialRepeatState()
  state = read(state, 'a.js', 'x')
  state = observeRepeatResult(state, { tool: 'run_code', args: { code: 'const fs = require("fs"); fs.readFileSync("a.js")' }, text: 'x' })
  assert.equal(decide(state, 'a.js').block, true, '只读 run_code 不应解除重复读拦截')
  state = observeRepeatResult(state, { tool: 'run_code', args: { code: 'fs.writeFileSync("a.js", "y")' }, text: 'ok' })
  assert.equal(decide(state, 'a.js').block, false, '写文件的 run_code 应解除')
})

await test('从没读过的文件不拦', async () => {
  const state = initialRepeatState()
  assert.equal(decide(state, 'b.js').block, false)
})

await test('非 read 工具不掺和', async () => {
  let state = initialRepeatState()
  state = read(state, 'a.js', 'x')
  const decision = decideRepeatRead(state, { tool: 'grep', args: { pattern: 'x' }, config: undefined })
  assert.equal(decision.block, false)
})

await test('读 Markdown 与日志也拦：内容不变就是不变', async () => {
  let state = initialRepeatState()
  state = read(state, 'NOTES.md', '# 笔记')
  assert.equal(decide(state, 'NOTES.md').block, true)
})

await test('预算用完自动放行', async () => {
  let state = initialRepeatState()
  state = read(state, 'a.js', 'x')
  for (let i = 0; i < MAX_REPEAT_BLOCKS; i += 1) {
    const decision = decide(state, 'a.js')
    assert.equal(decision.block, true, '第 ' + (i + 1) + ' 次应该还拦')
    state = decision.state
  }
  assert.equal(decide(state, 'a.js').block, false)
})

await test('开关关掉后完全不管', async () => {
  let state = initialRepeatState()
  state = read(state, 'a.js', 'x')
  assert.equal(decide(state, 'a.js', { enabled: false }).block, false)
})

await test('自定义预算生效', async () => {
  let state = initialRepeatState()
  state = read(state, 'a.js', 'x')
  const first = decide(state, 'a.js', { enabled: true, maxBlocks: 1 })
  assert.equal(first.block, true)
  assert.equal(decide(first.state, 'a.js', { enabled: true, maxBlocks: 1 }).block, false)
})

await test('配置归一：默认开、预算 5，非法值回落', async () => {
  assert.deepEqual(normalizeRepeatConfig(undefined), { enabled: true, maxBlocks: MAX_REPEAT_BLOCKS })
  assert.equal(normalizeRepeatConfig({ repeatReadGuard: false }).enabled, false)
  assert.equal(normalizeRepeatConfig({ repeatReadBlocks: 2 }).maxBlocks, 2)
  assert.equal(normalizeRepeatConfig({ repeatReadBlocks: 0 }).maxBlocks, MAX_REPEAT_BLOCKS)
  assert.equal(normalizeRepeatConfig({ repeatReadBlocks: 'abc' }).maxBlocks, MAX_REPEAT_BLOCKS)
})

await test('重复读取次数被记下来，文案里带上第几次', async () => {
  let state = initialRepeatState()
  state = read(state, 'a.js', 'x')
  state = read(state, 'a.js', 'x')
  const decision = decide(state, 'a.js')
  assert.equal(Object.values(state.seen)[0].reads, 2)
  assert.match(decision.message, /第 2 次/)
})

await test('内容哈希：同文本相同，不同文本不同', async () => {
  assert.equal(hashText('abc'), hashText('abc'))
  assert.notEqual(hashText('abc'), hashText('abd'))
  assert.match(hashText('abc'), /^[0-9a-f]{8}$/)
})

await test('目标路径取值：file_path 优先，其次 path', async () => {
  assert.equal(targetOf({ file_path: 'a.js' }), 'a.js')
  assert.equal(targetOf({ path: 'b.js' }), 'b.js')
  assert.equal(targetOf({}), '')
})

await test('说明文字点出「用 grep 定位」，并给出退路', async () => {
  const message = repeatReadMessage({ file: 'a.js', hash: 'deadbeef', reads: 2, count: 1, max: 5 })
  assert.match(message, /重复读取/)
  assert.match(message, /a\.js/)
  assert.match(message, /grep/)
  assert.match(message, /1\/5/)
})

await test('空参数不拦', async () => {
  let state = initialRepeatState()
  state = read(state, 'a.js', 'x')
  const decision = decideRepeatRead(state, { tool: 'read', args: {}, config: undefined })
  assert.equal(decision.block, false)
})

console.log('\n' + passed + ' passed, ' + failed + ' failed')
if (failed > 0) process.exitCode = 1
