## 0.8.4：重启后别再把自己认成别人（认领人记忆跨重启恢复）

### 现象

0.8.3 放行了「改写自己机读认领内的既有文件」，但只要 DSH 重启（或 Host 热重载），改自己认领里的 `test/` 文件就会被 `G-RISK-CLAIM-OTHER` 硬拦：报错一边说「目标在自己认领范围内」，一边把 `self` 认成别人、让 `post_message` 去和自己协商；按恢复步骤 `release_claim` 又变成无认领状态，同样写不回去。

### 根因

`lib/index.js` 里认领人只记在进程内 `heldAgent` / `heldExpiry`；`claimedInHistory` 只回答「历史上认领过没有」（布尔），不回答「认领人是谁」。重启后：`claimed` 仍为 `true`（所以 `claimDecision` 以为只是没登记），`ownClaim` 却为 `undefined` → `classifyTarget` 把 `ownCovers` 判假、store 里自己的活跃认领落进 `others` → `G-RISK-CLAIM-OTHER`。

### 修复

- `lib/claims-guard.js` 新增 `claimHistoryOf(events, projectId)` → `{ claimed, agent }`：按序重放会话日志里 `project_docs_write` 的 `claim_work` / `release_claim` 恢复认领人与是否在期内；畸形事件安全跳过。
- `lib/index.js` 接线：`claimed = heldExpiry(...) !== undefined || history.claimed`；`ownAgent = heldAgent(...) ?? (history.agent !== '' ? history.agent : undefined)`。内存里的 store 认领仍是权威，日志只做重启后的兜底；没有活跃认领时日志不能冒充（仍硬拦）。
- 未放宽任何硬拦：他人活跃认领、认领范围外、未认领覆盖既有文件全部保持原样。

### 回归

`test/test-claim-restart-084.mjs`（已挂入 `npm test`）：纯函数 5 项（还原认领人 / release 后清空 / 别项目别工具不算 / `claim_id` 续期仍记得 / 畸形事件不抛）+ 集成 3 项（重启后改自己范围内既有文件放行 / 范围外与他人文件仍拦 / store 无自己活跃认领时历史不能冒充）。先写测试确认 RED（`claimHistoryOf` 尚不存在时报 SyntaxError），实现后全绿。

Host 构建号 `20261222-2`（`lib/build-info.js`），版本 `0.8.4`；需重启 DSH 后用 `project_docs → status` 核对 `host-build 20261222-2`。
