# DSH 大版本兼容与宿主 API 保底设计

- 状态：**已获用户批准，按本设计实施**
- 日期：2026-12-25
- 适用仓库：`dsh-project-docs`（当前 `main` = `3fcd50c`，版本 `26.12.23-hotfix.1`）
- 认领：`#20261224T165525747-0eab28`（lead-fd1219，范围 `lib/** test/** docs/** scripts/**`）

## 1. 背景与目标

用户要求：研究插件还有什么 bug、可改进点；DSH 准备更新大版本，要做好兼容，确保插件调用的宿主函数有保底机制。

用户本轮选择：**核心兼容保底层 + status 诊断**；允许顺手修审计中发现的其他 bug（需逐项列出、单独验证）；验收要求测试 + 隐私扫描 + 真实 Host 验收。

### 目标

1. **加载保底**：宿主服务缺失、改名、方法签名变化或调用抛错时，`apply(ctx)` 不整体失败；项目文档读写与 kb 等核心能力尽量继续可用。
2. **调用保底**：所有对宿主服务的直接调用（`ctx.get`、`ctx.tools.register/guard`、`ctx.webServer.register`、`systemPrompt.section`、事件监听）都有统一的 try/catch + 诊断记录。
3. **事件隔离**：插件事件监听器（尤其是 `agent/created`）绝不向宿主抛错；waterfall/around 事件出错时仍调用 `next()`，避免中断宿主链路。
4. **降级可见**：`project_docs` 的 `status` 增加 `host_compat` 诊断字段，能看出哪个能力不可用、原因是什么、何时降级。
5. **可回归**：新增缺失服务、方法抛错、重复注册、畸形事件载荷等测试；现有 57 个测试文件保持通过。

### 非目标

- 不修改 DSH 宿主包，不依赖 `app.asar` 内的私有实现细节。
- 不引入第三方依赖。
- 不在缺失 `tools.guard` 时伪造“门禁仍然生效”；降级必须如实上报。
- 接入宿主鉴权：路由显式声明 `auth: "required"`，并声明 `engines.dsh >=0.2.3`；不自行实现半套鉴权。
- 客户端 `lib/client.js` 保底不在本轮必做范围，另列。

## 2. 审计发现（当前宿主 + 插件调用面）

