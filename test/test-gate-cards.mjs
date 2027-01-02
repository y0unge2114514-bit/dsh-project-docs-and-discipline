import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import * as store from '../lib/store.js'
import {
  evaluateGateCard,
  evaluateGateCards,
  evaluateVersionNamingCards,
  gateCardBlockMessage,
  gateCardsListNote,
  gateContextFromTool,
  gatesFile,
  loadGateCards,
  normalizeGateCard,
  readGateCards,
  readGateCardsSync,
  readGateCardsSyncResult,
  removeGateCard,
  saveGateCard,
  saveGateCardDraft,
} from '../lib/gate-cards.js'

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

async function tempStore() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'gate-cards-'))
  await store.createProject(dir, { id: 'demo', title: 'Demo', seed: false })
  return dir
}

await test('normalizeGateCard 校验 id、check 与正则', () => {
  assert.throws(() => normalizeGateCard({ id: 'Bad Id', check: 'tool-regex', pattern: 'x' }), /id/)
  assert.throws(() => normalizeGateCard({ id: 'ok', check: 'unknown', pattern: 'x' }), /check/)
  assert.throws(() => normalizeGateCard({ id: 'ok', check: 'tool-regex', pattern: '(' }), /pattern/)
  const card = normalizeGateCard({ id: 'ok', check: 'command-regex', pattern: 'git tag', flags: 'g' })
  assert.equal(card.flags, '')
})

await test('command-regex 只对 shell 工具的命令命中', () => {
  const card = normalizeGateCard({ id: 'no-tag', check: 'command-regex', pattern: 'git\\s+tag' })
  assert.ok(evaluateGateCard(card, gateContextFromTool('pwsh', { command: 'git tag --list' })))
  assert.equal(evaluateGateCard(card, gateContextFromTool('write', { command: 'git tag --list' })), null)
  assert.equal(evaluateGateCard(card, gateContextFromTool('pwsh', { command: 'git status' })), null)
})

await test('tool-regex、path-regex 与 text-regex 都能命中', () => {
  const toolCard = normalizeGateCard({ id: 'no-write', check: 'tool-regex', pattern: '^write$' })
  assert.ok(evaluateGateCard(toolCard, gateContextFromTool('write', {})))
  assert.equal(evaluateGateCard(toolCard, gateContextFromTool('read', {})), null)

  const pathCard = normalizeGateCard({ id: 'patch-guard', check: 'path-regex', pattern: 'cordis\\.patch\\.yml$' })
  assert.ok(evaluateGateCard(pathCard, gateContextFromTool('write', { path: 'profiles/desktop/cordis.patch.yml' })))
  assert.equal(evaluateGateCard(pathCard, gateContextFromTool('write', { path: 'docs/README.md' })), null)

  const textCard = normalizeGateCard({ id: 'no-old-version', check: 'text-regex', pattern: 'v26\\.12\\.27' })
  assert.ok(evaluateGateCard(textCard, gateContextFromTool('pwsh', { command: 'echo v26.12.27' })))
})

await test('disabled 卡片不参与评估；evaluateGateCards 汇总命中', () => {
  const disabled = normalizeGateCard({ id: 'off', check: 'tool-regex', pattern: '.*', enabled: false })
  const on = normalizeGateCard({ id: 'on', check: 'tool-regex', pattern: '^write$' })
  const result = evaluateGateCards([disabled, on], gateContextFromTool('write', {}))
  assert.equal(result.checked, 1)
  assert.equal(result.blocked.length, 1)
  assert.equal(result.blocked[0].cardId, 'on')
  const message = gateCardBlockMessage(result.blocked)
  assert.match(message, /项目文档面板/)
  assert.match(message, /人类/)
  assert.doesNotMatch(message, /remove_gate_card/)
})

