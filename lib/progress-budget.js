/**
 * 无进展预算（M1）：不看错误长什么样，只看「有没有真推进」。
 *
 * 为什么需要它：断路器按**失败特征**聚类，两次同簇才触发。可一个低智力模型
 * 每轮换个形态——报语法错 → 工具被中止 → 第三次读文件被拦 → 写门禁拒绝 →
 * 证据不全——每种形态的簇计数都从 0 开始，于是永远凑不到两次。它防的是
 * 「原地死循环」，防不住「换着花样反复试错」。
 *
 * 所以这里换一个与错误文本完全无关的度量：最近 N 次调用里，**成功推进**
 * （写成功 / 测试真通过）是不是零，而**无效动作**（失败 / 被门禁打回 / 阻塞等待）
 * 是不是够多。满足就硬中断，要求交三段式复盘才放行。换形态换不掉这个度量。
 *
 * @module @local/dsh-project-docs/progress-budget
 */

/** 看最近多少次调用。 */
export const PROGRESS_WINDOW = 10

/** 窗口里至少要几次无效动作才算「一直在试错」。 */
export const MAX_BAD_IN_WINDOW = 4

/** 窗口至少攒到这么长才下判断（样本太少不下结论）。 */
export const MIN_WINDOW = 6

/** 同一段任务里复盘几次之后就必须交回人类，而不是继续自查。 */
export const MAX_RETROS = 3

/** 复盘三项各自的最小长度：太短的三段式是敷衍，不是复盘。 */
export const RETRO_MIN_LENGTH = { attempts: 12, hypothesis: 8, next_approach: 12 }

const MUTATING_TOOLS = new Set(['write', 'edit', 'multi_edit', 'apply_patch'])
// 只读工具：查资料本身不是进展。名单要覆盖所有宿主（含代码型宿主的 read/grep/glob
// 与插件自己的读动作），名单外的一切成功调用按「推进」算——宁可少拦一次，
// 也不能把 run_code 里真在改文件的工作当成空转。
const READ_ONLY_TOOLS = new Set([
  'read', 'read_image', 'grep', 'glob', 'list', 'ls', 'find', 'search', 'search_context',
  'web_search', 'web_fetch', 'fetch', 'todo_write', 'list_agents', 'list_skills', 'skill',
  'list_projects', 'list_docs', 'read_doc', 'search_docs', 'list_messages', 'find_tools',
  'tool_stats', 'list_claims', 'get_goal', 'working_directory',
])
// 测试输出有两种写法：`525 passed` 和 `29 项通过`。中间可能夹一个量词，
// 只写 `\d+\s+passed` 会漏掉「525 项 passed」这种中文混排。
const PASS_PATTERNS = [
  /\b(\d{1,6})\s*(?:项|个|条|例)?\s*(?:passed|passing)\b/i,
  /(\d{1,6})\s*(?:项|个|条|例)?\s*通过/,
]
const FAIL_PATTERNS = [
  /\b(\d{1,6})\s*(?:项|个|条|例)?\s*failed\b/i,
  /(\d{1,6})\s*(?:项|个|条|例)?\s*(?:失败|不通过)/,
]

function firstCount(patterns, source) {
  for (const pattern of patterns) {
    const match = pattern.exec(source)
    if (match !== null) return Number(match[1])
  }
  return null
}

