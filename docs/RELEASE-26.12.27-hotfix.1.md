# 26.12.27-hotfix.1 — DSH 0.4.0-rc.1 兼容核对与后台任务契约修复

## 改动

- 按 DSH `0.4.0-rc.1` 官方升级指南和宿主包源码逐项核对插件边界：工具注册 / 门禁、路由、系统提示 section、事件、会话与 Agent 查询、模型选择、客户端槽位仍相容；插件没有 `@deepseek-ai/*` 运行时 import，也没有 React 已移除 API 的调用。范围、证据和逐项表见 `docs/COMPAT-DESIGN-26.12.25.md` 第 7 节。
- 修复 `lib/async-tasks.js` 的宿主 `jobs` 适配：rc1 的 `hooks.done` 接受 `JobOutcome`（`status` 只能是 `completed` / `failed` / `killed`），旧实现返回插件内部 `state`，会让宿主 job 状态落空。现在成功、失败、取消分别提交正确 outcome；任务启动推迟到宿主确认受理；取消后消费者立即结算且迟到结果不翻转终态。
- 宿主模式下由插件提交的任务有影子记录，`status.task_bus` 与 `/api/jobs` 可见；`status.task_bus` 给出 `host_jobs_available` / `preferred_mode` / `local_size` / `host_tracked` / `limit`。`jobs` 服务走 `safeGet`，缺失或形状不符时降级本地并留 `status.host_compat` 诊断；`jobs` 不参与门禁判定。
- 补齐兼容层 `safeOn` 在 `ctx.on` 缺失时的 TDZ 修复回归，以及 `jobs` 缺失 / 合法 / 非法形状三组挂载测试。客户端构建号同步到 `20261227-2`，便于在面板核对是否已加载新界面。
- 不改 DSH 本体、不改既有门禁规则、不加依赖、不修改用户未跟踪的 `.tmp-feedback.md`。

## 验证

- `npm run lint`：0 error。
- `npm test`：65 个测试文件全部 exit 0（`test-async-tasks` 20 项、`test-host-compat` 14 项、`test-host-compat-mount` 15 项）。
- `npm run smoke`：18 + 9 + 9 项通过（exit 0）。
- 隐私扫描（全仓）：223 处命中全部位于 `.agents/worktrees/**` 历史归档（146）与用户未跟踪 `.tmp-feedback.md`（77）；当前 `lib/**`、`test/**`、`docs/**`、`scripts/**`、`README.md`、`package.json` 0 命中；未改白名单、未删用户文件。
- 上述测试与扫描为机器验证；发布说明属自陈，以真实命令输出为准。

## 真实 Host 验收

- 用户重启 DSH 后，2026-12-27 实测 `project_docs({ action: "status" })`（运行的是修复后的构建 `20261227-1`；发布命名为当日后继版 `26.12.27-hotfix.1`、构建号 `20261227-2`）：
  - `host_build: 20261227-1`、`pid: 13972`、启动时间 `2026-12-27T08:16:33.873Z`，`client_build: 20261227-1`、`build_match: match`；发布构建 `20261227-2` 尚待重启核对；
  - `host_compat` 列出的能力均为 `ok`，`jobs` 没有降级；
  - `task_bus`: `host_jobs_available: true`、`preferred_mode: "host"`、`local_size: 0`、`host_tracked: 0`、`limit: 50`；
  - 重启后的文档读写继续通过真实 `project_docs` 工具并在活跃认领下完成，见项目 WORKLOG。
- **边界**：宿主路由要求鉴权，直接请求本机 `/project-docs/api/update` 返回 401，因此没有通过真实 HTTP 触发一个后台任务。`JobOutcome` 成功、失败、取消与可见性由 `test/test-async-tasks.mjs` 的契约回归验证，`status.task_bus` 证明真实 Host 已解析到 `jobs` 服务；本版不宣称已对真实任务做过端到端验收。
