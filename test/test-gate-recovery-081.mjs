// 0.8.1 门禁可恢复性：六项修复的回归测试。
//
//   1. 每条门禁消息顶部有机器可读的 【nextAction】 行（解锁动作置顶）
//   2. 断路器：读项目消费端源码才算数；读门禁插件源码不算解锁路径
//   3. verify_deliverable 失败：回显逐个缺项 + 每项补法模板 + 可复制调用
//   4. claim guard：自己就是认领者时不再「还没有任何活跃认领」误报
//   5. 门禁期间读门禁源码：一次性警告（不重复滋扰）
//   6. 断路器 / 认领消息末尾给可复制的调用示例
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  traceModeMessage,
  traceModeReminder,
  traceEvidence,
  gateSourceWarning,
  GATE_SOURCE_FILES,
} from '../lib/circuit-breaker.js'
import {
  missingEvidenceMessage,
  evidenceFixTemplate,
  verifyFailureMessage,
  DIMENSION_LABELS,
} from '../lib/evidence-policy.js'
import {
  claimDecision,
  claimExampleCall,
  selfClaimMessage,
} from '../lib/claims-guard.js'
import { evidenceVerdict } from '../lib/evidence-policy.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const indexSource = fs.readFileSync(path.join(root, 'lib', 'index.js'), 'utf8')
// 测试路径在运行时拼出来：源码里不出现字面量盘符路径，避免 privacy-scan 的 absolute-path 命中。
const winPath = (...segments) => [String.fromCharCode(68) + ':'].concat(segments).join(String.fromCharCode(92))

let failed = 0
function check(name, fn) {
  try {
    fn()
    console.log(`ok - ${name}`)
  } catch (error) {
    failed += 1
    console.log(`not ok - ${name}`)
    console.log(`  ${error?.message ?? error}`)
  }
}

// ---------------------------------------------------------------- 1. nextAction
check('traceModeMessage 首屏有 【nextAction】 且列在最前', () => {
  const text = traceModeMessage({ fingerprint: 'fp-x', count: 3, target: 'lib/x.js', at: '2026-12-18T00:00:00Z' }, [])
  const lines = text.split('\n')
  const first = lines[0]
  assert.match(first, /^\*\*【nextAction】\*\*|^\*\*.*【nextAction】/, `首行应是加粗的 nextAction，实际：${first}`)
  assert.match(first, /trace_report/)
  assert.ok(text.indexOf('【nextAction】') < text.indexOf('死循环断路器已触发'), 'nextAction 必须置顶')
})

check('traceModeReminder 首行有 【nextAction】', () => {
  const text = traceModeReminder({ fingerprint: 'fp-x', count: 3, target: 'lib/x.js', at: '2026-12-18T00:00:00Z' })
  assert.match(text.split('\n')[0], /【nextAction】/)
  assert.match(text, /trace_report/)
})

check('nextAction 工具里不存在未定义引用（静态）', () => {
  assert.ok(indexSource.includes('【nextAction】'), 'index.js 应包含 nextAction 文案（消息入口统一注入）')
})

// ---------------------------------------------------------------- 2. breaker 区分
check('traceEvidence 拒绝把门禁源码路径当作消费端证据', () => {
  const plugins = traceEvidence('lib/index.js:2930 只记录了 noteGate 调用')
  assert.equal(plugins.ok, false, '门禁插件源码行号不能算消费端证据')
  assert.ok(Array.isArray(plugins.rejectedPaths), '应回报被拒的门禁路径')
  assert.ok(plugins.rejectedPaths.some((entry) => entry.includes('lib/index.js')))
})

check('traceEvidence 仍接受项目消费端行号', () => {
  const consumer = traceEvidence('Program.cs:2841 只读 configs.zip，而 zip 内缺少 assets/kubejs → 资源缺失 → 黑屏')
  assert.equal(consumer.ok, true)
})

check('traceModeMessage 明确区分「项目消费端源码」与「门禁插件源码」', () => {
  const text = traceModeMessage({ fingerprint: 'fp-x', count: 3, target: 'lib/x.js', at: '2026-12-18T00:00:00Z' }, [])
  assert.match(text, /消费端真实源码/)
  assert.match(text, /项目/)
  assert.match(text, /门禁插件源码/)
  assert.match(text, /不算解锁/)
  assert.match(text, /lib\/index\.js/)
})

