/**
 * 门禁卡片：把「反复踩到的坑」写成项目内可增删的规则卡片。
 *
 * 卡片不是新的真相来源，也不是一次性封锁所有遗忘；它让 agent 在撞坑后
 * 可以把教训固化成一条可执行的门禁，后续同类调用自动被拦，门禁数量随
 * 经验增长。卡片保存在 `projects/<id>/memory/gates.json`，与 L1 事实账本
 * 一样按项目隔离；这里只做纯文件与纯函数，方便单测。
 */
import fs from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { memoryDir } from './memory-ledger.js'
import { validateVersionNaming, namingFailureMessage, NAMING_RULE_TEXT } from './naming-policy.js'

export const GATE_CHECKS = ['command-regex', 'tool-regex', 'path-regex', 'text-regex', 'version-naming']
export const SHELL_TOOLS = ['pwsh', 'bash', 'shell', 'terminal_send', 'terminal']
const ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/
const MAX_PATTERN = 500
const MAX_MESSAGE = 600
const MAX_TITLE = 120

export function gatesFile(storeDir, projectId) {
  return path.join(memoryDir(storeDir, projectId), 'gates.json')
}

function cleanText(value, max) {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim()
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`
}

function normalizeFlags(raw) {
  const flags = typeof raw === 'string' ? raw.replace(/[^gimsuy]/g, '') : ''
  // 门禁只判断是否命中，g/y 会让 test() 带状态，统一去掉。
  return flags.replace(/[gy]/g, '')
}

export function normalizeGateCard(input = {}) {
  const id = String(input.id ?? input.gate_id ?? '').trim()
  if (!ID_RE.test(id)) throw new Error('门禁卡片 id 只能是小写字母、数字、_ 和 -，最长 64')
  const check = String(input.check ?? input.gate_check ?? '').trim()
  if (!GATE_CHECKS.includes(check)) throw new Error(`门禁卡片 check 必须是 ${GATE_CHECKS.join(' / ')}`)
  const title = cleanText(input.title ?? input.gate_title ?? id, MAX_TITLE) || id
  const message = cleanText(input.message ?? input.gate_message ?? `触发门禁卡片「${title}」`, MAX_MESSAGE)
  const pattern = input.pattern ?? input.gate_pattern ?? ''
  if (check !== 'version-naming') {
    if (typeof pattern !== 'string' || pattern.trim() === '') throw new Error(`门禁卡片 ${check} 需要非空 pattern`)
    if (pattern.length > MAX_PATTERN) throw new Error(`pattern 最长 ${MAX_PATTERN} 字符`)
    const flags = normalizeFlags(input.flags ?? input.gate_flags)
    try {
      new RegExp(pattern, flags)
    } catch (error) {
      throw new Error(`pattern 不是合法正则：${error instanceof Error ? error.message : String(error)}`, { cause: error })
    }
  }
  const sourceRefs = Array.isArray(input.sourceRefs ?? input.gate_source_refs)
    ? (input.sourceRefs ?? input.gate_source_refs).map((item) => String(item)).filter(Boolean).slice(0, 12)
    : []
  return {
    id,
    title,
    check,
    pattern: check === 'version-naming' ? '' : pattern,
    flags: check === 'version-naming' ? '' : normalizeFlags(input.flags ?? input.gate_flags),
    message,
    enabled: input.enabled === undefined ? (input.gate_enabled === undefined ? true : input.gate_enabled !== false) : input.enabled !== false,
    sourceRefs,
    updatedAt: new Date().toISOString(),
  }
}

export async function readGateCards(storeDir, projectId) {
  const file = gatesFile(storeDir, projectId)
  try {
    const raw = await fs.readFile(file, 'utf8')
    const parsed = JSON.parse(raw)
    const cards = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.cards) ? parsed.cards : []
    return { file, cards: cards.filter((card) => card !== null && typeof card === 'object' && typeof card.id === 'string'), error: null }
  } catch (error) {
    if (error?.code === 'ENOENT') return { file, cards: [], error: null }
    return { file, cards: [], error: error instanceof Error ? error.message : String(error) }
  }
}

export async function loadGateCards(storeDir, projectId) {
  return (await readGateCards(storeDir, projectId)).cards
}

/** 同步读取，供宿主同步 guard 使用；文件很小，读失败按空卡片处理。 */
export function readGateCardsSync(storeDir, projectId) {
  try {
    const parsed = JSON.parse(readFileSync(gatesFile(storeDir, projectId), 'utf8'))
    const cards = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.cards) ? parsed.cards : []
    return cards.filter((card) => card !== null && typeof card === 'object' && typeof card.id === 'string')
  } catch {
    return []
  }
}

async function writeGateCards(storeDir, projectId, cards) {
  const file = gatesFile(storeDir, projectId)
  await fs.mkdir(path.dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`
  await fs.writeFile(tmp, `${JSON.stringify({ version: 1, cards }, null, 2)}\n`, 'utf8')
  await fs.rename(tmp, file)
  return file
}

