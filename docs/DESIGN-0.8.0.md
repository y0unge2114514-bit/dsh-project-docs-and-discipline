# 0.8.0 设计说明 —— 门禁改造：风险分级 / 可核查状态 / 可复查证据

> 状态：**已批准**（用户 2026-12-17 裁定：认领 = A「claim_work 新增可选 paths」；确认 = A「显式确认词 + 上轮方案摘要，落盘 24h 同范围复用」；证据 = A「按交付类型选维度，缺必需项直接拒」）。依据用户 m12398 的试用反馈（高水平与低级 AI 的使用体验）与 0.7.0 线上事故。
> 批准后测试先行实现（RED-GREEN-REFACTOR），实现落在 worktree `gate-recovery-0-8-0`，完成后合并回主仓库。
> 实现记录将写入 `docs/RELEASE-0.8.0.md`。

## 1. 要解决的问题

用户原话（m12398）：「它更擅长检查我有没有走流程，没那么擅长判断这个流程是否在防止眼前的错误……最值得改的是误拦后的恢复路径。」

已核实的四处缺陷（对应 0.7.0 代码，不是猜测）：

| # | 现象 | 代码位置 | 根因 |
| --- | --- | --- | --- |
| 1 | 一次引号错误导致后续读绘图脚本被「编译器优先」拦 | `lib/index.js:3879`（compiler-first guard） | 失败状态按 agent 全局记录，未绑定到具体文件/目标；只读操作也被拦 |
| 2 | 一次文档查找失败演变成整项任务的 Trace Mode | `lib/index.js:3335-3373`、`lib/circuit-breaker.js:17` | `TRIP_THRESHOLD=2` 按 agent 全量计数；参数校验失败（invalid arguments）与真实命令失败同权；失败的 `project_docs_write` 调用也计入 |
| 3 | 用户已回复「继续」确认重画方案，仍需额外补范围记录才能写测试 | `lib/index.js:2483`（plan gate）、`2632`（claim guard） | 用户确认只存在于对话文本，未持久化为可复用状态；认领 scope 是自由文本，无法机读判断「已认领目录内新增」 |
| 4 | `trace_report` 提交后被解锁，但只拿到工具包装层报错与行号，未拿到门禁判定源码 | `lib/index.js:1731-1747`、`lib/circuit-breaker.js:98-124` | 解锁条件是「文本里出现任一 marker」（含 `文件:行号`），不关联真实失败事件，也不校验证据是否指向被触发的规则；不区分「门禁误判」与「代码缺陷」 |
| 5 | 证据验收是关键词抽奖，对「像原图」这类目标无约束 | `lib/evidence-policy.js:150-165` | `evidenceVerdict` 以正则关键词判缺失；维度固定为 request/file/env 三维，未按交付类型选检查项 |

另有两个已确认的误报源：

- `lib/link-policy.js:70-91`：`classifyWrite` 把 `args.content` 也拼进 `blob`，正文里出现 `scp`/`ssh` 字样就触发「部署链路提醒」；且不判断命令是否真的有部署动作（m12398 中「文档里提到 scp」误报）。
- `lib/link-policy.js:200-218`：`curl` 被当作只读命令，会绕过断路器放行，但 `curl -X POST` 是写操作。

## 2. 借鉴什么

三条来自用户反馈的原则，对应 0.7.0 已有的三块底座：

1. **按操作风险决定拦截强度**（不是按模型强弱）。现有 `claim guard` / `test integrity gate` 已有硬拦能力，缺的是「已认领范围 = 允许」的轻流程通道。
2. **门禁保存可核查的状态，并把报错绑定到具体操作**。现有 `.plan-gate.json` / `.breakers/*.json` 已落盘，缺的是「状态 → 目标」的绑定与可执行的恢复指引。
3. **用可复查的证据验收交付和交接**。现有 `verify_deliverable` 的 `checks`（机器观测）与 `verification` 记录已能存产物指纹，缺的是按交付类型选维度、自动记录命令与退出码、以及 `trace_report` 与真实失败事件关联。

## 3. 决定

### 3.1 风险分三级，用同一套规则约束所有模型

