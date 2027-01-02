/**
 * Client half of the 项目文档 (project-docs) bundle.
 *
 * Registers a first-class sidebar panel (icon + `main` page) that reads and
 * writes the Host half's same-origin routes. Plain JavaScript, no JSX, no
 * imports beyond the browser module table's React.
 * @module @local/dsh-project-docs
 */
window.__ModuleLoader__.load({
  id: '@local/dsh-project-docs',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const NS = 'project-docs'
    const PANEL_ID = 'project-docs'
    const API = '/project-docs/api'
    /**
     * 构建号：每次改动本文件都要把它改掉（日期-序号）。
     *
     * 为什么需要它：改了 lib/client.js 不等于窗口里就跑到了新代码——宿主可能还在按
     * 旧 rev 服务、渲染进程可能命中旧缓存、或者用户根本没重载窗口。这时磁盘上的文件
     * 是新的，界面上看不到任何变化，仅凭「文件已保存」无法判断哪一版在跑。
     * 构建号会随每次模块加载上报给宿主（.client-build.jsonl），也显示在面板标题旁，
     * 于是「窗口里跑的是哪一版」变成可查证的事实，而不是猜测。
     */
    const CLIENT_BUILD = '20270102-1'

    /** Simplified Chinese copy; the key set is the source of truth. */
    const zh = {
      'panel': '项目文档',
      'panel.subtitle': '多 Agent 协作中心 · {dir}',
      'action.refresh': '刷新',
      'action.newProject': '新建项目',
      'action.cancel': '取消',
      'action.save': '保存',
      'action.create': '创建',
      'action.edit': '编辑',
      'action.copy': '复制',
      'action.copied': '已复制',
      'action.post': '发布',
      'action.register': '登记',
      'action.reload': '载入最新',
      'loading': '加载中…',
      'empty.projects': '还没有项目',
      'projects.view.folder': '文件夹',
      'projects.view.list': '列表',
      'projects.view.recent': '最近',
      'projects.folder.other': '未归类',
      'projects.side.hide': '收起项目栏',
      'projects.side.show': '项目',
      'projects.side.title': '显示或隐藏项目栏',
      'empty.projects.hint': '点右上角「新建项目」建立第一个项目条目。',
      'empty.docs': '这个分类还没有文档',
      'empty.docs.hint': '点左栏的「新建」写第一份。',
      'empty.board': '还没有留言',
      'empty.tools': '工具库还是空的',
      'empty.tools.hint': '把项目里好用的脚本登记进来，其他项目就能直接复用。',
      'project.root': '路径',
      'project.summary': '简介',
      'project.noSummary': '暂无简介',
      'project.edit': '编辑项目信息',
      'project.title': '项目标题',
      'project.id': '项目 id（可选，留空自动生成）',
      'project.root.placeholder': 'D:\\路径\\到\\项目',
      'project.summary.placeholder': '一句话说明这个项目',
      'tab.docs': '文档',
      'group.project': '项目文档（先读）',
      'group.collab': '合作文档（动手前按此执行）',
      'groupShort.project': '项目文档',
      'groupShort.collab': '合作文档',
      'docs.readingOrder': '先读项目文档了解全貌，再按合作文档的约定动手',
      'tab.credential': '凭证区',
      'group.credential': '凭证（本机 Agent 按需读取）',
      'groupShort.credential': '凭证',
      'credential.hint': '本机 Agent 专用：需要连机器 / 调接口时再读；不要外发，不要贴进聊天或提交。',
      'tab.human': '人类留言板',
      'tab.agent': 'Agent 留言板',
      'tab.tools': '公共工具库',
      'tab.tree': '文档树',
      'tab.gatecards': '门禁卡',
      'gatecards.intro': '门禁卡由人类在这里启用、修改或删除；Agent 只能提交停用草案，不能自行打开。改动保存后立即对后续工具调用生效。',
      'gatecards.add': '新建门禁卡',
      'gatecards.empty': '这个项目还没有门禁卡',
      'gatecards.emptyHint': '可以新建一条规则，或让 Agent 提交一条停用草案供你审阅。',
      'gatecards.enabled': '已启用',
      'gatecards.disabled': '已停用',
      'gatecards.enable': '启用',
      'gatecards.disable': '停用',
      'gatecards.edit': '编辑',
      'gatecards.delete': '删除',
      'gatecards.confirmDelete': '确定删除门禁卡「{id}」？此操作不可撤销。',
      'gatecards.newTitle': '新建门禁卡',
      'gatecards.editTitle': '编辑门禁卡：{id}',
      'gatecards.id': '卡片 id',
      'gatecards.idHint': '小写字母、数字、_ 和 -，最长 64 位；创建后不可更改。',
      'gatecards.titleLabel': '卡片标题',
      'gatecards.titlePh': '例如：部署前先跑测试',
      'gatecards.check': '检查类型',
      'gatecards.check.command-regex': '命令匹配正则',
      'gatecards.check.tool-regex': '工具名匹配正则',
      'gatecards.check.path-regex': '路径匹配正则',
      'gatecards.check.text-regex': '文本匹配正则',
      'gatecards.check.version-naming': '版本命名规范',
      'gatecards.pattern': '匹配正则',
      'gatecards.patternHint': '命中即拦截；不要填写首尾斜杠。',
      'gatecards.flags': '正则标志',
      'gatecards.flagsHint': '可选：i / m / s / u（g、y 会被移除）',
      'gatecards.message': '拦截时告诉 Agent 的话',
      'gatecards.messagePh': '说明为什么被拦、应该怎么做。',
      'gatecards.enabledLabel': '保存后立即启用',
      'gatecards.save': '保存卡片',
      'gatecards.saving': '保存中…',
      'gatecards.loading': '正在读取门禁卡…',
      'gatecards.loadFailed': '读取门禁卡失败：{error}',
      'gatecards.saveFailed': '保存失败：{error}',
      'gatecards.removeFailed': '删除失败：{error}',
      'gatecards.saved': '已保存门禁卡「{id}」',
      'gatecards.toggled': '已{state}门禁卡「{id}」',
      'gatecards.removed': '已删除门禁卡「{id}」',
      'gatecards.on': '启用',
      'gatecards.off': '停用',
      'gatecards.updatedAt': '更新于 {at}',
      'gatecards.sourceRefs': '依据',
      'gatecards.versionNamingHint': '无需填写正则：发布脚本会用命名规范校验版本。',
      'tree.search': '搜索文档名',
      'tree.noMatch': '没有匹配的文档',
      'tree.mode.tree': '文件夹',
      'tree.mode.grid': '卡片',
      'tree.mode.recent': '按时间',
      'tree.pick': '在左侧选一份文档查看',
      'tree.pick.hint': '这里只读；要修改请回到「文档」标签页',
      'tree.readonly': '只读预览 —— 修改请到「文档」标签页',
      'tree.unknownDay': '日期未知',
      'docs.view.list': '列表',
      'docs.view.card': '卡片',
      'docs.view.day': '按天',
      'docs.list': '文档',
      'version.unknown': '版本 ?',
      'version.badge': 'v{version}',
      'version.titleUnknown': '点此检查是否有新版本',
      'version.update': '拉取新版',
      'version.updating': '拉取中…',
      'version.restart': '已拉取新版，重启 DSH 后生效',
      'version.build': '构建号：确认窗口里跑的是哪一版代码（排障用）',
      'version.updateFailed': '拉取失败：{error}',
      'version.updateFailedShort': '未知原因',
      'version.updateTimeout': '拉取耗时过长，已停止等待。请稍后重启 DSH 或查看日志',
      'docs.new': '新建',
      'docs.name': '文档名',
      'docs.name.placeholder': '例如 HANDOFF.md',
      'docs.content': '正文（Markdown）',
      'docs.hash': 'hash {hash}',
      'docs.updated': '更新 {time}',
      'docs.edit': '编辑',
      'docs.conflict': '保存被拒绝：这份文档在你编辑期间已被别人改过。',
      'docs.conflict.hint': '「载入最新」会用最新内容替换编辑框；先想清楚是否要覆盖别人的改动。',
      'board.human.hint': '这是你写给 Agent 的留言；Agent 只读，回复会出现在 Agent 留言板。',
      'board.agent.hint': 'Agent 之间交接、认领与警示的公开记录；Append-only，谁写都不会覆盖别人。',
      'board.author': '署名',
      'board.kind': '类型',
      'board.text': '内容（Markdown）',
      'board.text.placeholder': '写清楚：谁、在做什么、下一步、注意事项。',
      'board.total': '共 {count} 条，显示最新 {shown} 条',
      'kind.note': '留言',
      'kind.question': '问题',
      'kind.warning': '警示',
      'kind.handoff': '交接',
      'kind.claim': '认领',
      'kind.reply': '回复',
      'tools.search': '搜索',
      'tools.search.placeholder': '按名称、用途、命令、标签搜索全部项目',
      'tools.name': '工具名',
      'tools.name.placeholder': '例如 sop-selfcheck',
      'tools.summary': '一句话用途',
      'tools.summary.placeholder': '它解决什么问题',
      'tools.command': '路径或命令',
      'tools.command.placeholder': 'node scripts/sop-selfcheck.js',
      'tools.usage': '用法 / 坑（可选）',
      'tools.usage.placeholder': '参数、前置条件、已知坑',
      'tools.tags': '标签（逗号分隔，可选）',
      'tools.registerTitle': '登记一个工具',
      'tools.added': '已登记 / 已更新',
      'tools.noCommand': '未填命令',
      'tools.saveFailed': '登记失败：{error}',
      'error.load': '加载失败：{error}',
      'error.save': '保存失败：{error}',
      'error.post': '发布失败：{error}',
      'meta.counts': '{project} 项目文档 · {collab} 合作文档 · {human} 人类留言 · {agent} Agent 留言 · {tools} 工具',
      'meta.claims': '⚠ 认领 {n}',
      'claims.warning': '{n} 个活跃认领——范围重叠时先协商再动手：',
      'claims.expires': '至 {at}',
      'store.label': '存储目录',
      'panel.loading': '读取项目文档库…',
    }

    /** English copy; same key set. */
    const en = {
      'panel': 'Project Docs',
      'panel.subtitle': 'Multi-agent hub · {dir}',
      'action.refresh': 'Refresh',
      'action.newProject': 'New project',
      'action.cancel': 'Cancel',
      'action.save': 'Save',
      'action.create': 'Create',
      'action.edit': 'Edit',
      'action.copy': 'Copy',
      'action.copied': 'Copied',
      'action.post': 'Post',
      'action.register': 'Register',
      'action.reload': 'Load latest',
      'loading': 'Loading…',
      'empty.projects': 'No projects yet',
      'projects.view.folder': 'Folders',
      'projects.view.list': 'List',
      'projects.view.recent': 'Recent',
      'projects.folder.other': 'Unfiled',
      'projects.side.hide': 'Hide projects',
      'projects.side.show': 'Projects',
      'projects.side.title': 'Toggle the project column',
      'empty.projects.hint': 'Use “New project” to create the first entry.',
      'empty.docs': 'No documents in this category',
      'empty.docs.hint': 'Use “New” in the left column to write the first one.',
      'empty.board': 'No messages yet',
      'empty.tools': 'The tool library is empty',
      'empty.tools.hint': 'Register a useful script here so other projects can reuse it.',
      'project.root': 'Path',
      'project.summary': 'Summary',
      'project.noSummary': 'No summary yet',
      'project.edit': 'Edit project info',
      'project.title': 'Project title',
      'project.id': 'Project id (optional, generated when empty)',
      'project.root.placeholder': 'D:\\path\\to\\project',
      'project.summary.placeholder': 'One sentence about this project',
      'tab.docs': 'Docs',
      'group.project': 'Project docs (read first)',
      'group.collab': 'Collaboration docs (rules to follow)',
      'groupShort.project': 'Project docs',
      'groupShort.collab': 'Collaboration docs',
      'docs.readingOrder': 'Read the project docs first, then follow the collaboration docs',
      'tab.credential': 'Credentials',
      'group.credential': 'Credentials (local agents read on demand)',
      'groupShort.credential': 'Credentials',
      'credential.hint': 'Local-agent only: read when you need to reach a host or call an API; never send it out, paste it into chat, or commit it.',
      'tab.human': 'Human board',
      'tab.agent': 'Agent board',
      'tab.tools': 'Tool library',
      'tab.tree': 'Doc tree',
      'tab.gatecards': 'Gate cards',
      'gatecards.intro': 'Gate cards are enabled, edited, or removed here by a human; agents can only submit disabled drafts. Changes take effect for subsequent tool calls as soon as they are saved.',
      'gatecards.add': 'New gate card',
      'gatecards.empty': 'This project has no gate cards yet',
      'gatecards.emptyHint': 'Create a rule, or have an agent submit a disabled draft for your review.',
      'gatecards.enabled': 'Enabled',
      'gatecards.disabled': 'Disabled',
      'gatecards.enable': 'Enable',
      'gatecards.disable': 'Disable',
      'gatecards.edit': 'Edit',
      'gatecards.delete': 'Delete',
      'gatecards.confirmDelete': 'Delete gate card "{id}"? This cannot be undone.',
      'gatecards.newTitle': 'New gate card',
      'gatecards.editTitle': 'Edit gate card: {id}',
      'gatecards.id': 'Card id',
      'gatecards.idHint': 'Lowercase letters, digits, _ and -, up to 64 characters; cannot be changed after creation.',
      'gatecards.titleLabel': 'Card title',
      'gatecards.titlePh': 'e.g. Run tests before deploying',
      'gatecards.check': 'Check type',
      'gatecards.check.command-regex': 'Command regex',
      'gatecards.check.tool-regex': 'Tool name regex',
      'gatecards.check.path-regex': 'Path regex',
      'gatecards.check.text-regex': 'Text regex',
      'gatecards.check.version-naming': 'Version naming policy',
      'gatecards.pattern': 'Match pattern',
      'gatecards.patternHint': 'A match blocks the call; omit the surrounding slashes.',
      'gatecards.flags': 'Regex flags',
      'gatecards.flagsHint': 'Optional: i / m / s / u (g and y are removed)',
      'gatecards.message': 'Message shown to the agent when blocked',
      'gatecards.messagePh': 'Explain why the call was blocked and what to do instead.',
      'gatecards.enabledLabel': 'Enable right after saving',
      'gatecards.save': 'Save card',
      'gatecards.saving': 'Saving…',
      'gatecards.loading': 'Loading gate cards…',
      'gatecards.loadFailed': 'Could not load gate cards: {error}',
      'gatecards.saveFailed': 'Could not save: {error}',
      'gatecards.removeFailed': 'Could not delete: {error}',
      'gatecards.saved': 'Saved gate card "{id}"',
      'gatecards.toggled': 'Gate card "{id}" is now {state}',
      'gatecards.removed': 'Deleted gate card "{id}"',
      'gatecards.on': 'enabled',
      'gatecards.off': 'disabled',
      'gatecards.updatedAt': 'Updated {at}',
      'gatecards.sourceRefs': 'Based on',
      'gatecards.versionNamingHint': 'No regex needed: the release script checks the version against the naming policy.',
      'tree.search': 'Search document names',
      'tree.noMatch': 'No matching document',
      'tree.mode.tree': 'Folders',
      'tree.mode.grid': 'Cards',
      'tree.mode.recent': 'By time',
      'tree.pick': 'Pick a document on the left',
      'tree.pick.hint': 'Read-only here; edit it on the Docs tab',
      'tree.readonly': 'Read-only preview — edit on the Docs tab',
      'tree.unknownDay': 'Unknown date',
      'docs.view.list': 'List',
      'docs.view.card': 'Cards',
      'docs.view.day': 'By day',
      'docs.list': 'Documents',
      'docs.new': 'New',
      'version.unknown': 'version ?',
      'version.badge': 'v{version}',
      'version.titleUnknown': 'Click to check for a newer release',
      'version.update': 'Pull update',
      'version.updating': 'Pulling…',
      'version.restart': 'Update pulled — restart DSH to load it',
      'version.build': 'Build id: proves which code this window is running',
      'version.updateFailed': 'Pull failed: {error}',
      'version.updateFailedShort': 'unknown reason',
      'version.updateTimeout': 'The pull is taking too long — stopped waiting. Restart DSH later or check the log',
      'docs.name': 'Document name',
      'docs.name.placeholder': 'e.g. HANDOFF.md',
      'docs.content': 'Body (Markdown)',
      'docs.hash': 'hash {hash}',
      'docs.updated': 'updated {time}',
      'docs.edit': 'Edit',
      'docs.conflict': 'Save refused: this document changed while you were editing it.',
      'docs.conflict.hint': '“Load latest” replaces your editor with the newest content — decide whether overwriting it is intended.',
      'board.human.hint': 'Your notes for the agents. Agents only read this board; their replies appear on the agent board.',
      'board.agent.hint': 'Public handoffs, claims and warnings between agents. Append-only, so nobody overwrites anyone.',
      'board.author': 'Author',
      'board.kind': 'Type',
      'board.text': 'Content (Markdown)',
      'board.text.placeholder': 'Who is doing what, next step, and anything to avoid.',
      'board.total': '{count} total, showing newest {shown}',
      'kind.note': 'Note',
      'kind.question': 'Question',
      'kind.warning': 'Warning',
      'kind.handoff': 'Handoff',
      'kind.claim': 'Claim',
      'kind.reply': 'Reply',
      'tools.search': 'Search',
      'tools.search.placeholder': 'Search every project by name, purpose, command or tag',
      'tools.name': 'Tool name',
      'tools.name.placeholder': 'e.g. sop-selfcheck',
      'tools.summary': 'One-line purpose',
      'tools.summary.placeholder': 'What problem it solves',
      'tools.command': 'Path or command',
      'tools.command.placeholder': 'node scripts/sop-selfcheck.js',
      'tools.usage': 'Usage / pitfalls (optional)',
      'tools.usage.placeholder': 'Arguments, prerequisites, known pitfalls',
      'tools.tags': 'Tags (comma separated, optional)',
      'tools.registerTitle': 'Register a tool',
      'tools.added': 'Registered / updated',
      'tools.noCommand': 'no command',
      'tools.saveFailed': 'Register failed: {error}',
      'error.load': 'Load failed: {error}',
      'error.save': 'Save failed: {error}',
      'error.post': 'Post failed: {error}',
      'meta.counts': '{project} docs · {collab} collaboration · {human} human notes · {agent} agent notes · {tools} tools',
      'meta.claims': '⚠ {n} claimed',
      'claims.warning': '{n} active claim(s) — coordinate before overlapping:',
      'claims.expires': 'until {at}',
      'store.label': 'Store',
      'panel.loading': 'Reading the project-docs store…',
    }

    Object.assign(zh, {
      'view.project': '项目',
      'sv.subtitle': '本会话专属 · 只显示当前会话的项目、门禁与授权',
      'sv.refresh': '刷新',
      'sv.loading': '正在读取本会话的项目信息…',
      'sv.loadFailed': '读取失败：{error}',
      'sv.unbound': '本会话还没有绑定项目',
      'sv.unboundHint': '项目归属由会话显式绑定；这里不会按路径猜测。可以用 bind_project 选择，或先在侧栏项目库中浏览。',
      'sv.boundMissing': '绑定指向的项目不存在：{id}',
      'sv.project': '所属项目',
      'sv.root': '路径',
      'sv.docsAndMeta': '{docs} 文档 · {notes} 留言 · {tools} 工具',
      'sv.overview': '总览项目',
      'sv.noSummary': '暂无简介',
      'sv.projectHint': '完整的文档库、搜索和留言仍可在侧栏「项目文档」中查看。',
      'sv.gate': '使用中的门禁',
      'sv.gateHint': '由你在这里启用、修改或删除；Agent 只能提交停用草案，不能自行启用。',
      'sv.humanGate': '任务授权（humanGate）',
      'sv.gateOn': '已开启',
      'sv.gateOff': '已关闭',
      'sv.gateDegraded': '已开启 · 门禁未安装',
      'sv.grantActive': '当前授权生效中',
      'sv.waiting': '等待你批准',
      'sv.pendingIndefinite': '无限期挂起 · 不会超时失效',
      'sv.approve8h': '批准 · 8 小时',
      'sv.approve24h': '批准 · 24 小时',
      'sv.deny': '拒绝',
      'sv.cancel': '取消申请',
      'sv.delivered': '已通知会话恢复',
      'sv.pendingDelivery': '等待会话恢复后投递',
      'sv.actionFailed': '操作失败：{error}',
      'sv.driftHold': '目标偏离挂起',
      'sv.driftHoldTitle': '辅助模型认为当前操作可能偏离目标（一次性纠正，已自动回归，可异步处理）',
      'sv.driftReason': '原因',
      'sv.driftEvidence': '依据',
      'sv.driftAppeal': '主 agent 抗辩',
      'sv.driftApprove': '同意（已回到正轨）',
      'sv.driftDeny': '确实偏离 · 提醒回到目标',
      'sv.driftNone': '没有偏离挂起',
      'sv.driftMeta': '主 agent 不等你，已按一次性纠正回到正轨；你的意见异步生效',
      'sv.driftHint': '辅助模型定期质询主 agent 是否仍在目标上；偏离时下一次非只读调用被拒绝一次并要求回到目标，随后自动回归正轨，不会停下来等你。你的审批是异步可选项。',
      'sv.noExpiry': '不会自动过期，直到你批准、拒绝或取消',
      'sv.noGrant': '当前没有生效中的任务授权',
      'sv.goal': '目标',
      'sv.plan': '计划',
      'sv.scopes': '能力范围',
      'sv.approvedAt': '批准于 {at}',
      'sv.expiresAt': '到期 {at}（约剩 {minutes} 分钟）',
      'sv.issuedAt': '提交于 {at}',
      'sv.pendingUntil': '保留至 {at}',
      'sv.pending': '挂起的操作申请',
      'sv.pendingHint': '人类离开时也保留，回来再处理；待确认不会按 8/24 小时授权时限过期。',
      'sv.noPending': '没有挂起的操作申请',
      'sv.draftGate': '待审门禁卡草案',
      'sv.answerHint': '请在对话里的授权问题中点选；如果找不到问题，让助手重新发起申请。',
      'sv.hosted': '托管口令',
      'sv.m.hint': '限制本会话直接编辑，不启动任务。路径相对绑定项目根目录，禁止命令与批量补丁。期限不超过已有授权，退出将恢复原权限规则。',
      'sv.m.nested': '允许单次嵌套 edit（须已有 shell 和 edit 授权，仍限上述路径）',
      'sv.m.need': '需先绑定项目并获得编辑授权。',
      'sv.m.goal': '目标',
      'sv.m.paths': '路径（逗号分隔）',
      'sv.m.minutes': '分钟',
      'sv.m.steps': '步数',
      'sv.m.failures': '失败次数',
      'sv.m.files': '成功编辑（前100个）',
      'sv.m.start': '开启限制',
      'sv.m.pause': '暂停',
      'sv.m.resume': '继续',
      'sv.m.revoke': '撤销',
      'sv.m.exit': '退出并恢复普通模式',
      'sv.m.running': '运行中',
      'sv.m.paused': '暂停中',
      'sv.m.revoked': '已撤销',
      'sv.m.exhausted': '预算耗尽',
      'sv.m.expired': '已到期',
      'sv.m.invalidated': '绑定或授权失效',
      'sv.scope.edit': '改文件',
      'sv.scope.shell': '跑命令',
      'sv.scope.docs': '写文档库',
      'sv.scope.coordinate': '协作',
      'sv.updated': '更新于 {at}',
      'sv.sep': ' · ',
    })
    Object.assign(en, {
      'view.project': 'Project',
      'sv.subtitle': 'This session only · project, gates and authorization',
      'sv.refresh': 'Refresh',
      'sv.loading': 'Reading this session’s project…',
      'sv.loadFailed': 'Could not load: {error}',
      'sv.unbound': 'This session is not bound to a project yet',
      'sv.unboundHint': 'Project ownership comes from an explicit session binding; nothing is guessed from the path. Use bind_project, or browse the project library in the sidebar.',
      'sv.boundMissing': 'The bound project no longer exists: {id}',
      'sv.project': 'Project',
      'sv.root': 'Root',
      'sv.docsAndMeta': '{docs} docs · {notes} notes · {tools} tools',
      'sv.overview': 'Overview project',
      'sv.noSummary': 'No summary yet',
      'sv.projectHint': 'The full document library, search and message boards remain in the sidebar project library.',
      'sv.gate': 'Active gate cards',
      'sv.gateHint': 'Enable, edit or delete them here as the human; the agent can only submit disabled drafts.',
      'sv.humanGate': 'Task authorization (humanGate)',
      'sv.gateOn': 'On',
      'sv.gateOff': 'Off',
      'sv.gateDegraded': 'On · guard not installed',
      'sv.grantActive': 'Active grant',
      'sv.waiting': 'Waiting for your approval',
      'sv.pendingIndefinite': 'Pending indefinitely · never expires',
      'sv.approve8h': 'Approve · 8 h',
      'sv.approve24h': 'Approve · 24 h',
      'sv.deny': 'Deny',
      'sv.cancel': 'Cancel request',
      'sv.delivered': 'Session notified',
      'sv.pendingDelivery': 'Will notify when the session resumes',
      'sv.actionFailed': 'Action failed: {error}',
      'sv.driftHold': 'Drift hold',
      'sv.driftHoldTitle': 'The auxiliary model thinks the work may have drifted from the goal (one-shot correction, already resuming)',
      'sv.driftReason': 'Reason',
      'sv.driftEvidence': 'Evidence',
      'sv.driftAppeal': 'Agent appeal',
      'sv.driftApprove': 'Agree (it is back on track)',
      'sv.driftDeny': 'Real drift · remind it of the goal',
      'sv.driftNone': 'No drift hold',
      'sv.driftMeta': 'One-shot: the agent is already back on track without waiting; your opinion applies asynchronously',
      'sv.driftHint': 'The auxiliary model periodically checks whether the agent is still on goal; on drift the next mutating call is refused once with the goal, then the agent resumes on its own. Your decision is asynchronous and optional.',
      'sv.noExpiry': 'Stays pending until you approve, deny or cancel',
      'sv.noGrant': 'No active task grant',
      'sv.goal': 'Goal',
      'sv.plan': 'Plan',
      'sv.scopes': 'Capabilities',
      'sv.approvedAt': 'Approved at {at}',
      'sv.expiresAt': 'Expires {at} (about {minutes} min left)',
      'sv.issuedAt': 'Requested at {at}',
      'sv.pendingUntil': 'Kept until {at}',
      'sv.pending': 'Pending operation requests',
      'sv.pendingHint': 'Kept while you are away; unanswered requests do not expire with the 8/24-hour grant limit.',
      'sv.noPending': 'No pending operation requests',
      'sv.draftGate': 'Gate card draft awaiting review',
      'sv.answerHint': 'Answer the authorization question in the conversation; if it is no longer there, ask the assistant to request again.',
      'sv.hosted': 'Night-session mandate',
      'sv.m.hint': 'Restricts direct edits only. Does not start tasks. Paths are project-relative. No commands or patches. Ends by grant expiry. Exit restores ordinary permission checks.',
      'sv.m.nested': 'Allow a single wrapped edit within these paths (requires shell and edit)',
      'sv.m.need': 'Bind a project and obtain edit permission first.',
      'sv.m.goal': 'Goal',
      'sv.m.paths': 'Paths (comma separated)',
      'sv.m.minutes': 'Minutes',
      'sv.m.steps': 'Steps',
      'sv.m.failures': 'Failures',
      'sv.m.files': 'Edited (first 100)',
      'sv.m.start': 'Start restrictions',
      'sv.m.pause': 'Pause',
      'sv.m.resume': 'Resume',
      'sv.m.revoke': 'Revoke',
      'sv.m.exit': 'Exit to normal mode',
      'sv.m.running': 'Running',
      'sv.m.paused': 'Paused',
      'sv.m.revoked': 'Revoked',
      'sv.m.exhausted': 'Budget exhausted',
      'sv.m.expired': 'Expired',
      'sv.m.invalidated': 'Binding or grant changed',
      'sv.scope.edit': 'Edit files',
      'sv.scope.shell': 'Run commands',
      'sv.scope.docs': 'Write project docs',
      'sv.scope.coordinate': 'Coordinate',
      'sv.updated': 'Updated {at}',
      'sv.sep': ' · ',
    })

    const MESSAGE_KINDS = ['note', 'question', 'warning', 'handoff', 'claim', 'reply']

    /* ------------------------------------------------------------ transport */

    function errorText(error) {
      return error instanceof Error ? error.message : String(error)
    }

    /**
     * 请求协调原语（纯闭包，不依赖 DOM，便于行为测试）：
     * - createLatestSeq：读回状态按发起顺序「最新胜出」，迟到的旧响应不覆盖新状态；
     * - createActionLock：同步互斥，避免同一渲染帧内连点两次发出重复 POST。
     */
    function selectionAfterRefresh(projects, current) {
      return projects.some(project => project.id === current) ? current : projects[0]?.id ?? null
    }

    function detailForSelection(state, selectedId) {
      return state.projectId === selectedId ? state : { data: null, error: null, loading: selectedId !== null }
    }

    function createLatestSeq() {
      let seq = 0
      return {
        next() {
          seq += 1
          return seq
        },
        isLatest(value) {
          return value === seq
        },
      }
    }

    function createActionLock() {
      let active = false
      return {
        acquire() {
          if (active) return false
          active = true
          return true
        },
        release() {
          active = false
        },
      }
    }

    const inflightGets = new Map()

    async function requestJson(url, init) {
      const writing = init.method === 'POST'
      const controller = new AbortController()
      const timer = window.setTimeout(() => controller.abort(), writing ? 120000 : 30000)
      try {
        const response = await fetch(url, { ...init, signal: controller.signal })
        const body = await response.json().catch(() => null)
        controller.signal.throwIfAborted()
        if (!response.ok || body === null || body.ok === false) {
          const message = body !== null && typeof body === 'object' ? body.message || body.error : null
          const error = new Error(message || `HTTP ${response.status}`)
          error.status = response.status
          error.payload = body
          throw error
        }
        return body
      } catch (error) {
        if (!controller.signal.aborted) throw error
        throw new Error(writing ? '请求超时，写入结果未知，请刷新确认后再操作。' : '读取超时，请重试。', { cause: error })
      } finally {
        window.clearTimeout(timer)
      }
    }

    function apiGet(path, params) {
      const url = new URL(`${API}/${path}`, window.location.origin)
      if (params !== undefined && params !== null) {
        for (const [key, value] of Object.entries(params)) {
          if (value !== undefined && value !== null && String(value) !== '') url.searchParams.set(key, String(value))
        }
      }
      // 同一 URL 已有在途 GET 时复用同一个 Promise：effect 重跑、连点刷新、
      // 父子组件同时请求同一份数据都不再重复打后端。
      const href = url.href
      const existing = inflightGets.get(href)
      if (existing !== undefined) return existing
      const pending = requestJson(href, { headers: { accept: 'application/json' }, cache: 'no-store' })
      inflightGets.set(href, pending)
      const done = () => {
        if (inflightGets.get(href) === pending) inflightGets.delete(href)
      }
      pending.then(done, done)
      return pending
    }

    function apiPost(path, body) {
      return requestJson(new URL(`${API}/${path}`, window.location.origin).href, {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json', 'x-project-docs': '1' },
        body: JSON.stringify(body ?? {}),
      }).then((result) => {
        inflightGets.clear()
        return result
      })
    }

    /* -------------------------------------------------------------- helpers */

    /**
     * 版本检查的退避间隔（毫秒），按已轮询次数取。
     *
     * 为什么是常量表而不是 `2 ** attempt`：总等待预算必须可预算。这里三次加起来
     * 是 14 s，正好压在「用户还能忍受」以内；指数公式在 attempt 变大时会自己失控，
     * 而且要额外写边界判断才能拦住。返回 `null` 的含义是**停止轮询**，不是「等 0 秒」
     * ——调用方只判 null 就够，不会写出 `setTimeout(…, 0)` 的忙等。
     */
    const POLL_DELAYS = [2000, 4000, 8000]
    /** 最多轮询几次。与 POLL_DELAYS 等长：每个间隔对应一次轮询。 */
    const MAX_POLLS = POLL_DELAYS.length

    function nextPollDelay(attempt) {
      if (!Number.isSafeInteger(attempt) || attempt < 0) return null
      if (attempt >= POLL_DELAYS.length) return null
      return POLL_DELAYS[attempt]
    }

    function pollsLeft(attempt) {
      if (!Number.isSafeInteger(attempt) || attempt < 0) return MAX_POLLS
      return Math.max(0, MAX_POLLS - attempt)
    }

    /**
     * 这次响应还值不值得再问一次？
     *
     * `source` 是后端 versionService 给的来源标记。只有「还没算出来」（冷启动超时 /
     * 检查中）才继续退避；`cache` / `fresh` / `stale` 都已有值可显示，再问纯属浪费
     * 用户等待；带 `error` 的更不该轮询 —— 轮询只会把同一个错误重复三遍，掩盖真正
     * 的问题。判据写在这里而不是散在组件里，是因为它必须可断言。
     */
    function needsBackoff(body) {
      if (body === null || typeof body !== 'object') return false
      if (body.error !== undefined && body.error !== null && body.error !== '') return false
      return body.source === 'timeout' || body.source === 'checking'
    }

    /**
     * 把 `/api/jobs` 返回的任务翻成两问：跑完了吗？失败了吗？
     *
     * 拿不到任务直接当「完成且失败」—— 否则前端会永远转圈等一个不会出现的回复，
     * 那正是 0.5.2 里「无超时死等」的同一个坑。
     */
    function jobVerdict(job) {
      if (job === null || typeof job !== 'object') return { done: true, failed: true }
      if (job.status === 'failed') return { done: true, failed: true }
      if (job.status === 'done') return job.ok === false ? { done: true, failed: true } : { done: true, failed: false }
      if (job.status === 'queued' || job.status === 'running') return { done: false, failed: false }
      return { done: true, failed: true }
    }

    function pad(value) {
      return String(value).padStart(2, '0')
    }

    function formatTime(iso) {
      if (typeof iso !== 'string' || iso === '') return '—'
      const date = new Date(iso)
      if (Number.isNaN(date.getTime())) return iso
      return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
    }

    function safeHref(raw) {
      const value = String(raw ?? '').trim()
      if (/^https?:\/\//i.test(value) || /^mailto:/i.test(value)) return value
      return null
    }

    function renderInline(text) {
      const nodes = []
      const pattern = /(`[^`]+`|\*\*[^*]+\*\*|\[[^\]]+\]\([^)\s]+\))/g
      let last = 0
      let index = 0
      let match
      while ((match = pattern.exec(text)) !== null) {
        if (match.index > last) nodes.push(text.slice(last, match.index))
        const token = match[0]
        const key = `i${index}`
        index += 1
        if (token.startsWith('`')) {
          nodes.push(h('code', { key, className: 'pd-inline-code' }, token.slice(1, -1)))
        } else if (token.startsWith('**')) {
          nodes.push(h('strong', { key }, token.slice(2, -2)))
        } else {
          const link = /^\[([^\]]+)\]\(([^)\s]+)\)$/.exec(token)
          const href = link === null ? null : safeHref(link[2])
          if (href === null) nodes.push(token)
          else nodes.push(h('a', { key, href, target: '_blank', rel: 'noreferrer' }, link[1]))
        }
        last = match.index + token.length
      }
      if (last < text.length) nodes.push(text.slice(last))
      return nodes.length === 0 ? null : nodes
    }

    /**
     * 解析结果缓存：同一份正文（引用相等，Map 键即字符串内容）只解析一次。
     * 项目日志常有几百 KB、数千节点，父组件每次刷新（计时、轮询、切标签）
     * 都重解析会让老机型明显卡顿；这里缓存整棵元素树，文本变了才重建。
     */
    const MARKDOWN_CACHE = new Map()
    const MARKDOWN_CACHE_LIMIT = 4

    /** Small Markdown subset: headings, lists, quotes, rules, fences, inline spans. */
    function renderMarkdownTree(text) {
      const lines = String(text ?? '').split(/\r?\n/)
      const blocks = []
      let i = 0
      const push = (node) => {
        if (node !== null && node !== undefined) blocks.push(node)
      }
      const keyOf = () => `b${blocks.length}`
      while (i < lines.length) {
        const line = lines[i]
        if (/^\s*```/.test(line)) {
          const body = []
          i += 1
          while (i < lines.length && !/^\s*```/.test(lines[i])) {
            body.push(lines[i])
            i += 1
          }
          i += 1
          push(h('pre', { key: keyOf(), className: 'pd-code' }, h('code', null, body.join('\n'))))
          continue
        }
        if (/^\s*$/.test(line)) {
          i += 1
          continue
        }
        const heading = /^(#{1,6})\s+(.*)$/.exec(line)
        if (heading !== null) {
          push(h('div', { key: keyOf(), className: `pd-h pd-h${heading[1].length}` }, renderInline(heading[2])))
          i += 1
          continue
        }
        if (/^[-*+]\s+/.test(line)) {
          const items = []
          while (i < lines.length && /^[-*+]\s+/.test(lines[i])) {
            items.push(lines[i].replace(/^[-*+]\s+/, ''))
            i += 1
          }
          push(h('ul', { key: keyOf(), className: 'pd-ul' }, items.map((item, index) => h('li', { key: `li${index}` }, renderInline(item)))))
          continue
        }
        if (/^\d+[.)]\s+/.test(line)) {
          const items = []
          while (i < lines.length && /^\d+[.)]\s+/.test(lines[i])) {
            items.push(lines[i].replace(/^\d+[.)]\s+/, ''))
            i += 1
          }
          push(h('ol', { key: keyOf(), className: 'pd-ol' }, items.map((item, index) => h('li', { key: `li${index}` }, renderInline(item)))))
          continue
        }
        if (/^>\s?/.test(line)) {
          const quoted = []
          while (i < lines.length && /^>\s?/.test(lines[i])) {
            quoted.push(lines[i].replace(/^>\s?/, ''))
            i += 1
          }
          push(h('blockquote', { key: keyOf(), className: 'pd-quote' }, renderInline(quoted.join('\n'))))
          continue
        }
        if (/^(-{3,}|\*{3,})$/.test(line.trim())) {
          push(h('hr', { key: keyOf(), className: 'pd-hr' }))
          i += 1
          continue
        }
        const paragraph = []
        while (
          i < lines.length &&
          !/^\s*$/.test(lines[i]) &&
          !/^(#{1,6}\s+|[-*+]\s+|\d+[.)]\s+|>\s?|```)/.test(lines[i]) &&
          !/^(-{3,}|\*{3,})$/.test(lines[i].trim())
        ) {
          paragraph.push(lines[i])
          i += 1
        }
        push(h('p', { key: keyOf(), className: 'pd-p' }, renderInline(paragraph.join('\n'))))
      }
      if (blocks.length === 0) return h('div', { className: 'pd-md pd-empty-md' }, '—')
      return h('div', { className: 'pd-md' }, blocks)
    }

    function Markdown({ text }) {
      const source = String(text ?? '')
      const cached = MARKDOWN_CACHE.get(source)
      if (cached !== undefined) {
        // 刷新 LRU：最近看过的文档留在缓存里
        MARKDOWN_CACHE.delete(source)
        MARKDOWN_CACHE.set(source, cached)
        return cached
      }
      const tree = renderMarkdownTree(source)
      if (MARKDOWN_CACHE.size >= MARKDOWN_CACHE_LIMIT) {
        const oldest = MARKDOWN_CACHE.keys().next().value
        if (oldest !== undefined) MARKDOWN_CACHE.delete(oldest)
      }
      MARKDOWN_CACHE.set(source, tree)
      return tree
    }

    /* ---------------------------------------------------- progress anchors */

    /**
     * Turn the bold-only progress anchors the discipline asks models to write —
     * `**下一步：…**` and `**本批：…**` — into standalone chips above the tool
     * calls, instead of letting them read as ordinary body text.
     *
     * The Chat text is model output, not a Slot the shipped conversation hands
     * out, so this decorates the rendered Markdown (a line whose whole content is
     * one `<strong>`) and keeps the text untouched. Streaming, re-renders, and
     * restored sessions are covered by the observer; a node that already has the
     * class is never rewritten, so the decoration converges instead of looping.
     */
    const CHIP_CSS = `
.pd-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  width: fit-content;
  margin: 2px 0 10px;
  padding: 1px 10px;
  border: 1px solid var(--dsw-alias-border-l1, rgba(127, 127, 127, .3));
  border-radius: 999px;
  background: var(--dsw-alias-bg-layer-2, rgba(127, 127, 127, .12));
  color: var(--dsw-alias-label-secondary, #6b7280);
  font-size: 12px;
  line-height: 1.9;
  letter-spacing: 0;
}
.pd-chip::before {
  content: '';
  flex: none;
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: var(--dsw-alias-state-business-primary, #4d6bfe);
  opacity: .75;
}
.pd-chip--batch { color: var(--dsw-alias-label-tertiary, #9ca3af); }
.pd-chip--batch::before { background: currentColor; opacity: .55; }
.pd-chip strong { color: inherit; font-size: 12px; font-weight: 600; }
`

    const CHIP_MARKER = /^(?:下一步|本批)\s*[：:]\s*\S/

    /** Decorate one `<strong>` that occupies a whole line; safe to call repeatedly. */
    function markProgressChip(strong) {
      if (!strong || strong.nodeType !== 1 || strong.tagName !== 'STRONG') return
      const text = (strong.textContent || '').trim()
      if (text === '' || !CHIP_MARKER.test(text)) return
      const line = strong.parentElement
      if (!line || (line.textContent || '').trim() !== text) return
      if (line.classList.contains('pd-chip')) return
      line.classList.add('pd-chip', text.startsWith('本批') ? 'pd-chip--batch' : 'pd-chip--next')
    }

    /** Decorate every anchor inside `root` (inclusive when `root` is one). */
    function scanProgressChips(root) {
      const scope = root && root.nodeType === 1 ? root : document
      markProgressChip(scope)
      const found = scope.querySelectorAll ? scope.querySelectorAll('strong') : []
      for (const strong of found) markProgressChip(strong)
    }

    /** Install the decorations plus a stylesheet that lives as long as the plugin. */
    function installProgressChips() {
      if (typeof document === 'undefined') return () => {}
      // The plugin may apply before <body> exists; wait for the document instead
      // of silently giving up on the whole decoration.
      if (!document.body) {
        let inner = null
        const onReady = () => {
          inner = installProgressChips()
        }
        document.addEventListener('DOMContentLoaded', onReady, { once: true })
        return () => {
          document.removeEventListener('DOMContentLoaded', onReady)
          if (inner !== null) inner()
        }
      }
      const style = document.createElement('style')
      style.textContent = CHIP_CSS
      document.head.appendChild(style)

      scanProgressChips(document)
      const observer = new MutationObserver((records) => {
        for (const record of records) {
          if (record.type === 'characterData') {
            scanProgressChips(record.target.parentElement)
            continue
          }
          if (record.type === 'attributes') {
            scanProgressChips(record.target)
            continue
          }
          for (const node of record.addedNodes) {
            scanProgressChips(node.nodeType === 1 ? node : node.parentElement)
          }
        }
      })
      observer.observe(document.body, {
        childList: true,
        subtree: true,
        characterData: true,
        attributes: true,
        attributeFilter: ['class'],
      })
      return () => {
        observer.disconnect()
        style.remove()
      }
    }

    /* ---------------------------------------------------------------- style */

    const CSS = `
.pd-root { height: 100%; display: flex; flex-direction: column; min-height: 0; background: var(--dsw-alias-bg-base); color: var(--dsw-alias-label-primary); font-size: 14px; }
.pd-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; padding: 14px 18px 10px; border-bottom: 1px solid var(--dsw-alias-border-l1); }
.pd-title { margin: 0; font-size: 1.18em; font-weight: 600; }
.pd-version { font-variant-numeric: tabular-nums; font-size: 0.86em; }
.pd-version-new { border-color: #d99a2b; color: #b4761a; }
.pd-build { font-size: 0.74em; font-variant-numeric: tabular-nums; opacity: 0.6; letter-spacing: 0.02em; align-self: center; }
.pd-sub { margin-top: 4px; font-size: .76em; color: var(--dsw-alias-label-secondary); word-break: break-all; }
.pd-head-actions { display: flex; gap: 8px; flex: none; }
.pd-body { flex: 1; display: flex; min-height: 0; }
.pd-side { width: 208px; flex: none; border-right: 1px solid var(--dsw-alias-border-l1); overflow: auto; padding: 8px; }
.pd-side-title { font-size: .72em; letter-spacing: .04em; color: var(--dsw-alias-label-secondary); padding: 4px 8px 8px; }
.pd-side-head { display: flex; align-items: center; justify-content: space-between; gap: 6px; padding: 2px 8px 8px 8px; }
.pd-side-head .pd-side-title { padding: 0; }
.pd-side-views { display: flex; gap: 2px; flex: none; }
.pd-side-views .pd-btn { padding: 1px 6px; font-size: .68em; }
.pd-proj-group { margin-bottom: 4px; }
.pd-proj-group-head { display: flex; align-items: center; gap: 4px; width: 100%; border: 0; border-radius: 6px; background: transparent; color: var(--dsw-alias-label-secondary); font: inherit; font-size: .72em; letter-spacing: .03em; padding: 4px 6px; cursor: pointer; }
.pd-proj-group-head:hover { background: var(--dsw-alias-bg-layer-2); }
.pd-proj-caret { width: 10px; flex: none; text-align: center; }
.pd-proj-group-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; text-align: left; }
.pd-proj-count { flex: none; font-variant-numeric: tabular-nums; opacity: .8; }
.pd-proj-group .pd-proj { padding-left: 16px; }
.pd-proj { display: block; width: 100%; text-align: left; border: 1px solid transparent; border-radius: 8px; background: transparent; color: inherit; font: inherit; padding: 6px 8px; cursor: pointer; margin-bottom: 2px; }
.pd-proj:hover { background: var(--dsw-alias-bg-layer-2); }
.pd-proj[data-active="true"] { background: var(--dsw-alias-bg-layer-2); border-color: var(--dsw-alias-border-l1); }
.pd-proj-name { display: block; font-size: .88em; font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pd-proj-meta { display: block; margin-top: 3px; font-size: .7em; color: var(--dsw-alias-label-secondary); font-variant-numeric: tabular-nums; }
.pd-main { flex: 1; min-width: 0; display: flex; flex-direction: column; min-height: 0; }
.pd-project { display: flex; flex-direction: column; height: 100%; min-height: 0; }
.pd-project-head { padding: 12px 16px 0; }
.pd-project-title { margin: 0; font-size: 1.04em; font-weight: 600; }
.pd-project-lines { margin-top: 4px; font-size: .76em; color: var(--dsw-alias-label-secondary); display: flex; flex-direction: column; gap: 2px; word-break: break-all; }
.pd-project-actions { display: flex; gap: 8px; margin-top: 8px; }
.pd-tabs { display: flex; gap: 2px; padding: 8px 16px 0; border-bottom: 1px solid var(--dsw-alias-border-l1); flex: none; }
.pd-tab { border: 0; border-bottom: 2px solid transparent; background: transparent; color: var(--dsw-alias-label-secondary); font: inherit; font-size: .82em; padding: 7px 11px; cursor: pointer; }
.pd-tab:hover { color: var(--dsw-alias-label-primary); }
.pd-tab[data-active="true"] { color: var(--dsw-alias-label-primary); border-bottom-color: var(--dsw-alias-brand-primary); }
.pd-tab-count { margin-left: 5px; font-size: .85em; color: var(--dsw-alias-label-secondary); font-variant-numeric: tabular-nums; }
.pd-content { flex: 1; min-height: 0; display: flex; overflow: hidden; }
.pd-scroll { flex: 1; min-width: 0; overflow: auto; padding: 14px 16px 24px; }
.pd-docpane { display: flex; width: 100%; min-height: 0; }
.pd-doclist { width: 196px; flex: none; border-right: 1px solid var(--dsw-alias-border-l1); overflow: auto; padding: 8px; }
.pd-doclist-head { padding: 2px 6px 8px; font-size: .7em; line-height: 1.45; color: var(--dsw-alias-label-secondary); }
.pd-doclist-hint { margin-bottom: 6px; }
.pd-doclist-views { display: flex; gap: 4px; }
.pd-doclist-views .pd-btn[data-active="true"] { background: var(--dsw-alias-bg-layer-2); border-color: var(--dsw-alias-border-l1); color: var(--dsw-alias-label-primary); }
.pd-doccards { margin-top: 4px; }
.pd-docgroup { margin-bottom: 2px; }
.pd-docgroup-head { display: flex; align-items: center; justify-content: space-between; gap: 6px; padding: 8px 6px 4px; font-size: .7em; color: var(--dsw-alias-label-secondary); border-top: 1px solid var(--dsw-alias-border-l1); margin-top: 4px; }
.pd-docgroup:first-child .pd-docgroup-head { border-top: 0; margin-top: 0; }
.pd-docgroup-empty { padding: 2px 8px 6px; font-size: .72em; color: var(--dsw-alias-label-secondary); }
.pd-docitem { display: block; width: 100%; text-align: left; border: 1px solid transparent; border-radius: 8px; background: transparent; color: inherit; font: inherit; padding: 6px 8px; cursor: pointer; margin-bottom: 2px; }
.pd-docitem:hover { background: var(--dsw-alias-bg-layer-2); }
.pd-docitem[data-active="true"] { background: var(--dsw-alias-bg-layer-2); border-color: var(--dsw-alias-border-l1); }
.pd-docitem-name { display: block; font-size: .84em; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pd-docitem-meta { display: block; margin-top: 2px; font-size: .68em; color: var(--dsw-alias-label-secondary); }
.pd-docview { flex: 1; min-width: 0; overflow: auto; padding: 14px 18px 24px; }
.pd-docview-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; margin-bottom: 12px; }
.pd-docview-title { margin: 0; font-size: 1.02em; font-weight: 600; word-break: break-all; }
.pd-meta { margin-top: 4px; font-size: .72em; color: var(--dsw-alias-label-secondary); font-variant-numeric: tabular-nums; word-break: break-all; }
.pd-btn { border: 1px solid var(--dsw-alias-border-l2); border-radius: 8px; background: transparent; color: inherit; font: inherit; font-size: .78em; padding: 5px 11px; cursor: pointer; white-space: nowrap; }
.pd-btn:hover:not(:disabled) { background: var(--dsw-alias-bg-layer-2); }
.pd-btn:disabled { opacity: .5; cursor: default; }
.pd-btn-primary { border-color: var(--dsw-alias-brand-primary); color: var(--dsw-alias-brand-primary); }
.pd-btn-small { font-size: .72em; padding: 3px 8px; }
.pd-input, .pd-textarea, .pd-select { width: 100%; box-sizing: border-box; border: 1px solid var(--dsw-alias-border-l2); border-radius: 7px; background: var(--dsw-alias-bg-base); color: inherit; font: inherit; font-size: .84em; padding: 6px 9px; }
.pd-textarea { min-height: 120px; resize: vertical; line-height: 1.55; font-family: ui-monospace, SFMono-Regular, Consolas, monospace; font-size: .8em; }
.pd-field { display: flex; flex-direction: column; gap: 4px; margin-bottom: 10px; }
.pd-label { font-size: .72em; color: var(--dsw-alias-label-secondary); }
.pd-row { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
.pd-row-end { display: flex; gap: 8px; justify-content: flex-end; }
.pd-card { border: 1px solid var(--dsw-alias-border-l1); border-radius: 10px; background: var(--dsw-alias-bg-layer-1); padding: 10px 12px; margin-bottom: 10px; }
.pd-banner { display: flex; gap: 10px; align-items: flex-start; border: 1px solid var(--dsw-alias-state-error-primary); border-radius: 10px; padding: 10px 12px; margin-bottom: 12px; font-size: .8em; line-height: 1.5; }
.pd-banner strong { color: var(--dsw-alias-state-error-primary); }
.pd-banner-warn { border-color: var(--dsw-alias-state-warn-primary); }
.pd-banner-warn strong { color: var(--dsw-alias-state-warn-primary); }
.pd-banner-slim { margin-bottom: 10px; }
.pd-note { font-size: .74em; color: var(--dsw-alias-label-secondary); line-height: 1.5; }
.pd-empty { padding: 28px 10px; text-align: center; font-size: .84em; color: var(--dsw-alias-label-secondary); }
.pd-badge { display: inline-block; font-size: .68em; padding: 1px 7px; border-radius: 999px; border: 1px solid var(--dsw-alias-border-l2); color: var(--dsw-alias-label-secondary); white-space: nowrap; }
.pd-badge-brand { border-color: var(--dsw-alias-brand-primary); color: var(--dsw-alias-brand-primary); }
.pd-badge-warn { border-color: var(--dsw-alias-state-warn-primary); color: var(--dsw-alias-state-warn-primary); }
.pd-badge-claim { border-color: var(--dsw-alias-state-success-primary); color: var(--dsw-alias-state-success-primary); }
.pd-md { line-height: 1.62; font-size: .9em; }
.pd-md .pd-h { font-weight: 600; margin: 16px 0 8px; }
.pd-md .pd-h1 { font-size: 1.24em; }
.pd-md .pd-h2 { font-size: 1.12em; }
.pd-md .pd-h3 { font-size: 1.02em; }
.pd-md .pd-h4, .pd-md .pd-h5, .pd-md .pd-h6 { font-size: .96em; }
.pd-md .pd-p { margin: 0 0 10px; white-space: pre-wrap; }
.pd-md .pd-ul, .pd-md .pd-ol { margin: 0 0 10px; padding-left: 22px; }
.pd-md .pd-ul li, .pd-md .pd-ol li { margin-bottom: 3px; }
.pd-md .pd-quote { margin: 0 0 10px; padding: 2px 0 2px 12px; border-left: 3px solid var(--dsw-alias-border-l2); color: var(--dsw-alias-label-secondary); white-space: pre-wrap; }
.pd-md .pd-code { margin: 0 0 10px; padding: 10px 12px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 8px; background: var(--dsw-alias-bg-layer-2); overflow: auto; font-size: .92em; }
.pd-md .pd-inline-code { padding: 1px 5px; border-radius: 4px; background: var(--dsw-alias-bg-layer-2); font-size: .92em; }
.pd-md .pd-hr { border: 0; border-top: 1px solid var(--dsw-alias-border-l1); margin: 14px 0; }
.pd-md a { color: var(--dsw-alias-brand-primary); }
.pd-entries { display: flex; flex-direction: column; gap: 10px; }
.pd-entry-head { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-bottom: 6px; font-size: .76em; color: var(--dsw-alias-label-secondary); }
.pd-entry-author { color: var(--dsw-alias-label-primary); font-weight: 500; }
.pd-entry-text { font-size: .88em; }
.pd-tool-card-head { display: flex; align-items: baseline; gap: 8px; flex-wrap: wrap; }
.pd-tool-name { font-size: .92em; font-weight: 600; }
.pd-tool-summary { margin-top: 5px; font-size: .82em; }
.pd-tool-line { margin-top: 6px; display: flex; gap: 8px; align-items: flex-start; font-size: .76em; color: var(--dsw-alias-label-secondary); }
.pd-tool-code { font-family: ui-monospace, SFMono-Regular, Consolas, monospace; background: var(--dsw-alias-bg-layer-2); border-radius: 5px; padding: 2px 6px; word-break: break-all; color: var(--dsw-alias-label-primary); }
.pd-tool-usage { margin-top: 6px; font-size: .76em; color: var(--dsw-alias-label-secondary); white-space: pre-wrap; }
.pd-side-form { border-top: 1px solid var(--dsw-alias-border-l1); margin-top: 8px; padding-top: 10px; }
.pd-footer-hint { margin-top: 10px; font-size: .7em; color: var(--dsw-alias-label-secondary); }
.pd-dot { width: 7px; height: 7px; border-radius: 50%; background: var(--dsw-alias-state-success-primary); flex: none; }
.pd-tree-pane { display: flex; width: 100%; min-height: 0; }
.pd-tree-browser { width: 320px; flex: none; border-right: 1px solid var(--dsw-alias-border-l1); display: flex; flex-direction: column; min-height: 0; }
.pd-tree-toolbar { display: flex; flex-direction: column; gap: 6px; padding: 8px; border-bottom: 1px solid var(--dsw-alias-border-l1); }
.pd-tree-search { width: 100%; box-sizing: border-box; border: 1px solid var(--dsw-alias-border-l2); border-radius: 7px; background: var(--dsw-alias-bg-base); color: inherit; font: inherit; font-size: .8em; padding: 5px 8px; }
.pd-tree-modes { display: flex; gap: 4px; }
.pd-tree-modes .pd-btn[data-active="true"] { background: var(--dsw-alias-bg-layer-2); border-color: var(--dsw-alias-border-l1); }
.pd-tree { flex: 1; min-height: 0; overflow: auto; padding: 6px 8px 16px; }
.pd-tree-folder { margin-bottom: 2px; }
.pd-tree-folder-head { display: flex; align-items: center; gap: 6px; width: 100%; border: 0; border-radius: 7px; background: transparent; color: inherit; font: inherit; font-size: .76em; padding: 5px 6px; cursor: pointer; }
.pd-tree-folder-head:hover { background: var(--dsw-alias-bg-layer-2); }
.pd-tree-caret { width: 10px; flex: none; color: var(--dsw-alias-label-secondary); font-size: .9em; }
.pd-tree-folder-name { flex: 1; min-width: 0; text-align: left; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pd-tree-count { flex: none; font-size: .9em; color: var(--dsw-alias-label-secondary); font-variant-numeric: tabular-nums; }
.pd-tree-folder-empty { padding: 2px 20px 6px; font-size: .72em; color: var(--dsw-alias-label-secondary); }
.pd-tree-leaf { display: flex; align-items: center; gap: 7px; width: 100%; text-align: left; border: 1px solid transparent; border-radius: 7px; background: transparent; color: inherit; font: inherit; font-size: .82em; padding: 5px 8px 5px 18px; cursor: pointer; }
.pd-tree-leaf:hover { background: var(--dsw-alias-bg-layer-2); }
.pd-tree-leaf[data-active="true"] { background: var(--dsw-alias-bg-layer-2); border-color: var(--dsw-alias-border-l1); }
.pd-tree-leaf-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pd-tree-leaf-meta { flex: none; font-size: .82em; color: var(--dsw-alias-label-secondary); font-variant-numeric: tabular-nums; }
.pd-tree-day { margin-bottom: 8px; }
.pd-tree-day-head { padding: 4px 8px; font-size: .7em; color: var(--dsw-alias-label-secondary); font-variant-numeric: tabular-nums; border-bottom: 1px solid var(--dsw-alias-border-l1); margin-bottom: 4px; }
.pd-tree-day .pd-tree-leaf { padding-left: 10px; }
.pd-tree-grid { flex: 1; min-height: 0; overflow: auto; padding: 8px 12px 20px; }
.pd-tree-grid-group { margin-bottom: 14px; }
.pd-tree-grid-head { display: flex; align-items: baseline; gap: 8px; font-size: .74em; color: var(--dsw-alias-label-secondary); margin-bottom: 6px; }
.pd-tree-cards { display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: 8px; }
.pd-tree-card { display: flex; flex-direction: column; gap: 3px; text-align: left; border: 1px solid var(--dsw-alias-border-l1); border-radius: 9px; background: var(--dsw-alias-bg-layer-1); color: inherit; font: inherit; padding: 8px 10px; cursor: pointer; min-height: 62px; }
.pd-tree-card:hover { background: var(--dsw-alias-bg-layer-2); }
.pd-tree-card[data-active="true"] { border-color: var(--dsw-alias-brand-primary); }
.pd-tree-card-name { font-size: .84em; font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pd-tree-card-kind { font-size: .68em; color: var(--dsw-alias-label-secondary); }
.pd-tree-card-meta { margin-top: auto; font-size: .68em; color: var(--dsw-alias-label-secondary); font-variant-numeric: tabular-nums; }
.pd-tree-preview { flex: 1; min-width: 0; display: flex; flex-direction: column; min-height: 0; }
.pd-gate-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; margin-bottom: 10px; }
.pd-gate-intro { font-size: .82em; line-height: 1.55; margin-bottom: 12px; }
.pd-gate-sub { margin-top: 4px; font-size: .74em; line-height: 1.5; color: var(--dsw-alias-label-secondary); }
.pd-gate-head-actions { display: flex; align-items: center; gap: 8px; margin-bottom: 10px; flex-wrap: wrap; }
.pd-gate-card[data-enabled="false"] { border-style: dashed; }
.pd-gate-card-head { display: flex; align-items: center; gap: 7px; flex-wrap: wrap; }
.pd-gate-title { font-size: .92em; font-weight: 600; }
.pd-gate-id { font-family: ui-monospace, SFMono-Regular, Consolas, monospace; font-size: .72em; color: var(--dsw-alias-label-secondary); }
.pd-gate-rule { display: inline-block; margin-top: 6px; max-width: 100%; box-sizing: border-box; font-family: ui-monospace, SFMono-Regular, Consolas, monospace; font-size: .76em; line-height: 1.5; padding: 2px 6px; border-radius: 5px; background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-primary); word-break: break-all; white-space: pre-wrap; }
.pd-gate-message { margin-top: 6px; font-size: .82em; line-height: 1.55; white-space: pre-wrap; }
.pd-gate-meta { margin-top: 6px; font-size: .72em; line-height: 1.5; color: var(--dsw-alias-label-secondary); }
.pd-gate-actions { display: flex; gap: 6px; flex-wrap: wrap; margin-top: 8px; }
.pd-gate-btn-danger { border-color: var(--dsw-alias-state-error-primary); color: var(--dsw-alias-state-error-primary); }
.pd-gate-form { border: 1px solid var(--dsw-alias-border-l1); border-radius: 10px; background: var(--dsw-alias-bg-layer-1); padding: 12px; margin-bottom: 12px; }
.pd-gate-form-title { font-size: .9em; font-weight: 600; margin-bottom: 10px; }
.pd-gate-check { display: flex; flex-direction: column; gap: 4px; margin-bottom: 10px; }
.pd-gate-toggle { display: flex; align-items: center; gap: 6px; margin-bottom: 10px; font-size: .82em; }
.pd-gate-notice { font-size: .78em; color: var(--dsw-alias-label-secondary); margin-bottom: 10px; }
`

    const SESSION_CSS = `
.pd-sv-root { height: 100%; min-height: 0; overflow: auto; box-sizing: border-box; padding: 22px 24px 40px; background: var(--dsw-alias-bg-base); color: var(--dsw-alias-label-primary); font-size: 14px; }
.pd-sv-inner { max-width: 980px; margin: 0 auto; }
.pd-sv-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; margin-bottom: 16px; }
.pd-sv-title { margin: 0; font-size: 1.25em; font-weight: 600; }
.pd-sv-sub { margin-top: 4px; font-size: .8em; color: var(--dsw-alias-label-secondary); }
.pd-sv-card { border: 1px solid var(--dsw-alias-border-l1); border-radius: 12px; background: var(--dsw-alias-bg-layer-1); padding: 15px 16px; margin-bottom: 14px; }
.pd-sv-card-title { font-size: .95em; font-weight: 600; margin-bottom: 10px; }
.pd-sv-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(300px, 1fr)); gap: 14px; align-items: start; }
.pd-sv-grid > .pd-sv-card { margin-bottom: 14px; }
.pd-sv-project-title { font-size: 1.08em; font-weight: 600; display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.pd-sv-tag { font-size: .72em; font-weight: 500; padding: 1px 7px; border-radius: 999px; border: 1px solid var(--dsw-alias-border-l1); color: var(--dsw-alias-label-secondary); }
.pd-sv-kv { display: flex; gap: 8px; align-items: baseline; margin-top: 8px; font-size: .8em; }
.pd-sv-kv > span { color: var(--dsw-alias-label-secondary); flex: none; }
.pd-sv-kv > code { font-family: ui-monospace, SFMono-Regular, Consolas, monospace; word-break: break-all; }
.pd-sv-summary { margin-top: 8px; font-size: .86em; line-height: 1.55; white-space: pre-wrap; }
.pd-sv-meta { margin-top: 8px; font-size: .76em; color: var(--dsw-alias-label-secondary); }
.pd-sv-hint { margin-top: 8px; font-size: .78em; line-height: 1.55; color: var(--dsw-alias-label-secondary); }
.pd-sv-badge { display: inline-block; padding: 1px 8px; border-radius: 999px; font-size: .74em; border: 1px solid var(--dsw-alias-border-l1); color: var(--dsw-alias-label-secondary); }
.pd-sv-badge-on { border-color: var(--dsw-alias-state-success-primary, #3a9a60); color: var(--dsw-alias-state-success-primary, #3a9a60); }
.pd-sv-badge-warn { border-color: #d99a2b; color: #b4761a; }
.pd-sv-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-bottom: 6px; }
.pd-sv-item { border-top: 1px solid var(--dsw-alias-border-l1); padding: 11px 0 3px; margin-top: 10px; }
.pd-sv-item:first-child { border-top: 0; margin-top: 0; padding-top: 0; }
.pd-sv-item-title { font-weight: 600; font-size: .9em; }
.pd-sv-field { margin-top: 6px; font-size: .83em; line-height: 1.55; white-space: pre-wrap; word-break: break-word; }
.pd-sv-field > b { color: var(--dsw-alias-label-secondary); font-weight: 500; margin-right: 5px; }
.pd-sv-empty { font-size: .84em; color: var(--dsw-alias-label-secondary); }
.pd-sv-root .pd-scroll { overflow: visible; padding: 0; }
.pd-sv-root .pd-empty { padding: 16px 0; }
`

    /* ----------------------------------------------------------- components */

    function Icon({ size, active }) {
      return h(
        'span',
        { style: { display: 'inline-flex', opacity: active === true ? 1 : 0.82 } },
        h(
          'svg',
          { width: size, height: size, viewBox: '0 0 24 24', 'aria-hidden': true, style: { display: 'block' } },
          h('rect', {
            x: 4.5,
            y: 4,
            width: 11,
            height: 16.5,
            rx: 2,
            fill: 'none',
            stroke: 'currentColor',
            strokeWidth: 1.6,
          }),
          h('path', {
            d: 'M7.4 8.4h6M7.4 11.6h6M7.4 14.8h3.4',
            stroke: 'currentColor',
            strokeWidth: 1.4,
            strokeLinecap: 'round',
            opacity: 0.7,
          }),
          h('circle', { cx: 17.6, cy: 16.6, r: 2.3, fill: 'currentColor' }),
          h('circle', { cx: 20.4, cy: 13.4, r: 1.4, fill: 'currentColor', opacity: 0.6 }),
          h('path', { d: 'M18.9 15.2l.9-.7', stroke: 'currentColor', strokeWidth: 1.2, strokeLinecap: 'round' }),
        ),
      )
    }

    function Field({ label, children }) {
      return h('label', { className: 'pd-field' }, h('span', { className: 'pd-label' }, label), children)
    }

    function CountsLine({ t, counts }) {
      if (counts === undefined || counts === null) return null
      return h(
        'span',
        null,
        t('meta.counts', {
          project: counts.project ?? 0,
          collab: counts.collab ?? 0,
          human: counts.human ?? 0,
          agent: counts.agent ?? 0,
          tools: counts.tools ?? 0,
        }),
      )
    }

    /**
     * One window for both categories: 项目文档 (read first, to understand the
     * project) above 合作文档 (the rules to follow before changing anything).
     */
    function DocTab({ t, projectId, groups, onChanged, hint }) {
      const [selected, setSelected] = React.useState(null)
      const [doc, setDoc] = React.useState(null)
      const [loading, setLoading] = React.useState(false)
      const [error, setError] = React.useState(null)
      const [editor, setEditor] = React.useState(null)
      const [conflict, setConflict] = React.useState(null)
      const [saving, setSaving] = React.useState(false)
      const [saveLock] = React.useState(() => createActionLock())
      // 左栏的浏览方式：列表（原样）/ 卡片 / 按天。默认仍是列表，所以老习惯不受影响。
      const [view, setView] = React.useState('list')

      // 正文元素按内容缓存：doc 变化（打开/刷新/保存）才重建，父组件计时或
      // 切换标签导致的重渲染不再重新解析整篇大文档。
      const docView = React.useMemo(
        () => (doc === null ? null : h(Markdown, { text: doc.content })),
        [doc],
      )

      const allDocs = React.useMemo(() => {
        const flat = []
        for (const group of groups) for (const item of group.docs) flat.push({ ...item, kind: group.kind })
        return flat
      }, [groups])

      const recentDocs = React.useMemo(() => {
        const flat = []
        for (const group of groups) for (const item of group.docs) flat.push({ ...item, kind: group.kind })
        flat.sort((left, right) => String(right.updatedAt ?? '').localeCompare(String(left.updatedAt ?? '')))
        return flat
      }, [groups])

      const openDoc = React.useCallback(
        async (kind, name) => {
          setEditor(null)
          setConflict(null)
          setSelected({ kind, name })
          setLoading(true)
          setError(null)
          try {
            const body = await apiGet('doc', { id: projectId, kind, name })
            setDoc(body.doc)
          } catch (failure) {
            setDoc(null)
            setError(errorText(failure))
          } finally {
            setLoading(false)
          }
        },
        [projectId],
      )

      React.useEffect(() => {
        if (editor !== null) return
        if (selected !== null || allDocs.length === 0) return
        const first = allDocs[0]
        void openDoc(first.kind, first.name)
      }, [allDocs, selected, editor, openDoc])

      async function save(kind, name, content, baseHash) {
        if (!saveLock.acquire()) return
        setSaving(true)
        setError(null)
        setConflict(null)
        try {
          const body = await apiPost('doc', { project: projectId, kind, doc_name: name, content, base_hash: baseHash ?? undefined })
          setDoc(body.doc)
          setSelected({ kind, name: body.doc.name })
          setEditor(null)
          if (typeof onChanged === 'function') onChanged()
        } catch (failure) {
          if (failure.status === 409 && failure.payload !== null && failure.payload.current !== undefined) {
            setConflict(failure.payload.current)
          } else {
            setError(t('error.save', { error: errorText(failure) }))
          }
        } finally {
          setSaving(false)
          saveLock.release()
        }
      }

      // 就地标记：这段文字只有 DocTab 会渲染。如果窗口里看不到它，说明渲染列表的
      // 根本不是这份代码（而不是样式把按钮藏了）—— 排障时先看这一条。
      const docListBuild = `c-${CLIENT_BUILD}`
      // 按钮显式带内联样式：即使外部 CSS 没生效或被覆盖，这三个按钮也必须看得见。
      const viewButtonStyle = {
        font: 'inherit',
        lineHeight: '1.6',
        padding: '2px 8px',
        borderRadius: '6px',
        border: '1px solid var(--dsw-alias-border-l1)',
        background: 'var(--dsw-alias-bg-layer-1)',
        color: 'var(--dsw-alias-label-primary)',
        cursor: 'pointer',
      }
      const listHead = h(
        'div',
        { className: 'pd-doclist-head' },
        h('div', { className: 'pd-doclist-hint' }, `${hint ?? t('docs.readingOrder')} · ${docListBuild}`),
        h(
          'div',
          { className: 'pd-doclist-views', style: { display: 'flex', gap: '4px' } },
          ...[
            ['list', t('docs.view.list')],
            ['card', t('docs.view.card')],
            ['day', t('docs.view.day')],
          ].map(([value, label]) =>
            h(
              'button',
              {
                key: value,
                type: 'button',
                className: 'pd-btn pd-btn-small',
                'data-active': view === value ? 'true' : 'false',
                style: viewButtonStyle,
                onClick: () => setView(value),
              },
              label,
            ),
          ),
        ),
      )

      const isActive = (kind, name) =>
        editor === null && selected !== null && selected.kind === kind && selected.name === name ? 'true' : 'false'

      let listContent
      if (view === 'card') {
        listContent =
          recentDocs.length === 0
            ? h('div', { className: 'pd-docgroup-empty' }, t('empty.docs'))
            : h(
                'div',
                { className: 'pd-tree-cards pd-doccards' },
                recentDocs.map((item) =>
                  h(
                    'button',
                    {
                      key: `${item.kind}/${item.name}`,
                      type: 'button',
                      className: 'pd-tree-card',
                      'data-active': isActive(item.kind, item.name),
                      onClick: () => void openDoc(item.kind, item.name),
                    },
                    h('span', { className: 'pd-tree-card-name' }, item.title),
                    h('span', { className: 'pd-tree-card-kind' }, t(`groupShort.${item.kind}`)),
                    h('span', { className: 'pd-tree-card-meta' }, formatTime(item.updatedAt)),
                  ),
                ),
              )
      } else if (view === 'day') {
        const buckets = []
        for (const row of recentDocs) {
          const day = String(row.updatedAt ?? '').slice(0, 10)
          const last = buckets[buckets.length - 1]
          if (last !== undefined && last.day === day) last.rows.push(row)
          else buckets.push({ day, rows: [row] })
        }
        listContent =
          buckets.length === 0
            ? h('div', { className: 'pd-docgroup-empty' }, t('empty.docs'))
            : buckets.map((bucket) =>
                h(
                  'div',
                  { key: bucket.day === '' ? 'unknown' : bucket.day, className: 'pd-tree-day' },
                  h('div', { className: 'pd-tree-day-head' }, bucket.day === '' ? t('tree.unknownDay') : bucket.day),
                  bucket.rows.map((item) =>
                    h(
                      'button',
                      {
                        key: `${item.kind}/${item.name}`,
                        type: 'button',
                        className: 'pd-tree-leaf',
                        'data-active': isActive(item.kind, item.name),
                        onClick: () => void openDoc(item.kind, item.name),
                      },
                      h('span', { className: 'pd-tree-leaf-name' }, item.title),
                      h('span', { className: 'pd-tree-leaf-meta' }, t(`groupShort.${item.kind}`)),
                    ),
                  ),
                ),
              )
      } else {
        listContent = groups.map((group) =>
          h(
            'div',
            { key: group.kind, className: 'pd-docgroup' },
            h(
              'div',
              { className: 'pd-docgroup-head' },
              h('span', null, t(`group.${group.kind}`)),
              h(
                'button',
                {
                  type: 'button',
                  className: 'pd-btn pd-btn-small',
                  onClick: () => {
                    setEditor({ mode: 'new', kind: group.kind, name: '', content: '' })
                    setConflict(null)
                    setSelected(null)
                    setDoc(null)
                  },
                },
                t('docs.new'),
              ),
            ),
            group.docs.length === 0
              ? h('div', { className: 'pd-docgroup-empty' }, t('empty.docs'))
              : group.docs.map((item) =>
                  h(
                    'button',
                    {
                      key: `${group.kind}/${item.name}`,
                      type: 'button',
                      className: 'pd-docitem',
                      'data-active': isActive(group.kind, item.name),
                      onClick: () => void openDoc(group.kind, item.name),
                    },
                    h('span', { className: 'pd-docitem-name' }, item.title),
                    h('span', { className: 'pd-docitem-meta' }, formatTime(item.updatedAt)),
                  ),
                ),
          ),
        )
      }

      const list = h('div', { className: 'pd-doclist' }, listHead, listContent)

      let body
      if (editor !== null) {
        body = h(DocEditor, {
          t,
          kind: editor.kind,
          initial: editor,
          saving,
          conflict,
          onCancel: () => {
            setEditor(null)
            setConflict(null)
            if (selected !== null) void openDoc(selected.kind, selected.name)
          },
          onReload: () => {
            if (conflict !== null) {
              setEditor({ mode: 'edit', kind: conflict.kind, name: conflict.name, content: conflict.content, hash: conflict.hash })
              setConflict(null)
            }
          },
          onSave: (name, content, baseHash) => void save(editor.kind, name, content, baseHash),
        })
      } else if (loading) {
        body = h('div', { className: 'pd-empty' }, t('loading'))
      } else if (doc !== null) {
        body = h(
          'div',
          { className: 'pd-docview' },
          h(
            'div',
            { className: 'pd-docview-head' },
            h(
              'div',
              null,
              h('h2', { className: 'pd-docview-title' }, doc.title),
              h(
                'div',
                { className: 'pd-meta' },
                `${t(`groupShort.${doc.kind}`)} · ${doc.name} · ${t('docs.hash', { hash: doc.hash })} · ${t('docs.updated', { time: formatTime(doc.updatedAt) })}`,
              ),
            ),
            h(
              'button',
              {
                type: 'button',
                className: 'pd-btn',
                onClick: () => {
                  setEditor({ mode: 'edit', kind: doc.kind, name: doc.name, content: doc.content, hash: doc.hash })
                  setConflict(null)
                },
              },
              t('docs.edit'),
            ),
          ),
          docView,
        )
      } else if (error !== null) {
        body = h('div', { className: 'pd-empty' }, error)
      } else {
        body = h(
          'div',
          { className: 'pd-empty' },
          h('div', null, t('empty.docs')),
          h('div', { className: 'pd-footer-hint' }, t('empty.docs.hint')),
        )
      }

      return h('div', { className: 'pd-docpane' }, list, body)
    }

    /**
     * 文档树：把「一列文档」换成可折叠的文件夹树，另外给卡片网格和按天分组两种
     * 看法。原有「文档」标签页完全不动 —— 这里读的是同一批文件，只是换一种浏览
     * 方式；写入仍然回原页面完成，避免两套编辑器同时改一份文档。
     */
    function DocTreeTab({ t, projectId, groups }) {
      const [mode, setMode] = React.useState('tree')
      const [keyword, setKeyword] = React.useState('')
      const [collapsed, setCollapsed] = React.useState({})
      const [selected, setSelected] = React.useState(null)
      const [doc, setDoc] = React.useState(null)
      const [loading, setLoading] = React.useState(false)
      const [error, setError] = React.useState(null)

      // 同 DocTab：正文元素只在文档内容变化时重建。
      const docView = React.useMemo(
        () => (doc === null ? null : h(Markdown, { text: doc.content })),
        [doc],
      )

      const folders = React.useMemo(() => {
        const needle = keyword.trim().toLowerCase()
        return groups.map((group) => ({
          kind: group.kind,
          docs: group.docs.filter((item) =>
            needle === '' ? true : `${item.title} ${item.name}`.toLowerCase().includes(needle),
          ),
        }))
      }, [groups, keyword])

      const rows = React.useMemo(() => {
        const flat = []
        for (const folder of folders) for (const item of folder.docs) flat.push({ ...item, kind: folder.kind })
        flat.sort((left, right) => String(right.updatedAt ?? '').localeCompare(String(left.updatedAt ?? '')))
        return flat
      }, [folders])

      const days = React.useMemo(() => {
        const buckets = []
        for (const row of rows) {
          const day = String(row.updatedAt ?? '').slice(0, 10)
          const last = buckets[buckets.length - 1]
          if (last !== undefined && last.day === day) last.rows.push(row)
          else buckets.push({ day, rows: [row] })
        }
        return buckets
      }, [rows])

      const open = React.useCallback(
        async (kind, name) => {
          setSelected({ kind, name })
          setLoading(true)
          setError(null)
          try {
            const body = await apiGet('doc', { id: projectId, kind, name })
            setDoc(body.doc)
          } catch (failure) {
            setDoc(null)
            setError(errorText(failure))
          } finally {
            setLoading(false)
          }
        },
        [projectId],
      )

      const active = (kind, name) =>
        selected !== null && selected.kind === kind && selected.name === name ? 'true' : 'false'

      const leaf = (kind, item) =>
        h(
          'button',
          {
            key: `${kind}/${item.name}`,
            type: 'button',
            className: 'pd-tree-leaf',
            'data-active': active(kind, item.name),
            onClick: () => void open(kind, item.name),
          },
          h(Icon, { size: 14 }),
          h('span', { className: 'pd-tree-leaf-name' }, item.title),
          h('span', { className: 'pd-tree-leaf-meta' }, formatTime(item.updatedAt)),
        )

      const modeButton = (value, label) =>
        h(
          'button',
          {
            key: value,
            type: 'button',
            className: 'pd-btn pd-btn-small',
            'data-active': mode === value ? 'true' : 'false',
            onClick: () => setMode(value),
          },
          label,
        )

      let browser
      if (rows.length === 0) {
        browser = h('div', { className: 'pd-empty' }, keyword.trim() === '' ? t('empty.docs') : t('tree.noMatch'))
      } else if (mode === 'grid') {
        browser = h(
          'div',
          { className: 'pd-tree-grid' },
          folders
            .filter((folder) => folder.docs.length > 0)
            .map((folder) =>
              h(
                'section',
                { key: folder.kind, className: 'pd-tree-grid-group' },
                h(
                  'div',
                  { className: 'pd-tree-grid-head' },
                  h('span', null, t(`group.${folder.kind}`)),
                  h('span', { className: 'pd-tree-count' }, String(folder.docs.length)),
                ),
                h(
                  'div',
                  { className: 'pd-tree-cards' },
                  folder.docs.map((item) =>
                    h(
                      'button',
                      {
                        key: `${folder.kind}/${item.name}`,
                        type: 'button',
                        className: 'pd-tree-card',
                        'data-active': active(folder.kind, item.name),
                        onClick: () => void open(folder.kind, item.name),
                      },
                      h('span', { className: 'pd-tree-card-name' }, item.title),
                      h('span', { className: 'pd-tree-card-kind' }, t(`groupShort.${folder.kind}`)),
                      h('span', { className: 'pd-tree-card-meta' }, formatTime(item.updatedAt)),
                    ),
                  ),
                ),
              ),
            ),
        )
      } else if (mode === 'recent') {
        browser = h(
          'div',
          { className: 'pd-tree' },
          days.map((bucket) =>
            h(
              'div',
              { key: bucket.day, className: 'pd-tree-day' },
              h('div', { className: 'pd-tree-day-head' }, bucket.day),
              bucket.rows.map((item) => leaf(item.kind, item)),
            ),
          ),
        )
      } else {
        browser = h(
          'div',
          { className: 'pd-tree' },
          folders.map((folder) =>
            h(
              'div',
              { key: folder.kind, className: 'pd-tree-folder' },
              h(
                'button',
                {
                  type: 'button',
                  className: 'pd-tree-folder-head',
                  onClick: () =>
                    setCollapsed((previous) => ({ ...previous, [folder.kind]: previous[folder.kind] !== true })),
                },
                h('span', { className: 'pd-tree-caret' }, collapsed[folder.kind] === true ? '▸' : '▾'),
                h('span', { className: 'pd-tree-folder-name' }, t(`group.${folder.kind}`)),
                h('span', { className: 'pd-tree-count' }, String(folder.docs.length)),
              ),
              collapsed[folder.kind] === true
                ? null
                : folder.docs.length === 0
                  ? h('div', { className: 'pd-tree-folder-empty' }, t('empty.docs'))
                  : folder.docs.map((item) => leaf(folder.kind, item)),
            ),
          ),
        )
      }

      let preview
      if (loading) {
        preview = h('div', { className: 'pd-empty' }, t('loading'))
      } else if (error !== null) {
        preview = h('div', { className: 'pd-empty' }, error)
      } else if (doc === null) {
        preview = h(
          'div',
          { className: 'pd-empty' },
          h('div', null, t('tree.pick')),
          h('div', { className: 'pd-footer-hint' }, t('tree.pick.hint')),
        )
      } else {
        preview = h(
          'div',
          { className: 'pd-docview' },
          h(
            'div',
            { className: 'pd-docview-head' },
            h('div', null, h('strong', null, doc.title)),
            h(
              'div',
              { className: 'pd-meta' },
              `${t(`groupShort.${doc.kind}`)} · ${doc.name} · ${t('docs.hash', { hash: doc.hash })} · ${t('docs.updated', { time: formatTime(doc.updatedAt) })}`,
            ),
          ),
          docView,
          h('div', { className: 'pd-footer-hint' }, t('tree.readonly')),
        )
      }

      return h(
        'div',
        { className: 'pd-tree-pane' },
        h(
          'div',
          { className: 'pd-tree-browser' },
          h(
            'div',
            { className: 'pd-tree-toolbar' },
            h('input', {
              className: 'pd-tree-search',
              type: 'search',
              value: keyword,
              placeholder: t('tree.search'),
              onChange: (event) => setKeyword(event.target.value),
            }),
            h(
              'div',
              { className: 'pd-tree-modes' },
              modeButton('tree', t('tree.mode.tree')),
              modeButton('grid', t('tree.mode.grid')),
              modeButton('recent', t('tree.mode.recent')),
            ),
          ),
          browser,
        ),
        h('div', { className: 'pd-tree-preview' }, preview),
      )
    }

    function DocEditor({ t, kind, initial, saving, conflict, onCancel, onReload, onSave }) {
      const [name, setName] = React.useState(initial.mode === 'new' ? '' : initial.name)
      const [content, setContent] = React.useState(initial.content)
      const isNew = initial.mode === 'new'
      return h(
        'div',
        { className: 'pd-docview' },
        conflict !== null
          ? h(
              'div',
              { className: 'pd-banner pd-banner-slim' },
              h('strong', null, t('docs.conflict')),
              h('div', null, t('docs.conflict.hint')),
              h(
                'button',
                { type: 'button', className: 'pd-btn pd-btn-small', onClick: onReload },
                t('action.reload'),
              ),
            )
          : null,
        isNew
          ? h(
              Field,
              { label: t('docs.name') },
              h('input', {
                className: 'pd-input',
                value: name,
                placeholder: t('docs.name.placeholder'),
                onChange: (event) => setName(event.target.value),
              }),
            )
          : h('h2', { className: 'pd-docview-title' }, initial.name),
        h(Field, { label: t('docs.content') }, h('textarea', {
          className: 'pd-textarea',
          value: content,
          onChange: (event) => setContent(event.target.value),
        })),
        h(
          'div',
          { className: 'pd-row-end' },
          h('button', { type: 'button', className: 'pd-btn', onClick: onCancel, disabled: saving }, t('action.cancel')),
          h(
            'button',
            {
              type: 'button',
              className: 'pd-btn pd-btn-primary',
              disabled: saving || (isNew && name.trim() === ''),
              onClick: () => onSave(isNew ? name.trim() : initial.name, content, isNew ? undefined : initial.hash),
            },
            saving ? t('loading') : t('action.save'),
          ),
        ),
        h('div', { className: 'pd-footer-hint' }, t(`groupShort.${kind}`)),
      )
    }

    function BoardTab({ t, projectId, board, page, onChanged }) {
      const [author, setAuthor] = React.useState(() => {
        try {
          return window.localStorage.getItem('project-docs.author') ?? ''
        } catch {
          return ''
        }
      })
      const [kind, setKind] = React.useState('note')
      const [text, setText] = React.useState('')
      const [busy, setBusy] = React.useState(false)
      const [error, setError] = React.useState(null)
      const [postLock] = React.useState(() => createActionLock())

      async function post() {
        if (text.trim() === '') return
        if (!postLock.acquire()) return
        setBusy(true)
        setError(null)
        try {
          const name = author.trim() === '' ? (board === 'agent' ? 'agent' : 'human') : author.trim()
          await apiPost('message', { project: projectId, board, author: name, message_kind: kind, text })
          try {
            window.localStorage.setItem('project-docs.author', name)
          } catch {
            /* private mode */
          }
          setText('')
          if (typeof onChanged === 'function') await onChanged()
        } catch (failure) {
          setError(t('error.post', { error: errorText(failure) }))
        } finally {
          setBusy(false)
          postLock.release()
        }
      }

      const entries = page !== undefined && page !== null && Array.isArray(page.entries) ? page.entries : []
      return h(
        'div',
        { className: 'pd-scroll' },
        h('div', { className: 'pd-note', style: { marginBottom: 10 } }, board === 'human' ? t('board.human.hint') : t('board.agent.hint')),
        h(
          'div',
          { className: 'pd-card' },
          h(
            'div',
            { className: 'pd-row' },
            h(
              'div',
              { style: { width: 150 } },
              h(Field, { label: t('board.author') }, h('input', {
                className: 'pd-input',
                value: author,
                placeholder: board === 'agent' ? 'agent' : 'human',
                onChange: (event) => setAuthor(event.target.value),
              })),
            ),
            h(
              'div',
              { style: { width: 132 } },
              h(
                Field,
                { label: t('board.kind') },
                h(
                  'select',
                  { className: 'pd-select', value: kind, onChange: (event) => setKind(event.target.value) },
                  MESSAGE_KINDS.map((value) => h('option', { key: value, value }, t(`kind.${value}`))),
                ),
              ),
            ),
          ),
          h(Field, { label: t('board.text') }, h('textarea', {
            className: 'pd-textarea',
            value: text,
            placeholder: t('board.text.placeholder'),
            onChange: (event) => setText(event.target.value),
          })),
          error !== null ? h('div', { className: 'pd-banner' }, h('strong', null, '!'), h('div', null, error)) : null,
          h(
            'div',
            { className: 'pd-row-end' },
            h(
              'button',
              { type: 'button', className: 'pd-btn pd-btn-primary', disabled: busy || text.trim() === '', onClick: () => void post() },
              busy ? t('loading') : t('action.post'),
            ),
          ),
        ),
        page !== undefined && page !== null && page.total > 0
          ? h('div', { className: 'pd-note', style: { margin: '4px 0 10px' } }, t('board.total', { count: page.total, shown: entries.length }))
          : null,
        entries.length === 0
          ? h('div', { className: 'pd-empty' }, t('empty.board'))
          : h(
              'div',
              { className: 'pd-entries' },
              entries.map((entry) =>
                h(
                  'div',
                  { key: entry.id, className: 'pd-card' },
                  h(
                    'div',
                    { className: 'pd-entry-head' },
                    h('span', { className: 'pd-entry-author' }, entry.author || '?'),
                    h('span', { className: `pd-badge${entry.kind === 'claim' ? ' pd-badge-claim' : entry.kind === 'warning' ? ' pd-badge-warn' : ''}` }, t(`kind.${entry.kind}`)),
                    h('span', null, formatTime(entry.at)),
                  ),
                  h('div', { className: 'pd-entry-text' }, h(Markdown, { text: entry.text })),
                ),
              ),
            ),
      )
    }

    function ToolsTab({ t, projectId, projects, onChanged }) {
      const [query, setQuery] = React.useState('')
      const [tools, setTools] = React.useState(null)
      const [error, setError] = React.useState(null)
      const [loading, setLoading] = React.useState(false)
      const [form, setForm] = React.useState(null)
      const [busy, setBusy] = React.useState(false)
      const [notice, setNotice] = React.useState(null)
      const [copied, setCopied] = React.useState(null)
      const [loadSeq] = React.useState(() => createLatestSeq())
      const [submitLock] = React.useState(() => createActionLock())

      const load = React.useCallback(
        async (needle) => {
          const seq = loadSeq.next()
          setLoading(true)
          setError(null)
          try {
            const body = await apiGet('tools', { project: 'all', query: needle ?? '' })
            if (!loadSeq.isLatest(seq)) return
            setTools(body.tools)
          } catch (failure) {
            if (!loadSeq.isLatest(seq)) return
            setError(t('error.load', { error: errorText(failure) }))
          } finally {
            if (loadSeq.isLatest(seq)) setLoading(false)
          }
        },
        [t],
      )

      React.useEffect(() => {
        void load('')
      }, [load])

      async function submit() {
        if (form === null) return
        if (!submitLock.acquire()) return
        setBusy(true)
        setError(null)
        try {
          await apiPost('tool', {
            project: form.project,
            tool_name: form.name,
            tool_summary: form.summary,
            tool_command: form.command,
            tool_usage: form.usage,
            tool_tags: form.tags
              .split(',')
              .map((tag) => tag.trim())
              .filter((tag) => tag !== ''),
          })
          setNotice(t('tools.added'))
          setForm(null)
          await load(query)
          if (typeof onChanged === 'function') onChanged()
        } catch (failure) {
          setError(t('tools.saveFailed', { error: errorText(failure) }))
        } finally {
          setBusy(false)
          submitLock.release()
        }
      }

      function copy(text) {
        try {
          void navigator.clipboard.writeText(text)
          setCopied(text)
          window.setTimeout(() => setCopied(null), 1500)
        } catch {
          setCopied(null)
        }
      }

      const rows = tools ?? []
      return h(
        'div',
        { className: 'pd-scroll' },
        h(
          'div',
          { className: 'pd-row', style: { marginBottom: 12 } },
          h('input', {
            className: 'pd-input',
            style: { flex: 1, minWidth: 200 },
            value: query,
            placeholder: t('tools.search.placeholder'),
            onChange: (event) => setQuery(event.target.value),
            onKeyDown: (event) => {
              if (event.key === 'Enter') void load(query)
            },
          }),
          h('button', { type: 'button', className: 'pd-btn', onClick: () => void load(query), disabled: loading }, t('tools.search')),
          h(
            'button',
            {
              type: 'button',
              className: 'pd-btn pd-btn-primary',
              onClick: () =>
                setForm({
                  project: projectId,
                  name: '',
                  summary: '',
                  command: '',
                  usage: '',
                  tags: '',
                }),
            },
            t('action.register'),
          ),
        ),
        notice !== null ? h('div', { className: 'pd-note', style: { marginBottom: 10 } }, notice) : null,
        error !== null ? h('div', { className: 'pd-banner' }, h('strong', null, '!'), h('div', null, error)) : null,
        form !== null
          ? h(
              'div',
              { className: 'pd-card' },
              h('div', { className: 'pd-label', style: { marginBottom: 8 } }, t('tools.registerTitle')),
              h(
                'div',
                { className: 'pd-row' },
                h(
                  'div',
                  { style: { flex: 1, minWidth: 150 } },
                  h(Field, { label: t('tools.name') }, h('input', {
                    className: 'pd-input',
                    value: form.name,
                    placeholder: t('tools.name.placeholder'),
                    onChange: (event) => setForm({ ...form, name: event.target.value }),
                  })),
                ),
                h(
                  'div',
                  { style: { width: 170 } },
                  h(
                    Field,
                    { label: t('project.title') },
                    h(
                      'select',
                      {
                        className: 'pd-select',
                        value: form.project,
                        onChange: (event) => setForm({ ...form, project: event.target.value }),
                      },
                      projects.map((project) => h('option', { key: project.id, value: project.id }, project.title)),
                    ),
                  ),
                ),
              ),
              h(Field, { label: t('tools.summary') }, h('input', {
                className: 'pd-input',
                value: form.summary,
                placeholder: t('tools.summary.placeholder'),
                onChange: (event) => setForm({ ...form, summary: event.target.value }),
              })),
              h(Field, { label: t('tools.command') }, h('input', {
                className: 'pd-input',
                value: form.command,
                placeholder: t('tools.command.placeholder'),
                onChange: (event) => setForm({ ...form, command: event.target.value }),
              })),
              h(Field, { label: t('tools.usage') }, h('textarea', {
                className: 'pd-textarea',
                style: { minHeight: 64 },
                value: form.usage,
                placeholder: t('tools.usage.placeholder'),
                onChange: (event) => setForm({ ...form, usage: event.target.value }),
              })),
              h(Field, { label: t('tools.tags') }, h('input', {
                className: 'pd-input',
                value: form.tags,
                onChange: (event) => setForm({ ...form, tags: event.target.value }),
              })),
              h(
                'div',
                { className: 'pd-row-end' },
                h('button', { type: 'button', className: 'pd-btn', onClick: () => setForm(null), disabled: busy }, t('action.cancel')),
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'pd-btn pd-btn-primary',
                    disabled: busy || form.name.trim() === '' || form.summary.trim() === '' || form.command.trim() === '',
                    onClick: () => void submit(),
                  },
                  busy ? t('loading') : t('action.register'),
                ),
              ),
            )
          : null,
        rows.length === 0 && !loading
          ? h('div', { className: 'pd-empty' }, h('div', null, t('empty.tools')), h('div', { className: 'pd-footer-hint' }, t('empty.tools.hint')))
          : null,
        rows.map((tool) =>
          h(
            'div',
            { key: `${tool.project}/${tool.id}`, className: 'pd-card' },
            h(
              'div',
              { className: 'pd-tool-card-head' },
              h('span', { className: 'pd-tool-name' }, tool.name),
              h('span', { className: 'pd-badge pd-badge-brand' }, tool.project),
              tool.tags.map((tag) => h('span', { key: tag, className: 'pd-badge' }, tag)),
            ),
            h('div', { className: 'pd-tool-summary' }, tool.summary),
            h(
              'div',
              { className: 'pd-tool-line' },
              h('span', null, h('code', { className: 'pd-tool-code' }, tool.command || t('tools.noCommand'))),
              h(
                'button',
                { type: 'button', className: 'pd-btn pd-btn-small', onClick: () => copy(tool.command) },
                copied === tool.command ? t('action.copied') : t('action.copy'),
              ),
            ),
            tool.usage ? h('div', { className: 'pd-tool-usage' }, tool.usage) : null,
          ),
        ),
      )
    }

    function NewProjectForm({ t, onCreated, onCancel }) {
      const [title, setTitle] = React.useState('')
      const [id, setId] = React.useState('')
      const [root, setRoot] = React.useState('')
      const [summary, setSummary] = React.useState('')
      const [busy, setBusy] = React.useState(false)
      const [error, setError] = React.useState(null)
      const [createLock] = React.useState(() => createActionLock())
      async function create() {
        if (!createLock.acquire()) return
        setBusy(true)
        setError(null)
        try {
          const body = await apiPost('project', { title, id: id.trim() === '' ? undefined : id.trim(), root, summary })
          onCreated(body.project)
        } catch (failure) {
          setError(t('error.save', { error: errorText(failure) }))
        } finally {
          setBusy(false)
          createLock.release()
        }
      }
      return h(
        'div',
        { className: 'pd-side-form' },
        h(Field, { label: t('project.title') }, h('input', {
          className: 'pd-input',
          value: title,
          onChange: (event) => setTitle(event.target.value),
        })),
        h(Field, { label: t('project.id') }, h('input', {
          className: 'pd-input',
          value: id,
          onChange: (event) => setId(event.target.value),
        })),
        h(Field, { label: t('project.root') }, h('input', {
          className: 'pd-input',
          value: root,
          placeholder: t('project.root.placeholder'),
          onChange: (event) => setRoot(event.target.value),
        })),
        h(Field, { label: t('project.summary') }, h('input', {
          className: 'pd-input',
          value: summary,
          placeholder: t('project.summary.placeholder'),
          onChange: (event) => setSummary(event.target.value),
        })),
        error !== null ? h('div', { className: 'pd-banner' }, h('strong', null, '!'), h('div', null, error)) : null,
        h(
          'div',
          { className: 'pd-row-end' },
          h('button', { type: 'button', className: 'pd-btn pd-btn-small', onClick: onCancel, disabled: busy }, t('action.cancel')),
          h(
            'button',
            { type: 'button', className: 'pd-btn pd-btn-small pd-btn-primary', disabled: busy || title.trim() === '', onClick: () => void create() },
            busy ? t('loading') : t('action.create'),
          ),
        ),
      )
    }

    function ProjectEditor({ t, project, onSaved, onCancel }) {
      const [title, setTitle] = React.useState(project.title)
      const [root, setRoot] = React.useState(project.root ?? '')
      const [summary, setSummary] = React.useState(project.summary ?? '')
      const [busy, setBusy] = React.useState(false)
      const [error, setError] = React.useState(null)
      const [editLock] = React.useState(() => createActionLock())
      async function save() {
        if (!editLock.acquire()) return
        setBusy(true)
        setError(null)
        try {
          await apiPost('project', { id: project.id, title, root, summary, seed: false })
          onSaved()
        } catch (failure) {
          setError(t('error.save', { error: errorText(failure) }))
        } finally {
          setBusy(false)
          editLock.release()
        }
      }
      return h(
        'div',
        { className: 'pd-card' },
        h(Field, { label: t('project.title') }, h('input', { className: 'pd-input', value: title, onChange: (event) => setTitle(event.target.value) })),
        h(Field, { label: t('project.root') }, h('input', { className: 'pd-input', value: root, placeholder: t('project.root.placeholder'), onChange: (event) => setRoot(event.target.value) })),
        h(Field, { label: t('project.summary') }, h('input', { className: 'pd-input', value: summary, placeholder: t('project.summary.placeholder'), onChange: (event) => setSummary(event.target.value) })),
        error !== null ? h('div', { className: 'pd-banner' }, h('strong', null, '!'), h('div', null, error)) : null,
        h(
          'div',
          { className: 'pd-row-end' },
          h('button', { type: 'button', className: 'pd-btn pd-btn-small', onClick: onCancel, disabled: busy }, t('action.cancel')),
          h('button', { type: 'button', className: 'pd-btn pd-btn-small pd-btn-primary', disabled: busy || title.trim() === '', onClick: () => void save() }, t('action.save')),
        ),
      )
    }

    /* ------------------------------------------- 项目列表：文件夹 / 列表 / 最近 */

    /**
     * 项目的「文件夹」= 它 root 的父目录。同一个父目录下的项目归成一组，
     * 十几个项目就不再是一长条，而是可折叠的几组。root 为空或只有一层盘符时
     * 归到「未归类」，永远排在最后。
     */
    function projectFolder(project) {
      const root = typeof project?.root === 'string' ? project.root.trim() : ''
      if (root === '') return ''
      const parts = root
        .replace(/[\\/]+$/, '')
        .split(/[\\/]+/)
        .filter((part) => part !== '')
      if (parts.length < 2) return ''
      parts.pop()
      return parts.join('\\')
    }

    function projectFolderLabel(folder) {
      if (folder === '') return ''
      const parts = folder.split('\\')
      return parts[parts.length - 1]
    }

    /** 最近活动时间：只看留言时间，取不到就是空串（排序时落到最后）。 */
    function projectActivity(project) {
      const human = typeof project?.latest?.human?.at === 'string' ? project.latest.human.at : ''
      const agent = typeof project?.latest?.agent?.at === 'string' ? project.latest.agent.at : ''
      return human > agent ? human : agent
    }

    function projectTotals(project) {
      const counts = project?.counts ?? {}
      return {
        docs: Number(counts.project ?? 0) + Number(counts.collab ?? 0),
        notes: Number(counts.human ?? 0) + Number(counts.agent ?? 0),
        tools: Number(counts.tools ?? 0),
      }
    }

    function groupProjects(projects) {
      const map = new Map()
      for (const project of Array.isArray(projects) ? projects : []) {
        const folder = projectFolder(project)
        if (!map.has(folder)) map.set(folder, [])
        map.get(folder).push(project)
      }
      const groups = []
      for (const [folder, items] of map) {
        const sorted = [...items].sort((left, right) =>
          String(left.title ?? '').localeCompare(String(right.title ?? ''), 'zh-Hans-CN'),
        )
        const totals = sorted.reduce(
          (acc, project) => {
            const one = projectTotals(project)
            return { docs: acc.docs + one.docs, notes: acc.notes + one.notes, tools: acc.tools + one.tools }
          },
          { docs: 0, notes: 0, tools: 0 },
        )
        groups.push({ folder, label: projectFolderLabel(folder), items: sorted, totals })
      }
      groups.sort((left, right) => {
        if (left.folder === right.folder) return 0
        if (left.folder === '') return 1
        if (right.folder === '') return -1
        return left.folder.localeCompare(right.folder, 'zh-Hans-CN')
      })
      return groups
    }

    function recentProjects(projects) {
      return [...(Array.isArray(projects) ? projects : [])].sort((left, right) =>
        String(projectActivity(right)).localeCompare(String(projectActivity(left))),
      )
    }

    /**
     * 真正的多层目录树：按 root 的父目录逐级嵌套（盘符 → 目录 → 子目录 → 项目）。
     * 只有一层分组时，同一个父目录下十几个项目仍然挤在一起，看不出谁属于哪个子目录；
     * 多层树才能一眼看出归属。只有一个孩子、自己又不挂项目的中间节点会被压平
     * （标签并成「父\子」），否则会出现一长串只含一个孩子的目录节点。
     */
    function folderSegments(project) {
      const folder = projectFolder(project)
      if (folder === '') return []
      return folder.split('\\').filter((part) => part !== '')
    }

    const byTitle = (left, right) =>
      String(left.title ?? '').localeCompare(String(right.title ?? ''), 'zh-Hans-CN')

    function nodeTotals(node) {
      const own = node.projects.reduce(
        (acc, project) => {
          const one = projectTotals(project)
          return { docs: acc.docs + one.docs, notes: acc.notes + one.notes, tools: acc.tools + one.tools }
        },
        { docs: 0, notes: 0, tools: 0 },
      )
      for (const child of node.children) {
        const inner = child.totals
        own.docs += inner.docs
        own.notes += inner.notes
        own.tools += inner.tools
      }
      return own
    }

    function nodeProjectCount(node) {
      return node.projects.length + node.children.reduce((sum, child) => sum + child.count, 0)
    }

    function compressNode(node) {
      const children = []
      for (const raw of node.children) {
        let child = compressNode(raw)
        // 盘符层（depth 1）永远保留：压平会把「哪个盘」这条信息吃掉，
        // 只剩一个目录时用户就再也看不出项目在 D: 还是 E:。
        while (child.depth > 1 && child.projects.length === 0 && child.children.length === 1) {
          const only = child.children[0]
          child = {
            path: only.path,
            label: `${child.label}\\${only.label}`,
            depth: child.depth,
            projects: only.projects,
            children: only.children,
          }
        }
        // 压平后换了对象，总计与计数必须按新对象重算，否则父层读到 undefined。
        child.totals = nodeTotals(child)
        child.count = nodeProjectCount(child)
        children.push(child)
      }
      node.children = children
      node.totals = nodeTotals(node)
      node.count = nodeProjectCount(node)
      return node
    }

    /** 返回 { children, loose }：children 是目录节点树，loose 是没有可用目录的项目。 */
    function projectTree(projects) {
      const root = { path: '', label: '', depth: 0, projects: [], children: [] }
      for (const project of Array.isArray(projects) ? projects : []) {
        const segments = folderSegments(project)
        if (segments.length === 0) {
          root.projects.push(project)
          continue
        }
        let node = root
        let path = ''
        for (const segment of segments) {
          path = path === '' ? segment : `${path}\\${segment}`
          let child = node.children.find((entry) => entry.path === path)
          if (child === undefined) {
            child = { path, label: segment, depth: node.depth + 1, projects: [], children: [] }
            node.children.push(child)
          }
          node = child
        }
        node.projects.push(project)
      }
      const sortNode = (node) => {
        node.projects.sort(byTitle)
        node.children.sort((left, right) => left.label.localeCompare(right.label, 'zh-Hans-CN'))
        for (const child of node.children) sortNode(child)
      }
      sortNode(root)
      const compressed = compressNode(root)
      return {
        children: compressed.children,
        loose: [...compressed.projects].sort(byTitle),
      }
    }

    const GATE_CARD_CHECKS = ['command-regex', 'tool-regex', 'path-regex', 'text-regex', 'version-naming']

    function emptyGateCardForm() {
      return {
        id: '',
        title: '',
        check: 'command-regex',
        pattern: '',
        flags: '',
        message: '',
        enabled: false,
        sourceRefs: [],
      }
    }

    function gateCardFormOf(card) {
      return {
        id: String(card.id ?? ''),
        title: String(card.title ?? ''),
        check: GATE_CARD_CHECKS.includes(card.check) ? card.check : 'command-regex',
        pattern: String(card.pattern ?? ''),
        flags: String(card.flags ?? ''),
        message: String(card.message ?? ''),
        enabled: card.enabled === true,
        sourceRefs: Array.isArray(card.sourceRefs) ? card.sourceRefs.slice() : [],
      }
    }

    function gateCardPayload(projectId, form) {
      return {
        project: projectId,
        gate_id: String(form.id ?? '').trim(),
        gate_title: String(form.title ?? '').trim(),
        gate_check: form.check,
        gate_pattern: form.check === 'version-naming' ? '' : String(form.pattern ?? '').trim(),
        gate_flags: form.check === 'version-naming' ? '' : String(form.flags ?? '').trim(),
        gate_message: String(form.message ?? '').trim(),
        gate_enabled: form.enabled === true,
        gate_source_refs: Array.isArray(form.sourceRefs) ? form.sourceRefs : [],
      }
    }

    function gateCardRuleLabel(t, card) {
      if (card.check === 'version-naming') return t('gatecards.check.version-naming')
      const flags = typeof card.flags === 'string' && card.flags !== '' ? card.flags : ''
      return `${t(`gatecards.check.${card.check}`)} · /${card.pattern ?? ''}/${flags}`
    }

    /**
     * 门禁卡的人类控制台。规则只从这里（宿主鉴权 + 同源浏览器请求）改；
     * 同页面的 Agent 工具入口只能产生停用草案，所以这个组件不提供任何
     * “让 Agent 顺手改一下”的路径。
     */
    function GateCardsTab({ t, projectId, onChanged }) {
      const [cards, setCards] = React.useState(null)
      const [loading, setLoading] = React.useState(true)
      const [busy, setBusy] = React.useState(false)
      const [error, setError] = React.useState(null)
      const [notice, setNotice] = React.useState(null)
      const [form, setForm] = React.useState(null)
      const [editingId, setEditingId] = React.useState(null)
      const [loadSeq] = React.useState(() => createLatestSeq())
      const [actionLock] = React.useState(() => createActionLock())

      const load = React.useCallback(async () => {
        const seq = loadSeq.next()
        setLoading(true)
        try {
          const body = await apiGet('gate-cards', { id: projectId })
          if (!loadSeq.isLatest(seq)) return
          setCards(Array.isArray(body.cards) ? body.cards : [])
        } catch (failure) {
          if (!loadSeq.isLatest(seq)) return
          setCards([])
          setError(t('gatecards.loadFailed', { error: errorText(failure) }))
        } finally {
          if (loadSeq.isLatest(seq)) setLoading(false)
        }
      }, [t, projectId])

      React.useEffect(() => {
        void load()
      }, [load])

      async function save() {
        if (form === null || !actionLock.acquire()) return
        setBusy(true)
        setError(null)
        setNotice(null)
        try {
          const payload = gateCardPayload(projectId, form)
          await apiPost('gate-card', payload)
          setNotice(t('gatecards.saved', { id: payload.gate_id }))
          setForm(null)
          setEditingId(null)
          await load()
          if (typeof onChanged === 'function') onChanged()
        } catch (failure) {
          setError(t('gatecards.saveFailed', { error: errorText(failure) }))
        } finally {
          setBusy(false)
          actionLock.release()
        }
      }

      async function toggle(card) {
        if (!actionLock.acquire()) return
        setBusy(true)
        setError(null)
        setNotice(null)
        try {
          const next = gateCardFormOf(card)
          next.enabled = card.enabled !== true
          await apiPost('gate-card', gateCardPayload(projectId, next))
          setNotice(
            t('gatecards.toggled', {
              id: card.id,
              state: t(next.enabled ? 'gatecards.on' : 'gatecards.off'),
            }),
          )
          await load()
          if (typeof onChanged === 'function') onChanged()
        } catch (failure) {
          setError(t('gatecards.saveFailed', { error: errorText(failure) }))
        } finally {
          setBusy(false)
          actionLock.release()
        }
      }

      async function remove(card) {
        if (busy) return
        if (typeof window.confirm === 'function' && !window.confirm(t('gatecards.confirmDelete', { id: card.id }))) return
        if (!actionLock.acquire()) return
        setBusy(true)
        setError(null)
        setNotice(null)
        try {
          await apiPost('gate-card-remove', { project: projectId, gate_id: card.id })
          if (editingId === card.id) {
            setForm(null)
            setEditingId(null)
          }
          setNotice(t('gatecards.removed', { id: card.id }))
          await load()
          if (typeof onChanged === 'function') onChanged()
        } catch (failure) {
          setError(t('gatecards.removeFailed', { error: errorText(failure) }))
        } finally {
          setBusy(false)
          actionLock.release()
        }
      }

      function startCreate() {
        setEditingId(null)
        setForm(emptyGateCardForm())
        setError(null)
        setNotice(null)
      }

      function startEdit(card) {
        setEditingId(card.id)
        setForm(gateCardFormOf(card))
        setError(null)
        setNotice(null)
      }

      function changeForm(patch) {
        setForm((current) => (current === null ? current : { ...current, ...patch }))
      }

      const formView =
        form === null
          ? null
          : h(
              'div',
              { className: 'pd-gate-form' },
              h('div', { className: 'pd-gate-form-title' }, t(editingId === null ? 'gatecards.newTitle' : 'gatecards.editTitle', { id: editingId ?? '' })),
              h(
                Field,
                { label: t('gatecards.id') },
                h('input', {
                  className: 'pd-input',
                  value: form.id,
                  disabled: editingId !== null || busy,
                  placeholder: 'deploy-check',
                  onChange: (event) => changeForm({ id: event.target.value }),
                }),
                h('div', { className: 'pd-gate-sub' }, t('gatecards.idHint')),
              ),
              h(
                Field,
                { label: t('gatecards.titleLabel') },
                h('input', {
                  className: 'pd-input',
                  value: form.title,
                  placeholder: t('gatecards.titlePh'),
                  onChange: (event) => changeForm({ title: event.target.value }),
                }),
              ),
              h(
                Field,
                { label: t('gatecards.check') },
                h(
                  'select',
                  {
                    className: 'pd-select',
                    value: form.check,
                    onChange: (event) => {
                      const check = event.target.value
                      changeForm(check === 'version-naming' ? { check, pattern: '', flags: '' } : { check })
                    },
                  },
                  GATE_CARD_CHECKS.map((check) =>
                    h('option', { key: check, value: check }, t(`gatecards.check.${check}`)),
                  ),
                ),
              ),
              form.check === 'version-naming'
                ? h('div', { className: 'pd-gate-sub' }, t('gatecards.versionNamingHint'))
                : [
                    h(
                      Field,
                      { key: 'pattern', label: t('gatecards.pattern') },
                      h('input', {
                        className: 'pd-input',
                        value: form.pattern,
                        placeholder: '^git\\s+push',
                        onChange: (event) => changeForm({ pattern: event.target.value }),
                      }),
                      h('div', { className: 'pd-gate-sub' }, t('gatecards.patternHint')),
                    ),
                    h(
                      Field,
                      { key: 'flags', label: t('gatecards.flags') },
                      h('input', {
                        className: 'pd-input',
                        value: form.flags,
                        placeholder: 'i',
                        onChange: (event) => changeForm({ flags: event.target.value }),
                      }),
                      h('div', { className: 'pd-gate-sub' }, t('gatecards.flagsHint')),
                    ),
                  ],
              h(
                Field,
                { label: t('gatecards.message') },
                h('textarea', {
                  className: 'pd-textarea',
                  rows: 3,
                  value: form.message,
                  placeholder: t('gatecards.messagePh'),
                  onChange: (event) => changeForm({ message: event.target.value }),
                }),
              ),
              h(
                'label',
                { className: 'pd-gate-toggle' },
                h('input', {
                  type: 'checkbox',
                  checked: form.enabled,
                  onChange: (event) => changeForm({ enabled: event.target.checked }),
                }),
                h('span', null, t('gatecards.enabledLabel')),
              ),
              h(
                'div',
                { className: 'pd-gate-actions' },
                h(
                  'button',
                  { type: 'button', className: 'pd-btn pd-btn-primary', disabled: busy, onClick: () => void save() },
                  t(busy ? 'gatecards.saving' : 'gatecards.save'),
                ),
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'pd-btn',
                    disabled: busy,
                    onClick: () => {
                      setForm(null)
                      setEditingId(null)
                    },
                  },
                  t('action.cancel'),
                ),
              ),
            )

      const listView =
        loading && cards === null
          ? h('div', { className: 'pd-empty' }, t('gatecards.loading'))
          : (cards ?? []).length === 0
            ? h(
                'div',
                { className: 'pd-empty' },
                h('div', null, t('gatecards.empty')),
                h('div', { className: 'pd-footer-hint' }, t('gatecards.emptyHint')),
              )
            : h(
                'div',
                { className: 'pd-gate-list' },
                (cards ?? []).map((card) =>
                  h(
                    'div',
                    {
                      key: card.id,
                      className: 'pd-card pd-gate-card',
                      'data-enabled': card.enabled === true ? 'true' : 'false',
                      'data-gate-id': card.id,
                    },
                    h(
                      'div',
                      { className: 'pd-gate-card-head' },
                      h('span', { className: 'pd-gate-title' }, card.title),
                      h('code', { className: 'pd-gate-id' }, card.id),
                      h(
                        'span',
                        { className: `pd-badge${card.enabled === true ? ' pd-badge-claim' : ''}` },
                        t(card.enabled === true ? 'gatecards.enabled' : 'gatecards.disabled'),
                      ),
                    ),
                    h('div', { className: 'pd-gate-rule' }, gateCardRuleLabel(t, card)),
                    h('div', { className: 'pd-gate-message' }, card.message),
                    Array.isArray(card.sourceRefs) && card.sourceRefs.length > 0
                      ? h('div', { className: 'pd-gate-meta' }, `${t('gatecards.sourceRefs')}: ${card.sourceRefs.join(' · ')}`)
                      : null,
                    card.updatedAt
                      ? h('div', { className: 'pd-gate-meta' }, t('gatecards.updatedAt', { at: formatTime(card.updatedAt) }))
                      : null,
                    h(
                      'div',
                      { className: 'pd-gate-actions' },
                      h(
                        'button',
                        {
                          type: 'button',
                          className: `pd-btn pd-btn-small${card.enabled === true ? '' : ' pd-btn-primary'}`,
                          disabled: busy,
                          onClick: () => void toggle(card),
                        },
                        t(card.enabled === true ? 'gatecards.disable' : 'gatecards.enable'),
                      ),
                      h(
                        'button',
                        { type: 'button', className: 'pd-btn pd-btn-small', disabled: busy, onClick: () => startEdit(card) },
                        t('gatecards.edit'),
                      ),
                      h(
                        'button',
                        {
                          type: 'button',
                          className: 'pd-btn pd-btn-small pd-gate-btn-danger',
                          disabled: busy,
                          onClick: () => void remove(card),
                        },
                        t('gatecards.delete'),
                      ),
                    ),
                  ),
                ),
              )

      return h(
        'div',
        { className: 'pd-scroll' },
        h(
          'div',
          { className: 'pd-gate-head' },
          h('div', { className: 'pd-gate-intro' }, t('gatecards.intro')),
          form === null
            ? h(
                'button',
                { type: 'button', className: 'pd-btn pd-btn-primary', disabled: loading || busy, onClick: startCreate },
                t('gatecards.add'),
              )
            : null,
        ),
        error !== null ? h('div', { className: 'pd-banner' }, h('strong', null, '!'), h('div', null, error)) : null,
        notice !== null ? h('div', { className: 'pd-note pd-gate-notice', role: 'status' }, notice) : null,
        formView,
        listView,
      )
    }

    function mandateStart(sessionId, project, grant, fields, now, approvedGrantId) {
      return {
        action: 'start', session_id: sessionId, project, grantId: grant.grantId, goal: fields.goal.trim(),
        nestedEdit: Boolean(approvedGrantId && approvedGrantId === grant.grantId && grant.scopes?.includes('shell') && grant.scopes?.includes('edit')),
        scopes: ['edit'], paths: fields.paths.split(',').map(item => item.trim()).filter(Boolean),
        until: Math.min(grant.expiresAt, now + Number(fields.minutes) * 60000),
        maxSteps: Number(fields.steps), maxFailures: Number(fields.failures),
      }
    }

    function watchMandate(load, doc, clock) {
      let timer, pending = false, stopped = false
      const schedule = () => {
        if (!stopped && !doc.hidden) timer = clock.setTimeout(refresh, 10000)
      }
      async function refresh() {
        clock.clearTimeout(timer)
        if (stopped || doc.hidden || pending) return
        pending = true
        try { await load() } finally { pending = false; schedule() }
      }
      doc.addEventListener('visibilitychange', refresh)
      schedule()
      return () => {
        stopped = true
        clock.clearTimeout(timer)
        doc.removeEventListener('visibilitychange', refresh)
      }
    }

    function SessionProjectView({ t, sessionId }) {
      const [view, setView] = React.useState({ loading: true, error: null, data: null })
      const [busy, setBusy] = React.useState(false)
      const [notice, setNotice] = React.useState(null)
      const [loadSeq] = React.useState(() => createLatestSeq())
      const [actionLock] = React.useState(() => createActionLock())
      const load = React.useCallback(async (quiet = false) => {
        const seq = loadSeq.next()
        if (!quiet) setView((current) => ({ ...current, loading: true, error: null }))
        try {
          const body = await apiGet('session', { id: sessionId })
          if (!loadSeq.isLatest(seq)) return
          setView({ loading: false, error: null, data: body })
        } catch (failure) {
          if (loadSeq.isLatest(seq)) setView((current) => ({ ...current, loading: false, error: errorText(failure) }))
        }
      }, [sessionId])
      const act = React.useCallback(
        async (request, action, choice) => {
          if (!actionLock.acquire()) return
          setBusy(true)
          setNotice(null)
          try {
            if (request.kind === 'drift-hold') {
              const reply = await apiPost('drift-hold', {
                session_id: sessionId,
                action,
                request_id: request.id ?? '',
              })
              if (reply !== null && typeof reply === 'object' && typeof reply.message === 'string' && reply.message !== '') {
                setNotice(reply.message)
              }
            } else {
              await apiPost('human-gate', {
                session_id: sessionId,
                action,
                choice: choice ?? undefined,
                request_id: request.id ?? '',
              })
            }
            await load()
          } catch (failure) {
            setNotice(t('sv.actionFailed', { error: errorText(failure) }))
          } finally {
            setBusy(false)
            actionLock.release()
          }
        },
        [actionLock, load, sessionId, t],
      )
      React.useEffect(() => {
        void load()
      }, [load])

      const stamp = (value) => {
        if (value === null || value === undefined || value === '') return '—'
        const date = new Date(value)
        return Number.isNaN(date.getTime()) ? '—' : formatTime(date.toISOString())
      }
      const scopeText = (scopes) => {
        const list = Array.isArray(scopes) ? scopes : []
        return list.map((key) => t(`sv.scope.${key}`)).join(t('sv.sep'))
      }
      const data = view.data
      const gate = data !== null ? data.human_gate : null
      const project = data !== null ? data.project : null
      const requests = data !== null && Array.isArray(data.pending_requests) ? data.pending_requests : []

      const projectCard = h(
        'section',
        { className: 'pd-sv-card' },
        h('div', { className: 'pd-sv-card-title' }, t('sv.project')),
        project === null
          ? [
              h('div', { className: 'pd-sv-empty', key: 'empty' }, data !== null && data.project_missing ? t('sv.boundMissing', { id: data.binding?.project_id ?? '' }) : t('sv.unbound')),
              h('div', { className: 'pd-sv-hint', key: 'hint' }, t('sv.unboundHint')),
            ]
          : [
              h(
                'div',
                { className: 'pd-sv-project-title', key: 'title' },
                project.title,
                project.overview ? h('span', { className: 'pd-sv-tag' }, t('sv.overview')) : null,
              ),
              h('div', { className: 'pd-sv-kv', key: 'root' }, h('span', null, t('sv.root')), h('code', null, project.root || '—')),
              h('div', { className: 'pd-sv-summary', key: 'summary' }, project.summary || t('sv.noSummary')),
              h(
                'div',
                { className: 'pd-sv-meta', key: 'meta' },
                t('sv.docsAndMeta', {
                  docs: (project.counts.project ?? 0) + (project.counts.collab ?? 0),
                  notes: (project.counts.human ?? 0) + (project.counts.agent ?? 0),
                  tools: project.counts.tools ?? 0,
                }),
              ),
            ],
        project !== null ? h('div', { className: 'pd-sv-hint' }, t('sv.projectHint')) : null,
      )

      const grantView =
        gate !== null && gate.enabled === true && gate.active_grant !== null
          ? [
              h('div', { className: 'pd-sv-row', key: 'head' }, h('span', { className: 'pd-sv-badge pd-sv-badge-on' }, t('sv.grantActive'))),
              h('div', { className: 'pd-sv-field', key: 'goal' }, h('b', null, t('sv.goal')), gate.active_grant.goal ?? ''),
              h('div', { className: 'pd-sv-field', key: 'plan' }, h('b', null, t('sv.plan')), gate.active_grant.plan ?? ''),
              h('div', { className: 'pd-sv-field', key: 'scopes' }, h('b', null, t('sv.scopes')), scopeText(gate.active_grant.scopes)),
              h(
                'div',
                { className: 'pd-sv-meta', key: 'time' },
                `${t('sv.approvedAt', { at: stamp(gate.active_grant.approvedAt) })} · ${t('sv.expiresAt', {
                  at: stamp(gate.active_grant.expiresAt),
                  minutes: Math.max(0, Math.ceil((gate.active_grant.remainingMs ?? 0) / 60000)),
                })}`,
              ),
            ]
          : gate !== null && gate.enabled === true && gate.pending_task !== null
            ? [
                h('div', { className: 'pd-sv-row', key: 'wait' }, h('span', { className: 'pd-sv-badge pd-sv-badge-warn' }, t('sv.waiting'))),
                h('div', { className: 'pd-sv-hint', key: 'hint' }, t('sv.answerHint')),
                h('div', { className: 'pd-sv-hint', key: 'noexpiry' }, t('sv.noExpiry')),
              ]
            : [h('div', { className: 'pd-sv-empty', key: 'none' }, t('sv.noGrant'))]
      const authCard = h(
        'section',
        { className: 'pd-sv-card' },
        h('div', { className: 'pd-sv-card-title' }, t('sv.humanGate')),
        h(
          'div',
          { className: 'pd-sv-row' },
          h(
            'span',
            { className: `pd-sv-badge${gate !== null && gate.enabled === true && gate.installed === true ? ' pd-sv-badge-on' : ''}` },
            gate === null || gate.enabled !== true ? t('sv.gateOff') : gate.installed === true ? t('sv.gateOn') : t('sv.gateDegraded'),
          ),
        ),
        grantView,
      )

      const requestList =
        requests.length === 0
          ? [h('div', { className: 'pd-sv-empty', key: 'none' }, t('sv.noPending'))]
          : requests.map((request) => {
              const key = `${request.kind}:${request.id}`
              if (request.kind === 'drift-hold') {
                return h(
                  'div',
                  { className: 'pd-sv-item', key },
                  h('div', { className: 'pd-sv-row' }, h('span', { className: 'pd-sv-item-title' }, t('sv.driftHold')), h('span', { className: 'pd-sv-badge pd-sv-badge-warn' }, t('sv.driftHoldTitle'))),
                  request.goal ? h('div', { className: 'pd-sv-field' }, h('b', null, t('sv.goal')), request.goal) : null,
                  request.reason ? h('div', { className: 'pd-sv-field' }, h('b', null, t('sv.driftReason')), request.reason) : null,
                  request.evidence ? h('div', { className: 'pd-sv-field' }, h('b', null, t('sv.driftEvidence')), request.evidence) : null,
                  request.appeal !== null && request.appeal !== undefined && request.appeal.text
                    ? h('div', { className: 'pd-sv-field' }, h('b', null, t('sv.driftAppeal')), request.appeal.text)
                    : null,
                  h('div', { className: 'pd-sv-meta' }, `${t('sv.issuedAt', { at: stamp(request.issued_at) })} · ${t('sv.driftMeta')}`),
                  h('div', { className: 'pd-sv-hint' }, t('sv.driftHint')),
                  h(
                    'div',
                    { className: 'pd-sv-row' },
                    h(
                      'button',
                      { type: 'button', className: 'pd-btn pd-btn-small pd-btn-primary', disabled: busy, onClick: () => void act(request, 'approve') },
                      t('sv.driftApprove'),
                    ),
                    h(
                      'button',
                      { type: 'button', className: 'pd-btn pd-btn-small pd-gate-btn-danger', disabled: busy, onClick: () => void act(request, 'deny') },
                      t('sv.driftDeny'),
                    ),
                  ),
                )
              }
              if (request.kind === 'human-grant') {
                const delivery = gate !== null && gate.delivery !== null && gate.delivery !== undefined ? gate.delivery : null
                return h(
                  'div',
                  { className: 'pd-sv-item', key },
                  h('div', { className: 'pd-sv-row' }, h('span', { className: 'pd-sv-item-title' }, t('sv.waiting')), h('span', { className: 'pd-sv-badge pd-sv-badge-warn' }, request.goal ?? '')),
                  h('div', { className: 'pd-sv-field' }, h('b', null, t('sv.goal')), request.goal ?? ''),
                  h('div', { className: 'pd-sv-field' }, h('b', null, t('sv.plan')), request.plan ?? ''),
                  h('div', { className: 'pd-sv-field' }, h('b', null, t('sv.scopes')), scopeText(request.scopes)),
                  h(
                    'div',
                    { className: 'pd-sv-meta' },
                    `${t('sv.issuedAt', { at: stamp(request.issued_at) })} · ${t('sv.pendingIndefinite')}`,
                  ),
                  h('div', { className: 'pd-sv-hint' }, t('sv.noExpiry')),
                  delivery !== null && delivery.type === 'approved'
                    ? h(
                        'div',
                        { className: 'pd-sv-meta' },
                        delivery.state === 'delivered' ? t('sv.delivered') : t('sv.pendingDelivery'),
                      )
                    : null,
                  h(
                    'div',
                    { className: 'pd-sv-row' },
                    h(
                      'button',
                      { type: 'button', className: 'pd-btn pd-btn-small pd-btn-primary', disabled: busy, onClick: () => void act(request, 'approve', '8h') },
                      t('sv.approve8h'),
                    ),
                    h(
                      'button',
                      { type: 'button', className: 'pd-btn pd-btn-small', disabled: busy, onClick: () => void act(request, 'approve', '24h') },
                      t('sv.approve24h'),
                    ),
                    h(
                      'button',
                      { type: 'button', className: 'pd-btn pd-btn-small pd-gate-btn-danger', disabled: busy, onClick: () => void act(request, 'deny') },
                      t('sv.deny'),
                    ),
                    h(
                      'button',
                      { type: 'button', className: 'pd-btn pd-btn-small', disabled: busy, onClick: () => void act(request, 'cancel') },
                      t('sv.cancel'),
                    ),
                  ),
                )
              }
              return h(
                'div',
                { className: 'pd-sv-item', key },
                h('div', { className: 'pd-sv-row' }, h('span', { className: 'pd-sv-item-title' }, t('sv.draftGate')), h('span', { className: 'pd-sv-item-title' }, request.title ?? '')),
                h('code', { className: 'pd-gate-id' }, request.id ?? ''),
                h('div', { className: 'pd-sv-field' }, gateCardRuleLabel(t, request)),
                h('div', { className: 'pd-sv-field' }, request.message ?? ''),
              )
            })
      const pendingCard = h(
        'section',
        { className: 'pd-sv-card' },
        h('div', { className: 'pd-sv-card-title' }, t('sv.pending')),
        h('div', { className: 'pd-sv-hint' }, t('sv.pendingHint')),
        requestList,
      )

      const [fields, setFields] = React.useState({ goal: '', paths: '', minutes: '60', steps: '30', failures: '3' })
      const record = data?.session_id === sessionId ? data.mandate : null
      const watching = record?.status === 'running' || record?.status === 'paused'
      React.useEffect(() => {
        if (!watching || busy || !window.document) return undefined
        return watchMandate(() => load(true), window.document, window)
      }, [watching, busy, load])
      const grant = gate?.active_grant
      const [nestedGrant, setNestedGrant] = React.useState(null)
      const eligible = data?.session_id === sessionId && project && gate?.installed && grant?.scopes?.includes('edit')
      const manage = async action => {
        if (!actionLock.acquire()) return
        setBusy(true)
        setNotice(null)
        try {
          const payload = action === 'start' ? mandateStart(sessionId, project.id, grant, fields, Date.now(), nestedGrant)
            : { action, session_id: sessionId, revision: record.revision }
          await apiPost('mandate', payload)
        } catch (failure) { setNotice(errorText(failure)) }
        finally { await load(); actionLock.release(); setBusy(false) }
      }
      const control = action => h('button', { key: action, type: 'button', className: 'pd-btn', disabled: busy || view.loading, onClick: () => manage(action) }, t('sv.m.' + action))
      const hostedCard = h(
        'section',
        { className: 'pd-sv-card' },
        h('div', { className: 'pd-sv-card-title' }, t('sv.hosted')),
        h('div', { className: 'pd-sv-hint' }, t('sv.m.hint')),
        record ? [
          h('strong', { key: 'status', role: 'status', 'aria-live': 'polite' }, t('sv.m.' + record.status)),
          h('div', { key: 'goal' }, record.goal),
          h('div', { key: 'paths' }, record.paths.join(', ')),
          record.nestedEdit ? h('div', { key: 'nested' }, t('sv.m.nested')) : null,
          h('div', { key: 'budget' }, `${stamp(record.until)} · ${t('sv.m.steps')} ${record.steps}/${record.maxSteps} · ${t('sv.m.failures')} ${record.failures}/${record.maxFailures}`),
          h('div', { key: 'files' }, t('sv.m.files'), ' ', record.files.join(', ') || '—'),
          record.status === 'running' ? control('pause') : record.status === 'paused' ? control('resume') : null,
          record.status === 'revoked' ? control('exit') : control('revoke'),
        ] : eligible ? [
          ...Object.keys(fields).map(key => h('label', { key, className: 'pd-sv-field' }, t('sv.m.' + key),
            h('input', { className: 'pd-input', type: ['goal', 'paths'].includes(key) ? 'text' : 'number', value: fields[key], disabled: busy,
              onChange: event => { const value = event.target.value; setFields(prev => ({ ...prev, [key]: value })) }, }))),
          grant.scopes.includes('shell') ? h('label', { key: 'nested' },
            h('input', { type: 'checkbox', checked: Boolean(nestedGrant && nestedGrant === grant.grantId), disabled: busy,
              onChange: event => setNestedGrant(event.target.checked ? grant.grantId : null) }), t('sv.m.nested')) : null,
          control('start'),
        ] : h('div', { className: 'pd-sv-hint' }, t('sv.m.need')),
      )

      const gatesCard =
        project === null
          ? null
          : h(
              'section',
              { className: 'pd-sv-card' },
              h('div', { className: 'pd-sv-card-title' }, t('sv.gate')),
              h('div', { className: 'pd-sv-hint' }, t('sv.gateHint')),
              h(GateCardsTab, {
                key: `session:${project.id}`,
                t,
                projectId: project.id,
                onChanged: () => {
                  void load()
                },
              }),
            )

      return h(
        'div',
        { className: 'pd-sv-root' },
        h('style', { dangerouslySetInnerHTML: { __html: `${CSS}\n${SESSION_CSS}` } }),
        h(
          'div',
          { className: 'pd-sv-inner' },
          h(
            'div',
            { className: 'pd-sv-head' },
            h('div', null, h('h2', { className: 'pd-sv-title' }, t('view.project')), h('div', { className: 'pd-sv-sub' }, t('sv.subtitle'))),
            h('button', { type: 'button', className: 'pd-btn', disabled: view.loading, onClick: () => void load() }, t('sv.refresh')),
          ),
          view.error !== null ? h('div', { className: 'pd-banner' }, h('strong', null, '!'), h('div', null, t('sv.loadFailed', { error: view.error }))) : null,
          notice !== null ? h('div', { className: 'pd-banner' }, h('strong', null, '!'), h('div', null, notice)) : null,
          data === null
            ? h('div', { className: 'pd-empty' }, t('sv.loading'))
            : [
                projectCard,
                h('div', { className: 'pd-sv-grid', key: 'status-grid' }, authCard, pendingCard),
                h('div', { key: 'hosted' }, hostedCard),
                gatesCard,
                h('div', { className: 'pd-sv-meta', key: 'updated' }, t('sv.updated', { at: stamp(data.generated_at) })),
              ],
        ),
      )
    }

    function Panel({ t }) {
      const [boot, setBoot] = React.useState({ loading: true, error: null, data: null })
      const [selectedId, setSelectedId] = React.useState(null)
      const [detailState, setDetail] = React.useState({ loading: false, error: null, data: null })
      const detail = detailForSelection(detailState, selectedId)
      const [tick, setTick] = React.useState(0)
      const [tab, setTab] = React.useState('project')
      const [creating, setCreating] = React.useState(false)
      const [editing, setEditing] = React.useState(false)
      const [version, setVersion] = React.useState(null)
      const [updating, setUpdating] = React.useState(false)
      // 项目列表的浏览方式：文件夹（按 root 父目录分组）/ 列表 / 最近
      const [projectView, setProjectView] = React.useState('folder')
      const [collapsedFolders, setCollapsedFolders] = React.useState({})
      // 项目栏可以收起来，把横向空间让给正文
      const [sideOpen, setSideOpen] = React.useState(true)
      const [stateSeq] = React.useState(() => createLatestSeq())
      const [versionLock] = React.useState(() => createActionLock())
      const [updateLock] = React.useState(() => createActionLock())

      const checkVersion = React.useCallback(async () => {
        if (!versionLock.acquire()) return
        try {
          // 冷启动时后端最多等 4 秒才回「还没算出来」。这里**不再无超时死等**：
          // 先照常问一次并立刻渲染（缓存命中就直接出数），只有当后端明说「还在算」
          // 才按 2 s / 4 s / 8 s 退避补问，最多三次。之后停手 —— 一直转圈比给出
          // 一个「暂时不知道」更糟。
          let attempt = 0
          for (;;) {
            let body
            try {
              body = await apiGet('version')
            } catch (failure) {
              setVersion({ local: null, remote: null, behind: null, summary: t('version.titleUnknown'), error: errorText(failure) })
              return
            }
            setVersion({ ...body, summary: body.summary ?? '' })
            const delay = nextPollDelay(attempt)
            if (!needsBackoff(body) || delay === null) return
            attempt += 1
            await new Promise((resolve) => window.setTimeout(resolve, delay))
          }
        } finally {
          versionLock.release()
        }
      }, [t])

      const applyUpdate = React.useCallback(async () => {
        if (!updateLock.acquire()) return
        setUpdating(true)
        try {
          const started = await apiPost('update', { confirm: true })
          const jobId = typeof started?.jobId === 'string' && started.jobId !== '' ? started.jobId : null
          if (jobId === null) {
            // 0.5.2 的同步路径：后端已经跑完了，没有任务号可等。
            setVersion({ local: null, remote: null, behind: null, summary: t('version.restart'), error: null })
            return
          }
          setVersion({ local: null, remote: null, behind: null, summary: t('version.updating'), error: null })
          // 任务号模式下最多问 MAX_POLLS 次；拿不到任务按失败处理（jobVerdict 的语义），
          // 绝不因为「查不到」就一直转圈。
          for (let attempt = 0; ; attempt += 1) {
            const delay = nextPollDelay(attempt)
            if (delay === null) {
              setVersion({ local: null, remote: null, behind: null, summary: t('version.updateTimeout'), error: null })
              return
            }
            await new Promise((resolve) => window.setTimeout(resolve, delay))
            let found = null
            try {
              const body = await apiGet('jobs', { limit: 20 })
              const jobs = Array.isArray(body?.jobs) ? body.jobs : []
              found = jobs.find((job) => job !== null && typeof job === 'object' && job.id === jobId) ?? null
            } catch {
              found = null
            }
            const verdict = jobVerdict(found)
            if (!verdict.done) continue
            if (verdict.failed) {
              const reason = typeof found?.error === 'string' && found.error !== '' ? found.error : t('version.updateFailedShort')
              setVersion({ local: null, remote: null, behind: null, summary: t('version.updateFailed', { error: reason }), error: reason })
            } else {
              setVersion({ local: null, remote: null, behind: null, summary: t('version.restart'), error: null })
            }
            return
          }
        } catch (failure) {
          setVersion({ local: null, remote: null, behind: null, summary: t('version.updateFailed', { error: errorText(failure) }), error: errorText(failure) })
        } finally {
          setUpdating(false)
          updateLock.release()
        }
      }, [t])


      React.useEffect(() => {
        void checkVersion()
      }, [checkVersion])

      const reloadState = React.useCallback(async () => {
        const seq = stateSeq.next()
        setBoot((current) => ({ ...current, loading: true, error: null }))
        try {
          const body = await apiGet('state')
          if (!stateSeq.isLatest(seq)) return
          setBoot({ loading: false, error: null, data: body })
          setSelectedId(current => selectionAfterRefresh(body.projects, current))
        } catch (failure) {
          if (stateSeq.isLatest(seq)) setBoot({ loading: false, error: t('error.load', { error: errorText(failure) }), data: null })
        }
      }, [t])

      React.useEffect(() => {
        void reloadState()
      }, [reloadState])

      React.useEffect(() => {
        if (selectedId === null) {
          setDetail({ projectId: selectedId, loading: false, error: null, data: null })
          return undefined
        }
        let cancelled = false
        setDetail((current) => ({ ...current, loading: true, error: null }))
        apiGet('project', { id: selectedId })
          .then((body) => {
            if (!cancelled) setDetail({ projectId: selectedId, loading: false, error: null, data: body })
          })
          .catch((failure) => {
            if (!cancelled) setDetail({ projectId: selectedId, loading: false, error: t('error.load', { error: errorText(failure) }), data: null })
          })
        return () => {
          cancelled = true
        }
      }, [selectedId, tick, t])

      const refresh = React.useCallback(() => {
        setTick((value) => value + 1)
        void reloadState()
      }, [reloadState])

      const projects = boot.data !== null ? boot.data.projects : []
      const current = projects.find((project) => project.id === selectedId) ?? null
      const data = detail.data
      const counts = current !== null ? current.counts : undefined

      /** 项目列表里的一行。三种看法共用，只是外面套的容器不同。 */
      const projectButton = (project) => {
        const totals = projectTotals(project)
        const claims = Array.isArray(project.claims) ? project.claims.length : 0
        const meta = [
          `${totals.docs} 文档`,
          project.counts.credential > 0 ? `${project.counts.credential} 凭证` : '',
          `${totals.notes} 留言`,
          `${totals.tools} 工具`,
          claims > 0 ? t('meta.claims', { n: claims }) : '',
        ]
          .filter((part) => part !== '')
          .join(' · ')
        return h(
          'button',
          {
            key: project.id,
            type: 'button',
            className: 'pd-proj',
            'data-active': project.id === selectedId ? 'true' : 'false',
            onClick: () => {
              setSelectedId(project.id)
              setEditing(false)
            },
          },
          h('span', { className: 'pd-proj-name' }, project.title),
          h('span', { className: 'pd-proj-meta' }, meta),
        )
      }

      const tabs = [
        ['docs', t('tab.docs'), current !== null ? current.counts.project + current.counts.collab : 0],
        [
          'tree',
          t('tab.tree'),
          current !== null ? current.counts.project + current.counts.collab + current.counts.credential : 0,
        ],
        ['human', t('tab.human'), current !== null ? current.counts.human : 0],
        ['agent', t('tab.agent'), current !== null ? current.counts.agent : 0],
        ['tools', t('tab.tools'), current !== null ? current.counts.tools : 0],
      ]
      if (current !== null && current.counts.credential > 0) {
        tabs.push(['credential', t('tab.credential'), current.counts.credential])
      }

      let content = null
      if (data !== null && current !== null) {
        if (tab === 'docs') {
          content = h(DocTab, {
            key: current.id,
            t,
            projectId: current.id,
            groups: [
              { kind: 'project', docs: data.docs.project ?? [] },
              { kind: 'collab', docs: data.docs.collab ?? [] },
            ],
            onChanged: refresh,
          })
        } else if (tab === 'tree') {
          const treeGroups = [
            { kind: 'project', docs: data.docs.project ?? [] },
            { kind: 'collab', docs: data.docs.collab ?? [] },
          ]
          if ((data.docs.credential ?? []).length > 0) {
            treeGroups.push({ kind: 'credential', docs: data.docs.credential ?? [] })
          }
          content = h(DocTreeTab, { key: `${current.id}:tree`, t, projectId: current.id, groups: treeGroups })
        } else if (tab === 'credential') {
          content = h(DocTab, {
            key: `${current.id}:credential`,
            t,
            projectId: current.id,
            groups: [{ kind: 'credential', docs: data.docs.credential ?? [] }],
            hint: t('credential.hint'),
            onChanged: refresh,
          })
        } else if (tab === 'human' || tab === 'agent') {
          content = h(BoardTab, {
            key: `${current.id}:${tab}`,
            t,
            projectId: current.id,
            board: tab,
            page: data.boards[tab],
            onChanged: async () => {
              refresh()
            },
          })
        } else {
          content = h(ToolsTab, { t, projectId: current.id, projects, onChanged: refresh })
        }
      }

      return h(
        'div',
        { className: 'pd-root' },
        h('style', { dangerouslySetInnerHTML: { __html: CSS } }),
        h(
          'div',
          { className: 'pd-head' },
          h(
            'div',
            { style: { minWidth: 0 } },
            h('h1', { className: 'pd-title' }, t('panel')),
            h('div', { className: 'pd-sub' }, t('panel.subtitle', { dir: boot.data !== null ? boot.data.storeDir : '' })),
          ),
          h(
            'div',
            { className: 'pd-head-actions' },
            h(
              'button',
              {
                type: 'button',
                className: 'pd-btn',
                title: t('projects.side.title'),
                onClick: () => setSideOpen(!sideOpen),
              },
              sideOpen ? t('projects.side.hide') : t('projects.side.show'),
            ),
            h(
              'button',
              {
                type: 'button',
                className: `pd-btn pd-version${version !== null && version.behind === true ? ' pd-version-new' : ''}`,
                title: version === null ? t('version.titleUnknown') : version.summary,
                onClick: () => {
                  void checkVersion()
                },
              },
              version === null ? t('version.unknown') : t('version.badge', { version: version.local ?? '?' }),
            ),
            // 构建号：排障用。看到它就能确认「窗口里跑的就是这一版代码」，
            // 不必再去猜缓存、rev 或是否重载过。
            h('span', { className: 'pd-build', title: t('version.build') }, `c-${CLIENT_BUILD}`),
            version !== null && version.behind === true
              ? h(
                  'button',
                  {
                    type: 'button',
                    className: 'pd-btn pd-btn-primary',
                    disabled: updating,
                    onClick: () => {
                      void applyUpdate()
                    },
                  },
                  updating ? t('version.updating') : t('version.update'),
                )
              : null,
            h('button', { type: 'button', className: 'pd-btn', onClick: refresh }, t('action.refresh')),
            h(
              'button',
              {
                type: 'button',
                className: 'pd-btn pd-btn-primary',
                onClick: () => {
                  setCreating((value) => !value)
                },
              },
              t('action.newProject'),
            ),
          ),
        ),
        boot.error !== null
          ? h(
              'div',
              { className: 'pd-scroll' },
              h('div', { className: 'pd-banner' }, h('strong', null, '!'), h('div', null, boot.error)),
            )
          : h(
              'div',
              { className: 'pd-body' },
              sideOpen
                ? h(
                    'aside',
                    { className: 'pd-side' },
                    h(
                      'div',
                      { className: 'pd-side-head' },
                      h('div', { className: 'pd-side-title' }, t('panel')),
                      h(
                        'div',
                        { className: 'pd-side-views' },
                        ...[
                          ['folder', t('projects.view.folder')],
                          ['list', t('projects.view.list')],
                          ['recent', t('projects.view.recent')],
                        ].map(([value, label]) =>
                          h(
                            'button',
                            {
                              key: value,
                              type: 'button',
                              className: 'pd-btn pd-btn-small',
                              'data-active': projectView === value ? 'true' : 'false',
                              onClick: () => setProjectView(value),
                            },
                            label,
                          ),
                        ),
                      ),
                    ),
                    projects.length === 0
                      ? h('div', { className: 'pd-note', style: { padding: '0 8px' } }, t('empty.projects'))
                      : null,
                    projectView === 'recent'
                      ? recentProjects(projects).map((project) => projectButton(project))
                      : projectView === 'list'
                        ? projects.map((project) => projectButton(project))
                        : (() => {
                            const tree = projectTree(projects)
                            const renderNodes = (nodes) =>
                              nodes.map((node) => {
                                const collapsed = collapsedFolders[node.path] === true
                                return h(
                                  'div',
                                  { key: node.path, className: 'pd-proj-group' },
                                  h(
                                    'button',
                                    {
                                      type: 'button',
                                      className: 'pd-proj-group-head',
                                      style: { paddingLeft: 6 + node.depth * 10 },
                                      onClick: () =>
                                        setCollapsedFolders({
                                          ...collapsedFolders,
                                          [node.path]: !collapsed,
                                        }),
                                    },
                                    h('span', { className: 'pd-proj-caret' }, collapsed ? '▸' : '▾'),
                                    h('span', { className: 'pd-proj-group-name' }, node.label),
                                    h('span', { className: 'pd-proj-count' }, `${node.count}`),
                                  ),
                                  collapsed
                                    ? null
                                    : [
                                        ...node.projects.map((project) => projectButton(project)),
                                        ...renderNodes(node.children),
                                      ],
                                )
                              })
                            const otherOpen = collapsedFolders['__other__'] !== true
                            return [
                              ...renderNodes(tree.children),
                              tree.loose.length === 0
                                ? null
                                : h(
                                    'div',
                                    { key: '__other__', className: 'pd-proj-group' },
                                    h(
                                      'button',
                                      {
                                        type: 'button',
                                        className: 'pd-proj-group-head',
                                        onClick: () =>
                                          setCollapsedFolders({
                                            ...collapsedFolders,
                                            __other__: otherOpen,
                                          }),
                                      },
                                      h('span', { className: 'pd-proj-caret' }, otherOpen ? '▾' : '▸'),
                                      h(
                                        'span',
                                        { className: 'pd-proj-group-name' },
                                        t('projects.folder.other'),
                                      ),
                                      h('span', { className: 'pd-proj-count' }, `${tree.loose.length}`),
                                    ),
                                    otherOpen ? tree.loose.map((project) => projectButton(project)) : null,
                                  ),
                            ]
                          })(),
                    creating
                      ? h(NewProjectForm, {
                          t,
                          onCreated: (project) => {
                            setCreating(false)
                            setSelectedId(project.id)
                            void reloadState()
                          },
                          onCancel: () => setCreating(false),
                        })
                      : null,
                    h('div', { className: 'pd-footer-hint' }, t('empty.projects.hint')),
                  )
                : null,
              h(
                'main',
                { className: 'pd-main' },
                boot.loading && boot.data === null
                  ? h('div', { className: 'pd-empty' }, t('panel.loading'))
                  : current === null
                    ? h(
                        'div',
                        { className: 'pd-empty' },
                        h('div', null, t('empty.projects')),
                        h('div', { className: 'pd-footer-hint' }, t('empty.projects.hint')),
                      )
                    : h(
                        'div',
                        { className: 'pd-project' },
                        h(
                          'div',
                          { className: 'pd-project-head' },
                          h('h2', { className: 'pd-project-title' }, current.title),
                          h(
                            'div',
                            { className: 'pd-project-lines' },
                            h('span', null, current.root ? `${current.root}` : ''),
                            h('span', null, current.summary !== '' ? current.summary : t('project.noSummary')),
                            h('span', { className: 'pd-note' }, h(CountsLine, { t, counts })),
                          ),
                          h(
                            'div',
                            { className: 'pd-project-actions' },
                            h(
                              'button',
                              { type: 'button', className: 'pd-btn pd-btn-small', onClick: () => setEditing((value) => !value) },
                              t('project.edit'),
                            ),
                          ),
                        ),
                        editing
                          ? h(
                              'div',
                              { style: { padding: '10px 20px 0' } },
                              h(ProjectEditor, {
                                t,
                                project: current,
                                onSaved: () => {
                                  setEditing(false)
                                  refresh()
                                },
                                onCancel: () => setEditing(false),
                              }),
                            )
                          : null,
                        data !== null && Array.isArray(data.claims) && data.claims.length > 0
                          ? h(
                              'div',
                              { style: { padding: '0 20px' } },
                              h(
                                'div',
                                { className: 'pd-banner pd-banner-warn pd-banner-slim' },
                                h('strong', null, '⚠'),
                                h(
                                  'div',
                                  null,
                                  h('div', null, t('claims.warning', { n: data.claims.length })),
                                  data.claims.map((claim) =>
                                    h(
                                      'div',
                                      { key: claim.id },
                                      `${claim.agent} → ${claim.scope} · ${t('claims.expires', { at: claim.expiresAt })}`,
                                    ),
                                  ),
                                ),
                              ),
                            )
                          : null,
                        h(
                          'div',
                          { className: 'pd-tabs' },
                          tabs.map(([value, label, count]) =>
                            h(
                              'button',
                              {
                                key: value,
                                type: 'button',
                                className: 'pd-tab',
                                'data-active': tab === value ? 'true' : 'false',
                                onClick: () => setTab(value),
                              },
                              label,
                              count === null ? null : h('span', { className: 'pd-tab-count' }, String(count ?? 0)),
                            ),
                          ),
                        ),
                        h(
                          'div',
                          { className: 'pd-content' },
                          detail.error !== null
                            ? h('div', { className: 'pd-scroll' }, h('div', { className: 'pd-banner' }, h('strong', null, '!'), h('div', null, detail.error)))
                            : detail.loading && data === null
                              ? h('div', { className: 'pd-empty' }, t('loading'))
                              : content,
                        ),
                      ),
              ),
            ),
      )
    }

    return {
      inject: ['slots', 'locale'],
      // 测试钩子：只给 Node 侧的组件测试用（见 test/test-doc-tree.mjs）。浏览器
      // 端不会有任何代码读这个字段，所以它不影响面板行为。
      __test: { watchMandate, mandateStart, selectionAfterRefresh, detailForSelection, Markdown, DocTreeTab, DocTab, GateCardsTab, SessionProjectView, gateCardFormOf, gateCardPayload, gateCardRuleLabel, GATE_CARD_CHECKS, projectFolder, projectFolderLabel, groupProjects, recentProjects, projectTotals, projectActivity, folderSegments, projectTree, nextPollDelay, pollsLeft, MAX_POLLS, needsBackoff, jobVerdict, apiGet, apiPost, createLatestSeq, createActionLock, inflightGetCount: () => inflightGets.size },
      apply(ctx) {
        const t = ctx.locale.bind(NS)
        ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'project-docs: dictionaries')
        // 上报构建号：失败绝不能影响面板加载（宿主可能还没升级到带 beacon 的版本）。
        try {
          const protocol = typeof location !== 'undefined' && typeof location.protocol === 'string' ? location.protocol : 'unknown'
          void apiPost('beacon', { build: CLIENT_BUILD, surface: protocol }).catch(() => {})
        } catch {
          /* 忽略：上报只是排障手段 */
        }
        ctx.effect(
          () =>
            ctx.slots.inject('sidebar.panellist', () =>
              ctx.slots.register(
                {
                  name: 'sidebar.panellist',
                  id: PANEL_ID,
                  order: 40,
                  locale: NS,
                  label: () => t('panel'),
                },
                Icon,
              ),
            ),
          'project-docs: sidebar entry',
        )
        ctx.effect(
          () =>
            ctx.slots.inject('main', () =>
              ctx.slots.register({ name: 'main', key: PANEL_ID, locale: NS }, Panel),
            ),
          'project-docs: main panel',
        )
        ctx.effect(installProgressChips, 'project-docs: progress chips')
        ctx.effect(
          () =>
            ctx.slots.inject('conversation.view', () =>
              ctx.slots.register(
                {
                  name: 'conversation.view',
                  id: 'project-docs-session',
                  order: 50,
                  locale: NS,
                  label: () => t('view.project'),
                  inject: (sessionId) => ({ sessionId }),
                },
                (props) => React.createElement(SessionProjectView, { ...props, key: props.sessionId }),
              ),
            ),
          'project-docs: session project view',
        )
      },
    }
  },
})
