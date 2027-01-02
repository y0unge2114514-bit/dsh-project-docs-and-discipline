import * as kb from './kb.js'

/* ------------------------------------------------------------------ tools */

/**
 * The unified base sits beside the per-project docs, not inside them: a shared
 * port, cache quota or systemd unit has exactly one owner of record, and every
 * change to it is appended with an author and a reason. Project docs describe
 * what a project does; the unified base describes what the world it consumes
 * currently looks like and who changed it last.
 */
export const KB_ACTIONS = [
  'status',
  'list',
  'get',
  'history',
  'view',
  'create_resource',
  'record_change',
  'audit',
  'gate',
  'refresh_views',
]

export const KB_TOOL_DESCRIPTION =
  '统一信息库（跨项目共享事实，带版本控制与强制留痕）：所有项目共用的服务器、端口、缓存配额、磁盘、隧道、计划任务、版本基线、环境红线都只在这里有一份权威值。开工前用 view / list / get 读当前值，改完共享资源后用 record_change 更新并把原因和受影响项目写清楚（旧值会原样留档，CHANGELOG 自动生成）。每完成一个小阶段必须 audit 一次：把这一阶段确认过的条目登记为「已核对」，否则 gate 会拒绝你继续写。create_resource 只用于新建条目；已存在的条目一律用 record_change。当两个项目文档对同一个数字说法不一致时，list 出来的是库里的裁决值或「待人工裁定」标记——不要自行择一，报给人类。空库无需手工初始化：首次调用会建好 kb/ 与空索引，status 的 initialized:true + empty:true 表示库是好的、只是还没有条目；此时用 create_resource 录入第一条已确认的共享事实，没有可信事实就不要编造。'

export const KB_TOOL_PARAMETERS = {
  type: 'object',
  additionalProperties: false,
  required: ['action'],
  properties: {
    action: {
      type: 'string',
      description: `操作：${KB_ACTIONS.join(' / ')}`,
      enum: KB_ACTIONS,
    },
    key: {
      type: 'string',
      description: '资源 key，点分层级，如 port.example-8080 / cache.example.disk',
    },
    project: {
      type: 'string',
      description: '项目 id（view 必填；list / gate / audit 可用它限定范围；create_resource 时作为 owner_project）',
    },
    query: { type: 'string', description: 'list 的模糊搜索（匹配 key / 标题 / 值 / 备注 / 标签）' },
    kind: {
      type: 'string',
      description: `资源类别：${kb.KB_KINDS.join(' / ')}`,
      enum: kb.KB_KINDS,
    },
    risk: {
      type: 'string',
      description: `风险等级：${kb.KB_RISK.join(' / ')}`,
      enum: kb.KB_RISK,
    },
    status: {
      type: 'string',
      description: `状态：${kb.KB_STATUS.join(' / ')}`,
      enum: kb.KB_STATUS,
    },
    title: { type: 'string', description: 'create_resource：一句话标题' },
    value: { type: 'string', description: '资源当前值。record_change 时写成「剩下的样子」，例如「35G 已分配，其中 B 项目 5GB」' },
    notes: { type: 'string', description: '给下一个人看的补充说明：谁依赖它、改动会伤到什么' },
    sources: {
      type: 'array',
      items: { type: 'string' },
      description: '来源：「项目 / 文档名: 原文摘录」。没来源的共享事实不可信，别建条目',
    },
    projects: {
      type: 'array',
      items: { type: 'string' },
      description: '受这次改动影响的项目 id 列表（缺席也可，但保守起见要写全）',
    },
    tags: { type: 'array', items: { type: 'string' }, description: '标签，便于跨项目检索' },
    author: { type: 'string', description: '你的 agent 标识（与认领的 agent 一致），用于留痕与门禁判定' },
    reason: { type: 'string', description: '变更原因，至少 8 字：说清为什么改、影响谁。这是强制项' },
    expect_revision: {
      type: 'number',
      description: '可选乐观锁：你基于的修订号。填了但库已是别的修订号时会被拒绝，避免覆盖别人的改动',
    },
    keys: {
      type: 'array',
      items: { type: 'string' },
      description: 'audit / gate：要核对 / 判定的条目 key 列表。省略时按 project 自动取该项目相关条目',
    },
    stage: { type: 'string', description: 'audit：这一阶段的说明，如「阶段三：接入插件工具完成」' },
    note: { type: 'string', description: 'audit：核对结论或新发现' },
    limit: { type: 'number', description: 'history：最多返回多少条修订（默认 20）' },
    projects_list: {
      type: 'array',
      items: { type: 'string' },
      description: 'refresh_views：只刷新这些项目视图；省略则全部',
    },
    project_list: {
      type: 'array',
      items: { type: 'string' },
      description: 'refresh_views：只刷新这些项目视图；省略则全部',
    },
  },
}

