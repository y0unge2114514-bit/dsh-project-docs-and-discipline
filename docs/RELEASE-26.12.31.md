# v26.12.31 — 统一信息库首次使用自动初始化

## 为什么改

其他机器安装插件后没有 `kb/` 目录，agent 被系统提示要求使用统一信息库，却对「kb 是什么、怎么开始」一问三不知。排查发现：旧实现只在写入路径上懒创建目录，`kb status` / `kb list` 在空库上只返回 0，不创建任何东西；本地开发机之所以有库，是因为曾用私有脚本把 18 个项目的共享事实迁入。公开仓库按隐私要求不提供含真实基建数据的 `scripts/kb-seed.mjs`，迁移脚本 `kb-migrate.mjs` 在当前安装里直接 `ERR_MODULE_NOT_FOUND`。因此新机器既没有空库，也没有可执行的初始化入口。

## 改动

- `lib/kb.js` 新增 `ensureKbInitialized(storeDir)`：首次使用时只创建空的 `RESOURCES.json` 与 `CHANGELOG.md`（排他创建），已有索引、历史或损坏文件都不覆盖；`kbStatus` 增加 `initialized` / `empty` / `hint`，空库明确提示用 `create_resource` 登记当前项目已确认的共享事实，并说明没有可信事实时不要编造。
- `project_docs`（包括只读 `status`）与 `kb` 工具首次执行时自动初始化；`project_docs status` 返回 `kb` 摘要，方便确认运行中的 Host 是否已加载新逻辑。
- 系统提示中的 `kb` 段落与工具描述补充「空库无需手工初始化」的下一步，避免 agent 看到 0 条就停住或误以为工具坏了。
- `scripts/kb-migrate.mjs` 按需加载私有种子；种子缺失时给出中文说明并退出码 2（此前会直接报模块找不到）；`scripts/kb-scan.mjs` 的缺库提示同步改为插件自动初始化 + `create_resource`。公开仓库仍然不发布真实基建种子。
- 包版本 `26.12.31`，`HOST_BUILD` 与 `CLIENT_BUILD` 同为 `20261231-1`。

## 回归与验证

- `node test/test-kb.js`：21 passed（新增自动初始化幂等、已有历史不被覆盖、损坏索引不被覆盖、空库/损坏索引指引）。
- `node test/test-mount.mjs`：46 passed（新增全新 store 首次 `project_docs status` 后 `kb.initialized=true`、`empty=true`、空 RESOURCES、随后 `kb status` 可用）。
- `node scripts/kb-migrate.mjs` 在公开安装（无私有种子）下退出码 2，并打印空库使用说明；没有创建或改动 kb。
- 全量 `npm test` / lint / smoke / 隐私扫描结果见交付记录。

## 已知边界

- 自动初始化只建空库，**不会凭空生成条目**；每个项目仍需把已确认的共享事实用 `kb create_resource` 登记，已存在的用 `record_change`。
- 本机含真实数据的私有种子与已迁入的本地 kb 保持不变；本次没有向公开仓库添加任何基建数据。
- 发布后需重启 DSH 加载 Host 构建 `20261231-1`；重启前 `project_docs status` 的 `kb` 字段与自动初始化不会生效。