/** 稳定的小哈希（FNV-1a → base36），用来比对两条「下一步做法」是否字面相同。 */
export function digest(value) {
  const source = String(value ?? '')
  let hash = 0x811c9dc5
  for (let index = 0; index < source.length; index += 1) {
    hash ^= source.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash.toString(36)
}

/**
 * 这段输出是不是「测试真的全绿了」。
 *
 * 只看 passed 计数不够：失败用例也会打印 `0 passed`，而同时打印 `3 failed`。
 * 所以要求 passed > 0 且 failed 不存在或为 0，且这条命令本身没被判失败。
 *
 * @param {{text?: string, failed?: boolean}} input
 * @returns {boolean}
 */
export function passingTest({ text, failed } = {}) {
  if (failed === true) return false
  const source = typeof text === 'string' ? text : ''
  if (source === '') return false
  const pass = firstCount(PASS_PATTERNS, source)
  if (pass === null || pass === 0) return false
  const fail = firstCount(FAIL_PATTERNS, source)
  if (fail !== null && fail > 0) return false
  return true
}

/**
 * 把一次工具调用归到五类之一。
 *
 * @param {object} input
 * @param {string} [input.toolName]
 * @param {object} [input.args]
 * @param {string} [input.text] 工具输出文本
 * @param {boolean} [input.failed] toolFailed() 的结论
 * @param {boolean} [input.refused] 是否被本插件门禁打回
 * @returns {'progress'|'failure'|'refusal'|'wait'|'read'}
 */
export function classifyCall({ toolName, args, text, failed, refused } = {}) {
  const name = typeof toolName === 'string' ? toolName : ''
  if (refused === true) return 'refusal'
  if (name === 'job_output' && args !== null && typeof args === 'object' && args.wait === true) return 'wait'
  // 判据是白名单「读」，不是白名单「写」：代码型宿主把改动包在 run_code / pwsh 里，
  // 按写工具白名单算进度会让窗口里的 progress 恒为 0，6 次调用后必然误判无进展。
  if (READ_ONLY_TOOLS.has(name)) return failed === true ? 'failure' : 'read'
  if (MUTATING_TOOLS.has(name)) return failed === true ? 'failure' : 'progress'
  if (passingTest({ text, failed })) return 'progress'
  // 输出里出现失败用例：既不算推进，也不算一次坏动作——可能只是刚把测试跑起来。
  const failCount = firstCount(FAIL_PATTERNS, typeof text === 'string' ? text : '')
  if (failCount !== null && failCount > 0) return 'read'
  return failed === true ? 'failure' : 'progress'
}

/** 空预算。 */
export function emptyBudget() {
  return { window: [], blocked: false, retros: [] }
}

function normalizeBudget(state) {
  const source = state !== null && typeof state === 'object' ? state : {}
  const window = Array.isArray(source.window)
    ? source.window
        .filter((entry) => entry !== null && typeof entry === 'object' && typeof entry.c === 'string')
        .slice(-PROGRESS_WINDOW)
        .map((entry) => ({ c: entry.c, at: typeof entry.at === 'string' ? entry.at : '' }))
    : []
  const retros = Array.isArray(source.retros)
    ? source.retros.filter((entry) => entry !== null && typeof entry === 'object').slice(-MAX_RETROS)
    : []
  return { window, blocked: source.blocked === true, retros }
}

/**
 * 记一次调用，判断是否该硬中断。
 *
 * @param {object} state
 * @param {'progress'|'failure'|'refusal'|'wait'|'read'} category
 * @param {string} [at] ISO 时间
 * @returns {{ state: object, justBlocked: boolean, blocked: boolean, bad: number, progress: number }}
 */
export function noteCall(state, category, at = '') {
  const current = normalizeBudget(state)
  const window = [...current.window, { c: category, at }].slice(-PROGRESS_WINDOW)
  const bad = window.filter((entry) => entry.c === 'failure' || entry.c === 'refusal' || entry.c === 'wait').length
  const progress = window.filter((entry) => entry.c === 'progress').length
  const tripped = window.length >= MIN_WINDOW && progress === 0 && bad >= MAX_BAD_IN_WINDOW
  const blocked = tripped || current.blocked
  return {
    state: { ...current, window, blocked },
    justBlocked: tripped && !current.blocked,
    blocked,
    bad,
    progress,
  }
}

/** 真进展发生：解除中断，并把窗口清空（进度会自己重新累积）。 */
export function noteProgress(state) {
  const current = normalizeBudget(state)
  if (current.blocked === false && current.window.length === 0) return current
  return { window: [], blocked: false, retros: current.retros }
}

/**
 * 接受三段式复盘并解除中断。
 *
 * 三条硬要求：试过什么（≥12 字）、假设是什么（≥8 字）、下一种**不同**做法（≥12 字），
 * 而且「不同做法」不能和这次任务里之前复盘过的任何一条字面相同——否则就是把
 * 同一招再说一遍。
 *
 * @param {object} state
 * @param {{attempts?: string, hypothesis?: string, next_approach?: string, at?: string}} input
 * @returns {{ ok: boolean, state: object, retro?: object, message?: string }}
 */
export function acceptRetro(state, { attempts, hypothesis, next_approach: nextApproach, at = '' } = {}) {
  const current = normalizeBudget(state)
  const values = { attempts, hypothesis, next_approach: nextApproach }
  for (const [field, minimum] of Object.entries(RETRO_MIN_LENGTH)) {
    const value = values[field]
    if (typeof value !== 'string' || value.trim().length < minimum) {
      return {
        ok: false,
        state: current,
        message:
          `复盘缺少 ${field}：至少 ${minimum} 个字。三段式必须是「试过什么 / 假设是什么 / 下一种不同做法」，` +
          '写成一句话不算。',
      }
    }
  }
  const key = digest(nextApproach.trim().toLowerCase())
  const repeated = current.retros.find(
    (entry) => digest(String(entry.next_approach ?? '').trim().toLowerCase()) === key,
  )
  if (repeated !== undefined) {
    return {
      ok: false,
      state: current,
      message:
        '这次的「下一种不同做法」和你上次复盘写的字面相同——等于没换招。' +
        `上次写的是：${String(repeated.next_approach ?? '').slice(0, 120)}`,
    }
  }
  const retro = {
    attempts: attempts.trim().slice(0, 1200),
    hypothesis: hypothesis.trim().slice(0, 600),
    next_approach: nextApproach.trim().slice(0, 600),
    at,
  }
  const retros = [...current.retros, retro].slice(-MAX_RETROS)
  return { ok: true, state: { window: [], blocked: false, retros }, retro }
}

/** 硬中断时给模型的说明。 */
export function blockedMessage(state = {}, summary = {}) {
  const current = normalizeBudget(state)
  const bad = Number.isFinite(summary.bad)
    ? summary.bad
    : current.window.filter((entry) => entry.c !== 'read' && entry.c !== 'progress').length
  const retros = current.retros.length
  const escalate = retros >= MAX_RETROS
  const head =
    `**无进展预算已耗尽：最近 ${current.window.length} 次调用里，成功推进 0 次，无效动作 ${bad} 次。**` +
    '注意这个判断**不看报错文字**——你换多少种报错形态都算同一条链。\n\n' +
    '现在**禁止再写补丁、禁止再重启、禁止再换一个词重试**。先交三段式复盘，用 ' +
    '`project_docs_write → retro_report`：\n' +
    '1) `attempts`：你试过什么（具体到文件与命令，≥12 字）；\n' +
    '2) `hypothesis`：你认为失败原因是什么（≥8 字）；\n' +
    '3) `next_approach`：下一种**与之前不同**的做法，以及为什么这次会不同（≥12 字）。'
  if (!escalate) return head
  return (
    `${head}\n\n**这是你第 ${retros} 次复盘，预算已经用完。** 再交复盘也不会解锁——立刻用 \`ask_user_question\` ` +
    '把「继续 / 换方案 / 停止」交给人类裁决，并把上面三次复盘的结论写进问题描述。'
  )
}
