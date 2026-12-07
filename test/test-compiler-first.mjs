// 编译器优先门禁：先看机器报错，别用眼睛找括号。
// 纯逻辑测试，不需要 DSH 运行时。

import {
  MAX_BLOCKS,
  SYNTAX_ERROR_PATTERNS,
  looksLikeSyntaxError,
  isCodeFile,
  checkerFor,
  isCheckCommand,
  normalizeCompilerFirstConfig,
  initialState,
  observeResult,
  noteRead,
  clearStuck,
  resetReads,
  decideRead,
} from '../lib/compiler-first.js'

const results = []
async function test(name, body) {
  try {
    await body()
    results.push({ name, ok: true })
    console.log(`  ok   ${name}`)
  } catch (error) {
    results.push({ name, ok: false, error })
    console.log(`  FAIL ${name}`)
    console.log(`       ${error && error.message ? error.message : String(error)}`)
  }
}

const assert = (condition, message) => {
  if (!condition) throw new Error(message)
}
const equal = (actual, expected, message) => {
  if (actual !== expected) {
    throw new Error(`${message || '值不相等'}：期望 ${JSON.stringify(expected)}，实际 ${JSON.stringify(actual)}`)
  }
}
const match = (text, pattern, message) => {
  if (!pattern.test(text)) throw new Error(`${message || '未匹配'}：${pattern} 不在 ${JSON.stringify(text)}`)
}

console.log('编译器优先门禁')

await test('默认拦截预算为 5 次（用户定的：智力低下的模型没那么听话）', async () => {
  equal(MAX_BLOCKS, 5, '默认预算')
  equal(SYNTAX_ERROR_PATTERNS.length > 3, true, '至少要有几条语法错误特征')
})

await test('认得语法错误：括号、缩进、TS 错误码、未闭合', async () => {
  equal(looksLikeSyntaxError('SyntaxError: Unexpected token }'), true, 'SyntaxError')
  equal(looksLikeSyntaxError('    ^\nSyntaxError: missing ) after argument list'), true, 'missing )')
  equal(looksLikeSyntaxError('IndentationError: unexpected indent'), true, 'Python 缩进')
  equal(looksLikeSyntaxError('src/a.ts(3,5): error TS1005: ; expected.'), true, 'TS 错误码')
  equal(looksLikeSyntaxError("Unterminated string literal."), true, '未闭合字符串')
  equal(looksLikeSyntaxError('Invalid or unexpected token'), true, '非法 token')
})

await test('不把普通报错当语法错误：类型错误、断言失败、测试失败', async () => {
  equal(looksLikeSyntaxError('TypeError: x is not a function'), false, 'TypeError 不是语法错误')
  equal(looksLikeSyntaxError('AssertionError: expected 3 to equal 4'), false, '断言失败')
  equal(looksLikeSyntaxError('3 passed, 0 failed'), false, '全绿')
  equal(looksLikeSyntaxError(''), false, '空文本')
})

await test('只对代码文件较真：md/json 之外的说明文档不算', async () => {
  equal(isCodeFile('lib/a.js'), true, 'js')
  equal(isCodeFile('lib\\a.mjs'), true, 'mjs 反斜杠')
  equal(isCodeFile('a.ts'), true, 'ts')
  equal(isCodeFile('a.py'), true, 'py')
  equal(isCodeFile('README.md'), false, 'md')
  equal(isCodeFile('LICENSE'), false, '无扩展名')
  equal(isCodeFile(''), false, '空路径')
})

await test('给出该跑的检查命令，而不是「再看看代码」', async () => {
  equal(checkerFor('lib/a.js').cmd, 'node --check lib/a.js', 'js 用 node --check')
  match(checkerFor('a.ts').cmd, /tsc --noEmit/, 'ts 用 tsc --noEmit')
  match(checkerFor('a.py').cmd, /py_compile/, 'py 用 py_compile')
  match(checkerFor('a.json').cmd, /JSON\.parse/, 'json 用 JSON.parse')
  equal(checkerFor('a.sh').cmd, 'bash -n a.sh', 'sh 用 bash -n')
  equal(checkerFor('README.md'), undefined, 'md 没有检查命令')
})

await test('认得「已经在跑检查命令」，用来解除粘滞状态', async () => {
  equal(isCheckCommand('node --check lib/a.js'), true, 'node --check')
  equal(isCheckCommand('python -m py_compile a.py'), true, 'py_compile')
  equal(isCheckCommand('npx tsc --noEmit'), true, 'tsc')
  equal(isCheckCommand('npm test'), false, '跑测试不等于查语法')
  equal(isCheckCommand('git status'), false, '普通命令')
})

await test('配置默认开启、预算 5；可关闭、可改预算', async () => {
  equal(normalizeCompilerFirstConfig({}).enabled, true, '默认开启')
  equal(normalizeCompilerFirstConfig({}).maxBlocks, MAX_BLOCKS, '默认预算')
  equal(normalizeCompilerFirstConfig({ compilerFirstGuard: false }).enabled, false, '可关闭')
  equal(normalizeCompilerFirstConfig({ compilerFirstBlocks: 2 }).maxBlocks, 2, '可改预算')
  equal(normalizeCompilerFirstConfig({ compilerFirstBlocks: 'x' }).maxBlocks, MAX_BLOCKS, '非法值回落默认')
})