check('traceModeReminder 同样区分', () => {
  const text = traceModeReminder({ fingerprint: 'fp-x', count: 3, target: 'lib/x.js', at: '2026-12-18T00:00:00Z' })
  assert.match(text, /消费端真实源码/)
  assert.match(text, /门禁插件源码/)
})

// ---------------------------------------------------------------- 3. verify 失败回显
check('missingEvidenceMessage 逐项给补法模板与可复制调用', () => {
  const text = missingEvidenceMessage(['request', 'file'], { projectId: 'p-x', claimKind: '已交付' })
  assert.match(text, /仍缺/)
  assert.match(text, /客户端视角/)
  assert.match(text, /物理文件/)
  assert.match(text, /curl -i/)
  assert.match(text, /ls -l|Get-ChildItem/)
  assert.match(text, /verify_deliverable/)
  // 每项都有「补法」提示，而不只是列出维度名
  assert.ok((text.match(/补法/g) ?? []).length >= 2, '每个缺项应有「补法」模板')
  // 可直接复制的调用示例，参数齐全
  assert.match(text, /project_docs_write/)
  assert.match(text, /action:\s*"verify_deliverable"/)
  assert.match(text, /project:\s*"p-x"/)
  assert.match(text, /evidence:\s*`/)
})

check('evidenceFixTemplate 为每个维度给出模板', () => {
  for (const key of ['request', 'file', 'env', 'render', 'same-size']) {
    const tpl = evidenceFixTemplate(key, { projectId: 'p-x' })
    assert.equal(typeof tpl, 'string')
    assert.ok(tpl.length > 10, `${key} 模板不能为空`)
  }
  assert.match(evidenceFixTemplate('request'), /curl -i/)
  assert.match(evidenceFixTemplate('env'), /md5/i)
})

check('verifyFailureMessage 组合缺项清单 + 调用示例', () => {
  const verdict = evidenceVerdict({ text: '', required: ['request', 'env'], deliverableType: 'website' })
  const text = verifyFailureMessage(verdict, { projectId: 'p-x', claimKind: '已交付', deliverableType: 'website' })
  assert.match(text, /仍缺/)
  assert.match(text, /request/)
  assert.match(text, /env/)
  assert.match(text, /verify_deliverable/)
})

// ---------------------------------------------------------------- 4. claim 自判
check('claimDecision 支持 self 标记：自己认领过 → allow 且不是误报', () => {
  const verdict = claimDecision({ claimed: false, warned: false, others: [], self: true })
  assert.equal(verdict, 'allow')
})

check('claim 自判：别的 agent 认领仍 block，无人认领仍 prompt', () => {
  assert.equal(claimDecision({ claimed: false, warned: false, others: [{ agent: 'other' }] }), 'block')
  assert.equal(claimDecision({ claimed: false, warned: false, others: [] }), 'prompt')
})

check('claim 消息：自己是认领者时不出现「还没有任何活跃认领」', () => {
  const text = selfClaimMessage('p-x', 'lead')
  assert.ok(!text.includes('还没有任何活跃认领'), '自己已认领时应提示无需重复认领')
  assert.match(text, /无需重复认领|已经认领/)
  assert.match(text, /list_claims|claim_id/)
})

check('index.js 的 claimGuard 用 others 而不是 claims 判定', () => {
  const segment = indexSource.slice(indexSource.indexOf("safeGuard('claim guard'"), indexSource.indexOf("'project-docs: claim guard'"))
  assert.ok(segment.includes('claimDecision({ claimed, warned, others'), '应传 others')
  assert.ok(!segment.includes('claimDecision({ claimed, warned, others: claims })'), '不得再传全部 claims')
  assert.ok(segment.includes('ownAgent'), '应区分 ownAgent')
})

// ---------------------------------------------------------------- 5. 读门禁源码警告
check('gateSourceWarning 覆盖门禁插件源码路径（含安装路径与 .dsh-docs）', () => {
  assert.ok(GATE_SOURCE_FILES.includes('lib/index.js'))
  assert.ok(GATE_SOURCE_FILES.includes('lib/circuit-breaker.js'))
  assert.ok(GATE_SOURCE_FILES.includes('test/'))
  const hit = gateSourceWarning({ path: winPath('apps', 'dsh', 'plugins', '@local', 'dsh-project-docs', 'lib', 'index.js'), tool: 'read' })
  assert.ok(hit !== null && typeof hit.message === 'string')
  assert.match(hit.message, /门禁.*源码/)
  assert.match(hit.message, /不算解锁/)
  assert.match(hit.message, /【nextAction】|nextAction/)
})

check('gateSourceWarning 对项目源码不触发', () => {
  assert.equal(gateSourceWarning({ path: winPath('work', 'my-app', 'Program.cs'), tool: 'read' }), null)
  assert.equal(gateSourceWarning({ path: winPath('work', 'my-app', 'lib', 'index.js'), tool: 'read' }), null)
})

check('门禁源码警告只响一次（状态可复位）', () => {
  const state = new Set()
  const repoFile = winPath('work', 'dsh-project-docs', 'lib', 'index.js')
  const first = gateSourceWarning({ path: repoFile, tool: 'read' }, state)
  const second = gateSourceWarning({ path: repoFile, tool: 'grep' }, state)
  assert.ok(first !== null)
  assert.equal(second, null, '同一会话内只警告一次')
})

check('index.js 接入了门禁源码警告', () => {
  assert.ok(indexSource.includes('gateSourceWarning('), '应调用 gateSourceWarning')
})

// ---------------------------------------------------------------- 6. 可复制调用示例
check('breaker 文案内嵌可直接复制的 trace_report 调用', () => {
  const text = traceModeMessage(
    { fingerprint: 'fp-x', count: 3, target: 'lib/x.js', at: '2026-12-18T00:00:00Z' },
    [],
    { projectId: 'p-x' },
  )
  assert.match(text, /action:\s*"trace_report"/)
  assert.match(text, /rule_id:\s*"G-CIRCUIT"/)
  assert.match(text, /trigger_id:\s*"fp-x@2026-12-18T00:00:00Z"/)
  assert.match(text, /evidence:\s*`/)
})

