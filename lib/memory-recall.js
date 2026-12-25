/**
 * L4 主动召回：把 L1 账本查询包装成对 agent 友好的结果。
 *
 * 召回分两层：
 *  - 自动层：状态卡每轮推送最相关的少量有效事实（context-card.js）；
 *  - 按需层：本模块的 recall，按查询返回更完整列表与来源 refs。
 * 来源 refs 可能指向被压缩/被替换的旧消息；本模块只负责原样带出，
 * 由调用方用 decompress/search_context 或原始文件补读，不伪造原文。
 */
import { recallFacts } from './memory-ledger.js'

export const RECALL_DEFAULT_LIMIT = 8
export const RECALL_MAX_LIMIT = 50

function clampLimit(value) {
  const number = Number.isFinite(value) ? Math.floor(value) : RECALL_DEFAULT_LIMIT
  return Math.max(1, Math.min(RECALL_MAX_LIMIT, number))
}

export async function recallMemory(storeDir, projectId, options = {}) {
  const query = typeof options.query === 'string' ? options.query.trim() : ''
  const result = await recallFacts(storeDir, projectId, {
    query,
    kind: options.kind,
    limit: clampLimit(options.limit),
    includeSuperseded: options.includeSuperseded === true,
  })
  return {
    project: projectId,
    query,
    ...result,
    note:
      result.facts.length === 0
        ? '没有命中事实。若这是新结论，用 project_docs_write → remember 写入；不要凭记忆补造旧事实。'
        : 'facts 是 L1 账本中的事实，sourceRefs 指向原始来源；若 ref 已失效，用 decompress/search_context 或直接读文件，不要猜。',
  }
}

/** 召回后若存在旧消息 refs，给出可执行的补读提示（不自动读取，避免越权/长耗时）。 */
export function recallRefHints(facts) {
  const refs = []
  for (const fact of Array.isArray(facts) ? facts : []) {
    for (const ref of Array.isArray(fact?.sourceRefs) ? fact.sourceRefs : []) {
      if (typeof ref === 'string' && /^m\d{5}$/.test(ref) && !refs.includes(ref)) refs.push(ref)
    }
  }
  if (refs.length === 0) return ''
  return `有 ${refs.length} 个旧消息 refs（${refs.slice(0, 5).join(', ')}）：需要原文时先 decompress/搜索；ref 失效则回到文件/命令重新取证。`
}