| # | 插件调用点 | 当前宿主契约 | 失败模式 | 现状 | 处置 |
|---|---|---|---|---|---|
| 1 | `lib/index.js:1098` `ctx.get('connection')` | `HostConnectionService` 只有 `admit/isTrustedRequest/createPeer/registerFetchRoute/register` 等，**没有 `authorizeIndex`** | `ctx.get` 抛错；`isTrustedConnection` 永远走 `return true` | 无 try；插件侧鉴权是死代码，真实防线是宿主 `webServer` 默认 `auth:"required"` + `webserver/authorize` | 用 `safeGet`；删除对 `authorizeIndex` 的依赖；保留 best-effort origin 检查；不绕过宿主鉴权 |
| 2 | `lib/index.js:1271-1274` `ctx.webServer.register(...)` | 重复 `(kind,path)` 抛 `webserver: duplicate ... route`；返回 disposer | `ctx.webServer` 缺失/改名，或重复注册时整个 `apply` 抛出，后面的工具、门禁、路由都不注册 | 无存在性检查、无 try | `safeRegisterRoute`；失败只失去 HTTP 面板，记录诊断 |
| 3 | `lib/index.js:2291-2293` `ctx.tools.register(readTool/writeTool/kbTool)` | `register` 先 `assertToolDefinition`（output 必须有 `render`），重名/冲突抛 `ToolCompositionError` | 单个工具定义不合法或重名会中断 `apply`，其余工具也注册不上 | 无 try | `safeRegisterTool` 逐个注册；单个失败不阻断其余工具 |
| 4 | `lib/index.js:2342` `ctx.tools.guard(...)` | `guard(guard)` 返回 disposer；`checkGuards` 把 string 或 `{reason}` 当拒绝 | `ctx.tools.guard` 缺失/改名时在 `apply` 2342 直接抛错；且它在各 feature 开关判断前执行 | `safeGuard` 只包住回调，不包 `ctx.tools.guard` 本身 | 用 `host-compat` 的 `safeGuard`；不可用时记录 degraded，不谎称门禁生效 |
| 5 | `lib/index.js:2296/2312` `ctx.get('systemPrompt')` + `section(...)` | `section` 检查 `order` 必须是有限数，否则 throw；返回 Cordis disposer | `ctx.get` 或 `section` 抛错会中断 `apply` | 无 try | `safeGet` + `safeSection`；失败只失去提示注入 |
| 6 | `lib/index.js:2397/2534` `ctx.get('sessions')` | 返回 sessions 服务 | `ctx.get` 抛错会中断 `apply`；下游 `list/get` 也可能抛 | 无 try | `safeGet`；下游调用加保护/判空 |
| 7 | `lib/index.js:2439/2847/3476` `ctx.get('agents')` | 返回 AgentRegistry | `ctx.get` 抛错；`list()` 等可能抛 | 2439/2847 无 try；3476 已在 try | 统一 `safeGet` + try |
| 8 | `lib/index.js:4153-4178` `agent/created` | `AgentRegistry.register` 会 await serial `agent/created`；监听器同步抛错会 reject 整个 agent 创建 | 4153 在判空 `payload.agent` 后无 try 调用 `supervisionOf(agent.id)` | 仅 `installSupervisorContext` 自身 catch | `safeOn` 包装所有监听器；`agent/created` 回调永不向外抛 |
| 9 | `lib/index.js:3626` `tools/pre-execute` | 宿主 `prepare()` 捕获异常并转成 tool error；监听器抛错会让该次工具调用失败 | 无 try/catch | 风险中 | `safeOn` 包装；插件内部异常不应让工具调用失败 |
| 10 | `lib/index.js:3565` `tools/post-execute` | 先 `await next()`；之后主体 try/catch | `next()` 自身 reject 会传播（宿主行为） | 主体已有 try/catch | 保持；外层 `safeOn` 记录插件自身异常 |
| 11 | `lib/index.js:2605` `agent/pre-step` | waterfall；监听器最后 `return next()` | 主体已有 try/catch | 相对安全 | 统一 `safeOn`，出错时仍调用 `next()` |
| 12 | `lib/client.js:2506-2546` `locale.bind/register`、`slots.inject/register` | `inject: ['slots','locale']`；`apply` 首行 `ctx.locale.bind(NS)` 无 try | locale/slots 改名或缺失时客户端面板加载失败 | 无探测 | 本轮不做；后续客户端保底：feature-detect，locale 缺失用原文 fallback |

### 已有正例

- `lib/index.js:1048-1074` 的 `fetchImplFor` / `hostJobsFor` 已经用 try 取可选服务，并在 `jobs` 缺失时退回进程内 LRU 任务总线。这说明“宿主能力可降级”在本插件里有先例，本次把同一原则系统化。

### 关键判断

1. **基线全绿不代表兼容**：现有 `test/test-mount.mjs` 使用 fake ctx，只覆盖当前已知路径；没有“宿主服务缺失/抛错/改名”的测试。
2. **当前 `isTrustedConnection` 是假防线**：它依赖的 `authorizeIndex` 在当前 `HostConnectionService` 不存在，永远返回 true。真实安全由宿主 `webServer` 默认 `auth: "required"` 与 `webserver/authorize` 提供。兼容改造不能把它改成“无脑放行”，也不能误判为“插件自己做了鉴权”。
3. **`agent/created` 是最危险的扩散点**：它是宿主串行等待的事件，插件监听器抛错会影响 agent 创建，不只是插件自己不可用。
4. **`ctx.tools.guard` 缺失无法用普通 try 包在回调里解决**：必须在调用 `ctx.tools.guard` 这个动作本身外面包保护，并且如实标记“门禁未生效”。

## 3. 方案：`lib/host-compat.js` 统一保底层

新增一个无第三方依赖的模块，集中处理“取宿主服务、注册、监听、诊断”。`lib/index.js` 只负责把现有调用点换成它，不改变门禁规则本身。

### 3.1 导出接口（草案）

