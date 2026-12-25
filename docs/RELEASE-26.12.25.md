# 26.12.25 — DSH 宿主兼容层与降级诊断

## 背景

DSH 大版本升级可能重命名、移除宿主服务或改变注册行为。此前插件的 `ctx.get`、`ctx.tools.register`、`ctx.webServer.register`、`systemPrompt.section` 和 `ctx.on` 直接调用宿主，任一接口变化都会让插件加载或事件链整体失败。

## 变更

- 新增 `lib/host-compat.js`（零第三方依赖）：`createHostCompat`、`safeGet`、`safeCall`、`safeRegisterTool`、`safeGuard`、`safeRegisterRoute`、`safeSection`、`safeOn`。
- `lib/index.js` 接入兼容层：工具、门禁、面板路由、系统提示词、事件监听均走保底边界；`project_docs status` 增加 `host_compat` 诊断快照。
- 修复 `safeOn` 在缺少 `ctx.on` 时引用尚未初始化的 `wrapped` 导致的 TDZ 异常，并补回归测试。
- 修复真实 Host enable 失败：`safeGuard` 在 `ctx.effect(() => safeGuard(...))` 中返回普通对象，Cordis 抛出 `TypeError: Invalid effect`；改为返回 disposer 函数，并用真实 Cordis 最小加载复现验证。
- 接入 DSH 路由准入：`/project-docs` 路由显式声明 `auth: "required"`，删除对已移除的 `HostConnectionService.authorizeIndex` 的依赖；`package.json` 声明 `engines.dsh >=0.2.3`。
- 构建号更新为 `20261225-1`（Host / Client 同步），版本号 `26.12.25`。

## 兼容性语义

- 单个宿主能力不可用时，只失去该能力；三个文档工具仍尝试注册，核心文档读写不受影响。
- 事件监听器抛错不再冒泡到宿主事件总线；waterfall 事件保证 `next` 最多被兜底调用一次。
- 诊断不改变任何门禁判定规则。

## 验证

- `npm test`：59 个测试文件全绿，含 `test/test-host-compat.mjs` 14 项与 `test/test-host-compat-mount.mjs` 6 项（含路由 `auth` 与 `engines.dsh` 断言）。
- 真实 Cordis 最小加载：修复前 `TypeError: Invalid effect`（`lib/index.js:2508`），修复后 `LOADED state 2 disposers 18 error undefined`。
- `node scripts/privacy-scan.mjs`：本次改动的 11 个文件 0 命中；全仓仍有 127 处既有噪音（`.agents/worktrees` 49 处、用户未跟踪 `.tmp-feedback.md` 78 处），未修改这些既有文件。
- **未完成**：尚未在重启后的真实 Host 上确认 `host_build` / `pid` / `host_compat`；当前运行 Host 仍是旧构建 `20261223-2`（安全回滚态），需用户确认后在隔离/备份验证再重启验收。