await test('version-naming 卡片走命名校验，失败时带逐项原因', () => {
  const card = normalizeGateCard({ id: 'release-naming', check: 'version-naming', title: '发布命名规范' })
  const naming = {
    version: '26.12.27',
    hostBuild: '20261227-1',
    clientBuild: '20261227-1',
    existingVersions: ['26.12.25', '26.12.25-hotfix.1'],
    now: new Date('2026-12-25T05:00:00Z'),
  }
  const bad = evaluateVersionNamingCards([card], naming)
  assert.equal(bad.ok, false)
  assert.ok(bad.blocked.length === 1)
  assert.match(bad.message, /version_date_not_today/)
  const good = evaluateVersionNamingCards([card], {
    ...naming,
    version: '26.12.25-hotfix.2',
    hostBuild: '20261225-3',
    clientBuild: '20261225-3',
  })
  assert.equal(good.ok, true)
})

await test('空列表提示不暗示 agent 能自行添加生效卡；说明需人类在面板启用、修改或删除', () => {
  const empty = gateCardsListNote(0)
  assert.match(empty, /还没有门禁卡片/)
  assert.match(empty, /停用草案/)
  assert.match(empty, /不会拦截/)
  assert.match(empty, /人类/)
  assert.match(empty, /启用、修改或删除/)
  assert.doesNotMatch(empty, /save_gate_card 添加/)
  const nonempty = gateCardsListNote(1)
  assert.match(nonempty, /version-naming/)
  assert.match(nonempty, /工具调用前拦截/)
})

await test('保存、读取、同步读取、更新与删除卡片', async () => {
  const storeDir = await tempStore()
  const saved = await saveGateCard(storeDir, 'demo', {
    id: 'no-tag',
    title: '不要手写 tag',
    check: 'command-regex',
    pattern: 'git\\s+tag',
    message: '发布由脚本统一打 tag',
    sourceRefs: ['m63038'],
  })
  assert.equal(saved.created, true)
  assert.equal(path.basename(saved.file), 'gates.json')
  const { cards } = await readGateCards(storeDir, 'demo')
  assert.equal(cards.length, 1)
  assert.equal(cards[0].id, 'no-tag')
  assert.equal(readGateCardsSync(storeDir, 'demo').length, 1)
  assert.equal((await loadGateCards(storeDir, 'demo')).length, 1)
  await saveGateCard(storeDir, 'demo', { id: 'no-tag', check: 'command-regex', pattern: 'git\\s+tag', title: '更新后的标题' })
  const updated = readGateCardsSync(storeDir, 'demo')
  assert.equal(updated.length, 1)
  assert.equal(updated[0].title, '更新后的标题')
  assert.ok(updated[0].createdAt)
  const removed = await removeGateCard(storeDir, 'demo', 'no-tag')
  assert.equal(removed.removed, true)
  assert.equal(readGateCardsSync(storeDir, 'demo').length, 0)
  assert.equal((await removeGateCard(storeDir, 'demo', 'no-tag')).removed, false)
  assert.equal(gatesFile(storeDir, 'demo').endsWith(path.join('demo', 'memory', 'gates.json')), true)
})

await test('agent 只能新建停用草案，不能覆盖、启用或删除人类卡片', async () => {
  const storeDir = await tempStore()
  const draft = await saveGateCardDraft(storeDir, 'demo', {
    gate_id: 'agent-draft',
    gate_title: 'agent 草案',
    gate_check: 'tool-regex',
    gate_pattern: '^write$',
    gate_enabled: true,
  })
  assert.equal(draft.draft, true)
  assert.equal(draft.card.enabled, false)
  assert.equal(evaluateGateCards(readGateCardsSync(storeDir, 'demo'), gateContextFromTool('write', {})).blocked.length, 0)

  const human = await saveGateCard(storeDir, 'demo', {
    id: 'human-on',
    title: '人类启用',
    check: 'tool-regex',
    pattern: '^write$',
    enabled: true,
  })
  assert.equal(human.card.enabled, true)
  assert.equal(evaluateGateCards(readGateCardsSync(storeDir, 'demo'), gateContextFromTool('write', {})).blocked.length, 1)
  await assert.rejects(() => saveGateCardDraft(storeDir, 'demo', { id: 'human-on', check: 'tool-regex', pattern: 'x' }), /已存在/)
  assert.equal(readGateCardsSync(storeDir, 'demo').find((card) => card.id === 'human-on').enabled, true)
})