```js
export function createHostCompat({ logger = console } = {}) { ... }

// 返回 { ok, service, reason }；validate 可选，默认只检查非空
export function safeGet(ctx, name, validate)

// 包装一次宿主调用；失败返回 fallback，并记录 label/reason
export function safeCall(label, fn, fallback)

// ctx.effect 包装：注册失败不抛出，返回 undefined
export function safeEffect(ctx, label, fn, compat)

// 返回 disposer 或 undefined；单工具失败不影响其他工具
export function safeRegisterTool(ctx, definition, compat)

// 调用 ctx.tools.guard 本身的保护；缺失/抛错时标记 guard 降级
export function safeGuard(ctx, label, guard, compat)

// 路由注册保护；重复路由/服务缺失只失去 HTTP 面板
export function safeRegisterRoute(ctx, route, compat)

// 事件监听包装：同步/异步异常都吞掉并记录；
// 若最后一个参数是 next 函数（waterfall/around），出错时仍调用 next()
export function safeOn(ctx, event, handler, compat)

// systemPrompt.section 保护
export function safeSection(systemPrompt, spec, compat)
```

诊断对象记录：`capability`（如 `tools.register`、`tools.guard`、`webServer.register`、`systemPrompt.section`、`events`、`client.locale`）、`status`（`ok` / `degraded` / `unavailable`）、`reason`（截断后的错误文本）、`at`（ISO 时间）。只保留最近 N 条（例如 50 条），避免无限增长。

### 3.2 降级矩阵

| 宿主能力 | 缺失/抛错时的行为 | 用户可见影响 | 诊断状态 |
|---|---|---|---|
| `tools.register` 单个工具失败 | 其余工具继续注册；失败工具不注册 | 某个 `project_docs` action 不可用 | `degraded` |
| `tools.guard` | 工具仍注册；依赖 guard 的门禁不生效；不伪造强制 | 纪律门禁失效，但读写工具可用 | `degraded`（必须显眼） |
| `webServer.register` / `webServer` | 不注册 HTTP 面板；核心工具正常 | 面板/HTTP 路由不可用 | `unavailable` |
| `systemPrompt.section` | 跳过提示注入；工具正常 | 系统提示里的插件说明缺失 | `degraded` |
| `sessions` | 项目绑定/会话相关检查跳过并记录；核心文档工具可用 | 绑定与部分 flow_status 降级 | `degraded` |
| `agents` | agent 相关观察/flow_status 跳过并记录；核心工具可用 | 部分跨 agent 功能降级 | `degraded` |
| `jobs` | 已有本地 LRU 任务总线兜底 | 任务状态不跨进程持久化 | `degraded`（已有） |
| `connection` / 鉴权 | 不依赖 `authorizeIndex`；路由显式声明 `auth:"required"`，由宿主 `webserver/authorize` 校验；插件内 origin 检查失败只记录 | 由宿主返回 401/403/503 | `info` / `degraded` |
| client `locale` / `slots` | 本轮不做；后续面板不注册或用原文 fallback | 插件面板不可用 | `unavailable` |

### 3.3 已确认的裁定

- **裁定 A（用户已选）**：可选宿主能力缺失时 **fail-open 但可见**——核心文档工具继续工作，无法强制的能力（如 `tools.guard`）标记 `degraded`，不假装门禁仍在。理由：大版本升级时“插件完全不加载”比“门禁暂时降级且有诊断”更糟；但必须让用户知道哪一层没生效。
- **裁定 C（随设计确认）**：不调用不存在的 `authorizeIndex`；HTTP 路由显式声明 `auth:"required"`，由宿主 `webserver/authorize` 校验，插件只在 handler 内做 best-effort 同源检查。理由：当前宿主真实防线是 `webserver/authorize`，插件不应复制一套半吊子鉴权；但必须在文档和诊断中写明插件侧不再声称“已鉴权”。

## 4. 实施拆分（每项 2–5 分钟，测试先行）

> 规则：先写失败测试并实际看到失败，再写最小实现；每步跑对应测试；全部完成后跑全量 `npm test`、隐私扫描、smoke。

### Task 0.1：兼容层单元测试（RED）

- 文件：新增 `test/test-host-compat.mjs`
- 关键用例：
  1. `safeGet` 对 `ctx.get` 抛错返回 `{ok:false, reason}`，不抛。
  2. `safeGet` 对返回 `undefined` 或 `validate` 返回 false 的服务判 unavailable。
  3. `safeRegisterTool` 在 `ctx.tools.register` 抛 `ToolCompositionError` 时返回 undefined 并记录 degraded；后续工具仍能注册。
  4. `safeGuard` 在 `ctx.tools.guard` 缺失/抛错时不抛，并记录 degraded。
  5. `safeOn` 包装的 handler 同步抛错/异步 reject 都不向调用方抛；waterfall 场景出错后 `next()` 仍被调用一次。
  6. `createHostCompat().snapshot()` 返回记录且条目数有上限。
