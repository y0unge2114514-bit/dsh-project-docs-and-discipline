/**
 * 参数名纠错：把「字段名」本身告诉调用方。
 *
 * 实测一次真实浪费：`register_tool` 只回「一句话用途 不能为空」，于是调用方连续猜了
 * name+description → tool_name+description → tool_name+purpose → tool_name+summary →
 * tool_name+one_liner，四次调用才靠 grep 源码猜对。字段名是接口契约，报错就该说名字。
 */

/** 每个 action 的必填字段（与工具 parameters 保持一致）。 */
export const REQUIRED_FIELDS = {
  register_tool: ['tool_name', 'tool_summary', 'tool_command'],
  write_doc: ['doc_name'],
  append_doc: ['doc_name'],
  create_project: ['id', 'title', 'root'],
  claim_work: ['agent', 'scope'],
  verify_deliverable: ['target', 'summary', 'evidence'],
  post_message: ['text'],
}

/** 每个 action 的可选字段，一并列出，省掉第二轮试探。 */
export const OPTIONAL_FIELDS = {
  register_tool: ['project', 'tool_usage', 'tool_tags'],
  claim_work: ['claim_id', 'progress', 'next_step', 'ttl_minutes', 'note'],
  verify_deliverable: ['dimensions'],
  post_message: ['to', 'message_kind', 'author'],
}

function missingFields(action, input) {
  const required = REQUIRED_FIELDS[action] ?? []
  const source = input !== null && typeof input === 'object' ? input : {}
  return required.filter((field) => {
    const value = source[field]
    if (Array.isArray(value)) return value.length === 0
    return typeof value !== 'string' || value.trim() === ''
  })
}

/**
 * 缺字段时返回一句能直接照着改的话；字段齐全返回空串。
 * 空串而不是 undefined，是为了让调用方 `if (report !== '')` 这种写法不用判两遍。
 */
export function toolFieldReport(action, input) {
  const name = typeof action === 'string' ? action : ''
  const missing = missingFields(name, input)
  if (missing.length === 0) return ''
  const required = REQUIRED_FIELDS[name] ?? []
  const optional = OPTIONAL_FIELDS[name] ?? []
  const parts = [
    `${name} 缺少必填字段：${missing.join('、')}。`,
    `必填是 ${required.join(' / ')}。`,
  ]
  if (optional.length > 0) parts.push(`可选是 ${optional.join(' / ')}。`)
  parts.push('字段名要逐字照抄上面这份清单，不要换成同义词（name / summary / command / purpose 都不是字段名）。')
  return parts.join('')
}