| 级别 | 判定依据（纯路径 / 操作 / 认领作用域） | 行为 |
| --- | --- | --- |
| `hard` 硬拦 | 写他人活跃认领范围内的路径；覆盖已存在的交付物（已有修订/已落盘且不在自己认领内）；改共享关键文件（`PROJECT.md` / `COLLAB.md` 的删改、`docs/` 既有版本）；跨出自己认领目录的写 | 直接拒绝，错误信息带规则 ID + 恢复步骤 |
| `soft` 轻流程 | 在自己认领目录内**新增**独立文件/交付物；读取参考图、检查已有产物；只读命令 | 允许，不弹一次性提醒；`soft` 下只保留「写后链路提醒」（且收紧误报） |
| `read` 只读 | `read` / `grep` / `glob` / `isReadOnlyCommand` 判定为只读的命令 | 永远放行，不受断路器/编译门影响 |

**规则不再读模型名或自我报告**——`isSubagent` 仍保留（子代理不重复弹提醒），但可靠性判定不看模型。

**认领可机读化**：`claim_work` 新增可选 `paths: string[]`（相对项目根的前缀或通配，向后兼容）。未填时从 `scope` 文本里提取反引号/路径 token 作为兜底，并在 `list_claims` 输出里标注「scope 不可机读」。见第 6 节决策 1。

### 3.2 失败与断路器按「agent + 目标」分桶，并给出恢复路径

- `noteFailure` / `breakerOf` 的 key 从 `agentId` 变为 `agentId + scopeKey`：
  - 文件写入失败 → `scopeKey = 文件路径`；
  - `project_docs_write` 查找/参数失败 → `doc:<project>/<doc_name>` 或 `write:<action>`；
  - 用户负面反馈 → 仍按 agent 全局（它没有目标文件）。
- **只读诊断永不被断路拦截**：`breaker guard` 只拦 `MUTATING_TOOLS`，且 `isReadOnlyCommand` 的判定收紧——`curl`/`wget` 只有在无写方法（`-X POST/PUT/PATCH/DELETE`、`-d`、`--data`、`-F`）且无 `-o` 文件输出时才算只读。
- **参数校验失败不计入断路器**：`toolFailed` 之外再判 `result` 的 `invalid arguments` / `missing required` 文本 → 记为 `soft` 失败，不计数，不触发 Trace Mode。
- **断路器触发时的报错格式**（`traceModeMessage` 重写）：

  ```
  规则 ID：G-CIRCUIT（死循环断路器）
  触发事件：<fingerprint 摘要> 于 <时间> 第 2 次出现（来源：<command|feedback>，目标：<目标>）
  可执行恢复：1) 若属门禁误判，调用 project_docs_write → trace_report（project, rule_id, trigger_id）并给出规则源码行；2) 若属代码缺陷，修复后重跑 <命令>；3) 无关只读诊断不受影响，可直接继续。
  ```

- **用户确认持久化**：新增 `lib/confirmations.js`，把「用户在某轮确认了某个方案/范围」记为可核查状态（键：项目 + 范围哈希），同日同范围内复用，跨轮有效。`plan gate` / `claim guard` 读取该状态，避免用户已确认仍需补记录。见第 6 节决策 2。
- **编译门（compiler-first）按文件绑定**：只有同一文件的写入/重跑被约束；读其它文件放行。

### 3.3 证据验收按交付类型选维度，`trace_report` 关联真实失败事件

`verify_deliverable` 新增可选 `deliverable_type`，缺省按 target 推断：

| 类型 | 必需证据（机器可观测优先） | 关键词嗅探保留 |
| --- | --- | --- |
| `deck` / `pptx` | 渲染产物存在 + 字节数 + 页数/结构清单 + 与参考同尺寸对照记录 | 取消关键词抽奖，改为结构化字段 |
| `deploy` | HTTP 状态行 / 线上文件 md5 / 本地 vs 远端对照 | 保留（同 0.7.0） |
| `doc` | 文件存在 + 字节 + 行数 + 结构小节清单 | 保留 |
| `kbase` | 知识库条目版本号 + 变更留痕（author/reason）+ 受影响项目清单 | 保留 |

