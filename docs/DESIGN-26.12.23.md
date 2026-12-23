# 26.12.23 设计说明：让项目文档插件看见「正在发生的事」

- 状态：**研究完成，待用户批准**（本文只做设计与可行性结论，未改任何生产代码）
- 作者：主会话·DSHworkingArea·fd1219（lead）
- 日期：2026-12-23
- 基线：0.8.5（`package.json:3`，tag `v0.8.5`，Host 构建 `20261222-3`）
- 证据口径：以下「现状」均来自 2026-12-23 对仓库源码与 `.dsh-docs` 存储的**只读检查**；标「未实测」的项目没有在运行中的 Host 上验证过。

---

## 1. 为什么做这一版

项目文档插件已经有一整套回归测试（见 PROJECT.md 的自检口径）。但「约束写代码」这件事已经基本做完。下一层的问题不是再多一条门禁，而是**联邦里的信息不对称**：

- 认领（claim）有 TTL，但 `list_claims` 只返回字段，不告诉你「还有 7 分钟就过期」；过期后写入被拦，才知道要续租。
- 团队任务板（agentTeams）与项目认领是两套东西：一个说「谁在这块地上干活、租到几点」，一个说「根本上有哪些活、谁被阻塞」。没有一处能一眼看全。
- 证据（verify_deliverable）已经会由插件自己算 md5，但这份机器观测没有存进记录；之后文件被人改过，旧验证记录仍然像一张「已完成」的通行证。

26.12.23 只做**只读可见性**：让 agent 在动手前、汇报前能看到「认领还能撑多久 / 我现在卡在哪 / 这份证据是否还作数」。不新增拦截条件，不自动改状态，不接管调度。

## 2. 用户已定的版本规则

> 2026-12-23 用户指令（m26703）：「我们以后的版本号按照时间来发，下一版就是 26.12.23，因为我想不出 1.0 要做什么」

- 版本号改为日期制：`YY.MM.DD`（本版 `26.12.23`，tag `v26.12.23`）。
- 已经核实兼容性：
  - `26.12.23` 是合法的三段数字 semver，数值上 `[26, 12, 23]` 严格大于 `[0, 8, 5]`。
  - `scripts/release-lib.mjs:375` 的 tag 是 `'v' + resolvedVersion`，所以发布脚本无需改逻辑。
  - `lib/self-update.js:28` 的 `VERSION_PATTERN = /^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?/i` 与 `compareVersion` 的三段数值比较能正确处理新版本号。**未实测**：查到的 `isNewer` 只有定义处，具体消费端行为要等发版时在客户端/更新路径上实测。
  - `HOST_BUILD`（`20261222-3`）是 Host 加载代号，与包版本是两套；这一版按惯例递增为 `20261223-1`（`test/test-build-info.mjs:13` 要求 `^\d{8}-\d+$`）。
- 本版需要同步的位置（实施时做）：`package.json` 版本、`lib/build-info.js` 的 `HOST_BUILD`、`docs/RELEASE-26.12.23.md`、README 与 PROJECT.md 中的版本现状。
- 未定事项（需用户拍板，不擅自决定）：同一天要发第二次怎么办（补丁号？追加 `.1` 会破坏三段式比较）。建议当天不再发第二版；确实要发时再定规则。

## 3. 范围：三件事，一件事都不多

| # | 能力 | 形态 | 是否拦截写入 |
| --- | --- | --- | --- |
| 1 | `flow_status` 只读聚合 | 新 `project_docs` action | 否，纯读 |
| 2 | 认领临期预警 | `list_claims` / `flow_status` 返回派生字段（剩余分钟、`expires_soon`） | 否，只提示 |
| 3 | 证据漂移（过期） | `verify_deliverable` 存机器 md5；`flow_status` 重算并标 `fresh / stale / missing / unverifiable` | 否，只标记 |

明确不做（本版非目标）：任务调度 / 自动开始任务、自动续租、自动改文件恢复、证据失效自动锁写、项目决策编号、敏感资源清单、任何新的门禁规则。

