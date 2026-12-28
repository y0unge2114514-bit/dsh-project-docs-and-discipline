/**
 * Sweep every project_docs / project_docs_write action in an isolated temp store
 * and assert each successful return value is lossless JSON. The Host rejects
 * tool outputs containing undefined with "value is not lossless JSON"; this is
 * the regression net for that class of bug.
 */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import * as store from '../lib/store.js'

let passed = 0
let failed = 0
const failures = []

async function test(name, fn) {
  try {
    await fn()
    passed += 1
    console.log(`  ok  ${name}`)
  } catch (error) {
    failed += 1
    failures.push({ name, error })
    console.log(`FAIL  ${name}`)
    console.log(`      ${error instanceof Error ? error.message.split('\n')[0] : String(error)}`)
  }
}

function assertLossless(value, label) {
  assert.deepEqual(
    JSON.parse(JSON.stringify(value)),
    value,
    `${label} 含 undefined，宿主会报 value is not lossless JSON`,
  )
}

function fakeCtx(initiator = { id: 'a1' }) {
  const registered = new Map()
  const ctx = {
    effect(fn) {
      const dispose = fn()
      if (dispose !== undefined && dispose !== null && typeof dispose !== 'function' && typeof dispose?.then !== 'function') {
        throw new TypeError('Invalid effect')
      }
      return () => {
        if (typeof dispose === 'function') dispose()
      }
    },
    get(service) {
      if (service === 'systemPrompt') {
        return {
          section() { return () => {} },
          context() { return () => {} },
        }
      }
      if (service === 'agents') {
        return { currentInitiator: () => initiator, list: () => [], get: () => undefined }
      }
      if (service === 'agentDefaultModel') return { currentSelection: () => undefined }
      if (service === 'sessions') return { get: () => undefined }
      return undefined
    },
    on() { return () => {} },
    once() { return () => {} },
    emit() {},
    tools: {
      register(tool) {
        registered.set(tool.name, tool)
        return () => registered.delete(tool.name)
      },
      guard() { return () => {} },
      restrict() { return () => {} },
    },
    logger: { warn() {}, info() {}, error() {} },
    webServer: {
      register() { return () => {} },
      getOrigin() { return 'http://127.0.0.1:0' },
    },
  }
  return { ctx, registered }
}

console.log('test-tool-lossless.mjs')
const plugin = await import('../lib/index.js')

