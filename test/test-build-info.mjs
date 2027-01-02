/**
 * Host 半构建号：进程启动时加载一次，改完不重启就还是旧代码。
 * 这里只测纯函数，真实「进程里加载的是哪个 build」由 project_docs → status 暴露。
 */
import assert from 'node:assert/strict'

import { HOST_BUILD, buildMismatch, buildRelation, describeFeatures, formatHostBuild } from '../lib/build-info.js'

const tests = []
const test = (name, fn) => tests.push({ name, fn })

test('构建号形如 YYYYMMDD-N，能人工排序', () => {
  assert.match(HOST_BUILD, /^\d{8}-\d+$/)
})

test('构建号横幅带 build、pid 与 ISO 启动时间', () => {
  const text = formatHostBuild({ build: '20261130-1', pid: 4321, startedAt: new Date('2026-11-30T06:00:00.000Z') })
  assert.match(text, /20261130-1/)
  assert.match(text, /4321/)
  assert.match(text, /2026-11-30T06:00:00/)
})

test('功能开关按真实值显示开/关，没配置时按默认开', () => {
  const on = describeFeatures({ projectBinding: true, subagentTeam: true, docNeedGate: true })
  assert.match(on, /人类确认码门禁：开/)
  assert.match(on, /项目归属确认：开/)
  assert.match(on, /子 agent 预算：开/)
  const off = describeFeatures({ projectBinding: false, subagentTeam: false, docNeedGate: false })
  assert.match(off, /人类确认码门禁：开/)
  assert.match(off, /项目归属确认：关/)
  assert.match(describeFeatures({ humanGate: false }), /人类确认码门禁：关/)
  assert.match(off, /子 agent 预算：关/)
  const empty = describeFeatures(undefined)
  assert.match(empty, /项目归属确认：开/)
})

test('认领门禁开关读 claimGuard（不是 claimsGuard）', () => {
  assert.match(describeFeatures({ claimGuard: false }), /认领门禁：关/)
  assert.match(describeFeatures({ claimGuard: true }), /认领门禁：开/)
})

test('构建号对照只在两边都有值时才判定', () => {
  assert.equal(buildMismatch('20261130-1', '20261130-1'), 'match')
  assert.equal(buildMismatch('20261128-2', '20261130-1'), 'mismatch')
  assert.equal(buildMismatch('', '20261130-1'), 'unknown')
  assert.equal(buildMismatch('20261130-1', ''), 'unknown')
  assert.equal(buildMismatch(undefined, undefined), 'unknown')
})

test('构建号方向：host-ahead 是 Host 新、client-ahead 才是 Host 旧', () => {
  assert.equal(buildRelation('20261211-1', '20261223-1'), 'host-ahead')
  assert.equal(buildRelation('20261223-1', '20261211-1'), 'client-ahead')
  assert.equal(buildRelation('20261223-1', '20261223-2'), 'host-ahead')
  assert.equal(buildRelation('20261223-2', '20261223-1'), 'client-ahead')
  assert.equal(buildRelation('20261223-1', '20261223-1'), 'match')
  assert.equal(buildRelation('', '20261223-1'), 'unknown')
  assert.equal(buildRelation('20261223-1', ''), 'unknown')
  assert.equal(buildRelation(undefined, undefined), 'unknown')
})

test('非 YYYYMMDD-N 的旧式构建号回退字符串序，不抛错', () => {
  assert.equal(buildRelation('0.8.5', '0.9.0'), 'host-ahead')
  assert.equal(buildRelation('0.9.0', '0.8.5'), 'client-ahead')
})

let failed = 0
for (const { name, fn } of tests) {
  try {
    await fn()
    console.log(`  ✓ ${name}`)
  } catch (error) {
    failed += 1
    console.error(`  ✗ ${name}\n    ${error.message}`)
  }
}
console.log(`\n${tests.length - failed} passed, ${failed} failed`)
process.exit(failed === 0 ? 0 : 1)
