// 机器取证：插件自己观测，不再相信文字。
import assert from 'node:assert/strict'
import {
  judgeDimensions,
  missingObservationMessage,
  normalizeChecks,
  observationReport,
  observeAll,
} from '../lib/evidence-observer.js'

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

const fileSpec = { kind: 'file', path: 'dist/app.js' }
const httpSpec = { kind: 'http', url: 'http://127.0.0.1:5993/api/state', expect: 200 }
const sameSpec = { kind: 'same', path: 'dist/app.js', path_b: 'remote/app.js' }

await test('合法的三类 check 都能规范化', () => {
  const { checks, errors } = normalizeChecks([fileSpec, httpSpec, sameSpec])
  assert.deepEqual(errors, [])
  assert.equal(checks.length, 3)
  assert.equal(checks[0].dimension, 'file')
  assert.equal(checks[1].dimension, 'request')
  assert.equal(checks[2].dimension, 'env')
})

await test('缺 path / url 的 check 报错而不是静默丢弃', () => {
  const { checks, errors } = normalizeChecks([{ kind: 'file' }, { kind: 'http' }, { kind: 'blob' }])
  assert.equal(checks.length, 0)
  assert.equal(errors.length, 3)
  assert.match(errors[0], /path/)
  assert.match(errors[1], /url/)
  assert.match(errors[2], /kind/)
})

await test('非法 dimension 直接报错', () => {
  const { errors } = normalizeChecks([{ kind: 'file', path: 'a.js', dimension: 'vibes' }])
  assert.equal(errors.length, 1)
  assert.match(errors[0], /dimension/)
})

await test('观测一个存在的文件：大小与 md5 都记下来', async () => {
  const deps = {
    statFile: async () => ({ size: 4096, mtimeMs: 1700000000000 }),
    hashFile: async () => 'abc123',
  }
  const [observation] = await observeAll([fileSpec], deps)
  assert.equal(observation.exists, true)
  assert.equal(observation.size, 4096)
  assert.equal(observation.md5, 'abc123')
})

await test('观测一个不存在的文件：exists=false 且带原因', async () => {
  const deps = {
    statFile: async () => null,
    hashFile: async () => '',
  }
  const [observation] = await observeAll([fileSpec], deps)
  assert.equal(observation.exists, false)
  assert.match(observation.error, /不存在/)
})

await test('观测两处哈希一致', async () => {
  const deps = {
    statFile: async () => ({ size: 10, mtimeMs: 1 }),
    hashFile: async () => 'same-hash',
  }
  const [observation] = await observeAll([sameSpec], deps)
  assert.equal(observation.equal, true)
})

await test('两处哈希不一致', async () => {
  let index = 0
  const deps = {
    statFile: async () => ({ size: 10, mtimeMs: 1 }),
    hashFile: async () => {
      index += 1
      return index === 1 ? 'aaa' : 'bbb'
    },
  }
  const [observation] = await observeAll([sameSpec], deps)
  assert.equal(observation.equal, false)
})

await test('200 满足 request 维度', async () => {
  const deps = { request: async () => ({ status: 200, headers: { etag: '"x"' }, bytes: 1234 }) }
  const observations = await observeAll([httpSpec], deps)
  const verdict = judgeDimensions({ dimensions: ['request'], observations })
  assert.equal(verdict.satisfied, true)
})

await test('401 且没写 expect：request 维度不通过（这就是事故里那条「真实的 401」）', async () => {
  const deps = { request: async () => ({ status: 401, headers: {}, bytes: 12 }) }
  const observations = await observeAll([{ kind: 'http', url: httpSpec.url }], deps)
  const verdict = judgeDimensions({ dimensions: ['request'], observations })
  assert.equal(verdict.satisfied, false)
  assert.deepEqual(verdict.missing, ['request'])
})

await test('401 且显式 expect:401：算如实观测通过', async () => {
  const deps = { request: async () => ({ status: 401, headers: {}, bytes: 12 }) }
  const observations = await observeAll([{ kind: 'http', url: httpSpec.url, expect: 401 }], deps)
  const verdict = judgeDimensions({ dimensions: ['request'], observations })
  assert.equal(verdict.satisfied, true)
})

await test('请求根本不通且没写 expect:unreachable：不通过', async () => {
  const deps = { request: async () => ({ status: null, headers: {}, bytes: null, error: 'ECONNREFUSED' }) }
  const observations = await observeAll([{ kind: 'http', url: httpSpec.url }], deps)
  assert.equal(judgeDimensions({ dimensions: ['request'], observations }).satisfied, false)
})

await test('请求不通但显式 expect:unreachable：算如实观测', async () => {
  const deps = { request: async () => ({ status: null, headers: {}, bytes: null, error: 'ECONNREFUSED' }) }
  const observations = await observeAll([{ kind: 'http', url: httpSpec.url, expect: 'unreachable' }], deps)
  assert.equal(judgeDimensions({ dimensions: ['request'], observations }).satisfied, true)
})

