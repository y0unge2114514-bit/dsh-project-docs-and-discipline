# 26.12.23：`flow_status` 流程检查、认领临期提示、证据漂移标记（CalVer 首版）

> 版本号自本版起按日期（CalVer）发布：`26.12.23` 对应 2026-12-23。不与语义化「破坏性变更」挂钩；同一天不发第二版。Host 构建号 `20261223-1`。

## 这一版解决什么

0.8.x 把「证据要机器留痕」「认领要带租约」做进了门禁，但一个 agent 开工或收工前仍要自己拼接多个只读调用才知道：认领还剩多久？上次验证过的文件现在变了没有？Team 里还有什么任务？这一版把它们收进一个**只读**动作 `project_docs({ action: "flow_status", project })`，并补上认领的临期字段。

## 新增 / 变更

### 1. `flow_status`（只读）

- `claims`：活跃认领，逐条带 `expires_at`（与 `expiresAt` 同值的 ISO 串）、`remaining_minutes`（向上取整，过期归零）、`expires_soon`（默认 ≤15 分钟为真；16 分钟为假；无效到期时间不报临期）。**只读不清理**：读取时使用 `activeClaims(..., { prune: false })`，不删除过期认领文件（store 的默认清理语义保持不变，仍由 `list_claims` 等调用）。
- `evidence`：最近 **20** 条验证记录（最新的保留），逐文件比较**验证当时插件机器观测的 md5**（`observed_artifacts`）与当前文件 md5：
  - `fresh`：当前 md5 与机器观测相同；
  - `stale`：文件已变，附 `current_md5`；
  - `missing`：文件被删除；
  - `unverifiable`：旧记录没有机器观测、只有调用方自报，或自报与机器观测不一致（不把自报冒充证据）。
  - 漂移只标记，不自动作废记录，不阻断任何写入；`fresh` 也只说明本地文件没变，不代表远端部署或结论仍然正确。
- `tasks`：仅在当前会话的 Team 服务可用时返回真实任务快照，并标明 `scope: "team-session"`（属于会话，不是按项目过滤）；服务缺失、Team 未开启、读取抛错分别如实降级为 `available: false` 及原因，认领与证据段照常返回。没有可用任务时不会伪造任务板。
- `next_actions`：面向当前 agent 的行动建议（临期认领续租、漂移证据重验、可处理任务等）。
- 项目不存在时与 `list_claims` 一样明确报 `项目 X 不存在`，不返回空成功。
- 纯只读：不写 store、不发网络请求。

### 2. 认领派生字段（`list_claims` / `claim_work`）

- `list_claims` 的每条记录新增 `expires_at`、`remaining_minutes`、`expires_soon`；不改变 `activeClaims` 的过滤语义。
- `claim_work` 更新认领的回执给出续租后的到期时间与剩余分钟提醒。
- **不做临期硬拦截**：临期仍可写，只是提示；真正过期后的写入仍由既有认领门禁负责。

### 3. `observed_artifacts`（`verify_deliverable` → store）

- `verify_deliverable` 成功登记时，把 `auditEvidence` 由机器 checks 实际观测到的 `artifact_hashes` 作为 `observed_artifacts` 存入验证记录；调用方自报的 `artifact_hashes` 仍原样保存（兼容旧行为），但漂移判断只信机器观测。
- store 只接受 `Record<string,string>`，过滤空值/非字符串；key ≤260、value ≤128 字符、最多 80 项。旧记录无需迁移，没有该字段时按 `unverifiable` 显示。

### 4. 版本与文档

- `package.json` 版本 `26.12.23`；`lib/build-info.js` 的 `HOST_BUILD` 为 `20261223-1`。
- README 增加能力行、`flow_status` 工具条目与专节。
- 新增本文档；`docs/DESIGN-26.12.23.md` 为批准的设计与裁定记录。

## 兼容性

- 既有 action 的既有字段全部保留；新增字段为向后兼容的增量。
- `verify_deliverable` 的通过与否判定不变；`observed_artifacts` 只影响 `flow_status` 的漂移展示。
- 旧验证记录、只有自报哈希的记录仍可读，标为 `unverifiable`，不会被删除。

## 验证（2026-12-23，worktree `flow-status-26-12-23`）

- 专项：`node test/test-flow-status.mjs` → 17 passed, 0 failed；`node test/test-risk-overwrite.mjs` → 5 passed, 0 failed；`node test/test-self-update.mjs` → 14 passed, 0 failed。
- 全量：`npm test` → 退出码 0，57 个测试文件串联运行，全部套件汇总为 0 failed（新增 `test-flow-status.mjs` 17 项已含）。
- 冒烟：`npm run smoke` → 退出码 0（kb / 挂载 / 会话三组；含 kb 18 项）。
- 隐私扫描：`node scripts/privacy-scan.mjs` → 扫描 153 个文件，未发现隐私信息（同时把测试里机器相关的绝对路径与形似真实摘要的自报值改成了可移植写法）。
- 因 CalVer 版本 `26.12.23` 大于旧自更新测试 fixture 的 `9.9.9`，把该 fixture 改为 `99.0.0`（只改测试数据，不改版本比较逻辑）；`test-risk-overwrite.mjs` 的 ROOT 改为可移植的 `process.cwd()` 以通过隐私扫描。两处均属测试可移植性维护，不影响产品行为。

## 已知限制

1. **Team 快照未在真实 Team 会话中联调**：`agentTeams` 的行为来自宿主源码阅读，单测用注入替身覆盖真实快照形状、关闭与抛错降级；默认未开启 Team 的会话只会看到如实降级。启用 Team 后需另做一次联调。
2. 任务不按项目归属（`scope: "team-session"`），跨项目 Team 可能看到别的项目任务。
3. md5 漂移只覆盖本地文件；远端部署、HTTP 响应、数据库状态变化不在检测范围。
4. 自报 hash 不可追溯补算；旧记录只能是 `unverifiable`。
5. 每次 `flow_status` 对最近 20 条记录里的本地文件重算 md5；成本可控，尚未做缓存/分页。
6. 规则族 0.8.x 的既有已知波动（Windows 上 `test-store.mjs` 并发锁偶发 `EPERM`）未在本版顺手修，留待单独评估。
