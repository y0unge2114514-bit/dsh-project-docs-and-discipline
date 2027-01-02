// Project binding: decide whether this session knows which project it belongs to,
// and if not, what to ask the human.
//
// Why this exists: the doc store is keyed by project, and an agent that guesses
// wrong writes the right facts into the wrong project. The worst case is an
// "overview" project whose root is an ancestor of several real projects -- every
// session started inside a child matched the overview first, so independent work
// kept landing in one merged document. Guessing cannot be fixed by better
// heuristics; the only reliable answer is to ask, once, with a short list.
//
// Pure logic on purpose: no Cordis, no filesystem. The caller supplies the
// project list, the cwd and (optionally) an already recorded binding.

/** Fold a path for comparison: backslashes, no trailing separator, lower case. */
export function foldPath(value) {
  if (typeof value !== 'string') return ''
  const text = value.trim().replace(/[\\/]+/g, '\\').replace(/[\\/\s]+$/, '')
  return text.toLowerCase()
}

/** True when `root` is `target` or one of its ancestors, on a separator boundary. */
export function isInside(root, target) {
  const outer = foldPath(root)
  const inner = foldPath(target)
  if (outer === '' || inner === '') return false
  if (inner === outer) return true
  return inner.startsWith(`${outer}\\`)
}

/**
 * True when another project's root lives inside this one. Such a project is an
 * "overview": writing into it is how independent work got merged into one
 * document in the first place, so it must never be chosen silently.
 */
export function isOverviewProject(project, projects) {
  const list = Array.isArray(projects) ? projects : []
  if (project === null || typeof project !== 'object') return false
  // 显式标记优先：总览项目的 root 往往就是十几个项目的父目录，靠路径推断
  // 需要别的项目恰好也登记了 root；一旦它们没登记 root，推断就失效，
  // 于是工作照样会被写进总览。标记是这条路唯一的硬依据。
  if (project.overview === true) return true
  if (typeof project.root !== 'string' || project.root === '') return false
  return list.some(
    (other) =>
      other !== null &&
      typeof other === 'object' &&
      other.id !== project.id &&
      typeof other.root === 'string' &&
      other.root !== '' &&
      foldPath(other.root) !== foldPath(project.root) &&
      isInside(project.root, other.root),
  )
}

/** Projects whose root sits strictly inside `container`. */
export function childrenOf(container, projects) {
  const list = Array.isArray(projects) ? projects : []
  if (container === null || typeof container !== 'object' || typeof container.root !== 'string' || container.root === '') return []
  return list
    .filter((project) => project !== null && typeof project === 'object' && project.id !== container.id && typeof project.root === 'string' && project.root !== '')
    .filter((project) => isInside(container.root, project.root))
    .sort((a, b) => String(a.title ?? a.id).localeCompare(String(b.title ?? b.id), 'zh-Hans-CN'))
}

/**
 * Split the projects whose root contains `cwd` into the ones the session can
 * reasonably claim ("specific") and the ancestors that merely happen to contain
 * them ("overview"). A matched project that itself contains other projects also
 * counts as an overview -- that is the merged-document shape.
 */
export function classifyMatches(cwd, projects) {
  const list = Array.isArray(projects) ? projects : []
  const matches = list
    .filter((project) => project !== null && typeof project === 'object')
    .filter((project) => typeof project.root === 'string' && project.root !== '')
    .filter((project) => isInside(project.root, cwd))
    .sort((a, b) => foldPath(b.root).length - foldPath(a.root).length)
  const overview = matches.filter(
    (project) =>
      matches.some((other) => other !== project && foldPath(other.root) !== foldPath(project.root) && isInside(project.root, other.root)) ||
      isOverviewProject(project, list),
  )
  const specific = matches.filter((project) => !overview.includes(project))
  return { matches, specific, overview }
}

/**
 * Decide what this session must do before writing anything.
 *
 * state:
 *   'none'  -- the human chose "no project, answer directly"; every project gate
 *              stays out of the way for this session.
 *   'ok'    -- the human already picked a project for this session (or there is no
 *              cwd to judge, e.g. a background session).
 *   'ask'   -- nobody confirmed anything yet. Note that a *unique* path match is
 *              still an ask: a directory resembling a project is not the human
 *              saying "yes, that one". Measured live -- once the gate silently
 *              accepted unique matches, an agent picked an unrelated project and
 *              built a new one on top of it.
 */
