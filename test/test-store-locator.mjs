/**
 * store-locator tests — a profile reset must not silently hide the real store.
 */
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pointerFile, readPointer, resolveStoreDir } from '../lib/store-locator.js'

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

function tempRoot() {
  return mkdtempSync(path.join(tmpdir(), 'pd-locator-'))
}

function optionsFor(root) {
  return {
    env: { DSH_HOME: path.join(root, 'profile'), DSH_PROJECT_DOCS_POINTER: path.join(root, 'pointer.json') },
    cwd: root,
    home: path.join(root, 'home'),
  }
}

console.log('test-store-locator.mjs')

await test('显式 storeDir 优先并被记录到稳定指针', () => {
  const root = tempRoot()
  try {
    const opts = optionsFor(root)
    const real = path.join(root, 'real-store')
    const result = resolveStoreDir({ storeDir: real }, opts)
    assert.equal(result.storeDir, path.resolve(real))
    assert.equal(result.source, 'config')
    assert.equal(result.pointerFile, pointerFile(opts))
    assert.equal(readPointer(result.pointerFile)?.storeDir, path.resolve(real))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

await test('配置缺失、默认库为空而指针库有项目时回退指针库', () => {
  const root = tempRoot()
  try {
    const opts = optionsFor(root)
    const real = path.join(root, 'real-store')
    mkdirSync(path.join(real, 'projects', 'p1'), { recursive: true })
    writeFileSync(pointerFile(opts), JSON.stringify({ storeDir: real }), 'utf8')
    const result = resolveStoreDir({}, opts)
    assert.equal(result.storeDir, path.resolve(real))
    assert.equal(result.source, 'pointer')
    assert.equal(result.fallbackFrom, path.resolve(opts.env.DSH_HOME, 'project-docs'))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

await test('默认库已有项目时不回退到指针库', () => {
  const root = tempRoot()
  try {
    const opts = optionsFor(root)
    const defaultDir = path.join(opts.env.DSH_HOME, 'project-docs')
    const pointerStore = path.join(root, 'old-store')
    mkdirSync(path.join(defaultDir, 'projects', 'p1'), { recursive: true })
    mkdirSync(path.join(pointerStore, 'projects', 'p2'), { recursive: true })
    writeFileSync(pointerFile(opts), JSON.stringify({ storeDir: pointerStore }), 'utf8')
    const result = resolveStoreDir({}, opts)
    assert.equal(result.storeDir, path.resolve(defaultDir))
    assert.equal(result.source, 'default')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

await test('指针损坏或指向空库时回落默认库', () => {
  const root = tempRoot()
  try {
    const opts = optionsFor(root)
    writeFileSync(pointerFile(opts), '{not-json', 'utf8')
    const broken = resolveStoreDir({}, opts)
    assert.equal(broken.source, 'default')
    assert.equal(broken.storeDir, path.resolve(opts.env.DSH_HOME, 'project-docs'))

    writeFileSync(pointerFile(opts), JSON.stringify({ storeDir: path.join(root, 'empty') }), 'utf8')
    const empty = resolveStoreDir({}, opts)
    assert.equal(empty.source, 'default')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

await test('显式改到新的空库仍然优先并更新指针', () => {
  const root = tempRoot()
  try {
    const opts = optionsFor(root)
    const old = path.join(root, 'old-store')
    const fresh = path.join(root, 'fresh-store')
    mkdirSync(path.join(old, 'projects', 'p1'), { recursive: true })
    writeFileSync(pointerFile(opts), JSON.stringify({ storeDir: old }), 'utf8')
    const result = resolveStoreDir({ storeDir: fresh }, opts)
    assert.equal(result.storeDir, path.resolve(fresh))
    assert.equal(result.source, 'config')
    assert.equal(readPointer(pointerFile(opts))?.storeDir, path.resolve(fresh))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) {
  for (const item of failures) console.error(`\n[${item.name}]\n${item.error instanceof Error ? item.error.stack : item.error}`)
}
process.exit(failed > 0 ? 1 : 0)
