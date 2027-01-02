// 重复读取去重：同一文件在「没有任何写操作」的情况下再读一次，返回的内容必然一样。
//
// 与编译器优先门禁的区别：
//   - 编译器优先：报错已经给了位置，别用眼睛找括号（针对语法错误场景）。
//   - 本条：内容没变，再读一遍拿不到新信息（针对「反复确认」场景，任何文件都适用）。
// 判据不是 mtime（工具不一定会返回它），而是「读过 → 中间没有任何写操作/命令」，
// 这比比对时间戳更硬：没写就是没变。

import { isMutatingExec } from './exec-policy.js'

export const MAX_REPEAT_BLOCKS = 5
export const READ_TOOLS = new Set(['read'])
/** 任何可能改变磁盘内容的动作：命中就把「内容没变」的前提作废。 */
export const MUTATING_TOOLS = new Set([
  'write',
  'edit',
  'multi_edit',
  'apply_patch',
  'pwsh',
  'bash',
  'terminal',
  'run_code',
])

/** 32 位 FNV-1a，够用来判断「这段文本和上次是不是同一份」。 */
export function hashText(text) {
  const source = typeof text === 'string' ? text : ''
  let hash = 0x811c9dc5
  for (let index = 0; index < source.length; index += 1) {
    hash ^= source.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash.toString(16).padStart(8, '0')
}

export function targetOf(args) {
  if (args === null || typeof args !== 'object') return ''
  const pick = (value) => (typeof value === 'string' ? value.trim() : '')
  return pick(args.file_path) || pick(args.path)
}

/**
 * 区间标识：同一文件的不同 offset/limit 是**不同的信息**。
 *
 * 实测踩过：agent 读完 1-200 行，再读 2900-2930 行，被「这个文件刚读过」挡回去——
 * 那是它要看的另一段，不是重复读。
 */
export function rangeOf(args) {
  if (args === null || typeof args !== 'object') return '0:0'
  const number = (value) => (Number.isFinite(Number(value)) && Number(value) > 0 ? Number(value) : 0)
  return `${number(args.offset)}:${number(args.limit)}`
}

function readKey(args) {
  const file = targetOf(args)
  if (file === '') return ''
  return `${file}#${rangeOf(args)}`
}

export function initialRepeatState() {
  return { seen: {}, blocks: 0 }
}

/** 观察一次工具结果：读记内容摘要，任何写动作清空「内容没变」的前提。 */
export function observeRepeatResult(state, input) {
  const source = input ?? {}
  const tool = typeof source.tool === 'string' ? source.tool : ''
  if (MUTATING_TOOLS.has(tool)) {
    // 写工具一律作废前提；执行类工具（pwsh / bash / terminal）跑过命令也算；
    // 但 run_code 只有代码里真有写操作时才作废——只读 run_code 不应清掉去重记录，
    // 否则「只读重读」只要包进 run_code 就绕过了本条。
    if (tool !== 'run_code' || isMutatingExec(tool, source.args)) return { seen: {}, blocks: state.blocks }
    return state
  }
  if (!READ_TOOLS.has(tool)) return state
  const key = readKey(source.args)
  if (key === '') return state
  const previous = state.seen[key]
  return {
    seen: {
      ...state.seen,
      [key]: { hash: hashText(source.text), reads: (previous?.reads ?? 0) + 1 },
    },
    blocks: state.blocks,
  }
}

export function normalizeRepeatConfig(config) {
  const source = config !== null && typeof config === 'object' ? config : {}
  const raw = source.repeatReadBlocks
  const maxBlocks = Number.isInteger(raw) && raw > 0 ? raw : MAX_REPEAT_BLOCKS
  return { enabled: source.repeatReadGuard !== false, maxBlocks }
}

export function repeatReadMessage(input) {
  const file = input?.file ?? '(未知文件)'
  const hash = input?.hash ?? '????????'
  const reads = input?.reads ?? 2
  const count = input?.count ?? 1
  const max = input?.max ?? MAX_REPEAT_BLOCKS
  return [
    `重复读取：这个文件刚读过（第 ${reads} 次），中间没有任何写操作，再读一次内容不会变。`,
    `文件：${file}（内容摘要 ${hash}）`,
    '想确认某个片段 → 用 grep 按关键词定位，别整篇重读；',
    '想确认文件有没有被改过 → 看 mtime，或跑一条命令（跑过命令就解除本条）。',
    `（第 ${count}/${max} 次拦截：预算用完会自动放行，但重复读不会带来新信息。）`,
  ].join('\n')
}

/** 该不该拦。返回 { block, message?, state }，state 里带更新后的预算计数。 */
export function decideRepeatRead(state, input) {
  const source = input ?? {}
  const config = source.config ?? normalizeRepeatConfig(undefined)
  if (!config.enabled) return { block: false, state }
  if (!READ_TOOLS.has(source.tool)) return { block: false, state }
  const file = targetOf(source.args)
  const key = readKey(source.args)
  if (file === '' || key === '') return { block: false, state }
  const seen = state.seen[key] ?? state.seen[file]
  if (seen === undefined) return { block: false, state }
  if (state.blocks >= config.maxBlocks) return { block: false, state }
  const next = { seen: state.seen, blocks: state.blocks + 1 }
  return {
    block: true,
    message: repeatReadMessage({
      file,
      hash: seen.hash,
      reads: seen.reads,
      count: next.blocks,
      max: config.maxBlocks,
    }),
    state: next,
  }
}
