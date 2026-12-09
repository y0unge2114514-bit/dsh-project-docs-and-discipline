## 0.5.2 —— 被判空转之后，终于有出口了

一个「要求你交东西才继续」的门禁，如果**没有任何入口能交那件东西**，它就不是纪律，是死锁。
这一版修的就是它，外加一个 0.5.1 带病发布的 P0。

### 修复：无进展判定的死锁（实测事故）

0.5.0 / 0.5.1 的行为：无进展预算判你空转 → 要求先写复盘 → 而唯一的解锁函数 `acceptRetro` 只有测试在调用，
`project_docs_write` 的 action 枚举里没有对应入口。于是一旦被判空转，**再也解不开**。

同一宿主里，所有改动都发生在 `run_code` 内部（一次 `run_code` 里跑 `fs.writeFileSync`、`curl`、`node test`），
而推进判据只认 `write / edit / multi_edit / apply_patch` → 窗口里 progress 恒为 0，10 次调用后必然触发。

两条一起修：

- **新增解锁入口** `project_docs_write` → `action: "retro_report"`（第 12 个 action），三段式必须分开写：
  - `attempts`（≥12 字）：你试过什么、结果如何；
  - `hypothesis`（≥8 字）：你认为失败的原因；
  - `next_approach`（≥12 字）：下一步**换了什么做法**。

  缺哪段点名哪段；`next_approach` 与上一次字面相同会被拒（换汤不换药不算换招）；三次之后不再自助解锁，
  改为「交回人类」——低智力模型最容易在这里无限空转。它不写文档、不改项目，所以**不需要先绑定项目**。
- **推进判据改成读白名单**：名单外的成功调用一律算推进；输出里出现失败用例时记「中性」而不是推进
  （跑一次没过的测试不是进展）。

### 修复：0.5.1 的 `write_doc` / `append_doc` 全军覆没（P0）

0.5.1 把每 agent 的行为状态表 `behaviourStates` 声明在门禁代码块内部，而工具对象更早就构造好了，
闭包取不到 `behaviourStateOf` → **任何 `write_doc` / `append_doc` 调用都抛 `behaviourStateOf is not defined`**。

0.5.1 的 668 条断言全绿也没拦住，因为测试没走写文档这条路径。本版把状态表提到 `apply` 作用域，
并给 `retro_report` 补了挂载测试。**如果你在 0.5.1 上写文档失败，就是这个原因，请升级到 0.5.2。**

### 升级须知

- Host 半只在 DSH 进程启动时加载 → **必须重启 DSH**；重启后 `project_docs → status` 应显示
  `host_build: 20261212-1`、`build_match: match`。
- 新增配置：无（`retro_report` 复用 `behaviourGuards` 开关）。

### 验证

- 全量回归：39 套测试、671 条断言、0 失败。
- 隐私扫描：116 个文本文件、0 命中。
- `node --check`：`lib/index.js`、`lib/progress-budget.js`、`lib/build-info.js` 全部 0。