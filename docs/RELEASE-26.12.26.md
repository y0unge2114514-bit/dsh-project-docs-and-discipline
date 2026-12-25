# 26.12.26 — 机械提醒：环境事实与动作前门禁

> 命名纠正：本版本原误标为 `26.12.26`，日期应为 2026-12-25；已作废，内容并入 `26.12.25-hotfix.2`。

## 问题

上下文会忘，磁盘不会。上一轮已经查过的凭据文件、已经建好的隔离 worktree、已经做过的 profile 备份，下一轮可能完全不记得：例如只用 `github.token` 向上游提 PR 返回 403，却漏掉同目录早已存在的 `githubclassic.token`；或在没有备份、没有隔离的情况下直接重启承载会话的 Host。这类问题不是靠再写一遍纪律条文能解决的，需要把环境事实变成可机械扫描、可前置拦截的检查。

## 新增

- `lib/environment-facts.js`
  - `scanSecrets`：扫描 `~/.dsh/secrets`，只返回文件名、字节数、令牌类型（按前缀识别 fine-grained / classic / 未知）与 mtime，**不读取、不输出令牌正文**。
  - `collectGitFacts`：返回当前分支、HEAD、是否 linked worktree、是否有未提交改动。
  - `collectProfileFacts`：返回 `cordis.patch.yml` 的字节数、行数与同目录 `*.bak*` 备份清单。
  - `collectEnvironmentFacts`：汇总为 `status.environment_facts`，异常时返回 `{ error }` 而不影响 `status`。
- `lib/mechanical-reminder.js`
  - **凭据提醒**：`tools/result` 观察到 GitHub 401/403 且上下文与令牌 / PR 相关时，给当前 Agent 发一条 `【nextAction】`，列出候选令牌文件与 `GITHUB_TOKEN_FILE=<路径>` 的用法；每个 Agent 只提醒一次，只提示不静默切换权限。
  - **隔离门禁**：重启 Host（`Stop-Process` / `taskkill` / `pkill` / `dsh-restart.ps1` / host-recovery restore）或写 `cordis.patch.yml` 前，若当前在主工作树或没有 ≥1024 B 的 profile 备份，拦下并给出三步做法（建隔离 worktree、复制 profile 备份、隔离后重试）；普通命令不受影响。
- `scripts/release-lib.mjs` / `scripts/release.mjs`：令牌发现支持 `GITHUB_TOKEN_FILE`，候选顺序为显式文件 → `~/.dsh/secrets/github.token` → `~/.dsh/secrets/githubclassic.token`；日志只出现文件名与字节数，不出现令牌正文。
- 配置开关：`mechanicalReminder: false` 或 `{ enabled: false }` 可整体关闭机械提醒。
- 原误标版本 `26.12.26` / 构建 `20261226-1`（已作废）；正确版本为 `26.12.25-hotfix.2` / `20261225-3`。

## 验证

- `npm test`：61 个测试文件全部通过；`test/test-mechanical-reminder.mjs` 9 项；`test/test-host-compat-mount.mjs` 8 项（新增 `environment_facts` 与隔离门禁断言）。
- `npm run privacy`：167 个文件 0 命中。
- 说明：以上为自动化验证。运行中的 Host 仍是旧构建；重启 DSH 后 `project_docs → status` 才会显示 `host-build 20261225-3`、`environment_facts` 与新的门禁。首次凭据提醒只在真实工具结果出现 GitHub 401/403 时触发。
