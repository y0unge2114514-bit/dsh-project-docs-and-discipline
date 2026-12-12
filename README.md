# dsh-project-docs

多 Agent 协作文档中心，为 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 提供**可验证的编程纪律**。

它解决一个具体问题：多个 Agent 并行改同一个工作区时，谁在读文档、谁在改哪块、结论有没有证据——全靠自觉。这个插件把这些变成流程里无法忽略的约束，而不是提示词里的一句建议。

## 特性

| 能力 | 说明 |
| --- | --- |
| **文档库** | 项目文档 / 合作文档 / 凭证区 / 双留言板 / 公共工具库，落在同一处，写入走 CAS 防覆盖 |
| **统一信息库** | 跨项目共享事实（端口、磁盘、缓存配额、计划任务）带版本控制与强制留痕 |
| **纪律门禁** | 写门禁、读文档门禁、证据门禁、断路器、等待与提问纪律，全部由代码强制执行 |
| **跨会话协作** | 会话身份标签、读游标、跨会话消息投递、接手摘要 |
| **子 agent 预算** | 按 cwd 统计存活子 agent，临近/达到上限时在系统提示里点名可复用的那些（默认开启，上限 4） |
| **文档树视图** | 「文档」页左栏一键切换 `列表 / 卡片 / 按天`；另有独立「文档树」标签页（可折叠文件夹 + 搜索 + 只读预览） |
| **项目列表三种看法** | 左侧项目竖列三种看法（`文件夹 / 列表 / 最近`）；「文件夹」按 `root` 完整路径**逐级嵌套**（`<盘符>\<区>\<项目组>\<项目>`），单链目录自动压平但保留盘符，每级可折叠，项目栏可整体收起把空间让给正文 |
| **项目归属确认** | 首次写操作前若路径归属有歧义（总览父目录、同目录多项目、无匹配），拦下本轮并给出四个固定选项；确认后记入 `bindings.json`，之后不再打扰 |
| **章节拆分工具** | 一个项目里混装的多个独立项目，可按 `##` 章节搬进各自项目的文档，原处留下幂等指针（`scripts/split-project.mjs`，默认 dry-run） |
| **项目库清理** | 给总览项目打 `overview` 标记、移除没有 `project.json` 的残目录；删除前整目录备份到 `.backups/removed-projects/`（`scripts/cleanup-projects.mjs`，默认 dry-run） |
| **自检工具** | 隐私扫描器（15 类）、完整性校验器（防批量编辑损坏）、29 套回归测试 |

## 安装

```js
// 通过插件管理器，指向本地目录或包名
plugin_manager({ action: "install_bundle", target: "C:\\path\\to\\dsh-project-docs" })
```

安装后重启 Harness。配置在 DSH profile 的 `cordis.patch.yml`：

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
    projectBinding: true   # 首次写操作前确认项目归属；false 关闭
    subagentTeam: true     # 子 agent 预算提示（默认开，上限 4；只提醒，不创建/销毁）
