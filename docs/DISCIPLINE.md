# 编程纪律（DSH 项目文档）

**适用**：本 harness 里所有项目、所有 Agent、所有会话。目标是让「接手 → 开工 → 收尾」可复现，减少多 Agent 互相覆写与重复劳动。
**强制入口**：每个会话的系统提示里都有一段「项目文档纪律」；本页是完整版，冲突时以本页为准。
**版本**：v3.1（2026-12-09）。修订流程见文末「自我完善」。

## 0. 一条铁律

**先读后写，先认领后动手，收尾必留痕。** 任何跳过这三步的改动都视为违规。

### 0.1 机制保障（自动执行）

- **系统提示注入**：每个会话都带一段「项目文档纪律」摘要（约 300 token），新 Agent 不需要被提醒。
- **首次工具调用守卫**：每个 Agent 在新会话里**第一次调用任意工具时会被拦截一次**（默认 `disciplineGuardMode: early`；设 `write` 则退回只拦 `write`/`edit`），返回「先调用 project_docs」的提示；拦截只发生一次，不会卡住流程。守卫状态持久化在 `storeDir/.discipline-guard.json`，插件重载不丢；会话历史里已调过 `project_docs` 的不再拦；`origin: 'subagent'` 的子代理放行；插件注册前已存在的会话不受影响。
- **关闭方式**：插件 config 设 `disciplinePrompt: false`（关提示）或 `disciplineGuard: false`（关守卫），不推荐同时关。
- **无认领禁写守卫**（`claimGuard`，默认开启）：本会话的写操作（`write` / `edit` / `ops_bash` / `pwsh` 等）会按 `cwd` 与参数里的路径定位所属项目；若项目**已有他人活跃认领**而本会话没有，直接拒绝并列出对方 `agent → scope`；若项目**没人认领**，第一次写操作提示一次再放行。子代理放行（由父代理认领），认领过期即失效。可用 `claimGuard: false` 关闭。
- **超时守卫**（`timeoutGuard`，默认开启）：调用里如果自带超过 `timeoutWarnAboveSeconds`（默认 120 秒）的超时参数（`timeoutMs` / `timeout` / `timeout_seconds` / `waitMs` 等），**第一次会被直接拒绝**并给出「先并发 / 再换更快的做法 / 最后才等」的决策顺序；同一 Agent 只拦一次，重发即放行。慢调用（默认 > 20 秒，`slowCallWarnSeconds`）结束后，运行时上下文会出现 `**效率监督：上一次调用花了 N 分钟**` 的提醒，持续 10 分钟。
- 这几层是「提醒 + 一次强制 + 认领门禁 + 超时门禁」，不是无限阻挠；纪律本身仍靠本页与留言板维护。

### 0.2 思考收束（每段思考下方的加粗「下一步」）

- **每段思考结束、发起工具调用之前，先在可见文本第一行写一句加粗短句**：`**下一步：<≤20 字>**`；必要时在后面紧跟一句依据。
- 位置固定为**思维链正下方**（模型可见文本位于 reasoning 块之后），人和后续 Agent 不用读完整思维链就知道正在干什么。
- **一次思考只推进一步**（3–5 个要点以内），不要一次推演整条链路；想不完就先把结论落到「下一步」行，边做边想。
- **批量调用先写「本批」**：同一轮要连发多个工具时，先写一行 `**本批：<目标>**`（例：`**本批：读 3 个文件确认接口**`），说明这一串操作为了什么，再逐条调用；不写「本批」就分批，一批只干一件事。
- 多步任务每一步都写；纯回答、没有工具调用时不必写。
- 这是给人看的进度锚点，不是空话：写清「要做什么 + 为什么」，例如 `**下一步：先跑 store 测试，确认 CAS 未破坏。**`

### 0.3 文档监督（周期性提醒 + 读文档前不许动项目）

**背景**：有个改进 TCP 性能的 Agent 一路上都不知道项目跑在**校园网内网**里——它没读（或读完就忘了）项目文档里的开发背景，只凭「性能经验」直接调参。文档监督把「记得读」变成机制：

- **每个 Agent 的运行时上下文里有一条动态提醒**（作用域 `system-prompt/assemble` waterfall，每次模型请求前重新求值）：
  - 本会话还没碰过文档：`**文档监督：本会话还没查项目文档** — 先 list_projects 定位项目，读 PROJECT.md / COLLAB.md（红线、开发背景，如网络环境是不是校园网内网、限速与端口策略），再动手`；
  - 超过 25 分钟没复查：提醒确认开发背景仍然成立，有新结论用 `write_doc` / `append_doc` 回写；
  - 超过 2 小时：提醒整理文档——过时的进度 / 交接 / 日志按归档规则进 archive，被取代的旧稿删掉，还在做的写进 `WORKLOG.md`。
  - 文档新鲜时该行消失，不占提示词。
- **读文档前不许动项目**（`requireDocsBeforeWrite`，默认开启）：会话第一次对某项目写文件 / 跑命令（`write` / `edit` / `ops_bash` / `pwsh` 等）时，如果没读过该项目的 `PROJECT.md` 或 `COLLAB.md`，**直接拒绝**并提示先去读；读一份即可继续。子代理同样生效（真正动手的常是子代理）。
- 判断「读过」：本会话通过 `project_docs → read_doc` 成功读过（内存记录 + 重载后回看会话历史）；用 `read` 直接打开库文件不算。
- 因此**别把开发背景只写在聊天里**：网络环境、限速 / 端口策略、上游约束这类「不知道就会做错」的事实，必须落在项目文档的 PROJECT.md 或 COLLAB.md 里，否则监督机制没有东西可提醒。
- 可用 config `supervisor: false` / `requireDocsBeforeWrite: false` 关闭。

### 0.4 先查历史，别重复发明轮子（`search_docs`）

**背景**：Agent 反复重提「已经归档 / 已经解决」的旧问题，把上次的结论再推一遍，token 白烧、研发变慢。

- **动手前先查**：在重新分析一个旧 bug / 旧问题、或重写一个疑似已存在的脚本之前，先 `project_docs → search_docs`（关键词，默认含归档文档，可 `project` 过滤）查一遍结论；脚本 / 工具用 `find_tools` 查公共工具库。
- **归档不等于删除**：`archive/` 里的文档仍在库内、仍可检索，只是不进常规阅读流；命中带 `[已归档]` 标记，排在现役文档之后。
- **零命中才从头做**：`search_docs` 命中 0 条会明确说「库里没有现成结论，可以放心从头研究」；这时再从零推理，研究完把结论写回项目文档，让下一个人不用再查一遍。
- 这条同时写进了系统提示纪律和文档监督提醒（本会话没查文档 / 25 分钟未复查时附一句「先 search_docs 查现成结论」）。
- **鼓励查阅而不是重推**：读一份现成文档通常几百 token，重新推一遍是几千到几万；文档里有结论就引用它，不要凭记忆重述。

### 0.5 认领即协作（同项目并行必须互相通报，2026-10-19）

**背景**：有了认领之后，两个 Agent 容易变成「各占一块地、老死不相往来」——各自的进度只在自己的聊天里，谁也不知道对方下一步要动什么，覆盖、重复研究、反向修改照样发生。认领是**协作通道**，不是分界线：

- **claim_work 之后立刻通报**：用 `project_docs_write → post_message`（`to: 对方 agent`，`message_kind: "claim"`）说明你负责哪一块、下一步做什么；不要只在心里划范围。
- **每完成一个里程碑就更新认领**：`claim_work`（`claim_id` + `progress` + `next_step`；只有显式传 `ttl_minutes` 才续租，不传保留剩余租期）写清「已完成到哪、下一步做什么」；`list_claims` / `list_projects` 里对方能直接看到。
- **动手之前看对方进度**：`list_claims` 多于一条 = 有协作对象；对方进度变了先按对方最新状态调整，发现范围冲突先留言协商，**不要直接覆盖**对方正在改的文件。
- **监督者会提醒**：同项目有他人认领时，本会话周期出现 `**协作提醒：项目 X 上你和 Y 同时有认领**`（`supervisorCollabMinutes`，默认 20 分钟一次），附对方 scope / 进度 / 下一步。
- **收工**：`release_claim` + Agent 留言板 handoff；一方先做完也要告诉对方「我这边释放了，范围还给你」，不要默默消失。

### 0.6 效率纪律：不要用超时去等（2026-10-21）

**背景**：Agent 普遍预设「几分钟」级别的操作超时，然后原地等完——搜索几十秒、克隆几分钟、脚本跑到天荒地老。等待期间什么都没做，这是开发速度的主要浪费。

**决策顺序（强制，从上往下判断，不要跳步）**：

1. **能不能并发？** 同一轮里彼此独立的调用一起发（写「**本批**」说明这批在做什么）；大块工作拆给 `subagent` / `workflow` 并行；读多个文件/查多个源时不要一个个来。
2. **有没有更快的等价做法？** 缩小范围（只查需要的目录 / 只取需要的字段）、只取片段（`read` 带 offset/limit、API 分页、`head`）、换镜像或换接口（GitHub 走 `gha.sh`、npm 用镜像）、加 `--depth 1` / `-q` / `--no-pager` / 条件重试、跳过确定性会失败的部分。
3. **确实只能等？** 把超时压到**够用为止**（秒级，例如 30 秒；不要 5 分钟起步）；更长的任务改成后台 job（`run_in_background`）或交给计划任务，然后**继续做别的事**，回来再收结果。

**硬规则**：

- 一个操作如果**大概率要等几分钟**，那它本身就是设计错误——先改做法，再重试；不要靠加长超时让它「稳」。
- 首次请求超过 `timeoutWarnAboveSeconds`（默认 120 秒）的超时会被插件**拒绝一次**；按提示重新规划后重发即可通过。
- 慢调用（默认 > 20 秒）结束后会出现 `**效率监督：上一次调用花了 N 分钟**`，提醒下一步优先并发或换更省的做法。
- 知道会慢的事（大批量下载、全库转码、长轮询）**一开始就按后台任务设计**，并在 `WORKLOG.md` 写清进度与恢复点。
- 不要用「重复轮询」代替等待：先做别的事，再回来查一次；确需轮询就把间隔拉长。

### 0.7 交付纪律：证据链 / 链路三问 / 死循环断路器 / 打包核验（v2.2，2026-11-01）

四条建议全部落成机制，不再是口头要求：

**① 端到端证据链（`proofGate` + `verify_deliverable`，默认开启）**
- 说「已完成 / 已修复 / 已就绪」之前，本轮必须调 `project_docs_write → verify_deliverable`（`summary` + `evidence`）。
- 证据要覆盖三个维度：`request`（客户端视角真实请求：`curl -i` 响应行、ETag、实际字节数）、`file`（物理文件存在与大小：解包后的目录清单，禁止只报 zip 大小）、`env`（部署环境一致性：远端与本机 md5 / 时间戳对照）。缺维度会被拒绝并列出缺哪几维。
- **拦截在回合边界**：模型想用「已完成」收尾而本轮没有登记证据 → 回合不会收尾，模型被 steer 回来补证据或把结论改成「未实测」。证据是按项目记的，旧证据不能给新结论背书（以本轮最后一条用户消息为界）。
- **只对主会话有效（实测限制，2026-11-01）**：子代理在 `turn-stopping` 边界被 steer 后，框架会忽略这次 steer（它的生命周期已结束），最终仍以没证据的原话收尾。所以**子代理的结论要主会话自己核**：看到子代理回报「已完成」，先要求它给出 `curl -i` / 目录清单 / md5 之类的证据，或由主会话自己跑一遍再调 `verify_deliverable`。不要把「子代理说好了」当成交付证据。
- 只读/排查类结论（「找到原因了」）不受限制；写「未实测」也不受限。

**② 链路三问（`linkGuard`，默认开启）**
- 改了部署源（`/var/www`、`dist/`、插件目录、`wwwroot`、`public/`）、打包产物（zip/apk/exe/dll/jar）、或改完要经过缓存层（CDN、`proxy_cache`、Service Worker、ETag）时，**同一次工具结果里会直接附带**一段 `**部署链路提醒：你改动的东西不会自动生效**`，并列出识别到的中间层，要求回答三个问题：谁在消费它 / 消费者去哪里找它 / 中间隔了几道环节。
- 纯本地改动（`src/lib/x.js` 这种）不会触发；同一组中间层 5 分钟内不重复刷屏。

**③ 死循环断路器（`circuitBreaker`，默认开启）**
- 观察两类失败：命令真实报错（`isError`），和用户的负反馈（「还是黑的」「根本没更新」「依然打不开」）。
- 同一失败特征（`failureFingerprint`：去端口/pid/token/哈希/时间的归一化文本）**连续出现 2 次** → 断路器跳闸，进入 **Trace Mode**：所有写操作（`write`/`edit`/`ops_bash`/`pwsh` 等）被拒绝，运行时上下文持续出现 `**死循环断路：同一失败已第 N 次**`。
- 解锁唯一方式：`project_docs_write → trace_report`，`evidence` 里必须带**消费端**「文件:行号」级别的证据（或 access.log / 真实网络包 / 调用栈），只写「我又改了一下代码」不算，会继续被拒。
- 断路器状态按 Agent 持久化在 `storeDir/.breakers/<agent>.json`，重载不丢。

**④ 打包完整性核验（`bundle_check`）**
- 打 zip / 整合包 / 分发目录之后，调 `project_docs_write → bundle_check`（`source_tree` + `archive_tree` 两份清单，`ls -l` 与 `find` 两种格式都能解析，`required_categories` 可点名必含目录）。
- 返回逐条差异：缺哪些文件、哪些分类整块为空、源目录 vs 包内条目数。**文件数一致不等于内容完整**——整块目录漏掉（`assets/`、`kubejs/`）是最常见的失败，报告会把「分类为空」单独列在最前面。
- `.git/`、`node_modules/`、`__pycache__/` 等自动忽略，不用手工过滤。