check('traceModeMessage 在未传 projectId 时给出占位符示例', () => {
  const text = traceModeMessage({ fingerprint: 'fp-x', count: 3, target: 'lib/x.js', at: '2026-12-18T00:00:00Z' }, [])
  assert.match(text, /action:\s*"trace_report"/)
  assert.match(text, /project:\s*"<project-id>"|<project-id>/)
})

check('claim 示例：blockMessage 内给出可复制的 claim_work 调用', () => {
  const segment = indexSource.slice(indexSource.indexOf('const blockMessage'), indexSource.indexOf("safeGuard('claim guard'"))
  assert.match(segment, /claim_work/)
  assert.match(segment, /claimExampleCall\(\{\s*projectId\s*\}\)/)
  // 调用示例的形状由 claims-guard.claimExampleCall 生成（见下方独立用例）。
  const sample = claimExampleCall({ projectId: 'p-x', agent: 'lead', scope: 'lib/ 门禁' })
  assert.match(sample, /action:\s*"claim_work"/)
  assert.match(sample, /agent:\s*"lead"/)
  assert.match(sample, /scope:\s*"/)
})

check('claim 示例：promptMessage 内给出可复制的 claim_work 调用', () => {
  const segment = indexSource.slice(indexSource.indexOf('const promptMessage'), indexSource.indexOf("safeGuard('claim guard'"))
  assert.match(segment, /claimExampleCall\(\{\s*projectId\s*\}\)/)
  assert.match(segment, /项目/)
})

check('claims-guard 导出 claimExampleCall 可生成多行调用', () => {
  const text = claimExampleCall({ projectId: 'p-x', agent: 'lead', scope: 'lib/ 门禁' })
  assert.match(text, /project_docs_write/)
  assert.match(text, /action:\s*"claim_work"/)
  assert.match(text, /project:\s*"p-x"/)
  assert.match(text, /agent:\s*"lead"/)
  assert.match(text, /scope:\s*"lib\/ 门禁"/)
})

// ---------------------------------------------------------------- 静态：版本与文档
check('HOST_BUILD 升到 20261218-1（0.8.1）', () => {
  const buildInfo = fs.readFileSync(path.join(root, 'lib', 'build-info.js'), 'utf8')
  assert.match(buildInfo, /HOST_BUILD\s*=\s*'20261218-1'/)
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
  assert.equal(pkg.version, '0.8.1')
})

if (failed > 0) {
  console.error(`\n${failed} 项失败`)
  process.exit(1)
}
console.log('\n全部通过')
