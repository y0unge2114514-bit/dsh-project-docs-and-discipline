# dsh-project-docs

[![](https://img.shields.io/badge/powered_by-dsh-4D6BFE?style=flat-square&logo=deepseek&logoColor=white)](https://github.com/deepseek-ai/deepseek-harness)
[![](https://img.shields.io/badge/version-26.12.25-hotfix.6-4D6BFE?style=flat-square)](docs/RELEASE-26.12.25-hotfix.6.md)
[![](https://img.shields.io/badge/license-MIT-green?style=flat-square)](LICENSE)
[![](https://img.shields.io/badge/plugin-dsh_local-success?style=flat-square)](package.json)

多 Agent 协作文档中心，为 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 提供**可验证的编程纪律**。

它解决一个具体问题：多个 Agent 并行改同一个工作区时，谁在读文档、谁在改哪块、结论有没有证据——全靠自觉。这个插件把这些变成流程里无法忽略的约束，而不是提示词里的一句建议。

- **一个真相源**：项目文档 / 合作文档 / 凭证区 / 双留言板 / 公共工具库 / 统一信息库，落在同一处。
- **写操作不会互相覆盖**：文档走 CAS，留言板 append-only，共享资源（端口 / 磁盘 / 缓存 / 计划任务）走带修订号的信息库。
- **门禁由代码执行**：写门禁、认领门禁、证据门禁、断路器、长命令、重复读取、行为门禁（含 0.7.0 的 grill 与脚本配给）。

## 安装

```js
// 通过插件管理器，指向本地目录或包名
plugin_manager({ action: "install_bundle", target: "C:\\path\\to\\dsh-project-docs" })
```

安装后重启 Harness（Host 半只在进程启动时加载一次）。配置写在 DSH profile 的 `cordis.patch.yml`：

```yaml
- id: project-docs
  name: '@local/dsh-project-docs'
  config:
    storeDir: ''          # 留空回退 <DSH_HOME>/project-docs；或设 DSH_DOCS_STORE
    disciplineGuard: true
    claimGuard: true
    proofGate: true
    docNeedGate: true
    sleepGuard: true
    askGuard: true
    estimateGate: true
    projectBinding: true
    subagentTeam: true
    longCommandGuard: true
    repeatReadGuard: true
    compilerFirstGuard: true
```

完整配置项见[配置](#配置)。卸载用插件管理器的 `remove_bundle`。

## 快速上手

```js
// 第一次进一个项目
project_docs({ action: "list_projects" })                      // 有没有库？没有就建
project_docs_write({ action: "create_project", project, title, root })
project_docs({ action: "read_doc", project, doc_name: "PROJECT.md" })
project_docs_write({ action: "claim_work", project, agent, scope, ttl_minutes: 120 })

// 干活期间
project_docs({ action: "search_docs", project, query: "旧结论" })   // 先查历史，别重造轮子
kb({ action: "view", project })                                   // 共享资源当前值
project_docs_write({ action: "append_doc", project, doc_name: "WORKLOG", content: "..." })

// 收工
project_docs_write({ action: "verify_deliverable", project, target, summary, evidence })
project_docs_write({ action: "release_claim", project, agent, claim_id })
```

## 能力总览

| 能力 | 说明 |
| --- | --- |
| **文档库** | 项目文档 / 合作文档 / 凭证区 / 双留言板 / 公共工具库，写入走 CAS 防覆盖 |
| **统一信息库** | 跨项目共享事实（端口、磁盘、缓存配额、计划任务）带版本控制与强制留痕，见[下文](#统一信息库kb) |
| **认领协作** | 动手前登记「谁 / 做什么 / 只动哪里」，带过期租约；他人认领期间写操作被拒 |
| **纪律门禁** | 写门禁、读文档门禁、证据门禁、断路器、等待与提问纪律，全部代码强制 |
| **行为门禁（0.5.0+）** | 无进展检测、假设去重、重启预算、schema 契约、交付物完整性、数字账本、等待纪律 |
| **对齐门禁（0.7.0）** | grill：没写成 `SCOPE.md` 不许写产品代码；脚本配给：不为每个常量复制一份脚本 |
| **可恢复门禁（0.8.0）** | 每条拦截带规则 ID 与**单步恢复路径**（误拦 ≤1 步解锁）；按交付类型验收（deck 要渲染 + 同尺寸对照）；断路器按 Agent × 规则 × 目标分桶；认领风险分 soft / hard；用户确认持久化 |
| **跨会话协作** | 会话身份标签、读游标、跨会话消息投递、接手摘要 |
| **流程检查（26.12.23）** | `flow_status` 一次只读调用汇总：认领（含 `expires_at` / 剩余分钟 / 15 分钟内临期标记）、最近验证证据的**本地文件 md5 漂移**（fresh / stale / missing / unverifiable）、可选 Team 任务快照；并给出 `next_actions` |
| **宿主兼容层（26.12.25）** | 所有宿主服务读取、工具/路由/提示词注册、事件监听都经过 `lib/host-compat.js`：单个能力缺失或抛错只降级该能力，核心文档工具仍可用；`status.host_compat` 列出能力状态与原因；HTTP 路由显式声明 `auth:"required"`，`engines.dsh >=0.2.3` |
| **防失忆定位（26.12.25-hotfix.1）** | 显式配置过 `storeDir` 就写入稳定指针 `~/.dsh/project-docs-store.json`；若 profile 被重置导致配置丢失、默认库为空而指针库有项目，自动回退到原库；`status` 的 `store_source` 标明 `config` / `pointer` / `default` |
| **机械提醒（26.12.25-hotfix.2）** | `status.environment_facts` 实时列出凭据文件（只给名称/大小/类型，不读内容）、git worktree 与 profile 备份事实；GitHub 401/403 自动列出候选令牌文件；重启 Host 或改 `cordis.patch.yml` 前要求已有 profile 备份并在隔离 worktree 内 |
| **分层记忆（26.12.25-hotfix.2）** | `remember` 写 L1 事实账本（支持 `supersedes` 链与 `source_refs`）、`recall` 按查询/类型召回；`supervisorText` 尾部自动注入 L3 状态卡；`status.memory_compaction` 汇总压缩事件 |
| **命名硬校验与门禁卡片（26.12.25-hotfix.3）** | 发布脚本按 CalVer + 上海时区 + 已有 tag 强校验版本与构建号；`rule` 事实常驻状态卡；项目可保存正则门禁卡片（命令/工具/路径/文本/版本命名），由运行时 guard 执行，AI 可经 `save_gate_card` 增殖门禁 |
| **status 无损 JSON（26.12.25-hotfix.4）** | 修复 `status.memory_compaction.lastAt` 在无压缩事件时为 `undefined` 导致宿主拒绝工具输出；`status` 返回值必须可无损 JSON 往返 |
| **环境事实路径修复（26.12.25-hotfix.5）** | Host 未导出 `DSH_HOME` 时回落到 `~/.dsh`（凭据 `~/.dsh/secrets`、profile `~/.dsh/profiles/desktop`）；`status.environment_facts.cwd` 优先使用当前会话绑定目录，不再显示 Host 进程目录 |
| **recall 无损 JSON（26.12.25-hotfix.6）** | 修复 L1 账本 `applySupersedes` 给 active 事实写入 `supersededBy: undefined` 导致 `recall` 被宿主判定 `value is not lossless JSON`；无被取代者时返回 `null` |
| **项目归属确认** | 首次写操作前若路径归属歧义，拦下并给四个固定选项；确认后记入 `bindings.json` |
| **文档树视图** | 「文档」页左栏 `列表 / 卡片 / 按天`；独立「文档树」标签页（折叠目录 + 搜索 + 只读预览） |
| **项目列表三种看法** | `文件夹 / 列表 / 最近`；「文件夹」按 `root` 完整路径逐级嵌套（`<盘符>\<区>\<项目组>\<项目>`） |
| **自检工具** | 隐私扫描器（15 类）、完整性校验器、`npm test` 全量回归（62 个测试文件） |

## 两个工具

### `project_docs`（只读）

| action | 作用 |
| --- | --- |
| `status` | 当前 Host 真实构建号 / pid / 生效开关 / 最近见到的 client 构建；`build_relation` 给出方向：`match` / `host-ahead`（Host 比界面新，只改 Host 时正常）/ `client-ahead`（界面新、Host 是旧进程，需重启）/ `unknown`（缺值）；`host_compat` 列出宿主能力降级诊断；`environment_facts` 给出凭据文件、git worktree 与 profile 备份事实 |
| `list_projects` | 全部项目：文档数、活跃认领数 |
| `list_docs` | 一个项目的全部文档（项目文档 → 合作文档 → 凭证区） |
| `read_doc` | 读一份文档，返回 `base_hash`（覆盖写时必带）；同时报告该项目活跃认领 |
| `search_docs` | 跨项目关键词检索，**含已归档**文档；旧 bug 先搜这里 |
| `list_messages` | 留言板：`human`（人类给 agent 的留言）/ `agent`（交接、认领、警告） |
| `list_claims` | 活跃认领：对方 agent / scope / progress / next_step |
| `flow_status` | 只读流程检查（26.12.23）：认领临期、证据文件漂移、Team 任务（可用时）、`next_actions`；不改 store、不发网络请求，未知项目明确报错 |
| `find_tools` | 公共工具库检索：名字、摘要、命令、用法、标签 |
| `tool_stats` | 各工具调用次数 / 返回字节 / 重复次数——先度量再优化 |

### `project_docs_write`

| action | 作用 | 要点 |
| --- | --- | --- |
| `create_project` | 建项目（id / title / root） | 是「建库」入口，先问人类归哪个项目 |
| `bind_project` | 记下本会话项目归属 | `"none"` = 只回答不写文档不认领 |
| `write_doc` | 覆盖写一份文档 | 必须带 `read_doc` 的 `base_hash`，CAS |
| `append_doc` | 追加一条带日期的内容 | 用于 `WORKLOG` 进度；不存在则建 |
| `post_message` | 往留言板追加一条 | append-only；`to` 指定收件 agent |
| `register_tool` | 登记可复用脚本 | 名字 / 摘要 / 命令 / 用法 / 标签 |
| `claim_work` | 登记或续约认领 | `claim_id` + `progress` + `next_step` 更新进度 |
| `release_claim` | 释放认领 | 收工必做 |
| `verify_deliverable` | 登记交付证据 | 维度按 `deliverable_type` 决定（见[按交付类型验收](#按交付类型验收080)）；可带机器取证 `checks`、交接事实 `changed_paths / commands / exit_code / artifact_hashes` |
| `trace_report` | 提交消费端真因分析 | 必须带 `trigger_id`（报错里给出的桶 ID）与可选的 `rule_id`；连续两次同种失败后用来解锁该桶 |
| `retro_report` | 无进展复盘 | 假设 + 实际尝试 + 换掉的做法；重复假设会被拒 |
| `bundle_check` | 比对源目录与打包产物 | 防止整块目录被漏进包 |

## 数据布局

```
<storeDir>/
  projects/<id>/project.json            项目元信息
  projects/<id>/docs/project/*.md       项目文档（是什么 / 入口 / 现状）
  projects/<id>/docs/collab/*.md        合作文档（红线 / 占用 / 不要回退的修复）
  projects/<id>/docs/credential/*.md    凭证区（按需读，不进常规阅读流）
  projects/<id>/archive/                已归档（不展示，可恢复）
  projects/<id>/board/{human,agent}/    留言板（每贴一个不可变文件）
  projects/<id>/tools/*.json            公共工具库登记
  projects/<id>/claims/                 活跃认领（带过期租约）
  kb/                                   统一信息库
```

两个防覆写机制：

1. **留言板 append-only** —— 每条留言是独立不可变 JSON 文件，并发发帖不会互相覆盖。
2. **文档 compare-and-set** —— 覆盖已有文档必须携带 `read_doc` 返回的 `base_hash`，不匹配则拒绝并回传当前内容。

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
2. 确认不撞车后 `claim_work`（agent / scope / ttl_minutes），scope 要写到别人能判断是否重叠。
3. 认领不是分地盘：对方进度变了先 `list_claims` 看清再动；每完成里程碑用 `claim_id` 更新 `progress` / `next_step`。
4. 跨会话用 `post_message` + `to` 指定对方会话标签；`send_message` 给子 agent。
5. 收工 `release_claim`、在 Agent 留言板写交接（`message_kind: "handoff"`），时效内容进 `WORKLOG` 而不是塞 `docs/`。

多个子 agent 并行时：按 cwd 统计存活数量，临近或达到上限（默认 4）时系统提示里点名可复用的那几个。

## 统一信息库（kb）

项目文档按项目分开，但**共享资源只有一个**：同一台 VPS、同一批端口、同一块盘被多个项目同时依赖。各自记在各处，就会出现「A 把缓存设成 40G，B 划走 5GB，最后只剩 35G，而下一个 Agent 按 40G 去规划」。

`kb/` 是这类资源的唯一真相源：

```
kb/
  RESOURCES.json                     当前值与索引
  rev/<key>/<rev>-<hash>.json        不可变修订（一次改动一个文件）
  changes/<time>-<key>-<rev>.json    变更流水（append-only）
  CHANGELOG.md                       自动生成，勿手改
  views/<projectId>.json             每个项目的消费视图
  LOCK.json                          跨进程写锁
```

| action | 用途 |
| --- | --- |
| `view` / `list` / `get` | 读当前值（项目相关条目 + 别处的 critical 资源） |
| `create_resource` | 新建条目（只用于不存在的条目；已存在的用 `record_change`） |
| `record_change` | 改值并留痕：`author` + `reason`（≥8 字）+ `projects`，旧值原样存档 |
| `audit` | 每完成一个阶段，把确认过的条目登记为「已核对」，否则 `gate` 拒绝 |
| `gate` | 门禁判定：本项目相关条目是否都已核对 |
| `history` | 某个 key 的修订历史 |
| `refresh_views` | 重建项目视图 |

四条强制约束：

1. **改动必须留痕** —— 缺 `author` / `reason` / `projects` 一律拒绝；旧值原样存档，CHANGELOG 自动生成。
2. **只追加** —— 修订文件用 `O_EXCL` 创建，同一修订号不可能写两份；`expect_revision` 不符则回传当前值与拒绝。
3. **阶段更新强制** —— 每完成一个小阶段必须 `audit` 登记核对，否则 `gate` 不放行；别人在你之后改了值，你之前的核对自动失效。
4. **消费关系只增不减** —— B 划走 5GB 后即使 C 再改自己的配额，B 仍在依赖列表里。

冲突不自行裁定：两个项目文档说法不一致时，以「待人工裁定」入库并写明各方原话，由人拍板。

示例（就是开头那个场景）：

```js
kb({ action: "record_change", key: "cache.media.disk",
     value: "35G（已分配；A 原设 40G，B 项目划走 5GB）",
     author: "proj-b-agent",
     reason: "B 项目需要 5GB 缓存，剩余 35G 供 A 使用",
     projects: ["proj-a", "proj-b"], expect_revision: 3 })
```

## 证据与交付

`verify_deliverable` 记录的是**证明**，不是承诺。三个维度都要覆盖：

| 维度 | 证据形态 |
| --- | --- |
| 请求 | `curl -i` 的响应行、ETag、实际字节数 |
| 文件 | 解包后的目录清单与大小（别只报 zip 大小） |
| 环境 | 远端与本机的 md5 / 时间戳对照 |

可以带机器取证 `checks`（`kind: file / http / same`，由插件自己观测 stat、md5、HTTP），比纯文字更可信——注意它只核对证据形状，**登记不等于证据成立**。

- `bundle_check`：源目录 vs 包内清单，整块目录漏掉最常见。
- `trace_report`：同一失败连续两次 → 停下写「文件:行号 → 做了什么 → 为何导致结果」，登记后才恢复写权限。
- `retro_report`：连续多次调用没有新信息 → 写「假设 / 实际尝试 / 换掉的下一步」；重复假设会被拒。

### 流程检查 `flow_status`（26.12.23）

`project_docs({ action: "flow_status", project })` 把「现在该看什么」收进一个只读视图：

| 段 | 内容 | 何时为 `available: false` |
| --- | --- | --- |
| `claims` | 每条活跃认领带 `expires_at`、`remaining_minutes`、`expires_soon`（≤15 分钟）；过期认领**不会被这次读取删除**；`list_claims` 同样返回这些派生字段 | 项目不存在时直接报错，与 `list_claims` 一致 |
| `evidence` | 最近 20 条验证记录，逐文件对比**插件当时机器观测的 md5**与当前 md5：`fresh` / `stale` / `missing` / `unverifiable`（旧记录、纯自报或自报与机器观测不一致） | 始终可用（可为空） |
| `tasks` | 若当前会话的 Team 服务可用：列出任务（`scope: "team-session"`，属于会话而非单个项目）；服务缺失/Team 未开启/抛错时如实降级 | 原因为 `team-service-unavailable` / `team-disabled` / `team-error` |
| `next_actions` | 面向当前 agent 的下一步建议（续租临期认领、复核漂移证据、处理可用任务等） | — |

漂移只标记，不自动作废记录、不阻断写入；`fresh` 也只说明「本地文件自验证后未变」，不代表远端部署或结论仍然正确。`verify_deliverable` 的 `observed_artifacts` 只取机器观测结果，调用方自报的 `artifact_hashes` 仍原样保留以兼容旧记录。

### 按交付类型验收（0.8.0）

`verify_deliverable` 必填维度按 `deliverable_type` 决定，不再对所有交付物一律要求三维度：

| `deliverable_type` | 必填维度 | 说明 |
| --- | --- | --- |
| `deck` / `pptx` | 请求 + 文件 + 环境 + **render** | 必须给出渲染产物（图片 / PDF / HTML 截图 + 尺寸），并写一句「同尺寸对照：W×H 与 W×H 一致」；缺则拒 |
| 其他 / 省略 | 请求 + 文件 + 环境 | 0.7.0 原行为 |

可同时提交交接事实：`changed_paths`、`commands`、`exit_code`、`artifact_hashes`（渲染产物哈希），插件会写入 `verification`，接手 Agent 只看交接记录即可复跑验证。

### 规则 ID 与恢复路径（0.8.0）

每条硬拦的报错都带规则 ID 与**可照做的恢复指令**（照做一步即可解锁）：

| 规则 ID | 拦截场景 | 恢复 |
| --- | --- | --- |
| `G-RISK-CLAIM-OTHER` | 目标在他人活跃认领范围内 | `list_claims` 确认 → `post_message` 协商，或改写到自己的认领路径；**矛盾**：报错说目标属于自己 / 让去和自己协商，说明进程重启丢了内存里的认领人（0.8.4 起从会话日志重放还原，不再发生；0.8.5 修正日志里 `arguments` 为 JSON 字符串的解析） |
| `G-RISK-OUTSIDE-CLAIM` | 目标不在自己认领路径内 | `claim_work`（`claim_id` + `paths`）把该路径加入认领，或改写到已认领目录 |
| `G-RISK-OVERWRITE` | 目标已存在**且不在自己机读认领的路径内** | `claim_work`（`paths` 点名该文件或所在目录）后重试，或换新文件名/新修订号保留旧稿 |
| `G-RISK-OVERWRITE-IN-CLAIM` | 目标已存在，但在自己认领范围内（0.8.3 起） | 放行 —— 改自己的文件是正常工作，git 留历史即可 |
| `G-RISK-SHARED` | 共享关键文件（`PROJECT.md` / `COLLAB.md` / 既有 `docs/`）且未认领覆盖 | 让认领 `paths` 明确包含该文件，或改用 `append_doc` 追加 |
| `G-RISK-NO-PATHS` | 自己的认领没填机读 `paths` | `claim_work`（`claim_id` + `paths`）补填后重试 |
| `G-RISK-NEW-IN-CLAIM` | 已认领范围内新增独立交付物 | 放行（0.7.0 曾误拦） |
| `G-RISK-NEW-UNCLAIMED` | 未认领范围新增文件 | 先 `claim_work` 或走用户确认复用 |
| `G-RISK-COMMAND` | 无路径的写操作 / 命令 | 说明目标路径与影响，或先登记认领 |
| `G-RISK-READ` | 只读工具 / 只读命令 | 放行 |
| `G-CIRCUIT` | 同一 Agent × 规则 × 目标连续两次同种失败 | 把报错里的 `trigger_id` 原样带进 `trace_report`（写「文件:行号 → 做了什么 → 为何导致结果」） |

用户确认会持久化：人类在对话里批准的范围写进 `<storeDir>/.confirmations.json`，之后同类写操作在 plan gate / claim guard 命中同一项目时直接复用（提示「已确认，范围复用」），不再重复询问；`hard` 拦截与「覆盖旧稿」不受确认放行。

## 编程纪律（红线速查）

| 红线 | 正确做法 |
| --- | --- |
| 先看看代码再说 | 先 `search_docs` + 技能检查，再动手 |
| 项目归属靠猜 | 问人类一次，`bind_project` 记下 |
| 发了留言不登记认领 | `claim_work` 才算数 |
| 改本地就报「已更新」 | 显式部署 / 打包 / 刷缓存，回答链路三问（谁消费、去哪找、几道环节） |
| 交付靠自述 | `verify_deliverable` + 真跑一次命令，贴输出与退出码 |
| 同一坑撞两次 | 进 Trace Mode，先读消费端源码与日志 |
| 长命令占前台 | `run_in_background` + `job_output` |
| `sleep 30` 等服务 | 轮询 / 转后台 / 压到 5 秒内 |
| 逐字读代码找报错 | `node --check`、`python -m py_compile`、`bash -n` |
| 反复读同一个文件 | `grep` 定位；看 mtime 确认是否被改 |
| 提问没有选项 | 1–3 个问题，每题 2–4 个选项，推荐项放第一 |
| 打包只看 zip 大小 | `bundle_check` 比对目录清单 |

## 行为门禁（0.5.0 起）

| 门禁 | 拦截什么 |
| --- | --- |
| `progressBudget` | 连续多次调用没有新信息 → 要求先写「假设 + 换法」 |
| `traceHypothesis` | 复盘假设与之前重复 → 打回，逼着换假设 |
| `attemptBudget` | 同一文件反复打补丁、无验证反复重启 → 升级为「换机制」 |
| `waitPolicy` | 前台长等、对同一 job 反复轮询 |
| `windowStatePolicy` | 改了界面 / 窗口状态却没说明 |
| `evidenceObserver` | 三类证据自动观测，替代纯自述 |
| `contractFirst` | 先探明表结构再写 SQL，列名对不上打回 |
| `deliverableContract` | 声明交付却少于 `minFiles` 个文件 |
| `numberLedger` | 文档数字与账本不一致 |
| `grillGate` | 没写 `SCOPE.md`（目标 / 边界 / 验收 / 决策）就写产品代码 |
| `scriptRationGuard` | 只差常量的复制脚本（相似度 ≥0.85）、同会话第 3 个脚本 |

`behaviourGuards: false` 一次关掉上表；单项也有开关。断路器（0.8.0 起）：同一 **Agent × 规则 × 目标** 连续 2 次同种失败跳闸，报错给出 `trigger_id` 与单步恢复，写 `trace_report`（带 `trigger_id`）只清该桶；别的文件 / 别的规则失败互不牵连。

### 0.7.0 的两个新门禁

**grill**：动手前必须先把本轮「目标 / 明确不做 / 验收标准 / 决策记录」写进项目文档的 `SCOPE.md`；开工提问限 1–3 个、每个带推荐选项。改设计要标 `[需重新确认]`。

**脚本配给**：两个脚本相似度 ≥0.85 且只差常量 → 拒绝；同会话第 3 个脚本 → 拒绝；确实不能参数合并时在文件里写 `# no-param-merge: <理由>`。

## 宿主兼容层（26.12.25）

DSH 大版本更新可能改名或移除宿主服务、改变注册签名，或让监听器抛错。`lib/host-compat.js` 把插件与宿主的所有边界收口成保底调用：

- `safeGet`：读取 `ctx.get(name)` 失败、返回空或校验不通过时只记诊断，不抛错。
- `safeRegisterTool` / `safeGuard` / `safeRegisterRoute` / `safeSection`：注册失败只失去对应工具、门禁、面板路由或提示词段落。
- `safeOn`：普通事件监听器抛错被吞掉；waterfall 监听器在尚未调用 `next` 时兜底调用一次，已调用则不重复。
- 诊断按能力去重、最多保留 50 条，通过 `project_docs status` 的 `host_compat` 字段查看；日志同时输出 `[project-docs] host capability <name> degraded: <reason>`。
- HTTP 路由显式声明 `auth: "required"`，由 DSH 0.2.3+ 的 `webserver/authorize` 做来源与凭据校验；不再依赖已被移除的 `HostConnectionService.authorizeIndex`。`package.json` 声明 `engines.dsh >=0.2.3`。

门禁判定规则本身未改动；兼容层只决定宿主调用失败时是否降级，不改变规则命中后的允许/拒绝结论。

## 防失忆：稳定存储定位（26.12.25-hotfix.1）

DSH 桌面的致命恢复会重命名 `cordis.patch.yml` 并写入小 stub；插件的 `storeDir` 配置因此丢失时，旧逻辑会静默落到空的默认库，看起来像「所有项目文档都没了」，而真实数据仍在原目录。

- `lib/store-locator.js` 在插件以显式 `storeDir` 启动时，把该路径写入 `~/.dsh/project-docs-store.json`（可用 `DSH_PROJECT_DOCS_POINTER` 覆盖指针路径）。
- 当配置缺失、默认库 `projects/` 下没有任何项目、而指针库有项目时，自动回退到指针库；默认库已有项目或显式配置了新库时不会被指针覆盖。
- `project_docs → status` 返回 `store_source`（`config` / `pointer` / `default`）与 `store_pointer_file`，可直接确认当前读的是哪个库。
- 显式配置永远优先：改 `storeDir` 会立即更新指针；指针损坏或指向空库时回落默认库。

## 机械提醒：环境事实与动作前门禁（26.12.25-hotfix.2）

上下文会忘，磁盘不会。这一层把「上一轮明明查过、下一轮却忘了」的环境事实变成可机械复核的检查：

- `project_docs → status` 的 `environment_facts` 实时返回三块事实：`secrets`（`~/.dsh/secrets` 下的文件名、字节数、令牌类型与时间，**不读取也不回显令牌正文**）、`git`（当前会话绑定目录所在分支、HEAD、是否 linked worktree、是否有未提交改动）、`profile`（`~/.dsh/profiles/desktop/cordis.patch.yml` 的字节数/行数与同目录 `*.bak*` 备份清单）；未设置 `DSH_HOME` 时自动回落到 `~/.dsh`。
- **凭据提醒**：`tools/result` 观察到 GitHub 401/403 且上下文是令牌/PR 时，给当前 Agent 发一条 `【nextAction】`，列出可用候选文件与 `GITHUB_TOKEN_FILE=<路径>` 的用法；只提示，不静默换更高权限的凭据。
- **隔离提醒**：重启 Host（`Stop-Process`/`taskkill`/`pkill`/`dsh-restart.ps1`/host-recovery restore）或写 `cordis.patch.yml` 前，若当前是主工作树或没有 ≥1024 B 的 profile 备份，门禁拦下并给出三步做法（建隔离 worktree、复制 profile 备份、隔离后重试）。
- 发布脚本同样读取同一组候选令牌：`GITHUB_TOKEN_FILE` 环境变量优先，其次 `~/.dsh/secrets/github.token`，再回退 `~/.dsh/secrets/githubclassic.token`；提示只给文件名与类型，不输出正文。

## 常见坑

| 现象 | 原因 / 做法 |
| --- | --- |
| 改了代码没效果 | Host 半只在进程启动时加载：`project_docs status` 看 `host_build` / `pid` / 启动时间是否变了，必要时重启；`build_match: mismatch` 不再等于「Host 旧」——按 `build_relation` 区分方向，`host-ahead` 是只改了 Host、界面构建号未变 |
| 客户端半没刷新 | 插件不改 `apps/web`，刷新即重读；client-plugin HMR 只在你同时跑 `pnpm run dev:web` 时免刷新 |
| 项目文档突然「全没了」 | 先看 `status.store_source` 与 `store_dir`，不要新建空库：DSH 致命恢复可能重命名了 `cordis.patch.yml`（查找同目录 `*.bak-<epoch>`），真实库通常仍在原 `storeDir` |
| GitHub 401/403 才想起另一份令牌 | 先看 `status.environment_facts.secrets`（只列文件与类型）或等凭据提醒；用 `GITHUB_TOKEN_FILE` 指定候选文件，不要猜测令牌权限 |
| 文档写入被拒 | 缺 `base_hash`（CAS）或他人正持有认领 |
| 想改旧条目 | `create_resource` 只用于不存在条目；已存在一律 `record_change` |
| 阶段做完 `gate` 不过 | 忘了 `audit`；或别人之后改过值，你的核对已失效 |
| 监听串台 | 多个会话跑同一脚本，先看清端口归属再动 |
| `EPERM` | Windows 沙箱下 Node 用默认 `stdio:'pipe'` 抓另一个程序输出会 EPERM（命名管道被禁）：改用 `stdio:'inherit'` 或直接调 PowerShell 原生管道 |
| 前台命令被中断后 `exit code: 1` | Windows 未触发信号时被杀进程记成 1，按「被中断」而非「命令失败」解读 |
| 端口 / 隧道 / 配额对不上 | 先 `kb view`，再回看项目文档；两者不一致报人类裁定 |
| 徽标 / 链接不显示 | 徽标服务在公网可见；私有库或内网镜像可能拉不到 Shields |

## 分层记忆、命名硬校验与门禁卡片（26.12.25-hotfix.3）

- `remember`：向 `projects/<id>/memory/facts.jsonl` 追加事实；`memory_kind` 支持 `rule / constraint / preference / decision / fact / blocker / todo / artifact / state`；`rule` 优先级最高，会常驻状态卡；`source_refs` 记录原始消息或文件；`supersedes` 指向旧事实，旧事实保留可追溯但不再 active。
- `recall`：按 `query` / `memory_kind` 召回，默认排除 superseded；零命中明确提示「没有命中」；有 `source_refs` 时返回 `ref_hint`，提示用 `decompress` / `search_context` 或读文件。
- 状态卡：`supervisorText` 在模型指纹之前按当前绑定项目注入 `【状态卡 · L3】`，只取 active 事实，结合最近用户消息与 cwd 排序，默认最多 1800 字符 / 10 条；`memoryCard:false` 关闭。
- 压缩观测：监听宿主 `compaction/start|summary|end|prune`，记录到 `<storeDir>/.memory-compaction.jsonl`，`status.memory_compaction` 汇总；`memoryObserve:false` 关闭。
- 命名硬校验：`scripts/release.mjs` 默认调用 `validateVersionNaming`：版本必须为 Asia/Shanghai 当天的 `YY.MM.DD`，同日后续为 `-hotfix.N`（N 连续）；`HOST_BUILD` / `CLIENT_BUILD` 必须同为 `YYYYMMDD-(N+1)`。校验不通过时拒绝发布并逐项列出原因。
- 门禁卡片：`save_gate_card` / `remove_gate_card` / `list_gate_cards` 管理 `projects/<id>/memory/gates.json`；卡片支持 `command-regex`（仅 shell 工具）、`tool-regex`、`path-regex`、`text-regex`、`version-naming`；同一张卡对同一 agent 最多拦 2 次，`gateCards:false` 关闭。
- 命名规范卡片：保存 `check: "version-naming"` 的卡片时，同时把命名规则写入 L1 `rule` 事实；发布脚本会加载该项目卡片一起校验。规则事实把「每次发布前要检查什么」变成可检索、可常驻的 L1 记录，而不是只靠模型记忆。

## 自检与发布

```bash
npm run privacy    # 隐私扫描（15 类），退出码非 0 即命中
npm test           # 62 个测试文件（含 flow-status 18 项、host-compat 14 项、mount 9 项、store-locator 5 项、mechanical-reminder 9 项、memory-layers 12 项）
npm run smoke      # kb / 挂载 / 会话冒烟
npm run snapshot   # 记录完整性基线
npm run verify     # 与基线比对，抓批量编辑损坏
npm run release    # 打 tag 并生成 release body（tag 由脚本创建，别手打）
```

改源码后：`npm run check`（privacy + test）全绿再提交。发布时同步 `package.json` 版本、`lib/build-info.js` 的 `HOST_BUILD` 与 `lib/client.js` 的 `CLIENT_BUILD`（两边相等 `status` 才是 `match`），body 用 shell 写文件避免被门禁打回。

## 配置

| 字段 | 默认 | 说明 |
| --- | --- | --- |
| `storeDir` | 空（回退 `<DSH_HOME>/project-docs`） | 文档库根目录；显式配置会写入稳定指针，配置丢失且默认库为空时回退到指针库 |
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
| `timeoutGuard` | `true` | 拒绝超阈值超时参数一次 |
| `timeoutWarnAboveSeconds` | `120` | 超时阈值 |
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
| `gateCards` | `true` | 执行项目 `memory/gates.json` 中的正则门禁卡片；`false` 关闭 |
| `longCommandGuard` | `true` | 超过 30 秒的前台命令打回一次，要求 `run_in_background` 或 `timeoutMs: 30000` |
| `longCommandPatterns` | 内置清单 | 覆盖长命令匹配模式（字符串或正则数组） |
| `repeatReadGuard` | `true` | 同一文件没变又被重读时打回 |
| `repeatReadBlocks` | `5` | 重复读取拦截预算 |
| `compilerFirstGuard` | `true` | 报错后拦「逐字读代码」与「同文件反复重读」，各 5 次 |
| `compilerFirstBlocks` | `5` | 两类拦截各自预算 |
| `behaviourGuards` | `true` | 行为门禁总开关；`false` 一次关掉上表（0.7.0 起含 grill / 脚本配给） |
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
| `grillGate` | `true` | 0.7.0：先写 `SCOPE.md` 再写产品代码 |
| `scriptRationGuard` | `true` | 0.7.0：复制脚本与第 3 个脚本拦截 |
| `riskGuard` | `true` | 0.8.0：认领风险分级——soft 放行、hard 带规则 ID 与恢复路径 |
| `scopedBreaker` | `true` | 0.8.0：断路器按 Agent × 规则 × 目标分桶 |
| `confirmationGate` | `true` | 0.8.0：用户确认持久化（`.confirmations.json`）与范围复用 |
| `typedEvidence` | `true` | 0.8.0：按 `deliverable_type` 验收（deck/pptx 要求 render） |

## 目录

```
package.json           入口 main 指向 lib/index.js
cordis.patch.yml       插件清单（bundle 声明、侧边栏 slot）
lib/                   Host 半：路由、工具注册、门禁、存储、kb、面板
  store.js             文档库存储层（纯 Node，无 Cordis 依赖）
  kb.js                统一信息库（版本控制 / 留痕 / 门禁 / 锁）
  client.js            侧边栏面板（浏览器半）
  self-update.js       版本检查与 fast-forward 拉取
  session-bus.js       跨会话消息选择规则
  handoff-brief.js     接手摘要
  doc-need.js          「没读文档就问 / 断言」识别
  estimate-policy.js   按规模决定计划
  sleep-policy.js      长暂停拒绝
  ask-policy.js        提问形状检查
  timeout-policy.js    超时判定
  evidence-policy.js   交付证据三维度
  evidence-observer.js 证据机器取证
  link-policy.js       部署链路检测、失败指纹、只读命令判定
  circuit-breaker.js   失败指纹与跳闸（0.8.0 起按桶）
  risk-policy.js       0.8.0：认领路径归一与风险分级（规则 ID + 恢复路径）
  confirmations.js     0.8.0：用户确认持久化（范围复用）
  skill-gate.js        验证次数上限 / 不许削弱测试 / 跨文件先给计划
  workflow.js          开发工作流与计划门禁
  bundle-integrity.js  打包完整性
  claims-guard.js      认领归属判定
  behaviour-guards.js  行为门禁（0.5.0+）
  host-compat.js       宿主兼容层（26.12.25）：能力探测、注册保底、事件监听兜底与诊断
  store-locator.js     防失忆存储定位（26.12.25-hotfix.1）：稳定指针与空默认库回退
  environment-facts.js 环境事实（26.12.25-hotfix.2）：凭据文件、git worktree、profile 备份（不读令牌正文）
  mechanical-reminder.js 机械提醒（26.12.25-hotfix.2）：凭据 401/403 提示、重启与 profile 写入前的隔离门禁
  memory-ledger.js     L1 事实账本（26.12.25-hotfix.2）：追加、去重、supersede 链、召回排序
  memory-recall.js     L4 主动召回（26.12.25-hotfix.2）：查询过滤与 source ref 提示
  context-card.js      L3 状态卡（26.12.25-hotfix.2）：按 active 事实与 hints 渲染、预算裁剪
  memory-observer.js   压缩观测（26.12.25-hotfix.2）：宿主 compaction 事件落盘与摘要
  naming-policy.js     命名硬校验（26.12.25-hotfix.3）：CalVer、同日 hotfix 序号与构建号一致性
  gate-cards.js        门禁卡片（26.12.25-hotfix.3）：正则卡片存取与运行时评估
  grill.js             对齐门禁（0.7.0）
  script-ration.js     脚本配给（0.7.0）
scripts/               自检与发布脚本（隐私扫描 / 完整性 / 体检 / 冒烟 / release / 拆分）
test/                  64 个测试文件由 npm test 串联，另 5 个专项脚本
docs/                  逐版本发布说明、实现与验证记录、完整纪律、设计文档
```

实现细节与历史事故分析见 [docs/IMPLEMENTATION.md](docs/IMPLEMENTATION.md)，完整纪律全文见 [docs/DISCIPLINE.md](docs/DISCIPLINE.md)。

## 许可

[MIT](LICENSE)