export async function saveGateCard(storeDir, projectId, input) {
  const card = normalizeGateCard(input)
  const { cards } = await readGateCards(storeDir, projectId)
  const index = cards.findIndex((item) => item.id === card.id)
  if (index >= 0) cards[index] = { ...cards[index], ...card, createdAt: cards[index].createdAt ?? card.updatedAt }
  else cards.push({ ...card, createdAt: card.updatedAt })
  await writeGateCards(storeDir, projectId, cards)
  return { card, created: index < 0, file: gatesFile(storeDir, projectId) }
}

/**
 * agent 只能新建「停用草案」：不能借同名 id 覆盖人类启用的卡片，更不能把草案
 * 直接打开。门禁卡的启停与删除只允许人类通过受鉴权的面板操作。
 */
export async function saveGateCardDraft(storeDir, projectId, input = {}) {
  const { cards } = await readGateCards(storeDir, projectId)
  const id = String(input.id ?? input.gate_id ?? '').trim()
  if (id !== '' && cards.some((card) => card.id === id)) {
    throw new Error(`门禁卡片「${id}」已存在；agent 只能新建停用草案，不能覆盖既有卡片。请让人类在项目文档面板的「门禁卡」页面修改、启用或删除。`)
  }
  const card = normalizeGateCard(input)
  if (cards.some((existing) => existing.id === card.id)) {
    throw new Error(`门禁卡片「${card.id}」已存在；agent 只能新建停用草案，不能覆盖既有卡片。请让人类在项目文档面板的「门禁卡」页面修改、启用或删除。`)
  }
  card.enabled = false
  cards.push({ ...card, createdAt: card.updatedAt })
  await writeGateCards(storeDir, projectId, cards)
  return { card, created: true, draft: true, file: gatesFile(storeDir, projectId) }
}

export async function removeGateCard(storeDir, projectId, id) {
  const value = String(id ?? '').trim()
  const { cards } = await readGateCards(storeDir, projectId)
  const next = cards.filter((card) => card.id !== value)
  if (next.length === cards.length) return { removed: false, file: gatesFile(storeDir, projectId) }
  await writeGateCards(storeDir, projectId, next)
  return { removed: true, file: gatesFile(storeDir, projectId) }
}

function regexFor(card) {
  if (card.check === 'version-naming') return null
  try {
    return new RegExp(card.pattern, normalizeFlags(card.flags))
  } catch {
    return null
  }
}

function collectPaths(value, out, depth = 0) {
  if (depth > 4 || value === null || typeof value !== 'object') return
  if (Array.isArray(value)) {
    for (const item of value) collectPaths(item, out, depth + 1)
    return
  }
  for (const [key, item] of Object.entries(value)) {
    if (['path', 'file_path', 'filePath', 'target', 'targets'].includes(key)) {
      if (typeof item === 'string') out.push(item)
      else if (Array.isArray(item)) for (const one of item) if (typeof one === 'string') out.push(one)
    } else if (item !== null && typeof item === 'object') collectPaths(item, out, depth + 1)
  }
}

