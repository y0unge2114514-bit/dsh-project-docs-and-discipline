# v26.12.28-hotfix.1 — 人类确认码修复 PTC 死锁，写路径解析不再误伤

> 2026-12-28 发布的 `26.12.28` 已在撤回后废弃：它让真实 PTC（程序化工具调用）每一次嵌套工具调用都重新索要人类确认码，导致用户已经批准外层 `run_code` 之后仍被卡死。本版本是修复后的重新交付；被撤回的 `26.12.28` 版本号与构建号 `20261228-1` 不再使用，请安装本版本并重启 DSH。

## 为什么撤回上一版

`26.12.28` 引入人类确认码的方向不变：宿主标记的真实用户回复才可授权，agent 自写「用户已同意」、`ask_user_question` 的回答、工具参数都不能代替人类。但第一版按「一次工具调用一个码」机械实现，漏了 PTC 的真实执行模型：用户批准外层程序后，程序内还会依次调用 `write`、`pwsh` 或 `project_docs` 等子工具，每个子调用都生成了新的挑战码，agent 无法停在外层执行中等待用户逐条回复，于是死锁。

另外，第一版把 `curl` 的 `application/json`、正则字面量里的 `/\s+$/`、中文里的斜线都当成写路径，造成 `G-RISK-OUTSIDE-CLAIM` 误报。它不是安全边界本身，但会拦住正常的只读和验证命令，也是本次必须一并修复的回归。

## 修复内容

- **PTC 嵌套继承：** 用户对顶层 `run_code` 的批准会签发一次执行令牌；仅同一 agent 的嵌套工具调用可继承该令牌（含更深层嵌套），外层 `tools/result` 返回即吊销，嵌套 `ask_user_question` 也不能借继承绕过。新建项目、改绑、跨项目目标校验、未知工具均在继承判定之前拦截，不会因外层获批而穿透。
- **参数指纹：** `run_code` 只忽略纯展示用的 `description`；`code`、`boundArgs` 等执行参数全部参与指纹，改代码或换参数仍然无效，旧码一次性作废。
- **人类来源不变：** 仍要求宿主标记的 `source.kind === 'user'` 且带 `rpcId` 的真实用户消息；伪造的用户身份或 agent 合成的通知不算人。绑定与确认码、继承令牌只存在进程内存中，重启失效；`status.human_gate` 与 `describeFeatures` 如实报告状态。
- **写路径解析（`lib/risk-policy.js`）：** `shellTokens` 只认 ASCII 路径形态，跳过 MIME 类型、`curl --header`/`-H` 的参数值、正则字面量与中文行文里的斜线；`node -e` 不再把任意包含写 API 名称的整段脚本当写目标，而是只提取 `fs.writeFileSync` / `fs.promises.writeFile` / `createWriteStream` 等写入 API 的目标参数；读路径不报写风险，真实写路径仍按认领规则判 hard/soft。对应的 `test/test-risk-policy.mjs` 扩展到 17 项。
- **断路器软失败识别：** `lib/circuit-breaker.js` 的 `isSoftFailure` 已包含「不能为空」等入参/校验类软失败，避免参数错误把正常测试轮次累计成断路器。
- **文档：** README 人类确认码章节、`docs/DISCIPLINE.md` §0.34（v5.2）同步说明「顶层确认、PTC 继承与吊销、指纹范围、风险解析边界」。

## 验证

- `test/test-human-gate.mjs`：15 passed, 0 failed。覆盖真实用户/伪造用户消息、只读白名单、未知工具默认拒绝、参数指纹、绑定与改绑、新建/跨项目拒绝，以及 PTC 嵌套继承、外层结束吊销和继承后的目标边界。
- `test/test-risk-policy.mjs`：17 passed, 0 failed。覆盖 MIME、curl header、正则、中文斜线不误报，`node -e` 只提写入 API 目标，真实写他人认领与自己认领目录的 hard/soft 区分。
- 全量 `npm test`：退出码 0（含全部恢复的 26.12.28 测试和本轮新增）。`npm run lint` 通过；`npm run smoke` 18 / 9 / 9 项通过（待本文件定稿后复跑如实更新）。
- 真实 Host 验收需重启后读取 `project_docs → status`：应显示 `host_build: 20261228-2`、`version: 26.12.28-hotfix.1` 与新的 pid；旧 pid 28572 的 `20261228-1` 是撤回前的独立进程，不代表本版本。

## 版本与构建

- `package.json`：`26.12.28-hotfix.1`（`26.12.28` 已撤回，作为同日历史基线保留；本版是修复 hotfix）。
- `lib/build-info.js` `HOST_BUILD` 与 `lib/client.js` `CLIENT_BUILD`：`20261228-2`（不能用撤回的 `20261228-1`，否则旧进程会假匹配）。
- 上一可用版本 `26.12.27-hotfix.1` 的 rc1 兼容保底不变。回滚提交 `f518504` 撤销的是有缺陷的 `26.12.28`；本版在撤回提交之后恢复并修复，原测试与文档均保留并更新。

## 已知边界

- 该门禁是宿主工具链上的软件约束，不是 OS 沙箱；同等文件权限的恶意代码仍可改插件或配置。
- PTC 继承只覆盖「同一次获批准的顶层执行及其未结束的嵌套调用」，不跨顶层调用复用，也不跨 agent。
- 重启前运行中的 Host 仍是旧进程；未重启前不能用旧进程的 `status` 当本版验收。
