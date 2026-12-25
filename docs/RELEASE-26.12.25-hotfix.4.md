# 26.12.25-hotfix.4 — status 无损 JSON

发布日期：2026-12-25

## 问题

真实 Host `20261225-4` 上调用 `project_docs({ action: "status" })` 返回：

`tool "project_docs" returned invalid output: value is not lossless JSON`

根因是 `lib/memory-observer.js` 的 `summarizeCompactionEvents` 在没有任何压缩事件时返回 `lastAt: undefined`，宿主校验工具输出时判定不是无损 JSON。

## 修复

- `summarizeCompactionEvents` 的 `lastAt` 在无事件时改为 `null`；有事件但缺少 `at` 时也回落 `null`。
- `lib/index.js` 中 `status` 的 `memory_compaction` 初值与异常兜底改为 `null`。
- `test/test-host-compat-mount.mjs` 新增「status 返回值是无损 JSON（不含 undefined）」：用 `JSON.parse(JSON.stringify(status))` 与 `status` 做 `deepEqual`，先 RED 后 GREEN。

## 验证

- `node test/test-host-compat-mount.mjs`：11 passed, 0 failed（修复前为 10 passed, 1 failed）。
- `npm test` 与隐私扫描结果见本轮交付记录。
- 运行中 Host 需重启后才会加载本版本的 Host 半。

## 升级

`package.json` 版本 `26.12.25-hotfix.4`；`HOST_BUILD` 与 `CLIENT_BUILD` 同步为 `20261225-5`。重启后 `project_docs → status` 应返回正常，并显示 `host_build: 20261225-5`、`build_match: match`。