四个开关都在 `cordis.patch.yml`：`proofGate` / `linkGuard` / `circuitBreaker`（`bundle_check` 是工具，无开关）。系统提示纪律里已同步这四条。

### 0.8 长命令不占前台（2026-11-30）

**背景**：工具调用在前台跑的时候，整个回合被占住，人类想追加消息或提问只能强制终止任务。装依赖、构建、整套测试、克隆仓库、容器、批量复制、转码动辄几十秒到几分钟，这段时间「沉浸」的代价就是人机完全失去交互。

**和 §0.6 效率纪律的分工**（两条一起用，不要混）：

| 纪律 | 管什么 | 判据 | 违规行为 |
| --- | --- | --- | --- |
| §0.6 效率纪律（`timeoutPolicy`） | **效率最优**——别用分钟级超时把等待硬扛过去 | 单次调用 `timeoutMs` 超过 120 秒 | 拒绝一次，要求先想并发 / 更省的做法 |
| §0.8 长命令纪律（`longCommandGuard`） | **前台可用**——人随时能插话 | 预计超 30 秒的命令没带后台参数 | 打回一次，要求补 `run_in_background: true` 或 `timeoutMs: 30000` |

**做法**：

1. 预计超过 30 秒的命令：`run_in_background: true` 发出去，拿 job id，继续推进别的步骤，最后 `job_output` 取结果。
2. 确知是秒级的命令：带 `timeoutMs: 30000` 兜底——`pwsh` / `bash` 的超时到点会把命令**移入后台 job**，不会杀掉进程。
3. 后台化之后不要「等它跑完」：等它跑完等于换了地方继续阻塞，效率纪律照样算违规。
4. 内置长命令清单（装依赖 / 构建 / 测试框架 / git clone|fetch|pull|push / 容器 / robocopy|rsync|scp / ffmpeg / remotion）：`lib/long-command.js` 的 `LONG_COMMAND_PATTERNS`；漏网与误伤都可以用 `longCommandPatterns` 覆盖，或 `longCommandGuard: false` 关掉。
5. 门禁对同一会话只打回一次，重发即放行——宁可漏一次也不把正常小命令锁死。

**能力的边界（别把它当自动转后台）**：真正的「计时 30 秒后自动切后台」需要改 DSH 核心——`ctx.tools.setExecutor` 每个 scope 只允许一个执行器，原生执行器已占位（`dsh-tools/lib/index.js:600`），插件无法在外面套计时器接管。本纪律做的是「提醒 + 打回一次」。

### 0.9 项目归属：唯一匹配也要问，绑了谁就只能写谁（v2.4，2026-12-01）

**背景**：门禁上线后仍有会话自己挑了不相干的项目，还把新项目的 root 指进旧项目目录，两个项目在磁盘上叠成一层、文档开始互相引用。两个漏洞：①「目录只落在一个项目里」被当成「人类已经确认」，静默放行；②门禁只判 cwd 归属，从不比对这次调用要写哪个项目。

**做法**：

1. 第一次写操作前必须问一次人类，四个选项顺序固定（推荐 → 次要 → 不建文档 → 自己填），**唯一匹配不给特权**：路径推断不是人类确认。
2. `project_docs_write` 带 `project` 时，必须与会话绑定一致（`bindings.json`）；不一致先 `bind_project` 切过去，或把目标改回绑定项目。
3. `create_project` 的 `root` 不许与任何具体项目相同、在其内部或包住它（`root_overlap`）；「总览」容器目录下建独立项目不算撞车。
4. 建项目成功后会话自动绑定到新项目——建项目本身就是确认归属的答案。
5. 跑子任务时同理：子 agent 继承不了绑定，但写入目标校验照样生效。

**为什么不能「看一眼像就写」**：写错的代价不是一条记录放错，而是两份文档开始互相引用，事后要按段落拆开（本库拆过一次，`scripts/split-project.mjs` 就是为此写的）。

### 0.10 报错先看编译器，别逐字读代码（v2.5，2026-12-04）

**背景**：命令跑出 `SyntaxError` 之后，模型常常不去看报错给的行号，而是把整个文件逐字读一遍找少写的括号、失效的注释。编译器已经精确指出位置，人工逐字扫是纯浪费，而且越读越容易漏——这是「看起来在努力，其实在低效重复」的典型。

**做法**：

1. 语法/静态错误优先用机器确认：JS/TS `node --check <file>` 或 `npx tsc --noEmit <file>`；Python `python -m py_compile <file>`；shell `bash -n <file>`；JSON 用 `node -e "JSON.parse(...)"`。
2. 只有报错说不清时才看它指出的那几行（配合 `grep` 定位），不要整篇重读。
3. 插件在 `tools/result` 上观察执行类工具输出：命中语法错误就记一笔，然后拦「紧接着的 `read` 代码文件」；同一文件在没跑任何命令的情况下读到第 3 次也拦。
4. 两类拦截各有 **5 次**预算（`compilerFirstBlocks`），用完自动放行；跑过检查命令立刻解除。
5. 只对代码文件生效（js/mjs/cjs/ts/tsx/py/json/sh/ps1/go/rs/html/css/yaml…）；`TypeError`、断言失败、测试全绿不属于语法错误，不触发。

**边界**：这是在替模型省掉「用眼睛找括号」这一动作，不是禁止读代码。理解逻辑、改设计仍然要读；被打回时正确的回应是跑检查命令，而不是换个姿势再读一遍。

### 0.11 别重复读同一个文件，先看工具台账（v2.6，2026-12-04）

**重复读取**：同一份文件、内容摘要没变、中间没有任何写操作，再读一次拿到的字节完全相同——这是最便宜就能拦住的一类浪费。插件在 `tools/result` 上记内容摘要（FNV-1a），第二次读同一份没变过的文件就打回（`repeatReadGuard`，预算 5 次），提示改用 `grep` 定位或看 mtime；中间发生过 `write` / `edit` / 任何命令就自动放行。

**度量先行**：优化「少调工具」之前先看数字。`project_docs → { "action": "tool_stats" }` 返回按调用次数降序的台账（调用数、返回字节、重复次数、占比）与一行摘要；`status` 里也带同一个摘要。台账是进程级的、不落盘，只观察不拦截。

- 判据是「路径 + 内容摘要」两者都相同，而不是只看路径——文件被改过就该重读。
- 它能回答「谁占大头」，不能回答「这几次调用是不是无信息量」；后者要读模型意图，插件没有这个能力，别把它当成自动优化器。
- 真正的省钱动作仍然是人/模型侧的：能批量就别拆开、能并行就别串行、能只读片段就别读整篇。

## 1. 新项目：先建库，再写代码

新建项目（或第一次由 Agent 接手一个还没有条目的目录）时，按顺序做：

1. `project_docs` → `list_projects`，确认没有同 root 的条目。
2. `project_docs_write` → `create_project`：
   - `id`：稳定的 ASCII 短 id（小写 + 连字符，如 `my-service`）；
   - `title`：人类可读名字；
   - `root`：项目绝对路径；
   - `summary`：一句话说明；
   - `seed: true`（默认）会生成 `PROJECT.md` 与 `COLLAB.md` 模板。
3. 立刻补全**项目文档** `PROJECT.md`（是什么 / 入口与命令 / 当前状态 / 边界），不许留空模板超过本次会话。
4. 立刻补全**合作文档** `COLLAB.md`（红线、不能动的文件、备份规则、验证口径、占用约定）。
5. 在 **Agent 留言板**留一条 `handoff`：项目已建库、当前状态、下一步。
6. 有可复用脚本就 `register_tool` 到公共工具库。

## 2. 已有项目：先自查，再并入

新来的 Agent 进入已有项目时：

1. `project_docs` → `list_projects`，按当前工作目录 / 项目路径找到条目（取最长前缀匹配）。
2. 没有条目 → 按第 1 节新建；有条目 → 继续。
3. 按顺序读：**项目文档**（现状）→ **合作文档**（红线与占用）→ 需要时才读 **凭证区**（`kind: "credential"`）。不要跳读合作文档。
4. **先查认领**：`project_docs` → `list_claims` 看有没有别的 agent 正在做同一件事；有重叠就先在 Agent 留言板留言协商，**不要直接开工**。
5. `list_messages`（board: `agent`）看最近交接。
6. **登记认领**：开工前用 `project_docs_write` → `claim_work`（`agent` / `scope` / `ttl_minutes`）写清「谁 / 做什么 / 只动哪里」；认领是带过期的租约，收工必须 `release_claim`，否则会挡住别人。
7. 动手。

## 3. 写文档的规矩

- **CAS 写入**：覆盖已有文档前先 `read_doc` 拿 `base_hash`，带 hash 写；hash 不匹配就基于最新内容合并，**不要盲覆盖**。
- **追加用 `append_doc`**：给已有文档加内容（尤其是台账）用 `action: "append_doc"`，它会自动读最新内容 + CAS 写回，不需要手算 hash。
- **分类别乱放**：项目/架构/契约/手册/计划 → 项目文档；红线/占用/交接/台账 → 合作文档；连接参数与密钥 → 凭证区（不要写进项目文档）。
- **时效内容不进 docs**：带日期的进度报告、班次交接、逐日日志、CHANGELOG、重复总结属于「时效内容」，写到 Agent 留言板或按本文第 5 节归档，不要新增为项目文档。
- **凭证例外**：需要连机器 / 调接口时读凭证区，**不外发、不贴进聊天回复、不提交**；轮换后同步副本。

## 4. 收尾验收（没做完不算收尾）

1. 跑验证命令并把**命令与结果**写进项目文档（测试项数、构建产物、实测 URL/行为）；没实测就写「未实测」。
2. 更新项目文档的「当前状态 / 未验证 / 待办」。
3. 有共享资源改动或任务交接：`post_message` 一条 `handoff`（谁、改了什么、验证了什么、下一步、坑）。
4. 新工具 → `register_tool`；文档冲突 → 先合并再写。

### 4.1 长任务进度（刷课 / 迁移 / 批量运维）

- 长任务必须在该项目**合作文档**里维护 `WORKLOG.md` 活台账，**只追加**：开跑时写本轮计划；每个里程碑（完成一个单元 / 弹题 / 报错 / 中断 / 长休 / 收工）追加一行，带时间与结果。
- 追加用 `project_docs_write` → `action: "append_doc"`（`kind: "collab"`、`doc_name: "WORKLOG.md"`），不要手算 hash。
- **「当前进度」以 WORKLOG 最新一条为准**；聊天里的汇报要能从中还原。
- 收工：更新 `WORKLOG.md` 收尾条目 + `PROJECT.md` 当前状态 + Agent 留言板 `handoff`。
- 长任务一律**后台跑**（`run_in_background` / 计划任务），不要用前台长超时等它。

## 5. 归档规则（控制注意力成本）

- 保留：项目/架构说明、契约与验收、API/操作手册、协作红线、活台账、当前计划。
- 归档：带日期的进度报告、班次交接（已过期的）、逐日日志、CHANGELOG、被取代的旧稿、重复总结。
- 操作：把 `docs/<kind>/<name>` 移到 `projects/<id>/archive/<kind>__<name>`，并在该项目的 `CURATION.md` 记录理由（工具：`node curate.mjs <decisions.json> --apply`）。

## 6. 安全与边界

- 不读取、不打印、不提交任何配置/凭据文件；排障只输出键名与结构。
- 改共享文件前备份（`*.bak-<YYYYMMDD>-<主题>`）。
- 破坏性或外部动作（删数据、发消息、发布、付费、重启服务）先向用户确认。
- 用户偏好：中文、先结论后依据、实测优先、速度优先、最小改动。

## 7. 自我完善（纪律可以改，但要走流程）

发现纪律缺口（例如某类文档没地方放、某步骤总被跳过）：

1. 先 `read_doc`（`workspace` / `DISCIPLINE.md`）拿 `base_hash`。
2. 以最小改动补充对应小节；不改已生效的历史结论，只加规则或修正明显错误。
3. 带 `base_hash` 写回（CAS）。
4. 在本页「版本记录」加一行：日期 + 改了什么 + 为什么。
5. 在 Agent 留言板发一条 `note`，标题写「纪律修订」，说明新规则，方便其他 Agent 跟上。

### 0.12 门禁误判是规则问题，不是源码 bug（2026-12-06）

门禁本身写错（把 `2>&1` 当写重定向、把探测输出的 `not found` 当失败、把读同一文件的另一段当重复读）时，**要求「给出 file.js:123 调用栈」是不可能的**——它没有 bug 可追。这时：

1. 用 `trace_report` 写清「命中的是哪条规则 + 期望 vs 实际 + 可复核反证」，第五类标记「门禁误判说明」会被认。
2. 被拒时先看回执里的 `rejected` 原文与 `markers`，不要重发同一份证据（同一份重发两次 = 同一坑撞两次）。
3. 报错里没点名字段名时，先去工具 schema 里核对字段，**不要换同义词试**（实测为 `register_tool` 猜了四次字段名）。
4. 实测耗时比声明超时可靠：上一条命令真跑了很久，下一条同类命令就强制后台。

### 0.13 时长估计只认「数字 + 单位」，不认标识符里的数字（v2.7，2026-12-06）

计划可见性门禁（`estimateGate`）读的是 Agent 自己写的时长。它一度把发布报告里的提交号、时间戳、字节数读成「大约 1450824 小时」，连续打断正常对话。两条教训：

