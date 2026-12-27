# 26.12.27 — DSH 0.4.0-rc.1 兼容核对与后台任务契约修复

## 改动

- 按 DSH `0.4.0-rc.1` 官方升级指南和宿主包源码逐项核对插件边界：工具注册 / 门禁、路由、系统提示 section、事件、会话与 Agent 查询、模型选择、客户端槽位仍相容；插件没有 `@deepseek-ai/*` 运行时 import，也没有 React 已移除 API 的调用。范围、证据和逐项表见 `docs/COMPAT-DESIGN-26.12.25.md` 第 7 节。
- 修复 `lib/async-tasks.js` 的宿主 `jobs` 适配：rc1 的 `hooks.done` 接受 `JobOutcome`（`status` 只能是 `completed` / `failed` / `killed`），旧实现返回插件内部 `state`，会让宿主 job 状态落空。现在成功、失败、取消分别提交正确 outcome；任务启动推迟到宿主确认受理；取消后消费者立即结算且迟到结果不翻转终态。
- 宿主模式下由插件提交的任务有影子记录，`status.task_bus` 与 `/api/jobs` 可见；`status.task_bus` 给出 `host_jobs_available` / `preferred_mode` / `local_size` / `host_tracked` / `limit`。`jobs` 服务走 `safeGet`，缺失或形状不符时降级本地并留 `status.host_compat` 诊断；`jobs` 不参与门禁判定。
- 补齐兼容层 `safeOn` 在 `ctx.on` 缺失时的 TDZ 修复回归，以及 `jobs` 缺失 / 合法 / 非法形状三组挂载测试。客户端构建号同步到 `20261227-1`，便于在面板核对是否已加载新界面。
- 不改 DSH 本体、不改既有门禁规则、不加依赖、不修改用户未跟踪的 `.tmp-feedback.md`。

## 验证

- `npm run lint`：0 error。
- `npm test`：65 个测试文件全部 exit 0（`test-async-tasks` 20 项、`test-host-compat` 14 项、`test-host-compat-mount` 15 项）。
- `npm run smoke`：18 + 9 + 9 项通过（exit 0）。
- 隐私扫描（全仓）：223 处命中全部位于 `.agents/worktrees/**` 历史归档（146）与用户未跟踪 `.tmp-feedback.md`（77）；当前 `lib/**`、`test/**`、`docs/**`、`scripts/**`、`README.md`、`package.json` 0 命中；未改白名单、未删用户文件。
- 上述测试与扫描为机器验证；发布说明属自陈，以真实命令输出为准。

## 真实 Host 验收

- 待办：当前运行 Host 是 `20261226-3 · pid 19256`，重启后应加载 `20261227-1`。重启后执行 `project_docs({ action: "status" })`，核对：
  - `host_build: 20261227-1`、`build_match: match`；
  - `task_bus.host_jobs_available: true`、`preferred_mode: "host"`；
  - `host_compat` 没有 `jobs` 降级；
  - 再以活跃认领做一次写文档 / kb 写入语义回归。
- 未重启前，以上运行态结论均为待验证，不能宣称已在新 Host 生效。
