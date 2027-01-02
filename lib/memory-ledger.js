/**
 * L1 事实账本：按项目追加写 `memory/facts.jsonl`。
 *
 * 一条事实一旦写入就不可变；更新靠追加一条带 `supersedes` 的新事实。
 * 读取时计算有效状态，因此进程崩溃或并发追加都不会把旧记录改坏。
 * 这里不依赖 DSH 宿主，纯文件 + 纯函数，方便单测。
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { jsonlSnapshot } from './jsonl-snapshot.js'

export const FACT_KINDS = ['rule', 'constraint', 'preference', 'decision', 'fact', 'blocker', 'todo', 'artifact', 'state']
const KIND_PRIORITY = {
  rule: 9,
  constraint: 6,
  preference: 5,
  decision: 4,
  blocker: 4,
  todo: 3,
  artifact: 2,
  fact: 1,
  state: 0,
}
const MAX_TEXT = 2000
const DEFAULT_LIMIT = 8
const MAX_LIMIT = 50

function safeProjectId(raw) {
  const value = typeof raw === 'string' ? raw.trim() : ''
  if (!/^[\p{L}\p{N}_-]{1,40}$/u.test(value)) {
    throw new Error('项目 id 只能包含字母、数字、汉字、_ 和 -，最长 40')
  }
  return value
}

export function memoryDir(storeDir, projectId) {
  return path.join(storeDir, 'projects', safeProjectId(projectId), 'memory')
}

export function factsFile(storeDir, projectId) {
  return path.join(memoryDir(storeDir, projectId), 'facts.jsonl')
}

function normalizeRefs(raw) {
  if (!Array.isArray(raw)) return []
  const seen = new Set()
  const refs = []
  for (const item of raw) {
    if (typeof item !== 'string') continue
    const value = item.trim()
    if (value === '' || seen.has(value)) continue
    seen.add(value)
    refs.push(value.slice(0, 240))
  }
  return refs.slice(0, 12)
}

function normalizeKind(raw) {
  const value = typeof raw === 'string' ? raw.trim().toLowerCase() : ''
  return FACT_KINDS.includes(value) ? value : 'fact'
}

function makeId(text, createdAt) {
  const digest = createHash('sha256').update(`${createdAt}\0${text}`).digest('hex').slice(0, 6)
  return `mem-${Date.now().toString(36)}-${digest}`
}

const factSnapshot = jsonlSnapshot(async handle => {
  const raw = handle ? await handle.readFile('utf8') : ''
  const records = []
  for (const line of raw.split(/\r?\n/)) {
    const text = line.trim()
    if (text === '') continue
    try {
      const parsed = JSON.parse(text)
      if (parsed !== null && typeof parsed === 'object' && typeof parsed.id === 'string' && typeof parsed.text === 'string') {
        records.push(parsed)
      }
    } catch {
      // 半行/损坏行忽略；下一次 remember 仍会追加到文件末尾。
    }
  }
  return records
}, { maxFiles: 8, maxBytes: 2 * 1024 * 1024 })

/** 读取原始记录；坏行跳过，不因一行损坏让整个账本失效。 */
export async function readFactRecords(storeDir, projectId) {
  return factSnapshot(factsFile(storeDir, projectId))
}

/** 依据 supersedes 链计算有效状态：被任何记录引用的旧事实都是 superseded。 */
export function applySupersedes(records) {
  const supersededBy = new Map()
  for (const record of records) {
    if (typeof record.supersedes === 'string' && record.supersedes !== '') {
      supersededBy.set(record.supersedes, record.id)
    }
  }
  return records.map((record) => ({
    ...record,
    status: supersededBy.has(record.id) ? 'superseded' : 'active',
    supersededBy: supersededBy.get(record.id) ?? null,
  }))
}

export async function readFacts(storeDir, projectId) {
  return applySupersedes(await readFactRecords(storeDir, projectId))
}

/**
 * 追加一条事实。`supersedes` 指向同一项目内已存在的事实 id。
 * 完全相同的 active 事实不会重复追加（防止同一结论刷屏）。
 */