export function bindingVerdict({ cwd, projects, binding, recent } = {}) {
  if (binding !== null && typeof binding === 'object' && typeof binding.projectId === 'string' && binding.projectId !== '') {
    if (binding.projectId === BINDING_NONE) return { state: 'none', candidates: [], overview: [], reason: 'human_choice' }
    const bound = (Array.isArray(projects) ? projects : []).find((project) => project !== null && typeof project === 'object' && project.id === binding.projectId)
    if (bound !== undefined) return { state: 'ok', bound, candidates: [], overview: [], reason: 'recorded' }
  }
  if (typeof cwd !== 'string' || cwd.trim() === '') return { state: 'ok', candidates: [], overview: [], reason: 'no_cwd' }
  const { specific, overview } = classifyMatches(cwd, projects)
  if (specific.length === 1) return { state: 'ask', bound: undefined, candidates: specific, overview, reason: 'unique_match' }
  // Only overview roots matched: offer the projects underneath instead of letting
  // the session write into the container.
  const children = overview.length > 0 ? childrenOf(overview[0], projects) : []
  const candidates =
    specific.length > 0 ? specific : children.length > 0 ? children : overview.length > 0 ? overview : fallbackProjects(recent)
  return {
    state: 'ask',
    candidates,
    overview,
    reason: specific.length > 1 ? 'siblings' : overview.length > 0 ? 'overview_only' : 'no_match',
  }
}

/** Binding value meaning "this session does not belong to any project". */
export const BINDING_NONE = 'none'

/** Newest-touched projects, used when the cwd matches nothing at all. */
export function fallbackProjects(recent, limit = 4) {
  const list = Array.isArray(recent) ? recent.filter((project) => project !== null && typeof project === 'object') : []
  return list.slice(0, Math.max(1, limit))
}

const shorten = (value, size) => (typeof value === 'string' && value.length > size ? `${value.slice(0, size - 1)}…` : typeof value === 'string' ? value : '')

/**
 * The question to ask the human, in the order the user asked for:
 *   1. the best guess (recommended)
 *   2. the next plausible one
 *   3. no project -- answer directly, no document
 *   4. free text
 */
export function questionPlan(verdict) {
  const candidates = Array.isArray(verdict?.candidates) ? verdict.candidates : []
  const best = candidates[0]
  const second = candidates[1]
  const options = []
  if (best !== undefined) {
    options.push({
      label: `${shorten(best.title, 40)}（${shorten(best.id, 32)}）（推荐）`,
      description: '按当前目录推断，这个项目最可能就是这次要改的。',
    })
  }
  if (second !== undefined) {
    options.push({
      label: `${shorten(second.title, 40)}（${shorten(second.id, 32)}）`,
      description: '同样落在当前目录范围内，但可能性次之。',
    })
  }
  // No candidate at all means the store is empty (fresh machine) or nothing is even
  // close. Without this option the agent has no way to create the project it needs
  // and ends up degrading to "no document at all" -- which is what a fresh install
  // actually reported. Only added when there is no candidate, so the documented
  // four-option order is untouched whenever there is something to pick.
  if (best === undefined) {
    options.push({
      label: '新建项目（这里还没有合适的项目，我建一个新的）',
      description: '用 project_docs_write → action: "create_project" 建（要给 id、title 和 root 目录），建完会自动把本会话绑到它上面。',
    })
  }
  options.push({
    label: '本次不绑定具体项目（产物登记在 none 占位项目下，不是完全不留痕）',
    description: '本次只回答问题，不写项目文档、不动代码；所有项目门禁对本次会话关闭。',
  })
  options.push({
    label: '自己填（我给项目名或路径）',
    description: '上面的都不对时选它，然后直接告出项目 id、标题或目录。',
  })
  const where = best !== undefined && typeof best.id === 'string' ? shorten(best.id, 32) : ''
  return {
    header: '确认项目',
    question: where === '' ? '这次的工作属于哪个项目？' : `这次的工作属于哪个项目？（当前目录最像 \`${where}\`）`,
    options,
  }
}

const guard = (value) => value.replace(/[\r\n]+/g, ' ')

/** Render the ask plan as text the agent can paste into ask_user_question. */
export function questionText(plan) {
  const head = `**${guard(plan.header)}**：${guard(plan.question)}`
  const lines = plan.options.map((option, index) => `${index + 1}. ${guard(option.label)}`)
  return [head, ...lines].join('\n')
}

