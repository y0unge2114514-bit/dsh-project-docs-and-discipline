/**
 * flow_status 的纯规则层（26.12.23）。
 *
 * 只做「读」：把仍在有效期内的认领、最近登记的验证证据、Team 任务板汇总成
 * 一张 agent 开工前 / 收尾前可以看的流程板，并明确说出下一步该做什么。
 * 它不改任何状态，也不代替 claim_work / verify_deliverable。
 */

/** 认领剩余时间不超过这个值就算临期，回执里会主动提醒续租。 */
export const CLAIM_EXPIRING_MINUTES = 15

const MINUTE_MS = 60_000

/**
 * 认领还剩多少分钟：大于 0 时向上取整（还剩 0.2 分钟也显示 1 分钟，
 * 避免「显示 0 却没过期」）；已过期或不存在的返回 0；无效时间为 null。
 *
 * @param {{expiresAt?: string}|null|undefined} claim
 * @param {number} [nowMs]
 * @returns {number|null}
 */
export function remainingMinutes(claim, nowMs = Date.now()) {
  const raw = claim && typeof claim === 'object' ? claim.expiresAt : undefined
  if (typeof raw !== 'string' || raw.trim() === '') return null
  const expires = Date.parse(raw)
  if (!Number.isFinite(expires)) return null
  const diff = expires - Number(nowMs)
  if (diff <= 0) return 0
  return Math.ceil(diff / MINUTE_MS)
}

/**
 * 派生「临期」提示字段；只用于展示，不写回认领记录。
 *
 * @param {object} claim
 * @param {number} [nowMs]
 * @param {number} [soonMinutes]
 */
export function claimUrgency(claim, nowMs = Date.now(), soonMinutes = CLAIM_EXPIRING_MINUTES) {
  const source = claim && typeof claim === 'object' ? claim : {}
  const remaining = remainingMinutes(source, nowMs)
  return {
    claim_id: source.id ?? null,
    agent: source.agent ?? '',
    scope: source.scope ?? '',
    expires_at: source.expiresAt ?? '',
    remaining_minutes: remaining,
    expires_soon: remaining !== null && remaining <= soonMinutes,
  }
}

/**
 * 把「机器当时记录的 md5」和「现在探测到的状态」对比。
 *
 * @param {string|undefined} recordedMd5
 * @param {{md5?:string}|{missing:true}|{error:string}|undefined} current
 * @returns {'fresh'|'stale'|'missing'|'unreadable'|'unverifiable'}
 */
export function artifactDrift(recordedMd5, current) {
  if (typeof recordedMd5 !== 'string' || recordedMd5 === '') return 'unverifiable'
  if (!current || typeof current !== 'object') return 'unverifiable'
  if (current.missing === true) return 'missing'
  if (current.error !== undefined) return 'unreadable'
  if (typeof current.md5 !== 'string' || current.md5 === '') return 'unverifiable'
  return current.md5 === recordedMd5 ? 'fresh' : 'stale'
}

function normalizeTask(task) {
  const source = task && typeof task === 'object' ? task : {}
  // TeamService returns TeamTaskView (camelCase: ownerName / blockedBy); plain
  // fixtures and older callers may still use owner / blocked_by. Accept both.
  const owner = [source.owner, source.ownerName, source.ownerId].find((value) => value !== undefined && value !== null && value !== '')
  const blockedBy = Array.isArray(source.blocked_by) ? source.blocked_by : Array.isArray(source.blockedBy) ? source.blockedBy : []
  return {
    id: source.id === undefined || source.id === null ? '' : String(source.id),
    subject: source.subject === undefined || source.subject === null ? '' : String(source.subject),
    status: source.status === undefined || source.status === null ? '' : String(source.status),
    owner: owner === undefined ? null : String(owner),
    ready: source.ready === true,
    blocked_by: blockedBy.map((value) => String(value)),
  }
}

function normalizeEvidence(evidence) {
  return (Array.isArray(evidence) ? evidence : []).map((entry) => {
    const source = entry && typeof entry === 'object' ? entry : {}
    const shape = {
      target: typeof source.target === 'string' ? source.target : '',
      verified_at: typeof source.verified_at === 'string' ? source.verified_at : '',
      agent: typeof source.agent === 'string' ? source.agent : '',
      artifacts: (Array.isArray(source.artifacts) ? source.artifacts : []).map((artifact) => {
        const item = artifact && typeof artifact === 'object' ? artifact : {}
        const out = {
          path: typeof item.path === 'string' ? item.path : '',
          status: typeof item.status === 'string' ? item.status : 'unverifiable',
          recorded_md5: typeof item.recorded_md5 === 'string' ? item.recorded_md5 : '',
        }
        if (typeof item.current_md5 === 'string' && item.current_md5 !== '') out.current_md5 = item.current_md5
        if (typeof item.note === 'string' && item.note !== '') out.note = item.note
        return out
      }),
    }
    if (typeof source.note === 'string' && source.note !== '') shape.note = source.note
    return shape
  })
}

