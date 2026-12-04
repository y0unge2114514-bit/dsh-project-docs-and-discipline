// 工具调用的度量账本：先看清「谁占大头、有多少是重复」，再决定优化哪一类。
//
// 为什么先度量：常见的「文件读取占 60%」是个平均值，这一台机器、这一批任务里未必成立。
// 把每次调用的工具名、目标、返回字节数记下来，成本只有几行对象操作，却能让后面的优化
// 有依据——否则就是凭印象改，改完也不知道有没有变好。

/** 空账本：calls / repeats 是全局计数，tools 是逐工具的明细。 */
export function initialMetrics() {
  return { calls: 0, repeats: 0, tools: {} }
}

/** 从调用参数里取一个稳定的人类可读目标，用于「同一目标被重复调用」的统计。 */
export function deriveTarget(tool, args) {
  if (args === null || typeof args !== 'object') return ''
  const pick = (value) => (typeof value === 'string' ? value.trim() : '')
  const direct = pick(args.file_path) || pick(args.path)
  if (direct !== '') return direct
  const pattern = pick(args.pattern)
  if (pattern !== '') return pattern
  const command = pick(args.command)
  if (command !== '') return command
  const project = pick(args.project)
  if (project !== '') return project
  return ''
}

function bucketFor(state, tool) {
  const current = state.tools[tool]
  if (current !== undefined) return current
  return { calls: 0, bytes: 0, repeats: 0, targets: {} }
}

/** 记一次调用。返回新对象，不原地改（方便在回调里安全地替换状态）。 */
export function noteCall(state, input) {
  const source = input ?? {}
  const tool = typeof source.tool === 'string' && source.tool !== '' ? source.tool : 'unknown'
  const bytes = Number.isFinite(source.bytes) && source.bytes > 0 ? Math.round(source.bytes) : 0
  const target = typeof source.target === 'string' ? source.target : ''
  const bucket = bucketFor(state, tool)
  const targets = { ...bucket.targets }
  if (target !== '') targets[target] = (targets[target] ?? 0) + 1
  return {
    calls: state.calls + 1,
    repeats: state.repeats,
    tools: {
      ...state.tools,
      [tool]: { calls: bucket.calls + 1, bytes: bucket.bytes + bytes, repeats: bucket.repeats, targets },
    },
  }
}

/** 记一次「判为重复」的调用（例如同一文件在无写操作期间被重读）。 */
export function noteRepeat(state, tool) {
  const name = typeof tool === 'string' && tool !== '' ? tool : 'unknown'
  const bucket = bucketFor(state, name)
  return {
    calls: state.calls,
    repeats: state.repeats + 1,
    tools: {
      ...state.tools,
      [name]: { calls: bucket.calls, bytes: bucket.bytes, repeats: bucket.repeats + 1, targets: bucket.targets },
    },
  }
}

function shareOf(part, total) {
  if (total <= 0) return 0
  return Math.round((part / total) * 100)
}

/** 汇总：按调用次数降序，给出占比，方便一眼看出该优化谁。 */
export function metricsSummary(state, options) {
  const limit = Number.isInteger(options?.limit) && options.limit > 0 ? options.limit : 6
  const calls = state?.calls ?? 0
  const repeats = state?.repeats ?? 0
  const tools = state?.tools ?? {}
  const rows = Object.entries(tools)
    .map(([tool, bucket]) => ({
      tool,
      calls: bucket.calls,
      bytes: bucket.bytes,
      repeats: bucket.repeats,
      share: shareOf(bucket.calls, calls),
    }))
    .sort((left, right) => right.calls - left.calls || left.tool.localeCompare(right.tool))
    .slice(0, limit)
  const totalBytes = Object.values(tools).reduce((sum, bucket) => sum + bucket.bytes, 0)
  // 分母用「真实执行的调用数」：重复调用在执行前就被拦下，不计入 calls，
  // 所以 repeats / calls 读起来就是「每 N 次真实调用里有多少次白读」。
  const repeatRate = calls === 0 ? 0 : Math.min(100, Math.round((repeats / calls) * 100))
  return {
    calls,
    repeats,
    repeatRate,
    totalBytes,
    rows,
  }
}

/** 一行摘要，放进 status 或系统提示，避免把整张表塞进上下文。 */
export function metricsLine(summary) {
  if (summary === null || typeof summary !== 'object' || summary.calls === 0) {
    return '工具调用统计：还没有工具调用记录。'
  }
  const head = summary.rows[0]
  const parts = [
    `工具调用统计：共 ${summary.calls} 次`,
    `重复 ${summary.repeats} 次（${summary.repeatRate}%）`,
    `返回 ${formatBytes(summary.totalBytes)}`,
  ]
  if (head !== undefined) parts.push(`最多的是 ${head.tool}（${head.calls} 次，占 ${head.share}%）`)
  return parts.join(' · ') + '。'
}

/** 字节数换成人能读的写法。 */
export function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}
