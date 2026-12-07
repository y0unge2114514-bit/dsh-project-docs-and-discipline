/**
 * 尝试预算（M2）：重启次数、打补丁轮次、直连探测次数——把「花了多少」记在账上。
 *
 * 真实事故：8 轮「改代码 → 重启 Electron → 看 state.json」，每轮 40–90 秒；
 * 同一处补丁打了 12 次。没有任何门禁觉得这有问题，因为每一次单独的调用都合法。
 * 问题不在单次调用，在**累计**。
 *
 * 所以这里按会话记账，并在两种「明显在绕远路」的形状上踩刹车：
 * - 连续重启 ≥3 次却一次成功验证都没有 → 拒重启，要求先用 node 直连把取数逻辑跑通；
 * - 同一个文件连续打补丁 ≥3 次却没有一次测试通过 → 拒写，要求先复现再改。
 * 再往上加就被判定为「自主续命」，要求交回人类裁决（`ask_user_question`）。
 *
 * @module @local/dsh-project-docs/attempt-budget
 */

/** 没有一次成功验证时，允许连续重启几次。 */
export const MAX_RESTARTS_WITHOUT_VERIFY = 3

/** 同一个文件在两次成功验证之间最多允许改几次。 */
export const MAX_PATCHES_PER_FILE = 3

/** 到这个重启次数就不再靠自律，直接交回人类。 */
export const ESCALATE_RESTARTS = 6

const RESTART_PATTERNS = [
  /\belectron\b/i,
  /\bnpm\s+(?:run\s+)?start\b/i,
  /\bnpx\s+electron\b/i,
  /\bRestart-Service\b/i,
  /\bStart-Process\b[^\n]*\.exe/i,
  /\b(?:pkill|taskkill)\b[^\n]*electron/i,
]

const PROBE_PATTERNS = [
  /\bnode\s+--?(?:e|p|print)\b/i,
  /\bnode\s+[A-Za-z0-9_\-./\\]+\.(?:mjs|cjs|js)\b/i,
  /\bcurl\b/i,
  /\bInvoke-(?:WebRequest|RestMethod)\b/i,
  /\bsqlite3\b/i,
]

/**
 * 这条命令是不是在重启应用。
 *
 * @param {string} command
 * @returns {boolean}
 */
export function isRestartCommand(command) {
  const source = typeof command === 'string' ? command : ''
  if (source.trim() === '') return false
  return RESTART_PATTERNS.some((pattern) => pattern.test(source))
}

/**
 * 这条命令是不是「绕开应用、直连数据源」的探测。
 *
 * @param {string} command
 * @returns {boolean}
 */
export function isDirectProbe(command) {
  const source = typeof command === 'string' ? command : ''
  if (source.trim() === '') return false
  return PROBE_PATTERNS.some((pattern) => pattern.test(source))
}

/** 空账本。 */
export function emptyAttempts() {
  return {
    restarts: 0,
    restartsWithoutVerify: 0,
    probes: 0,
    probesSinceRestart: 0,
    verified: 0,
    patchesSinceVerify: {},
    escalated: 0,
  }
}

function normalizeAttempts(state) {
  const source = state !== null && typeof state === 'object' ? state : {}
  const patches = source.patchesSinceVerify !== null && typeof source.patchesSinceVerify === 'object' ? { ...source.patchesSinceVerify } : {}
  return {
    restarts: Number.isFinite(source.restarts) ? source.restarts : 0,
    restartsWithoutVerify: Number.isFinite(source.restartsWithoutVerify) ? source.restartsWithoutVerify : 0,
    probes: Number.isFinite(source.probes) ? source.probes : 0,
    probesSinceRestart: Number.isFinite(source.probesSinceRestart) ? source.probesSinceRestart : 0,
    verified: Number.isFinite(source.verified) ? source.verified : 0,
    patchesSinceVerify: patches,
    escalated: Number.isFinite(source.escalated) ? source.escalated : 0,
  }
}

/**
 * 记一步。
 *
 * @param {object} state
 * @param {'restart'|'patch'|'verify'|'probe'} event
 * @param {{file?: string}} [input]
 * @returns {object} 新账本
 */
