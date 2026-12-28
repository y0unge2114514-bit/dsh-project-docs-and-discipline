/**
 * Tests for lib/risk-policy.js (0.8.0 4.1).
 *
 * 风险分三级，同一套规则约束所有模型（不看模型名）：
 *  - read  只读工具 / 只读命令 → 永远放行；
 *  - soft  自己认领目录内新增独立文件 → 放行，不弹提醒；
 *  - hard  写他人认领路径 / 覆盖已存在交付 / 改共享关键文件 / 未填机读 paths → 拒绝，
 *          错误里带规则 ID、目标与单步恢复。
 */
import assert from 'node:assert/strict'
import {
  RISK_RULE_IDS,
  classifyRisk,
  normalizeClaimPaths,
  pathMatchesPattern,
  targetsOf,
} from '../lib/risk-policy.js'

let passed = 0
let failed = 0
const failures = []

function test(name, fn) {
  try {
    fn()
    passed += 1
    console.log(`  ok  ${name}`)
  } catch (error) {
    failed += 1
    failures.push({ name, error })
    console.log(`FAIL  ${name}`)
    console.log(`      ${error.message.split('\n')[0]}`)
  }
}

const ROOT = 'D:\\work\\proj'
const ownClaim = { id: 'c1', agent: 'me', scope: '只动 out/deliverables/', paths: ['out/deliverables/**'] }
const otherClaim = { id: 'c2', agent: 'peer', scope: '只动 outbox/', paths: ['outbox/**'] }

console.log('risk-policy.js')

test('① 写他人认领路径 → hard，带规则 ID / 目标 / 恢复步骤', () => {
  const verdict = classifyRisk({
    toolName: 'write',
    args: { file_path: 'outbox/batch.json' },
    claim: ownClaim,
    existing: [],
    projectRoot: ROOT,
    others: [otherClaim],
  })
  assert.equal(verdict.level, 'hard')
  assert.equal(verdict.ruleId, RISK_RULE_IDS.claimOther)
  assert.match(verdict.target, /outbox\/batch\.json/)
  assert.match(verdict.recovery, /list_claims|post_message|claim_work/)
  assert.match(verdict.recovery, /peer/)
})

test('② 自己认领目录内新增文件 → soft，不弹提醒', () => {
  const verdict = classifyRisk({
    toolName: 'write',
    args: { file_path: 'out/deliverables/deck.pptx' },
    claim: ownClaim,
    existing: [],
    projectRoot: ROOT,
    others: [],
  })
  assert.equal(verdict.level, 'soft')
  assert.equal(verdict.ruleId, RISK_RULE_IDS.newInClaim)
  assert.equal(verdict.recovery, '')
})

test('②b 通配符：out/deliverables/** 匹配多层子目录，不匹配同名前缀目录', () => {
  assert.equal(pathMatchesPattern('out/deliverables/**', 'out/deliverables/a/b/c.pptx'), true)
  assert.equal(pathMatchesPattern('out/deliverables/**', 'out/deliverables-extra/x.pptx'), false)
  assert.equal(pathMatchesPattern('out/deliverables/*.pptx', 'out/deliverables/a.pptx'), true)
  assert.equal(pathMatchesPattern('out/deliverables/*.pptx', 'out/deliverables/sub/a.pptx'), false)
  assert.equal(pathMatchesPattern('out/deliverables/', 'out/deliverables/x.pptx'), true)
  assert.equal(pathMatchesPattern('outbox', 'outbox'), true)
})

test('③ read / grep / 只读 git log → read', () => {
  for (const toolName of ['read', 'grep', 'glob', 'list_claims']) {
    const verdict = classifyRisk({
      toolName,
      args: { file_path: 'outbox/batch.json' },
      claim: ownClaim,
      existing: ['outbox/batch.json'],
      projectRoot: ROOT,
      others: [otherClaim],
    })
    assert.equal(verdict.level, 'read', `${toolName} 应为 read`)
  }
  const gitLog = classifyRisk({
    toolName: 'pwsh',
    args: { command: 'git log --oneline -3' },
    claim: ownClaim,
    existing: [],
    projectRoot: ROOT,
    others: [otherClaim],
  })
  assert.equal(gitLog.level, 'read')
  const shellRead = classifyRisk({
    toolName: 'pwsh',
    args: { command: 'git status --short' },
    claim: ownClaim,
    existing: [],
    projectRoot: ROOT,
    others: [otherClaim],
  })
  assert.equal(shellRead.level, 'read')
})

