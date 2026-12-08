## 0.5.0 — 行为门禁：把「低级错误」从靠提醒改成靠机制

上一版解决的是「工具怎么用」。这一版解决一个更贵的问题：模型**明明有纪律，还是照着错误的方向一路做下去**——同一个报错修了五次、同一个文件改了三遍、测试一直红却继续改、交付只写了一个文件就宣布完成、文档里的数字和真实跑出来的对不上。

这些不是提示词能修的，只能在真实链路上下闸门。

### 新增九道行为门禁（默认全开，可单项关）

| 门禁 | 配置键 | 抓什么 | 出手位置 |
| --- | --- | --- | --- |
| 无进展预算 | `progressBudget` | 连续改代码/跑命令都没有新进展、测试一直红 | 工具调用前 |
| 复盘假设去重 | `traceHypothesis` | 同一句复盘换汤不换药地重复提交 | 回合末文本 |
| 重启/补丁预算 | `attemptBudget` | 同一服务连重启多次没验证；同一文件连改 3 次 | 工具调用前 |
| 等待纪律 | `waitPolicy` | `job_output({wait:true, timeout_ms:180000})` 把等待写进参数 | 工具调用前 |
| 窗口状态 | `windowStatePolicy` | 用 `SW_MAXIMIZE` / `window.maximize()` 去「截图对一下」 | 工具调用前 |
| schema 契约 | `contractFirst` | 探到表结构后，写的列名不在账本里 | 工具调用前 |
| 交付物完整性 | `deliverableContract` | 说要交付，却只写了一个文件（默认要求 ≥5） | 工具调用前 / 回合末 |
| 数字账本 | `numberLedger` | 文档写「3 个模块 / 12 条测试」，与真实跑出的数不符 | 回合末文本 |
| 机器取证 | `evidenceObserver` | `verify_deliverable` 只贴文字，没人真正看过文件/接口 | 交付登记时 |

总开关 `behaviourGuards: false`；单项也有关键字（如 `numberLedger: false`）。
所有门禁都是 **fail-open**：门禁内部抛错只记一行日志并放行本次调用，绝不因为门禁自己坏掉而卡住业务。

### 机器取证（`verify_deliverable` 的 `checks`）

```json
"checks": [
  { "kind": "file", "path": "dist/app.js", "dimension": "file" },
  { "kind": "same", "path": "dist/app.js", "path_b": "D:\\\\www\\\\app.js", "dimension": "env" },
  { "kind": "http", "url": "http://127.0.0.1:5993/", "expect": "200", "dimension": "request" }
]
```

`file` 看存在且字节数 >0；`same` 比两处 md5；`http` 看 2xx/3xx 或等于 `expect`。
请求根本不通时写 `"expect": "unreachable"` 才算如实观测——**插件不奖励猜**。
给了 `checks` 而某个维度没被观测到，登记直接拒绝，并把缺失维度说清楚。

### 同时修掉

- `compiler-first`：提示写着「跑过检查命令就恢复正常」，但对「重复读取」类拦截不成立——`clearStuck` 不清 `reads`，同一文件分段读三次就被粘住、只能耗尽预算。现在检查命令命中后 `resetReads` 一并归零，解除路径真的存在（新增回归用例）。
- `test/test-release.mjs`：「无令牌」用例会把用户机器上真实的令牌文件读进来，从而**真去发布**。现隔离 `DSH_HOME` 到临时目录。
- 一处注释被挤成一行的笔误。

### 纪律文档

`docs/DISCIPLINE.md` 新增 §0.15（v2.9）：四层拦截点 + 「被拦一次不是换说法重试，而是换做法」。

### 升级提示

改的是 Host 半，重启 DSH 进程后才生效。重启后 `project_docs → status` 应显示 `host_build: 20261210-1`、`build_match: match`。

### 验证

39 套测试 654 项断言全绿；隐私扫描 112 个文本文件无命中。
