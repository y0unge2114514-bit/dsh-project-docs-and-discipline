// 契约先行：先看真实 schema，再写列名。
import assert from 'node:assert/strict'
import {
  contractMessage,
  contractVerdict,
  initialState,
  observeProbe,
  parseColumnNames,
  sqlWrites,
} from '../lib/contract-first.js'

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

await test('管道分隔的 PRAGMA 输出能解析出列名', () => {
  const text = '0|id|INTEGER|1||1\n1|workspace_id|TEXT|1||0\n2|path|TEXT|1||0\n3|bytes|INTEGER|0||0'
  assert.deepEqual(parseColumnNames(text), ['id', 'workspace_id', 'path', 'bytes'])
})

await test('JSON 形态的 schema 输出能解析出列名', () => {
  const text = '[{"cid":0,"name":"id","type":"INTEGER"},{"cid":1,"name":"path","type":"TEXT"}]'
  assert.deepEqual(parseColumnNames(text), ['id', 'path'])
})

await test('解析不出来的输出返回空数组（宁可不记录也不误拦）', () => {
  assert.deepEqual(parseColumnNames('Usage: pragma ...'), [])
  assert.deepEqual(parseColumnNames(''), [])
  assert.deepEqual(parseColumnNames(null), [])
})

await test('PRAGMA 自省后账本记下该表的列', () => {
  const state = observeProbe(initialState(), {
    command: 'node -e "db.pragma(\\"table_info(usage_records)\\")"',
    text: '0|id|INTEGER\n1|workspace_id|TEXT\n2|path|TEXT',
  })
  assert.equal(state.probed, true)
  assert.deepEqual(state.tables.usage_records, ['id', 'workspace_id', 'path'])
})

await test('DESCRIBE / SHOW COLUMNS 也算自省', () => {
  const a = observeProbe(initialState(), { command: 'psql -c "DESCRIBE usage_records"', text: '0|id|int\n1|path|text' })
  assert.deepEqual(a.tables.usage_records, ['id', 'path'])
  const b = observeProbe(initialState(), { command: 'mysql -e "SHOW COLUMNS FROM usage_records"', text: '0|id|int\n1|path|text' })
  assert.deepEqual(b.tables.usage_records, ['id', 'path'])
})

await test('没自省过 → 永不拦', () => {
  const verdict = contractVerdict({ state: initialState(), text: 'INSERT INTO usage_records (whatever) VALUES (1)' })
  assert.equal(verdict.block, false)
})

await test('写入账本里没有的列 → 拦住', () => {
  const state = observeProbe(initialState(), {
    command: 'sqlite3 x ".schema usage_records"',
    text: '0|id|INTEGER\n1|workspace_id|TEXT',
  })
  const probe = observeProbe(initialState(), { command: 'x PRAGMA table_info(usage_records)', text: '0|id|INTEGER\n1|workspace_id|TEXT' })
  const verdict = contractVerdict({ state: probe, text: 'INSERT INTO usage_records (id, workspace_id, kind) VALUES (1, 2, 3)' })
  assert.equal(verdict.block, true)
  assert.deepEqual(verdict.unknown, [{ table: 'usage_records', column: 'kind' }])
  assert.equal(state.probed, false) // `.schema` 不是列名自省，不进账本
})

await test('插入语句抽列名（忽略类型与引号）', () => {
  const writes = sqlWrites('INSERT OR REPLACE INTO "usage_records" (id, `path`, bytes INTEGER) VALUES (?, ?, ?)')
  assert.deepEqual(writes, [{ table: 'usage_records', columns: ['id', 'path', 'bytes'] }])
})

await test('UPDATE ... SET 抽列名', () => {
  const writes = sqlWrites('UPDATE usage_records SET bytes = 1, path = ? WHERE id = 3')
  assert.deepEqual(writes, [{ table: 'usage_records', columns: ['bytes', 'path'] }])
})

await test('全部列都在账本里 → 放行', () => {
  const state = { probed: true, tables: { usage_records: ['id', 'path'] } }
  assert.equal(contractVerdict({ state, text: 'INSERT INTO usage_records (id, path) VALUES (1, ?)' }).block, false)
})

await test('不知道的表不拦（宁可漏）', () => {
  const state = { probed: true, tables: { usage_records: ['id', 'path'] } }
  assert.equal(contractVerdict({ state, text: 'INSERT INTO other_table (anything) VALUES (1)' }).block, false)
})

await test('提示里给出账本中的真实列与自省命令', () => {
  const state = { probed: true, tables: { usage_records: ['id', 'path'] } }
  const message = contractMessage([{ table: 'usage_records', column: 'kind' }], state)
  assert.match(message, /usage_records\.kind/)
  assert.match(message, /id, path/)
  assert.match(message, /PRAGMA table_info\(usage_records\)/)
})

console.log(`\ncontract-first: ${passed} passed, ${failed} failed`)
if (failed > 0) process.exit(1)
