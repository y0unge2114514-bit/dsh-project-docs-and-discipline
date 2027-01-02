/**
 * P0 压缩观测：把 DSH 宿主的 compaction 事件记成只追加日志。
 *
 * 目的不是再做一个压缩器，而是让「谁在什么时候改了历史」可见：
 * 单压缩器约束（例如 compaction-basic 已禁用）一旦被别的路径打破，
 * 状态卡和诊断里能给出证据，而不是让模型自己猜为什么上下文丢了。
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import { jsonlSnapshot } from './jsonl-snapshot.js'

export const COMPACTION_LOG = '.memory-compaction.jsonl'
const MAX_FIELD = 2000

function safeJson(value, depth = 0) {
  if (depth > 3) return '[depth]'
  if (value === null || typeof value !== 'object') {
    if (typeof value === 'string') return value.length > MAX_FIELD ? `${value.slice(0, MAX_FIELD - 1)}…` : value
    return value
  }
  if (Array.isArray(value)) return value.slice(0, 40).map((item) => safeJson(item, depth + 1))
  const out = {}
  for (const key of Object.keys(value).slice(0, 60)) {
    if (/summary|content/i.test(key) && typeof value[key] === 'string') {
      out[key] = value[key].length > 500 ? `[text ${value[key].length} chars]` : value[key]
    } else {
      out[key] = safeJson(value[key], depth + 1)
    }
  }
  return out
}

export function compactionLogPath(storeDir) {
  return path.join(storeDir, COMPACTION_LOG)
}

/**
 * 把事件 payload 压成一条可检索记录。不同版本 payload 形状可能不同，
 * 这里只取稳定字段，同时保留一个小快照用于事后定位。
 */
export function compactionRecord(event, payload, meta = {}) {
  const source = payload !== null && typeof payload === 'object' ? payload : {}
  const result = source.result !== null && typeof source.result === 'object' ? source.result : source
  const shadowed = result.shadowedRange ?? source.shadowedRange
  const range =
    shadowed !== null && typeof shadowed === 'object'
      ? { startSeq: shadowed.startSeq, endSeq: shadowed.endSeq }
      : undefined
  return {
    at: new Date().toISOString(),
    event: typeof event === 'string' ? event : 'compaction',
    compactionId: result.compactionId ?? source.compactionId,
    sourceCommandId: result.sourceCommandId ?? source.sourceCommandId,
    startSeq: result.startSeq ?? source.startSeq,
    summarySeq: result.summarySeq ?? source.summarySeq,
    endSeq: result.endSeq ?? source.endSeq,
    shadowedRange: range,
    shadowedTokenCount: result.shadowedTokenCount ?? source.shadowedTokenCount,
    agentId: meta.agentId ?? source.agentId ?? source.agent?.id,
    projectId: meta.projectId,
    payload: safeJson(source),
  }
}

export async function appendCompactionEvent(storeDir, event, payload, meta = {}) {
  const record = compactionRecord(event, payload, meta)
  const file = compactionLogPath(storeDir)
  await fs.mkdir(path.dirname(file), { recursive: true })
  const handle = await fs.open(file, 'a')
  try {
    await handle.writeFile(`${JSON.stringify(record)}\n`, 'utf8')
    await handle.sync()
  } finally {
    await handle.close()
  }
  return record
}

export async function readCompactionEvents(storeDir) {
  let raw
  try {
    raw = await fs.readFile(compactionLogPath(storeDir), 'utf8')
  } catch (error) {
    if (error.code === 'ENOENT') return []
    throw error
  }
  const records = []
  for (const line of raw.split(/\r?\n/)) {
    const text = line.trim()
    if (text === '') continue
    try {
      const parsed = JSON.parse(text)
      if (parsed !== null && typeof parsed === 'object' && typeof parsed.event === 'string') records.push(parsed)
    } catch {
      // 坏行忽略。
    }
  }
  return records
}

function emptyCounts() {
  return { total: 0, starts: 0, ends: 0, lastAt: null, unexpectedEnds: 0 }
}

function countEvent(counts, record, expectedSources) {
  counts.total++
  counts.lastAt = record.at ?? null
  if (record.event === 'compaction/start') counts.starts++
  if (record.event === 'compaction/end') {
    counts.ends++
    if (record.sourceCommandId === undefined && !expectedSources.includes(record.source)) counts.unexpectedEnds++
  }
}

function withNote(counts) {
  return {
    ...counts,
    note:
      counts.unexpectedEnds === 0
        ? '未观察到来源不明的 compaction/end。'
        : `观察到 ${counts.unexpectedEnds} 次没有 sourceCommandId 的 compaction/end：可能是非预期压缩路径，需要核对 profile 的压缩器开关。`,
  }
}

const defaults = ['command-compact']
/**
 * 汇总压缩观测。`expectedSources` 之外的 compaction/end 可能意味着
 * 另一个压缩器在改写历史；这里只报告事实，不擅自阻止宿主。
 */
export function summarizeCompactionEvents(records, { expectedSources = defaults } = {}) {
  const counts = emptyCounts()
  if (Array.isArray(records)) for (const record of records) countEvent(counts, record, expectedSources)
  return withNote(counts)
}

// Status needs only counters, not a retained copy of every event payload.
const summarySnapshot = jsonlSnapshot(async handle => {
  const counts = emptyCounts()
  if (handle && (await handle.stat()).size > 0) {
    for await (const line of handle.readLines({ autoClose: false, crlfDelay: Infinity })) {
      let record
      try { record = JSON.parse(line) } catch { continue }
      if (typeof record?.event === 'string') countEvent(counts, record, defaults)
    }
  }
  return withNote(counts)
})

export function readCompactionSummary(storeDir) {
  return summarySnapshot(compactionLogPath(storeDir))
}
