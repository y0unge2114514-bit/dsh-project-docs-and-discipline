/**
 * 脚本配给门禁：不得编写过量脚本。
 *
 * 典型事故：用户只想改「生成多少张图」，agent 写了 gen-100.mjs 和 gen-200.mjs
 * 两个脚本——内容只差一个常量。正确做法是一个脚本、数量做参数（gen(n)）。
 *
 * 判据：把源码规范化（去注释、数字换 <n>）后与本次会话已写的脚本比相似度，
 * ≥0.85 视为「只差常量」→ 拦；同一会话新建脚本 ≥3 个 → 拦。
 * 确实需要两个脚本时，内容里带 `no-param-merge: <理由>` 一次性放行。
 */
import assert from 'node:assert/strict'

import {
  MAX_SCRIPTS_PER_SESSION,
  MERGE_MARKER,
  SIMILARITY_THRESHOLD,
  evaluateScriptWrite,
  initialScriptRation,
  isScriptPath,
  normalizeScriptRationConfig,
  normalizeScriptSource,
  noteScript,
  scriptSimilarity,
} from '../lib/script-ration.js'
import { guardToolCall, initialBehaviourState, observeToolResult } from '../lib/behaviour-guards.js'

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

const gen100 = `// 生成 100 张
import { writeFileSync } from 'node:fs'

const COUNT = 100
const OUT = './out'

for (let i = 0; i < COUNT; i += 1) {
  writeFileSync(\`\${OUT}/\${i}.png\`, render(i))
}
`

const gen200 = gen100.replace('// 生成 100 张', '// 生成 200 张').replace('COUNT = 100', 'COUNT = 200')

const differentScript = `#!/usr/bin/env node
// 把目录里的图片转成 webp
import sharp from 'sharp'

const files = readdirSync('./out')
for (const file of files) {
  await sharp(file).webp().toFile(file.replace('.png', '.webp'))
}
`

ok('isScriptPath: 认脚本扩展名，不认文档', () => {
  assert.equal(isScriptPath('gen.mjs'), true)
  assert.equal(isScriptPath('a/b/gen.py'), true)
  assert.equal(isScriptPath('run.ps1'), true)
  assert.equal(isScriptPath('doc.md'), false)
  assert.equal(isScriptPath(''), false)
})

ok('normalizeScriptSource: 去注释、数字统一、空白归一', () => {
  assert.equal(normalizeScriptSource(gen100), normalizeScriptSource(gen200))
})

ok('scriptSimilarity: 只差常量 → 1；不同脚本 → 远低于阈值', () => {
  assert.equal(scriptSimilarity(gen100, gen200), 1)
  assert.ok(scriptSimilarity(gen100, differentScript) < SIMILARITY_THRESHOLD)
})

ok('evaluateScriptWrite: 只差常量的第二个脚本 → 拦，并给出参数化提示', () => {
  const state = noteScript(initialScriptRation(), { path: 'gen-100.mjs', content: gen100 })
  const verdict = evaluateScriptWrite({ state, path: 'gen-200.mjs', content: gen200 })
  assert.equal(verdict.block, true)
  assert.equal(verdict.twin, 'gen-100.mjs')
  assert.match(verdict.message, /100/)
  assert.match(verdict.message, /200/)
  assert.match(verdict.message, /参数/)
})

ok('evaluateScriptWrite: 无关脚本 → 放', () => {
  const state = noteScript(initialScriptRation(), { path: 'gen-100.mjs', content: gen100 })
  const verdict = evaluateScriptWrite({ state, path: 'png2webp.mjs', content: differentScript })
  assert.equal(verdict.block, false)
})

ok('evaluateScriptWrite: no-param-merge 标记一次性放行', () => {
  const state = noteScript(initialScriptRation(), { path: 'gen-100.mjs', content: gen100 })
  const marked = `// ${MERGE_MARKER} 这两份是给不同机器跑的静态产物，不需要合并\n${gen200}`
  const verdict = evaluateScriptWrite({ state, path: 'gen-200.mjs', content: marked })
  assert.equal(verdict.block, false)
  assert.equal(verdict.reason, 'marker')
})

ok('evaluateScriptWrite: 同会话第 3 个脚本 → 按数量拦', () => {
  let state = initialScriptRation()
  state = noteScript(state, { path: 'a.mjs', content: gen100 })
  state = noteScript(state, { path: 'b.mjs', content: differentScript })
  const verdict = evaluateScriptWrite({ state, path: 'c.mjs', content: 'print(1)' })
  assert.equal(verdict.block, true)
  assert.match(verdict.message, new RegExp(String(MAX_SCRIPTS_PER_SESSION)))
})

ok('noteScript: 只记脚本、跳过文档与空内容', () => {
  let state = noteScript(initialScriptRation(), { path: 'doc.md', content: '# 说明' })
  assert.equal(state.entries.length, 0)
  state = noteScript(state, { path: 'gen.mjs', content: '' })
  assert.equal(state.entries.length, 0)
  state = noteScript(state, { path: 'gen.mjs', content: gen100 })
  assert.equal(state.entries.length, 1)
})

ok('normalizeScriptRationConfig: 默认开，scriptRationGuard:false 关', () => {
  assert.equal(normalizeScriptRationConfig({}).enabled, true)
  assert.equal(normalizeScriptRationConfig({ scriptRationGuard: false }).enabled, false)
})

ok('behaviour-guards: 写第二个同构脚本时被拦', () => {
  const state = initialBehaviourState()
  const first = observeToolResult({ state, toolName: 'write', args: { path: 'gen-100.mjs', content: gen100 }, failed: false })
  const blocked = guardToolCall({ state: first, toolName: 'write', args: { path: 'gen-200.mjs', content: gen200 }, config: { grillGate: false } })
  assert.equal(typeof blocked.block, 'string')
  assert.match(blocked.block, /参数/)
})

ok('behaviour-guards: 非脚本写入不受影响', () => {
  const state = initialBehaviourState()
  const first = observeToolResult({ state, toolName: 'write', args: { path: 'gen-100.mjs', content: gen100 }, failed: false })
  const allowed = guardToolCall({ state: first, toolName: 'write', args: { path: 'README.md', content: '# hi' }, config: { grillGate: false } })
  assert.equal(allowed.block, undefined)
})

console.log(`\n${passed} passed, ${failed} failed`)
process.exitCode = failed === 0 ? 0 : 1
