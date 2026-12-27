# 26.12.26-hotfix.2 — 质量门、CI 与对外表述纠偏

## 改动

- 对外表述改为「流程可审计」「机械辅助」：README 与 `package.json` 不再写「可验证正确性」或暗示能保证正确性；不承诺零误拦、零失败，也不承诺让低能力模型可靠。
- README 新增「安全模型与信任边界」：不是安全沙箱、本地数据明文、隐私扫描是启发式、网络面依赖宿主鉴权、机器取证有限、Windows 真实 Host 为主而 Linux CI 只覆盖 Node 层逻辑。
- 引入 ESLint 10 与 `eslint.config.js`，新增 `npm run lint` 并接入 `prepublishOnly`；双平台 CI 工作流模板放在 `docs/ci-workflow.yml`（Windows 与 Ubuntu 上依次安装依赖、lint、隐私扫描、测试、冒烟）。
- 修 `lib/index.js` 计划门禁在用户确认仍有效时调用 `noteGate` 抛 `ReferenceError` 的回归（`silentStates` / `silentKeyOf` / `silentStateOf` / `noteGate` 移出 `supervisorOn` 块），`test/test-workflow.mjs` 覆盖有效确认与过期确认路径；同时清理其余 ESLint 报错与无用分支。
- 版本仍遵循 CalVer：`26.12.26-hotfix.2`，`HOST_BUILD` / `CLIENT_BUILD` 为 `20261226-3`。

## 验证

- `npm run lint`：0 error。
- `npm test`：65 个测试文件全部通过（exit 0）。
- `npm run smoke`：统一信息库、挂载、会话冒烟全部通过（exit 0）。
- 改动文件定向隐私扫描 0 命中。
- 平台限制：Windows 上已实测真实 Host；Ubuntu 仅作为 CI 模板目标，尚未在远端实际运行（见下条）。
- 已知限制（发布时）：推送 `.github/workflows/**` 需要 GitHub 令牌具备 `workflow` 权限；发布当时令牌没有该权限，因此 `.github/workflows/ci.yml` 尚未推送到远端，CI 模板只保存在 `docs/ci-workflow.yml` 和本地分支 `ci-workflow`/`remediation-26-12-26`，不能宣称远端 CI 已运行。启用步骤写在 README 与模板首行注释里。发布说明与证据为自述，须以实际命令输出为准。
- 后续记录（2026-12-27）：用户更换令牌后，已把工作流放入 `.github/workflows/ci.yml` 并推送到 main；实际启用与首次运行结果见后续提交与 WORKLOG。
