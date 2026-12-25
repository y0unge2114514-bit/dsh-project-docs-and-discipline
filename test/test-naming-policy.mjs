import assert from 'node:assert/strict'
import {
  NAMING_FACT,
  expectedVersionForDay,
  parseBuildCode,
  parseCalVer,
  todayInShanghai,
  validateVersionNaming,
} from '../lib/naming-policy.js'

let passed = 0
let failed = 0
async function test(name, fn) {
  try {
    await fn()
    passed += 1
    console.log(`  ok  ${name}`)
  } catch (error) {
    failed += 1
    console.log(`FAIL ${name}`)
    console.error(`      ${error instanceof Error ? error.message : String(error)}`)
  }
}

const now = new Date('2026-12-25T05:00:00Z') // 2026-12-25 13:00 Asia/Shanghai

await test('todayInShanghai 用上海时区给出日期与首版版本', () => {
  assert.deepEqual(todayInShanghai(now), { yyyy: '2026', ymd: '20261225', version: '26.12.25' })
})

await test('parseCalVer / parseBuildCode 识别合法值并拒绝非法值', () => {
  assert.deepEqual(parseCalVer('26.12.25-hotfix.2'), { date: '26.12.25', hotfix: 2, buildSeq: 3 })
  assert.equal(parseCalVer('not-a-version'), null)
  assert.deepEqual(parseBuildCode('20261225-3'), { ymd: '20261225', seq: 3 })
  assert.equal(parseBuildCode('2026122-3'), null)
})

await test('当天已有 base 与 hotfix.1 时，下一个是 hotfix.2 与构建 3', () => {
  const next = expectedVersionForDay(['26.12.25', '26.12.25-hotfix.1', '26.12.24'], '26.12.25')
  assert.equal(next.version, '26.12.25-hotfix.2')
  assert.equal(next.buildSeq, 3)
})

await test('当天没有版本时，首版是 base 与构建 1', () => {
  const next = expectedVersionForDay(['26.12.24', '26.12.24-hotfix.1'], '26.12.25')
  assert.equal(next.version, '26.12.25')
  assert.equal(next.buildSeq, 1)
})

await test('hotfix 断档（只有 base 与 hotfix.2）拒绝，不自动补号', () => {
  const next = expectedVersionForDay(['26.12.25', '26.12.25-hotfix.2'], '26.12.25')
  assert.equal(next.version, '26.12.25-hotfix.3')
  assert.ok(next.errors.includes('existing_hotfix_gap'))
})

await test('正确版本与构建通过校验', () => {
  const result = validateVersionNaming({
    version: '26.12.25-hotfix.2',
    hostBuild: '20261225-3',
    clientBuild: '20261225-3',
    existingVersions: ['26.12.25', '26.12.25-hotfix.1'],
    now,
  })
  assert.equal(result.ok, true, result.errors.join(','))
})

await test('日期不是今天时拒绝（26.12.27 在 12-25 不合法）', () => {
  const result = validateVersionNaming({
    version: '26.12.27',
    hostBuild: '20261227-1',
    clientBuild: '20261227-1',
    existingVersions: ['26.12.25', '26.12.25-hotfix.1'],
    now,
  })
  assert.equal(result.ok, false)
  assert.ok(result.errors.includes('version_date_not_today'))
})

await test('同名版本已存在时拒绝重复发布', () => {
  const result = validateVersionNaming({
    version: '26.12.25-hotfix.2',
    hostBuild: '20261225-3',
    clientBuild: '20261225-3',
    existingVersions: ['26.12.25', '26.12.25-hotfix.1', '26.12.25-hotfix.2'],
    now,
  })
  assert.equal(result.ok, false)
  assert.ok(result.errors.includes('version_sequence_mismatch'))
})

await test('构建号与版本不匹配时拒绝', () => {
  const result = validateVersionNaming({
    version: '26.12.25-hotfix.2',
    hostBuild: '20261225-2',
    clientBuild: '20261225-3',
    existingVersions: ['26.12.25', '26.12.25-hotfix.1'],
    now,
  })
  assert.equal(result.ok, false)
  assert.ok(result.errors.some((code) => code.startsWith('host_build')))
})

await test('规则事实是 rule 类型并带来源', () => {
  assert.equal(NAMING_FACT.kind, 'rule')
  assert.ok(NAMING_FACT.sourceRefs.includes('m63038'))
})

console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed === 0 ? 0 : 1)
