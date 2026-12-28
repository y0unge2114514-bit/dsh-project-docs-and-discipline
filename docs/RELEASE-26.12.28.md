# 26.12.28 — 人类确认码门禁：自签同意不再生效

## 修什么

旧门禁把助手文字、插件通知、「继续 / 确认」短回复和持久化的文档确认当作人类同意：agent 在 `SCOPE.md` 写一句「用户已同意」即可过计划门禁，还能用 `pwsh`、`run_code` 等通用工具绕过文件写门禁，或改写自己的项目绑定。本版把人类确认从可伪造的文本提升为**宿主标记的真实用户消息**。

- 新增 `lib/human-gate.js`：只接受宿主标记 `role: "user"`、`source.kind === "user"` 且有非空 `rpcId` 的消息；同一 `rpcId` 只消费一次；提示、工具结果、选项回传、其他会话消息、助手文字一律忽略。
- `humanGate` 默认开启，且人类门禁是第一个注册的 `tools.guard`。只有明确列出的只读工具及 `project_docs` / `kb` 的只读 action 免确认；未知工具默认拦（防新工具自动穿透），`pwsh`、`run_code`、`write`、`edit`、`apply_patch`、`ask_user_question` 等都要确认。
- 首次非只读调用：按项目绑定结果签发一次性 6 位选项码，用户在聊天下一条消息整行回复 `确认绑定 <码>` 或 `确认不建文档 <码>`。无绑定、未确认时只能调用只读工具或向用户说明。
- 已绑定后：每次非只读调用按「工具名 + 完整参数规范化 JSON」的 SHA-256 指纹签发新码，提示里展示**完整参数（不截断）**，由用户回复 `确认操作 <码>`。该批准只放行参数指纹完全相同的那一次执行，用后即销；下一个待确认调用出现时旧待确认码作废；挑战码 10 分钟、已批准指纹 2 分钟有效。
- 拒绝优先于求确认：绑定到 A 后向 B 写、绑定到 A 后改绑或重复建项目、选择「不建文档」后写项目文档，都会立即拒绝，不给新的确认码。绑定记录写入 `userConfirmed: true` 与当前进程 `gateId`；`humanGate` 开启时 `bindingFor` 只认当前 `gateId` 且 `userConfirmed: true` 的记录，旧绑定、agent 自己写的绑定以及插件/DSH 重启前的确认全部失效。
- `status` 新增 `human_gate`：`enabled`、`installed`（`tools.guard` 是否由宿主成功安装）、`pending_binding_options`、`pending_action_tool`、`approved_calls`；不泄露任何确认码。`features` 增「人类确认码门禁：开/关」。若宿主缺失 `tools.guard` 或注册失败，`installed` 为 `false` 且 `host_compat` 留诊断。
- 新增 `test/test-human-gate.mjs`（13 项）：完整用户消息消费与单次 rpcId、提示/工具/选项等来源无效、绑定与改绑拒绝、逐次确认与指纹绑定、参数变更/码复用/旧码/过期/重启失效、`run_code` 等默认拦、只读白名单、诊断不泄密、项目写入链路集成。全量 66 个测试文件。
- 顺带修正 `G-CIRCUIT` 误判：`lib/circuit-breaker.js` 的 `isSoftFailure` 原先只识别「参数…不能为空」，「认领人（agent） 不能为空」这类缺少必填字段的校验错误会被当成真实命令失败，两次即误锁断路器。现所有「不能为空」必填校验错误均不计入；`test/test-circuit-breaker.mjs` 增一条回归用例（17 项）。

## 验证

- `npm test`：66 个测试文件全部通过（含 `test-human-gate` 13 项、`test-host-compat-mount` 15 项、`test-build-info` 5 项）。
- `npm run lint`：0 error。
- `npm run smoke`：三组通过。
- 受控改动文件隐私扫描 0 命中；全仓扫描剩余命中仅为 `.agents/worktrees/**` 历史归档与用户未跟踪的 `.tmp-feedback.md`，未改用户文件、未放宽白名单。机器验证是自陈，以命令原始输出为准。

## 真实 Host 验收状态

本版写就时运行中的 Host 仍是 `20261227-2`（pid 41348），磁盘代码为 `20261228-1`（`client_build` 同步）。**必须重启 DSH 后**运行 `project_docs({ action: "status" })`，确认 `host_build: 20261228-1`、`build_match: match`、`human_gate.enabled: true`、`installed: true`，再在真实聊天中以普通非只读调用观察是否收到绑定/操作确认码，并确认真人整行回复后才放行。未完成该步前，不宣称人类确认码已在真实 Host 生效。

## 保证边界

这是 DSH 工具链内的确认门禁，不是操作系统安全沙箱：拥有同等文件权限并能直接读写插件/配置或绕过工具的恶意代码仍能破坏它；它依赖宿主如实提供 `agent/pre-step` 的 `source.kind` + `rpcId` 和同步执行 `tools.guard`。`humanGate: false` 只留给隔离单测和回退；生产应保持开启。宿主接口缺失时状态会显示 `installed: false`，不会假装已保护。

## 升级

- 版本 `26.12.28`，`HOST_BUILD` / `CLIENT_BUILD` 均为 `20261228-1`；重启 DSH 后生效。重启后所有旧会话守卫消失，插件进程内存里人类门禁状态一并重置，因此旧绑定不会沿用。
