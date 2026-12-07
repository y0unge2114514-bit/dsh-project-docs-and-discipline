/**
 * 等待纪律的工具参数侧（M6）：`job_output(wait: true, timeout_ms: 180000)`。
 *
 * `sleep-policy.js` 只能看命令字符串里的暂停（`sleep 60` / `Start-Sleep`），
 * 看不见「把等待写进工具参数」这种更省事的绕法。真实事故：`await sleep 100s`
 * 之后又 `job_output({wait: true, timeout_ms: 180000})`，直接撞上 120 秒的程序
 * 上限，两次调用被中止，整轮对话卡死。
 *
 * 等待的正确形状是「短轮询 + 去做别的」，所以：
 * - 单次阻塞等待超过 30 秒 → 拒一次，给出轮询/后台替代；
 * - 同一个 job 连续轮询超过 5 次 → 拒一次，提醒它别再盯着一件事。
 *
 * @module @local/dsh-project-docs/wait-policy
 */

/** 单次阻塞等待的上限：超过这个时长不可能是「顺手等一下」。 */
export const MAX_FOREGROUND_WAIT_MS = 30000

/** 同一个 job 连续非阻塞轮询几次之后必须去干别的。 */
export const MAX_POLLS_PER_JOB = 5

/**
 * 阻塞等待判定。
 *
 * @param {{toolName?: string, args?: object}} input
 * @returns {{ timeoutMs: number, message: string }|null}
 */
export function waitVerdict({ toolName, args } = {}) {
  const name = typeof toolName === 'string' ? toolName : ''
  if (name !== 'job_output') return null
  const source = args !== null && typeof args === 'object' ? args : {}
  if (source.wait !== true) return null
  const raw = source.timeout_ms ?? source.timeoutMs
  const timeoutMs = Number.isFinite(Number(raw)) ? Number(raw) : MAX_FOREGROUND_WAIT_MS
  if (timeoutMs <= MAX_FOREGROUND_WAIT_MS) return null
  return {
    timeoutMs,
    message:
      `等待纪律：\`job_output\` 这次阻塞等待 ${Math.round(timeoutMs / 1000)} 秒，已拒绝一次。` +
      '阻塞等待不是推进，而且大概率撞上调用上限把整轮卡死。\n' +
      '1) **短轮询**：`wait: false` 查一次，没到就去做别的步骤，回头再查；\n' +
      '2) **别串两次等待**：命令里已经有 `sleep` 的话，不要再叠一个长 `wait`；\n' +
      '3) 确实必须等，就把 `timeout_ms` 压到 30000 以内，多次短等。',
  }
}

/**
 * 连续轮询判定：同一个 job 已经被查过太多次，还没往下走。
 *
 * @param {object} state
 * @param {string} jobId
 * @returns {{ state: object, polls: number, message: string|null }}
 */
export function notePoll(state, jobId) {
  const source = state !== null && typeof state === 'object' ? state : {}
  const id = typeof jobId === 'string' ? jobId : ''
  const previous = source.jobId === id ? Number(source.polls ?? 0) : 0
  const polls = previous + 1
  const next = { jobId: id, polls }
  if (polls <= MAX_POLLS_PER_JOB) return { state: next, polls, message: null }
  return {
    state: next,
    polls,
    message:
      `等待纪律：同一个任务（${id === '' ? '未指定 id' : id}）你已经轮询 ${polls - 1} 次，还没有推进任何别的步骤。` +
      '现在做一件事：要么这个任务本身卡住了（去读它的 output/日志判断为什么），' +
      '要么它还没做完而你该去干别的——不要再用轮询填时间。本条只拦一次。',
  }
}
