# 26.12.25-hotfix.1 — 防失忆存储定位

## 问题

DSH 桌面的致命恢复会把 profile 里的 `cordis.patch.yml` 重命名为 `cordis.patch.yml.bak-<epoch>` 并写入小 stub。插件配置里的 `storeDir` 随之丢失后，旧逻辑会静默使用空的默认库 `<DSH_HOME>/project-docs`，界面上看起来像「所有项目文档都没了」；真实数据仍在原目录。

## 修复

- 新增 `lib/store-locator.js`：
  - 显式 `config.storeDir` 永远优先，并在启动时写入稳定指针 `~/.dsh/project-docs-store.json`（可用 `DSH_PROJECT_DOCS_POINTER` 覆盖）。
  - 配置缺失、默认库 `projects/` 没有任何项目、且指针库有项目时，自动回退到指针库。
  - 默认库已有项目、指针损坏或指向空库时回落默认库；指针不会覆盖显式配置。
- `project_docs → status` 新增 `store_source`（`config` / `pointer` / `default`）与 `store_pointer_file`，可直接确认当前实际读取的库。
- 版本 `26.12.25-hotfix.1`；`HOST_BUILD` 与 `CLIENT_BUILD` 同步为 `20261225-2`。

## 验证

- `npm test`：60 个测试文件全绿；`test/test-store-locator.mjs` 5 项；`test/test-host-compat-mount.mjs` 7 项（新增指针回退与 `store_source` 断言）。
- `npm run privacy`：162 个文件 0 命中。
- 说明：运行中的 Host 仍是旧构建；重启 DSH 后 `project_docs → status` 才会显示 `host-build 20261225-2`、`store_source` 与 `store_pointer_file`。