- 验证：`node test/test-host-compat.mjs` 预期失败（模块不存在或断言失败），记录 RED 输出。

### Task 0.2：加载保底回归测试（RED）

- 文件：新增 `test/test-host-compat-mount.mjs`（或在 `test/test-mount.mjs` 增补独立用例）
- 用例：fake ctx 无 `webServer`、`tools.register` 对其中一个工具抛错、`tools.guard` 缺失、`systemPrompt.section` 抛错、`ctx.get('sessions')` 抛错、`agent/created` 监听器内部抛错；断言 `apply(ctx)` 不抛，核心工具仍注册，诊断包含对应 degraded/unavailable。
- 验证：`node test/test-host-compat-mount.mjs` 预期失败，记录 RED 输出。

### Task 1.1：实现 `lib/host-compat.js`

- 文件：新增 `lib/host-compat.js`
- 实现 3.1 的最小接口与诊断环；所有 `catch` 记录 `console.warn`（测试可通过注入 logger 静音）。
- 验证：`node --check lib/host-compat.js` exit 0；`node test/test-host-compat.mjs` 由红转绿。

### Task 1.2：`lib/index.js` 接入

- 文件：`lib/index.js`
- 在 `apply(ctx)` 开头创建 `const hostCompat = createHostCompat(...)`；替换：
  - `1098` `ctx.get('connection')` → `safeGet` + origin 检查保护；
  - `1271` `ctx.webServer.register` → `safeRegisterRoute`；
  - `2291-2293` 三条 `ctx.tools.register` → `safeRegisterTool`；
  - `2342` `ctx.tools.guard` → `safeGuard`；
  - `2296/2312` `systemPrompt` 获取与 `section` → `safeGet` + `safeSection`；
  - `2397/2534` `ctx.get('sessions')`、`2439/2847` `ctx.get('agents')` → `safeGet`（下游调用继续判空/保护）；
  - `agent/created`、`agent/disposed`、`tools/result`、`tools/pre-execute`、`tools/post-execute`、`agent/pre-step`、`agent/turn-stopping`、`system-prompt/assemble` 的监听注册 → `safeOn`。
- 不改变门禁判定逻辑与拒绝文案，只改变“调用宿主失败时的行为”。
- 验证：`node --check lib/index.js` exit 0；`node test/test-host-compat-mount.mjs` 绿；`node test/test-mount.mjs` 仍绿。

### Task 1.3：`status` 暴露诊断

- 文件：`lib/index.js`（`status` 返回处）、`test/test-host-compat-mount.mjs`
- 在 `project_docs({action:'status'})` 返回对象增加 `host_compat`（数组或对象，包含每项 capability/status/reason/at）。
- 验证：mount 测试断言 `status.host_compat` 存在且降级项正确；`node test/test-mount.mjs` 绿。

### Task 3.1：全量验证

- 命令：`npm test`（后台 job，退出码 0）、`node scripts/privacy-scan.mjs`（0 命中）、`npm run smoke`（exit 0）、`git diff --check`。
- 新增测试文件必须被 `npm test` 的聚合器发现（若 `package.json` 脚本显式列文件，需在 `scripts` 或 `test` 聚合处登记；不修改 `package.json` 之外未授权范围）。
- 真实 Host 验收：重启后 `project_docs → status` 核对 `host_build` 与 `host_compat`；再做一个真实 `write_doc`/`kb` 操作验证核心链路。
- 若 DSH 大版本已更新：在更新后的 Host 上重复上述验收，记录版本/构建号。

## 5. 风险与回退

- **吞异常掩盖 bug**：所有吞掉的异常都带 `label` 记录到诊断 + `console.warn`，测试断言诊断内容；不是静默 `catch {}`。
- **事件包装改变返回值语义**：只包装插件监听器，不改宿主派发；`safeOn` 对 waterfall 事件在异常路径调用 `next()`，并用单元测试锁住。
- **`tools.guard` 降级导致误以为有门禁**：诊断状态用 `degraded`，`status` 可见；在 README/发布说明写明“guard 不可用时门禁不生效”。
- **路由鉴权**：不新增 anonymous 路由；显式声明 `auth:"required"` 并由宿主 `webserver/authorize` 校验。若未来宿主移除该机制，插件不自行兜底成公开接口，而是记录 `unavailable` 并让宿主返回拒绝。
- **回退**：所有改动集中在 `lib/host-compat.js` + `lib/index.js` 调用点替换；如出现回归，`git revert` 对应提交即可恢复原行为，不涉及数据迁移。

