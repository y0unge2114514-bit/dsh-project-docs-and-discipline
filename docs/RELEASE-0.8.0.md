## 0.8.0 —— 误拦可恢复：风险分级 / 分桶断路器 / 可核查确认 / 按类型验收

这一版不加新门禁，改的是已有门禁的三件事：**什么时候该拦、拦了怎么一步恢复、交付拿什么证据算数**。
依据是用户 m12398 的试用反馈（「更擅长检查我有没有走流程，没那么擅长判断这个流程是否在防止眼前的错误……最值得改的是误拦后的恢复路径」）
与 0.7.0 线上事故；完整设计与取舍见 `docs/DESIGN-0.8.0.md`。

### 新增：风险分级（`lib/risk-policy.js`）

| 级别 | 判定依据（纯路径 / 操作 / 认领作用域） | 行为 |
| --- | --- | --- |
| `hard` 硬拦 | 写他人活跃认领范围；覆盖已存在交付物；删改 `PROJECT.md` / `COLLAB.md`、`docs/` 既有版本；跨出自己认领目录 | 拒绝，报错带规则 ID + 恢复步骤 |
| `soft` 轻流程 | 自己认领目录内**新增**独立交付物；只读参考 | 允许（0.7.0 曾误拦） |
| `read` 只读 | `read` / `grep` / `glob` / 只读命令 | 永远放行，不受断路器/编译门影响 |

- 规则只看路径、操作与认领范围，**不看模型名**。
- 认领可机读：`claim_work` 新增可选 `paths: string[]`（相对项目根的前缀/通配）；未填时从 `scope` 文本提取路径兜底，`list_claims` 会标注「scope 不可机读」。
- 规则 ID：`G-RISK-CLAIM-OTHER`、`G-RISK-OUTSIDE-CLAIM`、`G-RISK-OVERWRITE`、`G-RISK-SHARED`、`G-RISK-NO-PATHS`、`G-RISK-NEW-IN-CLAIM`、`G-RISK-NEW-UNCLAIMED`、`G-RISK-COMMAND`、`G-RISK-READ`。

### 改：断路器按「Agent × 规则 × 目标」分桶（`lib/circuit-breaker.js` + `lib/index.js`）

- `TRIP_THRESHOLD = 2` 不变，但失败计数落到桶（`bucketKey(agentId, scopeKey)`），一次文档查找失败不再把整项任务锁进 Trace Mode；
- 只读诊断命令永不被断路拦截；`curl` / `wget` 只有无写方法（`-X POST/PUT/PATCH/DELETE`、`-d`、`--data`、`-F`）且无 `-o` 输出时才判只读；
- 参数校验失败（`invalid arguments` / `missing required`）记为 `soft` 失败：不计数、不触发 Trace Mode；
- 报错给出 `rule_id: "G-CIRCUIT"` 与 `trigger_id`，按 `trace_report` 单步解锁；`trace_report` 校验 `rule_id` / `trigger_id` 与当前桶一致，只清该桶。

### 改：用户确认持久化（`lib/confirmations.js`）

- 把「用户在某轮确认了某个方案/范围」落盘为 `.confirmations.json`（键：项目 + 范围哈希），24 小时内同范围复用；
- `plan gate` / `claim guard` 读取该状态：用户已确认且范围一致时不再要求补范围记录（0.7.0 里用户回复「继续」后仍被拦）；
- 只认显式确认词（继续 / 按这个做 / 可以 / 确认）+ 上一轮有方案摘要；`hard` 拦截（覆盖旧稿、写他人认领）不因确认而放行。

### 改：按交付类型验收（`lib/evidence-policy.js` + `lib/evidence-observer.js` + `lib/index.js`）

