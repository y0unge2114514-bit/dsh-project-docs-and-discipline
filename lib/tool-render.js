import { CLAIM_EXPIRING_MINUTES, remainingMinutes } from './flow-status.js'
import { normalizeClaimPaths } from './risk-policy.js'

const DOC_KIND_LABELS = { project: '项目文档', collab: '合作文档', credential: '凭证区' }
const BOARD_LABELS = { human: '人类留言板', agent: 'Agent 留言板' }

function renderProjectLine(project) {
  const counts = project.counts ?? {}
  const parts = [
    `项目文档 ${counts.project ?? 0}`,
    `合作文档 ${counts.collab ?? 0}`,
    ...(counts.credential > 0 ? [`凭证 ${counts.credential}`] : []),
    `人类留言 ${counts.human ?? 0}`,
    `Agent 留言 ${counts.agent ?? 0}`,
    `工具 ${counts.tools ?? 0}`,
  ]
  const root = project.root ? ` · ${project.root}` : ''
  const claims = Array.isArray(project.claims) ? project.claims : []
  const claimLine = claims.length === 0
    ? ''
    : `\n  ⚠ 活跃认领 ${claims.length}：${claims.map((claim) => `${claim.agent} → ${claim.scope}`).join('；')}`
  return `- ${project.id} · ${project.title} — ${parts.join(' / ')}${root}${claimLine}`
}

function renderClaimLine(claim) {
  const note = claim.note ? ` · ${claim.note}` : ''
  const progress = claim.progress ? ` · 进度：${claim.progress}` : ''
  const next = claim.nextStep ? ` · 下一步：${claim.nextStep}` : ''
  const machine = normalizeClaimPaths(claim)
  const paths = machine.machineReadable ? ` · 机读范围：${machine.paths.join(' ')}` : ' · 机读范围：未填（门禁按自由文本兜底）'
  const remaining = remainingMinutes(claim)
  const expiry = remaining === null
    ? ` · 至 ${claim.expiresAt}`
    : ` · 至 ${claim.expiresAt} · 剩余 ${remaining} 分钟${remaining <= CLAIM_EXPIRING_MINUTES ? '（临期，请用 claim_work + claim_id 续租）' : ''}`
  return `- #${claim.id} · ${claim.agent} → ${claim.scope}${paths}${note}${progress}${next}${expiry}`
}

function renderClaimsWarning(claims) {
  if (!Array.isArray(claims) || claims.length === 0) return []
  return [
    `⚠ 本项目有 ${claims.length} 个活跃认领——先确认你的范围是否与别人重叠，重叠就先留言协商，不要直接动手：`,
    ...claims.map((claim) => `  ${renderClaimLine(claim).slice(2)}`),
  ]
}

function renderDocLine(doc) {
  return `- ${doc.name} · ${doc.title} · ${doc.bytes} B · 更新 ${doc.updatedAt} · hash ${doc.hash}`
}

function renderMessage(entry) {
  const text = String(entry.text ?? '').trim()
  const to = entry.to ? ` → ${entry.to}` : ''
  return `[${entry.at}] ${entry.author || '?'}${to} (${entry.kind})${entry.id ? ` #${entry.id}` : ''}\n${text}`
}