## 6. 验收标准

1. fake ctx 缺 `webServer`、`tools.guard`、`systemPrompt`，或 `tools.register` 抛错时，`apply(ctx)` 不抛；核心 `project_docs` 读写与 `kb` 工具仍注册。
2. `agent/created` 监听器内部异常不会 reject agent 创建。
3. `status.host_compat` 能列出降级能力与原因。
4. 现有 57 个测试文件 + 新增兼容测试全部通过；`privacy-scan` 0 命中。
5. 在真实 Host 重启后验证 `host_build` 与 `host_compat`；未重启前不宣称运行态生效。

## 7. DSH `0.4.0-rc.1` 兼容审计补记（2026-12-27）

本节记录大版本更新后的第二轮核对。**它只加固宿主调用边界，不改变任何门禁判定规则。**

### 7.1 取证范围

- 读取官方升级指南（DSH 安装包 `docs/upgrade-guide/README.md`）中与插件边界可能相交的条目，覆盖 `0.4.0-alpha.3` 到引擎下限 `0.2.3-alpha.2`；其中重点核对 `tool-registry-roots`、`responsive-standard-props` / `theme-standard-prop` / `usePresentation` 与 React 19 条目。
- 从 DSH 安装 asar **只读提取** `@deepseek-ai/dsh-tools`、`dsh-host-webserver`、`dsh-jobs`、`dsh-jobs-local`、`dsh-agent`、`dsh-agent-default-model`、`dsh-client-ui-slots` 等包的 `lib/index.js`，与插件实际调用点逐项对照；不改 DSH、宿主源码或 profile。
- 插件侧检索：`lib/` 没有 `@deepseek-ai/*` 运行时 import，只用 Node 内置模块与自家模块；客户端只用 `React.createElement`，未使用 `ReactDOM`、`findDOMNode`、`UNSAFE_*`、旧生命周期或手工构造 Slot 的完整 props。

### 7.2 对账结果

| 插件用到的宿主的边界 | rc1 实测形状 | 结论 |
| --- | --- | --- |
| `ctx.tools.register(tool)` / `ctx.tools.guard(fn)` | 仍存在；本插件不传已移除的 `{ when }`，不调用内部执行器根 | 兼容；已用 `safeRegisterTool` / `safeGuard` 保底 |
| `ctx.webServer.register(route)` / `getOrigin()` | 仍存在；路由默认 `auth: "required"`，本插件显式声明并用宿主鉴权 | 兼容；不自行降级成匿名路由 |
| `ctx.systemPrompt.section(...)` | 仍要求有限数值 `order`，插件 900/800 合法 | 兼容；已用 `safeSection` 保底 |
| `ctx.on(event, handler)` 与系统提示组装 | 插件监听的 `agent/created`、`agent/disposed`、`tools/result`、`tools/pre-execute`、`tools/post-execute`、`agent/pre-step`、`agent/turn-stopping`、`system-prompt/assemble` 均仍存在；不传已移除的 prepend 参数 | 兼容；已用 `safeOn` 做异常隔离 |
| `ctx.sessions.get(agentId)`、`agentRegistry.get/list/currentInitiator`、`agent.ctx`、`agent.model.current()`、`agentDefaultModel.currentSelection()`、`agentTeams.listTasks()` | 返回结构与插件读取字段相符（`header`、`ownEvents()`、模型选择 `provider/id/reasoningEffort`） | 兼容；缺失时仍由宿主能力探针降级 |
| 客户端 `slots.inject([...])` / `slots.register(...)`、共享 React | 插件只声明注入、不手工组装 props；不使用 React 已移除 API；无自有 React 依赖 | 兼容 |
| `ctx.get('jobs')` 与 `jobs.start()` | 服务存在，但**插件原来的返回值不符合 rc1 `JobOutcome` 契约** | 固定接口缺陷，见 7.3 |

