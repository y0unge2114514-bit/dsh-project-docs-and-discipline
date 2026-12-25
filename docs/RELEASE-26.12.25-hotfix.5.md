# 26.12.25-hotfix.5 — 环境事实路径修复

## 修复

- `lib/environment-facts.js` 新增 `dshHomeOf`：Host 进程没有导出 `DSH_HOME` 时回落到 `~/.dsh`，因此 `status.environment_facts` 能读到真实凭据目录 `~/.dsh/secrets` 与 profile 目录 `~/.dsh/profiles/desktop`，`cordis.patch.yml` 不再误报 `exists:false`。
- `lib/index.js` 的 `environmentFactsNow()` 支持按 agent 读取 `bindings.json`：`status.environment_facts.cwd` 与 `git` 事实使用当前会话绑定的项目目录，而不是 Host 进程的 profile 目录；机械提醒 guard 也按 `execution.agent.id` 取同一目录。

## 验证

- 真实 Host `20261225-5` 验收：`project_docs → status` 已可正常返回（无损 JSON 修复生效），`host_build: 20261225-5`、`build_match: match`、`host_compat` 全部 `ok`、`memory_compaction.lastAt: null`、`store_source: config`。
- 验收同时发现 `environment_facts` 仍显示用户主目录下的 `secrets`、profile `exists:false`、cwd 为 Host 进程目录；本版修复上述路径问题。
- 测试：`test-mechanical-reminder.mjs` 10 项、`test-host-compat-mount.mjs` 12 项；全量 `npm test` 与隐私扫描结果见发布记录。

## 构建号

- `package.json`: `26.12.25-hotfix.5`
- `HOST_BUILD` / `CLIENT_BUILD`: `20261225-6`
