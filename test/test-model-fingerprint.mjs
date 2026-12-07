// 模型指纹：同一模型必须永远得到同一串，换模型才变。
import assert from 'node:assert/strict'
import {
  fingerprintOf,
  fingerprintLine,
  ledgerRecord,
  normalizeFingerprintConfig,
  switchNote,
} from '../lib/model-fingerprint.js'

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

const deepseek = { provider: 'deepseek', model: 'deepseek-chat' }
const minimax = { provider: 'minimax', model: 'abab7-chat' }

await test('同一个选择两次得到同一枚指纹', () => {
  assert.equal(fingerprintOf(deepseek), fingerprintOf({ ...deepseek }))
})

await test('指纹是 mf- 加六位小写十六进制', () => {
  assert.match(fingerprintOf(deepseek), /^mf-[0-9a-f]{6}$/)
})

await test('换模型就换指纹', () => {
  assert.notEqual(fingerprintOf(deepseek), fingerprintOf(minimax))
})

await test('同模型不同 provider 也算不同指纹', () => {
  assert.notEqual(
    fingerprintOf({ provider: 'a', model: 'same' }),
    fingerprintOf({ provider: 'b', model: 'same' }),
  )
})

await test('推理档位不同也算不同指纹', () => {
  assert.notEqual(fingerprintOf(deepseek), fingerprintOf({ ...deepseek, reasoningEffort: 'high' }))
})

await test('缺 provider 或 model 时没有指纹', () => {
  assert.equal(fingerprintOf({}), '')
  assert.equal(fingerprintOf({ provider: 'deepseek' }), '')
  assert.equal(fingerprintOf(undefined), '')
})

await test('指纹行同时给出串与模型名，方便肉眼对照', () => {
  const line = fingerprintLine(deepseek)
  assert.match(line, /mf-[0-9a-f]{6}/)
  assert.match(line, /deepseek\/deepseek-chat/)
})

await test('没有指纹时不编造指纹行', () => {
  assert.equal(fingerprintLine({}), '')
})

await test('同一模型不产生换轨提示', () => {
  assert.equal(switchNote(deepseek, { ...deepseek }), '')
})

await test('任一侧缺指纹时不产生换轨提示', () => {
  assert.equal(switchNote({}, deepseek), '')
  assert.equal(switchNote(deepseek, {}), '')
})

await test('换轨提示写出旧新指纹，并区分可继承与不可默认沿用', () => {
  const note = switchNote(deepseek, minimax)
  assert.match(note, new RegExp(fingerprintOf(deepseek)))
  assert.match(note, new RegExp(fingerprintOf(minimax)))
  assert.match(note, /客观事实/)
  assert.match(note, /主观/)
})

await test('开关默认开，显式 false 才关', () => {
  assert.equal(normalizeFingerprintConfig({}).enabled, true)
  assert.equal(normalizeFingerprintConfig({ modelFingerprint: false }).enabled, false)
})

await test('台账记录含指纹、模型与时间，字段名固定', () => {
  const record = ledgerRecord(deepseek, '2026-12-07T09:00:00.000Z')
  assert.equal(record.fp, fingerprintOf(deepseek))
  assert.equal(record.provider, 'deepseek')
  assert.equal(record.model, 'deepseek-chat')
  assert.equal(record.at, '2026-12-07T09:00:00.000Z')
})

await test('台账一行一个 JSON，便于追加', () => {
  const record = ledgerRecord(minimax, '2026-12-07T09:00:00.000Z')
  const line = JSON.stringify(record)
  assert.equal(line.includes('\n'), false)
  assert.equal(JSON.parse(line).model, 'abab7-chat')
})

console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed > 0 ? 1 : 0)
