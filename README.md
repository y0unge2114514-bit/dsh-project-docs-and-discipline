# dsh-project-docs-and-discipline

[![release](https://img.shields.io/github/v/release/y0unge2114514-bit/dsh-project-docs-and-discipline?style=flat-square)](https://github.com/y0unge2114514-bit/dsh-project-docs-and-discipline/releases)
[![license](https://img.shields.io/github/license/y0unge2114514-bit/dsh-project-docs-and-discipline?style=flat-square)](LICENSE)
[![dsh plugin](https://img.shields.io/badge/plugin-dsh_local-success?style=flat-square)](package.json)

多 Agent 协作文档中心，为 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 提供**流程可审计的编程纪律**。

多个 Agent 并行改同一个工作区时，谁在读文档、谁在改哪块、结论有没有证据，不能靠自觉。这个插件把这些变成工具流程里绕不过去的约束：项目文档有单一真相源，写操作有 CAS 与认领保护，门禁由代码执行而不是写在提示词里。

## 主要能力

- **一个真相源**：项目文档 / 合作文档 / 凭证区 / 双留言板 / 公共工具库 / 统一信息库（kb）落在同一处，`search_docs` 连归档一起检索。
- **写操作不互相覆盖**：文档 compare-and-set，留言板 append-only，共享资源走带修订号与强制留痕的 kb。
- **认领与跨会话协作**：动手前登记「谁 / 做什么 / 只动哪里」，带过期租约；支持会话身份、进度同步与接手摘要。
- **代码级门禁**：读文档、写范围、证据、断路器、长命令、重复读、行为门禁、项目自定义卡片；每条拦截带规则 ID 与单步恢复动作，误拦可按提示解锁。
- **任务级人工授权（默认开）**：非只读调用先由真实用户按任务批准 8 / 24 小时授权；授权按 `edit` / `shell` / `docs` / `coordinate` 四种能力生效，期间同能力工具无需逐次再问。agent 的文字或伪造回显都不算批准，真实来源只认宿主问答或带 `source.kind === "user"` 的真人消息。
- **分层记忆**：`remember` 写 L1 事实账本，`recall` 主动召回，系统提示尾部自动注入 L3 状态卡，并记录宿主压缩事件。
- **可恢复与兼容**：宿主服务缺失只降级对应能力；`storeDir` 有稳定指针，profile 配置丢失时仍能找回原库；重启或改 profile 前有机械提醒。
- **面板**：文档树 / 列表 / 卡片 / 按天视图，项目列表支持文件夹树 / 列表 / 最近，支持搜索与只读预览。

## 安装

要求：DSH `>= 0.2.3`，Node.js `>= 20`。

从 GitHub 安装：

```js
plugin_manager({ action: "install_bundle", target: "https://github.com/y0unge2114514-bit/dsh-project-docs-and-discipline" })
```

本地开发目录安装（绝对路径）：

```js
plugin_manager({ action: "install_bundle", target: "D:\\path\\to\\dsh-project-docs" })
```

如果安装后没有自动启用，再用 `plugin_manager({ action: "set_bundle", target: "@local/dsh-project-docs", enabled: true })` 启用。**安装或更新后需要重启 Harness**：Host 半（工具、门禁、系统提示）只在进程启动时加载一次，刷新界面不会换掉旧 Host。

配置写在 DSH profile 的 `cordis.patch.yml`：

```yaml
- id: project-docs
  name: '@local/dsh-project-docs'
  config:
    # 留空回退 <DSH_HOME>/project-docs；建议显式指定一个固定目录。
    storeDir: ''
    disciplineGuard: true
    claimGuard: true
    proofGate: true
    docNeedGate: true
    projectBinding: true
    memoryCard: true
    gateCards: true
```

完整配置见[配置](#配置)。卸载使用插件管理器的 `remove_bundle`。

## 快速上手

```js
// 第一次进入项目：先看有没有库，再读文档、登记认领
project_docs({ action: "list_projects" })
project_docs_write({ action: "create_project", project, title, root })
project_docs({ action: "read_doc", project, doc_name: "PROJECT.md" })
project_docs_write({
  action: "claim_work", project, agent, scope,
  paths: ["src/**"], ttl_minutes: 120,
})

// 干活期间：查历史、查共享资源、记事实
project_docs({ action: "search_docs", project, query: "旧结论" })
kb({ action: "view", project })
project_docs_write({
  action: "remember", project, memory_kind: "decision",
  text: "选择方案 B，因为 …", source_refs: ["m00123"],
})
project_docs({ action: "recall", project, query: "方案 B" })
project_docs_write({
  action: "append_doc", project, doc_name: "WORKLOG",
  content: "完成 …；下一步 …",
})

// 收工：登记证据、释放认领
project_docs_write({
  action: "verify_deliverable", project, target, summary, evidence,
  deliverable_type: "website",
})
project_docs_write({ action: "release_claim", project, agent, claim_id })
```

## 工具

### `project_docs`（只读）

| action | 作用 |
| --- | --- |
| `status` | 当前 Host 构建号 / pid / 生效开关 / client 构建关系；`host_compat` 列出宿主能力降级诊断；`task_bus` 显示宿主后台任务是否可用与本地 / 宿主任务数量；`environment_facts` 给出凭据文件、git worktree、profile 备份事实；`store_source` / `store_dir` 标明当前读的库；`memory_compaction` 汇总压缩事件 |
| `tool_stats` | 各工具调用次数 / 返回字节 / 重复次数——先度量再优化 |
| `recall` | 按 `query` / `memory_kind` 召回 L1 事实，默认排除已 superseded 的旧事实 |
| `list_gate_cards` | 列出项目的运行时门禁卡片（含启用、停用草案与来源） |
| `list_projects` | 全部项目：文档数、活跃认领数 |
| `list_docs` | 一个项目的全部文档（项目文档 → 合作文档 → 凭证区） |
| `read_doc` | 读一份文档，返回 `base_hash`（覆盖写时必带）；同时报告该项目活跃认领 |
| `search_docs` | 跨项目关键词检索，**含已归档**文档；旧 bug 先搜这里 |
| `list_messages` | 留言板：`human`（人类给 agent 的留言）/ `agent`（交接、认领、警告） |
| `find_tools` | 公共工具库检索：名字、摘要、命令、用法、标签 |
| `list_claims` | 活跃认领：对方 agent / scope / progress / next_step / 剩余分钟 |
| `flow_status` | 只读流程检查：认领临期、证据文件 md5 漂移、可选 Team 任务、`next_actions`；不改 store、不发网络请求 |

### `project_docs_write`

| action | 作用 | 要点 |
| --- | --- | --- |
| `create_project` | 建项目（id / title / root） | 「建库」入口；空库时先问人类归哪个项目 |
| `bind_project` | 记下本会话项目归属 | `"none"` = 只回答，不写文档不认领 |
| `write_doc` | 覆盖写一份文档 | 必须带 `read_doc` 返回的 `base_hash`，CAS |
| `append_doc` | 追加一条带日期的内容 | 用于 `WORKLOG` 进度；不存在则建 |
| `post_message` | 往留言板追加一条 | append-only；`to` 指定收件 agent |
| `register_tool` | 登记可复用脚本 | 名字 / 摘要 / 命令 / 用法 / 标签 |
| `claim_work` | 登记或续约认领 | `claim_id` + `progress` + `next_step` 更新进度并续租 |
| `release_claim` | 释放认领 | 收工必做 |
| `remember` | 向 L1 事实账本追加一条事实 | 支持 `memory_kind`、`supersedes`、`source_refs`；相同 active 事实不重复 |
| `save_gate_card` / `remove_gate_card` | 保存**停用草案** / 删除（恒拒） | agent 不能启用、覆盖或删除已有门禁卡；只能请人类在会话顶部「项目」页的在用门禁卡区检查并启用、修改或删除。卡片支持命令 / 工具 / 路径 / 文本正则与版本命名校验 |
| `verify_deliverable` | 登记交付证据 | 必填维度按 `deliverable_type` 决定；可带机器取证 `checks`、交接事实 `changed_paths / commands / exit_code / artifact_hashes` |
| `trace_report` | 提交消费端真因分析 | 必须带报错里的 `trigger_id`；用于解除对应断路器桶 |
| `retro_report` | 无进展复盘 | 假设 + 实际尝试 + 换掉的做法；重复假设会被拒 |
| `bundle_check` | 比对源目录与打包产物 | 防止整块目录被漏进包 |

### `kb`（统一信息库）

跨项目共享的物理事实（VPS、端口、磁盘、缓存配额、隧道、计划任务）只有一个真相源。`kb` 提供 `view / list / get / create_resource / record_change / audit / gate / history / refresh_views`。修改已有条目必须走 `record_change`，带 `author` + `reason`（≥8 字）+ `projects`，旧值原样存档；每完成一个阶段要 `audit` 登记核对。

**空库会自动初始化。** 首次调用 `project_docs`（含只读 `status`）或 `kb` 时，插件创建 `<storeDir>/kb/`、空的 `RESOURCES.json` 与 `CHANGELOG.md`，不需要迁移脚本、不编造任何条目。`kb status` 返回 `initialized: true` / `empty: true` 和 `create_resource` 指引；让 agent 登记当前项目已确认的共享事实即可。已有索引、修订与历史从不被初始化覆盖；索引损坏时 `kb status` 报 `initialized: false` 并请人工检查，不静默重建。

## 数据布局

```
<storeDir>/
  projects/<id>/project.json              项目元信息
  projects/<id>/docs/project/*.md         项目文档（是什么 / 入口 / 现状）
  projects/<id>/docs/collab/*.md          合作文档（红线 / 占用 / 不要回退的修复）
  projects/<id>/docs/credential/*.md      凭证区（按需读，不进常规阅读流）
  projects/<id>/archive/                  已归档（不展示，可恢复）
  projects/<id>/board/{human,agent}/      留言板（每贴一个不可变文件）
  projects/<id>/tools/*.json              公共工具库登记
  projects/<id>/claims/                   活跃认领（带过期租约）
  projects/<id>/memory/facts.jsonl        L1 事实账本
  projects/<id>/memory/gates.json         项目门禁卡片
  bindings.json                           会话 → 项目绑定
  kb/                                     统一信息库（不可变修订 + 变更流水）
  .confirmations.json                     用户确认持久化
  .memory-compaction.jsonl                宿主压缩事件观测
```

两个防覆写机制：

1. **留言板 append-only**：每条留言是独立不可变 JSON 文件，并发发帖不会互相覆盖。
2. **文档 compare-and-set**：覆盖已有文档必须携带 `read_doc` 返回的 `base_hash`，不匹配则拒绝并回传当前内容。

## 核心机制

### 文档分区与读取顺序

| 分区 | 内容 | 何时读 |
| --- | --- | --- |
| 项目文档 `docs/project/` | 项目是什么 / 入口在哪 / 现状 | 开工第一件事 |
| 合作文档 `docs/collab/` | 红线、占用、不要回退的修复 | 动手之前 |
| 凭证区 `docs/credential/` | 连接参数与密钥 | 真要连的时候，读完不外发 |

`search_docs` 默认把归档一起检索（`include_archived` 默认开）：库里常有过往结论，先搜再研究；没命中才从零入手，入手后把结论回写。

### 认领与跨会话协作

1. 动手前 `list_claims`：同项目有人认领 → 先留言协商，不要直接开工。
2. 确认不撞车后 `claim_work`（agent / scope / paths / ttl_minutes），scope 要写到别人能判断是否重叠。
3. 认领不是分地盘：每完成里程碑用 `claim_id` 更新 `progress` / `next_step` 并续租。
4. 跨会话用 `post_message` + `to` 指定对方会话标签；`send_message` 给子 agent。
5. 收工 `release_claim`、在 Agent 留言板写交接（`message_kind: "handoff"`），时效内容进 `WORKLOG`。

### 证据与交付

`verify_deliverable` 记录的是**证据登记**，不是已验证事实。默认需要请求 / 文件 / 环境三个维度；`deliverable_type: "deck" | "pptx"` 还要求 `render`（渲染产物与同尺寸对照）。可以带机器取证 `checks`（`kind: file / http / same`，由插件自己观测 stat、md5、HTTP）——这些检查只核对证据形状并做有限观测，**登记的是自陈证据，不是已验证事实**；任何检查通过都不代表内容真实、语义正确或交付合格。

`flow_status` 把「现在该看什么」收进一个只读视图：认领剩余时间与临期提醒、最近验证记录中本地文件的 md5 漂移（`fresh` / `stale` / `missing` / `unverifiable`）、可选 Team 任务快照与 `next_actions`。漂移只标记，不自动作废记录、不阻断写入。

### 门禁与恢复

所有硬拦都带规则 ID 与可照做的恢复动作，门禁消息顶部的 `【nextAction】` 给出下一步；被门禁拒绝的调用不会被误计为命令失败。

| 规则 / 门禁 | 拦截场景 | 恢复 |
| --- | --- | --- |
| `G-RISK-CLAIM-OTHER` | 目标在他人活跃认领范围内 | `list_claims` 确认 → `post_message` 协商，或改写到自己的认领路径 |
| `G-RISK-OUTSIDE-CLAIM` | 目标不在自己认领路径内 | `claim_work`（`claim_id` + `paths`）加入路径，或改写到已认领目录 |
| `G-RISK-OVERWRITE` | 目标已存在且不在自己认领路径内 | `claim_work` 点名该文件/目录后重试，或换新文件名/修订号 |
| `G-RISK-OVERWRITE-IN-CLAIM` | 目标已存在但在自己认领范围内 | 放行（改自己的文件是正常工作） |
| `G-RISK-NO-PATHS` | 认领没有机读 `paths` | `claim_work` 补填 `paths` 后重试 |
| `G-RISK-NEW-UNCLAIMED` | 未认领范围新增文件 | 先 `claim_work` 或走用户确认复用 |
| `G-CIRCUIT` | 同一 Agent × 规则 × 目标连续两次同种失败 | 把 `trigger_id` 带进 `trace_report`，写「文件:行号 → 做了什么 → 为何导致结果」 |
| `progressBudget` | 连续多次调用没有新信息 | 先写「假设 + 换法」 |
| `attemptBudget` | 同一文件反复打补丁、无验证反复重启 | 停下来验证或换机制 |
| `waitPolicy` | 前台长等、对同一 job 反复轮询 | 转后台 + `job_output`，或缩短等待 |
| `grillGate` | 没写 `SCOPE.md` 就写产品代码 | 先把目标 / 边界 / 验收 / 决策写进 `SCOPE.md` |
| `scriptRationGuard` | 只差常量的复制脚本、同会话第 3 个脚本 | 合并参数；确实不能合并写 `# no-param-merge: <理由>` |
| 门禁卡片 | 项目自定义正则 / 版本命名（仅人类可启用） | 按卡片提示修正；agent 只能写停用草案，不能自行启停或删除；同一张卡对同一 agent 最多拦 2 次 |

`behaviourGuards: false` 一次关掉行为门禁总开关；单项也有开关。断路器按 Agent × 规则 × 目标分桶，写 `trace_report` 只清该桶，别的文件 / 规则失败互不牵连。

#### 人类任务授权门禁（`humanGate`，默认开）

`humanGate` 把非只读工具调用交给人类**按任务、按能力**授权，取代旧版逐次确认码/逐次绑定（后者在 26.12.28–26.12.29 试用后因可用性过差撤回）：

1. **只认真实用户消息。** 宿主把真人输入记录为 `role: "user"` 且 `source.kind === "user"` 并带宿主签发的 `rpcId`。插件自身注入的通知、`ask_user_question` 选项回传、助手文本与工具参数即使写着「用户已同意」也一律不算。
2. **先申请，再由人类选择时长。** 未授权时先调用 `project_docs_write → request_human_approval`，说明目标、计划和所需能力。插件用原生 `ask_user_question` 给出三个固定选项：`允许 · 8 小时`、`允许 · 24 小时`、`不批准`；选项通过宿主问答结果回传，不需要用户手动输入确认码。若用户直接在聊天里回复 `确认任务 <6位码>`（或 `授权 <6位码>`）也可作为 8 小时兜底。
3. **按能力授权，不是按工具逐个批准。** 能力分为 `edit`（改文件）、`shell`（跑命令，含 `pwsh`/`run_code`）、`docs`（写项目文档库）与 `coordinate`（子任务、消息、Team 任务、Timeline 改动）。获批后，同一 agent 在时限内调用已授权能力范围内的工具无需再次询问；越界能力会被拒绝并提示缺哪一项，需重新申请。授权只存在内存，DSH 重启即失效；项目归属、认领、风险等其他门禁继续独立生效。
4. **只读与恢复入口免授权。** 显式列举的只读工具（`read`、`grep`、`glob` 等）、`project_docs` / `kb` 的只读 action、上下文管理工具（`compress` / `decompress` / `acp_*` 等）和问答工具不触发授权门禁；`request_human_approval` 本身不需预先授权，`trace_report` 与 `retro_report` 也免 `docs` grant，避免 Trace Mode / 无进展中断连唯一解锁入口都锁住。`trace_report` 仍须通过 `trigger_id`、证据、目标桶与项目校验；普通 `write_doc` / `append_doc` 仍需要 `docs` 能力。未知工具有默认拒绝的 fail-closed 策略。
5. **status 如实报告。** `status.human_gate` 报告开关、guard 是否安装成功、待人类确认的问题与当前有效授权（不泄露内部细节）；`humanGate: false` 仅用于单测或回退，`describeFeatures` / `status` 会显示真实开关。逐次确认、外层 `run_code` 令牌继承与首用绑定已由本机制取代。

6. **门禁自己会弹授权问题（PTC 容器宿主）。** 有些宿主（例如只暴露 `run_code` 的 PTC 预设）把所有工具收进代码容器，外层 `run_code` 被拒后模型无法再调用 `request_human_approval` / `ask_user_question`——申请入口被同一道门禁锁死。现在 `humanGate` 拒绝一次非只读调用时，会直接用宿主 `userQuestions` 服务把三选项授权问题弹给人类（问题 id 与挂起申请绑定，只认同一份挂起申请的回答）；人类点「允许」后授权立即生效，下一次调用放行。`run_code` 仍按 `shell` 要求授权，没有放宽；旧宿主没有 `userQuestions` 服务时退回文本 `nextAction`。
7. **恢复入口不互锁。** `request_human_approval` 豁免项目绑定门禁（否则未绑定会话既申请不了授权、又绑定不了项目）；`retro_report` 豁免 `docs` 授权（否则无进展中断的唯一出口被人类门禁锁死）。非只读工具参数被宿主序列化成 JSON 字符串时先解析再判范围，避免有授权也永远过不去。机械提醒的隔离门禁在命令以静态 `cd <目录>` 开头时按该目录重新取 git/profile 事实，使「进入隔离 worktree 后重试」在同一会话内可满足。

**保证边界（必须知道）**：这是对「按提示调用工具的 agent」的约束，不是操作系统级安全沙箱。宿主若未提供 `tools.guard` 或注册抛错，插件会把 `human_gate.installed` 标为 `false` 并在 `status.host_compat` 留诊断，但无法阻止其他宿主工具；有宿主写权限的恶意代码仍可修改插件/配置。需要对抗这类攻击时，应由 DSH 宿主与操作系统访问控制隔离。尚未完成真实 Host 重启验收时，也只能宣称 Node 层契约测试通过。

### 分层记忆

- **L1 事实账本**：`remember` 追加到 `projects/<id>/memory/facts.jsonl`，`memory_kind` 支持 `rule / constraint / preference / decision / fact / blocker / todo / artifact / state`；`rule` 优先级最高；`supersedes` 指向旧事实，旧事实保留可追溯但不再 active。
- **L4 主动召回**：`recall` 按 `query` / `memory_kind` 过滤，零命中明确提示「没有命中」；有 `source_refs` 时返回 `ref_hint`，提示用 `decompress` / `search_context` 或读文件。
- **L3 状态卡**：`supervisorText` 在系统提示尾部按当前绑定项目注入 `【状态卡 · L3】`，只取 active 事实，结合最近用户消息与 cwd 排序，默认最多 1800 字符 / 10 条；`memoryCard: false` 关闭。
- **压缩观测**：监听宿主 `compaction/start|summary|end|prune`，记录到 `<storeDir>/.memory-compaction.jsonl`；`status.memory_compaction` 汇总；`memoryObserve: false` 关闭。

### 宿主兼容与防失忆

- `lib/host-compat.js` 收口插件与宿主的所有边界：读取服务、注册工具 / 门禁 / 路由 / 提示词、事件监听失败只降级对应能力，诊断写入 `status.host_compat`（最多 50 条）。HTTP 路由显式声明 `auth: "required"`，依赖 DSH `>=0.2.3` 的 `webserver/authorize`。
- 后台任务总线优先使用宿主 `jobs.start`，按宿主契约提交 `JobOutcome`（`completed` / `failed` / `killed`），`status.task_bus` 与 `/api/jobs` 都能看到**由本插件提交给宿主**的任务；宿主服务缺失或形状不符时回落进程内 LRU 50 条，并把原因写入 `status.host_compat`。`jobs` 不改变门禁判定，只承载后台任务状态；其他来源直接提交给宿主的任务不在这张插件任务表里。
- 2026-12-27 按 DSH `0.4.0-rc.1` 升级指南与宿主包逐项对账：插件使用的工具注册、门禁、路由、系统提示、事件、会话、模型选择与槽位 API 均仍存在；修复的是 `jobs` 的返回契约，不是删门禁或改规则。核对范围、结论与真实 Host 验收见 [docs/COMPAT-DESIGN-26.12.25.md](docs/COMPAT-DESIGN-26.12.25.md) 第 7 节。
- `store-locator`：显式配置 `storeDir` 时写入稳定指针 `~/.dsh/project-docs-store.json`（可用 `DSH_PROJECT_DOCS_POINTER` 覆盖）。若 profile 被重置导致配置丢失、默认库为空而指针库有项目，自动回退到原库；`status.store_source` 标明 `config` / `pointer` / `default`。
- `environment_facts`：实时返回 `secrets`（只列文件名、字节数、令牌类型：只读取前缀判断类型（单文件上限 1MB），不返回也不记录令牌正文）、`git`（当前会话绑定目录的分支、HEAD、是否 linked worktree、未提交改动）、`profile`（`cordis.patch.yml` 字节数/行数与同目录备份清单）；未设置 `DSH_HOME` 时自动回落到 `~/.dsh`。
- 机械提醒：GitHub 401/403 时列出候选令牌文件（`GITHUB_TOKEN_FILE` 可指定）；重启 Host 或写 `cordis.patch.yml` 前要求已有 profile 备份并在隔离 worktree 内；`status.environment_facts.cwd` 优先使用当前会话绑定目录。
- 门禁卡片由**人类**掌控：`projects/<id>/memory/gates.json` 支持 `command-regex`（仅 shell 工具）、`tool-regex`、`path-regex`、`text-regex`、`version-naming`；保存 `version-naming` 卡片时同时写入 L1 `rule` 事实，发布脚本加载该项目卡片一起校验。agent 的 `save_gate_card` 只能新建**停用草案**（即使参数写 `gate_enabled: true` 也会被忽略，且不能覆盖已有卡片），`remove_gate_card` 恒拒；只读 `list_gate_cards` 仍可查看。检查并启用、修改、停用或删除规则，由人类在会话顶部「项目」页的在用门禁卡区完成（侧栏项目库不再展示门禁卡入口）：面板 POST 走已鉴权的项目文档路由，并须带 `x-project-docs: 1` 且不来自跨站请求（`Sec-Fetch-Site` 为跨站或 `Origin` 不匹配时拒绝；无这些头的非浏览器客户端不在该浏览器边界内）。卡片被命中时，报错会明确写「门禁卡片 · 卡片标题」，并告知人类去「项目」页处理。这是流程约束而不是 OS 安全沙箱：有本机文件权限的代码仍可直接改 `gates.json`，能带任意请求头的本机 HTTP 客户端也可调用面板路由。

### 安全模型与信任边界

- **是流程纪律，不是安全沙箱。** 插件运行在 DSH Host 进程内，继承 DSH 的文件、网络和命令权限；它不能阻断拥有同等工具权限的恶意 Agent 修改状态文件、配置或卸载插件。门禁用于减少误操作、把协作约定落到可恢复的流程里，不用于对抗不受信任的代码或提示词。只安装你信任来源的版本，并由宿主访问控制限制谁能使用工具。
- **人工授权不是权限隔离。** `humanGate` 依赖宿主 `agent/pre-step` 真实传递 `source.kind === "user"` 与 `rpcId`，并依赖 `tools.guard` 在每次工具执行前同步运行。宿主接口缺失或被绕过时，`status.human_gate.installed` 为 `false`（或无法运行）；没有宿主协助的第三方代码仍可改写磁盘。它能拦住正常工具调用链里的自签与「口头同意」，不承诺拦住任意原生代码执行。
- **凭据与数据在本地是明文。** 凭证区、`remember` 事实、证据与日志以 Markdown / JSON 落盘在 `storeDir`，不加密。不要把真实令牌或私密资料写进项目文档、提交记录或可分享的证据；令牌放在 DSH 的 secrets 目录或系统钥匙串。`environment_facts` 只列文件名、字节数与类型，不读取令牌正文。
- **隐私扫描是启发式体检。** `npm run privacy` 只对文本做正则匹配，可能漏报与误报，不替代人工审查或专业的 secret scanning；不要把扫描通过当作没有敏感信息。
- **网络面依赖宿主鉴权。** 面板与 API 路由声明 `auth: "required"`，由 DSH `>= 0.2.3` 的 `webserver/authorize` 校验；插件不自行实现登录。不要把路由直接暴露到不受信任的网络。
- **机器取证有限。** `verify_deliverable` 的 `checks` 只做文件、md5、HTTP 等有限观测，证据文本是自陈的；通过不代表语义正确或来源可信。
- **平台范围。** 开发与真实 Host 验证以 Windows 为主；其他平台尚未做完整桌面 Host 验证，需要自行运行 `npm test` 与 `npm run smoke` 确认 Node 层行为。

## 配置

| 字段 | 默认 | 说明 |
| --- | --- | --- |
| `storeDir` | 空（回退 `<DSH_HOME>/project-docs`） | 文档库根目录；显式配置会写入稳定指针，配置丢失且默认库为空时回退到指针库 |
| `humanGate` | `true` | 任务级人工授权：非只读调用先由真实用户选择 8 / 24 小时，按 `edit` / `shell` / `docs` / `coordinate` 四种能力生效；挂起申请无限期保留（持久化在 `human-gate-pending.json`，Host 重启可恢复），直到用户批准、拒绝或取消。`false` 仅用于隔离测试或回退 |
| `driftReview` | 开启 | 辅助模型目标偏离审核：每 n 轮轻度质询（是/否）、每 N 轮重度质询（要求主 agent 下一轮自审）、每 m 轮独立审核；判定偏离时发出**一次性纠正**——下一次非只读调用被拒绝一次并在下一步自动解除，主 agent 回到原始目标继续，不等人类；人类可在项目页异步批准/提醒，主 agent 也可 `drift_appeal` 抗辩。默认 `{ lightEveryTurns: 6, heavyEveryTurns: 20, auditEveryTurns: 10 }`；`false` 可关闭。模型不可用或解析失败时 fail-open，不误挂起 |
| `disciplinePrompt` | `true` | 是否注入纪律段落 |
| `disciplineGuard` | `true` | 新 Agent 首次工具调用拦截一次 |
| `disciplineGuardMode` | `early` | `write` 则只拦首次 `write`/`edit` |
| `claimGuard` | `true` | 他人认领期间拒绝本会话写入 |
| `supervisor` | `true` | 每 Agent 动态提示上下文 |
| `supervisorReviewMinutes` | `25` | 多久没碰文档提醒复查 |
| `supervisorCurationMinutes` | `120` | 多久提醒整理过时文档 |
| `supervisorCollabMinutes` | `20` | 同项目多认领时提醒同步 |
| `requireDocsBeforeWrite` | `true` | 没读文档不许写 |
| `docNeedGate` | `true` | 未读文档却问背景 / 断言事实时 steer |
| `workflowPrompt` | `true` | 注入开发工作流纪律 |
| `planGate` | `true` | 没产出计划就改代码时提醒先规划 |
| `skillGate` | `true` | 验证失败次数 / 测试完整性 / 跨文件先给计划 |
| `timeoutGuard` | `true` | 拒绝超阈值超时参数一次 |
| `timeoutWarnAboveSeconds` | `120` | 超时阈值 |
| `slowCallWarnSeconds` | `20` | 单次调用超过该秒数时提醒下次先并发或换做法 |
| `sleepGuard` | `true` | 拒绝前台长暂停命令 |
| `askGuard` | `true` | 要求提问带选项 |
| `estimateGate` | `true` | 按时长档位检查计划 |
| `linkGuard` | `true` | 改部署源时提示链路三问 |
| `circuitBreaker` | `true` | 同种失败 2 次跳闸 |
| `proofGate` | `true` | 无证据不许说「已完成」 |
| `breakerDebug` | `false` | 把拦截详情写入 trace 文件 |
| `subagentTeam` | `true` | 子 agent 预算提示；`{ enabled, limit }` 调整（limit 默认 4，夹 1–32） |
| `projectBinding` | `true` | 首次写操作前强制确认项目归属 |
| `mechanicalReminder` | `true` | 环境事实与动作前机械提醒；`false` 或 `{ enabled: false }` 关闭 |
| `memoryCard` | `true` | 在系统提示尾部注入 L3 状态卡；`false` 关闭 |
| `memoryObserve` | `true` | 记录宿主压缩事件到 `.memory-compaction.jsonl`；`false` 关闭 |
| `gateCards` | `true` | 执行项目 `memory/gates.json` 中**已由人类启用**的门禁卡片；`false` 关闭 |
| `longCommandGuard` | `true` | 超过 30 秒的前台命令打回一次，要求 `run_in_background` 或 `timeoutMs: 30000` |
| `longCommandPatterns` | 内置清单 | 覆盖长命令匹配模式（字符串或正则数组） |
| `repeatReadGuard` | `true` | 同一文件没变又被重读时打回 |
| `repeatReadBlocks` | `5` | 重复读取拦截预算 |
| `compilerFirstGuard` | `true` | 报错后拦「逐字读代码」与「同文件反复重读」，各 5 次 |
| `compilerFirstBlocks` | `5` | 两类拦截各自预算 |
| `behaviourGuards` | `true` | 行为门禁总开关；`false` 一次关掉行为门禁 |
| `progressBudget` | `true` | 无进展检测 |
| `traceHypothesis` | `true` | 复盘去重 |
| `attemptBudget` | `true` | 重启 / 打补丁预算 |
| `waitPolicy` | `true` | 等待纪律 |
| `windowStatePolicy` | `true` | 界面 / 窗口状态变更说明 |
| `evidenceObserver` | `true` | 自动观察三类证据 |
| `contractFirst` | `true` | schema 契约 |
| `deliverableContract` | `true` | 交付物完整性 |
| `deliverableMinFiles` | `5` | 交付物最少文件数 |
| `numberLedger` | `true` | 数字账本 |
| `grillGate` | `true` | 先写 `SCOPE.md` 再写产品代码 |
| `scriptRationGuard` | `true` | 复制脚本与第 3 个脚本拦截 |
| `riskGuard` | `true` | 认领风险分级——soft 放行、hard 带规则 ID 与恢复路径 |
| `scopedBreaker` | `true` | 断路器按 Agent × 规则 × 目标分桶 |
| `confirmationGate` | `true` | 用户确认持久化（`.confirmations.json`）与范围复用 |
| `typedEvidence` | `true` | 按 `deliverable_type` 验收（deck/pptx 要求 render） |

## 版本政策

本插件使用日历版本（CalVer），不使用语义化版本（SemVer）；版本号表达日期与当天修订，不承诺 SemVer 意义上的主版本兼容期。

- 版本格式为 `YY.MM.DD`；同一自然日（Asia/Shanghai）的后续修订为 `-hotfix.N`，N 从 1 起连续递增。
- 宿主构建号为 `YYYYMMDD-N`：当天首版为 `-1`，`-hotfix.N` 对应 `-{N+1}`；`HOST_BUILD` 每次改 Host 半递增，`CLIENT_BUILD` 发版时与 `HOST_BUILD` 对齐。
- 发布脚本按上述规则硬校验，不一致会拒绝发布；已有标签保留不删。作废版本会在发布说明中标注。
- 下游若需稳定接口，请固定到具体 Git tag 或 commit；升级前读发布说明并用 `status.build_match` 确认 Host 与客户端构建一致。

## 自检与发布

```bash
npm run lint       # ESLint 静态检查（当前 0 error）
npm run privacy    # 隐私扫描（凭据 / 绝对路径 / 令牌等），退出码非 0 即命中
npm test           # 70 个测试文件（含无损 JSON 全动作回归、宿主兼容、存储定位、分层记忆、门禁卡片等）
npm run smoke      # kb / 挂载 / 会话冒烟
npm run snapshot   # 记录完整性基线
npm run verify     # 与基线比对，抓批量编辑损坏
npm run release    # 按命名策略打 tag 并发布（默认 dry-run，tag 由脚本创建，别手打）
```

改源码后跑 `npm run lint && npm run check`（privacy + test）并跑 `npm run smoke`，全绿再提交。仓库的 GitHub Actions 工作流 `.github/workflows/ci.yml`（Node 22，含 `npm install`、lint、privacy、test、smoke）在推送到 main、拉取请求或手动触发时于 Ubuntu 与 Windows 双平台运行；`docs/ci-workflow.yml` 是它的文档镜像。不要删除或弱化检查来绕过失败。发布时同步 `package.json` 版本、`lib/build-info.js` 的 `HOST_BUILD` 与 `lib/client.js` 的 `CLIENT_BUILD`（两边相等 `status` 才是 `match`）。版本命名由 `scripts/release.mjs` 硬校验：版本必须为 Asia/Shanghai 当天的 `YY.MM.DD`，同日后续为 `-hotfix.N`（N 连续），构建号与序号一致；校验不过会拒绝发布。开发记录 `27.01.01`（统一信息库首次使用自动建立空库/空索引；无需私有迁移种子，旧安装升级后即可登记共享事实；构建 `20270101-1`，另含异步审批队列：挂起申请无限期保留、持久化恢复、批准后通知原会话；授权档位 8/24 小时；辅助模型目标偏离审核，偏离为一次性纠正、不等待人类）。空库只建空索引，不编造条目；已有历史与损坏索引不被覆盖。上一版 `26.12.30-hotfix.1` 交付任务级人工授权与会话顶部「项目」页（本会话所属项目、在用门禁卡、生效授权与挂起操作申请；构建 `20261230-2`；挂起申请保留 24 小时，侧栏门禁卡入口已移出）。`26.12.28-hotfix.1` 与 `26.12.29` 已因逐次确认不可用而撤回（GitHub Release 与对应 tag 均已删除，确保不会被当作推荐版本安装），本版说明见 [docs/RELEASE-27.01.01.md](docs/RELEASE-27.01.01.md)。

当前预发布 `27.01.02`（构建 `20270102-1`）：包含嵌套工具门禁恢复、并发读取、客户端刷新协调、受限托管和 Windows 知识库锁修复。仅完成本地回归，尚未完成真实宿主与夜间运行验收。见 [预发布说明](docs/RELEASE-27.01.02.md)。

## 常见坑

| 现象 | 原因 / 做法 |
| --- | --- |
| 改了代码没效果 | Host 半只在进程启动时加载：`project_docs status` 看 `host_build` / `pid` / 启动时间是否变了，必要时重启；按 `build_relation` 区分方向 |
| 客户端半没刷新 | 插件不改 `apps/web`，刷新即重读；client-plugin HMR 只在你同时跑 `pnpm run dev:web` 时免刷新 |
| 项目文档突然「全没了」 | 先看 `status.store_source` 与 `store_dir`，不要新建空库：DSH 致命恢复可能重命名了 `cordis.patch.yml`（查找同目录 `*.bak-<epoch>`），真实库通常仍在原 `storeDir` |
| GitHub 401/403 才想起另一份令牌 | 先看 `status.environment_facts.secrets`（只列文件与类型）或等凭据提醒；用 `GITHUB_TOKEN_FILE` 指定候选文件 |
| 文档写入被拒 | 缺 `base_hash`（CAS）或他人正持有认领 |
| 想改旧条目 | `create_resource` 只用于不存在条目；已存在一律 `record_change` |
| 阶段做完 `gate` 不过 | 忘了 `audit`；或别人之后改过值，你的核对已失效 |
| 前台命令被中断后 `exit code: 1` | Windows 未触发信号时被杀进程记成 1，按「被中断」而非「命令失败」解读 |
| 徽标 / 链接不显示 | 徽标服务在公网可见；私有库或内网镜像可能拉不到 Shields |

## 目录

```
package.json           入口 main 指向 lib/index.js
cordis.patch.yml       插件清单（bundle 声明、侧边栏 slot）
lib/                   Host 半：路由、工具注册、门禁、存储、kb、面板
  store.js             文档库存储层（纯 Node，无 Cordis 依赖）
  kb.js                统一信息库（版本控制 / 留痕 / 门禁 / 锁）
  client.js            侧边栏面板（浏览器半）
  host-compat.js       宿主兼容层：能力探测、注册保底、事件监听兜底与诊断
  store-locator.js     防失忆存储定位：稳定指针与空默认库回退
  environment-facts.js 环境事实：凭据文件、git worktree、profile 备份（不读令牌正文）
  mechanical-reminder.js 机械提醒：凭据 401/403 提示、重启与 profile 写入前的隔离门禁
  memory-ledger.js     L1 事实账本：追加、去重、supersede 链、召回排序
  memory-recall.js     L4 主动召回：查询过滤与 source ref 提示
  context-card.js      L3 状态卡：按 active 事实与 hints 渲染、预算裁剪
  memory-observer.js   压缩观测：宿主 compaction 事件落盘与摘要
  naming-policy.js     命名硬校验：CalVer、同日 hotfix 序号与构建号一致性
  gate-cards.js        门禁卡片：正则卡片存取与运行时评估
  risk-policy.js       认领路径归一与风险分级
  confirmations.js     用户确认持久化
  circuit-breaker.js   失败指纹与分桶跳闸
  evidence-policy.js   按交付类型的证据验收
  evidence-observer.js 证据机器取证
  claims-guard.js      认领归属判定
  behaviour-guards.js  行为门禁
  ...                  其余策略与门禁模块
scripts/               自检与发布脚本（隐私扫描 / 完整性 / 体检 / 冒烟 / release）
test/                  70 个测试文件由 npm test 串联
docs/                  逐版本发布说明、实现与验证记录、完整纪律、设计文档
```

实现细节与历史事故分析见 [docs/IMPLEMENTATION.md](docs/IMPLEMENTATION.md)，完整纪律全文见 [docs/DISCIPLINE.md](docs/DISCIPLINE.md)，兼容设计见 [docs/COMPAT-DESIGN-26.12.25.md](docs/COMPAT-DESIGN-26.12.25.md)，记忆分层方案见 [docs/MEMORY-PLAN-26.12.25.md](docs/MEMORY-PLAN-26.12.25.md)。

## 许可

[MIT](LICENSE)

[![](https://img.shields.io/badge/powered_by-dsh-4D6BFE?style=flat-square&logo=deepseek&logoColor=white)](https://github.com/deepseek-ai/deepseek-harness)