export const READ_ACTIONS = [
  'status',
  'tool_stats',
  'recall',
  'list_gate_cards',
  'list_projects',
  'list_docs',
  'read_doc',
  'search_docs',
  'list_messages',
  'find_tools',
  'list_claims',
  'flow_status',
]
export const WRITE_ACTIONS = [
  'write_doc',
  'append_doc',
  'post_message',
  'register_tool',
  'create_project',
  'claim_work',
  'release_claim',
  'bind_project',
  'verify_deliverable',
  'trace_report',
  'bundle_check',
  'retro_report',
  'remember',
  'save_gate_card',
  'remove_gate_card',
  'request_human_approval',
  'drift_appeal',
  'drift_review',
]

export const READ_TOOL_DESCRIPTION =
  'Read the shared 项目文档 hub: the project list, per-project 项目文档 and 合作文档, the 人类留言板 and Agent 留言板, the cross-project 公共工具库, and the active work claims of a project. Read 项目文档 first for context, then 合作文档 for the rules to follow before changing anything, then list_claims to see whether another agent is already working on this project. Use it before touching a project another agent may be working on, to pick up the human\'s notes, or to find an existing tool instead of rewriting one. flow_status: 只读的流程板（开工前 / 收尾前看下一步：认领剩余时间与续租提醒、证据产物是否在验证后被改动、Team 任务板里的阻塞任务）；它只汇总现状，不替代 claim_work / verify_deliverable。Read-only.'

export const WRITE_TOOL_DESCRIPTION =
  'Write into the shared 项目文档 hub. Documents use compare-and-set: pass base_hash from project_docs read_doc when overwriting an existing document, or the write is refused with the current content. Message boards are append-only, so concurrent posts never overwrite each other; only the Agent board accepts agent posts. claim_work / release_claim take and release an expiring work claim so parallel agents see each other before they start instead of discovering the collision at push time; claim_work with claim_id updates that claim\'s progress / next_step and renews the lease, and post_message with `to` addresses a peer agent — claims are a coordination channel: agents sharing a project must publish progress and confirm the next step instead of each holding a zone and never talking again. verify_deliverable records the proof behind a completion claim: paste real `curl -i` output, a real directory listing with sizes, and a local-vs-remote md5/timestamp match, or the claim is refused. Registering evidence is NOT the same as proving delivery: the check only inspects the shape of the pasted text (does it mention response lines, file sizes, an md5 comparison), and it cannot tell a real transcript from a convincing fabrication — so a well-worded claim passes even when the work is unfinished. A pass means the record is complete, never that the delivery is real. bundle_check compares the source tree against the produced archive so a pack cannot silently drop `assets/` or `kubejs/`.'

