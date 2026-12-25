# 26.12.25-hotfix.6 — recall 无损 JSON

## 修复

- `lib/memory-ledger.js` 的 `applySupersedes` 在 active 事实没有被取代者时把 `supersededBy` 设为 `null`，不再写入 `undefined`。此前 `recall` 在空库时正常，写入第一条事实后返回 `supersededBy: undefined`，被宿主判定 `value is not lossless JSON`。
- 新增回归测试：`test-memory-layers.mjs` 的「recall 返回值是无损 JSON（active 事实的 supersededBy 为 null 而非 undefined）」。

## 验证

- 真实 Host `20261225-6` 验收：`status` 正常返回，`host_build: 20261225-6`、`build_match: match`、`host_compat` 全部 `ok`；`environment_facts` 已修正（`cwd` 为会话绑定目录、`secrets.dir` 指向 `~/.dsh/secrets`、`profile.patch.exists: true`）。
- `remember` 写入一条 hotfix.5 发布事实后，L3 状态卡已在下一轮系统提示中出现；随后 `recall` 暴露上述无损 JSON 问题，本版修复。
- 测试：`test-memory-layers.mjs` 13 项通过；全量 `npm test` 与隐私扫描结果见发布记录。

## 构建号

- `package.json`: `26.12.25-hotfix.6`
- `HOST_BUILD` / `CLIENT_BUILD`: `20261225-7`
