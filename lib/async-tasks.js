// 后台任务总线：纯逻辑，不依赖 Cordis / fs。
//
// 背景：DSH 的一轮对话会卡在「工具调用返回」这个点上。任何在工具里 await 的网络
// 请求 / git 拉取 / 远端探针，都会把前台按住在那里。想不卡前台，只有一条路：
// 工具立刻返回，活干在 Promise 链里。
//
// 宿主 @deepseek-ai/dsh-jobs 正是这套东西的实现（dsh-jobs-local 的 start() 里
// 同步调用 spec.run(handle) 并立刻返回 job id，结果在 hooks.done 上异步落地），
// 而且宿主组合已通过 dsh-tool-jobs 在 global 层挂了 controller，所以插件能直接用。
//
// 但不能把身家性命押在宿主上：组合少装一个包、controller 没挂、并发到上限，
// 任一种都会让 start() 抛。这里的选择是**永远不抛**——宿主不行就退到进程内任务表，
// 并如实报 mode: 'local'。插件不该因为宿主缺一块就整片不能用。

export const LOCAL_LIMIT = 50

const ERROR_TAIL = 200
const HOST_RESULT_LIMIT = 4000

/** 后台任务配置。`asyncTasks: false` 可整体关掉（回到「什么都前台等」的旧行为）。 */
export function normalizeAsyncConfig(config) {
	const source = config && typeof config === 'object' ? config : {}
	return {
		enabled: source.asyncTasks !== false,
	}
}

function errorText(error) {
	const raw = error && error.message ? error.message : String(error)
	return String(raw).slice(0, ERROR_TAIL)
}

/** 毫秒 → 便于阅读的秒；回执里只留一位小数。 */
function seconds(ms) {
	const value = Number.isFinite(ms) && ms > 0 ? ms / 1000 : 0
	return `${value.toFixed(1)} s`
}

function shortId(kind, seed) {
  const hex = Math.abs(Math.trunc(seed)).toString(16).padStart(6, '0').slice(-6)
  return `${kind}-${hex}`
}

/** 宿主 JobOutcome.result 只接受 string；对象结果在宿主侧转成 JSON，内部仍保留原对象。 */
function hostResultText(result) {
	if (result === null || result === undefined) return undefined
	let text
	if (typeof result === 'string') {
		text = result
	} else {
		try {
			text = JSON.stringify(result)
		} catch {
			text = String(result)
		}
		if (text === undefined) text = String(result)
	}
	return String(text).slice(0, HOST_RESULT_LIMIT)
}

/**
 * 创建任务总线。
 *
 * @param hostJobs 宿主的 jobs 服务（`ctx.get('jobs')`），可为空。
 * @param limit   进程内保留的任务条数，默认 50。
 * @param now     时钟注入点，测试用。
 */