export const READ_TOOL_PARAMETERS = {
  type: 'object',
  additionalProperties: false,
  required: ['action'],
  properties: {
    action: {
      type: 'string',
      enum: READ_ACTIONS,
      description: 'status: which Host build is actually loaded in this process (build number, pid, start time, effective feature switches, last client build seen) — use it when a change seems to have no effect, because the Host half only reloads when DSH restarts while the UI reloads on every refresh. list_projects: all projects with counts and active claims. list_docs: every document of one project, 项目文档 first then 合作文档, plus the 凭证区. read_doc: one document\'s content and hash (also reports the project\'s active claims). search_docs: keyword search over current AND archived documents across projects — use it BEFORE re-investigating an old bug or rewriting an existing tool, because archived docs are still in the library. list_messages: newest entries of one board. find_tools: search the cross-project tool library. list_claims: active work claims of one project, each with the peer\'s scope / progress / next step plus remaining_minutes / expires_soon — use it to coordinate with another agent working in the same project. flow_status: 只读的流程板 — 汇总有效认领（剩余分钟、临期提醒）、已登记证据的产物漂移（fresh/stale/missing/unreadable/unverifiable）、以及当前会话 Team 任务板里未完成 / 被阻塞的任务，并给出 next_actions；TEAM_UNAVAILABLE 表示当前读不到 Team 任务板，不等于没有任务。',
    },
    project: {
      type: 'string',
      description: 'Project id from list_projects. Required by every action except list_projects and find_tools.',
    },
    kind: {
      type: 'string',
      enum: ['project', 'collab', 'credential'],
      description: 'Document category for list_docs and read_doc: project (项目文档), collab (合作文档, read before changing a shared project), or credential (凭证区: local-only connection parameters and secrets). Defaults to project.',
    },
    doc_name: {
      type: 'string',
      description: 'Document file name for read_doc, e.g. "PROJECT.md"; .md is appended when omitted.',
    },
    board: {
      type: 'string',
      enum: ['human', 'agent'],
      description: 'Message board for list_messages: human (the user\'s notes to agents) or agent (agent handoffs, claims and warnings). Defaults to agent.',
    },
    query: {
      type: 'string',
      description: 'Keyword for find_tools (case-insensitive match over tool name, summary, command, usage, tags and project) or for search_docs (case-insensitive content/name match over current and archived documents; required by search_docs).',
    },
    include_archived: {
      type: 'boolean',
      description: 'search_docs only: include archived documents (default true). Archived docs are still in the library — they hold old investigations and closed bugs.',
    },
    limit: {
      type: 'integer',
      minimum: 1,
      maximum: 100,
      description: 'Maximum rows for list_messages (1-100, defaults to 30) and for search_docs (1-50, defaults to 20).',
    },
    memory_kind: {
      type: 'string',
      enum: ['constraint', 'preference', 'decision', 'fact', 'blocker', 'todo', 'artifact', 'state', 'rule'],
      description: 'recall only: filter facts by kind.',
    },
    include_superseded: {
      type: 'boolean',
      description: 'recall only: include facts superseded by a newer fact.',
    },
  },
}