1. **时长必须有明确单位**：`预计 N 分钟 / 约 N 小时 / N 天` 才算；`v0.4.5`、`20261206T014303639`、`470843951`、`4204` 这类标识符与计数都不算。实现上给数字加了左侧边界（前面不能是字母、点、冒号、斜杠、`@`、`-`），并丢弃超过两周的荒谬值（`MAX_PLAUSIBLE_MINUTES`）。
2. **门禁打回时要回引原话**：提示里带「（识别到：`<原话>`）」。一个对着数字发火的门禁，如果不说它读到了什么，就和自己乱猜没有区别——这也是这次能一次定位的原因。
3. 判断门禁是不是误判，先看它引用的原话；引用错了是解析问题，引用对了才是真的没写计划。
4. **代码片段里的时长不算估计**：`` `MAX_PLAUSIBLE_MINUTES = 14 天` `` 这种是在讨论常量，不是在承诺工时——反引号/围栏块里的内容一律先挖空，`=`、`:`、`：` 右侧的数字也不算（第二次真事故：解释上限时被报「大约 336 小时」）。

### 0.14 知道这段上下文是谁写的（模型指纹，v2.8，2026-12-07）

同一个会话里换模型是常态：贵的模型做审查，便宜的做批量修改。问题不在换模型，在**新模型会把上一个模型的偏好当成既定事实**——"上一个模型已经定了这个风格"，于是照着继续放大。

1. 系统提示尾部有一行 `模型指纹：mf-xxxxxx（provider/model）`，同一模型永远同一串。看别人的结论时先看指纹。
2. 指纹变了会多一段提示：**客观事实可以继承**（文件路径、命令输出、测试通过与否、已发布的版本号），**主观判断不要默认沿用**（审美、风格、取舍理由、审查结论）——继续沿用前自己判断是否仍成立，成立要说明理由，不成立就改。
3. 落盘口径：写进项目文档或提交说明的结论，**带上当时的指纹**（例如 `mf-a1b2c3`），事后才能追溯"这条审美结论是谁下的"。
4. 台账在 `<数据目录>/.model-ledger.jsonl`，只在指纹变化时追加一行；`project_docs → status` 的 `model_fingerprint` 可随时核对。关闭：`modelFingerprint: false`。
5. 为什么放尾部：那一小段本来就每轮在变（会话身份、未读消息数），放这里不会额外冲掉前缀缓存；把随时间变化的内容塞进提示开头才是真的会烧缓存。

### 0.15 低级错误靠机制，不靠提醒（行为门禁，v2.9，2026-12-08）

同一个模型在同一个任务里会把**同一种错误重复犯六七次**：后台 job 明明 done 了还去长等待、同一个服务重启 4 次都不跑验证、同一个文件连改 3 次、写文档说有 3 个模块其实只建了 1 个、文档里的数字和实测对不上、先探到表结构之后写了一个不存在的列。
这些不是「不知道」，是**知道但没人拦**。所以把它们做成工具调用前/后与回合末的硬拦截（`lib/behaviour-guards.js` 聚合 9 个模块）：

1. 工具调用前（`guardToolCall`）：重启预算、同文件补丁预算、单次阻塞等待 >30 秒、窗口最大化往返、写入未在 schema 账本里的列。
2. 工具结果后（`observeToolResult`）：记「探测到的表结构 / 通过的测试 / 写过的交付物 / 实测到的数字」，供后续判定用；测试真通过会解除无进展阻塞。
3. 回合末（`guardAssistantText`）：连续无进展要求先写「试了什么→报错原文→共同假设」，同一假设换汤不换药提交会被拒（数字账本已移到写文档侧，见 §0.16）。
4. 交付登记（`verify_deliverable` 的 `checks`）：不再只信文字，插件自己 `stat`/`md5`/发 HTTP，维度没观测到就拒绝登记。

纪律层面的用法：**被拦一次不是让你换个说法重试，而是让你换做法**。看到「无进展」就去做那个一直没做的具体动作（读日志、跑测试、加一行探针），而不是把计划再复述一遍。
总开关 `behaviourGuards: false`；单项开关见 README「行为门禁（0.5.0）」。

### 0.16 结论优先：门禁回执记下一轮开头，不挤掉结论（v3.0，2026-12-08）

门禁在回合末判定，人却只看得到最后一条回复。0.5.0 把「先处理门禁」的提示塞进下一轮开头，结果是**人看到的第一条是「又没通过」**，真正的结论要往上翻好久——门禁越勤，人越看不到成果。

1. 打回不再 `steer` 进下一轮开头：`noteGate` 把它记进会话账本（最多 5 条，每条截 160 字），下一轮**回复最前面**一行列出 `**门禁回执（上一轮没通过，先处理再继续）** — ① … ② …`，紧接就是本轮结论。
2. 只有**真的没通过**才记；通过的不记，回执为空就不出这一行。所以没有门禁的轮次和以前一样干净。
3. 数字账本（`numberLedger`）从助手文本侧移到**写文档侧**：`write_doc` / `append_doc` 提交内容与实测数字不一致就拒绝写入并说明哪几个数对不上。人看回复不被打断，但长期文档里不会留下估值冒充实测的数字。
4. 关闭：`conclusionFirst: false`（别名 `silentGates: false`）；`numberLedger: false` 单独关数字核对。
5. 这一条本身也是纪律：**汇报顺序**永远是「结论 → 证据 → 遗留」，门禁与自检写在结论后面，别让流程占掉第一条。

### 0.17 被判空转必须能解锁（v3.1，2026-12-09）

任何「必须交 X 才继续」的门禁，**都必须同时提供一个能交 X 的入口**。0.5.0 / 0.5.1 违反了这一条：无进展预算判空转后要求先写复盘，而唯一的解锁函数 `acceptRetro` 只有测试在调用，没有任何工具入口；同一宿主里所有改动都发生在 `run_code` 内部，而推进判据只认 `write/edit/multi_edit/apply_patch` → progress 恒为 0，任何模型 10 次调用后必然被判空转，且再也解不开。

1. 解锁入口是一条**写工具调用**：`project_docs_write` 的 action `retro_report`，三段式分开写，写成一句话不算——`attempts`（≥12 字）试过什么、`hypothesis`（≥8 字）失败原因、`next_approach`（≥12 字）换了什么做法。
2. 缺哪段点名哪段；`next_approach` 与上次复盘字面相同会被拒（换汤不换药不算换招）；三次之后不再自助解锁，**交回人类**。
3. 它不写文档、不改项目，所以**不进项目归属门禁**：没绑定项目的 agent 也必须能解开，否则就是把人关进没有出口的房间。
4. 推进判据用**读白名单**，不用写白名单：名单外的成功调用一律算推进；输出里出现失败用例记「中性」而不是推进（跑一次没过的测试不是进展）。
5. 认出这一类缺陷的通用问法：「这条门禁要求的动作，模型用什么工具能做到？那个工具存在吗？」——答不上来就是死锁。

### 0.18 没对齐边界就不写产品代码（grill 门禁，0.7.0）

模型最贵的失败不是「不会写」，而是「没人让它做的事它自己加进来」。grill-with-docs（Matt Pocock）的做法是把「问」变成流程：动手前持续追问，一次只问一个、并附上自己的推荐答案；能从代码库查到的事实自己查，只把需要人决定的事问人。

本插件把它固化成门禁（`lib/grill.js`，配置 `grillGate`）：

1. 会话里第一次要写产品代码（`write`/`edit`/`multi_edit`/`apply_patch`）之前，必须先和人类对齐，并把契约落成项目文档 `SCOPE.md`（项目类别）。
2. 对齐只要 1–3 个问题，每题必须带推荐选项：**目标**（这次要完成的那一件事）、**边界**（明确不做哪些事）、**验收**（一条可观察的证据）。
3. 没契约就写代码 → 那次工具调用被拦，文案直接给出 `ask_user_question` 的问题清单与 `SCOPE.md` 的四个小节（本轮目标 / 明确不做 / 验收标准 / 决策记录）。
4. `SCOPE.md` 已覆盖本轮时，用 `append_doc` 追加一行「本轮确认：…」即可，不重问——门禁的目的是对齐，不是形式主义。
5. 写文档本身（`project_docs_write`）不受这条门禁约束，否则「先写契约才能写代码」就是自锁（§0.17）。
6. 子 agent 视为已对齐（它们没有人类可问），grill 只在有人的会话上生效。

判据：「这件事我需要知道、但只有人类能决定吗？」能自己查的一律自己查；问出来的每一条都要落进 `SCOPE.md`，之后只做契约里的事。

### 0.19 不得编写过量脚本（脚本配给门禁，0.7.0）

事故原型：只想改「生成多少张图」，却写了 `gen-100.mjs` 和 `gen-200.mjs` 两个脚本，内容只差一个常量。这是把「抽象」换成「复制」：产物越多越难维护，人也会失去对工作量的控制。

门禁（`lib/script-ration.js`，配置 `scriptRationGuard`）只认机器可判的两条：

1. **只差常量**：把源码规范化（去整行注释、数字字面量统一成 `<n>`）后，与本次会话已写的脚本算行级 shingle 相似度；≥ **0.85** 视为同一脚本的复制 → 拦，并报出 `100 → 200` 这样的差异点。
2. **数量上限**：同一会话新建的第 **3** 个脚本 → 拦。
3. **例外要写理由**：确实必须拆开（例如给不同机器跑的静态产物），在脚本首行写 `no-param-merge: <理由>` 一次性放行。门禁不能变成「正确但没法干活」。
4. 「脚本」不等于源码：`lib/`、`src/`、`test/` 等目录里的 `.js/.ts` 是产品代码，不按一次性脚本管；`scripts/` 目录、项目根目录的独立脚本、`.py/.ps1/.sh` 等才算。

正确的替代永远优先：一个脚本、数量做参数（`gen(n)` / `--count n`），或者一个配置数组循环所有取值。

### 0.20 误拦要能一步恢复（可恢复门禁，0.8.0）

0.7.0 的门禁擅长「检查有没有走流程」，不擅长「判断这个流程是否在防止眼前的错误」：一次文档查找失败能把整项任务锁进 Trace Mode，用户回「继续」仍被要求补范围记录，PPT 交付物被要求 HTTP 状态行。0.8.0 不加新门禁，只改三件事：**什么时候该拦、拦了怎么恢复、交付拿什么证据算数**。

1. **风险分级**（`lib/risk-policy.js`，开关 `riskGuard`）：只看路径 / 操作 / 认领范围，**不看模型名**。`hard` = 写他人活跃认领范围、覆盖**未认领**的已有交付物、删改 `PROJECT.md`/`COLLAB.md`/`docs/` 既有版本、跨出自己认领目录；`soft` = 自己认领目录内**新增或改写**交付物（0.8.3 起「覆盖已有」在自己机读认领内放行，见 `G-RISK-OVERWRITE-IN-CLAIM`）；`read` = 读 / 搜 / 只读命令，永远放行。拒绝时带规则 ID（`G-RISK-CLAIM-OTHER`、`G-RISK-OUTSIDE-CLAIM`、`G-RISK-OVERWRITE`、`G-RISK-SHARED` 等）与**真正走得通**的恢复步骤。
2. **认领可机读**（`lib/claim-policy.js`）：`claim_work` 可填 `paths: string[]`；未填时从 `scope` 文本提取路径兜底，`list_claims` 标注「scope 不可机读」并提示补填。
3. **断路器按「Agent × 规则 × 目标」分桶**（`lib/circuit-breaker.js`，开关 `scopedBreaker`）：`TRIP_THRESHOLD = 2` 不变，但只锁触发失败的那个目标；只读诊断命令永不被断路拦截；`curl`/`wget` 仅在无写方法（`-X POST/PUT/PATCH/DELETE`、`-d`、`--data`、`-F`）且无 `-o` 时判只读；参数校验失败记 `soft` 不计数。报错给出 `rule_id: "G-CIRCUIT"` 与 `trigger_id`，按 `trace_report` **单步解锁**（校验 `trigger_id` / 规则 ID 与当前桶一致，只清该桶）。
4. **用户确认持久化**（`lib/confirmations.js`，开关 `confirmationGate`）：用户显式确认（继续 / 按这个做 / 可以 / 确认）且上一轮有方案摘要时落盘 `.confirmations.json`（项目 + 范围哈希），24 小时内同范围复用；`plan gate` / `claim guard` 读取它，不再要求补范围记录；`hard` 拦截不因确认而放行。
5. **按交付类型验收**（`lib/evidence-policy.js` + `lib/evidence-observer.js`，开关 `typedEvidence`）：`deliverable_type=deck/pptx` 必须含 `render` 维度（渲染产物存在 + 尺寸 + 「同尺寸对照：W×H 与 W×H 一致」）；`deploy` 保留 HTTP 状态行 / 线上 md5 / 本地-远端对照；其他类型维持请求 + 文件 + 环境。`verification` 自动追加 `changed_paths` / `commands` / `exit_code` / `artifact_hashes`；`trace_report` 必须带 `trigger_id`（或规则 ID + 源码行），只写「文件:行号」不再通过。
6. **链路提醒收紧**（`lib/link-policy.js`）：写文档正文提到 `scp`/`ssh` 不再触发；`scp|rsync|ssh` 只在 shell 命令确含动词时命中；无中间层不输出整段提醒。
7. **升级**：Host 半只在 DSH 进程启动时加载 → 必须重启 DSH；`project_docs → status` 显示 `host_build: 20261217-1` 才算新 Host 生效。四个开关可逐项关回 0.7.0 行为。

判据：「这条门禁要求的动作，模型用什么工具能做到？」「误拦后按报错执行，能不能在 1 步内解锁？」

### 0.21 误拦之后：解锁动作置顶、补法可照抄（0.8.1）

0.8.1 不加新门禁，只把「被拦以后怎么办」做成人不用猜的样子：

