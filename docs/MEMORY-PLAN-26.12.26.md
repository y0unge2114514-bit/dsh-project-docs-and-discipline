# 压缩失忆：分层记忆架构规划（26.12.26）

状态：规划稿，未改代码。范围：DSH + billion-context + dsh-project-docs。

## 1. 结论

失忆不是“摘要写得不够细”，而是三个结构问题叠加：

1. **两个压缩器改写同一段历史**：DSH 原生压缩与 billion-context 折叠都生成有损摘要。本会话记录到一次 native-compaction（2026-12-25T01:36:54Z，29816/30319 条被替换），边界前铸造的 refs 不再可解析。profile 已把 `compaction-basic` 设为 disabled，但 `command-compact` 仍启用，单压缩器约束没有闭环。
2. **恢复依赖模型主动调用**：billion-context 论文明确说，恢复工具在明确指示时有效，但模型不会自发使用。低能力模型尤其如此，所以“摘要 + 可恢复”不等于“关键事实仍在”。
3. **摘要是唯一载体**：事实只存在于模型写的摘要里；摘要被递归折叠、重写或换模型后，路径、精确值、约束、理由会先丢。项目文档是另一个孤岛，且不会在每次动作前被读。

因此不能靠“再加一条提醒”或“把摘要写长”。需要把关键事实从摘要里拿出来，存成结构化、可追溯、自动注入的记忆。

## 2. 本会话审计证据

- `acp_status`：35 个活跃块，471.1K 原文 → 12.3K 摘要（约 38:1）；`b35` 为 T2，59.0K → 1.3K，覆盖 1248 条消息、嵌套 34 个块。
- 38 条消息（19 个 run，约 14K tok）既不在活跃块、也不在可压缩列表，仍走上游但无法按块恢复。
- `acp_cache`：8875 请求，cached 776.73M / input 828.85M（93.7%），净省 50.48B tok。**问题不是 token 成本，是保真与可恢复性。**
- DSH 已有 `ctx.compaction` 与 `compaction/start|summary|end|prune` 事件；`CompactionResult` 带 `shadowedRange`、`shadowedSeqs`、`shadowedTokenCount`；`compaction/prune` 保留除 content 外的完整 event data 供 replay。原始日志仍在，缺的是稳定寻址与自动回注。
- `dsh-agent-loop` 注释：later snapshots override facts retained in compaction summaries。说明“新快照覆盖旧摘要事实”是宿主已有模式。

## 3. 分层记忆架构

### L0 原始层（不可变事实源）

- 会话原始事件日志（`session.v4.jsonl.zstd`）与 billion-context CCR 原文。
- 任何摘要、状态卡、事实记录都只存**指针**（sessionId、seq、message ref、文件 offset、hash），不复制后成为唯一副本。
- 原生压缩必须保留 shadowed range 的可回放映射；禁止只留摘要。
- 关键约束：压缩组件永远不删除/覆盖 L0。

### L1 事实账本（结构化、追加写）

存“以后会用到”的最小事实，不存流水账：

- 用户约束与偏好、目标及其演化
- 决定 + 理由、被否方案
- 精确值：路径、版本、端口、阈值、hash、URL、命令
- 错误原文与根因
- 环境事实：令牌文件位置、profile 备份位置、worktree、storeDir
- 未完成目标与阻塞项
- 产物位置与验证结果

记录字段：`id, kind, scope(project/session), text, sourceRefs[], createdAt, supersedes?, status(active/superseded)`。同一事实更新用新记录 + `supersedes`，不原地改。存 `<storeDir>/projects/<id>/memory/facts.jsonl`，索引可重建。

**写入时机在事实产生时**，不是压缩时。由工具/钩子自动写入（`write_doc`、`verify_deliverable`、`release`、门禁结果、用户确认），再加一个显式 `remember` 动作兜底。

### L2 阶段检查点（结构化摘要）

