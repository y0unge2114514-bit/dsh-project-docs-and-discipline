## 0.6.0 —— 前后端解耦：长任务不再堵住前台

这一版没有加新的门禁，而是修插件自己的毛病：它拦住模型的长等，自己却在同步等待里跑网络、git 和远端探针。

- `GET /api/version` 实测 **8348 ms**（fetch 4 s 失败后回退 curl 8 s，串行）；
- `POST /api/update` 直接在请求里跑 git 拉取，分钟级；
- `verify_deliverable` 的机器观测串行，6 条 HTTP 探针最坏 `6 × 60 s`；
- 前端一打开面板就 `checkVersion`，既没超时也没重试。

`lib/` 里 41 个模块，`ask / wait / sleep / timeout / long-command / progress-budget` 六个都在拒绝长等，
却没有一处后台任务机制 —— 拦人的和被拦的是同一件事。

### 新增：进程内后台任务总线（`lib/async-tasks.js`）

先借宿主的 `jobs` 服务（前端本来就有 `jobController` 能看），拿不到就退到进程内 LRU **50** 条，
**不落盘**（不扩大隐私面，进程重启即清空；`pullUpdate` 基于 git，可重入）。

- 状态机 `queued → running → done | failed`；失败带一行原因（截断 **200** 字）；
- `taskLine(task)` 生成回执一行，形如 `后台任务回执：拉取更新 完成（12.4 s）`；
- `collectReceipts({ tasks, seen, limit })` 去重：**只有真报了的任务才进 `seen`**。
  在跑的不进（否则它完成时会被永久忽略）；因 `limit` 被截掉的也不进（否则永远等不到回执）。

### 新增：版本服务（`lib/version-service.js`）

缓存 TTL 默认 **300 000 ms**，冷启动最多等 **4 000 ms**：过期先回旧值再后台刷新，
冷启动超时回落「检查中」。**永不抛错、永不无限等待**，单飞（同一时刻只一次刷新）。

开关 `versionTtlMs: 0` → 立即过期（等同 0.5.2 行为）。

### 改：三条路由（`lib/index.js`）

| 路由 | 改动 |
| --- | --- |
| `GET /api/version` | 改读版本服务，带 `source: cache / stale / fresh / timeout`；不再现场打网络 |
| `POST /api/update` | 转后台，立即回 **202 + jobId**；`asyncTasks: false` 时退回同步 |
| `GET /api/jobs` | 新增，回任务列表（`limit` 默认 20） |

### 改：证据观测并发化（`lib/evidence-observer.js`）

`observeAll` 由串行改并发（`CHECK_CONCURRENCY = 6`），最坏从 `N × 60 s` 降到 `1 × 60 s`。
**语义没动**：仍是「说完成之前必须观测」，返回顺序与 `checks` 一致 —— 门禁松一格就是放水。

### 改：前端不再死等（`lib/client.js`）

- `checkVersion`：先把缓存渲染出来，遇到 `source: timeout` 才按 **2 s / 4 s / 8 s** 退避最多 3 次（总预算约 14 s），第 4 次直接停；
- `applyUpdate`：拿到 `jobId` 后轮询 `/api/jobs`，`done` / `failed` 都收口，**最多 3 次**后报「拉取耗时过长」；
- 判据写死为「只有拿不到结果才继续问」：有缓存/有值再问纯属浪费，带 `error` 再问只会把同一个错误说三遍。

### 改：后台回执带回对话（`lib/index.js`）

`supervisorText` 尾部（模型指纹之前）追加后台任务回执，**每个任务只报一次** ——
`seenJobIds` 挂在 per-agent 状态里，报过的 ID 不进下一轮。最多报 3 条。

### 升级须知

- Host 半只在 DSH 进程启动时加载 → **必须重启 DSH**；重启后 `project_docs → status` 应显示
  `host_build: 20261213-1`、`build_match: match`。
- 新增配置：
  - `asyncTasks: false` —— 关后台任务，`/api/update` 回到同步等待；
  - `versionTtlMs: <毫秒>` —— 版本缓存时长，0 为每次重查；
  - `versionColdTimeoutMs: <毫秒>` —— 冷启动最多等多久，默认 4000。

### 验证

- 全量回归：39 套测试、672 条断言、0 失败。
- 新增套件：`test-async-tasks`（16）、`test-version-service`（11）、`test-version-routes`（12）、
  `test-client-poll`（7）、`test-task-receipts`（6）。
- `node --check`：`lib/index.js`、`lib/client.js`、`lib/async-tasks.js`、`lib/version-service.js` 全部 0。