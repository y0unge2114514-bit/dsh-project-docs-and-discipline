/**
 * Read-only shape for the session-scoped 「项目」 view.
 *
 * Pure: the Host route resolves the session binding, project catalog, gate
 * cards and in-memory task authorization. This never guesses a project from
 * cwd and never exposes one session's grant to another.
 */

function copyTask(task) {
  if (task === null || typeof task !== 'object') return null
  return {
    ...task,
    scopes: Array.isArray(task.scopes) ? [...task.scopes] : [],
  }
}

export function buildSessionContext(input = {}) {
  const sessionId = typeof input.sessionId === 'string' ? input.sessionId.trim() : ''
  const binding = input.binding !== null && typeof input.binding === 'object' ? input.binding : null
  const projects = Array.isArray(input.projects) ? input.projects : []
  const rawProjectId = binding !== null && typeof binding.projectId === 'string' ? binding.projectId : ''
  const projectId = rawProjectId !== '' && rawProjectId !== 'none' ? rawProjectId : null
  const project =
    projectId === null
      ? null
      : projects.find((item) => item !== null && typeof item === 'object' && item.id === projectId) ?? null
  const cards = Array.isArray(input.gateCards)
    ? input.gateCards.filter((card) => card !== null && typeof card === 'object')
    : []
  const gate = input.humanGate !== null && typeof input.humanGate === 'object' ? input.humanGate : {}
  const pendingTask = copyTask(gate.pending_task)
  const activeGrant = copyTask(gate.active_grant)
  const drift = input.driftReview !== null && typeof input.driftReview === 'object' ? input.driftReview : null
  const driftHold = drift !== null && drift.hold !== null && typeof drift.hold === 'object' ? { ...drift.hold } : null
  const pendingRequests = []
  if (pendingTask !== null) {
    pendingRequests.push({
      kind: 'human-grant',
      id: pendingTask.questionId ?? null,
      goal: pendingTask.goal ?? '',
      plan: pendingTask.plan ?? '',
      scopes: pendingTask.scopes,
      status: pendingTask.status ?? 'pending',
      issued_at: pendingTask.issuedAt ?? null,
      updated_at: pendingTask.updatedAt ?? pendingTask.issuedAt ?? null,
    })
  }
  if (driftHold !== null) {
    pendingRequests.push({
      kind: 'drift-hold',
      id: driftHold.questionId ?? driftHold.id ?? null,
      goal: driftHold.goal ?? '',
      reason: driftHold.reason ?? '',
      evidence: driftHold.evidence ?? '',
      appeal: driftHold.appeal ?? null,
      status: driftHold.status ?? 'pending',
      issued_at: driftHold.issuedAt ?? null,
      updated_at: driftHold.updatedAt ?? driftHold.issuedAt ?? null,
    })
  }
  for (const card of cards) {
    if (card.enabled === true) continue
    pendingRequests.push({
      kind: 'gate-card-draft',
      id: card.id,
      title: card.title ?? card.id,
      check: card.check ?? '',
      pattern: card.pattern ?? '',
      flags: card.flags ?? '',
      message: card.message ?? '',
      updated_at: card.updatedAt ?? null,
    })
  }
  return {
    session_id: sessionId,
    generated_at: typeof input.generatedAt === 'string' ? input.generatedAt : new Date().toISOString(),
    binding:
      binding === null
        ? null
        : {
            project_id: rawProjectId === '' ? null : rawProjectId,
            cwd: typeof binding.cwd === 'string' ? binding.cwd : null,
            at: typeof binding.at === 'string' ? binding.at : null,
            user_confirmed: binding.userConfirmed === true,
          },
    project:
      project === null
        ? null
        : {
            id: project.id,
            title: project.title ?? project.id,
            root: project.root ?? '',
            summary: project.summary ?? '',
            overview: project.overview === true,
            counts: project.counts !== null && typeof project.counts === 'object' ? { ...project.counts } : {},
          },
    project_missing: projectId !== null && project === null,
    gate_cards: cards.map((card) => ({ ...card })),
    human_gate: {
      enabled: gate.enabled === true,
      installed: gate.installed === true,
      pending_task: pendingTask,
      active_grant: activeGrant,
      last_invalid_at: gate.last_invalid_at ?? null,
      delivery: gate.delivery !== null && typeof gate.delivery === 'object' ? { ...gate.delivery } : null,
      persisted: gate.persisted !== null && typeof gate.persisted === 'object' ? { ...gate.persisted } : null,
    },
    drift_review:
      drift === null
        ? null
        : {
            enabled: drift.enabled === true,
            turns: drift.turns ?? 0,
            light_every: drift.light_every ?? null,
            heavy_every: drift.heavy_every ?? null,
            audit_every: drift.audit_every ?? null,
            hold: driftHold,
            last_hold: drift.last_hold !== null && typeof drift.last_hold === 'object' ? { ...drift.last_hold } : null,
            awaiting_self_review: drift.awaiting_self_review ?? null,
            last_audit: drift.last_audit ?? null,
            last_error: drift.last_error ?? '',
          },
    pending_requests: pendingRequests,
  }
}

/** The project id a session binding points at, or null for unbound / "none". */
export function boundProjectId(binding) {
  const id = binding !== null && typeof binding === 'object' && typeof binding.projectId === 'string' ? binding.projectId : ''
  return id !== '' && id !== 'none' ? id : null
}