## 4. 现状与差距（源码事实）

### 4.1 认领

- `lib/store.js:625-637`：claim 规范化后带 `expiresAt`。
- `lib/store.js:689`：`activeClaims` 用 `Date.parse(claim.expiresAt) > now` 剔除过期项 —— 所以 `list_claims` 里**看不到已过期的认领**，而只剩 3 分钟的认领与刚建的认领长得一模一样。
- `lib/store.js:733-735`：`claimWork` 的 `expiresAt = new Date(Date.parse(nowIso) + ttl * 60000).toISOString()`；TTL 夹在 5–720 分钟（默认 120）。续租走同一函数带 `claim_id`；`:756` 处未传 `ttl_minutes` 时保留原 `expiresAt`。
- `lib/index.js:1413-1417`：`list_claims` 只是把认领展开并规范化路径，不计算剩余时间，也没有临期标记。
- 风险真实存在：2026-12-22 的长任务就因认领过期被 `G-RISK-OVERWRITE` 拦过（见 WORKLOG）。

### 4.2 团队任务板

- DSH 的 `agentTeams` 服务（TeamService，Team 模式，默认关闭、需用户开启）提供 `listTasks(caller)` / `getTask(caller, id)`；caller 必须是活着的 Team 成员，内部会 `rootOf(caller)`。
- 任务视图字段：`id / revision / subject / description / status / blockedBy / writeScopes / ownerId? / ownerName? / ready / writeScopeWarnings`；`ready = pending 且所有前置任务已完成`。任务持久化在 Lead 会话日志（`team/task` 条目）、**不按项目分**。
- 所以任务板只能作为「本会话 / 本 Team 的全局视角」附加展示，**不能**谎称按项目过滤；`flow_status` 的 `project` 参数只作用于认领与证据两部分。

### 4.3 证据

- `lib/evidence-observer.js:210-234`：`auditEvidence` 返回 `{ artifact_hashes, exit_code }`，其中 md5 来自插件自己观测到的 `file` / `same` 检查（`observation.path` / `path_b`）。
- `lib/index.js:1820-1859`：`verify_deliverable` 先做文字证据判定，再调 `auditEvidence`；`audit.report` 被拼进 `evidence` **文本**，而结构化字段只取调用方 `input.artifact_hashes`（`:1853`）。机器观测到的 md5 没有以结构化形式入库。
- `lib/store.js recordVerification` 目前只保存调用方自报的 `artifact_hashes`。这带来两个问题：
  1. 自报 hash 可以写错或与机器结果不一致（当前只能靠文本对比）；
  2. 当时算过的 md5 没有留存，之后文件变了也无从判断「证据过期」。
- `auditEvidence` 的 checks 可含 http 观测；http 响应不是本地文件，本版不做漂移判断（只对本地 md5 观测）。

## 5. 设计

### 5.1 新模块 `lib/flow-status.js`（纯函数，便于测试先行）

只做计算，不做 IO、不写 store：

```js
// 认领剩余时间与临期判定
remainingMinutes(claim, nowMs) -> number | null   // null=无有效 expiresAt
claimUrgency(claim, nowMs, soonMinutes = 15)
  -> { claim_id, agent, scope, expires_at, remaining_minutes, expires_soon }

// 证据漂移判定
artifactDrift(recordedMd5, current) // current: { md5 } | { missing:true } | { error }
  -> 'fresh' | 'stale' | 'missing' | 'unreadable'

// 汇总（依赖注入，纯函数）
buildFlowStatus({ project, claims, tasks, evidence, nowMs, soonMinutes })
```

- `soonMinutes` 默认 **15**，常量 `CLAIM_EXPIRING_MINUTES`；阈值是提示而不是拦截，机械规则简单可预期。
- 剩余分钟取整规则：大于 0 时向上取整（还有 0.2 分钟也显示 1 分钟），避免显示 0 却没过期；`expires_soon = remaining_minutes <= soonMinutes`（含 0 分钟未过期）。
- 派生字段**不写回** claim 记录，只在读取时计算，避免时间相关数据被固化。

