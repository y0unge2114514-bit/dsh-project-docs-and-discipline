# 26.12.23-hotfix.1 — 构建关系误报修复、Team 真联调、Windows 并发锁 EPERM

发布日期：2026-12-23（同日对 `26.12.23` 的第一次 hotfix；按用户 m27983 规则，同日第 n 次更新版本号后缀 `hotfix.n`）
基线：`v26.12.23`（`177aa67`）· 分支：`build-relation-26-12-24`（worktree）

## 这版修了什么

### A. `status.build_relation`：`host-ahead` 不再被误报成「Host 还是旧进程」

`lib/build-info.js` 新增纯函数 `buildRelation(clientBuild, hostBuild)`：按构建号 `YYYYMMDD-N` 的日期与序号比较，返回 `match` / `host-ahead` / `client-ahead` / `unknown`。`project_docs({ action: "status" })` 保留既有的 `host_build` / `pid` / `client_build_last` / `build_match` 等字段，新增 `build_relation`，并按方向给出 `note`：`host-ahead` 说明 Host 比界面构建号新、判断是否换新进程看 `host_build` / `pid` / 启动时间，不再断言「Host 仍是旧进程」；`client-ahead` 才提示需要重启 DSH；`unknown` 如实说明缺值。

旧版只看字符串是否相等：Host 已重启到更新的构建、客户端上报仍是旧号时，被误报为「Host 仍是旧进程」。本次同时把 `HOST_BUILD` 与 `CLIENT_BUILD` 升到 `20261223-2`。

### B. Team 真任务联调

在真实 Host（`20261223-1`，Team 已启用）里创建 `task-1`（仅作联调、无文件写入范围），`project_docs({ action: "flow_status" })` 的 `tasks` 段真实出现该任务；`claim` → `complete` 后再次读取，显示为 `[completed]`。确认不是仅靠注入替身的单测。联调任务保留在会话任务板作为历史记录。

### C. Windows 并发锁 `EPERM`（`test-store.mjs` 偶发波动）

**现象**：多个写者同时抢同一文档锁时，偶发 `EPERM: operation not permitted, open`（`lib/store.js` 的 `fs.open(lockPath,'wx')`）或 `EPERM ... read`（读锁文件判断 stale）。压测脚本 20 个写者 × 40 轮在修复前复现 12 次 EPERM（分布为 open / read 两类栈）。

**根因**：Windows 上持有者释放锁用 `fs.rm`，删除挂起期间另一个写者 `open('wx')` / `read` 同一路径可能得到 `EPERM`（或 `EBUSY`），而不是 `EEXIST` / `ENOENT`。原代码只把 `EEXIST` 当作「锁被占用」。

**修复**（`lib/store.js`）：新增 `isTransientLockError(error)`（仅 `EPERM` / `EBUSY`）；`withDocLock` 在抢锁时把瞬时错误视为竞争并等待重试，读锁遇到瞬时错误时跳过本轮 stale 判定继续等；`readJson` 与 `withDocLock` 支持注入 `ops`，释放阶段读锁同样走该路径。已观测的 `EPERM` 只来自 `open('wx')` 与读锁文件两类调用栈，压测未在 `rm` 阶段出现。持久性错误（如 `EACCES`）仍原样抛出；8 秒超时仍以 `doc_locked` / `doc_conflict` 结束，不静默丢写。

**验证**：`test/test-store.mjs` 新增 3 项锁回归（瞬时判定、注入 `open`/`read` 的 `EPERM` 重试成功、`EACCES` 不被吞），共 58 项全过；修复后同一压测 20 写者 × 40 轮 → 40 轮全部有且仅有一个成功、无坏轮、无 EPERM，竞争失败全部是 `doc_conflict`（760 次）。压测脚本是临时 scratch，未提交；回归以可重复的注入测试为准。

## 验证（2026-12-23，worktree `build-relation-26-12-24`）

- 专项：`node test/test-build-info.mjs` → 6 passed, 0 failed；`node test/test-flow-status.mjs` → 18 passed, 0 failed（新增 status 接线：旧/新客户端构建号 + Host 当前构建号 → `host-ahead` / `client-ahead` / `match` 及文案）；`node test/test-store.mjs` → 58 passed, 0 failed；`node test/test-risk-overwrite.mjs` → 5 passed, 0 failed。
- 全量：`npm test` → 退出码 0；54 个套件摘要行合计 855 项通过、0 失败（按 `N passed, 0 failed` 与 TAP `# pass N` 汇总）。
- 冒烟：`npm run smoke` → 退出码 0：统一信息库 18 项 + 挂载 9 项 + 会话 9 项，共 36 项全过。
- 隐私扫描：`node scripts/privacy-scan.mjs` → 扫描 155 个文本文件，未发现隐私信息。
- 真实 Host：发布前运行中的仍是 `20261223-1`（`26.12.23`）；B 项 Team 快照已在该真实 Host 上联调通过。A 项 `status.build_relation` 与 C 项锁修复要重启 DSH 加载 `20261223-2` 后才会在运行进程中生效；重启后的真实回读另行登记。

## 已知限制

1. `build_relation` 依赖客户端最近一次上报的构建号；从未打开过界面或上报文件缺失/损坏时为 `unknown`，不会猜测。
2. `build_relation` 只比较 Host 与客户端构建号，不代表界面代码已完成热更新；`host-ahead` 下界面刷新后才会把新构建号上报为一致，但 Host 是否生效以 `host_build` / `pid` / 启动时间为准。
3. Windows 锁修复只针对已观测的 `EPERM` / `EBUSY` 瞬时竞态；真正无权限（`EACCES`）或磁盘错误照常暴露。压测是概率性验证，不能证明竞态在任意调度下绝不出现。
4. 上一版（`26.12.23`）已知限制仍适用：Team 任务属于会话而非项目；md5 漂移只覆盖本地文件；旧的自报哈希记录只能是 `unverifiable`；`flow_status` 每次重算最近 20 条记录的本地文件 md5。
5. 本 hotfix 不改 `project_docs` 写入门禁、认领 TTL、证据登记判定逻辑。