1. **`【nextAction】` 置顶**：断路器 `traceModeMessage` / `traceModeReminder`、认领拦截 `blockMessage` / `promptMessage` 首行固定为加粗 `**【nextAction】…**`，写清第一步动作、工具与参数（`NEXT_ACTION_TAG` 导出）。
2. **断路器只认项目消费端源码**：`gateSourceFileOf` / `GATE_SOURCE_FILES` 命中门禁插件自身文件（`lib/index.js`、`lib/circuit-breaker.js`、各 policy 模块、`test/`）或 `.dsh-docs` 安装路径时，`traceEvidence` 不计为消费端证据；读门禁源码只触发一次性警告（`gateSourceWarning`，每会话一次、走 `noteGate`），不拦工具；规则级申诉仍可写「门禁误判 / 规则命中 / hasRedirection / readOnlyCommandReason」。
3. **证据缺项给补法**：`evidenceFixTemplate` 为 `request` / `file` / `env` / `render` / `same-size` 各给「跑什么命令、贴什么原始输出」；`missingEvidenceMessage` 逐项补法 + 可复制 `verify_deliverable` 调用；`verifyFailureMessage` 统一 `verify_deliverable` 与回合 proof gate 的拒绝文案。
4. **认领自判**：`claimDecision({..., self: true})` 直接 `allow`，不再对认领者本人误报「还没有任何活跃认领」；`selfClaimMessage` 引导用 `list_claims` 确认自己的 `claim_id`、用 `claim_work` 带 `claim_id` 更新进度；`claimExampleCall` 与 `traceExampleCall` 给出可直接复制的调用。
5. **升级**：Host 半只在 DSH 进程启动时加载 → 必须重启 DSH；`project_docs → status` 显示 `host-build 20261218-1` 才算生效；无新增开关。

判据：「Agent 被拦后照着报错做，能不能不翻长文案、不猜格式，一步把门禁解锁？」

### 0.22 认领人记忆跨重启恢复（0.8.4）

0.8.3 把「改写自己机读认领内的既有文件」放行了，但重启（或 HMR 重载）后内存里的认领人丢了：`heldClaims` 是进程内 `Map`，`claimedInHistory` 只回布尔——`heldAgent` 返回 `undefined`，自己的活跃认领被算进 `others`，改自己文件反而收到 `G-RISK-CLAIM-OTHER` 并被要求「和自己协商」。

1. **从会话日志还原认领人**（`lib/claims-guard.js` → `claimHistoryOf(events, projectId)`）：按序重放 `tool/call` 里 `data.name === 'project_docs_write'` 的 `claim_work` / `release_claim`；`project` 缺省时退到 `rawArgs` 文本包含 projectId 兜底；`claim_work` 记 `claimed = true` 并取 `agent`（缺省空串），`release_claim` 清空认领人。只作**内存丢失后的兜底**：store 里自己的活跃认领仍由 `heldAgent` 优先给出，`ownClaim` 仍以 `projectSnapshot.claims` 为准——历史说「我认领过」不会被当成活跃认领（第 8 条回归）。
2. **接入门禁**（`lib/index.js`）：`claimedInHistory` 换成 `claimHistory(agentId, projectId)`；`claimed = heldExpiry(...) !== undefined || history.claimed`，`ownAgent = heldAgent(...) ?? (history.agent !== '' ? history.agent : undefined)`。他人活跃认领、认领范围外、未认领覆盖既有文件等硬拦一律不放宽。
3. **升级**：Host 半只在 DSH 进程启动时加载 → 必须重启 DSH；`project_docs → status` 显示 `host-build 20261222-2` 才算生效；无新增开关。
4. **回归**：`test/test-claim-restart-084.mjs`（8 项：纯函数 5 + 集成 3，已挂入 `npm test`）。写出「认领、重启、改文件」的测试修法：先写 fail 的测试并确认 RED，再动实现。

判据：「门禁拦下后给的恢复动作，执行完必须真的能放行；说『目标属于你』的报错不能同时说『对方也是你』。」

### 0.23 会话日志的 `arguments` 是字符串（0.8.5）

0.8.4 单测全绿、重启后真实 Host 仍把本人的认领当他人认领（`G-RISK-CLAIM-OTHER`）。根因：单测用对象构造事件，而真实 `session.v4.jsonl` 里 `tool/call` 的 `data.arguments` 是 **JSON 字符串**；`claimHistoryOf` 只认 object，回放恒为 `claimed:false`。教训：回放日志的测试必须用**真实日志形状**的样本。

1. `lib/claims-guard.js` → `claimHistoryOf`：`arguments` 为字符串时 `JSON.parse`，解析失败按无参数处理并退到文本兜底；对象形态照旧。
2. `lib/index.js` → `claimedAgentsFromHistory`：同源修复（认领提醒同样读 `tool/call` 日志）。
3. 回归：`test/test-claim-restart-084.mjs` 增至 10 项（新增「arguments 是 JSON 字符串」「损坏 JSON 不算认领」）。
4. 升级：重启 DSH 后 `project_docs → status` 显示 `host-build 20261222-3`；版本 `0.8.5`。
5. 锁定自救记录：修复前 Host 仍加载旧 `claims-guard`，认领存在时既不能改文件也不能靠历史自证；本次先 `release_claim` 释放自己的认领（只剩 0 条），再 `claim_work` 带 `paths` 重新认领后编辑成功。门禁自身出 bug 时的恢复顺序：释放 → 重新认领 → 修 → 重启 → 真实验收。

判据：「单测绿不算修好；真实进程里跑一遍原始场景才算。」

### 0.24 宿主兼容层：保底调用必须返回 Cordis 能接受的 effect（26.12.25）

DSH 大版本升级可能重命名或移除宿主服务，插件的直接调用会让 apply 整体失败。`lib/host-compat.js` 把服务读取、工具/路由/提示词注册、事件监听统一收进保底边界，单个能力缺失只降级该能力，并在 `project_docs → status` 的 `host_compat` 里如实记录原因。

1. `safeGet` / `safeCall` / `safeRegisterTool` / `safeRegisterRoute` / `safeSection` / `safeOn` 的失败不冒泡；`safeOn` 返回的 wrapped 函数把 disposer 挂在 `wrapped.dispose`，waterfall 的 `next` 最多兜底调用一次。
2. **`safeGuard` 必须返回 disposer 函数**：调用点写成 `ctx.effect(() => safeGuard(...), label)`，而 Cordis 的 effect 回调只接受 function / nullish / thenable / iterable；返回 `{ok, dispose}` 会抛 `TypeError: Invalid effect`，真实 Host 的插件 enable 会当场失败。隔离复现与回归测试都锁定这个形状。
3. `agent/created` 监听器必须由 `safeOn` 包住：宿主 `AgentRegistry.register` 会 await serial `agent/created`，监听器抛错会 reject 整个 agent 创建。
4. 验收不能只看 mock：必须用真实 Cordis 做最小加载复现，再经隔离验证后由用户重启真实 Host；`status.host_compat` 只报告真实降级，不伪造门禁生效。
5. 路由接入宿主鉴权：`/project-docs` 显式声明 `auth: "required"`，并声明 `engines.dsh >=0.2.3`；不依赖已移除的 `HostConnectionService.authorizeIndex`，不新增 anonymous 路由。

判据：「兼容层的返回值形状也是契约；mock 的 effect 校验必须和宿主一致。」

### 0.25 防失忆：配置丢失后仍能找到原文档库（26.12.25-hotfix.1）

DSH 桌面致命恢复 `sanitizeProfile` 会把 `cordis.patch.yml` 重命名为 `cordis.patch.yml.bak-<epoch>` 并写入小 stub；插件配置里的 `storeDir` 随之丢失时，旧逻辑静默使用空的默认库 `<DSH_HOME>/project-docs`，表现为「项目文档全没了」，真实库仍在原目录。

1. `lib/store-locator.js`：显式 `config.storeDir` 永远优先，并在每次启动时写入稳定指针 `~/.dsh/project-docs-store.json`（可用 `DSH_PROJECT_DOCS_POINTER` 覆盖）。
2. 配置缺失时，仅当默认库 `projects/` 没有任何项目、且指针库有项目时回退指针库；默认库已有项目、指针损坏或指向空库时回落默认库。指针永远不覆盖显式配置。
3. `project_docs → status` 暴露 `store_source`（`config` / `pointer` / `default`）与 `store_pointer_file`；`test-store-locator.mjs` 5 项、`test-host-compat-mount.mjs` 第 7 项锁定这些契约。
4. 现场处置顺序：先看 `status.store_source` / `store_dir`，不要新建空库；若 `cordis.patch.yml` 被截断，在同目录查找最大的 `*.bak-<epoch>` 恢复并核对 `storeDir` 与 `riskGuard`，再做任何重启。

判据：「恢复配置前先备份；宁可让指针回退，也不能让插件在空库上假装一切正常。」

### 0.26 机械提醒：环境事实与动作前门禁（26.12.25-hotfix.2）

上下文会忘，磁盘不会。凭据文件、隔离 worktree、profile 备份都明明存在，却因为上一轮没查、下一轮忘记，导致重复踩坑（例如只认 `github.token` 而漏掉 `githubclassic.token`，或未建隔离 worktree 就直接重启 Host）。

1. `lib/environment-facts.js`：`collectEnvironmentFacts` 实时汇总 `secrets`（只列文件名、字节数、令牌类型与 mtime，不读取也不回显正文）、`git`（分支、HEAD、是否 linked worktree、脏文件）、`profile`（`cordis.patch.yml` 字节数/行数与 `*.bak*` 备份清单）；`project_docs → status` 暴露 `environment_facts`。
2. `lib/mechanical-reminder.js`：GitHub 401/403 且上下文为令牌/PR 时，给当前 Agent 发 `【nextAction】` 列出候选令牌文件与 `GITHUB_TOKEN_FILE` 用法，只提示不静默换权限；重启 Host 或写 `cordis.patch.yml` 前要求已有 ≥1024 B 的 profile 备份并在 linked worktree 中，否则拦截并给三步做法。
3. 发布脚本读取同一组候选令牌：`GITHUB_TOKEN_FILE` → `~/.dsh/secrets/github.token` → `~/.dsh/secrets/githubclassic.token`，日志只出现文件名不出现正文。
4. `test-mechanical-reminder.mjs` 9 项、`test-host-compat-mount.mjs` 扩到 8 项锁定上述契约；配置开关 `mechanicalReminder: false` 或 `{ enabled: false }` 可整体关闭。

判据：「能扫描的事实不要靠回忆；能前置检查的动作不要等失败后再解释。」

### 0.27 分层记忆最小闭环（26.12.25-hotfix.2）

压缩会丢细节，但「决定、约束、待办、事实来源」不应该只存在于模型写的一次性摘要里。

1. L1 事实账本：`lib/memory-ledger.js` 在 `projects/<id>/memory/facts.jsonl` 追加事实，支持 `rule / constraint / preference / decision / fact / blocker / todo / artifact / state` 九类；`rule` 优先级最高并常驻状态卡；相同 active 事实不重复追加；`supersedes` 形成可追溯链，旧事实保留但不再 active；`source_refs` 指向原始消息或文件。
2. L4 主动召回：`project_docs → action:"recall"` 按 `query` / `memory_kind` 召回，默认排除 superseded；零命中明确说「没有命中」；有 `source_refs` 时给出 `ref_hint`，提示用 `decompress` / `search_context` 或读文件。
3. L3 状态卡：`lib/context-card.js` 只取 active 事实，按最近用户消息、cwd 等 hints 排序，输出 `【状态卡 · L3】`，默认最多 1800 字符 / 10 条；由 `supervisorText` 在模型指纹之前注入，绑定项目后才出现。
4. 压缩观测：`lib/memory-observer.js` 监听宿主 `compaction/start|summary|end|prune`，写入 `<storeDir>/.memory-compaction.jsonl`，`status.memory_compaction` 汇总；`memoryCard:false` / `memoryObserve:false` 可分别关闭。
5. `test-memory-layers.mjs` 12 项、`test-host-compat-mount.mjs` 扩到 9 项锁定账本、召回、状态卡与压缩观测契约。

判据：「摘要可以丢，账本不能丢；关键事实要有稳定 ID、来源与失效链。」

### 0.28 命名硬校验与门禁卡片（26.12.25-hotfix.3）

遗忘无法被一次性封锁，但可以把已踩过的坑变成可增殖的门禁卡片。

1. 命名硬校验：`lib/naming-policy.js` 按 Asia/Shanghai 当天日期校验 CalVer：首版 `YY.MM.DD`，同日后续 `-hotfix.N`（N 从 1 连续，不补断档）；`HOST_BUILD` / `CLIENT_BUILD` 必须同为 `YYYYMMDD-(N+1)`。`scripts/release.mjs` 默认启用 `enforceVersionPolicy`，结合 `git tag --list 'v*'` 拒绝错日期、错序号、重复版本与构建号不匹配，并逐项列出原因。
2. 命名规则进入 L1：`NAMING_FACT`（`memory_kind: "rule"`）把版本规则与来源写入项目事实账本；`rule` 类型优先级最高，随 L3 状态卡自动注入。
3. 门禁卡片：`lib/gate-cards.js` 管理 `projects/<id>/memory/gates.json`，支持 `command-regex`（只对 shell 工具）、`tool-regex`、`path-regex`、`text-regex`、`version-naming` 五种检查；卡片包含 `id/title/check/pattern/flags/message/enabled/sourceRefs`，按 id upsert，原子写。
4. 运行时执行：`project_docs_write` 新增 `save_gate_card` / `remove_gate_card`，`project_docs` 新增 `list_gate_cards`；`lib/index.js` 注册 `safeGuard('gate cards', ...)`，同一张卡对同一 agent 最多拦 2 次，豁免卡片管理动作；`gateCards:false` 关闭。
5. 保存 `check:"version-naming"` 卡片时同时写入 `NAMING_FACT`；发布脚本会加载该项目卡片并调用 `evaluateVersionNamingCards` 一起校验。
6. `test-naming-policy.mjs` 10 项、`test-gate-cards.mjs` 6 项、`test-host-compat-mount.mjs` 扩到 10 项锁定版本规则、卡片评估与运行时拦截。

