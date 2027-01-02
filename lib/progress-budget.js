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
export function decisionCall(state) {
  const summaries = (state?.retros ?? []).slice(-MAX_RETROS).map((item, i) => `${i + 1}. ${String(item.hypothesis ?? '').slice(0, 160)}`)
  const question = summaries.length ? `无进展中断，复盘假设：${summaries.join('；')}。请决定下一步。` : '无进展中断：请查看上方复盘记录，决定下一步。'
  const options = ['继续（推荐）', '换方案', '停止'].map(label => ({ label }))
  return `inspect(await tools.ask_user_question(${JSON.stringify({ questions: [{ id: 'progress-decision', question, options }] })}))`
}

/** 窗口里至少要几次无效动作才算「一直在试错」。 */
export const MAX_BAD_IN_WINDOW = 4

/** 窗口至少攒到这么长才下判断（样本太少不下结论）。 */
export const MIN_WINDOW = 6

/** 同一段任务里复盘几次之后就必须交回人类，而不是继续自查。 */
export const MAX_RETROS = 3

/** 连续多少次「成功但无产出」的只读调用，且跨度超过 IDLE_SPAN_MS，才算空转。 */
export const MAX_IDLE_IN_WINDOW = 6

/** 只读无产出的时间跨度阈值：3 分钟内反复只读没有产出 = 空转。 */
export const IDLE_SPAN_MS = 3 * 60 * 1000

/** 命令/脚本里出现这些字样，说明这次调用可能真的改了东西（算进展）。 */
const WRITE_HINTS = /(writeFile|appendFile|writeFileSync|copyFile|renameSync|rmSync|mkdirSync|apply_patch|Set-Content|Out-File|New-Item|Remove-Item|Copy-Item|Move-Item|(^|[^=])>\s*[^\s=])/

/** 复盘三项各自的最小长度：太短的三段式是敷衍，不是复盘。 */
export const RETRO_MIN_LENGTH = { attempts: 12, hypothesis: 8, next_approach: 12 }

const MUTATING_TOOLS = new Set(['write', 'edit', 'multi_edit', 'apply_patch'])

/** 插件自己的写工具：project_docs_write 与 kb 的写动作确实在改文档/知识库。 */
const PLUGIN_WRITE_TOOLS = new Set(['project_docs_write'])
/** kb 里这些 action 只是查询，不算产出。 */
const KB_READ_ACTIONS = new Set(['status', 'list', 'get', 'history', 'view', 'gate'])
/** 只有真正改了文档/消息/项目/认领的 action 才算产出；复盘/自审/记账类不算，
 *  否则模型可以靠反复 trace_report / retro_report / drift_review 绕过预算。 */
const DOCS_PROGRESS_ACTIONS = new Set([
  'write_doc', 'append_doc', 'post_message', 'register_tool', 'create_project',
  'claim_work', 'release_claim', 'bind_project', 'remember', 'save_gate_card', 'remove_gate_card',
])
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
  if (failed === true) return 'failure'
  const action = typeof args === 'object' && args !== null && typeof args.action === 'string' ? args.action : ''
  // 插件自己的写工具：project_docs_write 写文档/项目、kb 的写动作都在改东西；
  // 但它们的只读 action（status/list/read/search）和 retro_report 不算产出。
  if (PLUGIN_WRITE_TOOLS.has(name) && DOCS_PROGRESS_ACTIONS.has(action)) return 'progress'
  if (name === 'kb' && action !== '' && !KB_READ_ACTIONS.has(action)) return 'progress'
  // 代码型宿主（run_code / pwsh / bash / terminal）的成功调用不能一律算推进：
  // 8 分钟空转实测就是一连串成功的只读 run_code，被算成 progress 后永不触发。
  // 只有参数里出现写入迹象时才认为真的改了东西。
  const code = typeof args === 'object' && args !== null ? String(args.code ?? args.command ?? args.script ?? '') : ''
  if (WRITE_HINTS.test(code)) return 'progress'
  return 'read'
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
  return { window, blocked: source.blocked === true, retros, ...(Array.isArray(source.waits) && source.waits.length ? { waits: source.waits } : {}) }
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
  // 真进展（写文件 / 写文档 / 测试通过）必须立刻解除中断并清空窗口。
  // 旧实现只把 progress 记进窗口却保留 blocked=true，结果被拦后哪怕真改了东西也永远解不开。
  if (category === 'progress') {
    return { state: noteProgress(current), justBlocked: false, blocked: false, bad: 0, progress: 1 }
  }
  const window = [...current.window, { c: category, at }].slice(-PROGRESS_WINDOW)
  const bad = window.filter((entry) => entry.c === 'failure' || entry.c === 'refusal' || entry.c === 'wait').length
  const progress = window.filter((entry) => entry.c === 'progress').length
  const idle = window.filter((entry) => entry.c === 'read').length
  // 只读空转必须同时满足「次数够多」和「时间够久」：3 分钟内读 6 个文件是正常调查，
  // 8 分钟反复只读没有产出才是空转（用户实测事故）。时间从窗口首条到最后一条算。
  let spanMs = 0
  const stamps = window.map((entry) => (typeof entry.at === 'string' ? Date.parse(entry.at) : NaN)).filter((v) => Number.isFinite(v))
  const first = Math.min(...stamps)
  const last = Math.max(...stamps)
  const waits = (current.waits ?? []).filter(([, end]) => end > first)
  if (stamps.length >= 2) {
    spanMs = last - first
    for (const [start, end] of waits) {
      spanMs -= Math.max(0, Math.min(end, last) - Math.max(start, first))
    }
  }
  const idleTripped = idle >= MAX_IDLE_IN_WINDOW && spanMs >= IDLE_SPAN_MS
  const tripped =
    window.length >= MIN_WINDOW && progress === 0 && (bad >= MAX_BAD_IN_WINDOW || idleTripped)
  const blocked = tripped || current.blocked
  return {
    state: { window, blocked, retros: current.retros, ...(waits.length ? { waits } : {}) },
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
  const idle = current.window.filter((entry) => entry.c === 'read').length
  const retros = current.retros.length
  const escalate = retros >= MAX_RETROS
  const head =
    `**无进展预算已耗尽：最近 ${current.window.length} 次调用里，成功推进 0 次，无效动作 ${bad} 次、只读无产出 ${idle} 次。**` +
    '注意这个判断**不看报错文字**——你换多少种报错形态都算同一条链。\n\n' +
    '现在**禁止再写补丁、禁止再重启、禁止再换一个词重试**。先交三段式复盘，用 ' +
    '`project_docs_write → retro_report`：\n' +
    '1) `attempts`：你试过什么（具体到文件与命令，≥12 字）；\n' +
    '2) `hypothesis`：你认为失败原因是什么（≥8 字）；\n' +
    '3) `next_approach`：下一种**与之前不同**的做法，以及为什么这次会不同（≥12 字）。' +
    '\n嵌套宿主请单独执行，填入真实内容：inspect(await tools.project_docs_write({"action":"retro_report","attempts":"<尝试>","hypothesis":"<原因>","next_approach":"<不同做法>"}))'
  if (!escalate) return head
  return (
    `${head}\n\n**这是你第 ${retros} 次复盘，预算已经用完。** 再交复盘也不会解锁——立刻用 \`ask_user_question\` ` +
    '把「继续 / 换方案 / 停止」交给人类裁决。嵌套宿主仅执行此行（timeoutMs: 600000）：' +
    String.fromCharCode(10) + decisionCall(current)
  )
}