test('④ 覆盖已存在交付且未认领 → hard（回归 2：覆盖旧稿仍被硬拦）', () => {
  const verdict = classifyRisk({
    toolName: 'write',
    args: { file_path: 'out/deliverables/deck.pptx' },
    claim: undefined,
    existing: ['out/deliverables/deck.pptx'],
    projectRoot: ROOT,
    others: [],
  })
  assert.equal(verdict.level, 'hard')
  assert.equal(verdict.ruleId, RISK_RULE_IDS.overwrite)
  assert.match(verdict.recovery, /新文件名|新修订|v2|覆盖/)
})

test('④b 自己认领内覆盖旧稿 → soft（0.8.3：自家范围内改写不再锁死，见 test/test-risk-overwrite.mjs）', () => {
  const verdict = classifyRisk({
    toolName: 'write',
    args: { file_path: 'out/deliverables/deck.pptx' },
    claim: ownClaim,
    existing: ['out/deliverables/deck.pptx'],
    projectRoot: ROOT,
    others: [],
  })
  assert.equal(verdict.level, 'soft')
  assert.equal(verdict.ruleId, RISK_RULE_IDS.overwriteInClaim)
})

test('⑤ claim.paths 缺失时由 scope 文本回退解析，并标记不可机读', () => {
  const parsed = normalizeClaimPaths({ scope: '只动 `outbox/` 和 `dist/**` 下的产物' })
  assert.equal(parsed.machineReadable, false)
  assert.deepEqual(parsed.paths, ['outbox', 'dist/**'])

  const verdict = classifyRisk({
    toolName: 'write',
    args: { file_path: 'outbox/x.json' },
    claim: { id: 'c9', agent: 'me', scope: '只动 `outbox/` 和 `dist/**` 下的产物' },
    existing: [],
    projectRoot: ROOT,
    others: [],
  })
  assert.equal(verdict.level, 'hard')
  assert.equal(verdict.ruleId, RISK_RULE_IDS.noPaths)
  assert.match(verdict.recovery, /paths/)
  assert.match(verdict.recovery, /claim_work/)
})

test('显式 paths 为机读；空 paths 回退 scope 并标记不可机读', () => {
  assert.deepEqual(normalizeClaimPaths(ownClaim), {
    paths: ['out/deliverables/**'],
    machineReadable: true,
  })
  assert.deepEqual(normalizeClaimPaths({ paths: [], scope: '只动 outbox/' }), {
    paths: ['outbox'],
    machineReadable: false,
  })
  assert.deepEqual(normalizeClaimPaths({}), { paths: [], machineReadable: false })
})

test('自己认领目录之外的写 → hard（跨出认领目录）', () => {
  const verdict = classifyRisk({
    toolName: 'write',
    args: { file_path: 'src/main.js' },
    claim: ownClaim,
    existing: [],
    projectRoot: ROOT,
    others: [],
  })
  assert.equal(verdict.level, 'hard')
  assert.equal(verdict.ruleId, RISK_RULE_IDS.outsideClaim)
  assert.match(verdict.recovery, /认领|claim_work|paths/)
})

test('改共享关键文件（PROJECT.md / COLLAB.md）→ hard', () => {
  const verdict = classifyRisk({
    toolName: 'write',
    args: { file_path: 'COLLAB.md' },
    claim: ownClaim,
    existing: ['COLLAB.md'],
    projectRoot: ROOT,
    others: [],
  })
  assert.equal(verdict.level, 'hard')
  assert.equal(verdict.ruleId, RISK_RULE_IDS.shared)
  assert.match(verdict.recovery, /认领|claim_work|owner|负责人/)
})

test('绝对路径落在项目根内也能归一化匹配', () => {
  const verdict = classifyRisk({
    toolName: 'write',
    args: { file_path: ['D:', 'work', 'proj', 'out', 'deliverables', 'a.pptx'].join('/') },
    claim: ownClaim,
    existing: [],
    projectRoot: ROOT,
    others: [],
  })
  assert.equal(verdict.level, 'soft')
})

