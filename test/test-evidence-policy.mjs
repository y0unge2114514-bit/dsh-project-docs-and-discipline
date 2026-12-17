// 按交付类型验收：deck/pptx 必须 file + render + 同尺寸对照，不能拿文字糊弄。
import assert from 'node:assert/strict'
import {
  classifyEvidence,
  evidenceVerdict,
  hasSameSizeComparison,
  missingEvidenceMessage,
  requiredDimensions,
  sameSizeRequired,
} from '../lib/evidence-policy.js'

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

console.log('\nrequiredDimensions: 按交付类型给维度')

await test('deck / pptx / slides 要求 file + render', () => {
  for (const type of ['deck', 'pptx', 'slides', 'presentation']) {
    assert.deepEqual(requiredDimensions(type), ['file', 'render'], `${type} 的维度不对`)
  }
})

await test('文档 / 图片只要 file', () => {
  for (const type of ['doc', 'document', 'markdown', 'image', 'poster']) {
    assert.deepEqual(requiredDimensions(type), ['file'], `${type} 的维度不对`)
  }
})

await test('网站与未知类型退回默认三维度', () => {
  assert.deepEqual(requiredDimensions('website'), ['request', 'file', 'env'])
  assert.deepEqual(requiredDimensions(''), ['request', 'file', 'env'])
  assert.deepEqual(requiredDimensions(undefined), ['request', 'file', 'env'])
  assert.deepEqual(requiredDimensions('something-else'), ['request', 'file', 'env'])
})

await test('只有 deck / pptx / slides 需要同尺寸对照', () => {
  assert.equal(sameSizeRequired('deck'), true)
  assert.equal(sameSizeRequired('pptx'), true)
  assert.equal(sameSizeRequired('image'), false)
  assert.equal(sameSizeRequired(undefined), false)
})

console.log('\nclassifyEvidence: render 维度')

await test('渲染产物描述算 render 证据', () => {
  const found = classifyEvidence('渲染产物 dist/deck.png 128 KB，抽帧 12 张，同尺寸对照 1280×720')
  assert.equal(found.render, true)
  assert.equal(found.file, true)
})

await test('纯文字总结不算 render 证据', () => {
  const found = classifyEvidence('已完成全部页面，内容见 README.md')
  assert.equal(found.render, false)
})

await test('hasSameSizeComparison 识别同尺寸对照', () => {
  assert.equal(hasSameSizeComparison('渲染图 1280×720 与源稿同尺寸对照，逐页检查通过'), true)
  assert.equal(hasSameSizeComparison('same size comparison: 1920x1080 vs 1920x1080'), true)
  assert.equal(hasSameSizeComparison('渲染完成，画面好看'), false)
  assert.equal(hasSameSizeComparison(''), false)
})

console.log('\nevidenceVerdict: deck 缺 render 或同尺寸对照都拒')

await test('deck 只给文件清单仍缺 render 与同尺寸', () => {
  const verdict = evidenceVerdict({
    text: 'dist/deck.pdf 2.4 MB\n-rw-r--r-- 1 u u 2400000 deck.pdf',
    required: ['file', 'render'],
    deliverableType: 'deck',
  })
  assert.equal(verdict.satisfied, false)
  assert.ok(verdict.missing.includes('render'), '应缺 render')
  assert.ok(verdict.missing.includes('same-size'), 'deck 缺同尺寸对照应被列出')
})

await test('deck 给齐渲染与同尺寸对照才通过', () => {
  const verdict = evidenceVerdict({
    text: 'dist/deck.pdf 2.4 MB\n渲染产物 dist/deck.png 1280×720，与源稿同尺寸对照通过',
    required: ['file', 'render'],
    deliverableType: 'deck',
  })
  assert.equal(verdict.satisfied, true)
  assert.deepEqual(verdict.missing, [])
})

await test('非 deck 不强制同尺寸对照', () => {
  const verdict = evidenceVerdict({
    text: 'dist/app.zip 12 KB\n渲染产物 dist/preview.png',
    required: ['file', 'render'],
    deliverableType: 'image',
  })
  assert.equal(verdict.satisfied, true)
})

await test('缺 render 的拒信里点名「渲染」', () => {
  const message = missingEvidenceMessage(['render', 'same-size'])
  assert.match(message, /渲染/)
  assert.match(message, /同尺寸/)
})

console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exitCode = 1