| `deliverable_type` | 必需维度 | 说明 |
| --- | --- | --- |
| `deck` / `pptx` | 请求 + 文件 + 环境 + **render** | 渲染产物存在 + 尺寸 + 「同尺寸对照：W×H 与 W×H 一致」；缺则拒 |
| `deploy` | 请求 + 文件 + 环境 | 保留 HTTP 状态行 / 线上 md5 / 本地-远端对照 |
| `doc` / `kbase` / 其他 / 省略 | 请求 + 文件 + 环境 | 0.7.0 原行为 |

- `verification` 自动追加 `changed_paths`、`commands`、`exit_code`、`artifact_hashes`（sha256）；
- `trace_report` 升级：必须带 `trigger_id`（或规则 ID + 源码行），仅「文本里出现 文件:行号」不再通过。

### 改：链路提醒收紧（`lib/link-policy.js`）

- `classifyWrite` 不再把 `args.content` 拼进判定文本：文档正文里提到 `scp` / `ssh` 不再触发部署链路提醒；
- `scp|rsync|ssh` 只在 shell 命令确含这些动词时命中；无中间层时不再输出整段提醒。

### 升级须知

- Host 半只在 DSH 进程启动时加载 → **必须重启 DSH**；重启后 `project_docs → status` 应显示 `host_build: 20261217-1`（本版把 `HOST_BUILD` 从 `20261214-1` 升到 `20261217-1`，用于确认新 Host 半真的加载了；界面刷新不换 Host）。
- 新增配置（均可逐项关回 0.7.0 行为）：
  - `riskGuard: false` —— 关认领风险分级；
  - `scopedBreaker: false` —— 关断路器分桶；
  - `confirmationGate: false` —— 关用户确认持久化与范围复用；
  - `typedEvidence: false` —— 关按 `deliverable_type` 验收。
- 旧状态兼容：0.7.0 的 `scope` 自由文本认领仍可用（自动回退文本解析）；旧断路器文件按原 key 读取。

### 验证

- 全量 `npm test`：**47 套件 / 774 项，0 失败**（`npm test` 脚本本轮补入了 0.7.0 漏挂的 `test-grill.mjs`、`test-script-ration.mjs` 与本版 `test-evidence-policy.mjs`）。
- `npm run smoke`：9 passed, 0 failed。
- 新增套件（均先 RED 后 GREEN）：`test-risk-policy.mjs`（13）、`test-claim-paths.mjs`（7）、`test-confirmations.mjs`（14）、`test-evidence-policy.mjs`（11）；既有套件扩充：`test-link-policy.mjs`（21）、`test-claims-guard.mjs`（19）、`test-circuit-breaker.mjs`、`test-behaviour-guards.mjs`（28）、`test-evidence-observer.mjs`、`test-mount.mjs`（44）。
- 两条回归（设计 §8）已由测试覆盖：已认领目录内新增独立交付物放行（`test-risk-policy.mjs` / `test-claim-paths.mjs`）；覆盖旧稿与写他人认领仍硬拦并带规则 ID（`test-claims-guard.mjs`）。

### 已知限制

- `attempt-budget` 仍按「同一文件两次成功验证之间最多改 3 次」计数，**纯文档文件（README / docs）也会计数**；连续改文档会被误拦（本轮实测撞到一次）。规避：改完一组文档后跑一条真实测试命令（退出码 0）重置预算；后续版本考虑豁免文档文件。
- 确认持久化只覆盖「同日同范围」24 小时；范围变化需重新确认。
- `claim_work` 的 `paths` 是可选字段，旧认领回退文本解析，路径不规范的旧认领会判「scope 不可机读」并提示补填，不会自动改写。
- 断路器分桶后，同一 Agent 在不同目标上的失败互不影响；同一目标仍连续 2 次跳闸（阈值未放宽）。
- 本版未改宿主、未加依赖；`lib/` 新增 4 个模块，`lib/index.js` 为接线改动。

### 提交

- 分支 `gate-recovery-0-8-0`：`04fdd51`（4.6+4.2）→ `d8a8c07`（4.1）→ `0cbd55b`（4.3）→ `78aa008`（4.4）→ `0a9cc6d`（4.5）→ 本提交（4.7 文档与版本）。