export function renderReadOutput(value) {
  const lines = []
  if (value.action === 'list_projects') {
    lines.push(`项目文档库：${value.store_dir}`)
    if (value.projects.length === 0) lines.push('（还没有项目；用 project_docs_write create_project 建一个）')
    for (const project of value.projects) lines.push(renderProjectLine(project))
    return lines.join('\n')
  }
  if (value.action === 'list_docs') {
    lines.push(`项目 ${value.project} 文档（${value.store_dir}）`)
    for (const kind of ['project', 'collab', 'credential']) {
      const docs = value.docs?.[kind] ?? []
      lines.push(`${DOC_KIND_LABELS[kind]}（${docs.length}）`)
      if (docs.length === 0) lines.push('- （空）')
      for (const doc of docs) lines.push(renderDocLine(doc))
    }
    return lines.join('\n')
  }
  if (value.action === 'read_doc') {
    lines.push(`${value.project} · ${DOC_KIND_LABELS[value.doc.kind]} · ${value.doc.name}`)
    lines.push(`hash ${value.doc.hash} · ${value.doc.bytes} B · 更新 ${value.doc.updatedAt}`)
    const warning = renderClaimsWarning(value.claims)
    if (warning.length > 0) {
      lines.push('')
      lines.push(...warning)
    }
    lines.push('')
    lines.push(value.doc.content)
    return lines.join('\n')
  }
  if (value.action === 'search_docs') {
    lines.push(`文档检索「${value.query}」${value.project ? `（项目 ${value.project}）` : '（全部项目）'}：命中 ${value.total}${value.total > value.hits.length ? `，显示 ${value.hits.length}` : ''}`)
    if (value.hits.length === 0) {
      lines.push('（没有命中——说明库里没有现成结论；可以放心从头研究，研究完把结论回写进项目文档）')
    }
    for (const hit of value.hits) {
      const tag = hit.archived ? ' [已归档]' : ''
      lines.push(`- ${hit.project} · ${hit.kind}${tag} · ${hit.name}（${hit.bytes} B）`)
      if (hit.snippet) lines.push(`  …${hit.snippet}…`)
    }
    return lines.join('\n')
  }
  if (value.action === 'list_claims') {
    lines.push(`项目 ${value.project} 的活跃认领（${value.claims.length}）`)
    if (value.claims.length === 0) lines.push('（没有活跃认领——开工前用 claim_work 登记一条，别人才看得到你）')
    for (const claim of value.claims) lines.push(renderClaimLine(claim))
    if (value.claims.length > 1) {
      lines.push('')
      lines.push(
        '⚠ 多个 agent 正在同一项目上：这就是你的协作对象，不是各占一块地。' +
          '用 claim_work（claim_id + progress + next_step）更新自己的进度与下一步，' +
          '并用 post_message（to: 对方 agent）同步约定；对方进度变了就先确认，不要直接覆盖。',
      )
    }
    return lines.join('\n')
  }
  if (value.action === 'list_messages') {
    lines.push(`${value.project} · ${BOARD_LABELS[value.board]}（显示最新 ${value.entries.length} / 共 ${value.total}）`)
    if (value.entries.length === 0) lines.push('（空）')
    for (const entry of value.entries) lines.push(renderMessage(entry))
    return lines.join('\n')
  }
  if (value.action === 'flow_status') {
    lines.push(`流程板 · ${value.project} · 生成于 ${value.generated_at}（只读，不替代 claim_work / verify_deliverable）`)
    lines.push('')
    lines.push(`认领（${value.claims.count}）`)
    if (value.claims.items.length === 0) lines.push('- （没有活跃认领）')
    for (const item of value.claims.items) {
      const left = item.remaining_minutes === null ? '剩余时间未知' : item.remaining_minutes > 0 ? `剩余 ${item.remaining_minutes} 分钟` : '已到到期时间'
      lines.push(`- #${item.claim_id} · ${item.agent} → ${item.scope} · ${left}${item.expires_soon ? ' · 临期' : ''}`)
    }
    lines.push('')
    lines.push(`Team 任务板（scope: ${value.tasks.scope}）`)
    if (!value.tasks.available) lines.push(`- 不可用（${value.tasks.reason}）——这不等于没有任务`)
    else if (value.tasks.items.length === 0) lines.push('- （当前会话没有任务）')
    else {
      for (const task of value.tasks.items) {
        const owner = task.owner ? ` · owner ${task.owner}` : ''
        const blocked = task.blocked_by.length > 0 ? ` · blocked_by ${task.blocked_by.join(', ')}` : ''
        lines.push(`- #${task.id} [${task.status}] ${task.subject}${owner}${blocked}${task.ready ? ' · ready' : ''}`)
      }
    }
    lines.push('')
    lines.push(`证据（最近 ${value.evidence.length} 条）`)
    if (value.evidence.length === 0) lines.push('- （没有登记过 verify_deliverable）')
    for (const entry of value.evidence) {
      lines.push(`- ${entry.target || '(未写目标)'} · ${entry.verified_at} · ${entry.agent || '(未知 agent)'}`)
      if (entry.artifacts.length === 0) lines.push(`  - 无可核对产物${entry.note ? `：${entry.note}` : ''}`)
      for (const artifact of entry.artifacts) {
        const current = artifact.current_md5 ? ` · 当前 md5 ${artifact.current_md5}` : ''
        lines.push(`  - [${artifact.status}] ${artifact.path} · 记录 md5 ${artifact.recorded_md5 || '（无）'}${current}${artifact.note ? ` · ${artifact.note}` : ''}`)
      }
    }
    lines.push('')
    lines.push(`下一步（${value.next_actions.length}）`)
    if (value.next_actions.length === 0) lines.push('- 无（没有临期认领、没有漂移证据、没有阻塞任务）')
    for (const action of value.next_actions) lines.push(`- ${action}`)
    return lines.join('\n')
  }
  if (value.action === 'find_tools') {
    lines.push(`公共工具库${value.query ? `（查询：${value.query}）` : ''}：${value.tools.length} 条`)
    if (value.tools.length === 0) lines.push('（没有匹配的工具；可用 project_docs_write register_tool 登记）')
    for (const tool of value.tools) {
      lines.push(`- [${tool.project}] ${tool.name} — ${tool.summary}`)
      lines.push(`  运行：${tool.command}`)
      if (tool.usage) lines.push(`  用法：${tool.usage.split('\n')[0]}`)
      if (tool.tags.length > 0) lines.push(`  标签：${tool.tags.join(', ')}`)
    }
    return lines.join('\n')
  }
  return JSON.stringify(value, null, 2)
}

