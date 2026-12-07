// 模型指纹：让同一会话里的每个 agent 都能看见「这段上下文是谁生成的」。
//
// 设计要点（改之前先读）：
// 1. 指纹必须是 provider/model 的确定性哈希 —— 不含时间、pid、构建号。同一模型重复出现
//    必须给同一串，否则系统提示每轮都在变，前缀缓存会被白白冲掉。
// 2. 换轨提示只在「指纹变了」时给一次，写的是「哪些东西可以继承、哪些不能默认沿用」，
//    而不是「请重新审视一切」——后者会让新模型把已经验证过的客观结果也推翻重做。
// 3. 台账只在变更时追加一行 JSON，不逐轮注入上下文。

import { createHash } from 'node:crypto'

/** 把一次模型选择折成短指纹；缺 provider/model 时返回空串（不编造）。 */
export function fingerprintOf(selection) {
  const provider = typeof selection?.provider === 'string' ? selection.provider.trim() : ''
  const model = typeof selection?.model === 'string' ? selection.model.trim() : ''
  if (provider === '' || model === '') return ''
  const effort = typeof selection?.reasoningEffort === 'string' ? selection.reasoningEffort.trim() : ''
  const digest = createHash('sha256').update(`${provider}/${model}${effort === '' ? '' : `#${effort}`}`).digest('hex')
  return `mf-${digest.slice(0, 6)}`
}

/** 系统提示尾部的一行；模型名留给人类肉眼对照。 */
export function fingerprintLine(selection) {
  const fp = fingerprintOf(selection)
  if (fp === '') return ''
  const provider = String(selection.provider).trim()
  const model = String(selection.model).trim()
  const effort = typeof selection.reasoningEffort === 'string' ? selection.reasoningEffort.trim() : ''
  const label = effort === '' ? `${provider}/${model}` : `${provider}/${model} · ${effort}`
  return `模型指纹：${fp}（${label}）—— 同一会话里换模型就会换指纹；引用别人的结论时以指纹为准。`
}

/** 换轨提示：只在两侧都有指纹且不同时给一句话。 */
export function switchNote(previous, current) {
  const before = fingerprintOf(previous)
  const after = fingerprintOf(current)
  if (before === '' || after === '' || before === after) return ''
  return [
    `模型指纹变了：${before} → ${after}。`,
    '这一段之前的产物出自另一个模型。**客观事实可以继承**（文件路径、命令输出、测试通过与否、已发布的版本号），',
    '**主观判断不要默认沿用**（审美取向、风格偏好、取舍理由、审查结论）——',
    '它们可能只是上一个模型的偏好；继续沿用前先自己判断是否仍然成立，成立就说明理由，不成立就改。',
  ].join('')
}

/** 开关：默认开，`modelFingerprint: false` 关闭。 */
export function normalizeFingerprintConfig(config) {
  return { enabled: config?.modelFingerprint !== false }
}

/** 台账记录：一行一个 JSON，只在指纹变化时追加。 */
export function ledgerRecord(selection, at) {
  return {
    at: typeof at === 'string' ? at : new Date().toISOString(),
    fp: fingerprintOf(selection),
    provider: typeof selection?.provider === 'string' ? selection.provider.trim() : '',
    model: typeof selection?.model === 'string' ? selection.model.trim() : '',
    reasoningEffort: typeof selection?.reasoningEffort === 'string' ? selection.reasoningEffort.trim() : '',
  }
}
