// 长命令门禁：纯逻辑，不依赖 Cordis / fs。
//
// 背景：DSH 的工具执行器每个 scope 只允许注册一个（dsh-tools 的 setExecutor 会抛
// "Only one tool executor may be registered in each scope"），原生执行器已经占位，
// 所以插件无法从外面计时并「自动」把慢工具切成后台任务。插件能做的只有两件事：
//   1) 在系统提示里要求长命令一律带后台参数；
//   2) 在工具调用发出前，对明显会跑很久的前台命令打回，逼调用方补参数后重发。
// 这里只实现第 2 件的判定逻辑，message 也放在这里，方便测试。

// 30 秒：超过这个时长就该转后台。pwsh / bash 的 timeoutMs 到点会把命令移入后台 job，
// 所以 timeoutMs 不超过它就等于已经托底。
export const AUTO_PROMOTE_TIMEOUT = 30000

import { execTextOf } from './exec-policy.js'

// 只有这几个工具自己和后台任务体系打通。
// fl_bash / run_code 是当前 Harness 的执行工具：它们同样会跑长命令，不能因为
// 参数叫 command/code 就绕过长命令纪律（旧实现只认 pwsh/bash/terminal）。
export const BACKGROUND_TOOLS = ['pwsh', 'bash', 'terminal', 'fl_bash', 'run_code']

// 内置的长命令模式：装依赖、构建、跑测试、克隆仓库、容器、批量复制、转码。
// 故意保持保守——宁可漏网，也不要天天误伤 `git status` 这种秒级命令。
export const LONG_COMMAND_PATTERNS = [
	/\b(?:npm|pnpm|yarn|bun)\s+(?:i|install|ci|add|build|run\s+(?:build|test|dev|start|serve))\b/i,
	/\b(?:cargo|go|dotnet|mvn|gradle|make)\s+(?:build|test|install|publish|run)\b/i,
	/\b(?:pytest|vitest|jest|playwright|cypress)\b/i,
	/\b(?:pip|pip3|uv|poetry)\s+(?:install|sync|add|lock)\b/i,
	/\bgit\s+(?:clone|fetch|pull|push)\b/i,
	/\b(?:docker|podman)\s+(?:build|pull|push|compose\s+up|run)\b/i,
	/\b(?:robocopy|xcopy|rsync|scp)\b/i,
	/\bffmpeg\b/i,
	/\b(?:remotion|electron-builder)\b/i,
]

function toPatterns(list) {
	if (!Array.isArray(list) || list.length === 0) return undefined
	return list.map((item) => (item instanceof RegExp ? item : new RegExp(String(item), 'i')))
}

/**
 * 配置归一：`longCommandGuard: false` 关闭门禁；`longCommandPatterns` 覆盖内置清单。
 */
export function normalizeLongCommandConfig(config) {
	const source = config !== null && typeof config === 'object' ? config : {}
	return {
		enabled: source.longCommandGuard !== false,
		patterns: toPatterns(source.longCommandPatterns),
	}
}

/**
 * 调用方是否已经自己托底：带了 run_in_background，或 timeoutMs 不超过 30 秒。
 * 数值字符串不算——那是参数写错，应当打回让它改对。
 */
export function alreadyDeferred(args) {
	if (args === null || typeof args !== 'object') return false
	if (args.run_in_background === true) return true
	const timeout = args.timeoutMs
	return typeof timeout === 'number' && Number.isFinite(timeout) && timeout > 0 && timeout <= AUTO_PROMOTE_TIMEOUT
}

/** 需要打回吗？（还没托底即需要） */
export function shouldDefer(args) {
	return !alreadyDeferred(args)
}

/**
 * 命中哪条长命令模式；不适用时返回 undefined。
 * @param {string} toolName
 * @param {object} args
 * @param {RegExp[]} [patterns]
 */
export function longCommandOf(toolName, args, patterns) {
	if (!BACKGROUND_TOOLS.includes(toolName)) return undefined
	if (args === null || typeof args !== 'object') return undefined
	const command = execTextOf(args).trim()
	if (command === '') return undefined
	for (const pattern of patterns || LONG_COMMAND_PATTERNS) {
		if (pattern.test(command)) return pattern
	}
	return undefined
}

/**
 * 打回时给调用方看的说明：说清为什么、以及两条可执行的退路。
 */
export function longCommandMessage(toolName, args, matched) {
	const command = execTextOf(args).trim()
	const short = command.length > 120 ? `${command.slice(0, 120)}…` : command
	const hint = matched instanceof RegExp ? String(matched) : '内置长命令清单'
	return [
		`长命令前台阻塞：这条 ${toolName} 调用预计会跑超过 30 秒（命中 ${hint}）。`,
		`命令：${short}`,
		'前台跑完之前我无法接你的新消息，所以先打回。请改成后台执行后重发：',
		'  1) `run_in_background: true` —— 立刻返回 job id，再用 job_output 取结果；',
		'  2) `timeoutMs: 30000` —— 到点自动移入后台 job，不会杀掉进程。',
		'两条纪律分工：超时纪律（timeoutMs 别设成分钟级）管**效率最优**，长命令纪律（本条）管**前台可用**。',
		'后台化之后不要「等它跑完」，去做别的步骤，最后回来 job_output 取结果。',
		'前台只留给确知几秒内结束的命令（git status、读文件、单文件测试）。确属秒级命令时，',
		'把 timeoutMs 设成 30000 或更小再发一次即可。',
		...(toolName === 'run_code'
			? ['`run_code` 没有后台参数：把长命令拆到 `pwsh`（带 `run_in_background: true`）里发，或缩小范围。']
			: toolName === 'fl_bash'
				? ['`fl_bash` 没有 run_in_background：设 `timeoutMs: 30000` 兜底，或改用 `pwsh` 后台执行。']
				: []),
	].join('\n')
}

/**
 * 从实测数据来的强制项：上一次同类命令在前台真跑了很久，下一次就不许再猜。
 *
 * 判据不是调用方声明的 timeout，而是上一次的实际耗时 —— 声明的值经常是缺省或不真实的，
 * 实测见过一条没声明超时的命令卡满 120 秒才被杀，提醒晚了一整轮。
 */
export function slowCallMessage(toolName, elapsedMs) {
	const seconds = Math.max(1, Math.round(Number(elapsedMs) / 1000))
	return [
		`实测耗时：上一条 ${toolName} 在前台跑了 ${seconds} 秒才回来，前台被占住的整段时间人类都无法插话。`,
		'这一次同类的命令必须带 `run_in_background: true`（立刻返回 job id，再用 job_output 取结果）；',
		'确知是秒级命令才留在前台，并带 `timeoutMs: 30000` 兜底。',
		'这条判据来自实测耗时而不是你自己声明的超时——声明值经常不真实。',
	].join('\n')
}
