## 结论优先：门禁回执不再挤掉结论

0.5.0 的行为门禁干得对，但**时机错了**。门禁在回合末判定，而打回提示被 `steer` 到下一轮开头——
结果人看到的第一条永远是「又没通过」，真正的结论要往上翻好久。门禁越勤，人越看不到成果。

0.5.1 反过来：**门禁记账，不抢话**。

- 打回时记进会话账本（最多 5 条、每条截 160 字），下一轮**回复最前面**一行带出：
  `**门禁回执（上一轮没通过，先处理再继续）** — ① … ② …`，紧接就是本轮结论。
- 通过的不记；没有回执的轮次和以前一样干净。
- 五处助手文本侧的 `steer`（skill / doc-need / proof / estimate / behaviour）全部改成 `noteGate`。

## 数字账本移到写文档侧

「文档里的数字和实测对不上」原来在**助手文本**侧拦，等于人正看结论时被打断。
现在改在 `write_doc` / `append_doc` 提交内容时核对，报出哪几个数对不上并拒绝写入——
人看回复不被打断，但长期文档里不会留下估值冒充实测的数字。

## 配置

- `conclusionFirst: false` 关掉回执（别名 `silentGates: false`）
- `numberLedger: false` 单独关数字核对

## 升级

0.5.1 只改 Host 半，**必须重启 DSH**（不是刷新界面）。重启后 `project_docs → status` 应显示
`host_build: 20261211-1`、`build_match: match`。

## 验证

- 全量 `npm test`：39 套 668 条断言 0 失败（新增 `test-conclusion-first` 10 条，行为门禁 28 条）
- 隐私扫描：115 个文本文件 0 命中
- `node --check`：`lib/conclusion-first.js`、`lib/behaviour-guards.js`、`lib/index.js` 全部 0