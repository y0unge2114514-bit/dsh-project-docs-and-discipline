/**
 * L3 状态卡：每轮从 L1 有效事实里挑 1–2K 字符，推到系统提示尾部。
 *
 * 状态卡不是新的真相来源，只是索引；冲突时以当前文件/命令输出为准，
 * 由模型调用 remember(supersedes) 更新账本。
 */
import { createHash } from 'node:crypto'
import { rankFacts } from './memory-ledger.js'

const DEFAULT_MAX_CHARS = 1800
const DEFAULT_MAX_FACTS = 10
const MAX_FACT_CHARS = 280

function compact(text, max = MAX_FACT_CHARS) {
  const value = String(text ?? '').replace(/\s+/g, ' ').trim()
  return value.length <= max ? value : `${value.slice(0, max - 1)}…`
}

function hintText(hints) {
  if (Array.isArray(hints)) return hints.filter((item) => typeof item === 'string').join(' ')
  return typeof hints === 'string' ? hints : ''
}

/**
 * @param {{projectId:string, facts:Array, hints?:string|string[], maxChars?:number, maxFacts?:number}} input
 * @returns {string} 空字符串表示没有可展示的有效事实
 */
export function renderStateCard({ projectId, facts, hints = '', maxChars = DEFAULT_MAX_CHARS, maxFacts = DEFAULT_MAX_FACTS } = {}) {
  const active = (Array.isArray(facts) ? facts : []).filter((fact) => fact !== null && typeof fact === 'object' && fact.status !== 'superseded')
  if (active.length === 0) return ''
  const ranked = rankFacts(active, { query: hintText(hints), limit: maxFacts })
  const budget = Math.max(240, Math.min(4000, Number.isFinite(maxChars) ? Math.floor(maxChars) : DEFAULT_MAX_CHARS))
  const header = `【状态卡 · L3 项目记忆】项目 ${projectId}（有效事实 ${active.length} 条，以下是最相关的 ${ranked.length} 条）`
  const footer = '（状态卡可能过期：与当前文件/命令输出冲突时以新观察为准，并用 project_docs_write → remember 加一条 supersedes 更新。）'
  const lines = [header]
  let used = header.length + footer.length + 2
  for (const fact of ranked) {
    const refs = Array.isArray(fact.sourceRefs) && fact.sourceRefs.length > 0 ? ` [refs: ${fact.sourceRefs.slice(0, 3).join(', ')}]` : ''
    const line = `- [${fact.kind ?? 'fact'}] ${compact(fact.text)} (${fact.id})${refs}`
    if (used + line.length + 1 > budget && lines.length > 1) break
    lines.push(line)
    used += line.length + 1
  }
  if (lines.length === 1) return ''
  lines.push(footer)
  const text = lines.join('\n')
  return text.length <= budget ? text : `${text.slice(0, Math.max(0, budget - 1))}…`
}

/** 稳定摘要，用于注入回执（相同状态卡只记一次，避免日志膨胀）。 */
export function stateCardDigest(text) {
  return createHash('sha256').update(String(text ?? '')).digest('hex').slice(0, 12)
}

/**
 * 从会话消息里取最近一条用户文本，作为状态卡召回的软提示。
 * 不依赖消息结构的具体形状：只找 role === 'user' 且含 text/content 的项。
 */
export function lastUserHint(messages) {
  if (!Array.isArray(messages)) return ''
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i]
    if (message === null || typeof message !== 'object') continue
    const role = message.role ?? message.message?.role
    if (role !== 'user') continue
    const content = message.content ?? message.message?.content ?? message.text
    if (typeof content === 'string' && content.trim() !== '') return content.trim().slice(0, 500)
    if (Array.isArray(content)) {
      const text = content
        .map((part) => (typeof part === 'string' ? part : typeof part?.text === 'string' ? part.text : ''))
        .join(' ')
        .trim()
      if (text !== '') return text.slice(0, 500)
    }
  }
  return ''
}