await test('零字节文件不满足 file 维度', async () => {
  const deps = { statFile: async () => ({ size: 0, mtimeMs: 1 }), hashFile: async () => 'empty' }
  const observations = await observeAll([fileSpec], deps)
  assert.equal(judgeDimensions({ dimensions: ['file'], observations }).satisfied, false)
})

await test('三个维度齐全才整体通过', async () => {
  const deps = {
    statFile: async () => ({ size: 10, mtimeMs: 1 }),
    hashFile: async () => 'h',
    request: async () => ({ status: 200, headers: {}, bytes: 10 }),
  }
  const observations = await observeAll([fileSpec, httpSpec, sameSpec], deps)
  const verdict = judgeDimensions({ dimensions: ['request', 'file', 'env'], observations })
  assert.equal(verdict.satisfied, true)
})

await test('报告里带字节数与状态行', async () => {
  const deps = {
    statFile: async () => ({ size: 2048, mtimeMs: 1 }),
    hashFile: async () => 'deadbeef',
    request: async () => ({ status: 404, headers: {}, bytes: 5 }),
  }
  const observations = await observeAll([fileSpec, httpSpec], deps)
  const report = observationReport(observations)
  assert.match(report, /2048 B/)
  assert.match(report, /HTTP 404/)
  assert.match(report, /md5=deadbeef/)
})

await test('缺失说明教怎么填 checks，并允许如实报告失败', () => {
  const message = missingObservationMessage(['request', 'file'], ['checks[0]（http）缺少有效的 url'])
  assert.match(message, /机器取证未通过/)
  assert.match(message, /kind:"http"/)
  assert.match(message, /未实测/)
})

await test('render 维度可声明：file check 指定 dimension:render 即算渲染产物', async () => {
  const deps = {
    statFile: async () => ({ size: 4096, mtimeMs: 1 }),
    hashFile: async () => 'renderhash',
  }
  const { checks, errors } = normalizeChecks([{ kind: 'file', path: 'dist/deck.png', dimension: 'render' }])
  assert.deepEqual(errors, [])
  assert.equal(checks[0].dimension, 'render')
  const observations = await observeAll(checks, deps)
  const verdict = judgeDimensions({ dimensions: ['render'], observations })
  assert.equal(verdict.satisfied, true)
  assert.equal(verdict.perDimension.render.passed, 1)
})

await test('collectArtifactFacts：收集 md5 与退出码（全过 0，有失败 1）', async () => {
  const { collectArtifactFacts } = await import('../lib/evidence-observer.js')
  const deps = {
    statFile: async () => ({ size: 10, mtimeMs: 1 }),
    hashFile: async () => 'abc123',
    request: async () => ({ status: 200, headers: {}, bytes: 10 }),
  }
  const good = await observeAll([fileSpec, sameSpec, httpSpec], deps)
  const facts = collectArtifactFacts(good)
  assert.equal(facts.exit_code, 0)
  assert.equal(facts.artifact_hashes['dist/app.js'], 'abc123')
  assert.equal(facts.artifact_hashes['remote/app.js'], 'abc123')

  const bad = await observeAll([fileSpec], { statFile: async () => null, hashFile: async () => '' })
  assert.equal(collectArtifactFacts(bad).exit_code, 1)
})

await test('auditEvidence 带出 artifact_hashes 与 exit_code', async () => {
  const { auditEvidence } = await import('../lib/behaviour-guards.js')
  const deps = {
    statFile: async () => ({ size: 4096, mtimeMs: 1 }),
    hashFile: async () => 'hash-render',
  }
  const audit = await auditEvidence({
    checks: [
      { kind: 'file', path: 'dist/deck.png', dimension: 'render' },
      { kind: 'file', path: 'dist/deck.pdf', dimension: 'file' },
    ],
    deps,
    dimensionText: ['file', 'render'],
  })
  assert.equal(audit.message, '')
  assert.equal(audit.exit_code, 0)
  assert.equal(audit.artifact_hashes['dist/deck.png'], 'hash-render')
  assert.equal(audit.artifact_hashes['dist/deck.pdf'], 'hash-render')

  const failing = await auditEvidence({
    checks: [{ kind: 'file', path: 'dist/missing.png', dimension: 'render' }],
    deps: { statFile: async () => null, hashFile: async () => '' },
    dimensionText: ['render'],
  })
  assert.notEqual(failing.message, '')
  assert.equal(failing.exit_code, 1)
  assert.deepEqual(failing.artifact_hashes, {})
})

console.log(`\nevidence-observer: ${passed} passed, ${failed} failed`)
if (failed > 0) process.exit(1)
