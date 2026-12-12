## 0.7.0 —— 先对齐边界再动手，不为每个常量各写一份

这一版加的是一条「反幻觉扩量」的门禁和一条「反脚本复制」的门禁。两条都只读工具参数，
纯机器可判，不靠模型自觉。

### 来源

用户提出两件事（m11786 / m11802）：

1. 参考 grill-with-docs 的思路——**用提问限制 agent，防止它自行扩大工作量**；
2. 新增一条编程纪律：**不得编写过量脚本**。事故原型是「只想改生成多少张图」，却写了两份脚本
   `gen-100.mjs` 和 `gen-200.mjs`，内容只差一个常量。

### 新增：grill 门禁（`lib/grill.js`）

| 项 | 值 |
| --- | --- |
| 触发点 | 会话里第一次 `write` / `edit` / `multi_edit` / `apply_patch` |
| 解除条件 | 项目文档 `SCOPE.md` 写入成功（`write_doc` / `append_doc`） |
| 初始提问 | 1–3 个，必须带推荐选项：**目标** / **明确不做** / **验收** |
| 豁免 | `project_docs_write` 本身、子 agent（无人可问）、`grillGate: false` |

- `build_scope` 产物 `SCOPE.md` 固定四节：本轮目标 / 明确不做 / 验收标准 / 决策记录；
- 没契约时的拦截文案直接给出 `ask_user_question` 的问题清单，不只是「你不许写」；
- 子 agent 的判定是「已对齐」而不是「放行」——放行会把写完的契约丢掉，已对齐则 `append_doc` 仍合法。

### 新增：脚本配给门禁（`lib/script-ration.js`）

| 项 | 值 |
| --- | --- |
| 相似度阈值 | `SIMILARITY_THRESHOLD = 0.85` |
| 单会话上限 | `MAX_SCRIPTS_PER_SESSION = 3` |
| 例外标记 | 首行 `no-param-merge: <理由>`（≥8 字，一次性放行） |
| 脚本范围 | `.py/.mjs/.cjs/.js/.ps1/.sh/.bat/.cmd/.rb/.go/.ts`；`lib/src/test/app/packages/node_modules/dist/build` 里的 js/ts 算源码不算脚本 |

- 规范化：去 BOM、去整行 `#`/`//` 注释与块注释、数字字面量统一成 `<n>`、逐行 trim 合并空白；
- 相似度用相邻两行 shingle 的 Jaccard 系数；`1.0` 即同一文本；
- 命中时报告差异点（如 `100 → 200`），并在文案里说明替代做法：一个脚本、数量做参数。

### 改：`lib/behaviour-guards.js` 聚合

- `NINE` 扩为十一项（`grill`、`scriptRation` 加入 `guardToolCall`；顺序是 grill → 脚本配给 → attempt）；
- `normalizeBehaviourConfig` 增加 `grill.enabled` / `scriptRation.enabled`，并支持 profile 里的对象式开关
  （`{ enabled: false }` 也能真的关掉，0.5.x 漏掉的那一类）；
- `observeToolResult` 里 `noteScopeConfirmed`（只认 `doc_name` 命中 `SCOPE.md` 且成功的写）与
  `noteScript`（只认成功的脚本写）。

### 改：`lib/index.js`

- `behaviourToolOn` 增加两条新开关的 OR 条件（否则 guard 钩子根本不注册，门禁永远静默）；
- guard 钩子里给子 agent 注入 `grill: { confirmed: true }` 的**有效状态**，回写时判断是否与入参同一对象
  （避免把「已对齐」当成「用户确认过」持久化下来）。

### 升级须知

- Host 半只在 DSH 进程启动时加载 → **必须重启 DSH**；重启后 `project_docs → status` 应显示
  `host_build: 20261214-1`。
- 新增配置：
  - `grillGate: false` —— 关 grill 门禁；
  - `scriptRationGuard: false` —— 关脚本配给门禁；
  - 两者也受总开关 `behaviourGuards: false` 约束。

### 验证

- 全量回归：46 个测试文件，0 失败（见 `WORKLOG.md` 的当次记录）。
- 新增套件：`test-grill.mjs`（12 条）、`test-script-ration.mjs`（11 条），均先 RED（模块不存在）
  后 GREEN。
- `node --check`：`lib/grill.js`、`lib/script-ration.js`、`lib/behaviour-guards.js`、`lib/index.js` 全部 0。

### 已知限制

- 两条门禁都只在 Host 半；重启前对正在运行的 DSH 进程不生效。
- grill 的「已对齐」是会话级：同一会话里范围变了要自己 `append_doc` 追加，门禁不强制每轮重问。
- 脚本配给按「行级 shingle」判，注释掉的行不参与；刻意重排代码可以绕过——它防的是复制粘贴，不是防恶意。
