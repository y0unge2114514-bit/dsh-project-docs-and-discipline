# 26.12.26-hotfix.1 — README 可用版与测试隔离

## 改动

- 重构 `README.md`：顶部改用动态 release / license 徽章，官方 powered-by 徽章放文末；正文按「主要能力 / 安装 / 快速上手 / 工具 / 数据布局 / 核心机制 / 配置 / 自检与发布 / 常见坑 / 目录 / 文档链接 / 许可」重写，补齐 `recall`、`remember`、`list_gate_cards`、`save_gate_card`、`remove_gate_card`，同步 65 个测试文件、12 个读动作、15 个写动作与当前配置项。
- `scripts/privacy-scan.mjs`：`repo-url-private` 的 `KNOWN` 增加本仓库公开地址；README 安装示例改为包含 `install_bundle` 的单行调用，使示例里的本机绝对路径命中既有 `DEFAULT_ALLOW`。
- `test/test-store.mjs`：临时目录改为 `.tmp-project-docs-test-<pid>-<timestamp>`，避免 `npm test` 与 `npm run smoke` 并行时共用固定目录导致 `ENOTEMPTY`。
- 版本与构建号：`26.12.26-hotfix.1` / `HOST_BUILD=CLIENT_BUILD=20261226-2`。

## 验证

- `npm test`：65 个测试文件全部通过（exit 0）。
- `npm run smoke`：统一信息库 18 项、挂载 9 项、会话 9 项全部通过（exit 0）。
- `node test/test-privacy-scan.mjs`：38 项通过；`test`（65 文件）、`docs`（39 文件）与 README 副本扫描均 0 命中。
- 发布流程走干净 detached worktree，保留主工作树中的用户未跟踪文件不动。