/** The message a blocked agent sees. It must be actionable, not just a refusal. */
export function bindingMessage({ verdict, plan }) {
  const reason =
    verdict?.reason === 'siblings'
      ? '当前目录同时落在多个项目里，选错了会把这次的工作写进别人的文档。'
      : verdict?.reason === 'overview_only'
        ? '当前目录只是一个「总览」项目的父目录，它下面还有更具体的项目；写进总览等于又制造一次错误归并。'
        : verdict?.reason === 'unique_match'
          ? '当前目录只落在一个项目里，但这是路径推断，不是人类确认；这个会话还没确认过归属，所以仍要问一次。'
          : '当前目录没有对应任何项目。'
  return [
    `项目确认门禁：${reason}`,
    '',
    '先问人类属于哪个项目，Options 按下面这个顺序给（第一个是模型推断的最佳可能，第二个是次要可能，第三个是不建文档直接回答，第四个是让人类自己填）：',
    '',
    questionText(plan),
    '',
    '问完把答案记下来：project_docs_write → action: "bind_project"，project 填选中的项目 id；选「不建文档」就填 "none"。记录之后本会话的项目门禁不再拦你。',
    '嵌套宿主请将确认的项目 id 填入后单独执行：inspect(await tools.project_docs_write({"action":"bind_project","project":"<id>"}))',
    ...(Array.isArray(verdict?.candidates) && verdict.candidates.length === 0
      ? [
          '',
          '这里没有任何候选项目，所以上面多了一条「新建项目」：确实该单独建档时，用 project_docs_write → action: "create_project"（给 id、title、root 目录）把项目建出来——建完会自动把本会话绑到它上面，不用再 bind 一次；不要为了过关挑一个不相干的项目凑合，也不要在没有项目的情况下直接开写。',
        ]
      : []),
  ].join('\n')
}

/**
 * Where is this write going to land, versus where the session is bound?
 *
 * `binding` alone says nothing about the target: a session bound to A can still
 * pass `project: 'B'` and write into B. That is exactly how a brand-new project
 * got entangled with an old one, so every project-scoped write is checked.
 * No binding, "no project", or a missing `project` argument are all left alone --
 * the other gates already own those cases.
 */
export function writeTargetVerdict({ project, binding } = {}) {
  const bound = typeof binding?.projectId === 'string' ? binding.projectId.trim() : ''
  const target = typeof project === 'string' ? project.trim() : ''
  if (bound === '' || bound === BINDING_NONE) return { state: 'ok', bound, target }
  if (target === '' || target === bound) return { state: 'ok', bound, target }
  return { state: 'mismatch', bound, target }
}

/** Message for a write aimed at a project other than the bound one. */
export function targetMismatchMessage(verdict) {
  const bound = guard(typeof verdict?.bound === 'string' ? verdict.bound : '')
  const target = guard(typeof verdict?.target === 'string' ? verdict.target : '')
  return [
    `写入目标门禁：这次会话绑定的是 \`${bound}\`，但这条调用要写的是 \`${target}\`。`,
    '',
    '两个项目各写各的文档；串着写就是「新项目文档与旧项目耦合」的第一步。两条路：',
    '1. 如果这次确实该写目标项目：先 project_docs_write → action: "bind_project" 把本会话切到它，再重发这条调用；',
    '2. 如果目标填错了：把 project 改回绑定项目，或者停下来先问人类这次的工作到底属于哪个项目。',
  ].join('\n')
}

/**
 * A new project's root must not sit on top of an existing concrete project.
 *
 * Measured live: a new project was created with `root` pointing inside an old
 * project's directory, so the two projects shared one tree on disk and their
 * documents started referring to each other. Overview projects are skipped on
 * purpose -- putting a project *under* a container directory is normal.
 */
export function rootOverlapVerdict({ root, projects } = {}) {
  const own = typeof root === 'string' ? root.trim() : ''
  if (own === '') return { state: 'ok' }
  const list = Array.isArray(projects)
    ? projects.filter((entry) => entry !== null && typeof entry === 'object' && typeof entry.root === 'string' && entry.root.trim() !== '')
    : []
  for (const entry of list) {
    if (isOverviewProject(entry, list)) continue
    if (foldPath(entry.root) === foldPath(own)) return { state: 'overlap', kind: 'same', with: entry }
    if (isInside(entry.root, own)) return { state: 'overlap', kind: 'inside', with: entry }
    if (isInside(own, entry.root)) return { state: 'overlap', kind: 'contains', with: entry }
  }
  return { state: 'ok' }
}

/** Message for a create_project whose root collides with another project. */
export function rootOverlapMessage(verdict) {
  const other = verdict?.with !== null && typeof verdict?.with === 'object' ? verdict.with : {}
  const id = guard(typeof other.id === 'string' ? other.id : '')
  const title = guard(typeof other.title === 'string' ? other.title : '')
  const theirRoot = guard(typeof other.root === 'string' ? other.root : '')
  const kind =
    verdict?.kind === 'same'
      ? '和它的 root 完全一样'
      : verdict?.kind === 'inside'
        ? '落在它的 root 里面'
        : '把它的 root 包在自己的 root 里面'
  return [
    `新建项目门禁：这个 root ${kind}，撞上已有项目 \`${id}\`（${title}，root \`${theirRoot}\`）。`,
    '',
    '两个项目共用一个目录，等于把新项目建在旧项目上面；文档会互相串，之后谁也分不清哪份属于谁。',
    '先问人类：新项目到底该放哪个目录（必须是一个空目录或独立的新目录），拿到答案再 project_docs_write → action: "create_project"。',
  ].join('\n')
}