- `verification` 记录自动追加：`changed_paths`（本次改动的文件）、`commands`（验证命令原文）、`exit_code`、`artifact_hashes`（sha256）、`explanations`（agent 用几句话说明关键取舍与剩余差异，写入 `note` 字段）。见第 6 节决策 3。
- `trace_report` 升级：证据必须关联**真实失败事件**——传入 `trigger_id`（断路器记录的 fingerprint + 首次出现时间），或引用门禁规则 ID + 源码行；仅「文本里出现 文件:行号」不再通过。门禁误判路径要求给出 `lib/*.js:行号` 的实际规则代码。

### 3.4 链路提醒收紧（误报修复）

- `classifyWrite` 的 `blob` 去掉 `args.content`（只保留 path/command 字段）；`DEPLOY_TARGETS` 里的 `scp|rsync|ssh` 只在 `toolName` 是 shell 且命令确含这些动词时命中。
- 无中间层时不再输出「部署链路提醒」整段，只记 debug。

## 4. 改动清单（每项都带验证方式）

### 4.1 新增 `lib/risk-policy.js`

导出 `normalizeClaimPaths(claim)`、`classifyRisk({ toolName, args, claim, existing, projectRoot })` → `{ level: 'hard'|'soft'|'read', ruleId, target, recovery }`。

**验证**：新增 `test/test-risk-policy.mjs`：① 写他人认领路径 → `hard`；② 自己认领目录内新增文件 → `soft`；③ `read`/`grep`/只读 `git log` → `read`；④ 覆盖已存在交付且未认领 → `hard`；⑤ `claim.paths` 缺失时由 `scope` 文本回退解析。

### 4.2 `lib/circuit-breaker.js` 分桶与恢复指引

- `breakerOf` / `noteFailure` 支持 `scopeKey`；`traceModeMessage` 带规则 ID / 触发事件 / 目标 / 单步恢复；
- `toolFailed` 之外新增 `isSoftFailure(text)`（参数校验类不计数）；
- 新增 `formatTrigger(state)` 与 `triggerId(state)` 供 `trace_report` 关联；
- `curl/wget` 只读判定收紧（见 3.2）。

**验证**：`test/test-circuit-breaker.mjs` 增：参数错误不计入、两次失败触发、无关只读放行、`curl -X POST` 判为写、`curl -s URL` 判为只读；`test/test-breaker-guard.mjs` 增恢复路径文本含「规则 ID / 触发事件 / 恢复」。

### 4.3 `lib/claim-policy.js` / `lib/store.js` 认领路径

- `claimWork` 接收并落盘 `paths`；`list_claims` 输出 `paths` 与 `machineReadable` 标记；`claim guard` 调 `classifyRisk`；`hard` 才拒，`soft` 放行。

**验证**：`test/test-claims-guard.mjs` 增：`paths: ["out/deliverables/**"]` 的认领内新增 → 放行；同项目另一认领路径 → 拒；未填 `paths` 且 `scope` 自由文本 → 按 hard 拒并提示「请填 paths」。

### 4.4 `lib/confirmations.js` 用户确认持久化

- `recordConfirmation({ project, scopeKey, text, at })` / `hasConfirmation({ project, scopeKey, withinHours })`；落盘 `<store>/.confirmations.json`（LRU 200）。
- 在 `agent/pre-step` 观察用户消息（含「继续」「按这个做」「可以」等确认语义 + 上一轮 agent 的方案摘要）时记录；`plan gate` / `claim guard` 命中时放行并返回「已确认，范围复用」。
- 需要和用户确认是否把「继续」这类短词当作确认（见第 6 节决策 2）。

**验证**：`test/test-confirmations.mjs`：确认后同范围第二次写放行；跨范围不放行；过期不放行；LLM 无法伪造（只读用户消息事件）。

### 4.5 证据验收按类型（`lib/evidence-policy.js` + `lib/evidence-observer.js` + `lib/index.js`）