await test('执行工具报出语法错误后，状态里记下这回事（含报错行）', async () => {
  const before = initialState()
  const after = observeResult(before, {
    tool: 'pwsh',
    text: 'node:internal/modules/cjs/loader:1\nSyntaxError: missing ) after argument list\n    at file:///a.js:3:1',
  })
  assert(after.stuck !== null, '应记录语法错误')
  match(after.stuck.excerpt, /missing \)/, '摘录应含报错要点')
  const quiet = observeResult(before, { tool: 'pwsh', text: '3 passed, 0 failed' })
  equal(quiet.stuck, null, '全绿不记录')
  const readTool = observeResult(before, { tool: 'read', text: 'SyntaxError: x' })
  equal(readTool.stuck, null, '读文件不是执行工具，不记录')
})

await test('报错后第一次读代码文件就被拦，并告诉该跑哪条命令', async () => {
  const state = observeResult(initialState(), { tool: 'pwsh', text: 'SyntaxError: Unexpected token }' })
  const decision = decideRead(state, { tool: 'read', args: { file_path: 'lib/a.js' }, config: {} })
  equal(decision.block, true, '应拦下')
  equal(decision.kind, 'syntax', '类型是 syntax')
  match(decision.message, /node --check lib\/a\.js/, '给出检查命令')
  match(decision.message, /第 1\/5 次/, '显示拦截预算')
  match(decision.message, /lib\/a\.js/, '指明文件')
})

await test('跑过检查命令后解除：不再拦（防死锁）', async () => {
  const state = observeResult(initialState(), { tool: 'pwsh', text: 'SyntaxError: Unexpected token }' })
  const cleared = clearStuck(state)
  const decision = decideRead(cleared, { tool: 'read', args: { file_path: 'lib/a.js' }, config: {} })
  equal(decision.block, false, '检查过后放行')
})

await test('同一文件连续读第 3 次才拦，前两次放行', async () => {
  let state = initialState()
  const first = decideRead(state, { tool: 'read', args: { file_path: 'lib/a.js' }, config: {} })
  equal(first.block, false, '第 1 次放行')
  state = noteRead(first.state, 'lib/a.js')
  const second = decideRead(state, { tool: 'read', args: { file_path: 'lib/a.js' }, config: {} })
  equal(second.block, false, '第 2 次放行')
  state = noteRead(second.state, 'lib/a.js')
  const third = decideRead(state, { tool: 'read', args: { file_path: 'lib/a.js' }, config: {} })
  equal(third.block, true, '第 3 次拦')
  equal(third.kind, 'repeat', '类型是 repeat')
  match(third.message, /第 3 次/, '说明读了几次')
  match(third.message, /grep/, '给出定位替代方案')
})

await test('换文件重新计数：读到别的文件不会累加到上一个文件', async () => {
  let state = noteRead(initialState(), 'lib/a.js')
  state = noteRead(state, 'lib/a.js')
  const other = decideRead(state, { tool: 'read', args: { file_path: 'lib/b.js' }, config: {} })
  equal(other.block, false, '换文件不拦')
})

await test('说明文档反复读不拦：只在代码文件上较真', async () => {
  let state = noteRead(initialState(), 'README.md')
  state = noteRead(state, 'README.md')
  const decision = decideRead(state, { tool: 'read', args: { file_path: 'README.md' }, config: {} })
  equal(decision.block, false, 'md 不拦')
})

await test('预算用完后不再拦：5 次之后放行，避免把模型锁死', async () => {
  let state = observeResult(initialState(), { tool: 'pwsh', text: 'SyntaxError: Unexpected token }' })
  let blocked = 0
  for (let index = 0; index < 8; index += 1) {
    const decision = decideRead(state, { tool: 'read', args: { file_path: 'lib/a.js' }, config: {} })
    if (decision.block) blocked += 1
    state = decision.state
  }
  equal(blocked, MAX_BLOCKS, '正好拦 5 次')
  const last = decideRead(state, { tool: 'read', args: { file_path: 'lib/a.js' }, config: {} })
  equal(last.block, false, '预算用完放行')
})

await test('关掉开关后完全不管', async () => {
  const state = observeResult(initialState(), { tool: 'pwsh', text: 'SyntaxError: Unexpected token }' })
  const decision = decideRead(state, { tool: 'read', args: { file_path: 'lib/a.js' }, config: { compilerFirstGuard: false } })
  equal(decision.block, false, '关闭后放行')
})

await test('跑过命令后重读计数归零：提示承诺的解除路径必须真的存在', async () => {
  // 实测事故 m09344：同一文件分段读三次被拦，跑了 node --check 仍被拦（第 4/5 次），
  // 因为 clearStuck 只清 stuck、不清 reads。这里锁死 resetReads 的语义。
  let state = noteRead(noteRead(initialState(), 'lib/index.js'), 'lib/index.js')
  const blocked = decideRead(state, { tool: 'read', args: { file_path: 'lib/index.js' }, config: {} })
  equal(blocked.block, true, '第 3 次读被拦')
  const afterCommand = resetReads(blocked.state)
  equal(afterCommand.reads.count, 0, '命令执行后计数归零')
  const again = decideRead(afterCommand, { tool: 'read', args: { file_path: 'lib/index.js' }, config: {} })
  equal(again.block, false, '跑过命令后放行')
  equal(resetReads(initialState()).reads.count, 0, '无计数时保持零')
})

const failed = results.filter((entry) => !entry.ok)
console.log(`\n${results.length - failed.length} passed, ${failed.length} failed`)
if (failed.length > 0) process.exitCode = 1
