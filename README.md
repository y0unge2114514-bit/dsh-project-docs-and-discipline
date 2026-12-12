# dsh-project-docs

[![](https://img.shields.io/badge/powered_by-dsh-4D6BFE?style=flat-square&logo=deepseek&logoColor=white)](https://github.com/deepseek-ai/deepseek-harness)
[![](https://img.shields.io/badge/version-0.7.0-4D6BFE?style=flat-square)](docs/RELEASE-0.7.0.md)
[![](https://img.shields.io/badge/license-MIT-green?style=flat-square)](LICENSE)
[![](https://img.shields.io/badge/plugin-dsh_local-success?style=flat-square)](package.json)

多 Agent 协作文档中心，为 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 提供**可验证的编程纪律**。

多个 Agent 并行改同一个工作区时，「谁读了文档、谁在改哪块、结论有没有证据」通常靠自觉。这个插件把这些变成流程里绕不过去的约束：项目文档库管上下文，统一信息库管共享事实，门禁管动作。

## 安装

通过插件管理器装本地目录或包名：

```js
plugin_manager({ action: "install_bundle", target: "C:\\path\\to\\dsh-project-docs" })
```

装完写进 profile 的 `cordis.patch.yml`，然后**重启 DSH**（Host 半只在进程启动时加载）：

```yaml
- id: project-docs
  name: '@local/dsh-project-docs'
  config:
    storeDir: ''            # 留空回退 <DSH_HOME>/project-docs，或设 DSH_DOCS_STORE
    disciplineGuard: true
    claimGuard: true
    proofGate: true
    projectBinding: true
```

## 两个工具面

| 工具 | action |
| --- | --- |
| `project_docs`（读） | `list_projects` `list_docs` `read_doc` `search_docs` `list_messages` `find_tools` `list_claims` `status` `tool_stats` |
| `project_docs_write`（写） | `write_doc` `append_doc` `post_message` `register_tool` `create_project` `bind_project` `claim_work` `release_claim` `verify_deliverable` `trace_report` `retro_report` `bundle_check` |
| `kb`（统一信息库） | `status` `list` `get` `history` `view` `create_resource` `record_change` `audit` `gate` `refresh_views` |

## 核心概念

**1. 项目文档库**：每个项目一份 `PROJECT.md`（是什么 / 入口 / 现状）与 `COLLAB.md`（红线 / 占用 / 不要回退的修复），另有凭证区、双留言板、公共工具库、带租约的认领。防覆盖靠两条：留言板 append-only（每贴一个不可变文件），文档 compare-and-set（覆盖必须带 `read_doc` 的 `base_hash`）。

**2. 统一信息库**：共享资源只有一个真相源。同一台机器、同一批端口、同一块盘被多个项目依赖时，各自记一份就会出现「A 设缓存 40G，B 划走 5GB，下一个 Agent 仍按 40G 规划」。

- 改值必须 `record_change`，带 `author` + `reason`（≥8 字）+ `projects`，旧值原样留档，CHANGELOG 自动生成；
- 修订只追加（`O_EXCL`），`expect_revision` 不符即拒绝；
- 每完成一个阶段必须 `audit` 核对，否则 `gate` 拒绝；
- 两个项目文档说法不一致时**不自行择一**，标「待人工裁定」交人类。

**3. 协作**：动手前 `list_claims` 看有没有人撞车 → `claim_work`（agent / scope / ttl）登记 → 里程碑更新进度 → 收工 `release_claim` 并写 handoff。同项目多认领时双方必须互相留言，不是各占一块。

**4. 证据与断路器**：说「已完成」前要 `verify_deliverable`；给了 `checks` 插件会自己 stat / md5 / 发 HTTP 观测（`file` / `same` / `http`，不通就写 `"expect": "unreachable"`）。**登记只核对证据文字是否完整，不判断真假**——汇报时说明证据是自陈的。同一失败连续 2 次触发断路器，须 `trace_report` 提交消费端「文件:行号」调用栈才解锁。

## 门禁一览

| 门禁 | 拦住什么 |
| --- | --- |
| 读文档 / 认领 | 没读 `PROJECT.md`、`COLLAB.md` 就写；他人认领期间写入 |
| 项目归属 | 路径归属有歧义时强制问一次，之后记入 `bindings.json`；写入目标与绑定不符也拦 |
| 提问与计划 | 提问不带选项；按时长档位该给计划却没给 |
| 等待 / 长命令 / 超时 | 前台 `sleep` >5s；预计 >30s 的命令没带 `run_in_background`；`timeoutMs` >120s |
| 重复读 / 编译器优先 | 文件没变过又重读；刚报语法错却逐字读代码 |
| 证据 / 断路器 | 无证据宣称完成；同种失败 2 次跳闸 |
| 行为门禁（十一项） | 无进展空转、复盘换汤不换药、同文件反复改、`job_output` 长阻塞、schema 列名不在账本、交付文件数不足、文档数字与实测不符、复制脚本 |

行为门禁总开关 `behaviourGuards: false`，也可单项关（如 `numberLedger: false`）。完整规则见 [docs/DISCIPLINE.md](docs/DISCIPLINE.md)。

## 0.7.0：先对齐边界，再动手

**grill**：会话里第一次写产品代码前，必须先问 1–3 个带推荐选项的问题（目标 / 明确不做 / 验收），答案落成项目文档 `SCOPE.md` 四节（本轮目标 / 明确不做 / 验收标准 / 决策记录）。写文档本身与子 agent 豁免；契约变了用 `append_doc` 追加，不重问。开关 `grillGate`。

**脚本配给**：源码规范化后与本次会话已写脚本比行级 shingle 相似度，≥ **0.85** 视为复制（只差一个常量）→ 拦；同会话第 **3** 个新脚本 → 拦；确实要拆开就在首行写 `no-param-merge: <理由>`；`lib/ src/ test/` 里的 js/ts 算产品代码。开关 `scriptRationGuard`。

正确做法永远是一个脚本、数量做参数（`gen(n)` / `--count n`），或一个配置数组循环所有取值。

## 常见坑

| 现象 | 原因 / 做法 |
| --- | --- |
| 改了代码像没改 | 插件有两半：Client 半（`lib/client.js`）刷新页面即生效；Host 半（`lib/index.js` 及门禁模块）**只在 DSH 启动时加载**。改 Host 半要递增 `lib/build-info.js` 的 `HOST_BUILD` 并重启，再用 `project_docs → status` 看 `build_match` |
| 发版报 `src refspec ... does not match any` | 历史 tag 全靠手工建，脚本原先只查远端。现流程自己创建本地注记 tag（`create-tag` 步骤） |
| 中文文件被写坏 | 含中文的 `.md/.js/.mjs` 别用 PowerShell `Get-Content`/`Set-Content`（写 BOM、按 ANSI 转码）；用编辑工具、Node，或 `[IO.File]::WriteAllText` + `UTF8Encoding($false)` |
| 检测不到新版本 | Node 只信自己打包的根证书，装过审计代理的机器上 `fetch` 必败；`/api/version` 会自动回退系统 `curl --ssl-no-revoke`，结果里 `via` 字段说明来源 |

## 自检与开发

```bash
npm test                  # 45 个测试文件 / 726 项
npm run privacy           # 隐私扫描（15 类，0 命中才能提交）
npm run check             # privacy + test
node scripts/verify-integrity.mjs snapshot      # 批量改动前的快照
node scripts/kb-scan.mjs                        # 跨项目一致性体检
npm run release                                 # 发布，默认 dry-run
```

发布：`npm run release -- --yes` 依次推 main → 建 tag → 推 tag → 建 Release → 回读核对，任一步失败即停。令牌不接命令行参数，读 `GITHUB_TOKEN` 或 `<DSH_HOME>/secrets/github.token`；curl 一律 `--fail-with-body` 并要求响应含 `id` / `html_url`——只看退出码会把 HTTP 500 读成成功。

## 主要配置

| 字段 | 默认 | 说明 |
| --- | --- | --- |
| `storeDir` | 空 | 文档库根目录；留空回退 `<DSH_HOME>/project-docs` |
| `disciplineGuard` / `disciplinePrompt` | `true` | 首次工具调用拦一次 / 注入纪律段落 |
| `claimGuard` | `true` | 他人认领期间拒绝写入 |
| `projectBinding` | `true` | 首次写操作前确认项目归属 |
| `docNeedGate` / `askGuard` / `estimateGate` | `true` | 问已有背景 / 提问无选项 / 计划档位不符 |
| `longCommandGuard` / `timeoutGuard` / `sleepGuard` | `true` | 前台长命令 / 超时参数过大 / 前台长暂停 |
| `repeatReadGuard` / `compilerFirstGuard` | `true` | 重复读 / 报错后逐字读代码（各 5 次预算） |
| `proofGate` / `circuitBreaker` | `true` | 无证据宣称完成 / 同种失败 2 次跳闸 |
| `conclusionFirst` | `true` | 门禁回执记账 ≤5 条，下一轮回复最前面一行带出 |
| `behaviourGuards` | `true` | 行为门禁总开关（十一项） |
| `grillGate` / `scriptRationGuard` | `true` | 0.7.0 两条新门禁 |
| `subagentTeam` | `true` | 子 agent 预算提示（上限 4；只提醒，不创建/销毁） |
| `modelFingerprint` | `true` | 系统提示尾部标出当前模型指纹 |

其余字段见 `lib/index.js` 的配置 schema。

## 目录

```
lib/index.js             Host 半：路由、工具注册、门禁（最大一块）
lib/store.js             文档库存储（纯 Node）
lib/kb.js                统一信息库
lib/client.js            侧边栏面板（浏览器半）
lib/behaviour-guards.js  十一项行为门禁的聚合层
lib/grill.js             0.7.0 对齐门禁
lib/script-ration.js     0.7.0 脚本配给
scripts/                 自检与发布
test/                    45 个测试文件
docs/                    详细纪律与实现记录
```

数据布局：`<storeDir>/projects/<id>/`（`project.json`、`docs/{project,collab,credential}/`、`board/`、`tools/`、`claims/`、`archive/`）与 `<storeDir>/kb/`（`RESOURCES.json`、`rev/`、`changes/`、`views/`）。

## 许可

[MIT](LICENSE)

实现细节与历史事故分析见 [docs/IMPLEMENTATION.md](docs/IMPLEMENTATION.md)。