test('绝对路径落在项目根之外 → hard（跨项目写）', () => {
  const verdict = classifyRisk({
    toolName: 'write',
    args: { file_path: ['D:', 'other', 'proj', 'out', 'deliverables', 'a.pptx'].join('/') },
    claim: ownClaim,
    existing: [],
    projectRoot: ROOT,
    others: [],
  })
  assert.equal(verdict.level, 'hard')
  assert.equal(verdict.ruleId, RISK_RULE_IDS.outsideClaim)
})

test('shell 写命令：目标落在他人认领 → hard；无路径的构建命令 → soft', () => {
  const other = classifyRisk({
    toolName: 'pwsh',
    args: { command: 'Set-Content outbox/batch.json "{}"' },
    claim: ownClaim,
    existing: [],
    projectRoot: ROOT,
    others: [otherClaim],
  })
  assert.equal(other.level, 'hard')
  assert.equal(other.ruleId, RISK_RULE_IDS.claimOther)

  const build = classifyRisk({
    toolName: 'pwsh',
    args: { command: 'npm test' },
    claim: ownClaim,
    existing: [],
    projectRoot: ROOT,
    others: [otherClaim],
  })
  assert.equal(build.level, 'soft')
})

test('shell 提取：MIME、HTTP 头、正则字面量与中文普通文本不算写目标', () => {
  const curl = targetsOf('pwsh', {
    command: 'curl.exe -sS -H "Accept: application/vnd.github+json" -H "Content-Type: application/json" https://example.com/api -o out/deliverables/report.json',
  })
  assert.deepEqual(curl, ['out/deliverables/report.json'])

  const text = targetsOf('pwsh', {
    command: `node -e "const h = 'Accept: application/vnd.github+json'; const re = /\\s+$/; console.log('文档/记忆', h, re)"`,
  })
  assert.deepEqual(text, [])

  const commit = targetsOf('pwsh', {
    command: 'git commit -m "fix: avoid application/vnd.github+json and regex /\\s+$/ in docs/记忆"',
  })
  assert.deepEqual(commit, [])
})

test('shell 提取：真实写入仍被识别，包括引号路径与内联脚本里的路径', () => {
  const quoted = classifyRisk({
    toolName: 'pwsh',
    args: { command: 'Set-Content -Path "outbox/batch.json" -Value "{}"' },
    claim: ownClaim,
    existing: [],
    projectRoot: ROOT,
    others: [otherClaim],
  })
  assert.equal(quoted.level, 'hard')
  assert.equal(quoted.ruleId, RISK_RULE_IDS.claimOther)

  const inline = classifyRisk({
    toolName: 'pwsh',
    args: { command: `node -e "require('fs').writeFileSync('outbox/batch.json','{}')"` },
    claim: ownClaim,
    existing: [],
    projectRoot: ROOT,
    others: [otherClaim],
  })
  assert.equal(inline.level, 'hard')
  assert.equal(inline.ruleId, RISK_RULE_IDS.claimOther)
})

test('shell 提取：只读 node -e 的 require、正则和 split 参数不算写目标', () => {
  const script = String.raw`node -e "const fs=require('fs'); const src=fs.readFileSync('lib/build-info.js','utf8'); console.log(src.split('\n').filter(x=>/HOST_BUILD|CLIENT_BUILD/.test(x)).join('\n')); console.log('application/vnd.github+json', '文档/记忆')"; git diff --stat HEAD`
  assert.deepEqual(targetsOf('pwsh', { command: script }), [])
})

test('shell 提取：node -e 混有读写时只取写入调用里的目标', () => {
  const script = `node -e "const fs=require('fs'); fs.readFileSync('outside/read.json','utf8'); fs.writeFileSync('outbox/batch.json','{}')"`
  assert.deepEqual(targetsOf('pwsh', { command: script }), ['outbox/batch.json'])
})

console.log(`\n${passed} passed, ${failed} failed`)
if (failures.length > 0) {
  console.log('\n失败详情：')
  for (const { name, error } of failures) {
    console.log(`\n${name}\n${error.message}`)
  }
}
process.exit(failed > 0 ? 1 : 0)