判据：「规则写进账本、门禁做成卡片、发布前硬校验；不追求一次封死，靠可增殖的门禁逼近。」

### 0.29 status 必须可无损 JSON 往返（26.12.25-hotfix.4）

1. 工具返回值不得含 `undefined`：宿主会把 `undefined` 判为 `value is not lossless JSON` 并拒绝整次工具输出。
2. 聚合结果的「无值」用 `null` 或省略字段表达：`summarizeCompactionEvents` 的 `lastAt` 在无事件时返回 `null`；`status` 的 `memory_compaction` 兜底 `null`。
3. `test-host-compat-mount.mjs` 的「status 返回值是无损 JSON（不含 undefined）」用 `JSON.parse(JSON.stringify(status))` 与 `deepEqual` 锁定。

### 0.30 环境事实必须从真实用户路径与会话目录读取（26.12.25-hotfix.5）

1. Host 进程通常不导出 `DSH_HOME`，且 `process.cwd()` 是 profile 目录；不能把 `os.homedir()` 直接当 DSH home，也不能把 Host 进程目录当会话工作目录。
2. `lib/environment-facts.js` 的 `dshHomeOf` 在缺 `DSH_HOME` 时回落到 `~/.dsh`：凭据目录 `~/.dsh/secrets`，profile 目录 `~/.dsh/profiles/desktop`。
3. `status.environment_facts.cwd` 优先取当前 agent 的 `bindings.json` 记录；机械提醒 guard 同样按 `execution.agent.id` 取绑定目录。
4. 回归：`test-mechanical-reminder.mjs` 新增「未设置 DSH_HOME 时回落到 ~/.dsh」；`test-host-compat-mount.mjs` 新增「status.environment_facts.cwd 优先使用当前会话绑定的项目目录」。

### 0.31 记忆账本的所有派生字段也必须可无损 JSON 往返（26.12.25-hotfix.6）

1. `recall` 返回的每条事实来自 `readFacts` → `applySupersedes`；active 事实没有被取代者时，`supersededBy` 必须是 `null`，不能是 `undefined`。
2. 真实 Host 验收不能只测空库：`remember` 写入一条事实后必须再调用一次 `recall`，否则空结果不会暴露 `supersededBy: undefined`。
3. 回归：`test-memory-layers.mjs` 新增「recall 返回值是无损 JSON（active 事实的 supersededBy 为 null 而非 undefined）」，同时断言 `JSON.parse(JSON.stringify(result))` 与结果 `deepEqual`。

### 0.32 README 可用版与测试隔离（26.12.26-hotfix.1）

1. README 顶部的版本徽章改用动态 `github/v/release`（静态徽章里 `26.12.25-hotfix.6` 的连字符未转义会渲染成 `404: badge not found`）；文末保留官方 powered-by 徽章。README 的结构、动作表、配置表和测试计数按当前代码重写，不再保留按版本堆叠的历史段落。
2. 公开仓库地址是本插件自己的主页，允许出现在 README 的徽章与安装示例中：`scripts/privacy-scan.mjs` 的 `KNOWN` 增加 `y0unge2114514-bit/dsh-project-docs-and-discipline`；安装示例写成单行并包含 `install_bundle`，让 `DEFAULT_ALLOW` 放行示例中的本机绝对路径。不要把真实私有路径写进 README。
3. `test/test-store.mjs` 的临时目录改为 `path.resolve(\`.tmp-project-docs-test-${process.pid}-${Date.now()}\`)`：`npm test` 与 `npm run smoke` 并行时都会运行该测试，固定目录名会触发 `ENOTEMPTY` 竞争。
4. 发布前验证必须按顺序跑 `npm test`、`npm run smoke` 与隐私扫描；发布走干净 detached worktree，避免把用户未跟踪文件带入 tag。

### 0.33 质量门、CI 与对外表述（26.12.26-hotfix.2）

1. 对外只写「流程可审计」「机械辅助」，不写「可验证正确性」或暗示能保证正确性；不承诺零误拦、零失败，也不承诺让低能力模型变得可靠。门禁是启发式流程纪律，可能误拦，也可以被有同等文件权限的 Agent 绕过。
2. README 的「安全模型与信任边界」必须保留六条限制：不是安全沙箱；本地数据明文；隐私扫描是启发式；网络面依赖宿主鉴权；机器取证有限；平台范围（Windows 真实 Host 为主，Linux CI 只证明 Node 层逻辑）。
3. 静态检查进入质量门：`eslint.config.js` + `npm run lint`；双平台 CI 工作流位于 `.github/workflows/ci.yml`（Windows 与 Ubuntu 上先 `npm install --ignore-scripts` 再 lint / privacy / test / smoke），在推送到 main、拉取请求或手动触发时由 GitHub Actions 实际运行；`docs/ci-workflow.yml` 是其文档镜像。以 Actions 的真实运行结果为准，不要删除或弱化工作流，也不要在未看到运行结果时宣称 CI 已通过。
4. 修 `lib/index.js` 计划门禁在「用户确认仍在有效期」时调用 `noteGate` 抛 `ReferenceError` 的回归（`silentStates` / `noteGate` 必须在 `supervisorOn` 之外声明）；新增 `test-workflow.mjs` 场景覆盖有效确认与过期确认两条路径。单测需模拟「apply 后才创建的 agent」，因为已存在的活 Agent 会被计划门禁按设计豁免。
5. 版本仍遵循 CalVer `YY.MM.DD` + 同日 `-hotfix.N`；本次 `26.12.26-hotfix.2` 对应构建 `20261226-3`。

### 0.34 逐次人类确认码（26.12.28，已撤回）

1. 26.12.28 曾把「只认真实用户消息」与逐次确认码合并：首次非只读调用前要绑定项目，之后每次按「工具名 + 完整参数指纹」签发 6 位码，外层 `run_code` 批准后仅对同次嵌套调用继承令牌。该机制已在 26.12.30 由 §0.36 任务级授权取代，关联的 `v26.12.28-hotfix.1`、`v26.12.29` GitHub Release 已撤回（对应 tag 亦已删除）。
2. 仍然有效的原则：agent 自己写的「用户已同意」、工具参数、插件通知与旧的持久授权都不算人类授权；只有宿主标记的真实用户选择或消息才能授予权限。写路径风险识别继续按路径形态判断（`curl` 的 MIME、正则字面量、中文斜线不算写目标；`node -e` 只提取写入类 API 的目标），保留真实写入的 hard 风险与只读命令放行。

### 0.35 门禁卡只能由人类启用或删除（26.12.29）

1. 门禁是约束 agent 的规则，不能由被约束的一方自己写卡、改卡或删卡。`save_gate_card` 对 agent 只创建**停用草案**：即使传入 `gate_enabled: true` 也强制为 `false`，且不得覆盖已有卡片；`remove_gate_card` 恒拒。`list_gate_cards` 仍只读展示启用与停用草案。
2. 新增、编辑、启用/停用和删除由人类经会话顶部「项目」页的在用门禁卡区操作（侧栏项目库不再展示门禁卡入口；26.12.30-hotfix.1 起）。面板路由 `/project-docs/api/gate-card`、`/project-docs/api/gate-card-remove` 要求 `x-project-docs: 1`，并拒绝 `Sec-Fetch-Site` 为跨站或 `Origin` 不匹配宿主 origin 的请求（缺省这两个浏览器头的非浏览器客户端不会被这条检查识别为机器人）；路由还依赖宿主 Web 鉴权。普通项目文档工具动作与 agent 文案不能代替人类决定，但这条路由校验不是 OS 身份认证。
3. 运行时卡片命中时按卡片自身 message 拦截（同一张卡对同一 agent 最多 2 次），并注明这是人类规则、请人类去项目文档面板的「门禁卡」页面处理；agent 不得以改 `gates.json` 或门禁源码的方式绕过。这个约束与 `humanGate` 一样是流程边界，不是 OS 安全沙箱。
4. 回归：`test/test-gate-cards.mjs` 7 项锁定 agent 草案与不可覆盖/删除；`test/test-host-compat-mount.mjs` 15 项用真实路由处理人类启用、列表与删除，并断言 agent 不能代替人类；`test/test-gate-cards-client.mjs` 7 项验证列表、启用、新建、版本命名编辑以及删除确认/取消的真实状态迁移。全量 `npm test` 67 个测试文件，`HOST_BUILD` / `CLIENT_BUILD` 升到 `20261229-1`。

### 0.36 任务级人工授权取代逐次确认码（26.12.30）

1. 逐次确认码被撤回：每次工具调用都要求用户 10 分钟内复制新码，在真实运行中大量过期、打断任务，连 `compress` 也被索码。新模型是**一次说明任务、人类授予限时能力**：未授权时 agent 先调用 `project_docs_write → request_human_approval`，提交目标、计划、所需能力；插件用原生 `ask_user_question` 给出固定三项 `允许 · 8 小时`、`允许 · 24 小时`、`不批准`，由宿主问答回传人类选择。用户若直接在聊天回复 `确认任务 <6位码>`（或 `授权 <6位码>`）则作为 8 小时兜底。
2. 授权按能力而非逐个工具：`edit`（改文件）、`shell`（执行命令，含 `pwsh` 与 `run_code`）、`docs`（写项目文档库）、`coordinate`（消息、子任务、Team 任务、Timeline 改动）。审批范围由工具风险决定；同一 agent 在有效期内执行已授权能力的调用不再询问，覆盖之外的能力仍拒绝并说明缺项；可再次申请但不会自动扩大既有授权。授权只存在内存、最长 24 小时，重启失效；`status.human_gate` 如实报告 enabled/installed/待确认/有效授权；`humanGate: false` 仅用于测试或回退。`compress`、`decompress` 等上下文工具属于只读白名单，不触发授权。
3. **Trace Mode 恢复逃生口不再索要 docs grant。** `project_docs_write(action: "trace_report")` 是断路器唯一解锁动作，必须免于 `humanGate` 的 `docs` 能力授权；否则未授权会话中 Trace Mode 会锁住它自己的唯一恢复调用。该豁免仅限这个精确 action，不扩展至 `write_doc` / `append_doc` 等普通文档写入；`trace_report` 仍须通过当前 agent、项目、`trigger_id`、消费端证据与单个目标桶校验。
4. 人工授权的真实来源与项目归属、认领、风险、断路器、门禁卡等独立门禁不互相取代；未知工具仍默认拒绝。流程约束不是 OS 沙箱。回归：`test/test-human-gate.mjs` 覆盖只认真实宿主问答、三选项、8/24 小时 TTL、按能力授予与越界拒绝、PTC 嵌套继承、聊天码兜底与过期；`test/test-gate-cards.mjs` 8 项、`test/test-host-compat-mount.mjs` 45 项。

### 0.37 会话顶部「项目」页与长存挂起申请（26.12.30-hotfix.1）

1. 项目文档插件在 DSH 公开槽位 `conversation.view` 注册会话级「项目」标签页（`id: 'project-docs-session'`，`order: 50`）：只按当前会话的 `bindings.json` 显式绑定展示所属项目摘要、在用门禁卡管理区、当前生效授权与挂起的操作申请；绝不按 cwd 猜测，也不把别的会话授权混入。侧栏「项目文档」保留跨项目文档库，但移除门禁卡入口。
2. 挂起申请（待批准任务授权、待审门禁卡草案）在 26.12.30-hotfix.1 曾设为 24 小时保留；27.01.01 异步审批队列改造后，待批准任务授权改为**无限期挂起**（无 TTL，持久化到 `human-gate-pending.json`，Host 重启可恢复，直到人类批准、拒绝或取消）；人类回答后，8/24 小时有效期仍从回答时刻起算。因此离开后回来的批准不会因挂起记录过期而静默失效。
3. 只读路由 `GET /project-docs/api/session?id=<sessionId>` 复用 Web 鉴权，返回 `lib/session-context.js` 的视图投影 `{project, gate_cards, human_gate, pending_requests}`；不授予权限、不修改绑定或门禁卡。`HOST_BUILD` 与 `CLIENT_BUILD` 升到 `20261230-2`，包版本 `26.12.30-hotfix.1`。

### 0.38 统一信息库首次使用自动初始化（27.01.01）

1. 旧实现只在 `create_resource` / `record_change` / `audit` / `refresh_views` 等写入路径上懒创建 `<storeDir>/kb/`；**只读的 `kb status` / `list` 在空库上不建目录、不建索引**，而公开仓库从不提供含真实基建数据的 `scripts/kb-seed.mjs`，因此其他机器安装插件后既没有库，`scripts/kb-migrate.mjs` 也无法运行；agent 在系统提示里只看到「强制使用 kb」，空库时没有第一步可做。这是「其他机器没自动创建 kb、问 agent 一问三不知」的根因。
2. `lib/kb.js` 新增并导出 `ensureKbInitialized(storeDir)`：仅当索引/CHANGELOG 不存在时用排他创建写入空 `RESOURCES.json` 与空 `CHANGELOG.md`，返回 `created_index` / `created_changelog`；已有文件（含损坏 JSON）一律不覆盖。`kbStatus` 先调用它，并返回 `initialized`、`empty` 与可执行的 `hint`（空库提示用 `create_resource` 登记已确认事实，没有可信事实不要编造；损坏索引提示人工检查/恢复）。`project_docs`（含只读 `status`）与 `kb` 工具在首次执行时调用初始化；`status` 新增 `kb` 摘要。
3. `scripts/kb-migrate.mjs` 改为按需动态加载私有种子 `./kb-seed.mjs`，缺失时退出码 2 并给出「空库无需迁移、用 create_resource」说明，不再直接抛模块找不到；`scripts/kb-scan.mjs` 缺库提示同步。初始化只建空库，不搬旧数据，也不以种子替代真实项目事实。
4. 回归：`test/test-kb.js` 21 项（自动初始化、幂等、不覆盖已有/损坏索引、空库指引）、`test/test-mount.mjs` 46 项（全新 store 首次 `project_docs status` 后 `kb.initialized=true`、`empty=true`、RESOURCES 为空、`kb status` 同样可用）。包版本 `27.01.01`，`HOST_BUILD` 与 `CLIENT_BUILD` 同为 `20270101-1`。

