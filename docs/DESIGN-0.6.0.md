# 0.6.0 设计说明 —— 前后端解耦（长任务不阻塞前台）

> 状态：**已批准**（用户裁定：coldstart = B「最多等 4 秒拿真实值，超时回落检查中」；evidence = A「只并发不改语义，门禁不许放水」）。实现落在 worktree `decouple-0-6-0`，完成后合并回主仓库。
> 实现记录见 `docs/RELEASE-0.6.0.md`。

## 1. 要解决的问题

用户实测：插件里有几处在**同步等待**里跑网络 / git / 远端探针，一次调用能让会话卡上十秒到几分钟。慢的不是插件逻辑，是「等」这件事本身。

已核实的四条慢路径：

| 路径 | 位置 | 实测 / 最坏 |
| --- | --- | --- |
| `GET /api/version` → `versionInfo` | `lib/index.js:1056-1058` | 实测 8348 ms（fetch 4 s 失败后回退 curl 8 s，串行） |
| `POST /api/update` → `pullUpdate` | `lib/index.js:1060-1067` | git 拉取，分钟级 |
| `verify_deliverable` 的 `checks` 机器观测 | `lib/evidence-observer.js` 的 `observeAll` | 串行；6 条 HTTP 探针 × 60 s = 最坏 360 s |
| 前端打开面板即 `checkVersion` | `lib/client.js:1961-1963` | 无超时、无取消、无重试 |

现状：`lib/` 41 个模块里**没有任何后台任务机制**。`ask / wait / sleep / timeout / long-command / progress-budget` 六个模块全是「拒绝长等」的门禁 —— 拦住的是模型，插件自己反倒长等。

## 2. 借鉴什么（MOSS-Live 的前后台协同）

要点不是「加个线程」，而是三层分离：

1. **前台**：立即回应，永不空等；
2. **后台**：长任务自己推进，进度可查；
3. **协同层**：共享任务状态，结果在**合适时机**带回对话。

插件已经有第 3 层的落点：`supervisorText` 尾部注入（模型指纹就挂在那里，本就每轮变动，不烧前缀缓存）。0.5.1 的「结论优先回执」也是同一形状 —— 后台任务回执照着它做，行为可预期。

## 3. 决定：复用宿主 jobs，而不是自建总线

已核实（asar 内源码，非猜测）：

- `@deepseek-ai/dsh-tool-jobs/lib/index.js:294` 在 **global 层** `ctx.jobs.attachController("tool-jobs")`；
- `dsh-jobs-local` 的 `servesOwner`：`if (!layers.global.controllers.isEmpty()) return true`；
- ⇒ 宿主已满足 `start(spec)` 的硬门槛，插件调用**不会**遇 `JOB_CONTROLLER_UNAVAILABLE`；
- 契约：`spec.run(handle)` **同步返回** `{ done, cancel }`，`handle` 有 `append(text, options)` / `updateProgress(line)`；`spec.output` 是拉取源数组，由 registry 泵进 ring。

好处是白拿 `list / get / read / kill / wait` 与前端已有的 `jobController.follow` 流。**降级方案必须有**：宿主组合变化时退回进程内任务表，插件不能因为宿主少装一个包就整块不能用。

## 4. 改动清单（每项都带验证方式）

### 4.1 新增 `lib/async-tasks.js`

导出 `normalizeAsyncConfig`、`createTaskBus`、`taskLine`。

- `start({ kind, label, run })` → 先试宿主 `jobs.start(...)`；捕获**任何** error → `fallback = true`，退到进程内 `Map`（LRU 50 条，不落盘 —— 避免新增写盘与隐私面）。
- 状态机 `queued → running → done | failed`，`failed` 带 `error` 一行（截断 200 字）。
- `taskLine(task)` 生成回执一行，形如 `后台任务回执：#update-3f2a… 完成（12.4 s）`。

**验证**：新增 `test/test-async-tasks.mjs`。用假 jobs 服务抛 `JOB_CONTROLLER_UNAVAILABLE` 断言降级路径可用；用正常 stub 断言透传 job id 与 `label`。

### 4.2 新增 `lib/version-service.js`

`createVersionService({ readVersion, refresh, ttlMs })` → `{ read({ allowSync, timeoutMs }) }`。