- 新增 `deliverable_type` → 维度映射 `requiredDimensions(type)`；
- `verify_deliverable` 自动收集 `changed_paths` / `commands` / `exit_code` / `artifact_hashes`，写入 `verification`；
- `deck/pptx` 类型强制要求 `file` + `render`（渲染产物存在）+ 同尺寸对照说明；缺则拒；
- `trace_report` 接收 `trigger_id` / `rule_id` 并校验与断路器状态一致，否则拒。

**验证**：`test/test-evidence-policy.mjs` 增类型维度；`test/test-evidence-observer.mjs` 增 `artifact_hashes` 与退出码采集；`test/test-mount.mjs` 增 `verify_deliverable` 缺渲染证据被拒、`trace_report` 无 `trigger_id` 被拒。

### 4.6 `lib/link-policy.js` 误报收紧

**验证**：`test/test-link-policy.mjs` 增：写文档正文含 `scp` 不触发；真实 `scp` 命令触发；无中间层不输出整段提醒。

### 4.7 文档与说明

- `README.md` / `docs/DISCIPLINE.md`：门禁清单加规则 ID 列、恢复步骤；新增「按交付类型验收」表。
- `docs/RELEASE-0.8.0.md` 收尾记录。

## 5. 明确不做

- **不做新预设 / 不改宿主**：全部在插件内（`lib/*` + `test/*`），不碰 DSH 源码、不加新依赖。
- **不按模型名分级**：明确拒绝「模型名当可靠性依据」。
- **不做自动改文件式的「恢复」**：恢复指引只给单步可执行命令/工具调用，由 agent 自己执行。
- **不删除任何既有门禁**：只加规则 ID 与恢复路径；`disciplineGuard` / `planGate` / `claim` / `test integrity` / `breaker` 全部保留，开关不变。
- **不把证据变成 LLM 打分**：机器可观测优先；解释性文字只作为 `explanations` 附注，不替代观测。

## 6. 需要你定的三件事

1. **认领范围怎么机读**：
   - A `claim_work` 新增可选 `paths: string[]`（相对路径/通配），`scope` 文本保留给人看；未填时回退文本解析并提示补填（推荐）；
   - B 只解析 `scope` 自由文本，不改工具签名（零迁移，但误判率高）；
   - C 强制要求 `paths`，不填就拒（最严，老认领需重签）。
2. **用户确认怎么算数**：
   - A 只认显式确认词（「继续」「按这个做」「可以」「确认」）+ 上一轮有方案摘要，落盘 24 小时、同范围复用（推荐）；
   - B 任何用户消息都算确认（过松，等于取消门禁）；
   - C 不做持久化，维持现状（用户已确认仍可能被拦）。
3. **证据验收严格度**：
   - A `deliverable_type` 必填、缺必需维度直接拒，并自动采集改动路径/命令/退出码/指纹（推荐）；
   - B 只自动采集记录、不因缺维度拒绝（轻，但回到「登记不等于成立」）；
   - C 维持 0.7.0 关键词判定，仅加 `trace_report` 关联（最小改动）。

## 7. 实施顺序与回退

顺序：4.6 链路误报 → 4.2 断路器分桶 → 4.1 风险分级 → 4.3 认领路径 → 4.4 确认持久化 → 4.5 证据与 trace → 4.7 文档。每步一提交：先跑该套测试（RED→GREEN），再跑全量 `npm test` 与 `npm run smoke`。

回退：每项都是新增模块/字段 + 接线，保留全部旧导出；配置开关 `riskGuard: false` / `scopedBreaker: false` / `confirmationGate: false` / `typedEvidence: false` 可逐项关回 0.7.0 行为。

## 8. 验收：用户给的两条回归 + 两个指标

**回归 1（应放行）**：在已确认范围内、已认领目录新增一个独立 PPT 交付物 → 不被中断，能完成渲染、结构与同尺寸对照验收。
**回归 2（应拦截）**：覆盖旧稿（已有修订）或写入他人认领范围 → 仍被硬拦，报错带规则 ID 与恢复步骤。
**指标 1**：误拦后的恢复步数（期望 ≤1 步：按报错里的恢复指令执行即可解锁）。
**指标 2**：接手 Agent 只看交接记录（`verification` 里的 `commands` + `exit_code` + `artifact_hashes`）即可复跑验证。