/**
 * 汇总流程板。输入全是已经读出来的快照，因此同一份输入 + 同一个 nowMs
 * 一定得到同一份输出，方便单测。
 *
 * @param {object} input
 * @param {string} input.project
 * @param {object[]} [input.claims]  有效认领（store.activeClaims 的原始行）
 * @param {{available:boolean, reason?:string, items?:object[]}} [input.tasks]
 * @param {object[]} [input.evidence] 已由 index 适配好的证据视图
 * @param {number} [input.nowMs]
 * @param {number} [input.soonMinutes]
 */
export function buildFlowStatus({
  project,
  claims = [],
  tasks,
  evidence = [],
  nowMs = Date.now(),
  soonMinutes = CLAIM_EXPIRING_MINUTES,
} = {}) {
  const claimItems = (Array.isArray(claims) ? claims : []).map((claim) => claimUrgency(claim, nowMs, soonMinutes))
  const rawTasks = tasks && typeof tasks === 'object' ? tasks : null
  const tasksAvailable = rawTasks !== null && rawTasks.available === true
  const taskItems = tasksAvailable && Array.isArray(rawTasks.items) ? rawTasks.items.map(normalizeTask) : []
  const taskView = tasksAvailable
    ? { scope: 'team-session', available: true, items: taskItems }
    : {
        scope: 'team-session',
        available: false,
        reason: rawTasks && typeof rawTasks.reason === 'string' && rawTasks.reason !== '' ? rawTasks.reason : 'TEAM_UNAVAILABLE',
        items: [],
      }
  const evidenceView = normalizeEvidence(evidence)

  const nextActions = []

  for (const item of claimItems) {
    if (!item.expires_soon) continue
    const who = `${item.agent || '(未知 agent)'} → ${item.scope || '(未写范围)'}`
    if (item.remaining_minutes > 0) {
      nextActions.push(`认领 #${item.claim_id}（${who}）将在 ${item.remaining_minutes} 分钟后到期——继续写之前先 claim_work(claim_id: ${item.claim_id}, ttl_minutes, progress, next_step) 续租并更新进度`)
    } else {
      nextActions.push(`认领 #${item.claim_id}（${who}）已到到期时间——先 claim_work(claim_id: ${item.claim_id}, …) 续租，或 release_claim 收工`)
    }
  }

  for (const entry of evidenceView) {
    const label = entry.target || '(未填写目标)'
    const byStatus = { stale: 0, missing: 0, unreadable: 0, unverifiable: 0 }
    for (const artifact of entry.artifacts) {
      if (Object.prototype.hasOwnProperty.call(byStatus, artifact.status)) byStatus[artifact.status] += 1
    }
    if (byStatus.stale > 0) {
      nextActions.push(`证据「${label}」有 ${byStatus.stale} 个产物在验证后被改动（stale）——请重新运行 verify_deliverable 并登记新的观测`)
    }
    if (byStatus.missing > 0) {
      nextActions.push(`证据「${label}」有 ${byStatus.missing} 个产物在验证后已不存在（missing）——请重新运行 verify_deliverable 并登记新的观测`)
    }
    if (byStatus.unreadable > 0) {
      nextActions.push(`证据「${label}」有 ${byStatus.unreadable} 个产物暂时读不了（unreadable）——请检查权限或 IO 后重新登记机器观测`)
    }
    if (byStatus.unverifiable > 0) {
      nextActions.push(`证据「${label}」有 ${byStatus.unverifiable} 个产物无法核对（unverifiable，仅自报或自报与机器观测不一致）——请用带 checks 的 verify_deliverable 重新登记机器观测`)
    }
    if (entry.artifacts.length === 0 && entry.note) {
      nextActions.push(`证据「${label}」没有可核对的机器观测产物（unverifiable）——如需核对漂移，请用带 checks 的 verify_deliverable 重新登记`)
    }
  }

  for (const task of taskItems) {
    if (task.status === 'pending' && task.blocked_by.length > 0 && task.ready !== true) {
      nextActions.push(`任务「${task.subject || task.id}」(#${task.id}) 被 ${task.blocked_by.join(', ')} 阻塞——先完成前置任务再推进`)
    }
  }

  return {
    ok: true,
    generated_at: new Date(Number(nowMs)).toISOString(),
    project: typeof project === 'string' ? project : '',
    claims: { count: claimItems.length, items: claimItems },
    tasks: taskView,
    evidence: evidenceView,
    next_actions: nextActions,
  }
}