longCommandGuard: true # 长命令前台阻塞打回；false 关闭
repeatReadGuard: true  # 同一文件没变过就别再读一遍；false 关闭
compilerFirstGuard: true # 报错后不许逐字读代码；false 关闭
```

完整配置项见 [配置](#配置)。卸载用插件管理器的 `remove_bundle`。

## 快速上手

**对人类**：装好后侧边栏出现「项目文档」图标，点开是整页面板。左侧项目列表，右侧按文档类别分页。

**对 Agent**：新会话会自动获得两个工具与一段纪律提示——

- `project_docs`（读）：`list_projects` / `list_docs` / `read_doc` / `search_docs` / `list_messages` / `find_tools` / `list_claims`
- `project_docs_write`（写）：`write_doc` / `append_doc` / `post_message` / `register_tool` / `create_project` / `bind_project` / `claim_work` / `release_claim` / `verify_deliverable` / `trace_report` / `bundle_check`
- `kb`（统一信息库）：`status` / `list` / `get` / `history` / `view` / `create_resource` / `record_change` / `audit` / `gate` / `refresh_views`

## 数据布局

```
<storeDir>/
  projects/<id>/project.json            项目元信息
  projects/<id>/docs/project/*.md       项目文档（是什么 / 入口 / 现状）
  projects/<id>/docs/collab/*.md        合作文档（红线 / 占用 / 不要回退的修复）
  projects/<id>/docs/credential/*.md    凭证区（按需读取，不进常规阅读流）
  projects/<id>/archive/                已归档（不展示，可恢复）
  projects/<id>/board/{human,agent}/    留言板（每贴一个不可变文件）
  projects/<id>/tools/*.json            公共工具库登记
  projects/<id>/claims/                 活跃认领（带过期租约）
  kb/                                   统一信息库（见下）
```

两个防覆写机制：

1. **留言板 append-only** —— 每条留言是独立不可变 JSON 文件，并发发帖不会互相覆盖。
2. **文档 compare-and-set** —— 覆盖已有文档必须携带 `read_doc` 返回的 `base_hash`，不匹配则拒绝并回传当前内容。

## 统一信息库

项目文档按项目分开，但**共享资源只有一个**：同一台 VPS、同一批端口、同一块盘被多个项目同时依赖。各自记在各处，就会出现「A 把缓存设成 40G，B 划走 5GB，最后只剩 35G，而下一个 Agent 按 40G 去规划」。

`kb/` 是给这类资源的唯一真相源：

```
kb/
  RESOURCES.json                     当前值与索引
  rev/<key>/<rev>-<hash>.json        不可变修订（一次改动一个文件）
  changes/<time>-<key>-<rev>.json    变更流水（append-only）
  CHANGELOG.md                       自动生成，勿手改
  views/<projectId>.json             每个项目的消费视图
  LOCK.json                          跨进程写锁
```

四条强制约束：

1. **改动必须留痕** —— `record_change` 要求 `author` + `reason`（≥8 字）+ `projects`，缺一则拒绝；旧值原样存档。
2. **只追加** —— 修订文件用 `O_EXCL` 创建，同一修订号不可能写两份；`expect_revision` 不符则回传当前值并拒绝。
3. **阶段更新强制** —— 每完成一个阶段要 `audit` 登记核对，否则 `gate` 拒绝。别人在你之后改了值，你之前的核对自动失效。
4. **消费关系只增不减** —— B 划走 5GB 后，即使 C 后来写自己的配额，B 仍在依赖列表里。

冲突不自行裁定：两个项目文档说法不一致时，以「待人工裁定」入库并写明各方原话，由人拍板。

## 子 agent 预算

多 Agent 协作最贵的浪费不是算力，而是「同一个会话不停新开子 agent，谁也不复用，事后没人能说清哪个结论出自哪一路」。插件把这件事变成可见的：

- 每次组装系统提示时统计**同一 cwd** 下存活的子 agent（会话 header 里只有 `origin: "subagent"`，没有父指针，所以只能按工作目录归组 —— 同一目录下的多个主会话共享一份预算）。
- 用量临近上限时列出可复用的子 agent id，建议直接 `send_message` 复用；达到上限则明确写「禁止再新开」。
- 关闭方式：`subagentTeam: false`；调整上限：`subagentTeam: { limit: 6 }`（夹在 1–32）。

**做不到的事要说清楚**：DSH 的 `AgentRegistry` 只把 `detach` 闭包交给创建者，没有 `dispose(id)` / `kill(id)` 之类的公共 API，第三方插件无法按 id 销毁已存在的子 agent。所以这里做的是「让数量可见、让复用更便宜」，不是「替你强杀」。

## 文档树视图

两种入口，看的是同一批文件：

- **「文档」页内的切换按钮**（主要入口）：左栏头部有 `列表 / 卡片 / 按天` 三个按钮，就地换浏览方式，写入仍在这个页面完成。
- **独立的「文档树」标签页**（第二入口）：可折叠文件夹 + 搜索 + 右侧只读预览，适合文档多时通览。

原「文档」页的列表形态默认不变，因此老习惯不受影响。三种看法：

- **列表 / 文件夹**：按 项目文档 / 合作文档 / 凭证 分组，可折叠，带每份文档的更新时间
- **卡片**：网格卡片，扫一眼看全部标题
- **按天**：按更新日期倒序分组，回答「最近谁动过什么」

搜索框按标题与文件名即时过滤；右侧只读预览用同一套 Markdown 渲染，修改仍回到「文档」页（避免两套编辑器改乱同一份文件）。

## 项目列表三种看法

左侧那条项目竖列在项目变多以后会变成一长条「一列排下来」，找东西全靠滚。现在按项目 `root` 的**父目录**自动归组，并给三种看法（项目栏头部切换）：

- **文件夹**（默认）：同一个父目录下的项目收进一组，组头显示目录名与项目数量，点一下折叠；`root` 只有盘符或为空的项目归到「未归类」，永远排最后
- **列表**：原来的平铺顺序，按标题排
- **最近**：按人类留言 / Agent 留言里较晚的那条倒序，回答「我这几天动过哪几个项目」

组名取父目录最后一段，路径本身靠悬停查看。项目栏还可以整体收起（面板头部「收起项目栏」按钮），收起后横向空间全给正文 —— 这是针对「面板太挤」的改法：不再用两个固定宽度的列常驻占位，而是把左边那列变成可折叠、可关闭。

> 归组只看目录结构，不看业务关系。跨目录的强关联（比如一个前端和一个后端分在两个盘）目前不会自动合并，需要的话手动把项目 `root` 指到同一父目录下。

面板头部还有一个构建号（`c-YYYYMMDD-N`）。它存在的唯一目的是排障：磁盘上的代码是新的，不等于窗口里跑的是新的，构建号能把这件事变成可查证的事实。

## 改完没生效？先分清两半

这个插件有两半，加载时机完全不同，**这正是「改了个寂寞」的根源**：

| 半边 | 文件 | 什么时候加载 | 改完怎么生效 |
| --- | --- | --- | --- |
| Client 半 | `lib/client.js`（界面、项目栏、文档视图） | 每次界面刷新 | 刷新页面 |
| Host 半 | `lib/index.js` 及其 Host 侧模块（工具、门禁、系统提示） | DSH **进程启动时一次** | 重启 DSH |

所以会出现「界面里明明变了、门禁其实还是旧的」：2026-11-30 就是这样发现「项目归属确认」上线两天一次都没运行过 —— 进程是 11-28 20:20 启动的，门禁代码是 11-28 21:09 之后才写进文件的。

现在两半都带构建号，任何会话都能当场对照：

```text
project_docs → { "action": "status" }
```

返回 `host_build`、`host_banner`（含 pid 与进程启动时间）、`features`（生效中的功能开关）、`client_build_last`（最近一次界面刷新上报的构建号）与 `build_match`（`match` / `mismatch` / `unknown`）。系统提示里也会带一行 `**Host 构建：host-build … · pid … · 启动 …**`。

`build_match: mismatch` 的含义很明确：界面已经刷新到新版本，但 Host 半还是旧进程加载的代码 —— 重启 DSH 才会换。改动 Host 半之后，记得同时递增 `lib/build-info.js` 里的 `HOST_BUILD`，否则两个版本的构建号相同，对照就失去意义。

## 项目归属确认（强制问一次）

项目文档按项目分库，而「这次会话属于哪个项目」没法靠路径猜出来：同一个父目录下可能挂着十几个互相独立的项目，猜错就是把工作写进别人的文档。这不是理论风险 —— 本库历史上就出现过十个独立项目被并进同一个「总览」文档，课件项目里混进了短视频制作与电子书调研的整段记录。

所以第一次写操作（改代码、写文档）之前，插件会**拦下来**，要求先问人类，并按固定顺序给四个选项：

1. 模型推断的最佳可能（**推荐**）—— 当前目录的**最长 root 匹配**
2. 次要可能 —— 同范围的另一个候选
3. **不建文档，直接回答** —— 这类问题用不着单独建档；选中后本次会话的所有项目门禁（文档门禁、认领门禁）都关闭
4. **自己填** —— 让人类直接给项目 id、标题或路径

拿到答案后记一次就够：

```
project_docs_write → action: "bind_project", project: "<项目 id>"   # 或 "none" 表示不建文档
```

`bind_project` 把答案写进 `<store>/.dsh-docs/bindings.json`（按 agent 记录，含 cwd 与时间戳），之后本会话不再被问。判定规则：

- **唯一匹配也照样问一次**：目录落在一个非总览项目里只是路径推断，不等于人类说过「就是它」；实测放过这一步时，agent 挑了不相干的项目，还在它上面又建了一个新项目
- **空库时给「新建项目」这条出路**：全新机器上一个项目都没有时，问题里会多出「新建项目」这一项；`create_project` 永远不被这道门禁拦（引导路径不能拦自己），建完自动绑定本会话并把新项目立刻写进缓存，不用重启 DSH
- 落在「总览」项目里（它的 root 是别的项目的父目录）或同时落进多个项目 → 发问，选项取它下面的具体项目
- 什么都没匹配上 → 用最近留言最多的几个项目当选项
- 已登记的项目后来被删了 → 退回发问，不静默放行
- 子 agent、没有 cwd 的会话不打扰

绑定之后还有两道校验，防止「绑了 A 却往 B 里写」：

- **写入目标校验**：`project_docs_write` 的 `project` 与会话绑定不一致 → 拦下（先 `bind_project` 切过去，或把目标改回绑定项目）。不带 `project` 的动作不拦
- **新建项目不许踩在旧项目上**：`create_project` 的 `root` 与任何具体项目相同、在其内部、或包住它 → 拒绝（`root_overlap`）；「总览」项目之下建独立项目是正常情况，不算撞车
- 建项目成功后会**自动把本会话绑定到新项目**（建项目本身就是人类确认归属的答案）

关闭这个门禁：`projectBinding: false`。

## 长命令不要占前台

预计会跑超过 30 秒的命令（装依赖、构建、跑整套测试、克隆仓库、容器、批量复制、转码）应当带 `run_in_background: true` 发出去，再用 `job_output` 取结果；确知是秒级的命令也建议带 `timeoutMs: 30000` 兜底——`pwsh` / `bash` 的超时到点会把命令**移入后台 job**，不会杀掉进程。

前台被一条长命令占住的那段时间里，人类无法插话提问，只能强制终止任务。插件在这里能做两件事：把这条写进纪律，以及在调用发出前对明显的前台长命令打回一次（`longCommandGuard`，同一会话只拦一次、重发即放行，避免误伤造成死锁）。

**做不到的部分要说清**：DSH 的工具批量执行器每个 scope 只允许注册一个，原生执行器已经占位（`ctx.tools.setExecutor` 在 `dsh-tools/lib/index.js:600` 抛 `Only one tool executor may be registered in each scope`），插件没法在它外面套一层计时器、到 30 秒自动把调用切到后台。真正的「到点自动转后台」属于 DSH 核心改动，不在插件能力范围内。

### 和超时纪律的分工

两条纪律各管一端，不要混为一谈：

| 纪律 | 管什么 | 判据 | 违规时的打回 |
| --- | --- | --- | --- |
| 超时纪律（`timeoutPolicy`） | **效率最优** | 一次调用的 `timeoutMs` 超过 120 秒 | 打回一次，要求先想并发 / 更省的做法，实在要等就压到秒级或转后台 |
| 长命令纪律（`longCommandGuard`） | **前台可用** | 预计跑超过 30 秒的命令没带后台参数 | 打回一次，要求补 `run_in_background: true` 或 `timeoutMs: 30000` |

- 超时纪律负责「别用分钟级超时把等待硬扛过去」；长命令纪律负责「别让一条命令占住整个回合，人类随时能插话」。两条的第 3 条建议都指向同一个动作：**转后台**。
- 后台化不等于可以随便等：转后台之后应当继续推进别的步骤，最后再回来取结果。

## 报错先看编译器

模型的一种典型浪费：命令跑出 `SyntaxError` 之后，不去看报错给的行号，而是把整个文件逐字读一遍找少写的括号和失效的注释。人类一眼能看出这条路不通——编译器已经给出位置了。

插件在 `tools/result` 上观察执行类工具的输出，发现语法错误就记一笔，然后拦两类动作：

| 触发 | 拦什么 | 给什么 |
|---|---|---|
| 刚报过语法错误 | 下一次 `read` 一个代码文件 | 该文件对应的检查命令（`node --check` / `npx tsc --noEmit` / `python -m py_compile` / `bash -n` …） |
| 同一文件在没跑任何命令的情况下被读到第 3 次 | 这次 `read` | 检查命令 + `grep` 定位提示 |

两类各有 **5 次**预算（`compilerFirstBlocks`），用完自动放行——门禁是用来打断坏习惯的，不是把人锁死。跑过检查命令（`node --check`、`py_compile`、`tsc`、`eslint`、`bash -n` 等）就立刻恢复。

配置：

```yaml
compilerFirstGuard: true   # 报错后不许逐字读代码；false 关闭
compilerFirstBlocks: 5     # 两类拦截各自的预算
```

只对代码文件生效（js/mjs/cjs/ts/tsx/py/json/sh/ps1/go/rs/html/css/yaml…），读 Markdown、日志、配置说明不受影响；`TypeError`、断言失败、测试全绿这类不是语法错误的输出不会触发。

## 重复读取没有信息量

同一份文件、内容没变、中间没有任何写操作——再读一次拿到的字节和上一次完全相同。这是最便宜就能拦住的浪费，而且它不需要等到报错才发生。

插件在 `tools/result` 上记录每次读取的内容摘要（FNV-1a 32 位），因此判断依据不是「文件路径相同」，而是**路径相同且内容摘要也相同**：

| 情况 | 处理 |
|---|---|
| 同一文件、内容摘要没变、中间没有写操作 | 第二次读就打回，提示用 `grep` 定位，或看 mtime |
| 中间发生过 `write` / `edit` / 任何命令 | 记下的摘要作废，放行（内容可能已经变了） |
| 读的是没读过的文件 | 不拦 |

预算是 **5 次**（`repeatReadBlocks`），用完自动放行。

```yaml
repeatReadGuard: true   # 同一文件没变过就别再读一遍；false 关闭
repeatReadBlocks: 5     # 拦截预算
```

## 工具台账：先度量再优化

「减少工具调用」听起来正确，但没有数字就不知道浪费在哪：是调用次数多，还是单次返回字节多，还是重复读占大头。插件在进程内记一份台账，用 `project_docs` 的 `tool_stats` 读出来：

```
project_docs → { "action": "tool_stats" }
```

返回按调用次数降序的行（工具名、调用数、返回字节、重复次数、占调用比例），以及一行摘要。摘要同时挂在 `status` 的 `tool_stats` 字段里，改完代码看不出效果时顺手就能对一眼。

- 台账是**进程级**的：重启 DSH 归零，不落盘（避免把观测数据写进项目库）。
- 它只观察、从不拦截；重复读取被拦下的那一次单独计为「重复」，不算一次真实执行。
- 目前只能回答「谁占大头」，不能回答「这几次调用是不是无信息量」——那需要读模型意图，插件没有这个能力。

## 模型指纹（知道这段上下文是谁写的）

同一个会话里换模型是常态（贵的模型做审查、便宜的做批量修改），但**新模型会把上一个模型的审美当成既定事实继续放大**。指纹解决这个问题：

- 每轮系统提示尾部一行 `模型指纹：mf-xxxxxx（provider/model）`，同一模型永远同一串；
- 换模型时多一段更换提示：**客观事实可以继承**（路径、命令输出、测试结果、版本号），**主观判断不要默认沿用**（审美、风格、取舍理由、审查结论）；
- 变更写进台账 `<数据目录>/.model-ledger.jsonl`，一行一个 JSON，只在指纹变化时追加；
- `project_docs → status` 的 `model_fingerprint` 能看到当前这枚指纹；
- 关闭：`modelFingerprint: false`。

指纹 **放在系统提示尾部**，不是因为不重要，而是因为那一小段本来就每轮在变（会话身份、未读消息数）——放这里不会额外冲掉前缀缓存；反过来，如果把随时间变化的东西塞进提示开头，每次组装都会让缓存全失效。

## 编程纪律

插件通过 `ctx.systemPrompt.section()` 给每个会话注入纪律段落，并通过 `tools.guard()` 与回合边界事件强制执行。要点：

- **动手前先读文档** —— 没读 `PROJECT.md` / `COLLAB.md` 就写文件会被拒
- **不要问文档里已有的东西** —— 询问已写明的背景，或开场断言项目事实，会被 steer 打回一次
- **并行先认领** —— 用 `claim_work` 登记「谁 / 做什么 / 只动哪里」，他人认领期间禁止写入
- **交付要证据** —— 说「已完成」前必须 `verify_deliverable` 登记真实请求 / 物理文件 / 环境一致三维度
  - **但登记不等于成立**：它只核对你贴的证据文字里有没有写全这几类要素，无法判断内容真假。一段措辞漂亮的编造同样能通过。通过只说明记录完整，从不说明交付是真的——汇报时请自己说明证据是自陈的。
- **同一个坑不许撞两次** —— 同种失败连续 2 次触发断路器，须用 `trace_report` 提交消费端调用栈才解锁
- **等待不是推进** —— 超时参数过大会被拒；命令内前台 `sleep` 超过 5 秒会被拒
- **长命令不要占前台** —— 预计超 30 秒的命令带 `run_in_background`，否则被打回一次；超时纪律管效率，这条管前台可用
- **按规模决定计划** —— ≤5 分钟直接做、5–20 分钟先展示计划、>20 分钟等批准
- **提问要好答** —— 必须带选项，一次 1–3 个，推荐项在前

完整纪律见 [DISCIPLINE.md](docs/DISCIPLINE.md)。

## 行为门禁（0.5.0）

前面几条管的是「工具怎么用」；这一组管的是「这一轮到底有没有往前推进」。全部默认开启，
总开关 `behaviourGuards: false` 一次全关，也可以按单项关（例如 `numberLedger: false`）。

| 门禁 | 配置键 | 抓什么 | 出手方式 |
| --- | --- | --- | --- |
| 无进展预算 | `progressBudget` | 连续改代码/跑命令都没有新进展、测试一直红 | 拦下一次工具调用，要求先写「试了什么→报错原文→共同假设」再重试；预算用尽后放行，避免锁死 |
| 复盘假设去重 | `traceHypothesis` | 同一句复盘换汤不换药地重复提交 | 拒绝这次复盘，逼出真正的新假设 |
| 重启/补丁预算 | `attemptBudget` | 同一个服务连续重启多次没跑过验证；同一个文件连改 3 次 | 拦下这一次 `pwsh`/`edit` 调用，给出「先看日志 / 先跑验证」的路 |
| 等待纪律 | `waitPolicy` | `job_output({wait:true, timeout_ms:180000})` 这种把等待写进参数 | 单次阻塞 >30 秒拦一次；同一 job 轮询 >5 次拦一次 |
| 窗口状态 | `windowStatePolicy` | 用 `SW_MAXIMIZE` / `window.maximize()` 去「截图对一下」 | 拦 shell 调用；只在一轮里做「最小化→最大化」往返时提醒改成固定窗口尺寸 |
| schema 契约 | `contractFirst` | 先探到表结构，之后写的列名不在账本里 | 拦写入，报出「账本里没有这个列」 |
| 交付物完整性 | `deliverableContract` / `deliverableMinFiles` | 说要交付，但只写了一个文件（默认要求 ≥5） | 拦住「写文档说做完了」这一步（在助手文本侧提醒） |
| 数字账本 | `numberLedger` | 文档里写「3 个模块 / 12 条测试」，和这一轮真实跑出来的数对不上 | 写文档（`write_doc`/`append_doc`）时拦，报出哪几个数字对不上，并要求在文档里改对 |
| 机器取证 | `evidenceObserver` | `verify_deliverable` 只贴文字、没人真正看过文件/接口 | 给了 `checks` 就由插件自己 stat / md5 / 发 HTTP，维度没观测到就拒绝登记 |

**机器取证（checks）长这样**：`verify_deliverable` 多了一个可选参数 `checks`：

```json
{
  "action": "verify_deliverable",
  "project": "my-project",
  "evidence": "……（原来那段文字证据，仍需写在 evidence 里）",
  "checks": [
    { "kind": "file", "path": "dist/app.js", "dimension": "file" },
    { "kind": "same", "path": "dist/app.js", "path_b": "\\\\server\\www\\app.js", "dimension": "env" },
    { "kind": "http", "url": "http://127.0.0.1:5993/", "expect": "200", "dimension": "request" }
  ]
}
```

`file` 检查存在且字节数 >0；`same` 比对两处 md5 是否相等；`http` 看状态码是否 2xx/3xx 或等于 `expect`。
请求根本不通时，写 `"expect": "unreachable"` 才算如实观测——**插件不奖励猜**。

## 结论优先（0.5.1）

门禁在**上一轮结束时**判定，但人只看得到最后一条回复。若把「先处理门禁」写在**下一轮开头**，人看到的第
一条就是「又没通过」的回执，得往上翻才知道上一轮到底做成了什么——这是 0.5.0 的真实体验问题。

0.5.1 反过来：门禁回执**不回怼**，而是记账，在**下一轮回复的最前面**用一行总结带出，然后紧接结论。

- 打回你的那一条（`[未通过·…]`），会被记进会话账本（最多 5 条），在**下一轮回答的开头**一行列出：
  `**门禁回执（上一轮没通过，先处理再继续）** — ① … ② …`
- 于是人先看到「上一轮哪里没过」，下一行就是你这一轮真正的结论；不必翻旧消息。
- 总开关 `conclusionFirst: false` 关掉；`silentGates: false` 也关（这两者是同一件事的别名）。
- 数字账本（`numberLedger`）随之**从助手文本侧移到写文档侧**：人看回复时不会被「数字不一致」打断，
  但在把数字写进 PROJECT.md / COLLAB.md 时才核对，避免把估值当成实测写进长期文档。

## 无进展时怎么解锁：retro_report（0.5.2）

「无进展预算」在同一个窗口里连续调用都没有推进、坏动作累计到阈值时，会判定这一轮空转，要求模型交一份复盘才继续。
0.5.0 / 0.5.1 的缺陷是：要求交复盘，却**没有任何入口能交**——`acceptRetro` 只被测试引用，写工具的参数枚举里也没有
对应 action，于是任何模型一旦被判空转就再也解不开（实测事故，2026-12-08）。

0.5.2 补上出口，它本身是一条写工具调用：

- action: `retro_report`（`project_docs_write` 的第 12 个 action），三段式必须分开写，写成一句话不算：
  - `attempts`（≥12 字）：你试过什么、结果如何；
  - `hypothesis`（≥8 字）：你认为失败的原因；
  - `next_approach`（≥12 字）：下一步**换了什么做法**。
- 缺哪一段就点名哪一段；`next_approach` 与上一次复盘字面相同会被拒（等于没换招）。
- 三次复盘之后不再自助解锁，改为「交回人类」——低智力模型最容易在这里无限空转。
- 它不写任何文档、不改任何项目，所以**不需要先绑定项目**，否则又被关进没有出口的房间。

两处连带修正：

- **推进的判据改成读白名单**。原先只把 `write/edit/multi_edit/apply_patch` 算推进，代码型宿主把改动包在
  `run_code` 里跑，窗口里的 progress 恒为 0，10 次调用后必然误判空转；现在名单外一切成功调用按推进算。
- 输出里出现失败用例时记「中性」而不是「推进」：跑一次没过的测试不能拿来当进展。

## 0.5.1 的 write_doc 回归（0.5.2 已修）

0.5.1 把每 agent 的行为状态表 `behaviourStates` 声明在门禁代码块内部，而工具对象在 1443 行就构造好了，
闭包取不到 `behaviourStateOf` → **任何 `write_doc` / `append_doc` 调用都会抛 `behaviourStateOf is not defined`**。
0.5.1 的测试没有走写文档这条路径，所以 668 条断言全绿也没拦住。0.5.2 把状态表提到 `apply` 作用域，
并给 `retro_report` 补了挂载测试。

## 对齐边界与脚本配给（0.7.0）

这一版加两条门禁，都只读工具参数、纯机器可判；默认开启，`behaviourGuards: false` 一并关掉。

### grill：没对齐边界就不写产品代码

参考 grill-with-docs 的做法：动手前持续追问，一次一个问题并附推荐答案；能自己查的事实自己查，只问「需要人类决定」的事。插件把这件事固化成一个门：

- 会话里第一次写产品代码（`write`/`edit`/`multi_edit`/`apply_patch`）之前，必须先问 1–3 个带推荐选项的问题（**目标** / **明确不做** / **验收**），答案落成项目文档 `SCOPE.md`（`write_doc`，项目类别）；
- 没有契约就写代码 → 那次调用被拦，拦截文案直接给出问题清单与 `SCOPE.md` 的四个小节；
- 契约已覆盖本轮时，用 `append_doc` 追加一行「本轮确认：…」即可，不重问；
- 写文档本身不受这条门禁约束（否则「先写契约才能写代码」就是自锁）；子 agent 视为已对齐；
- 开关 `grillGate: false`。

### 脚本配给：不为每个常量各写一份

事故原型：只为改生成数量，写了 `gen-100.mjs` + `gen-200.mjs`，内容只差一个常量。

- 源码规范化（去整行注释、数字字面量→`<n>`）后与本次会话已写脚本比行级 shingle 相似度，≥ **0.85** 视为复制 → 拦，并指出差异点（如 `100 → 200`）；
- 同一会话新建的第 **3** 个脚本 → 拦；
- 例外：脚本首行写 `no-param-merge: <理由>` 一次性放行；
- `lib/`、`src/`、`test/` 目录里的 `.js/.ts` 算产品代码、不算一次性脚本；
- 开关 `scriptRationGuard: false`。

替代做法永远优先：一个脚本、数量做参数（`gen(n)` / `--count n`），或一个配置数组循环所有取值。

## 版本与更新

侧边栏标题右侧有一个版本徽章。点它检查是否有新版本；有新版本时徽章变橙，并出现「拉取新版」按钮。

- `GET /project-docs/api/version` 返回本地版本、远端版本、是否落后、当前 git HEAD。
- `POST /project-docs/api/update`（必须 `confirm: true`）执行 `git fetch --depth 1` + `git merge --ff-only`。工作区有未提交改动时直接拒绝（`dirty_worktree`）——那可能正是别人没来得及提交的修复；无法快进时也拒绝，**永不 force**。
- 拉取成功后需要重启 DSH：插件在会话启动时加载，磁盘上的新代码不会进到正在运行的进程里。

远端版本走 `raw.githubusercontent.com` 上的 `package.json`。若 `fetch` 因证书链失败（Node 只信任自己打包的根证书，不读系统证书库；装过 HTTPS 审计代理的机器上必然如此），会自动回退到一次系统 `curl --ssl-no-revoke` 请求——用系统的信任链再校验一遍，而不是关掉校验。返回结果里的 `via` 字段说明这次是 `fetch` 还是 `curl` 拿到的。

## 自检工具

```bash
npm test                  # 29 套测试，525 项
npm run privacy           # 隐私扫描器
npm run check             # privacy + test（prepublishOnly 也会跑）

node scripts/verify-integrity.mjs snapshot                       # 改前快照
node scripts/verify-integrity.mjs verify --changed "a.js,b.js"   # 改后校验
node scripts/kb-scan.mjs                                         # 跨项目一致性体检
node scripts/cleanup-projects.mjs --store <库目录> --mark-overview workspace --delete <id>   # 项目库清理，默认 dry-run
npm run release                                                  # 发布：默认只打印计划
```

**隐私扫描器**覆盖 15 类：绝对路径、公网 IP、IPv6、host:port、私有域名、仓库 URL、邮箱、手机号、微信/QQ 号、私钥、API 令牌、JWT、SSH 公钥、数据库连接串、明文密码。每类都有正反两向回归测试——加白名单导致漏报会让测试失败，而不是依赖人工复查。

**完整性校验器**针对批量编辑损坏：记录改前快照，改后检查「未声明改动 + 语法损坏」并指出行号。

### 发布

`npm run release` 把「推 main → 推 tag → 建 GitHub Release → 回读核对」固化成四步，默认 **dry-run**，只打印计划；加 `--yes` 才真跑。令牌**不接命令行参数**（免得进 shell 历史），按两级顺序读：

1. 环境变量 `GITHUB_TOKEN`（当前进程内存，最干净，但换一次就要改环境）；
2. 令牌文件 `<DSH_HOME>/secrets/github.token`（默认 `%USERPROFILE%\.dsh\secrets\github.token`）——**推荐**：换密钥只要改这个文件，密钥不进对话、也不进上下文，脚本只读不打印。

需要 fine-grained PAT 的 Contents: Read and write。

三道前置闸门按顺序拦：没有 `--yes` 拒绝；没有令牌拒绝（不静默退化成匿名推送）；工作区脏拒绝；远端已有同名 tag 拒绝覆盖。任一步失败立即停止，不会带着半个发布继续往下走。输出里所有令牌都过 `redact`，有专门用例断言结果中不含原文。

**curl 一律带 `--fail-with-body`**：`curl -s` 在 HTTP 404/500 时退出码仍是 0，只看退出码会把失败读成成功。建 Release 还要求响应里有数字 `id`，回读要求响应里有字符串 `html_url`——接口返回 201 不等于发布成功，必须读回来核对。

Release 正文用 `fs.readFileSync` 读 Markdown 后拼 JSON，**不要用 PowerShell `Get-Content -Raw` + `ConvertTo-Json`**：那会把 Markdown 包成带 `PSPath`/`PSProvider` 的对象，GitHub 直接返回 422 `For 'properties/body', {...} is not a string`，顺带把中文按 GBK 读成乱码。`buildReleasePayload` 现在对非字符串 body 当场报错。

## 配置

| 字段 | 默认 | 说明 |
| --- | --- | --- |
| `storeDir` | 空（回退 `<DSH_HOME>/project-docs`） | 文档库根目录 |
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
| `subagentTeam` | `true` | 子 agent 预算提示；`false` 关闭，`{ enabled, limit }` 调整（limit 默认 4，夹在 1–32） |
| `projectBinding` | `true` | 首次写操作前强制确认项目归属；`false` 关闭 |
| `longCommandGuard` | `true` | 预计超过 30 秒的前台命令被打回一次，要求改带 `run_in_background` 或 `timeoutMs: 30000`；`false` 关闭 |
| `longCommandPatterns` | 内置清单 | 覆盖长命令匹配模式（字符串或正则数组），用于补漏或减误伤 |
| `repeatReadGuard` | `true` | 同一文件内容没变又被要求重读时打回；`false` 关闭 |
| `repeatReadBlocks` | `5` | 重复读取拦截的预算 |
| `compilerFirstGuard` | `true` | 报错后拦「逐字读代码」与「同一文件反复重读」，每次最多 5 次；`false` 关闭 |
| `compilerFirstBlocks` | `5` | 两类拦截各自的预算，用完自动放行 |
| `behaviourGuards` | `true` | 行为门禁总开关（0.5.0 起）；`false` 一次关掉下面十一项（0.7.0 起含 grill / 脚本配给） |
| `progressBudget` | `true` | 无进展检测：连续多次工具调用没有新信息时，要求先写出「假设 + 下一步换法」的复盘 |
| `traceHypothesis` | `true` | 复盘去重：同一假设重复提交会被打回，逼着换假设 |
| `attemptBudget` | `true` | 重启/打补丁预算：同一文件反复改、无验证反复重启会被升级为「换机制」要求 |
| `waitPolicy` | `true` | 等待纪律：前台长等、对同一 job 反复轮询时打回 |
| `windowStatePolicy` | `true` | 改了界面/窗口状态却没说明时提醒 |
| `evidenceObserver` | `true` | 自动观察三类证据（请求 / 文件 / 环境），替代「凭自述登记」 |
| `contractFirst` | `true` | schema 契约：先探明表结构再写 SQL，写入列名对不上时打回 |
| `deliverableContract` | `true` | 交付物完整性：声明交付却少于 `minFiles` 个文件时打回 |
| `deliverableMinFiles` | `5` | 交付物最少文件数 |
| `numberLedger` | `true` | 数字账本：文档里的数字与账本不一致时打回 |
| `grillGate` | `true` | 0.7.0 起：没和人类把本轮目标/边界/验收写成 `SCOPE.md` 之前，拒绝写产品代码；初始提问 1–3 个带推荐选项；`false` 关闭 |
| `scriptRationGuard` | `true` | 0.7.0 起：只差常量的复制脚本（相似度 ≥0.85）与同会话第 3 个脚本会被拦；`no-param-merge:` 可声明例外；`false` 关闭 |

## 目录

```
package.json           入口 main 指向 lib/index.js
cordis.patch.yml       插件清单（bundle 声明、侧边栏 slot）
lib/
  index.js             Host 半：路由、工具注册、各类门禁（最大的一块）
  store.js             文档库存储层（纯 Node，无 Cordis 依赖）
  kb.js                统一信息库（版本控制 / 留痕 / 门禁）
  client.js            侧边栏面板（浏览器半）
  self-update.js       版本检查与 fast-forward 拉取
  session-bus.js       跨会话消息选择规则
  handoff-brief.js     接手摘要
  doc-need.js          「没读文档就问/断言」识别
  estimate-policy.js   按规模决定计划
  sleep-policy.js      长暂停拒绝
  ask-policy.js        提问形状检查
  timeout-policy.js    超时判定
  evidence-policy.js   交付证据三维度
  link-policy.js       部署链路检测、失败指纹、只读命令判定
  circuit-breaker.js   失败指纹与跳闸
  skill-gate.js        验证次数上限 / 不许削弱测试 / 跨文件先给计划
  workflow.js          开发工作流与计划门禁
  bundle-integrity.js  打包完整性
  claims-guard.js      认领归属判定
scripts/               自检与发布脚本（隐私扫描 / 完整性 / 一致性体检 / 冒烟 / release）
test/                  29 套测试，525 项
docs/                  实现记录与详细纪律
```

## 许可

[MIT](LICENSE)

---

实现细节、逐项实测记录与历史事故分析见 [docs/IMPLEMENTATION.md](docs/IMPLEMENTATION.md)。