判据：「约束不能由被约束的 agent 自行改写；agent 可提议停用草案，只有人类能启用或删除。」「非只读操作先由 agent 说明任务，再由人类按能力授予限时授权；授权只来自宿主记录的真实选择。」



### 0.39 异步审批队列（27.01.01，构建 20270101-1）

1. **挂起申请无限期保留。** 移除 `HUMAN_PENDING_TTL_MS` / `pendingTtlMs` 与 `expiresAt`；`prune()` 只清理过期 grant，不再删除 pending。`pending` 只有批准、拒绝、取消或显式 `revoke` 才删除。8/24 小时仍只约束授权有效期。
2. **持久化与恢复。** `createHumanGate({ stateFile })` 把 pending 以 `{version, pending:{agentId:{...}}}` 写入 `<storeDir>/human-gate-pending.json`（`*.tmp` + fsync + rename）；启动时恢复字段完整且 `status==="pending"` 的条目；文件缺失/损坏/字段不全降级为空队列并告警，不阻断挂载。不持久化 active grant，Host 重启授权仍失效。
3. **批准后通知原会话，不重放旧调用。** `onChange` 事件在批准/拒绝/取消时触发：存活会话用 `agent.followup` 投递恢复/终止消息并记录 `delivery`；未加载的会话记 `pending_delivery`，由 `agent/created` 补投一次（幂等）；不自动重放被拦截的旧调用。
4. **人类入口。** 新增 `POST /project-docs/api/human-gate`（沿用 `x-project-docs: 1` 与同源校验）：`{session_id, action:"approve"|"deny"|"cancel", choice:"8h"|"24h", request_id}`；`request_id` 必须匹配当前 pending 的 questionId，否则 409；会话顶部「项目」页展示无限期挂起与批准/拒绝/取消按钮及投递状态。
5. **回归：** `test/test-human-gate.mjs` 22 项（无限期、持久化恢复、损坏降级、批准/拒绝/取消、投递、HTTP 校验、既有死锁修复）；`test/test-session-context.mjs` 5 项；全量 69 个测试文件通过；ESLint / privacy-scan / session-smoke 通过。

### 0.40 超长授权与辅助模型目标偏离审核（27.01.01，构建 20270101-1）

1. **授权档位 8/24 小时。** `lib/human-gate.js` 用 `HUMAN_TTL_8H` / `HUMAN_TTL_24H` 取代旧的 15/60 分钟常量；原生问题选项改为 `允许 · 8 小时` / `允许 · 24 小时` / `不批准`，聊天码兜底改为 8 小时；`POST /api/human-gate` 的 `choice` 接受 `8h`/`24h`（兼容 `8`/`24`）。`test/test-human-gate.mjs` 22 项同步更新。
2. **辅助模型定期质询。** 新增 `lib/drift-review.js`：每 `lightEveryTurns`（默认 6）轮轻度质询（主 agent 顺便答是/否）；每 `heavyEveryTurns`（默认 20）轮重度质询（要求主 agent 下一轮先自审是否偏离原始目标，并记录基线消息 id 防止把旧消息当自审）；每 `auditEveryTurns`（默认 10）轮独立审核，由辅助模型读最近对话与目标返回 `{drift, reason, evidence}`。自审观察取会话历史 `deriveMessages()` 的最后一条 assistant 消息（`agent/pre-step` 的 `payload.messages` 只是新认领的 inbox 消息，不含历史）。
3. **模型来源与降级。** 优先 `ctx.get('auxiliaryModel').select({ id: 'drift-review', defaultModel: 'primary', defaultEffort: 'inherit' })`；不可用时回退主 agent 当前模型；再不可用则跳过并写 `last_error`。模型调用走 `ctx.llm.prepareCall` + `stream`，只读 `text-delta` 与 `finish`；任何错误、超时、无法解析都 fail-open，不误挂起。
4. **一次性偏离纠正（不等人类）。** 判定偏离后 `driftReview.holdFor` 记录 hold（原因、依据、目标、questionId），经 `agent.steer/followup` 通知主 agent「一次纠正：下一次非只读调用会被拒绝一次，随后自动解除，请回到原始目标继续」。guard 只拒绝**下一次**非只读调用一次并在返回拒绝文案后立即 `driftReview.release(agentId, "guard")`；`agent/pre-step` 遇到残留 hold 直接 `release(id, "step")`，所以没有工具调用也不会跨步挂起；只读工具与 `drift_appeal`/`drift_review`/`request_human_approval`/`trace_report`/`retro_report` 始终放行。主 agent 调用 `project_docs_write → drift_appeal` 提交 `reason`；有模型时立即复审：接受则解除并通知「抗辩成立」，拒绝则置 `last_hold.appeal.status = rejected` 后同样解除（只提醒回到目标），无模型/解析失败记为 `awaiting_human` 并同样解除——任何路径都不会把人或模型卡成死锁。`drift_review` 动作只读返回诊断（含 `last_hold`）。
5. **人类入口与 UI。** 新增 `POST /project-docs/api/drift-hold`（`{session_id, action:"approve"|"deny", request_id}`，沿用 `x-project-docs: 1` 与同源校验）；`/api/session` 投影 `drift_review` 与 `pending_requests` 的 `drift-hold` 项；`lib/client.js` 在「项目」页渲染偏离挂起卡片与「同意（已回到正轨）/ 确实偏离 · 提醒回到目标」按钮；卡片的 hold 随着一次性释放而消失，若人类随后才点击，路由返回 200 `outcome: "none"` 并提示「该挂起已自动解除」，不再报 409。`decide("approve")` 解除并通知；`decide("deny")` 同样解除（记录 `last_hold.releasedBy = "human-deny"`），只投递一条「确实偏离、请回到原始目标」的提醒——拒绝不是永久封锁。`status.drift_review` 与 `driftReview: false` 开关同步。
6. **回归：** `test/test-drift-review.mjs` 15 项（状态机、轻/重质询、自审基线、独立审核、一次性拒绝后自动回归、步边界自动解除、抗辩接受/拒绝/无模型均解除、人类异步批准或拒绝均解除、过期卡片 200 none、辅助模型不可用降级、与 humanGate 叠加）；`test/test-session-context.mjs` 6 项；全量 70 个测试文件通过；ESLint / privacy-scan / session-smoke 通过。
7. **边界与死锁检查：** 真实辅助模型调用未在运行中的 Host 上人工验收（插件当前关闭，需重启加载 20270101-1）；偏离审核是流程纪律辅助，不是 OS 安全边界；挂起状态存内存，Host 重启后不保留。所有 hold 出口（guard 一次性拒绝、下一步边界、抗辩三种结局、人类批准/拒绝、`agent/disposed` 清理）都必然解除，`decide` 对已释放的 hold 返回 `no_hold` 而路由转为 200 `none`；`holdFor` 重置 `appeals` 计数；auxiliaryModel/llm 缺失、模型抛错、返回无法解析只记录 `last_error` 且不挂起。


### 0.41 反空转：只读空转也必须被拦住（27.01.01，构建 20270101-1）

1. 实测事故：连续 8 分钟只读调查（成功的 grep / read / run_code 读文件）没有被任何机制拦住。
2. 根因三处：`classifyCall` 把成功的 `run_code` 算成 `progress`；`noteCall` 只在失败/拒绝/等待够多时触发（只读调用 bad=0）；`guardToolCall` 不检查 `progress.blocked`，中断只发提示不拒绝。
3. 修法：代码型宿主成功调用只有出现写入迹象或测试通过才算进展；只读 ≥ 6 次且跨度 ≥ 3 分钟且无进展即中断；`guardToolCall` 在中断时真拒绝（`ask_user_question` 与 `retro_report` 为出口）；偏离审核提示词增加「原地打转」判据。
4. 真进展（写文件 / 写文档 / 测试通过）必须立刻解除中断并清空窗口——旧 `noteCall` 把 progress 记进窗口却保留 `blocked=true`，被拦后真改了东西也永远解不开。
5. 另修三处「写了但没接线」：`scopedBreaker`（README/DISCIPLINE 写了回退开关，`index.js` 从未读取，分桶永远开启；现观察者与 guard 都读 `config.scopedBreaker === false` → scopeKey 强制为空，退回 0.7.0 全局桶）；`typedEvidence`（同样从未读取；关闭时 `verify_deliverable` 不再按 `deliverable_type` 追加 render/same-size 维度）；`lib/build-info.js` 的 `describeFeatures` 把 `claimGuard` 错写成 `claimsGuard`，status 里认领门禁永远显示开。
6. 回归：`test/test-progress-budget.mjs` 27 项、`test/test-behaviour-guards.mjs` 29 项、`test/test-build-info.mjs` 7 项、`test/test-mount.mjs` 47 项、`test/test-breaker-guard.mjs` 8 项、全量 70 个测试文件通过。

### 0.42 全仓功能可用性审计修复：把「写了但没生效」的门禁接上（27.01.01，构建 20270101-1）

1. 背景：用户要求「全仓功能可用性审计 + 反空转修复」。六个子 agent 审计后发现一批「代码存在但实际不生效 / 可绕过」的缺陷，按 P0→P1 修复。
2. P0（门禁失效类）：
   - **交付物契约未判定**：`lib/behaviour-guards.js` 只 `noteWrite` 记账、从未调用 `deliverableVerdict`，`state.deliverable.warned` 永远不置位（死代码）。现在 `guardToolCall` 在写工具上判定，写满 `minFiles` 个纯报告/数据/文档且无代码文件时拦一次并置 `warned`。
   - **riskGuard 被嵌套在 claimGuard 内**：`claimGuard:false` 时风险硬拦（他人认领路径 / 覆盖旧稿 / 共享文件）一并消失。现在 `riskGuard` 独立注册，只受 `riskGuard:false` 控制。
   - **write_doc/append_doc 数字账本 agent.id bug**：`behaviourStateOf(agent.id)` 里 `agent` 是字符串 id，`agent.id` 恒为 undefined，所有会话共用 `anonymous` 账本。改为 `behaviourStateOf(agent)`。
   - **execution.arguments 为 JSON 字符串时全部门禁静默跳过**：新增 `parseArgs(raw)` 统一解析（对象直通、字符串 JSON.parse、其它 `{}`），替换 `index.js` 里所有对象形态判断。
   - **`supervisor:false` 连带关掉十几项独立门禁**：旧实现用 `if (supervisorOn) { ... }` 包住 requireDocsBeforeWrite / timeoutGuard / linkGuard / skillGate / circuitBreaker / proofGate / docNeedGate / estimateGate / sleepGuard / askGuard / behaviourGuards 等。现在只关监督提示上下文（`installSupervisorContext`），其余按各自开关。
3. P1（路由 / 当前 Harness 工具绕过类）：
   - `POST /api/human-gate`、`POST /api/drift-hold` 的 `request_id` 改为必填：空串 400 `missing_request_id`，不匹配 409；`/api/health` 移到 action header 与同源校验之后且只允许 GET。
   - 等待纪律 `notePoll` 接线：同一 `job_output` job 轮询 5 次后第 6 次被拦一次（换 job 重新计；`waitPolicy:false` 关闭）。
   - 新增 `lib/exec-policy.js` 统一提取执行工具命令文本（`command`/`cmd`/`script`/`code`/`script_path`）与写入判定：`fl_bash`、`run_code`、`terminal` 纳入长命令（`BACKGROUND_TOOLS` + `run_code` 专属提示）、睡眠（`setTimeout(..., ms)` 也识别）、窗口状态、断路器分桶（`failureScopeOf`）、重复读去重（只读 `run_code` 不再清空 `seen`）、compiler-first 重读计数（只读 `run_code` 不再 `resetReads`）、风险策略与门禁卡片。
   - `traceHypothesis` 开关生效：`guardAssistantText` 在 `cfg.trace.enabled === false` 时跳过同一假设去重。
   - 偏离审核材料补全：`lib/drift-review.js` 新增 `toolActivityOf(events, { scopesOf })`，审核请求带最近 30 次工具调用指纹（只读/写标注）、连续只读次数与跨度分钟；`index.js` 传入会话 `ownEvents` 与 `requiredScopesFor`；`DRIFT_SYSTEM_PROMPT` 已有「原地打转」判据。
   - 门禁卡片：`readGateCardsSyncResult` 对损坏/形态不对的 `gates.json` 返回 `error`，`index.js` 守卫记一次告警后放行（不再无声当成空卡片）；`gateContextFromTool` 用 `execTextOf` 覆盖 `run_code` 的 `code`。
   - `lib/kb.js` 生成的 CHANGELOG/项目视图改用当前工具名 `kb → action: "record_change" / "create_resource" / "audit"`。