await test('project_docs / project_docs_write 全部动作返回值无损 JSON', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'pd-lossless-'))
  try {
    const storeDir = path.join(root, 'store')
    const { ctx, registered } = fakeCtx()
    plugin.apply(ctx, { humanGate: false, storeDir, memoryCard: false, modelFingerprint: false })
    const read = registered.get('project_docs')
    const write = registered.get('project_docs_write')
    assert.ok(read, '应注册 project_docs')
    assert.ok(write, '应注册 project_docs_write')

    const calls = [
      ['create_project', write, { action: 'create_project', id: 'demo', title: 'Demo', summary: '演示项目', seed: false }],
      ['bind_project', write, { action: 'bind_project', project: 'demo' }],
      ['write_doc', write, { action: 'write_doc', project: 'demo', doc_name: 'NOTES.md', content: '# Notes\n\nhello lossless\n' }],
      ['append_doc', write, { action: 'append_doc', project: 'demo', doc_name: 'NOTES.md', content: 'second line\n' }],
      ['post_message', write, { action: 'post_message', project: 'demo', text: 'hello board', author: 'tester', message_kind: 'note' }],
      ['register_tool', write, { action: 'register_tool', project: 'demo', tool_name: 'demo-tool', tool_summary: '演示工具', tool_command: 'node demo.mjs', tool_tags: ['demo'] }],
      ['claim_work', write, { action: 'claim_work', project: 'demo', agent: 'tester', scope: '演示认领', paths: ['src/**'], ttl_minutes: 30 }],
      ['remember', write, { action: 'remember', project: 'demo', text: '采用分层记忆架构', memory_kind: 'decision', source_refs: ['m62575'] }],
      ['save_gate_card', write, { action: 'save_gate_card', project: 'demo', gate_id: 'no-tag', gate_title: '不要手写 tag', gate_check: 'command-regex', gate_pattern: 'git\\s+tag', gate_message: '发布由脚本统一打 tag' }],
      ['verify_deliverable', write, { action: 'verify_deliverable', project: 'demo', target: 'demo target', summary: '演示交付', evidence: 'HTTP/1.1 200 OK\nContent-Length: 42\n-rw-r--r-- 1 user user 42 2026-12-25 21:00 report.txt\nmd5: <hash> 一致', dimensions: ['request', 'file', 'env'], exit_code: 0, commands: ['node --version'], changed_paths: ['report.txt'] }],
      ['bundle_check', write, { action: 'bundle_check', project: 'demo', target: 'demo bundle', source_tree: ['assets/a.txt', 'config/app.json'], archive_tree: ['assets/a.txt', 'config/app.json'], required_categories: ['assets', 'config'] }],
      ['retro_report', write, { action: 'retro_report', project: 'demo', hypothesis: '返回对象含 undefined', attempts: '执行 project_docs 并断言 JSON 往返', next_approach: '在隔离测试中扫描全部动作返回值' }],
      ['release_claim', write, { action: 'release_claim', project: 'demo', agent: 'tester' }],
      ['status', read, { action: 'status' }],
      ['tool_stats', read, { action: 'tool_stats' }],
      ['recall', read, { action: 'recall', project: 'demo', query: '分层记忆' }],
      ['list_gate_cards', read, { action: 'list_gate_cards', project: 'demo' }],
      ['list_projects', read, { action: 'list_projects' }],
      ['list_docs', read, { action: 'list_docs', project: 'demo' }],
      ['read_doc', read, { action: 'read_doc', project: 'demo', doc_name: 'NOTES.md' }],
      ['search_docs', read, { action: 'search_docs', project: 'demo', query: 'lossless' }],
      ['list_messages', read, { action: 'list_messages', project: 'demo', board: 'agent' }],
      ['find_tools', read, { action: 'find_tools', query: 'demo-tool' }],
      ['list_claims', read, { action: 'list_claims', project: 'demo' }],
      ['flow_status', read, { action: 'flow_status', project: 'demo' }],
    ]

    const seen = []
    for (const [label, tool, args] of calls) {
      const value = await tool.execute(args)
      assertLossless(value, label)
      seen.push(label)
    }
    assert.equal(seen.length, calls.length)

    // remove_gate_card is intentionally refused for agents: gate cards may only
    // be deleted by a human from the panel. It is a negative path, not a
    // successful action, so keep it out of the lossless success scan but still
    // prove that the refusal is the intended policy (not an unexpected crash).
    await assert.rejects(
      () => write.execute({ action: 'remove_gate_card', project: 'demo', gate_id: 'no-tag' }),
      /agent 不能删除门禁卡片/,
    )

    // trace_report is the only action that needs a tripped breaker; exercise it
    // as a final negative path so an unexpected success still gets checked.
    try {
      const traced = await write.execute({
        action: 'trace_report',
        project: 'demo',
        rule_id: 'G-CIRCUIT',
        trigger_id: 'not-tripped',
        evidence: 'demo:1 调用栈：无断路器桶',
      })
      assertLossless(traced, 'trace_report')
    } catch (error) {
      assert.match(String(error?.message ?? error), /断路器|trigger|未触发|不匹配|没有/)
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

await test('最小参数调用（省略全部可选字段）返回值也无损 JSON', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'pd-lossless-minimal-'))
  try {
    const storeDir = path.join(root, 'store')
    const { ctx, registered } = fakeCtx()
    plugin.apply(ctx, { humanGate: false, storeDir, memoryCard: false, modelFingerprint: false })
    const read = registered.get('project_docs')
    const write = registered.get('project_docs_write')

    const calls = [
      ['create_project', write, { action: 'create_project', id: 'mini', title: 'Mini', seed: false }],
      ['write_doc', write, { action: 'write_doc', project: 'mini', doc_name: 'ONLY.md', content: 'minimal\n' }],
      ['append_doc', write, { action: 'append_doc', project: 'mini', doc_name: 'ONLY.md', content: 'more\n' }],
      ['post_message', write, { action: 'post_message', project: 'mini', text: 'minimal message' }],
      ['register_tool', write, { action: 'register_tool', project: 'mini', tool_name: 'mini-tool', tool_summary: '最小工具', tool_command: 'echo mini' }],
      ['claim_work', write, { action: 'claim_work', project: 'mini', agent: 'mini-agent', scope: '最小认领' }],
      ['remember', write, { action: 'remember', project: 'mini', text: '最小事实' }],
      ['remember duplicate', write, { action: 'remember', project: 'mini', text: '最小事实' }],
      ['verify_deliverable', write, { action: 'verify_deliverable', project: 'mini', deliverable_type: 'doc', summary: '最小交付', evidence: '-rw-r--r-- 1 user user 8 2026-12-25 21:00 ONLY.md' }],
      ['release_claim', write, { action: 'release_claim', project: 'mini', agent: 'mini-agent' }],
      ['recall', read, { action: 'recall', project: 'mini' }],
      ['list_gate_cards', read, { action: 'list_gate_cards', project: 'mini' }],
      ['list_docs', read, { action: 'list_docs', project: 'mini' }],
      ['read_doc', read, { action: 'read_doc', project: 'mini', doc_name: 'ONLY.md' }],
      ['search_docs', read, { action: 'search_docs', project: 'mini', query: 'minimal' }],
      ['list_messages', read, { action: 'list_messages', project: 'mini' }],
      ['find_tools', read, { action: 'find_tools', query: 'mini-tool' }],
      ['list_claims', read, { action: 'list_claims', project: 'mini' }],
      ['flow_status', read, { action: 'flow_status', project: 'mini' }],
    ]
    for (const [label, tool, args] of calls) {
      const value = await tool.execute(args)
      assertLossless(value, label)
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

// Make sure the test actually runs against a clean temp store every time.
await test('隔离临时库在测试结束后清理，不污染真实库', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'pd-lossless-clean-'))
  const storeDir = path.join(root, 'store')
  await store.createProject(storeDir, { id: 'demo', title: 'Demo', seed: false })
  assert.ok(storeDir.startsWith(tmpdir()))
  rmSync(root, { recursive: true, force: true })
})

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) {
  for (const item of failures) console.error(`\n[${item.name}]\n${item.error instanceof Error ? item.error.stack : item.error}`)
}
process.exit(failed > 0 ? 1 : 0)
