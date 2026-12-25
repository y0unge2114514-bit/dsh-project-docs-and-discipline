# 26.12.25-hotfix.3 — 命名硬校验与门禁卡片

发布日期：2026-12-25

## 问题

上一轮只把误标的版本号改回 `26.12.25-hotfix.2`，没有在发布入口阻止同类错误再次发生；同时，命名规范、环境事实这类「一旦上下文被压缩就容易忘」的规则，仍只存在于提示词或一次性摘要里。

## 新增

- **命名硬校验**：新增 `lib/naming-policy.js`。发布版本必须符合 Asia/Shanghai 当天的 `YY.MM.DD`，同日后续版本为 `YY.MM.DD-hotfix.N`（N 从 1 连续，不自动补断档）；`HOST_BUILD` / `CLIENT_BUILD` 必须同为 `YYYYMMDD-(N+1)`。`scripts/release.mjs` 默认启用校验，结合已有 git tag 拒绝错日期、错序号、重复版本与构建号不匹配，并逐项列出原因。
- **规则事实**：L1 事实账本新增 `rule` 类型，优先级高于 `constraint` 等，随 L3 状态卡自动注入；命名规则 `NAMING_FACT` 带来源引用，写入项目账本。
- **门禁卡片**：新增 `lib/gate-cards.js`，项目可在 `projects/<id>/memory/gates.json` 保存卡片，支持 `command-regex`（仅 shell 工具）、`tool-regex`、`path-regex`、`text-regex`、`version-naming`。`project_docs_write` 新增 `save_gate_card` / `remove_gate_card`，`project_docs` 新增 `list_gate_cards`；运行时 `safeGuard('gate cards', ...)` 执行，同一张卡对同一 agent 最多拦 2 次，`gateCards:false` 可关闭。
- **命名卡片联动**：保存 `version-naming` 卡片时同时写入命名规则事实；发布脚本加载项目卡片并调用 `evaluateVersionNamingCards` 参与校验。

## 验证

- `npm test`：64 个测试文件通过，含 `test-naming-policy.mjs` 10 项、`test-gate-cards.mjs` 6 项、`test-host-compat-mount.mjs` 10 项。
- 本次改动文件的隐私扫描与 `npm run smoke` 通过。
- 运行中 Host 仍为 `20261223-2`；需重启 DSH 后才会加载本版本的 Host 半。

## 升级

`package.json` 版本 `26.12.25-hotfix.3`；`HOST_BUILD` 与 `CLIENT_BUILD` 同步为 `20261225-4`。重启后 `project_docs → status` 应显示 `host_build: 20261225-4` 与 `build_match: match`。