export function renderWriteOutput(value) {
    if (value !== null && typeof value === 'object' && value.written === false && typeof value.message === 'string') return value.message
  if (value.action === 'write_doc' || value.action === 'append_doc') {
    return `${value.created ? '已创建' : '已更新'} ${value.project} · ${DOC_KIND_LABELS[value.doc.kind]} · ${value.doc.name}\n新 hash ${value.doc.hash} · ${value.doc.bytes} B · 更新 ${value.doc.updatedAt}`
  }
  if (value.action === 'post_message') {
    return `已在 ${value.project} 的 ${BOARD_LABELS[value.entry.board]} 留言（${value.entry.kind}，${value.entry.author}）：\n${value.entry.text}`
  }
  if (value.action === 'register_tool') {
    return `已登记工具 ${value.tool.name}（${value.project}）：${value.tool.summary}\n运行：${value.tool.command}`
  }
  if (value.action === 'claim_work') {
    const claim = value.claim
    const progress = claim.progress ? `\n进度：${claim.progress}` : ''
    const next = claim.nextStep ? `\n下一步：${claim.nextStep}` : ''
    const updated = value.claim.updated === true ? '已更新' : '已认领'
    const peers = Array.isArray(value.peers) ? value.peers : []
    const peerBlock = peers.length === 0
      ? ''
      : '\n\n⚠ 本项目还有 ' + peers.length + ' 个 agent 也在动：' +
        peers.map((peer) => `\n- ${peer.agent} → ${peer.scope}${peer.progress ? ` · 进度：${peer.progress}` : ''}${peer.nextStep ? ` · 下一步：${peer.nextStep}` : ''}`).join('') +
        '\n这就是协作对象。请立刻：1) 用 post_message（to: 对方 agent，message_kind: "claim"）同步你负责的块与下一步；' +
        '2) 每完成一个里程碑用 claim_work（claim_id: ' + claim.id + ' + progress + next_step）更新进度；' +
        '3) 对方进度变了先看 list_claims 再动，不要互相覆盖。'
    const remaining = remainingMinutes(claim)
    const expiryNote = remaining === null
      ? ''
      : ` · 剩余 ${remaining} 分钟${remaining <= CLAIM_EXPIRING_MINUTES ? '（临期，请尽快用 claim_work + claim_id 续租）' : ''}`
    return `${updated} ${value.project} · ${claim.agent} → ${claim.scope}${progress}${next}\n认领号 #${claim.id} · 到期 ${claim.expiresAt}${expiryNote}（用 claim_work + claim_id 续租并更新进度；收工请 release_claim）${peerBlock}`
  }
  if (value.action === 'release_claim') {
    const released = value.released ?? []
    return `已释放 ${value.project} 的 ${released.length} 条认领（剩 ${value.remaining} 条活跃）\n${released.map((claim) => `- #${claim.id} · ${claim.agent} → ${claim.scope}`).join('\n')}`
  }
  if (value.action === 'create_project') {
    return `${value.created ? '已创建' : '已更新'}项目 ${value.project.id} · ${value.project.title}${value.project.root ? `\n路径：${value.project.root}` : ''}`
  }
  if (value.action === 'verify_deliverable') {
    const record = value.verification ?? {}
    const dims = Array.isArray(record.dimensions) ? record.dimensions.join(' / ') : ''
    return (
      `已登记交付验证 ${value.project}${record.target ? ` · ${record.target}` : ''}\n` +
      `结论：${record.summary ?? ''}\n` +
      `证据维度：${dims}（hash ${record.hash ?? '?'}）\n` +
      `已登记，但这不等于证据成立：工具只核对了这段文字里有没有写全这几类要素，无法核实内容真假。\n` +
      `汇报时必须自己说明证据是自陈的，别把「登记过」说成「被验证过」。`
    )
  }
  if (value.action === 'trace_report') {
    const markers = Array.isArray(value.markers) ? value.markers.join('、') : ''
    return `已提交消费端追踪（${value.project}），断路器已解锁——可以继续改代码。\n识别到的证据类型：${markers}`
  }
  if (value.action === 'bundle_check') {
    const head = value.target ? `${value.project} · ${value.target}\n` : `${value.project}\n`
    return `${head}${value.report ?? ''}`
  }
  return JSON.stringify(value, null, 2)
}