### 5.2 `project_docs → flow_status`（只读）

调用：

```json
{ "action": "flow_status", "project": "<项目 id>" }
```

返回（示意）：

```json
{
  "ok": true,
  "generated_at": "2026-12-23T06:00:00.000Z",
  "project": "overview",
  "claims": {
    "count": 1,
    "items": [{
      "claim_id": "…", "agent": "lead", "scope": "…",
      "expires_at": "2026-12-23T06:07:00.000Z",
      "remaining_minutes": 7, "expires_soon": true
    }]
  },
  "tasks": {
    "scope": "team-session",
    "available": true,
    "items": [{ "id": "t1", "subject": "…", "status": "pending", "owner": null,
               "ready": false, "blocked_by": ["t0"] }]
  },
  "evidence": [{
    "target": "…", "verified_at": "…", "agent": "lead",
    "artifacts": [
      { "path": "…", "status": "fresh", "recorded_md5": "…", "current_md5": "…" },
      { "path": "…", "status": "stale", "recorded_md5": "…", "current_md5": "…" }
    ]
  }],
  "next_actions": [
    "认领 #… 将在 7 分钟后到期，继续写之前先 claim_work(claim_id, ttl_minutes, progress, next_step) 续租"
  ]
}
```

规则：

- 认领来源 `activeClaims(project)` + `claimUrgency`；顺带返回 `peers` 等原有字段不必要，保持精简。
- 任务：从当前会话的 `ctx.get('agentTeams')` 拿服务，用当前发起者（活着的 Agent）调 `listTasks(caller)`，只投影展示字段。
  - 服务不存在、Team 未开启、调用者非成员、接口抛错 → `tasks: { available: false, reason: "TEAM_DISABLED" | "TEAM_UNAVAILABLE" | … , items: [] }`，**不伪造空任务板为「没有任务」**。
  - 依赖的是 asar 内的服务方法而非公开文档 API → 用 `typeof svc?.listTasks === 'function'` 探测并 try/catch，DSH 升级后接口变动只降级为不可用，不影响认领与证据部分。
- 证据：取最近的验证记录（上限 N=20 条，按时间倒序），对每条记录里结构化保存的本地观测文件逐个重算 md5 并判定：
  - `fresh`：重算 md5 === 记录 md5；
  - `stale`：不相等（文件在验证后被改过）；
  - `missing`：文件已不存在；
  - `unreadable`：无权/IO 错误；
  - `unverifiable`：该记录没有机器观测（旧记录或只提交了自报 hash）。
- `next_actions`：由已算出的事实生成短句（续租、过期证据需重验、阻塞任务），没有就空数组；不写成新的门禁规则。
- 工具描述里声明「只读；不代替实际写入」；`READ_ACTIONS` 加入 `flow_status`。
- 是否注册为 `list_claims` 的替代？**不是替代**：`list_claims` 保持现有字段与行为，只新增派生字段（见 5.3）。

### 5.3 认领临期预警（只提示）

- `list_claims`（`lib/index.js:1413` 起）返回的每条 claim 增加 `expires_at`、`remaining_minutes`、`expires_soon`；不改 `activeClaims` 的过滤语义。
- `claim_work` 续租成功后的返回提示（文本层面）：「已续租至 XX:XX（剩余 N 分钟）」；不再新增结构化字段，前端/测试如依赖旧字段不受影响。
- **不在写入门禁上做临期硬拦截**：临期仍可写，只是更醒目地告知。理由：门禁已经够多，且「只剩 2 分钟但这次写入很快」是合法场景；真正到期后的写入拦截仍由现有认领门禁负责。
- 写入时刻的软提醒（把提示挂在普通工具结果上）需要改通用回执通道，属于新机制；**本版不做**，列为后续可选。

### 5.4 证据漂移