export function noteStep(state, event, { file } = {}) {
  const current = normalizeAttempts(state)
  if (event === 'restart') {
    return { ...current, restarts: current.restarts + 1, restartsWithoutVerify: current.restartsWithoutVerify + 1, probesSinceRestart: 0 }
  }
  if (event === 'probe') {
    return { ...current, probes: current.probes + 1, probesSinceRestart: current.probesSinceRestart + 1 }
  }
  if (event === 'patch') {
    const key = typeof file === 'string' && file !== '' ? file : '（未指定文件）'
    const patches = { ...current.patchesSinceVerify, [key]: (current.patchesSinceVerify[key] ?? 0) + 1 }
    return { ...current, patchesSinceVerify: patches }
  }
  if (event === 'verify') {
    return { ...current, verified: current.verified + 1, restartsWithoutVerify: 0, probesSinceRestart: 0, patchesSinceVerify: {} }
  }
  return current
}

/**
 * 重启判定。
 *
 * @param {object} state
 * @returns {{ message: string, escalate: boolean }|null} null = 放行
 */
export function restartVerdict(state) {
  const current = normalizeAttempts(state)
  if (current.restartsWithoutVerify < MAX_RESTARTS_WITHOUT_VERIFY) return null
  if (current.restartsWithoutVerify >= ESCALATE_RESTARTS) {
    return {
      escalate: true,
      message:
        `**尝试预算：已经连续重启 ${current.restartsWithoutVerify} 次，期间一次成功验证都没有。** 这次重启被拒绝，也不再需要复盘。\n` +
        '现在唯一允许的动作是用 `ask_user_question` 把决定权交回人类：说明你已尝试的改动、每一轮重启后的观察、' +
        '以及你怀疑但还没验证的那一层。',
    }
  }
  if (current.probesSinceRestart === 0) {
    return {
      escalate: false,
      message:
        `**尝试预算：连续重启 ${current.restartsWithoutVerify} 次，期间没有一次成功验证。** 这次重启被拒绝。\n` +
        '重启一次 40–90 秒，而你真正想要的只是「数据对不对」。先用**直连探测**把取数逻辑跑通再搬进应用：\n' +
        '1) 用 `node -e` / `node 脚本.mjs` 直接读同一份存档/接口，打印条数与第一条记录；\n' +
        '2) 用 `curl` 或 `Invoke-WebRequest` 直接打接口，看状态码和字节数；\n' +
        '3) 确认数据源本身没问题，再决定是否真的需要重启应用。\n' +
        '跑过一次直连探测后，重启会放行。',
    }
  }
  return null
}

/**
 * 补丁判定。
 *
 * @param {object} state
 * @param {string} file
 * @returns {{ message: string }|null} null = 放行
 */
export function patchVerdict(state, file) {
  const current = normalizeAttempts(state)
  const key = typeof file === 'string' && file !== '' ? file : '（未指定文件）'
  const count = current.patchesSinceVerify[key] ?? 0
  if (count < MAX_PATCHES_PER_FILE) return null
  return {
    message:
      `**尝试预算：${key} 在两次成功验证之间已经被改了 ${count} 次。** 这次写操作被拒绝。\n` +
      '连续改同一处而验证始终没过，说明你对失败原因的判断是错的，不是补丁不够。按顺序做：\n' +
      '1) **先复现**：写一条能稳定复现的命令或测试，把失败钉死在一次调用里；\n' +
      '2) **读消费端**：真正读这份数据/文件的那段源码，别猜；\n' +
      '3) **先写测试再改**：测试先红，改完变绿，才算这一步完成。\n' +
      '做到任意一条（复现命令跑过 / 测试变绿）后写操作会放行。',
  }
}

/** 记账摘要（进系统提示或状态）。 */
export function attemptsSummary(state) {
  const current = normalizeAttempts(state)
  const patches = Object.entries(current.patchesSinceVerify)
  const patchText = patches.length === 0 ? '无' : patches.map(([file, count]) => `${file}×${count}`).join('、')
  return `重启 ${current.restarts} 次（其中无验证连着 ${current.restartsWithoutVerify} 次） · 直连探测 ${current.probes} 次 · 成功验证 ${current.verified} 次 · 待验证补丁 ${patchText}`
}