await test('独立 Node 进程并发保存不丢卡、不残留锁', async () => {
  const dir = await tempStore()
  const url = new URL('../lib/gate-cards.js', import.meta.url).href
  const code = [
    `import { saveGateCard } from ${JSON.stringify(url)}`,
    `for (let i = 0; i < 8; i++) {`,
    `  await saveGateCard(process.argv[1], 'demo', { id: process.argv[2] + i, check: 'tool-regex', pattern: '^write$' })`,
    '}',
  ].join('\n')
  try {
    const jobs = ['a', 'b', 'c', 'd'].map(prefix => promisify(execFile)(process.execPath, ['--input-type=module', '-e', code, dir, prefix], { timeout: 20000 }))
    const results = await Promise.allSettled(jobs)
    for (const result of results) if (result.status === 'rejected') throw result.reason
    const cards = await loadGateCards(dir, 'demo')
    assert.equal(new Set(cards.map(card => card.id)).size, 32)
    await assert.rejects(fs.stat(gatesFile(dir, 'demo') + '.lock'), { code: 'ENOENT' })
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
})

await test('并发保存保留全部卡片，坏文件拒绝写入且恢复后队列可用', async () => {
  const dir = await tempStore()
  const file = gatesFile(dir, 'demo')
  const card = (id) => ({ id, check: 'tool-regex', pattern: '^write$' })
  try {
    await Promise.all(Array.from({ length: 12 }, (_, i) => saveGateCard(dir, 'demo', card(`card-${i}`))))
    assert.equal((await loadGateCards(dir, 'demo')).length, 12)
    for (const raw of ['{', '{"cards":42}', '[null]']) {
      await fs.writeFile(file, raw)
      await assert.rejects(saveGateCardDraft(dir, 'demo', card('draft')), /gates.json/)
      assert.equal(await fs.readFile(file, 'utf8'), raw)
    }
    await fs.writeFile(file, '[]')
    await saveGateCardDraft(dir, 'demo', card('draft'))
    assert.equal((await loadGateCards(dir, 'demo'))[0].enabled, false)
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
})

await test('readGateCardsSyncResult: 损坏的 gates.json 报错而不是静默当成空卡片', async () => {
  const storeDir = await tempStore()
  const file = gatesFile(storeDir, 'demo')
  await fs.mkdir(path.dirname(file), { recursive: true })
  await fs.writeFile(file, '{ not json', 'utf8')
  const broken = readGateCardsSyncResult(storeDir, 'demo')
  assert.equal(broken.cards.length, 0)
  assert.ok(typeof broken.error === 'string' && broken.error.includes('解析失败'), '应报告解析失败：' + JSON.stringify(broken.error))
  await fs.writeFile(file, '{"cards": 42}', 'utf8')
  const malformed = readGateCardsSyncResult(storeDir, 'demo')
  assert.ok(typeof malformed.error === 'string' && malformed.error.includes('形态'), '形态不对也要报错')
  await fs.rm(file)
  const missing = readGateCardsSyncResult(storeDir, 'demo')
  assert.equal(missing.error, null, '文件不存在是正常的空卡片')
  assert.equal(readGateCardsSync(storeDir, 'demo').length, 0)
})

await test('gateContextFromTool 覆盖 fl_bash / run_code 的 command 与 code', async () => {
  assert.equal(gateContextFromTool('fl_bash', { command: 'npm install' }).command, 'npm install')
  assert.equal(gateContextFromTool('run_code', { code: 'fs.writeFileSync("a", "x")' }).command, 'fs.writeFileSync("a", "x")')
})

console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed === 0 ? 0 : 1)