4. 文档小项：`RELEASE-27.01.01.md` 的 `choice:"15m"|"60m"` 改为 `"8h"|"24h"`（兼容 `"8"|"24"`）；`environment-facts` 说明改为「只读取前缀判断类型，不返回也不记录令牌正文」。
5. 回归：`test/test-behaviour-guards.mjs` 32 项、`test/test-mount.mjs` 53 项、`test/test-human-gate.mjs` 22 项、`test/test-drift-review.mjs` 17 项、`test/test-long-command.mjs` 14 项、`test/test-sleep.mjs` 17 项、`test/test-repeat-read.mjs` 16 项、`test/test-circuit-breaker.mjs` 18 项、`test/test-wait-window.mjs` 14 项、`test/test-gate-cards.mjs` 10 项；全量 70 个测试文件通过；ESLint / privacy-scan / `git diff --check` 通过。
6. 未改 / 已知边界：`test-mount` 把「guard 内部抛错 → 放行」固化为契约（fail-open 是有意设计，humanGate 除外）；`test-doc-tree`/`test-gate-cards-client`/`test-client-poll` 仅做源码字符串断言；会话页仍无自动轮询；`hostedCard` 硬编码「已停用」。已安装副本未同步、插件仍停用，运行中的 Host 尚未加载本轮修复。


## 版本记录