export function createTaskBus({ hostJobs = null, limit = LOCAL_LIMIT, now = Date.now } = {}) {
	const local = new Map()
	// 走宿主 jobs 成功的任务也留一份影子记录：bus.get/list 与 /api/jobs 要能看见，
	// 后台回执也要靠它。它不占 local 的名额，localSize 仍表示纯本地任务数。
	const trackedHost = new Map()
	let seed = 0

	function trimMap(map) {
		while (map.size > limit) {
			// Map 保持插入顺序，第一个就是最旧的
			const oldest = map.keys().next().value
			if (oldest === undefined) return
			map.delete(oldest)
		}
	}
	function trimLocal() { trimMap(local) }
	function trimHost() { trimMap(trackedHost) }

	function startLocal({ kind, label, run }) {
		seed += 1
		const id = shortId(kind, now() + seed)
		const record = {
			id,
			kind,
			label,
			mode: 'local',
			state: 'queued',
			startedAt: now(),
			finishedAt: null,
			ms: 0,
			result: null,
			error: null,
			log: [],
		}
		local.set(id, record)
		trimLocal()

		const append = (text) => {
			record.log.push(String(text).slice(0, ERROR_TAIL))
			if (record.log.length > 20) record.log.shift()
		}

		// 结算一次耗时；重复调用返回同一结果，避免两次 now() 给出不同 ms。
		const settle = () => {
			if (record.finishedAt === null) {
				record.finishedAt = now()
				record.ms = record.finishedAt - record.startedAt
			}
			return record.ms
		}

		// run 绝不能在同步段抛：宿主路径里 start() 会同步调用它，
		// 抛出去就把 start() 一起炸了，任务根本不会创建。
		// 耗时必须在两个分支里各自结算 —— 放在 finally 里会晚于返回值构造，
		// 外面拿到的 ms 永远是 0。
		const done = Promise.resolve()
			.then(() => {
				record.state = 'running'
				return run({ append })
			})
			.then(
				(result) => {
					record.state = 'done'
					record.result = result ?? null
					return {
						state: 'done',
						result: record.result,
						ms: settle(),
						log: record.log,
					}
				},
				(error) => {
					record.state = 'failed'
					record.error = errorText(error)
					return {
						state: 'failed',
						error: record.error,
						ms: settle(),
						log: record.log,
					}
				},
			)

		return { id, mode: 'local', done }
	}

	function start({ kind, label, run }) {
		const safeKind = String(kind || 'task')
		const safeLabel = String(label || safeKind)
		if (typeof run !== 'function') throw new TypeError('start 需要一个 run 函数')

		if (hostJobs && typeof hostJobs.start === 'function') {
			try {
				// 宿主契约：start() 同步调用 spec.run(handle) 后立刻返回 job id，
				// 结果在 hooks.done 上异步落地（JobOutcome，status 只能是
				// completed/failed/killed）。run 一定在 start 返回前被叫到；
				// 没被叫到说明宿主没照契约走，此时降级到进程内任务表。
				let settleHost = null
				const invoked = { value: false }
				let hostRecord = null
				let beginWork = null
				const settled = new Promise((resolve) => {
					settleHost = resolve
				})

				const hostId = hostJobs.start({
					kind: safeKind,
					label: safeLabel,
					run(handle) {
						invoked.value = true
						const startedAt = now()
						const log = []
						const record = {
							id: '',
							kind: safeKind,
							label: safeLabel,
							mode: 'host',
							state: 'queued',
							startedAt,
							finishedAt: null,
							ms: 0,
							result: null,
							error: null,
							log,
						}
						hostRecord = record
						let cancelled = false
						let finished = false
						let resolveHostDone = null
						const hostDone = new Promise((resolve) => {
							resolveHostDone = resolve
						})
						const append = (text) => {
							log.push(String(text).slice(0, ERROR_TAIL))
							if (log.length > 20) log.shift()
							if (handle && typeof handle.append === 'function') {
								try {
									handle.append(text)
								} catch {
									// 宿主日志通道坏了不该影响任务本身
								}
							}
						}
						const markFinished = () => {
							if (record.finishedAt !== null) return
							record.finishedAt = now()
							record.ms = Math.max(0, record.finishedAt - startedAt)
						}
						const cancel = (reason) => {
							if (cancelled || finished) return
							cancelled = true
							finished = true
							const why = String(reason ?? 'cancelled').slice(0, ERROR_TAIL) || 'cancelled'
							const detail = why === 'cancelled' ? 'cancelled' : `cancelled: ${why}`
							record.state = 'failed'
							record.error = errorText(detail)
							markFinished()
							settleHost({ state: 'failed', error: record.error, ms: record.ms, log })
							resolveHostDone({ status: 'killed', detail: record.error })
						}
						// 实际执行推迟到 start() 确认受理之后：若宿主没返回 id 或中途抛错，
						// 不会既启动宿主任务又降级本地重复执行同一个 run。
						beginWork = () => {
							void Promise.resolve()
								.then(() => {
									if (cancelled || finished) return null
									record.state = 'running'
									return run({ append })
								})
								.then((result) => {
									if (cancelled || finished) return
									finished = true
									record.state = 'done'
									record.result = result ?? null
									markFinished()
									settleHost({ state: 'done', result: record.result, ms: record.ms, log })
									const text = hostResultText(result)
									resolveHostDone(text === undefined ? { status: 'completed' } : { status: 'completed', result: text })
								}, (error) => {
									if (cancelled || finished) return
									finished = true
									record.state = 'failed'
									record.error = errorText(error)
									markFinished()
									settleHost({ state: 'failed', error: record.error, ms: record.ms, log })
									resolveHostDone({ status: 'failed', detail: record.error })
								})
						}
						return { done: hostDone, cancel }
					},
				})

				if (hostId && invoked.value) {
					if (hostRecord !== null) {
						hostRecord.id = String(hostId)
						trackedHost.set(hostRecord.id, hostRecord)
						trimHost()
					}
					if (typeof beginWork === 'function') beginWork()
					return { id: String(hostId), mode: 'host', done: settled }
				}
			} catch {
				// 任何失败都降级：JOB_CONTROLLER_UNAVAILABLE / JOB_LIMIT_REACHED /
				// 服务整体缺失……处理方式相同，不挑错误码。
			}
		}

		return startLocal({ kind: safeKind, label: safeLabel, run })
	}

	function get(id) {
		return local.get(String(id)) || trackedHost.get(String(id)) || null
	}

	function list(count = 20) {
		const rows = [...local.values(), ...trackedHost.values()].sort((a, b) => b.startedAt - a.startedAt)
		const size = Number.isFinite(count) && count >= 0 ? Math.trunc(count) : 20
		return rows.slice(0, size)
	}

	function diagnostics() {
		const available = Boolean(hostJobs && typeof hostJobs.start === 'function')
		return {
			host_jobs_available: available,
			preferred_mode: available ? 'host' : 'local',
			local_size: local.size,
			host_tracked: trackedHost.size,
			limit,
		}
	}

	return { start, get, list, localSize: () => local.size, diagnostics }
}

