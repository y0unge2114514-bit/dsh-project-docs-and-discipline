/**
 * 按二级标题拆分 Markdown 文档的纯逻辑。
 *
 * 用途：把误归档到同一个项目里的章节搬到它真正的项目文档里，原处只留一行指针。
 * 之所以单独抽成模块而不是塞进 CLI：拆分是不可逆的数据手术，切段、选段、替换这
 * 三步必须能被单元测试逐条钉住，尤其是「代码围栏里的 ## 不算标题」和「同一份文
 * 本跑两次结果不变」这两条 —— 前者决定会不会把别人的正文切走，后者决定重跑会不
 * 会把正文复制成两份。
 */

const HEADING = /^##\s+\S/
const FENCE = /^\s*(```|~~~)/
/**
 * 指针标题上的标记。指针是我们自己写下的「这节已经搬走了」，不是待搬的正文：
 * 如果不把它排除，重跑一次就会把指针再包一层（`已移出：已移出：…`），拆分工具
 * 就永远不幂等。
 */
const POINTER = /已移出|已迁移|已拆分/
/**
 * 指针正文里的标记。指针保留了原标题（否则读者不知道搬走的是哪一节），所以光看
 * 标题识别不出来 —— 必须同时看正文这一句，否则重跑会把指针本身再搬一次。
 */
const POINTER_BODY = /本节已移出到项目|本节已迁移到项目/

/**
 * 把正文切成「导言 + 若干二级标题段」。
 *
 * @param {string} text
 * @returns {{ preamble: string[], sections: Array<{heading: string, body: string, start: number, end: number}>, lines: string[] }}
 */
export function parseSections(text) {
  const lines = String(text ?? '').split('\n')
  const sections = []
  const preamble = []
  let current = null
  let fence = null

  lines.forEach((line, index) => {
    const fenceMatch = FENCE.exec(line)
    if (fenceMatch !== null) {
      if (fence === null) fence = fenceMatch[1]
      else if (fence === fenceMatch[1]) fence = null
      if (current !== null) current.bodyLines.push(line)
      return
    }

    if (fence === null && HEADING.test(line)) {
      if (current !== null) {
        current.end = index
        sections.push(finish(current))
      }
      current = { heading: line.replace(/\s+$/, ''), bodyLines: [], start: index, end: lines.length }
      return
    }

    if (current !== null) {
      current.bodyLines.push(line)
      return
    }

    // 导言：只留真正的正文段落，跳过大标题与空行，方便报告「这份文件开头写了什么」。
    const trimmed = line.trim()
    if (trimmed !== '' && !trimmed.startsWith('#')) preamble.push(trimmed)
  })

  if (current !== null) {
    current.end = lines.length
    sections.push(finish(current))
  }

  return { preamble, sections, lines }
}

function finish(section) {
  return {
    heading: section.heading,
    body: section.bodyLines.join('\n').replace(/^\n+/, '').replace(/\s+$/, ''),
    start: section.start,
    end: section.end,
  }
}

/**
 * 按标题正则选段，保持原文顺序。
 *
 * 只匹配标题、不匹配正文：正文里提到某个关键词不等于那一节属于那个项目，按正文去
 * 选会把整篇文件都切走。
 *
 * @param {Array<{heading: string}>} sections
 * @param {Array<RegExp>} patterns
 */
export function selectSections(sections, patterns) {
  const list = Array.isArray(sections) ? sections : []
  const matchers = (Array.isArray(patterns) ? patterns : [patterns]).filter((item) => item instanceof RegExp)
  if (matchers.length === 0) return []
  const isPointer = (section) => POINTER.test(section.heading) || POINTER_BODY.test(section.body)
  return list.filter((section) => !isPointer(section)).filter((section) => matchers.some((matcher) => matcher.test(section.heading)))
}

/** 把选中的段落还原成 markdown。 */
export function renderSections(picked) {
  const list = Array.isArray(picked) ? picked : []
  return list
    .map((section) => (section.body === '' ? section.heading : `${section.heading}\n\n${section.body}`))
    .join('\n\n')
}

/**
 * 原地把选中的段落替换成指针，其它字节一律不动。
 *
 * @param {string} text 原文
 * @param {ReturnType<typeof parseSections>} parsed parseSections(text) 的结果
 * @param {Array<{start: number, end: number}>} picked
 * @param {(section: object) => string} pointerFn 生成指针文本
 */
export function replaceWithPointers(text, parsed, picked, pointerFn) {
  const source = String(text ?? '')
  const lines = source.split('\n')
  const chosen = Array.isArray(picked) ? picked : []
  const byStart = new Map(chosen.map((section) => [section.start, section]))
  if (byStart.size === 0) return source

  const output = []
  let index = 0
  while (index < lines.length) {
    const section = byStart.get(index)
    if (section === undefined) {
      output.push(lines[index])
      index += 1
      continue
    }
    const pointer = String(pointerFn(section) ?? '').replace(/\s+$/, '')
    output.push(pointer)
    output.push('')
    index = section.end
  }

  let next = output.join('\n')
  if (source.endsWith('\n') && !next.endsWith('\n')) next += '\n'
  return next
}

/**
 * 把章节追加到目标文档，并写明来源。
 *
 * @param {string} targetText 目标文档原文
 * @param {Array<object>} sections 要并入的段落
 * @param {{from: string, doc: string, at?: string}} origin
 */
export function mergeSections(targetText, sections, origin) {
  const list = Array.isArray(sections) ? sections : []
  if (list.length === 0) return String(targetText ?? '')
  const from = String(origin?.from ?? '未知项目')
  const doc = String(origin?.doc ?? '未知文档')
  const when = String(origin?.at ?? new Date().toISOString().slice(0, 16).replace('T', ' '))
  const banner = `> 以下内容来自项目 ${from} 的 ${doc}（${when} 迁入）。原处只留指针，历史记录没有丢。`
  const body = renderSections(list)
  const head = String(targetText ?? '').replace(/\s+$/, '')
  if (head === '') return `${banner}\n\n${body}\n`
  return `${head}\n\n---\n\n${banner}\n\n${body}\n`
}

/** 统计搬走多少段、多少行、多少字。 */
export function summarize(picked) {
  const list = Array.isArray(picked) ? picked : []
  let lines = 0
  let chars = 0
  list.forEach((section) => {
    const text = section.body === '' ? section.heading : `${section.heading}\n${section.body}`
    lines += text.split('\n').length
    chars += text.length
  })
  return { sections: list.length, lines, chars }
}
