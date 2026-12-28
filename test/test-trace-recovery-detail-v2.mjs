import assert from 'node:assert/strict'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { emptyState, isWriteBlocked, recordFailure, traceEvidence, tryClear } from '../lib/circuit-breaker.js'
import * as plugin from '../lib/index.js'

function tripped() {
  let state = emptyState()
  state = recordFailure(state, { fingerprint: 'same failure', at: '2026-12-21T00:00:00.000Z' }).state
  return recordFailure(state, { fingerprint: 'same failure', at: '2026-12-21T00:00:05.000Z' }).state
}

const incomplete = 'Program.cs:2841 只读取 configs.zip'
assert.equal(traceEvidence(incomplete).ok, true)
const rejected = tryClear(tripped(), incomplete)
assert.equal(rejected.cleared, false)
assert.deepEqual(rejected.missing, ['失败因果说明'])
assert.match(rejected.fix, /Program\.cs:2841/)
assert.match(rejected.fix, /→/)
assert.equal(isWriteBlocked(rejected.state), true)

const complete = 'Program.cs:2841 读取 configs.zip → 包内缺少 assets/kubejs → 游戏资源加载失败'
const cleared = tryClear(tripped(), complete)
assert.equal(cleared.cleared, true)
assert.equal(isWriteBlocked(cleared.state), false)

function fakeCtx(agent) {
  const registered = new Map()
  const handlers = []
  const cleanups = []
  const ctx = {
    effect(fn) { const cleanup = fn(); if (typeof cleanup === 'function') cleanups.push(cleanup); return () => {} },
    get(name) {
      if (name === 'agents') return { currentInitiator: () => agent, list: () => [], get: () => agent }
      if (name === 'systemPrompt') return { section: () => () => {}, context: () => () => {} }
      if (name === 'sessions') return { get: () => undefined }
      if (name === 'agentDefaultModel') return { currentSelection: () => undefined }
      return undefined
    },
    on(name, fn) { handlers.push({ name, fn }); return () => {} },
    once() { return () => {} },
    emit() {},
    tools: {
      register(tool) { registered.set(tool.name, tool); return () => registered.delete(tool.name) },
      guard() { return () => {} },
      restrict() { return () => {} },
    },
    webServer: { register: () => () => {}, getOrigin: () => 'http://127.0.0.1:0' },
    logger: { warn() {}, info() {}, error() {} },
  }
  return { ctx, registered, handlers, cleanup: () => cleanups.forEach((fn) => fn()) }
}

const dir = await mkdtemp(join(tmpdir(), 'trace-recovery-detail-'))
let firstCleanup = () => {}
let nextCleanup = () => {}
try {
  const agent = { id: 'trace-detail-agent', steer() {} }
  const first = fakeCtx(agent)
  firstCleanup = first.cleanup
  const { ctx, registered, handlers } = first
  plugin.apply(ctx, { humanGate: false, storeDir: dir, disciplineGuard: false, projectBinding: false, planGate: false, claimGuard: false, requireDocsBeforeWrite: false, skillGate: false })
  const writeTool = registered.get('project_docs_write')
  await writeTool.execute({ action: 'create_project', id: 'trace-detail', title: 'Trace detail', root: dir })
  const observers = handlers.filter(({ name }) => name === 'tools/result')
  for (const [callId, filePath] of [['a-1', 'lib/a.js'], ['a-2', 'lib/a.js'], ['b-1', 'lib/b.js'], ['b-2', 'lib/b.js']]) {
    const execution = { agent, name: 'write', callId, arguments: { file_path: filePath, content: 'x' } }
    for (const { fn } of observers) await fn(execution, { isError: true, content: [{ type: 'text', text: 'Error: same fixture failure' }] })
  }
  const files = await readdir(join(dir, '.breakers'))
  assert.equal(files.length, 2)
  const triggerAt = '2026-12-21T00:00:00.000Z'
  for (const file of files) {
    const filePath = join(dir, '.breakers', file)
    const state = JSON.parse(await readFile(filePath, 'utf8'))
    state.tripped.at = triggerAt
    await writeFile(filePath, `${JSON.stringify(state, null, 2)}\n`, 'utf8')
  }
  const states = await Promise.all(files.map(async (file) => JSON.parse(await readFile(join(dir, '.breakers', file), 'utf8'))))
  assert.equal(states[0].tripped.fingerprint, states[1].tripped.fingerprint)
  const triggerId = `${states[0].tripped.fingerprint}@${states[0].tripped.at}`
  const next = fakeCtx(agent)
  nextCleanup = next.cleanup
  plugin.apply(next.ctx, { humanGate: false, storeDir: dir, disciplineGuard: false, projectBinding: false, planGate: false, claimGuard: false, requireDocsBeforeWrite: false, skillGate: false })
  const nextWriteTool = next.registered.get('project_docs_write')
  const missingTarget = await nextWriteTool.execute({ action: 'trace_report', project: 'trace-detail', trigger_id: triggerId, evidence: complete }).then(() => null, (caught) => caught)
  assert.ok(missingTarget)
  assert.match(missingTarget.message, /多个目标桶/)
  const incompleteError = await nextWriteTool.execute({ action: 'trace_report', project: 'trace-detail', trigger_id: triggerId, target: 'lib/a.js', evidence: incomplete }).then(() => null, (caught) => caught)
  assert.ok(incompleteError)
  assert.match(incompleteError.message, /缺少：失败因果说明/)
  const cleared = await nextWriteTool.execute({ action: 'trace_report', project: 'trace-detail', trigger_id: triggerId, target: 'lib/a.js', evidence: complete })
  assert.deepEqual(cleared.targets, ['file:lib/a.js'])
  const after = await Promise.all(files.map(async (file) => JSON.parse(await readFile(join(dir, '.breakers', file), 'utf8'))))
  assert.equal(after.filter((state) => state.tripped === null).length, 1)
  assert.equal(after.filter((state) => state.tripped !== null).length, 1)
} finally {
  firstCleanup()
  nextCleanup()
  await rm(dir, { recursive: true, force: true })
}

console.log('trace recovery detail v2: helper + exact single-bucket recovery checks passed')