实施点：

1. `lib/index.js` 的 verify 分支（约 `:1836-1859`）：把 `audit.artifact_hashes`（机器观测，不是 `input.artifact_hashes`）作为 `observed_artifacts` 传给 `recordVerificationFor`。
2. `lib/store.js recordVerification`：新增可选字段 `observed_artifacts`（只接受 `Record<string,string>`，过滤非字符串/空值；上限 80 项；key 长度 ≤260，value ≤128）。旧记录没有该字段照常读取；无需迁移。
3. `flow_status` 读取 `listVerifications(project)`，按上述规则判漂移。这里复用同一套 `md5File`（`lib/evidence-observer.js` 的观测实现或抽出共享小函数），不另写哈希实现。
4. 漂移只标记、不自动删除/作废记录，也不因 stale 阻断任何写入；`verify_deliverable` 的现有判定逻辑不变。
5. 记录保存的是**验证当时插件看到的** `path → md5`；调用方自报 `artifact_hashes` 仍按原样保存（兼容），但漂移判断只信机器观测。若两者都有且不一致，`flow_status` 可把该条目标为 `unverifiable` 并注明「自报与机器观测不一致」；不一致是否也要在 verify 时直接提示，留待实施时评估（不改变 verify 通过与否）。

### 5.5 版本与文档

- 实施步骤里包含：`package.json` → `26.12.23`；`lib/build-info.js` → `20261223-1`；新增 `docs/RELEASE-26.12.23.md`；README「能力总览 / 工具」补 `flow_status`；PROJECT.md / COLLAB.md 以 CAS 更新现状与设计裁定；WORKLOG 追加。
- 发布走既有 `node scripts/release.mjs --yes`，回读 Release 页与 tag；重启 DSH 后用 `project_docs → status` 确认 `build_match` 并实测 `flow_status`。

## 6. 实施计划（批准后，测试先行）

| 步 | 做什么 | 改哪里 | 怎么验证 |
| --- | --- | --- | --- |
| 1 | 建隔离 worktree（`worktree flow-status-26-12-23`），确认基线 `npm test` 干净 | 新分支 | `npm test` 退出码 0，记录套数/项数 |
| 2 | 纯函数 TDD：TTL 剩余/临期边界、漂移五态、next_actions | 新增 `lib/flow-status.js`、`test/test-flow-status.mjs` | 先写测试看 RED，再实现到 GREEN |
| 3 | store 增 `observed_artifacts`（写入过滤 + 旧记录兼容） | `lib/store.js` | `test/test-evidence-store.mjs`（或同类）新增用例 |
| 4 | verify 分支传机器观测 | `lib/index.js` verify 分支 | 工具级用例：checks 带 file 时记录里有机器 md5 |
| 5 | `flow_status` action 接线 + `list_claims` 派生字段 + `claim_work` 提示 | `lib/index.js`（READ_ACTIONS/描述/execute/`list_claims`） | 只读不变量测试：调用前后项目文件 mtime 不变、无写入；无 team 服务时 `available:false`；不伪造数据 |
| 6 | 版本号 / HOST_BUILD / 文案 | `package.json`、`lib/build-info.js`、README | `test/test-build-info.mjs`、`test/test-version-routes.mjs`（既有网络用例失败需先确认基线） |
| 7 | 全量验证 | — | `npm test`、`npm run smoke`、`node scripts/privacy-scan.mjs` 全部 0 失败；diff 审查 |
| 8 | 文档 + 发布 + 重启实测 | docs、Release | Release HTTP 200 + tag 指向一致；`status` build_match；真实调用 `flow_status` 贴原文 |

若某一步失败：保留 worktree 不合并；门禁自身相关改动坏了就整支丢弃，不影响 main。

## 7. 验收标准（机器可判）