export function gateContextFromTool(name, args = {}) {
  const tool = String(name ?? '')
  const command = typeof args?.command === 'string' ? args.command : typeof args?.cmd === 'string' ? args.cmd : ''
  const paths = []
  collectPaths(args, paths)
  let text
  try {
    text = `${tool} ${JSON.stringify(args ?? {})}`
  } catch {
    text = `${tool} ${String(args)}`
  }
  return { tool, command, paths, text }
}

/** 返回 null 表示放行；返回对象表示命中。 */
export function evaluateGateCard(card, context = {}) {
  if (!card || card.enabled === false) return null
  if (card.check === 'version-naming') {
    if (!context.naming) return null
    const result = validateVersionNaming(context.naming)
    if (result.ok) return null
    return { cardId: card.id, title: card.title, check: card.check, message: `${card.message}\n${namingFailureMessage(result)}` }
  }
  const regex = regexFor(card)
  if (!regex) return null
  let hit = false
  if (card.check === 'command-regex') {
    const command = String(context.command ?? '')
    hit = SHELL_TOOLS.includes(context.tool) && regex.test(command)
  } else if (card.check === 'tool-regex') {
    hit = regex.test(String(context.tool ?? ''))
  } else if (card.check === 'path-regex') {
    hit = (Array.isArray(context.paths) ? context.paths : []).some((item) => regex.test(String(item)))
  } else if (card.check === 'text-regex') {
    hit = regex.test(String(context.text ?? ''))
  }
  return hit ? { cardId: card.id, title: card.title, check: card.check, message: card.message } : null
}

export function evaluateGateCards(cards, context = {}) {
  const blocked = []
  let checked = 0
  for (const card of Array.isArray(cards) ? cards : []) {
    if (!card || card.enabled === false) continue
    checked += 1
    const hit = evaluateGateCard(card, context)
    if (hit) blocked.push(hit)
  }
  return { checked, blocked }
}

export function gateCardBlockMessage(blocked) {
  const lines = [
    '【nextAction】停止本次调用。门禁卡片只能由人类在项目文档面板的「门禁卡」页面停用、修改或删除；不要改 gates.json 或门禁源码。把卡片 id 与拦截原文告诉人类确认；等待期间改走不触发该门禁的做法。',
  ]
  for (const hit of Array.isArray(blocked) ? blocked : []) {
    lines.push(`【门禁卡片 · ${hit.cardId}】${hit.title}（${hit.check}）`)
    lines.push(hit.message)
  }
  return lines.join('\n')
}

/**
 * 门禁卡列表提示。空列表时不能让 agent 误以为可以自行添加“生效”卡片：
 * agent 只能提交停用草案，启用、修改或删除由人类在面板完成。
 */
export function gateCardsListNote(count) {
  return Number(count) === 0
    ? '这个项目还没有门禁卡片。agent 可以用 project_docs_write → save_gate_card 提交停用草案（不会拦截调用）；请让人类在项目文档面板的「门禁卡」页面检查并启用、修改或删除。'
    : '卡片按 id 保存；version-naming 在发布脚本里执行，其余在工具调用前拦截。'
}

/** 供发布脚本使用：只跑 version-naming 卡片，返回 {ok, blocked, message}。 */
export function evaluateVersionNamingCards(cards, naming) {
  const hits = []
  for (const card of Array.isArray(cards) ? cards : []) {
    if (!card || card.enabled === false || card.check !== 'version-naming') continue
    const hit = evaluateGateCard(card, { naming })
    if (hit) hits.push(hit)
  }
  return {
    ok: hits.length === 0,
    blocked: hits,
    message: hits.length === 0 ? '' : gateCardBlockMessage(hits),
  }
}

export { NAMING_RULE_TEXT }
