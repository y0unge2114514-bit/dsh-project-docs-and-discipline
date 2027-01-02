# v27.01.01 — 统一信息库首次使用自动初始化 + 异步审批队列 + 超长授权与偏离审核

## 为什么改

其他机器安装插件后没有 `kb/` 目录，agent 被系统提示要求使用统一信息库，却对「kb 是什么、怎么开始」一问三不知。排查发现：旧实现只在写入路径上懒创建目录，`kb status` / `kb list` 在空库上只返回 0，不创建任何东西；本地开发机之所以有库，是因为曾用私有脚本把 18 个项目的共享事实迁入。公开仓库按隐私要求不提供含真实基建数据的 `scripts/kb-seed.mjs`，迁移脚本 `kb-migrate.mjs` 在当前安装里直接 `ERR_MODULE_NOT_FOUND`。因此新机器既没有空库，也没有可执行的初始化入口。

## 改动

- `lib/kb.js` 新增 `ensureKbInitialized(storeDir)`：首次使用时只创建空的 `RESOURCES.json` 与 `CHANGELOG.md`（排他创建），已有索引、历史或损坏文件都不覆盖；`kbStatus` 增加 `initialized` / `empty` / `hint`，空库明确提示用 `create_resource` 登记当前项目已确认的共享事实，并说明没有可信事实时不要编造。
- `project_docs`（包括只读 `status`）与 `kb` 工具首次执行时自动初始化；`project_docs status` 返回 `kb` 摘要，方便确认运行中的 Host 是否已加载新逻辑。
- 系统提示中的 `kb` 段落与工具描述补充「空库无需手工初始化」的下一步，避免 agent 看到 0 条就停住或误以为工具坏了。
- `scripts/kb-migrate.mjs` 按需加载私有种子；种子缺失时给出中文说明并退出码 2（此前会直接报模块找不到）；`scripts/kb-scan.mjs` 的缺库提示同步改为插件自动初始化 + `create_resource`。公开仓库仍然不发布真实基建种子。
- 包版本 `27.01.01`，`HOST_BUILD` 与 `CLIENT_BUILD` 同为 `20270101-1`。

## 回归与验证

- `node test/test-kb.js`：21 passed（新增自动初始化幂等、已有历史不被覆盖、损坏索引不被覆盖、空库/损坏索引指引）。
- `node test/test-mount.mjs`：46 passed（新增全新 store 首次 `project_docs status` 后 `kb.initialized=true`、`empty=true`、空 RESOURCES、随后 `kb status` 可用）。
- `node scripts/kb-migrate.mjs` 在公开安装（无私有种子）下退出码 2，并打印空库使用说明；没有创建或改动 kb。
- 全量 `npm test` / lint / smoke / 隐私扫描结果见交付记录。

## 追加：异步审批队列（构建 20270101-1）

- 待批准任务授权不再有 24 小时 TTL：`pending` 无限期保留，只有批准、拒绝、取消或 `revoke` 才删除；15/60 分钟仍只约束授权有效期。
- 持久化到 `<storeDir>/human-gate-pending.json`（临时文件 + fsync + rename）；Host 重启后恢复 `status === "pending"` 的条目；损坏或字段不全时降级为空队列并告警。active grant 不持久化，重启仍失效。
- 批准/拒绝/取消通过 `onChange` 触发：存活会话用 `agent.followup` 投递一次恢复/终止消息；未加载会话记录 `pending_delivery`，在 `agent/created` 补投一次；不自动重放旧调用。
- 新增 `POST /project-docs/api/human-gate`（沿用 `x-project-docs: 1` 与同源校验）：`{session_id, action:"approve"|"deny"|"cancel", choice:"8h"|"24h", request_id}`（`choice` 兼容 `"8"`/`"24"`）；`request_id` 必填，缺省返回 400，不匹配返回 409。
- 会话顶部「项目」页显示无限期挂起，并提供批准 8/24 小时、拒绝、取消按钮与投递状态；`session-context.js` 投影新增 `status` / `updated_at` / `delivery` / `persisted`。
- 回归：`test/test-human-gate.mjs` 22 项、`test/test-session-context.mjs` 5 项；全量 69 个测试文件通过；ESLint / privacy-scan / session-smoke 通过。

## 追加：8/24 小时授权与辅助模型目标偏离审核（构建 20270101-1）

