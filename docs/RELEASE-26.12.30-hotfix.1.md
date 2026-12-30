# v26.12.30-hotfix.1 — 会话顶部「项目」页与长存挂起申请

## 为什么改

侧栏「项目文档」页要兼顾跨项目文档库与项目级操作，信息过载；门禁卡、当前授权与待处理申请没有一个属于「当前会话」的集中入口。用户希望像轨迹/统计一样，在会话顶部看到本会话挂载的项目信息，并在离开回来后还能处理当时挂起的操作申请。

实现时发现旧 `humanGate` 的挂起记录复用 15 分钟授权档的 TTL：若人类在 15 分钟后才回来点选「允许」，挂起记录已先被清理，批准静默失效。这是本修复一并解决的问题。

## 改动

- DSH 公开槽位 `conversation.view` 注册「项目」标签页（`lib/client.js` 的 `SessionProjectView`）：只展示本会话显式绑定的项目（不按 cwd 猜）；展示项目路径/摘要/文档统计、在用门禁卡（人类启停/编辑/删除）、`humanGate` 状态、当前生效授权、待批准任务授权和待审门禁卡草案。侧栏「项目文档」保留跨项目项目库与文档树，但删除「门禁卡」标签。
- 新增 `lib/session-context.js` 纯投影 `buildSessionContext` / `boundProjectId` 与只读路由 `GET /project-docs/api/session?id=<sessionId>`，只读返回本会话绑定对应的数据。
- `lib/human-gate.js`：挂起申请保留 `HUMAN_PENDING_TTL_MS = 24 小时`；15/60 分钟授权仍从人类回答时刻起算。挂起申请过期前都能被回答，不再静默丢失。
- 包版本 `26.12.30-hotfix.1`，`HOST_BUILD` 与 `CLIENT_BUILD` 同为 `20261230-2`。
- 新增 `test/test-session-context.mjs` 5 项；`test/test-human-gate.mjs` 增到 13 项（挂起跨 20 分钟仍可批准、从回答起计时）；`test/test-gate-cards-client.mjs` 改为断言侧栏不再有门禁卡、并注册会话顶部视图。

## 验证

- `node test/test-human-gate.mjs`：13 passed；`node test/test-session-context.mjs`：5 passed；`node test/test-gate-cards-client.mjs`：7 passed；`node test/test-gate-cards.mjs`：8 passed；`node test/test-mount.mjs`：45 passed。
- `npm run lint` 通过；全量 `npm test` 退出码 0。
- `npm run smoke` 三个脚本 18 / 9 / 9 项通过；隐私扫描 lib 59 文件、test 68 文件、docs 47 文件均未发现隐私信息。
- 真实 Host 重启后的浏览器截屏与交互验收尚未完成；在此之前不宣称端到端验收通过。

## 已知边界

- 运行中 Host 仍是旧构建 `20261230-1`，必须重启 DSH 才会加载新路由与长存挂起修复；界面的 `SessionProjectView` 真实渲染仍需重启后用浏览器核对。
- 本视图的「在用门禁卡」只覆盖当前会话绑定的项目；跨项目文档与门禁卡仍在侧栏项目库查看。
- 托管口令（夜间会话）尚无后端，页面只显示「尚未接入」，没有假开关。