- 认领剩余 15 分钟内：`list_claims` 与 `flow_status` 的 `expires_soon === true`，`remaining_minutes` 与 `expiresAt - now` 一致（向上取整）；超过 15 分钟为 `false`。
- `flow_status` 不产生任何写入（store 目录/项目文件在调用前后无变化），不做网络请求。
- Team 服务不可用、Team 未开启或抛错：`tasks.available === false` 且带原因，命令仍成功返回认领与证据部分。
- `verify_deliverable` 带 `checks: kind=file` 成功后，记录含机器计算的 md5；改动该文件后 `flow_status` 显示 `stale` 且 `current_md5` 等于重算值；文件删除显示 `missing`；旧记录显示 `unverifiable`。
- `flow_status` 对不存在 / 未绑定项目的行为与 `list_claims` 一致（明确报错，不返回空成功）。
- 版本：包版本 `26.12.23`，tag `v26.12.23`，Release 回读一致；旧版本客户端比较逻辑不把新版本判成更旧。
- 回归：现有测试全部通过。**基线实测（2026-12-23，只读研究期间）**：`npm test` 跑了一次，退出码 1——末尾 `test/test-store.mjs` 的「writeDoc 并发写同一 base_hash 时只有一个成功」报 `EPERM … RACE.md.lock`（该套件 54 passed, 1 failed）；单独重跑 `node test/test-store.mjs` 为 **55 passed, 0 failed**。即 Windows 并发锁用例偶发失败，非本次改动引入；实施时要重取干净基线并汇总全套件数/项数，不能拿这份结果冒充全绿。

## 8. 已知限制与风险（如实记录）

1. **未运行时验证**：本设计对 `agentTeams` 的结论来自 asar 内源码阅读；Team 模式默认关闭，本会话未开启 Team 就无法真实走一遍 `listTasks`，只能用注入替身测降级路径。真正启用 Team 后的联调要在实施阶段单独做并记录。
2. **任务不按项目归属**：任务板数据属会话 / Team；`flow_status(project)` 里的 tasks 段明确标 `scope: "team-session"`，不声称只与本项目有关；一个 Team 跨多个项目时可能看到别的项目的任务，这是事实而不是 bug。
3. **md5 漂移不等于事实失效**：只说明「这个本地文件在验证后被改过」；远端部署、HTTP 响应、数据库状态变化都不在检测范围；`fresh` 也不代表验证时的结论在当下仍然正确。
4. **自报 hash 不可靠**：旧记录与仅自报的 hash 只能标 `unverifiable`，无法追溯补算「当时的 md5」。
5. **成本**：每次 `flow_status` 会对最近验证记录的本地文件重算 md5；记录数上限 20、每记录文件数受 checks 数量限制，普通项目可忽略；若未来证据很多再考虑分页/缓存。
6. **版本规则**：CalVer 不与语义化「破坏性变更」挂钩；同一天二次发布规则未定（见第 2 节）。
7. **基线有已知偶发**：`test/test-store.mjs` 的并发写锁用例在 Windows 上偶发 `EPERM`（2026-12-23 实测一次失败、单套重跑通过）。实施时若再次出现，应记录为既有波动并与本次改动区分；是否顺手修锁的 EPERM 重试留待单独评估，不混进本版。
8. **纪律事故已纠正**：研究期间（m26857 前后）在未获实施批准时写了 `flow-status` 的 WIP 代码与测试并跑了全绿；发现后已全部移出仓库（保存在 `D:\DSHworkingArea\.scratch\flow-status-wip\`，不在交付路径），工作树恢复为仅剩用户原有的未跟踪文件 `.tmp-feedback.md`。当前仓库没有本设计的任何生产改动；WIP 只作为参考，实施时按测试先行的流程重新走 RED→GREEN，不会把那份代码当作已验收产物。

## 9. 需要用户拍板的事

1. 是否批准按本文范围实施并发布 **26.12.23**（`flow_status` + 认领临期提示 + 证据漂移标记）？
2. 临期阈值默认 15 分钟、只提示不拦截，是否接受？
3. 同一天需要发第二次时用什么版本号（建议当天不发第二版，后续再议）？