- 在任务阶段边界生成：目标、约束、决定、产物、未完成项、下一步、源 refs。
- **从 L0/L1 生成，不从上一份摘要再总结**。T2/T3 只做“指针目录 + 开放线索”，不再压缩事实正文。
- 存项目文档区，供跨会话、重启、换模型后恢复。

### L3 工作上下文（每轮自动装配）

- 近期原始消息 + 一张确定性生成的“状态卡”（不是模型自由发挥）：
  - 当前目标 / 本轮约束
  - 活跃决定与精确值
  - 未完成目标与阻塞
  - 最近产物与下一步
- 状态卡由 L1 的 active 记录 + timeline 未完成项 + 项目文档生成，模板化、可校验、带源 refs；预算 1–2K tokens。
- 注入位置放在上下文尾部（避免破坏前缀缓存）；新记录覆盖旧摘要中的同名事实。

### L4 主动召回层

- 统一检索 L0/L1/L2/文档/产物；结果带来源与时间。
- **不依赖模型主动调用**：每轮按当前任务/开放目标预取 top-k 事实注入；撞门禁、压缩后、换模型后、会话恢复时自动回注相关原文 refs。
- 对失效 refs 建重定向表：`旧 ref → 新 seq / 原始日志 offset`；`decompress` 失败时自动回退到 L0，而不是报错结束。

## 4. 单压缩器约束

- 明确 owner：bili 开启时，DSH 自动压缩关闭；`command-compact` 也要么禁用，要么路由到同一套账本。
- 监听 `compaction/*`：记录类型、时间、shadowed range、ref 映射；发现非 owner 压缩时在 status/状态卡报警，不静默双写。
- 原生压缩若必须保留，其摘要必须由 L1/L2 生成并带 refs，不能是另一份自由文本摘要。

## 5. 落点与实施顺序（只规划，待批准后做）

优先改 `dsh-project-docs`（已有 store、hooks、工具、门禁），不改宿主。

- **P0 观测与不变量**：监听 DSH compaction 事件；status 记录最近压缩类型/时间/shadowed 范围；核对 `command-compact` 为何仍触发；补测试。先确保“只一个压缩器”。
- **P1 事实账本 + 状态卡**：新增 `lib/memory-ledger.js`、`lib/context-card.js`；`project_docs` 增加 `remember` / `recall`（或独立 memory 动作）；`agent/pre-step` 注入状态卡。先覆盖新会话，不回填旧日志。
- **P2 自动写入与主动召回**：从 `write_doc`/`verify_deliverable`/release/门禁/用户确认自动抽事实；检索接入 L0（会话日志/CCR）；失效 ref 重定向。
- **P3 记忆回归测试**：用真实事故做闭卷探针（classic PAT 位置、storeDir、profile 备份、Release URL、commit、用户约束）。每次压缩/重启/换模型后跑；指标=关键事实保留率、来源命中率、错误事实率、恢复耗时、注入 token、缓存命中。
- 评估通过后再考虑把稳定 ID、自动回注、T2 指针化反馈给 billion-context 上游。

## 6. 不做

- 不再加一条“请记得”提醒；不靠模型主动 `decompress`。
- 不把摘要写得更长当解法；不递归总结摘要当事实源。
- 不原地覆盖事实、不删除原始日志、不静默双压缩。
- 不建无来源的向量库，不虚构评分；机器测试不等于记忆效果验收。

## 7. 验收标准（提案）

1. 任一关键事实在 3 次折叠 + 1 次重启 + 1 次换模型后，仍能通过状态卡或主动召回准确回答，并给出原始来源。
2. 非 owner 压缩发生时 status 可见，且不会导致旧 ref 无法恢复。
3. 回归探针中“错误事实/无来源断言”为 0；关键事实保留率不低于未压缩基线。
4. 状态卡注入 ≤2K tokens，缓存命中率无明显下降（以 `acp_cache` 实测为准）。