const KB_RISK_MARK = { low: '·', medium: '▲', high: '▲▲', critical: '⛔' }

function renderKbRow(row) {
  const mark = KB_RISK_MARK[row.risk] ?? '·'
  const owner = row.owner_project ? ` · 归属 ${row.owner_project}` : ''
  return `- ${mark} \`${row.key}\` r${row.revision} · ${row.title}${owner}`
}

/**
 * Renders the base for a human reading a transcript. The value line matters
 * more than the metadata: the whole point is that a stale 40G in one project's
 * notes loses to the live number here.
 */
export function renderKbOutput(value) {
  const lines = []
  if (value.action === 'status') {
    const count = value.resources
    lines.push(`统一信息库：${typeof count === 'number' ? count : '?'} 条资源 · ${value.changes ?? 0} 条变更记录 · 更新于 ${value.updated_at ?? '?'}`)
    if (value.by_kind !== null && typeof value.by_kind === 'object') {
      lines.push(`类别：${Object.entries(value.by_kind).map(([kind, n]) => `${kind} ${n}`).join(' / ')}`)
    }
    if (value.by_project !== null && typeof value.by_project === 'object') {
      const top = Object.entries(value.by_project).sort((left, right) => right[1] - left[1]).slice(0, 8)
      if (top.length > 0) lines.push(`涉及项目最多的几个：${top.map(([id, n]) => `${id}(${n})`).join('、')}`)
    }
    if (Array.isArray(value.projects) && value.projects.length > 0) {
      lines.push(`共涉及 ${value.projects.length} 个项目：${value.projects.join('、')}`)
    }
    if (value.store_dir) lines.push(`存储：${value.store_dir}`)
    return lines.join('\n')
  }
  if (value.action === 'list') {
    lines.push(`统一信息库 · 命中 ${value.total} 条${value.total === 0 ? '（试试 kb action="status" 看全貌）' : ''}`)
    for (const row of value.resources) {
      lines.push(renderKbRow(row))
      if (row.value) lines.push(`  当前值：${String(row.value).replace(/\n/g, ' ').slice(0, 200)}`)
    }
    return lines.join('\n')
  }
  if (value.action === 'get' || value.action === 'history') {
    const entry = value.resource
    lines.push(`${entry.title}（\`${entry.key}\` r${entry.revision}）`)
    lines.push(`当前值：${entry.value}`)
    if (entry.notes) lines.push(`备注：${entry.notes}`)
    lines.push(`风险：${entry.risk} · 状态：${entry.status}${entry.owner_project ? ` · 归属 ${entry.owner_project}` : ''}`)
    if ((entry.projects ?? []).length > 0) lines.push(`涉及项目：${entry.projects.join('、')}`)
    for (const source of entry.sources ?? []) lines.push(`来源：${source}`)
    lines.push(`最后一次改动：${entry.updated_at} by ${entry.updated_by} —— ${entry.reason}`)
    const revisions = value.revisions ?? []
    if (revisions.length > 0) {
      lines.push('')
      lines.push(`历史（最近 ${revisions.length} 条，旧的在前）：`)
      for (const rev of revisions.slice().reverse()) {
        lines.push(`  r${rev.revision} · ${rev.at} · ${rev.author} · ${rev.reason}`)
        lines.push(`    ${String(rev.before_value ?? '—').replace(/\n/g, ' ')} → ${String(rev.after_value ?? '').replace(/\n/g, ' ')}`)
      }
    }
    return lines.join('\n')
  }
  if (value.action === 'view') {
    lines.push(`项目 ${value.project} 在统一信息库里的相关条目（${value.mine.length} 条）`)
    if (value.mine.length === 0) lines.push('（没有直接相关的条目）')
    for (const row of value.mine) {
      lines.push(renderKbRow(row))
      if (row.value) lines.push(`  当前值：${String(row.value).replace(/\n/g, ' ')}`)
      if (row.notes) lines.push(`  为什么相关：${String(row.notes).slice(0, 220)}`)
    }
    const elsewhere = value.critical_elsewhere ?? []
    if (elsewhere.length > 0) {
      lines.push('')
      lines.push(`别处的 critical 资源（${elsewhere.length} 条，你动到它们会伤到别人）：`)
      for (const row of elsewhere) lines.push(renderKbRow(row))
    }
    return lines.join('\n')
  }
  if (value.action === 'record_change' || value.action === 'create_resource') {
    const entry = value.resource
    const before = value.before ?? null
    lines.push(`已记录 ${entry.title}（\`${entry.key}\`）→ r${entry.revision}`)
    if (before !== null && before !== undefined && typeof before.value === 'string') {
      lines.push(`变更前：${before.value}`)
    }
    lines.push(`变更后：${entry.value}`)
    lines.push(`作者：${entry.updated_by} · 涉及项目：${(entry.projects ?? []).join('、') || '（未标注）'}`)
    lines.push(`原因：${entry.reason}`)
    lines.push('已写入不可变修订与 CHANGELOG.md，其他项目下次读到的就是这个值。')
    return lines.join('\n')
  }
  if (value.action === 'audit') {
    lines.push(`已登记核对（${value.at}）：${value.stage}`)
    lines.push(`覆盖 ${value.covered.length} 条：${value.covered.join('、')}`)
    if (value.note) lines.push(`结论：${value.note}`)
    lines.push(`凭据 #${value.audit_id}——门禁现在认这条记录。`)
    return lines.join('\n')
  }
  if (value.action === 'gate') {
    if (value.ok) {
      return `门禁通过：${value.author} 已覆盖 ${value.covered.length} 条条目的最新修订。`
    }
    const blocked = [`门禁未通过：${value.author} 还有 ${value.uncovered.length} 条没核对到最新修订。`]
    for (const item of value.uncovered) blocked.push(`- \`${item.key}\` r${item.revision} · ${item.title}`)
    if ((value.missing ?? []).length > 0) blocked.push(`库里不存在：${value.missing.join('、')}`)
    blocked.push('先 kb action="get" 读这些条目，再用 kb action="audit"（author + project + stage）登记核对。')
    return blocked.join('\n')
  }
  if (value.action === 'refresh_views') {
    return `已刷新项目视图 ${value.count ?? (value.written ?? []).length} 个`
  }
  return JSON.stringify(value, null, 2)
}
