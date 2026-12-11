// 版本查询服务：把「远端版本检查」从请求路径上摘下来。
//
// 真实事故：GET /api/version → versionInfo → GitHub API，实测 8348 ms。
// 4 秒那一次 fetch 失败后还会退到 curl 再等 8 秒，串行叠加。前端一进面板就调它，
// 于是整个面板转着圈等一个「有没有新版本」的边缘信息。
//
// 这里的原则很简单：**版本号不是关键路径**。
//   - 有缓存就直接给缓存；
//   - 缓存过期了先给旧值，刷新在后台跑（stale-while-revalidate）；
//   - 冷启动才等，且等多久由 coldTimeoutMs 说了算（用户裁定：最多 4 秒拿真实值）。
// 失败永远不抛给调用方 —— 版本检查失败不该让界面报错。

export const DEFAULT_TTL_MS = 5 * 60 * 1000
export const DEFAULT_COLD_TIMEOUT_MS = 4000

/** 版本服务配置。`versionTtlMs: 0` 可让每次读都刷新（退回 0.5.2 的即时性）。 */
export function normalizeVersionConfig(config) {
	const source = config && typeof config === 'object' ? config : {}
	const ttl = source.versionTtlMs
	const cold = source.versionColdTimeoutMs
	return {
		ttlMs: Number.isFinite(ttl) && ttl >= 0 ? Math.trunc(ttl) : DEFAULT_TTL_MS,
		coldTimeoutMs:
			Number.isFinite(cold) && cold >= 0 ? Math.trunc(cold) : DEFAULT_COLD_TIMEOUT_MS,
	}
}

function errorText(error) {
	const raw = error && error.message ? error.message : String(error)
	return String(raw).slice(0, 200)
}

/**
 * 创建版本服务。
 *
 * @param refresh 真正去查远端的函数，返回版本对象或抛错。
 * @param now     时钟注入点。
 * @param ttlMs   缓存有效期。
 * @param coldTimeoutMs 冷启动最多等多久。
 */
export function createVersionService({
	refresh,
	now = Date.now,
	ttlMs = DEFAULT_TTL_MS,
	coldTimeoutMs = DEFAULT_COLD_TIMEOUT_MS,
} = {}) {
	if (typeof refresh !== 'function') throw new TypeError('createVersionService 需要 refresh 函数')

	let value = null
	let fetchedAt = null
	let lastError = null
	let inFlight = null

	function age() {
		return fetchedAt === null ? Infinity : now() - fetchedAt
	}

	function isFresh() {
		return value !== null && age() < ttlMs
	}

	/** 踢起一次刷新。已在跑就复用同一个 Promise（单飞，避免并发把 GitHub 打穿）。 */
	function startRefresh() {
		if (inFlight) return inFlight
		inFlight = Promise.resolve()
			.then(() => refresh())
			.then(
				(result) => {
					value = result ?? null
					fetchedAt = now()
					lastError = null
					return result
				},
				(error) => {
					// 失败也更新 fetchedAt：否则每次读都会重试，失败时反而更慢。
					lastError = errorText(error)
					fetchedAt = now()
					return null
				},
			)
			.finally(() => {
				inFlight = null
			})
		return inFlight
	}

	/**
	 * 读版本。永不抛错，永不无限等待。
	 *
	 * @returns {{value: object|null, source: 'cache'|'stale'|'fresh'|'timeout'}}
	 */
	async function read() {
		if (isFresh()) return { value, source: 'cache' }

		if (value !== null) {
			// 有过值但过期了：给旧值，刷新在后台跑
			void startRefresh()
			return { value, source: 'stale' }
		}

		// 冷启动：等，但有上限
		const pending = startRefresh()
		if (coldTimeoutMs === 0) return { value: null, source: 'timeout' }

		// 注意：这里**不能** unref 这个定时器。unref 的本意是不拖住进程，
		// 但冷启动超时是「本来就要等的唯一理由」：unref 之后一旦没有别的句柄，
		// Node 会直接退出（测试里就变成 unsettled top-level await, exit 13）。
		// 等待上限只有 coldTimeoutMs，且每条路径都会 clearTimeout，不会外溢。
		let timer = null
		const timeout = new Promise((resolve) => {
			timer = setTimeout(() => resolve('timeout'), coldTimeoutMs)
		})

		const winner = await Promise.race([pending.then(() => 'done'), timeout])
		if (timer) clearTimeout(timer)

		if (winner === 'timeout') return { value: null, source: 'timeout' }
		return { value, source: value === null ? 'timeout' : 'fresh' }
	}

	/** 等当前刷新落地（测试与收尾用）。永不抛错。 */
	async function settle() {
		if (inFlight) await inFlight
	}

	/** 清缓存，下次读强制刷新。 */
	function invalidate() {
		value = null
		fetchedAt = null
	}

	/** 给状态端点看的只读快照。 */
	function snapshot() {
		return {
			value,
			ageMs: fetchedAt === null ? null : now() - fetchedAt,
			lastError,
			inFlight: inFlight ? 1 : 0,
		}
	}

	return {
		read,
		settle,
		invalidate,
		snapshot,
		inflight: () => (inFlight ? 1 : 0),
	}
}