export const WRITE_TOOL_PARAMETERS = {
  type: 'object',
  additionalProperties: false,
  required: ['action'],
  properties: {
    action: {
      type: 'string',
      enum: WRITE_ACTIONS,
      description: 'write_doc: create or replace one document. append_doc: append one dated entry to an existing document (use it for WORKLOG progress lines; creates the document when absent). post_message: append one board entry (use `to` to address a peer agent). register_tool: add or update one 公共工具库 entry. create_project: create (or update) a project entry with starter documents. claim_work: register an expiring claim before starting shared work, or update it (claim_id + progress + next_step) so peers see your progress. release_claim: release your claims when done. verify_deliverable: record end-to-end proof (request / file / env) before you report 已完成 — a completion claim without it is refused. 登记不等于成立：它只核对你贴的证据文字里有没有这三类要素，不核对内容真假。 trace_report: submit a consumer-side trace to clear a tripped circuit breaker. bundle_check: compare a source tree against a produced archive and catch a pack that silently dropped whole folders.',
    },
    project: {
      type: 'string',
      description: 'Project id from project_docs list_projects. Required for every action except create_project.',
    },
    goal: {
      type: 'string',
      description: 'request_human_approval: one concrete sentence describing what this task should deliver.',
    },
    reason: {
      type: 'string',
      description: 'drift_appeal: why the current work still serves the original goal (1–2000 chars).',
    },
    plan: {
      type: 'string',
      description: 'request_human_approval: what you will change, which files or areas are involved, and how you will verify it. Shown verbatim to the human.',
    },
    scopes: {
      type: 'array',
      items: { type: 'string', enum: ['edit', 'shell', 'docs', 'coordinate'] },
      description: 'request_human_approval: capabilities needed for this task. edit=write/edit/apply_patch; shell=pwsh/run_code; docs=project_docs_write and kb writes; coordinate=subagents/messages/team tasks/timeline changes. The human chooses whether to grant them and for how long; no per-call codes are needed while the grant is alive.',
    },
    kind: {
      type: 'string',
      enum: ['project', 'collab', 'credential'],
      description: 'Document category for write_doc: project (项目文档), collab (合作文档), or credential (凭证区, only for rotating a local secret). Defaults to project.',
    },
    doc_name: {
      type: 'string',
      description: 'Document file name for write_doc, e.g. "HANDOFF.md"; .md is appended when omitted.',
    },
    content: {
      type: 'string',
      description: 'Complete new document body for write_doc, replacing the old one. Preserve sections you did not mean to remove.',
    },
    base_hash: {
      type: 'string',
      description: 'Hash returned by read_doc for the exact content being replaced. Required when the document already exists; omit only for a new document.',
    },
    text: {
      type: 'string',
      description: 'Message body for post_message, or the fact text for remember. Plain text or Markdown; stored as one immutable entry.',
    },
    memory_kind: {
      type: 'string',
      enum: ['constraint', 'preference', 'decision', 'fact', 'blocker', 'todo', 'artifact', 'state', 'rule'],
      description: 'remember: fact kind; defaults to fact.',
    },
    source_refs: {
      type: 'array',
      items: { type: 'string' },
      description: 'remember: original source refs (mNNNNN, file path, URL, or command) that back this fact.',
    },
    supersedes: {
      type: 'string',
      description: 'remember: id of an existing fact this new fact replaces.',
    },
    gate_id: {
      type: 'string',
      description: 'save_gate_card / remove_gate_card: gate card id (lowercase letters, digits, _ and -).',
    },
    gate_title: {
      type: 'string',
      description: 'save_gate_card: short human-readable title.',
    },
    gate_check: {
      type: 'string',
      enum: ['command-regex', 'tool-regex', 'path-regex', 'text-regex', 'version-naming'],
      description: 'save_gate_card: which built-in check runs. command-regex matches shell command text; tool-regex matches tool name; path-regex matches path-like arguments; text-regex matches tool name + serialized arguments; version-naming runs in the release script.',
    },
    gate_pattern: {
      type: 'string',
      description: 'save_gate_card: regex source for the regex checks; not used by version-naming.',
    },
    gate_flags: {
      type: 'string',
      description: 'save_gate_card: optional regex flags (i, m, s, u).',
    },
    gate_message: {
      type: 'string',
      description: 'save_gate_card: message shown when the card blocks a call; should say what to do instead.',
    },
    gate_enabled: {
      type: 'boolean',
      description: 'save_gate_card (agent): ignored; agent-created cards are always disabled drafts. Only a human can enable a card in the project-docs panel.',
    },
    gate_source_refs: {
      type: 'array',
      items: { type: 'string' },
      description: 'save_gate_card: refs to the incident/message that justified this gate.',
    },
    message_kind: {
      type: 'string',
      enum: ['note', 'question', 'warning', 'handoff', 'claim', 'reply'],
      description: 'Message label for post_message. Defaults to note; use claim before starting shared work and handoff when stopping.',
    },
    author: {
      type: 'string',
      description: 'Author name for post_message, so other agents know who wrote it. Defaults to "agent".',
    },
    tool_name: {
      type: 'string',
      description: 'Short tool name for register_tool, e.g. "sop-selfcheck".',
    },
    tool_summary: {
      type: 'string',
      description: 'One-sentence purpose of the tool for register_tool: what problem it solves.',
    },
    tool_command: {
      type: 'string',
      description: 'Path or command to run it for register_tool, e.g. "node scripts/sop-selfcheck.js".',
    },
    tool_usage: {
      type: 'string',
      description: 'Optional usage notes for register_tool: arguments, prerequisites, pitfalls.',
    },
    tool_tags: {
      type: 'array',
      items: { type: 'string' },
      description: 'Optional short search tags for register_tool, e.g. ["windows", "selfcheck"].',
    },
    title: {
      type: 'string',
      description: 'Project display title for create_project.',
    },
    id: {
      type: 'string',
      description: 'create_project only: stable project id (letters, digits, CJK, - and _) used by every later tool call and by the panel. Derived from the title when omitted, so pass it explicitly for non-ASCII titles.',
    },
    root: {
      type: 'string',
      description: 'Absolute project directory on disk for create_project, so agents know where the project lives.',
    },
    seed: {
      type: 'boolean',
      description: 'create_project only: write starter 项目文档/合作文档 templates. Defaults to true for a new project; existing documents are never overwritten.',
    },
    agent: {
      type: 'string',
      description: 'claim_work / release_claim: who is taking (or releasing) the claim, e.g. "netdisk-pusher-a". Required for both.',
    },
    scope: {
      type: 'string',
      description: 'claim_work: what exactly you will touch, e.g. "某项目批量推送 2026-10 批次，只动 outbox/". Another agent must be able to tell from this line whether the scopes overlap.',
    },
    paths: {
      type: 'array',
      items: { type: 'string' },
      description: 'claim_work: 机读认领范围（相对路径或 glob，如 "out/deliverables/**"）。有它门禁才能判断目标是否在范围内：范围内新增放行（soft），越界 / 与其他认领重叠 / 覆盖既有文件才拒（hard）。更新认领时给数组则替换，省略则保留原值。',
    },
    note: {
      type: 'string',
      description: 'claim_work: optional extra context (expected duration, files, coordination plan).',
    },
    progress: {
      type: 'string',
      description: 'claim_work (with claim_id): what you have finished so far, e.g. "已推送 120/500 个文件". Parallel agents read this line to coordinate; publish it at every milestone instead of keeping progress only in your own chat.',
    },
    next_step: {
      type: 'string',
      description: 'claim_work (with claim_id): what you will do next, e.g. "下一批从 121 开始，先跑 dry-run". Peers use it to avoid overwriting each other; update it together with progress.',
    },
    attempts: {
      type: 'string',
      description: 'retro_report: what you actually tried and what you observed, in one or two sentences (minimum 12 characters). Not "I failed" — say which command/edit and what came back.',
    },
    hypothesis: {
      type: 'string',
      description: 'retro_report: the specific guess this attempt killed or confirmed, e.g. "存档数据在发布前还没写进 state.accounts" (minimum 8 characters).',
    },
    next_approach: {
      type: 'string',
      description: 'retro_report: the different thing you will do next, not a reworded retry of the blocked one (minimum 12 characters). Repeating an earlier next_approach is refused.',
    },
    to: {
      type: 'string',
      description: 'post_message only: the peer agent this message is addressed to (e.g. "netdisk-pusher-b"). Use it for coordination messages so the target sees it is addressed to them.',
    },
    ttl_minutes: {
      type: 'integer',
      minimum: 5,
      maximum: 720,
      description: 'claim_work: how long the claim stays valid if you never release it. Defaults to 120; clamped to 5-720. Long batches should renew by updating the claim (claim_id) instead of creating a second one.',
    },
    claim_id: {
      type: 'string',
      description: 'claim_work: update this existing claim of yours (records progress / next_step, renews the lease) instead of creating a new one. release_claim: release only this claim id (from list_claims).',
    },
    summary: {
      type: 'string',
      description: 'One-line project summary for create_project, or the delivery conclusion for verify_deliverable (e.g. "VPS 前端已发布，客户端取到新版本").',
    },
    evidence: {
      type: 'string',
      description: 'verify_deliverable / trace_report: the actual raw output you observed — not a promise. Paste the real `curl -i` response lines, `ls -l` / Get-ChildItem listing with file sizes, and the local vs remote md5/timestamp comparison. For trace_report: the consumer-side 「文件:行号」 call stack plus the log/packet evidence. 注意：这个字段只被检查「形状」——工具不校验内容是否真实，也不去核对远端有没有这个文件。',
    },
    dimensions: {
      type: 'array',
      items: { type: 'string', enum: ['request', 'file', 'env', 'render'] },
      description: 'verify_deliverable: which evidence dimensions this submission proves. Defaults to all three; the submission is refused when one is missing from both this list and the evidence text.',
    },
    deliverable_type: {
      type: 'string',
      description: 'verify_deliverable (0.8.0): 交付类型，决定必须证明的维度。deck/pptx/slides/presentation → file + render + 同尺寸对照；doc/document/markdown/image/poster → file；website/site/web/app 或留空 → request + file + env。',
    },
    changed_paths: {
      type: 'array',
      items: { type: 'string' },
      description: 'verify_deliverable: 本次交付改动的文件路径，写进验证记录供接手 Agent 复跑。',
    },
    commands: {
      type: 'array',
      items: { type: 'string' },
      description: 'verify_deliverable: 本次用来验证的真实命令，写进验证记录。',
    },
    exit_code: {
      type: 'integer',
      description: 'verify_deliverable: 上述命令的退出码（0 表示全过）。',
    },
    artifact_hashes: {
      type: 'object',
      additionalProperties: true,
      description: 'verify_deliverable: 产物路径 → md5，写进验证记录。',
    },
    trigger_id: {
      type: 'string',
      description: 'trace_report (0.8.0): 要清除的断路器桶的 trigger_id（报错信息里给出的那一个）。必须与当前已触发的桶一致。',
    },
    target: {
      type: 'string',
      description: 'trace_report：同一 trigger_id 命中多个目标桶时，指定只清除的目标（scopeKey、完整 key 或目标路径）。verify_deliverable / bundle_check：交付目标是什么，如一个公开 URL 或「整合包 v1.4 zip」。',
    },
    rule_id: {
      type: 'string',
      description: 'trace_report (0.8.0): 触发该桶的规则 ID（当前为 breaker 规则）。与断路器状态不一致会被拒。',
    },
    checks: {
      type: 'array',
      description: 'verify_deliverable (0.5.0): 机器取证清单。给了就由插件自己观测（stat / md5 / HTTP），不再只信 evidence 文字。每条：kind=file 需 path；kind=http 需 url（可选 method/expect/timeout_ms≤60000）；kind=same 需 path 与 path_b（比对两处 md5）。可选 dimension 指定归属维度（request/file/env/render）。',
      items: {
        type: 'object',
        additionalProperties: true,
        properties: {
          kind: { type: 'string', enum: ['file', 'http', 'same'] },
          dimension: { type: 'string', enum: ['request', 'file', 'env', 'render'] },
          path: { type: 'string' },
          path_b: { type: 'string' },
          url: { type: 'string' },
          method: { type: 'string' },
          expect: { type: 'string' },
          timeout_ms: { type: 'integer', minimum: 100, maximum: 60000 },
        },
        required: ['kind'],
      },
    },
    source_tree: {
      type: 'array',
      items: { type: 'string' },
      description: 'bundle_check: relative paths present in the source tree (from find / Get-ChildItem -Recurse -Name, one per entry).',
    },
    archive_tree: {
      type: 'array',
      items: { type: 'string' },
      description: 'bundle_check: relative paths present inside the produced archive (list the zip/tar contents, not the zip itself).',
    },
    required_categories: {
      type: 'array',
      items: { type: 'string' },
      description: 'bundle_check: top-level folders that MUST appear in both trees, e.g. ["config","assets","kubejs"]. A missing one fails the check even if it is empty.',
    },
    ignore_case: {
      type: 'boolean',
      description: 'bundle_check: compare paths case-insensitively (true for Windows-produced paths). Defaults to true.',
    },
  },
}

export const OUTPUT_SCHEMA = {
  type: 'object',
  additionalProperties: true,
  properties: {
    action: { type: 'string' },
    store_dir: { type: 'string' },
  },
}
