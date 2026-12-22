## 0.8.3：门禁自己不能没有出口（G-RISK-OVERWRITE 死锁修复）

0.8.1 写下的红线是「每一条硬拦都必须带一条真正走得通的恢复路径」。0.8.3 修的正是自己踩这条红线的现场：

认领范围覆盖 `.agents/worktrees/gate-recovery-0-8-0/test/**`，但要改的是**已存在**的 `test/test-breaker-guard.mjs`。旧规则判 `hard` / `G-RISK-OVERWRITE`，给的恢复是「换新文件名 / 先 release_claim 再写」——
换新文件名不能修既有测试；`release_claim` 之后变成「无认领 + 文件已存在」，同样 hard。门禁没有出口，只能靠临时把 `riskGuard` 关掉才能干活。

现在的判定：

- 目标已存在 **且在自己机读认领的 `paths` 内** → `soft`（新规则 `G-RISK-OVERWRITE-IN-CLAIM`），git 保留历史即可，那是改自己的文件。
- 目标已存在 **且未认领** → 仍 `hard` / `G-RISK-OVERWRITE`，但恢复文本点名目标路径并给出可照抄的 `claim_work`（`paths` 含该文件或目录）；按它认领后重试立刻变 `soft` —— 出口闭环。
- 他人认领范围、跨出自己认领、`PROJECT.md`/`COLLAB.md`/既有 `docs/` 共享关键文件 → 维持 `hard`，未削弱。

同时修掉两处被 0.8.2 收紧后的陈旧断言（不是放宽，是跟上新语义）：

- `test/test-breaker-guard.mjs` 的「trace_report 恢复只改精确匹配的目标桶」还在匹配旧变量名 `targets`，实现早已换成 `candidates` + `targetEntry`；
- `test/test-circuit-breaker.mjs`、`test/test-store.mjs` 里清断路器用的证据只有现象描述，缺「文件:行号 → 它做了什么 → 为什么导致当前结果」的因果链，按 0.8.2 语义本就该被拒。

回归覆盖：`test/test-risk-overwrite.mjs`（5 项，含「按恢复文本认领后立刻可写」的闭环验证）、`test/test-trace-recovery-detail-v2.mjs`（6 项，RED 证据：把 `lib/circuit-breaker.js` + `lib/index.js` stash 后该测试 exit=1，pop 后 exit=0）。Host 构建号为 `20261222-1`，需重启 DSH 并用 `project_docs → status` 核对运行时构建号。

### 上线核对（2026-12-22 12:30 +08）

- `project_docs → status`：`host_build = 20261222-1`（重启前为 `20261219-1`），运行中的 Host 已加载 0.8.3。
- 主检出跑 `node test/test-risk-overwrite.mjs`：`# pass 5 / # fail 0`，exit 0。
- 本段以下文字是在 `riskGuard: true`、认领 `#20261222T042952878-473e69` 生效的状态下，对**既有文件** `docs/RELEASE-0.8.3.md` 做的原地改写——门禁放行，说明「自己认领内改写既有文件」的出口在真实 Host 上走得通（不只是单测里）。