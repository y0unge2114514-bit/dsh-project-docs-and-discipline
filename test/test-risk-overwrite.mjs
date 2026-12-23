/**
 * G-RISK-OVERWRITE 可恢复性（0.8.3）。
 *
 * 现场事故：认领范围覆盖 `.agents/worktrees/gate-recovery-0-8-0/test/**`，但改动
 * `test/test-breaker-guard.mjs` 这个**已存在**的文件时，规则判 hard（overwrite），
 * 而它给出的恢复建议「换新文件名 / 先 release_claim 再写」把门锁死：
 *  - 换新文件名不能修既有测试；
 *  - release_claim 之后变成「无认领 + 文件已存在」，仍然 hard。
 * 于是门禁没有出口，只能临时 `riskGuard: false`。这正是 0.8.1 定的红线：
 * 门禁拒绝必须带着一条**真正能走通**的恢复路径。
 *
 * 修复后：
 *  - 自家机读认领覆盖 + 文件已存在 → soft（自己范围内改自己的文件是正常工作）；
 *  - 无认领 + 文件已存在 → hard，但恢复路径写明「claim_work 认领该路径后重试」，
 *    而认领后确实能写（上一条）；
 *  - 跨认领 / 越界 / 共享关键文件 → 仍然 hard（不削弱既有拦截）。
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { classifyRisk, RISK_RULE_IDS } from '../lib/risk-policy.js'

// Derive the root from the test's own location so no machine-specific path ships.
const ROOT = process.cwd().replace(/\\/g, '/')
const ownClaim = { id: 'c1', agent: 'me', scope: '只动 worktree 测试', paths: ['.agents/worktrees/gate-recovery-0-8-0/test/**'] }
const existingFile = '.agents/worktrees/gate-recovery-0-8-0/test/test-breaker-guard.mjs'

test('① 自家认领内改已存在的文件 → soft（事故现场必须能写）', () => {
  const verdict = classifyRisk({
    toolName: 'edit',
    args: { file_path: existingFile },
    claim: ownClaim,
    existing: [existingFile],
    projectRoot: ROOT,
    others: [],
  })
  assert.equal(verdict.level, 'soft')
  assert.equal(verdict.ruleId, RISK_RULE_IDS.overwriteInClaim)
})

test('② 无认领 + 文件已存在 → hard，但恢复路径是可执行的 claim_work', () => {
  const verdict = classifyRisk({
    toolName: 'edit',
    args: { file_path: existingFile },
    claim: undefined,
    existing: [existingFile],
    projectRoot: ROOT,
    others: [],
  })
  assert.equal(verdict.level, 'hard')
  assert.equal(verdict.ruleId, RISK_RULE_IDS.overwrite)
  assert.match(verdict.recovery, /claim_work/)
  assert.ok(verdict.recovery.includes(existingFile), '恢复文本必须点名目标路径，否则照做不了')
  assert.doesNotMatch(verdict.recovery, /release_claim 后重试/)
})

test('③ 按恢复文本认领同一条路径后 → 立刻可写（出口闭环）', () => {
  const claimed = { id: 'c2', agent: 'me', scope: '修该测试', paths: ['.agents/worktrees/gate-recovery-0-8-0/test/**'] }
  const verdict = classifyRisk({
    toolName: 'edit',
    args: { file_path: existingFile },
    claim: claimed,
    existing: [existingFile],
    projectRoot: ROOT,
    others: [],
  })
  assert.equal(verdict.level, 'soft')
})

test('④ 他人认领范围内的既有文件 → 仍 hard（不削弱跨认领保护）', () => {
  const otherClaim = { id: 'c9', agent: 'peer', scope: '别人的测试', paths: ['.agents/worktrees/gate-recovery-0-8-0/test/**'] }
  const verdict = classifyRisk({
    toolName: 'edit',
    args: { file_path: existingFile },
    claim: ownClaim,
    existing: [existingFile],
    projectRoot: ROOT,
    others: [otherClaim],
  })
  assert.equal(verdict.level, 'hard')
  assert.equal(verdict.ruleId, RISK_RULE_IDS.claimOther)
})

test('⑤ 共享关键文件在认领范围外 → 仍 hard', () => {
  const scopedClaim = { id: 'c3', agent: 'me', scope: '改测试', paths: ['.agents/worktrees/gate-recovery-0-8-0/test/**'] }
  const verdict = classifyRisk({
    toolName: 'write',
    args: { file_path: 'COLLAB.md' },
    claim: scopedClaim,
    existing: ['COLLAB.md'],
    projectRoot: ROOT,
    others: [],
  })
  assert.equal(verdict.level, 'hard')
  assert.equal(verdict.ruleId, RISK_RULE_IDS.shared)
})
