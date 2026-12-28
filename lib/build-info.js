/**
 * Host 半构建号（纯函数，无 Cordis、无 I/O）。
 *
 * 为什么需要这个：Host 半（lib/index.js 的工具、guard、门禁、系统提示）只在
 * DSH 进程启动时加载一次，而 Client 半（lib/client.js 的界面）每次刷新都会重新
 * 加载。结果是「改了代码、界面看起来变了、门禁其实还是旧的」——2026-11-30 就是
 * 这样发现「项目归属确认」上线两天一次都没运行过：进程是 11-28 20:20 启动的，
 * 门禁是 11-28 21:09 之后才写进文件的。
 *
 * 有了这个构建号，任何一个会话都能用 `project_docs` → `action: "status"` 读到
 * 运行中进程加载的到底是哪一版，不用再靠「某个新 action 报未知」这种间接手段。
 *
 * @module @local/dsh-project-docs/build-info
 */

/**
 * 每次改动 Host 半（lib/index.js 及其 Host 侧模块）后手动递增。
 * 发版时 `lib/client.js` 的 `CLIENT_BUILD` 要同步到同一构建号：两边相等时 status 才是 match，
 * 否则只改 Host 的版本会被旧文案误报成「Host 还是旧进程」（见 buildRelation）。
 */
export const HOST_BUILD = '20261228-1'

/** 进程启动时间：模块被加载的那一刻，就是 Host 代码生效的时刻。 */
const HOST_STARTED_AT = new Date()

/** 一行构建横幅：build + pid + 启动时间。 */
export function formatHostBuild({ build = HOST_BUILD, pid = process.pid, startedAt = HOST_STARTED_AT } = {}) {
  const at = startedAt instanceof Date ? startedAt : new Date(startedAt)
  const iso = Number.isNaN(at.getTime()) ? 'unknown' : at.toISOString()
  return `host-build ${build} · pid ${pid} · 启动 ${iso}`
}

/**
 * 功能开关的人读清单。只显示「生效值」，因为「配置里写了 true 但没加载」
 * 正是要区分的两种情况之一。
 */
export function describeFeatures(config) {
  const settings = config !== null && typeof config === 'object' ? config : {}
  const on = (value) => (value === false ? '关' : '开')
  return [
    `人类确认码门禁：${on(settings.humanGate)}`,
    `项目归属确认：${on(settings.projectBinding)}`,
    `子 agent 预算：${on(settings.subagentTeam)}`,
    `没读文档就问背景：${on(settings.docNeedGate)}`,
    `认领门禁：${on(settings.claimsGuard)}`,
    `写前要求读文档：${on(settings.requireDocsBeforeWrite)}`,
  ].join(' · ')
}

/**
 * Client 半最新构建号与 Host 构建号的对照。
 * 两边都有值才判定：未知不比，免得把「还没上报」当成不一致。
 */
export function buildMismatch(clientBuild, hostBuild) {
  const left = typeof clientBuild === 'string' ? clientBuild.trim() : ''
  const right = typeof hostBuild === 'string' ? hostBuild.trim() : ''
  if (left === '' || right === '') return 'unknown'
  return left === right ? 'match' : 'mismatch'
}

/**
 * 构建号方向（2026-12-23-hotfix.1）：只有 mismatch 分不出「谁旧」。
 *
 * 只改 Host 半的版本里 CLIENT_BUILD 不一定会变；Host 明明已经重启到新版，
 * 旧文案却把一切 mismatch 都说成「Host 仍是旧进程」。方向单独判出来，
 * 供 status 的 build_relation 与 note 使用。
 *
 * `YYYYMMDD-N` 按日期段、序号段数值比较；其他旧式构建号回退字符串序。
 * @returns {'unknown'|'match'|'client-ahead'|'host-ahead'}
 */
export function buildRelation(clientBuild, hostBuild) {
  const left = typeof clientBuild === 'string' ? clientBuild.trim() : ''
  const right = typeof hostBuild === 'string' ? hostBuild.trim() : ''
  if (left === '' || right === '') return 'unknown'
  if (left === right) return 'match'
  return compareBuildNumbers(left, right) > 0 ? 'client-ahead' : 'host-ahead'
}

function compareBuildNumbers(left, right) {
  const shape = /^(\d{8})-(\d+)$/
  const a = shape.exec(left)
  const b = shape.exec(right)
  if (a !== null && b !== null) {
    const day = Number(a[1]) - Number(b[1])
    if (day !== 0) return day
    return Number(a[2]) - Number(b[2])
  }
  return left < right ? -1 : left > right ? 1 : 0
}