- 命中 TTL（默认 300 000 ms）→ 直接回缓存，`stale: false`；
- 过期 → 回缓存 + `stale: true`，**触发后台刷新**（不 await）；
- 无缓存 → `allowSync` 时跑一次，但用 `Promise.race` 限时（默认 4 000 ms），超时回 `{ checking: true }`；`!allowSync` 直接回 `checking`。

**验证**：`test/test-version-service.mjs`。假 `refresh` 延时 1 000 ms，断言 `read` 在 50 ms 内返回且 `stale: true`；断言限时到期回 `checking` 而不是抛。

### 4.3 `lib/index.js` 路由改造

- `/api/version`：改读 `versionService`，响应加 `stale` / `checking`；目标 **<100 ms**。
- `/api/update`：改成 `start({ kind: 'update', label: 'pull update', run: () => pullUpdate() })`，立即回 `202 { jobId }`。
- 新增 `GET /api/jobs`：回 `taskBus.list(20)`。

**坑位提醒**（0.5.1 的 P0 教训）：新 helper 必须构造在 tools 对象**之前**的同一作用域，否则闭包取不到、写文档路径整片崩。

**验证**：`test/test-mount.mjs` 增 3 条 —— version 快速返回、update 回 202 且带 jobId、jobs 列表可用。

### 4.4 `lib/evidence-observer.js` 并发化

`observeAll` 串行改并发（`Promise.all`）。本地 `file` / `same` 维度是 stat + md5，毫秒级；HTTP 探针并发后最坏从 `N × 60 s` 降到 `1 × 60 s`。

**保持同步语义不变**（不改成「先回执后观测」除非你另有选择，见第 6 节）。这门禁是「说完成之前必须观测」，语义松动就等于放水。

**验证**：`test/test-evidence-observer.mjs` 增「3 条 http check 并发而非串行」——假 fetcher 记录时间戳，断言总耗时 ≈ 单条耗时而非三倍。

### 4.5 `lib/client.js` 前端

- `checkVersion`：先把已有缓存渲染出来，同时显示「检查中」；收到 `stale` / `checking` 时按 2 s / 4 s / 8 s 退避最多 3 次（总上限约 14 s），不再无超时死等。
- `applyUpdate`：拿到 `jobId` 后轮询 `/api/jobs` 显示进度；失败可点重试。

**验证**：纯函数 `nextPollDelay(attempt)` 单测（`test/test-client-poll.mjs`）：断言序列 `[2000, 4000, 8000]` 且第 4 次返回 `null`（停）。

### 4.6 回执带回

`supervisorText` 尾部（模型指纹之后）追加一行后台任务回执，幂等去重 —— 每个 job 只报一次，`seenJobIds` 挂在 `apply` 作用域（与 0.5.1 回执同构，不重复吵人）。

**验证**：`test/test-supervisor.mjs` 增 2 条 —— 首次出现、第二次不出现。

## 5. 明确不做

- **不做 DSH 新预设模式**（沿用 m07223 的裁定：预设要自带 agent loop / 执行器 / 工具装配，太重）。
- **不做 SSE / WebSocket 新协议**：前端已有 `jobController`，轮询 `/api/jobs` 够用，少一条要维护的活管道。
- **不落盘任务状态**：进程重启后任务表清空。`pullUpdate` 基于 git，可重入，不需要断点续跑。

## 6. 需要你定的两件事

1. **`/api/version` 冷启动（无缓存）怎么表现**：
   - A 立即回「检查中」，后台刷新（永不阻塞，第一次看到的是空数据）；
   - B 允许等最多 4 s 拿真实结果，超时才回落「检查中」（首次有数据，最坏等 4 s）。
2. **`verify_deliverable` 的 HTTP 探针要不要转后台**：
   - A 只并发、不改语义（最坏 60 s 而非 360 s）；
   - B 长探针转后台，立即回「已接收，观测中」，观测结果下一轮带回（前台永不卡，但「完成宣告」要跨一轮才落定）。

## 7. 实施顺序与回退

顺序：4.1 → 4.2 → 4.3 → 4.4 → 4.5 → 4.6，每步一提交，每步先跑该套测试再跑全量。

回退：每步都是**新增模块 + 接线**，不删既有导出；`asyncTasks: false` / `versionTtlMs: 0` 两个配置开关可逐项关掉，回到 0.5.2 行为。