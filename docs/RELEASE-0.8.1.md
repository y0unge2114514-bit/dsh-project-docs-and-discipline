## 0.8.1 —— 误拦之后：解锁动作置顶、补法可照抄、读门禁源码不算解锁

0.8.0 把门禁的「什么时候拦、拦了怎么恢复」搭起来了；0.8.1 只做一件事：**让被拦的 Agent 不用猜下一步怎么做**。
依据是线上实测里反复出现的三个卡点：解锁动作埋在长文案末尾、缺证据只说「缺某维度」不说怎么补、以及读门禁插件源码被当成「已做消费端 trace」。

### 改：每条门禁消息顶部给 `【nextAction】`（`lib/circuit-breaker.js` + `lib/claims-guard.js` + `lib/index.js`）

- 断路器 `traceModeMessage` / `traceModeReminder`、认领拦截 `blockMessage` / `promptMessage` 的首行统一为加粗 `**【nextAction】…**`：先做什么、用哪个工具、带哪些参数；
- `NEXT_ACTION_TAG = '【nextAction】'` 导出，供测试与后续门禁复用；
- 文案不再要求 Agent 从整段说明里自己找第一步。

### 改：断路器只认「项目消费端」的源码引用（`lib/circuit-breaker.js`）

- 新增 `gateSourceFileOf` / `GATE_SOURCE_FILES` / `GATE_REPO_MARKERS`：`lib/index.js`、`lib/circuit-breaker.js`、`lib/claims-guard.js`、`lib/evidence-policy.js`、`lib/link-policy.js`、`lib/risk-policy.js`、`lib/store.js`、`lib/kb.js`、`test/` 下的 `file:line` 引用不算消费端证据；
- `traceEvidence` 返回 `{ ok, markers, rejectedPaths }`：读门禁插件源码不能解锁 Trace Mode；项目自身消费端源码的行号仍可通过；
- 规则级说明仍可写「门禁误判 / 规则命中 / hasRedirection / readOnlyCommandReason」等关键词（`RULE_LEVEL_PATTERN`）走规则申诉通道；
- 断开时文案明确区分「项目消费端源码」与「门禁插件源码」，避免再对着插件源码写 trace。

### 改：`verify_deliverable` 失败给逐项补法与可复制调用（`lib/evidence-policy.js`）

- 新增 `evidenceFixTemplate(key, { projectId })`：`request` / `file` / `env` / `render` / `same-size` 五类维度各自给出「跑什么命令、贴什么原始输出」；
- `missingEvidenceMessage` 每个缺项后跟一行补法，并附可复制的 `verify_deliverable` 调用（自动填好当前项目）；
- 新增 `verifyFailureMessage(verdict, { projectId, claimKind, deliverableType })`：头部回显缺项与交付类型，`lib/index.js` 两处验收失败（`verify_deliverable` 工具与回合 proof gate）统一使用。

### 改：认领自判不再误报（`lib/claims-guard.js` + `lib/index.js`）

- `claimDecision({ claimed, warned, others, self })`：`self === true`（自己就是活跃认领者）直接 `allow`；其他 Agent 认领仍 `block`，无人认领仍 `prompt`；
- 修复认领者本人动手时提示「项目还没有任何活跃认领」并要求重复认领的误报；
- 新增 `selfClaimMessage`（提示用 `list_claims` 确认自己的 `claim_id`，用 `claim_work` 带 `claim_id` 更新进度）与 `claimExampleCall`（生成可直接复制的 `claim_work` 调用）。

### 新增：读门禁源码的一次性警告（`lib/index.js` + `lib/circuit-breaker.js`）

- `gateSourceWarning({ path, tool }, state)`：门禁期间读门禁插件源码时提示一次「读门禁源码不算解锁」，每个会话只响一次（`gateSourceSeen` Map 按 `agentId` 记录），通过 `noteGate` 走结论优先回执；
- 只读诊断永远放行，警告不拦工具。

### 改：断路器消息内嵌可复制的 `trace_report` 调用（`lib/circuit-breaker.js`）

- 新增 `traceExampleCall({ projectId, triggerId })`：生成含 `action: "trace_report"`、`project`、`rule_id: "G-CIRCUIT"`、`trigger_id`、`evidence` 的 JSON 代码块；
- 系统提示里的断路器段（`lib/index.js`）自动带当前项目与触发 ID 的调用示例。

### 修复：`test-version-routes.mjs` 时序抖动

- 原测试固定 `setTimeout(200)` 等后台刷新（实测 160–260ms）；改为轮询到 `source` 为 `cache` / `stale`，上限 2s、步长 25ms。

### 升级须知

- Host 半只在 DSH 进程启动时加载 → **必须重启 DSH**；重启后 `project_docs → status` 应显示 `host-build 20261218-1`（`HOST_BUILD` 从 `20261217-1` 升到 `20261218-1`）。
- 无新增配置开关，无依赖变化；0.8.0 的四个开关行为不变。

### 验证

- 全量 `npm test`：**53 套件 / 848 项，0 失败**（与 0.8.0 同口径：各套件摘要计数之和 + 新增 `test-gate-recovery-081` 的 24 项；`npm test` 本轮补挂 0.8.0 漏登记的 `test-async-tasks`、`test-client-poll`、`test-task-receipts`、`test-version-routes`、`test-version-service` 与本版 `test-gate-recovery-081`）。本次逐套件独立重跑：53 个文件全部退出 0，实际断言行 858 条（含 `test-release` 摘要 30 之外的 10 条 `ok`）全部通过、`failed=0`。
- 新增套件（先 RED 后 GREEN）：`test-gate-recovery-081.mjs`（24 项），覆盖六项修复与 `HOST_BUILD` 升级。
- `node scripts\privacy-scan.mjs`：扫描 143 个文本文件，0 命中、exit 0。
- `npm run smoke`：9 passed, 0 failed（kb / 挂载 / 会话三组冒烟）。

### 已知限制

- 门禁源码路径识别基于文件名与仓库标记（`dsh-project-docs` / `.dsh-docs`）；装在自定义目录且改了包名的安装可能识别不到，此时退化为「源码行号计数」（旧行为），不会误拦正常 trace。
- `gateSourceWarning` 每会话一次、按 agent 记录，重启 DSH 后重置。
- 认领 `self` 判定按 agent 名匹配本会话持有的 claim；同一会话里多个 agent 名混用不在覆盖范围。
- 补法模板是通用文案，不校验命令在目标机器上是否可执行；Agent 仍需按实际环境替换 `<host>` / `<dir>` 占位符。

### 提交

- 分支 `gate-recovery-0-8-0`：在 0.8.0 的 `0504355` 之上新增 0.8.1 修复 + 文档与版本，提交后以 ff-only 合并回 `main`。