export async function rememberFact(storeDir, projectId, input = {}) {
  const id = safeProjectId(projectId)
  const text = typeof input.text === 'string' ? input.text.trim() : ''
  if (text === '') throw new Error('记住事实需要非空 text')
  if (text.length > MAX_TEXT) throw new Error(`text 最长 ${MAX_TEXT} 字符`)
  const kind = normalizeKind(input.kind)
  const records = await readFacts(storeDir, id)
  const supersedes = typeof input.supersedes === 'string' && input.supersedes.trim() !== '' ? input.supersedes.trim() : undefined
  if (supersedes !== undefined && !records.some((record) => record.id === supersedes)) {
    throw new Error(`找不到要取代的事实 ${supersedes}`)
  }
  const active = records.filter((record) => record.status === 'active')
  const duplicate = active.find((record) => record.kind === kind && record.text === text)
  if (duplicate !== undefined && supersedes === undefined) {
    return { created: false, fact: duplicate, reason: 'duplicate' }
  }
  const createdAt = new Date().toISOString()
  const fact = {
    id: makeId(text, createdAt),
    kind,
    text,
    sourceRefs: normalizeRefs(input.sourceRefs),
    createdAt,
    status: 'active',
    ...(supersedes === undefined ? {} : { supersedes }),
  }
  const file = factsFile(storeDir, id)
  await fs.mkdir(path.dirname(file), { recursive: true })
  const handle = await fs.open(file, 'a')
  try {
    await handle.writeFile(`${JSON.stringify(fact)}\n`, 'utf8')
    await handle.sync()
  } finally {
    await handle.close()
  }
  const supersededFact = supersedes === undefined ? undefined : records.find((record) => record.id === supersedes)
  return { created: true, fact, ...(supersededFact === undefined ? {} : { supersededFact }) }
}

function tokenize(query) {
  const value = typeof query === 'string' ? query.toLowerCase().trim() : ''
  if (value === '') return []
  const pieces = value.split(/[\s,，。.;；:：、/\\|()（）[\]{}"'“”‘’!?！？]+/u).filter((piece) => piece !== '')
  const tokens = new Set(pieces)
  for (const piece of pieces) {
    if (/^[\u3400-\u9fff]+$/u.test(piece) && piece.length > 2) {
      for (let i = 0; i < piece.length - 1; i += 1) tokens.add(piece.slice(i, i + 2))
    }
  }
  return [...tokens]
}

/** 召回排序：查询命中优先，其次事实类型优先级与新鲜度。 */
export function rankFacts(facts, { query = '', limit = DEFAULT_LIMIT, requireMatch = false } = {}) {
  const tokens = tokenize(query)
  const phrase = typeof query === 'string' ? query.toLowerCase().trim() : ''
  const scored = facts.map((fact, index) => {
    const text = String(fact.text ?? '').toLowerCase()
    let score = KIND_PRIORITY[fact.kind] ?? 1
    const phraseHit = phrase !== '' && text.includes(phrase)
    if (phraseHit) score += 10
    let tokenHit = false
    for (const token of tokens) {
      if (text.includes(token)) {
        score += 3
        tokenHit = true
      }
    }
    const time = Date.parse(fact.createdAt ?? '') || 0
    return { fact, score, time, index, matched: phraseHit || tokenHit }
  })
  const pool = requireMatch ? scored.filter((item) => item.matched) : scored
  pool.sort((a, b) => b.score - a.score || b.time - a.time || a.index - b.index)
  const max = Math.max(1, Math.min(MAX_LIMIT, Number.isFinite(limit) ? Math.floor(limit) : DEFAULT_LIMIT))
  return pool.slice(0, max).map(({ fact, score }) => ({ ...fact, score }))
}

export async function recallFacts(storeDir, projectId, options = {}) {
  const id = safeProjectId(projectId)
  const records = await readFacts(storeDir, id)
  const includeSuperseded = options.includeSuperseded === true
  const pool = includeSuperseded ? records : records.filter((record) => record.status === 'active')
  const kind = typeof options.kind === 'string' ? options.kind.trim().toLowerCase() : ''
  const filtered = kind === '' ? pool : pool.filter((record) => record.kind === kind)
  const query = typeof options.query === 'string' ? options.query.trim() : ''
  return {
    facts: rankFacts(filtered, { query, limit: options.limit, requireMatch: query !== '' }),
    total: records.length,
    active: records.filter((record) => record.status === 'active').length,
    superseded: records.filter((record) => record.status === 'superseded').length,
  }
}

export async function memorySummary(storeDir, projectId) {
  const id = safeProjectId(projectId)
  const records = await readFacts(storeDir, id)
  const kinds = {}
  for (const record of records) {
    if (record.status !== 'active') continue
    kinds[record.kind] = (kinds[record.kind] ?? 0) + 1
  }
  return {
    project: id,
    file: factsFile(storeDir, id),
    total: records.length,
    active: records.filter((record) => record.status === 'active').length,
    superseded: records.filter((record) => record.status === 'superseded').length,
    kinds,
  }
}

export const MEMORY_LIMITS = { MAX_TEXT, DEFAULT_LIMIT, MAX_LIMIT }
