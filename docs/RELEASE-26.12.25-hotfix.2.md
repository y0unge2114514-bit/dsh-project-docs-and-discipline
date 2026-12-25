# 26.12.25-hotfix.2 — 分层记忆最小闭环：事实账本、状态卡与压缩观测

> 命名纠正：本版本原误标为 `26.12.27`，上一版机械提醒原误标为 `26.12.26`。两者日期均应为 2026-12-25；现统一并入 `26.12.25-hotfix.2`。旧 tag `v26.12.26`、`v26.12.27` 保留为历史并标注作废。

## 问题

机械提醒能减少重复踩坑，但仍是「头痛医头」：模型压缩上下文后，之前确认过的决定、约束、待办和事实来源可能只存在于一段一次性摘要里；摘要再被折叠、改写或替换后，关键事实无法追溯。项目文档插件此前只有文档，没有面向 Agent 的结构化记忆层。

## 新增

- `lib/memory-ledger.js`：L1 事实账本，追加写入 `projects/<id>/memory/facts.jsonl`。
  - `rememberFact` / `readFacts` / `recallFacts` / `rankFacts` / `memorySummary`。
  - 八类事实：`constraint / preference / decision / fact / blocker / todo / artifact / state`。
  - 相同 active 事实不重复追加；`supersedes` 形成可追溯链，旧事实保留但不再 active；`source_refs` 记录原始消息或文件来源。
- `lib/memory-recall.js`：L4 主动召回；`recallMemory` 按 `query` / `kind` 过滤并返回 `ref_hint`；零命中明确提示「没有命中」。
- `lib/context-card.js`：L3 状态卡；只取 active 事实，结合最近用户消息与 cwd 等 hints 排序，输出 `【状态卡 · L3】`，默认最多 1800 字符 / 10 条。
- `lib/memory-observer.js`：监听宿主 `compaction/start|summary|end|prune`，记录到 `<storeDir>/.memory-compaction.jsonl`；`status.memory_compaction` 汇总。
- `project_docs` 工具：新增 `remember`（写事实）与 `recall`（召回事实）两个 action；参数增加 `memory_kind`、`source_refs`、`supersedes`、`include_superseded`。
- `lib/index.js`：状态卡在 `supervisorText` 尾部、模型指纹之前注入；`memoryCard:false` / `memoryObserve:false` 可分别关闭。
- 版本 `26.12.25-hotfix.2`；`HOST_BUILD` 与 `CLIENT_BUILD` 同步为 `20261225-3`。

## 验证

- `npm test`：62 个测试文件全部通过；新增 `test/test-memory-layers.mjs` 12 项；`test/test-host-compat-mount.mjs` 扩到 9 项（`remember` / `recall` 读写账本、`compaction/end` 进入 `status.memory_compaction`）。
- `npm run privacy`：0 命中。
- 说明：以上为自动化验证。运行中的 Host 仍是旧构建；重启 DSH 后 `project_docs → status` 才会显示 `host-build 20261225-3`、`memory_compaction`，新会话或绑定项目后的系统提示才会出现 `【状态卡 · L3】`。