- **授权档位延长**：原生问题选项由 15/60 分钟改为 `允许 · 8 小时` / `允许 · 24 小时` / `不批准`；聊天码兜底改为 8 小时。`HUMAN_TTL_8H` / `HUMAN_TTL_24H` 取代旧的 `HUMAN_GATE_TTL_MS` / `HUMAN_LONG_TTL_MS`。`POST /api/human-gate` 的 `choice` 接受 `8h`/`24h`（兼容 `8`/`24`）；项目页按钮同步改为 8/24 小时。
- **辅助模型目标偏离审核**（`lib/drift-review.js` + `lib/index.js`）：
  - 每 `lightEveryTurns`（默认 6）轮向主 agent 注入轻度质询（顺便回答是/否）；每 `heavyEveryTurns`（默认 20）轮注入重度质询，要求主 agent 下一轮先自审是否偏离原始目标（自审取会话历史最后一条 assistant 消息）；每 `auditEveryTurns`（默认 10）轮由辅助模型读取最近对话与目标独立审核，返回 `{drift, reason, evidence}`。
  - 模型来源优先宿主 `auxiliaryModel.select`（task id `drift-review`，defaultModel `primary`），不可用时回退主 agent 当前模型，再不行则跳过并记录诊断。
  - 判定偏离时发出**一次性纠正**：下一次非只读调用被拒绝一次（返回原因、依据与原目标）后挂起自动解除，下一步边界也自动解除，主 agent 回到原始目标继续，不等人类；经 `agent.steer/followup` 通知主 agent，并在会话顶部「项目」页显示偏离卡片。人类可通过 `POST /project-docs/api/drift-hold` 异步「同意」或「确实偏离 · 提醒回到目标」，两者都解除挂起；过期卡片返回 200 `outcome: "none"`。
  - 主 agent 可调用 `project_docs_write → drift_appeal`（`reason`）抗辩；有辅助模型时立即复审，接受则解除并通知，拒绝或无模型/解析失败则记录后同样解除，绝不转成无限期等待。`drift_review` 只读动作查看审核诊断（含 `last_hold`）。
  - `drift_appeal` / `drift_review` / `request_human_approval` / `trace_report` / `retro_report` 免 humanGate 授权，避免挂起时无法抗辩或恢复；只读工具不受偏离挂起影响。
  - 所有模型调用失败、超时或返回无法解析时 fail-open，不误挂起；`driftReview: false` 可关闭。
- **回归**：`test/test-drift-review.mjs` 15 项（含一次性拒绝后自动回归、步边界自动解除、过期卡片 200 none、拒绝不改永久挂起）；`test/test-human-gate.mjs` 22 项（8h/24h）；`test/test-session-context.mjs` 6 项；全量 70 个测试文件通过；ESLint / privacy-scan / session-smoke 通过。
- **已知边界**：真实辅助模型调用未在运行中的 Host 上人工验收（插件当前关闭，需重启加载构建 20270101-1）；偏离审核是流程纪律辅助，不是 OS 安全边界；挂起状态存内存，Host 重启后不保留。


## 追加：全仓功能可用性审计修复（同属 27.01.01，构建 20270101-1）

六个子 agent 审计后发现一批「代码存在但实际不生效 / 可绕过」的缺陷，本轮按 P0→P1 修复：

- **P0**
  - 交付物契约接线：`guardToolCall` 在写工具上调用 `deliverableVerdict`，写满 `minFiles` 个纯报告/数据/文档且无代码文件时拦一次并置 `warned`。
  - `riskGuard` 从 `claimGuard` 块里独立出来：`claimGuard:false` 时风险硬拦仍生效。
  - `write_doc`/`append_doc` 数字账本改用 `behaviourStateOf(agent)`（原来 `agent.id` 恒为 undefined，跨会话共用 anonymous 账本）。
  - 新增 `parseArgs(raw)`：`execution.arguments` 为 JSON 字符串时各门禁不再静默跳过。
  - `supervisor:false` 只关监督提示上下文，不再连带关掉 requireDocsBeforeWrite / timeoutGuard / linkGuard / skillGate / circuitBreaker / proofGate / docNeedGate / estimateGate / sleepGuard / askGuard / behaviourGuards 等独立门禁。
- **P1**
  - `POST /api/human-gate`、`POST /api/drift-hold` 的 `request_id` 必填（缺 400 `missing_request_id`，不匹配 409）；`/api/health` 移到 action header 与同源校验之后且只允许 GET。
  - 等待纪律 `notePoll` 接线：同一 `job_output` job 轮询 5 次后第 6 次被拦一次。
  - 新增 `lib/exec-policy.js` 统一提取执行工具命令文本并判定写入：`fl_bash`、`run_code`、`terminal` 纳入长命令、睡眠（含 `setTimeout`）、窗口状态、断路器分桶、重复读去重、compiler-first 重读计数、风险策略与门禁卡片。
  - `traceHypothesis:false` 时 `guardAssistantText` 不再按假设去重。
  - 偏离审核材料带最近 30 次工具调用指纹（只读/写标注）、连续只读次数与跨度分钟（`toolActivityOf`）。
  - `readGateCardsSyncResult` 对损坏/形态不对的 `gates.json` 返回 `error`，`index.js` 守卫记一次告警后放行；`gateContextFromTool` 覆盖 `run_code` 的 `code`。
  - `lib/kb.js` 生成的 CHANGELOG/项目视图改用 `kb → action: "record_change" / "create_resource" / "audit"`。
  - 文档小项：`RELEASE-27.01.01.md` 的 `choice` 值改为 `"8h"|"24h"`（兼容 `"8"|"24"`）；`environment-facts` 表述改为「只读取前缀判断类型，不返回也不记录令牌正文」。