| 日期 | 版本 | 改动 | 原因 |
| --- | --- | --- | --- |
| 2026-10-18 | v1 | 建立：新项目建库流程、已有项目自查流程、CAS 写入、收尾验收、归档规则、自我完善 | 多 Agent 并行后需要统一的「接手/开工/收尾」纪律 |
| 2026-10-18 | v1.1 | 增加 §0.1 机制保障：系统提示注入 + 每个新 Agent 首次写文件守卫（拦截一次） | 仅靠提示不够，需要有可感知的自动拦截 |
| 2026-10-18 | v1.2 | 增加 §4.1 长任务台账（`WORKLOG.md` + `append_doc`）；§3 增加追加写入规则 | 刷课等长任务只在聊天里报进度，交接文档里看不到 |
| 2026-10-18 | v1.3 | 增加 §0.2 思考收束：每段思考后先写加粗「**下一步：…**」再调工具；一次思考只推进一步；系统提示注入同步 | 思考过长、工具调用密集，人跟不上 Agent 正在做什么 |
| 2026-10-18 | v1.4 | §0.2 增加「批量调用先写 `**本批：…**`」 | 高速连发工具时，单步「下一步」不够表达整串操作为了什么 |
| 2026-10-19 | v1.5 | §0.1 守卫从「首次写文件」提前到「首次任意工具调用」（`disciplineGuardMode: early`），状态持久化、历史回看、子代理放行 | 原守卫太晚：Agent 常已用 bash/脚本写了一堆东西才被提醒 |
| 2026-10-19 | v1.6 | 新增「占用认领」：list_claims 先查、claim_work 登记（带过期租约）、release_claim 收工释放；列表与文档页可视化活跃认领 | 两个并行的网盘 Agent 直到开始推送才发现对方（m01560） |
| 2026-10-19 | v1.7 | §0.1 新增「无认领禁写守卫」（`claimGuard`）：项目有他人活跃认领时直接拒绝本会话写操作/跑命令，提示里带对方 agent → scope；无认领时首次写操作提示一次 | 只登记认领仍可被绕过：Agent 不看清就动手，需要硬门禁在写之前拦住 |
| 2026-10-19 | v1.8 | 新增 §0.3 文档监督：每 Agent 动态运行时提醒（未读 / 25 分钟未复查 / 2 小时未整理）+ `requireDocsBeforeWrite` 读文档前禁写门禁；开发背景必须写进项目文档 | 改进 TCP 性能的 Agent 不知道项目在校园网内网，说明「忘了读文档」需要机制兜底（m02063） |
| 2026-10-19 | v1.9 | 新增 §0.4 先查历史：`search_docs` 检索现役+归档文档、`find_tools` 查公共工具库，零命中才从头研究并回写结论；系统提示与监督提醒同步加「别重复发明轮子」 | Agent 反复重提已归档 / 已解决的旧问题，浪费 token 重新推一遍（m02239） |
| 2026-10-19 | v2.0 | 新增 §0.5 认领即协作：claim_work 用 claim_id 更新 progress / next_step 并续租、post_message 支持 to 指向对方、list_claims 多认领时给协作提示、监督者周期性「协作提醒」；系统提示加 3b 条 | 用户反馈认领变成「各占一块地、老死不相往来」，同项目并行 agent 不通报进度、互相覆盖（m02430） |
| 2026-10-21 | v2.1 | 新增 §0.6 效率纪律：并发 → 更快的等价做法 → 才等待；超时压到秒级、长任务转后台；§0.1 增加超时守卫与慢调用提醒；§4.1 补「长任务一律后台跑」 | Agent 普遍预设分钟级超时、原地等完，是开发速度的主要浪费（用户要求减少超时等待、加快开发速度） |
| 2026-11-01 | v2.2 | 新增 §0.7 交付纪律：① 端到端证据链（`verify_deliverable` + `proofGate` 回合拦截）② 链路三问（`linkGuard`）③ 死循环断路器（`circuitBreaker` + `trace_report`）④ 打包完整性核验（`bundle_check`）；并修正 proofGate 的时间单位 bug（ISO 字符串 vs epoch 毫秒导致过期证据永远通过）与断路器的失败判定 bug（shell 失败时 `isError` 恒为 false） | 用户四条建议：没发真实请求就报「已修复」；凭空脑补客户端行为、改了本地以为 VPS 就生效；同一问题反复试探耗光耐心；打包整块目录漏掉（m02560） |
| 2026-11-30 | v2.3 | 新增 §0.8 长命令不占前台（`longCommandGuard`）并写明与 §0.6 的分工：效率纪律管「别用大超时硬等」、长命令纪律管「前台随时能插话」；同时修项目归属门禁误拦 `create_project` / `trace_report` 导致「建项目」与「解断路器」互锁 | 用户反馈工具调用期间完全沉浸、想追问只能强制终止任务（要求超 30 秒自动转后台）；实测插件无法接管执行器，只能用纪律 + 打回一次实现同等效果 |
| 2026-12-01 | v2.4 | 新增 §0.9 项目归属收紧：①唯一匹配也从「静默放行」改为「必须问一次」②`project_docs_write` 增加写入目标校验（绑 A 写 B 被拦）③`create_project` 拒绝 root 与已有项目重叠（`root_overlap`）④建项目后自动绑定会话；`HOST_BUILD` 升到 `20261201-1` | 用户另一台设备实测：AI 自主挑了不相干项目，并把新项目 root 指进旧项目目录，两个项目在磁盘上耦合（m07297） |
| 2026-12-04 | v2.5 | 新增 §0.10 报错先看编译器（`compilerFirstGuard` / `compilerFirstBlocks`）：语法错后拦「逐字读代码」，同一文件无命令重读第 3 次也拦，各 5 次预算 |
| 2026-12-04 | v2.6 | 新增 §0.11 重复读取拦截（`repeatReadGuard` / `repeatReadBlocks`）与工具台账（`project_docs → tool_stats`）；`HOST_BUILD` 升到 `20261204-2` | 用户要求从「减少调用次数 / 降低延迟 / 减少工具依赖 / 度量先行」里挑能落地的做，实测插件接不了工具执行器，只能做度量、去重与纪律 |
| 2026-12-06 | v2.7 | 新增 §0.13 时长估计只认「数字 + 单位」：`extractEstimates` 加左侧边界（不能紧贴字母/点/冒号/斜杠/`@`/`-`）、`MAX_PLAUSIBLE_MINUTES = 两周` 之外的荒谬值丢弃、拦截文案回引「识别到」的原话；`HOST_BUILD` 升到 `20261208-1` | 计划可见性门禁把发布报告里的提交号与字节数读成「大约 1450824 小时」，连续两次打断正常对话；用户要求「必须要修」 |
| 2026-12-07 | v2.8 | 新增 §0.14 模型指纹：系统提示尾部一行 `mf-xxxxxx` 标识"这段上下文是哪个模型写的"，换模型时区分"客观事实可继承 / 主观判断不默认沿用"，变更写 `.model-ledger.jsonl`，`project_docs → status` 可查；另外发布令牌支持 `<DSH_HOME>/secrets/github.token` 文件投放，换密钥不必把密钥贴进对话 | 一个会话里换模型时，新模型无法判断上层结论是谁下的、该不该沿用；密钥贴进对话就进了上下文 |
| 2026-12-08 | v2.9 | 新增 §0.15 低级错误靠机制（行为门禁）：`lib/behaviour-guards.js` 聚合九项（无进展预算、复盘去重、重启/补丁预算、等待纪律、窗口状态、schema 契约、交付物完整性、数字账本、机器取证 `checks`）；`HOST_BUILD` 升到 `20261210-1` | 用户在另一台设备留了整整一轮模型日志（七类低频但成串出现的错误 + 每类「为什么现有门禁没抓住」），要求不再靠提醒（m09089） |
| 2026-12-08 | v3.0 | 新增 §0.16 结论优先：门禁回执改为记账、下一轮回复最前面一行带出（`lib/conclusion-first.js`），五处 `steer` 换成 `noteGate`；数字账本从助手文本侧移到 `write_doc`/`append_doc` 侧（`guardDocumentNumbers`）；`HOST_BUILD` 升到 `20261211-1` | 用户反馈：门禁在结论之后才要求补审查/证据，人看到的常常是一轮「没通过」的回执而不是结论，要看结论得往上翻很久（m09691） |
| 2026-12-09 | v3.1 | 新增 §0.17 空转必须能解锁：`project_docs_write` 增加第 12 个 action `retro_report`（三段式 attempts / hypothesis / next_approach，缺段点名、换汤不换药被拒、三次后交回人类），并加进项目归属门禁豁免；推进判据改为「读白名单外一律算推进」、测试失败输出记中性；修 0.5.1 的 P0 回归（`behaviourStates` 声明在门禁块内 → `write_doc`/`append_doc` 必抛 `behaviourStateOf is not defined`）；`HOST_BUILD` 升到 `20261212-1` | 另一台设备实测死锁：被判无进展后唯一出口 `acceptRetro` 没有任何工具入口，要求交复盘却无处可交；同一 agent 所有改动都在 `run_code` 内，progress 恒为 0 必然触发（m09946） |
| 2026-12-12 | v3.2 | 新增 §0.18 grill 门禁（`lib/grill.js`：写产品代码前必须先落 `SCOPE.md`；1–3 个带推荐选项的问题＝目标 / 明确不做 / 验收；写文档本身与子 agent 豁免，否则自锁）与 §0.19 脚本配给（`lib/script-ration.js`：只差常量的复制脚本相似度 ≥0.85、同会话第 3 个脚本被拦；`no-param-merge: <理由>` 可声明例外；`lib/src/test` 内的 js/ts 不算一次性脚本）；两条由 `lib/behaviour-guards.js` 聚合，开关 `grillGate` / `scriptRationGuard`（`behaviourGuards:false` 一并关）；`HOST_BUILD` 升到 `20261214-1` | 用户要求「借鉴 grill-with-docs，用提问限制 agent、防幻觉自行扩工作量」，并新增纪律「不得编写过量脚本」（事故原型：只为改图片生成数量就写 gen-100 / gen-200 两份）（m11786，本轮在 grill 里已放行） |
| 2026-12-18 | v3.4 | 新增 §0.21 误拦之后（0.8.1）：门禁消息首行 `【nextAction】` 置顶；断路器只认项目消费端源码（读门禁插件源码不计证据 + 一次性警告）；`verify_deliverable` 缺项逐条补法模板 + 可复制调用（`verifyFailureMessage`）；认领自判 `self` 不再误报「还没有任何活跃认领」；`traceExampleCall` / `claimExampleCall` 给出可复制调用；修 `test-version-routes` 固定 200ms 等待的时序抖动；`HOST_BUILD` 升到 `20261218-1`；版本 0.8.1；`npm test` 补挂 5 套漏登记套件（53 套 / 848 项） | 0.8.0 上线后实测：解锁动作埋在长文案末尾、缺证据只说维度不说怎么补、读门禁插件源码被当成消费端 trace；用户要求把「被拦之后怎么恢复」做到不用猜 |
| 2026-12-22 | v3.5 | 新增 §0.22 认领人记忆跨重启恢复（0.8.4）与 §0.23 日志 `arguments` 为 JSON 字符串（0.8.5）：`claimHistoryOf` / `claimedAgentsFromHistory` 解析字符串参数；`test-claim-restart-084.mjs` 扩到 10 项；`HOST_BUILD` 升到 `20261222-3`；版本 0.8.5 | 0.8.4 重启后真实 Host 仍误拦自己认领内的文件：日志 `tool/call` 的 `arguments` 是 JSON 字符串，修复只在单测对象形状上生效 |
| 2026-12-17 | v3.3 | 新增 §0.20 可恢复门禁（0.8.0）：风险分级 `lib/risk-policy.js`（hard/soft/read，规则 ID，只看路径/操作/认领）；认领可机读 `paths`；断路器按「Agent×规则×目标」分桶 + `trigger_id` 单步解锁 + curl/wget 只读判定 + 参数校验失败 soft；用户确认持久化 `lib/confirmations.js`；按 `deliverable_type` 验收 `lib/evidence-policy.js`（deck 要 render + 同尺寸对照，`trace_report` 要 trigger_id）；链路提醒收紧；`HOST_BUILD` 升到 `20261217-1`；版本 0.8.0；`npm test` 补挂 grill / script-ration / evidence-policy 三套件（47 套 / 774 项） | 用户试用反馈（m12398）：门禁擅长检查「有没有走流程」、不擅长判断「流程是否在防止眼前的错误」，误拦后没有恢复路径（一次文档查找失败锁整项任务、用户回「继续」仍被拦、PPT 交付物被要 HTTP 状态行）；同时 0.7.0 的 `trace_report` 只要文本里有「文件:行号」就能解锁，证据验收对非部署交付物失真 |
| 2026-12-25 | v4.1 | 新增 §0.24 宿主兼容层（26.12.25）：`lib/host-compat.js` 统一服务读取、工具/路由/提示词注册与事件监听保底，`status.host_compat` 报告降级；修 `safeGuard` 在 `ctx.effect` 下返回普通对象导致 Cordis `TypeError: Invalid effect`（改为返回 disposer 函数）；修 `safeOn` 缺 `ctx.on` 的 TDZ；路由显式 `auth:"required"` 并声明 `engines.dsh >=0.2.3`；新增 `test-host-compat.mjs` 14 项与 `test-host-compat-mount.mjs` 6 项，全量 59 个测试文件通过；`HOST_BUILD` 升到 `20261225-1`；版本 `26.12.25` | DSH 大版本更新需要宿主 API 保底；真实 Host enable 曾因 `Invalid effect` 失败，mock 未覆盖 Cordis 返回值契约 |
| 2026-12-25 | v4.2 | 新增 §0.25 防失忆存储定位（26.12.25-hotfix.1）：`lib/store-locator.js` 写稳定指针 `~/.dsh/project-docs-store.json`，配置丢失且默认库为空时回退指针库；`status` 暴露 `store_source` 与 `store_pointer_file`；新增 `test-store-locator.mjs` 5 项、mount 扩到 7 项，全量 60 个测试文件通过；`HOST_BUILD` / `CLIENT_BUILD` 升到 `20261225-2`；版本 `26.12.25-hotfix.1` | DSH 致命恢复重命名 `cordis.patch.yml` 后插件静默落到空默认库，看起来像全部失忆；真实库仍在原目录 |
| 2026-12-25 | v4.3 | 新增 §0.26 机械提醒（原误标 `26.12.26`，已作废；内容并入 `26.12.25-hotfix.2`）：`lib/environment-facts.js` 与 `lib/mechanical-reminder.js`；`status.environment_facts` 暴露凭据/git/profile 事实；GitHub 401/403 给候选令牌提示；重启 Host 或写 `cordis.patch.yml` 前要求 profile 备份与隔离 worktree；发布脚本支持 `GITHUB_TOKEN_FILE` 与 classic 令牌回退；新增 `test-mechanical-reminder.mjs` 9 项、mount 扩到 8 项，全量 61 个测试文件通过；原误标构建 `20261226-1` 已作废 | 用户指出 classic PAT 早已存在却被漏掉、隔离环境也忘记建立——这类环境事实需要机械扫描与动作前提醒，不能靠记忆 |
| 2026-12-25 | v4.4 | 新增 §0.27 分层记忆最小闭环（`26.12.25-hotfix.2`）：`lib/memory-ledger.js` L1 事实账本与 supersede 链、`lib/memory-recall.js` L4 召回、`lib/context-card.js` L3 状态卡、`lib/memory-observer.js` 压缩事件观测；`project_docs` 新增 `remember` / `recall`，`status.memory_compaction` 汇总宿主压缩事件；新增 `test-memory-layers.mjs` 12 项、mount 扩到 9 项，全量 62 个测试文件通过；`HOST_BUILD` / `CLIENT_BUILD` 升到 `20261225-3`；原误标版本 `26.12.27` / 构建 `20261227-1` 已作废 | 用户指出机械提醒仍是头痛医头，要求从根上解决压缩引起的大规模失忆；先把关键事实从一次性摘要里拿出来，变成可追溯、可召回、可失效的账本 |
| 2026-12-25 | v4.5 | 纠正版本命名：`26.12.26` 与 `26.12.27` 均为错误日期，已作废；本次统一发布为 `26.12.25-hotfix.2`（构建 `20261225-3`）；旧 tag `v26.12.26`、`v26.12.27` 保留为历史并标注作废 | 用户指出版本号跳到 27 号，违反 CalVer `YY.MM.DD` + 同日 `-hotfix.N` 规范 |
| 2026-12-25 | v4.6 | 新增 §0.28 命名硬校验与门禁卡片（`26.12.25-hotfix.3`）：`lib/naming-policy.js` 校验 CalVer/上海时区/同日 hotfix 序号/构建号一致性；`scripts/release.mjs` 默认强制校验并加载项目版本命名卡片；`lib/gate-cards.js` 支持五类正则门禁卡片，`save_gate_card` / `remove_gate_card` / `list_gate_cards` 可管理，运行时 `safeGuard('gate cards')` 执行；`rule` 事实常驻状态卡；新增 `test-naming-policy.mjs` 10 项、`test-gate-cards.mjs` 6 项、mount 扩到 10 项，全量 64 个测试文件通过；`HOST_BUILD` / `CLIENT_BUILD` 升到 `20261225-4` | 用户指出上次只改了版本号、没有阻止同类命名错误再发生；要求把规范做成可检索的规则事实与可增殖的门禁卡片 |
| 2026-12-25 | v4.7 | 新增 §0.29 status 无损 JSON（`26.12.25-hotfix.4`）：`lib/memory-observer.js` 的 `lastAt` 无事件时返回 `null`，`status.memory_compaction` 兜底 `null`；`test-host-compat-mount.mjs` 新增 JSON 往返断言（11 项）；`HOST_BUILD` / `CLIENT_BUILD` 升到 `20261225-5` | 真实 Host 20261225-4 实测 `project_docs status` 报 `value is not lossless JSON`（`lastAt: undefined`） |
| 2026-12-25 | v4.8 | 新增 §0.30 环境事实路径修复（`26.12.25-hotfix.5`）：`dshHomeOf` 缺 `DSH_HOME` 时回落 `~/.dsh`；`status.environment_facts.cwd` 与机械提醒 guard 使用会话绑定目录；新增 2 项测试（mechanical 10 项、mount 12 项）；`HOST_BUILD` / `CLIENT_BUILD` 升到 `20261225-6` | 真实 Host 20261225-5 验收发现 `environment_facts` 显示用户主目录下的 `secrets`、profile patch `exists:false` 且 cwd 为 Host 进程目录 |
| 2026-12-25 | v4.9 | 新增 §0.31 recall 无损 JSON（`26.12.25-hotfix.6`）：`lib/memory-ledger.js` 的 `applySupersedes` 将 `supersededBy` 缺省改为 `null`；`test-memory-layers.mjs` 新增无损 JSON 断言（13 项）；`HOST_BUILD` / `CLIENT_BUILD` 升到 `20261225-7` | 真实 Host 20261225-6 写入事实后调用 `recall` 报 `value is not lossless JSON` |
| 2026-12-26 | v5.0 | README 重构与 `26.12.26-hotfix.1`：动态 release 徽章、官方 powered-by 文末徽章、动作/配置/测试计数同步；隐私扫描器允许本仓库公开 slug、README 安装示例单行化；`test-store` 临时目录按 pid+时间戳隔离；`HOST_BUILD` / `CLIENT_BUILD` 升到 `20261226-2` | 用户要求尽快出可用版：旧版本徽章失效、README 与 65 个测试文件/15 个写动作不一致、并行测试竞争导致 smoke 误失败 |
| 2026-12-26 | v5.1 | 新增 §0.33 质量门与对外表述（`26.12.26-hotfix.2`）：README/package 改为「流程可审计」「机械辅助」，补安全模型与跨平台范围；引入 ESLint 10（`npm run lint` 纳入 CI 与 prepublishOnly）；修计划门禁有效确认时 `noteGate` 的 `ReferenceError` 并补回归；版本 `26.12.26-hotfix.2`，构建 `20261226-3` | 用户反馈与审计：不应把启发式门禁说成可验证正确性；缺少公开 CI 与静态检查；确认复用路径存在未测试的运行时回归 |
| 2026-12-28 | v5.2 | 新增 §0.34 人类确认码（`26.12.28`）：`lib/human-gate.js` 只认宿主标记的真实用户消息（`source.kind === "user"` + `rpcId`）；`humanGate` 默认开，非只读白名单之外首调先绑定项目、逐次按工具名和完整参数指纹签发 6 位一次性确认码；旧自写绑定和旧进程绑定失效；`status.human_gate` 报告是否安装；`describeFeatures`、README 安全边界与发布说明同步；`test/test-human-gate.mjs` 扩展为 15 项并覆盖 PTC 嵌套继承与外层结束吊销；`lib/risk-policy.js` 过滤 MIME、正则与中文斜线并只按 `node -e` 写入 API 提取目标，`test-risk-policy.mjs` 17 项；构建 `20261228-1` | 用户实测 agent 写「用户已同意」即可骗过计划门禁、用 `pwsh`/`run_code` 绕过文件门禁、可自认项目并改绑；要求「尽可能麻烦人类用户」以免浪费；首次发布因 PTC 嵌套调用死锁撤回，修复继承并复测 |
| 2026-12-29 | v5.3 | 新增 §0.35 门禁卡人类掌控（`26.12.29`）：agent 的 `save_gate_card` 只写停用草案且不可覆盖，`remove_gate_card` 恒拒；人类在项目详情页「门禁卡」子页面新增、编辑、启停、删除；人类路由校验同源面板头，命中提示指向人类入口；新增 `test-gate-cards-client.mjs` 7 项、门禁卡与挂载测试更新，全量 67 个测试文件；`HOST_BUILD` / `CLIENT_BUILD` 升到 `20261229-1` | 用户指出 agent 能自行写门禁卡等于绕过门禁；要求门禁卡只能由人类掌控 |
| 2026-12-30 | v5.5 | 新增 §0.37（`26.12.30-hotfix.1`）：`conversation.view` 会话顶部「项目」标签页 + `GET /api/session` + `lib/session-context.js`；侧栏移除门禁卡；挂起申请保留 24 小时、授权仍从回答时刻起算；`test/test-session-context.mjs` 5 项、`test/test-human-gate.mjs` 13 项；构建升到 `20261230-2` | 用户指出侧栏项目文档页过臃肿，要求会话顶部按轨迹/统计同款展示当前项目、门禁卡、生效授权与挂起申请，且离开回来后能处理 |
| 2026-12-30 | v5.4 | 新增 §0.36 任务级人工授权（`26.12.30`）：`lib/human-gate.js` 改为 `request_human_approval` + 原生 `ask_user_question` 三选项（15/60 分钟/拒绝），按 `edit`/`shell`/`docs`/`coordinate` 能力授权、只存内存并按宿主真实回答校验；`compress`/`decompress` 回归只读白名单；`test/test-human-gate.mjs` 12 项、门禁卡测试 8 项；撤回 `v26.12.28-hotfix.1`、`v26.12.29` 的 GitHub Release（对应 tag 亦已删除）；`HOST_BUILD` / `CLIENT_BUILD` 升到 `20261230-1` | 用户实测逐次确认码太难用，明确要求改为任务级人工授权并关闭 `humanGate` 直至新版可用 |
| 2027-01-01 | v5.6 | 新增 §0.38（`27.01.01`）：`ensureKbInitialized` 在首次 `project_docs` / `kb` 调用时建空索引与空 CHANGELOG，`kbStatus` 增 `initialized` / `empty` / 提示，`kb-migrate` 缺私有种子时优雅退出 2，README 增空库指引与任务级授权文案；`test-kb` 21 项、`test-mount` 46 项；构建 `20270101-1` | 用户报告其他机器安装后没有自动创建 kb、agent 对 kb 一问三不知；深查根因是公开包无迁移种子且只读调用不初始化 |
| 2027-01-01 | v5.7 | 新增 §0.39（`27.01.01`，构建 `20270101-1`）：异步审批队列——挂起申请无限期保留并持久化到 `human-gate-pending.json`、Host 重启恢复、批准/拒绝/取消经 `agent.followup` 通知原会话、新增 `POST /api/human-gate` 与项目页按钮；`test/test-human-gate.mjs` 22 项；全量 69 个测试文件通过 | 用户指出 24 小时挂起与前台等待使 humanGate 变成必须盯屏，无法睡觉；要求改成可睡眠的异步审批 |
| 2027-01-01 | v5.8 | 新增 §0.40（`27.01.01`，构建 `20270101-1`）：授权档位改为 8/24 小时；新增辅助模型目标偏离审核（轻/重质询、独立审核、一次性偏离纠正、抗辩、人类异步审批路由、UI 卡片与 fail-open 降级）；默认阈值 6/20/10；`test/test-drift-review.mjs` 15 项；全量 70 个测试文件通过 | 用户要求超长授权（睡觉不必每小时醒）并落地 handoff 的辅助模型审核；随后要求默认 6/20/10 且偏离后不等待人类、自动回归正轨 |
| 2027-01-01 | v5.9 | 新增 §0.41（`27.01.01`，构建 `20270101-1`）：反空转——成功的只读 `run_code`/`pwsh` 不再算进展，只读 ≥6 次且跨度 ≥3 分钟且无进展即硬中断，`guardToolCall` 在中断时真拒绝（`ask_user_question` 与 `retro_report` 为出口），偏离审核提示词增加「原地打转」判据；`test/test-progress-budget.mjs` 27 项、`test/test-behaviour-guards.mjs` 29 项；全量 70 个测试文件通过 | 用户实测 8 分钟只读空转未被任何机制拦住 |
| 2027-01-01 | v5.10 | 新增 §0.42（`27.01.01`，构建 `20270101-1`）：全仓功能可用性审计修复——交付物契约接线、riskGuard 独立、数字账本按 agent 隔离、arguments 字符串兼容、`supervisor:false` 只关监督提示；`/api/human-gate` 与 `/api/drift-hold` 的 request_id 必填、`/api/health` 只读 GET 且过鉴权；`notePoll` 轮询接线；新增 `lib/exec-policy.js` 让 `fl_bash`/`run_code` 不再绕过长命令/睡眠/重读/断路器分桶；`traceHypothesis` 开关生效；偏离审核带工具调用指纹与耗时；损坏 gates.json 告警；kb 旧工具名更新 | 六个子 agent 审计发现「写了但没生效 / 可绕过」的缺陷 |