/**
 * 后台任务回执一行。只有已结束的任务才给回执 —— 没结束的报「还在跑」等于噪声。
 * 返回 null 表示这一轮没什么可报。
 */
export function taskLine(task) {
	if (!task || typeof task !== 'object') return null
	if (task.state === 'done') {
		return `后台任务回执：${task.label} 完成（${seconds(task.ms)}）`
	}
	if (task.state === 'failed') {
		return `后台任务回执：${task.label} 失败（${task.error || '原因未记录'}）`
	}
	return null
}

/** 单轮回执最多报几条：回执是提示，不是日志，多了就把正文挤没了。 */
export const RECEIPT_LIMIT = 3

/**
 * 收集这一轮该报的回执，并给出更新后的「已报过」名单。
 *
 * 为什么需要 seen：`/api/update` 转后台之后，「拉完了」这件事只有在完成的那一刻
 * 值得说一次。没有去重的话，之后每一轮系统提示都会重复报同一个已完成任务，把
 * 上下文预算烧在旧消息上，还让人以为又拉了一次。
 *
 * 关键细节：**只有真正报了的任务才进 seen**。还在跑的任务不进（否则它完成时会被
 * 永久忽略）；因为 limit 被截掉、这一轮没报的任务也不进（否则它永远等不到回执）。
 *
 * 纯函数：不改传入的 tasks / seen，返回新数组。
 */
export function collectReceipts({ tasks = null, seen = null, limit = RECEIPT_LIMIT } = {}) {
	const reported = new Set(Array.isArray(seen) ? seen.map((id) => String(id)) : [])
	const rows = Array.isArray(tasks) ? tasks : []
	const size = Number.isFinite(limit) && limit >= 0 ? Math.trunc(limit) : RECEIPT_LIMIT
	const lines = []
	let written = 0
	for (const task of rows) {
		if (task === null || typeof task !== 'object') continue
		const id = typeof task.id === 'string' && task.id !== '' ? task.id : null
		if (id === null || reported.has(id)) continue
		if (task.state !== 'done' && task.state !== 'failed') continue
		if (written >= size) break
		const line = taskLine(task)
		if (line === null) continue
		lines.push(line)
		reported.add(id)
		written += 1
	}
	return { lines, seen: [...reported] }
}