- **回归**：`test/test-behaviour-guards.mjs` 32 项、`test/test-mount.mjs` 53 项、`test/test-human-gate.mjs` 22 项、`test/test-drift-review.mjs` 17 项、`test/test-long-command.mjs` 14 项、`test/test-sleep.mjs` 17 项、`test/test-repeat-read.mjs` 16 项、`test/test-circuit-breaker.mjs` 18 项、`test/test-wait-window.mjs` 14 项、`test/test-gate-cards.mjs` 10 项；全量 70 个测试文件通过；ESLint / privacy-scan / `git diff --check` 通过。
- **未改 / 已知边界**：`test-mount` 把「guard 内部抛错 → 放行」固化为契约（fail-open 是有意设计，humanGate 除外）；`test-doc-tree`/`test-gate-cards-client`/`test-client-poll` 仅做源码字符串断言；会话页仍无自动轮询；`hostedCard` 硬编码「已停用」。已安装副本未同步、插件仍停用，运行中的 Host 尚未加载本轮修复。

## 已知边界

- 自动初始化只建空库，**不会凭空生成条目**；每个项目仍需把已确认的共享事实用 `kb create_resource` 登记，已存在的用 `record_change`。
- 本机含真实数据的私有种子与已迁入的本地 kb 保持不变；本次没有向公开仓库添加任何基建数据。
- 发布后需重启 DSH 加载 Host 构建 `20270101-1`；重启前 `project_docs status` 的 `kb` 字段与自动初始化不会生效。


## 追加：反空转（无进展预算）真正拦住只读空转（同属 27.01.01，构建 20270101-1）

- 根因：8 分钟只读调查（一连串成功的 grep / read / run_code 读文件）从未被拦。
  1) `lib/progress-budget.js` 把成功的 `run_code`/`pwsh` 一律归为 `progress`，窗口里 progress>0 → 永不触发；
  2) `noteCall` 只在 `bad >= 4`（失败/拒绝/等待）时触发，成功的只读调用 bad=0 → 永不触发；
  3) `lib/behaviour-guards.js` 的 `guardToolCall` 根本不检查 `progress.blocked`，中断只靠回合末 `guardAssistantText` 发一行提示，模型仍可继续下一轮只读调查。
- 修法：
  - `classifyCall` 对代码型宿主（run_code/pwsh/bash/terminal）的成功调用改为：参数里有写入迹象或测试真通过才算 `progress`，否则算 `read`；
  - `noteCall` 增加只读空转判据：最近窗口内 `read` ≥ 6 次且时间跨度 ≥ 3 分钟、且没有 `progress` → 中断（快速只读调查不误判）；
  - `guardToolCall` 在 `progress.blocked` 时真正拒绝后续工具调用（`ask_user_question` 例外，`project_docs_write retro_report` 由 index.js 豁免，仍是唯一出口）；
  - `blockedMessage` 补报「只读无产出 N 次」；
  - `lib/drift-review.js` 审核提示词增加「原地打转」判据：连续多轮重复调查同一事实、无产出 → `drift=true`；
  - 真进展（写文件 / 写文档 / 测试通过）立刻解除中断并清空窗口（旧实现只记 progress 却保留 `blocked=true`，被拦后真改东西也解不开）；
  - 插件写工具按 action 归类：`write_doc`/`create_resource`/`record_change` 等算进展，`status`/`list`/`retro_report`/`trace_report` 等不算，防止反复自审绕过预算。
- 回归：`test/test-progress-budget.mjs` 27 项（新增 3 分钟内读 6 个文件不算空转、6 次只读跨 5 分钟才中断、只读 run_code 不算进展、插件写工具算进展、箭头函数 `=>` 不算写入、真进展解除中断）；`test/test-behaviour-guards.mjs` 29 项（新增 `guardToolCall` 在无进展中断时拒绝、`ask_user_question` 放行）；全量 70 个测试文件通过。


## 追加：两个「文档里写了但没接线」的开关（同属 27.01.01）

- `scopedBreaker`：README 与 DISCIPLINE 早就写了「断路器按 Agent × 规则 × 目标分桶」并给了 `scopedBreaker: false` 的回退开关，但 `lib/index.js` 从没读过它——分桶永远开启。现已在观察者与 guard 两处读取 `config.scopedBreaker === false` 时把 scopeKey 强制为空（回退 0.7.0 的全局桶）。
- `typedEvidence`：同样文档写了「按 deliverable_type 验收，deck/pptx 要求 render」与 `typedEvidence: false` 回退，但 `verify_deliverable` 从未读过它。现在关闭时不再按交付类型追加维度（退回 request/file/env 三类基础证据，也不强制同尺寸对照）。
- 顺带修正 `lib/build-info.js` 的 `describeFeatures` 读错键名：写成 `settings.claimsGuard`（从未存在），实际配置键是 `claimGuard`，导致 status 里「认领门禁」永远显示开。
- 回归：`test/test-build-info.mjs` 7 项（新增 claimGuard 键名）、`test/test-mount.mjs` 47 项（新增 typedEvidence:false）、`test/test-breaker-guard.mjs` 8 项（新增 scopedBreaker 接线）；全量 70 个测试文件通过。