`lib/index.js` 中仍有若干 `try { ctx.get('agents' | 'agentDefaultModel' | 'agentTeams' | 'fetch') }` 的直接读取。它们是局部可选能力探针，对缺失/抛错已经降级，不注册宿主生命周期对象；因此本轮不机械改写，避免无收益的改动扩大范围。进入 `apply()` 的 `jobs` 则改走 `safeGet`，失败会留下 `status.host_compat` 诊断。

### 7.3 修复：宿主后台任务返回值契约

- **问题**：`lib/async-tasks.js` 的宿主分支把 promise 包装成 `{ done, cancel }`，resolved 值沿用插件内部形状 `{ state: 'done', result, ms, log }`；但 rc1 `LocalJobRegistry` 的 `hooks.done` 期待 `JobOutcome { status: 'completed' | 'failed' | 'killed', result?: string, detail?: string }` 并直接把 `outcome.status` 写入 job status。原实现会让宿主任务状态落空，且只记在进程内 `local` 表，导致 `/api/jobs` 看不到、回执读不到、取消状态不准确。
- **修法**（只动插件自己的适配层）：
  - 向宿主提交标准 `JobOutcome`：成功 `completed`（`result` 转成字符串并截到 4000 字符），失败 `failed`（`detail` 记录错误摘要），取消 `killed`；
  - 任务真正启动延后到 `start()` 返回非空 job id 且宿主已同步调用 `run()` 之后，避免「宿主受理失败但任务已经执行」造成重复执行；`hostId` 或 `invoked` 不成立则回落进程内任务表；
  - 宿主受理成功的任务在 `trackedHost` 留影子记录（上限沿用配置的 `limit`），`bus.get/list` 与 `/api/jobs` 都能查到；纯本地任务仍以 `local_size` 区分，不占本地名额；
  - 取消后立刻把消费者 promise 结算为 `failed` 并向宿主提交 `killed`，迟到的完成/失败结果不再翻转终态；
  - `taskBus.diagnostics()` 暴露 `host_jobs_available`、`preferred_mode`、`local_size`、`host_tracked`、`limit`；`project_docs status.task_bus` 实时返回它；`status.host_compat` 记录 `jobs` 探针失败原因。
- **已知边界**：`/api/jobs` 展示的是**本插件**创建并追踪的任务（本地或宿主模式），不是全应用所有 Job 的全局视图；本地模式仍是进程内 LRU 50 条，不落盘，进程重启即清空。

### 7.4 回归与隐私核验

- 契约回归：`test/test-async-tasks.mjs` 20 项通过（覆盖宿主完成结果字符串、失败 detail、`get/list` 可见且 `local_size=0`、取消变 `killed` 且迟到结果不翻状态）；`test/test-host-compat.mjs` 14 项、`test/test-host-compat-mount.mjs` 15 项通过（覆盖 `jobs` 缺失→降级、形状不符→降级、存在→host 模式）。`test/test-confirmations.mjs` 的事件注册断言已同步接受 `onHost('agent/pre-step'` 包装形式。
- 全量：`npm run lint` 0 error；`npm test` 65 个测试文件全部 exit 0；`npm run smoke` 18 + 9 + 9 项通过。
- 隐私：`node scripts/privacy-scan.mjs --json` 全仓 223 处命中，其中 `.agents/worktrees/**` 历史归档里的扫描器副本 146 处、用户未跟踪 `.tmp-feedback.md` 77 处；当前 `lib/**`、`test/**`、`docs/**`、`scripts/**`、`README.md`、`package.json` 无命中。没有加白名单、没有改动或删除用户未跟踪文件。
- 版本：`package.json` 升至 `26.12.27-hotfix.1`，`HOST_BUILD` / `CLIENT_BUILD` 同步为 `20261227-2`。用户重启 DSH 后，真实 `project_docs({ action: "status" })` 显示 `host_build: 20261227-1`、`pid: 13972`、`build_match: match`、`host_compat` 无降级，`task_bus.host_jobs_available: true` / `preferred_mode: "host"` / `host_tracked: 0`；这证明服务探测与宿主任务契约解析生效，不是 `20261227-2` 已运行的证明。宿主路由需要鉴权，未通过真实 HTTP 触发后台任务，详见 `docs/RELEASE-26.12.27-hotfix.1.md` 的「真实 Host 验收」。
