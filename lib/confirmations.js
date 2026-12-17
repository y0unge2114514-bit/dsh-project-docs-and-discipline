// 用户确认持久化（0.8.0 §4.4）。
//
// 为什么存在：plan gate 与 claim guard 都会在「用户其实已经看过方案并说继续」
// 之后再次打断。0.8.0 把这种确认落盘成一条有作用域、有过期时间的记录：
//   - 作用域是「项目」（scopeKey，可细化为路径），不同项目互不继承；
//   - 记录只来自用户消息事件（agent/pre-step 的 messages），不是 LLM 可调用的工具；
//   - 过期后回到 0.7.0 行为（重新提醒 / 重新询问）。
//
// 纯函数与读写分离：判定逻辑（isConfirmingText / hasPlanSummary）不碰磁盘，
// 落盘（recordConfirmation / hasConfirmation）集中在 storeDir/.confirmations.json。

import fs from 'node:fs'
import path from 'node:path'

const CONFIRMATION_FILE = '.confirmations.json'
const MAX_ENTRIES = 200
const DEFAULT_WINDOW_HOURS = 24
const MAX_TEXT_LENGTH = 500
const CLOCK_SKEW_MS = 60 * 1000

/** 归一化：去掉空白与标点、统一小写，只保留可比较的字符。 */
export function normalizeConfirmationText(text) {
  return String(text ?? '')
    .replace(/[\s\u3000]+/g, '')
    .replace(/[，。！？、；：,.!?;:~～"'“”‘’()（）[\]【】<>《》]/g, '')
    .toLowerCase()
}

// 短确认：整句归一化后等于其中之一，或包含其中之一。
const CONFIRM_EXACT = new Set([
  '继续',
  '可以',
  '确认',
  '同意',
  '好的',
  '行',
  '没问题',
  '开始吧',
  '动手吧',
  '按这个做',
  '照这个做',
  '就这么办',
  '就这么做',
  '就这样',
  '按这个来',
  '继续吧',
  '开始',
  'ok',
  'okay',
  'yes',
  'go',
  'proceed',
  'approved',
  'confirm',
  'lgtm',
])
const CONFIRM_PHRASES = [
  '继续吧',
  '继续执行',
  '继续做',
  '继续改',
  '开始吧',
  '开始做',
  '动手吧',
  '按这个做',
  '照这个做',
  '按这个来',
  '就这么办',
  '就这么做',
  '就这样',
  '没问题',
  '可以',
  'goahead',
]
// 否定/迟疑：出现即不算确认（「不要继续」「先等等」「算了」）。
const NEGATIVE = /(不|别|停|取消|等等|稍等|先不|算了|暂停|别急|等一下|但|不过)/

/**
 * 用户消息是不是一句「确认」。只认短句；长句里顺带一个「可以」不算。
 * 这是宽松的第一道筛，最终记录还要同时满足 hasPlanSummary。
 */
export function isConfirmingText(text) {
  const raw = String(text ?? '').trim()
  if (raw === '') return false
  // 40 个字符以内才可能是「确认」而不是一段新需求（按码点算，中文 1 字 1 个）。
  if ([...raw].length > 40) return false
  if (NEGATIVE.test(raw)) return false
  const normalized = normalizeConfirmationText(raw)
  if (normalized === '') return false
  if (CONFIRM_EXACT.has(normalized)) return true
  return CONFIRM_PHRASES.some((phrase) => normalized.includes(phrase))
}

// 方案摘要的粗标记：步骤 / 编号 / 先…再…。不追求语义理解，只排除「随口一说」。
const PLAN_MARKERS = /(步骤|方案|计划|先.{0,16}再|1[.、)）]|2[.、)）]|①|第一|第一步|流程|改动|修改|清单|然后)/

/**
 * 上一轮 agent 是否给出过一份「方案摘要」。没有摘要的「继续」不构成对任何方案的确认。
 */
export function hasPlanSummary(text) {
  const raw = String(text ?? '')
  if (raw.trim().length < 10) return false
  return PLAN_MARKERS.test(raw)
}

/** 项目作用域键：默认一个项目一个键；以后可细化成 `project/路径`。 */
export function scopeKeyForProject(projectId) {
  return String(projectId ?? '').trim()
}

/** 确认记录文件路径。 */
export function confirmationFile(storeDir) {
  return path.join(storeDir, CONFIRMATION_FILE)
}

/** 读全部记录；文件不存在或损坏时视为空（不抛错、不阻断门禁）。 */
export function readConfirmations(storeDir) {
  try {
    const file = confirmationFile(storeDir)
    if (!fs.existsSync(file)) return []
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (!Array.isArray(parsed)) return []
    return parsed.filter(
      (entry) =>
        entry !== null &&
        typeof entry === 'object' &&
        typeof entry.project === 'string' &&
        typeof entry.scopeKey === 'string' &&
        Number.isFinite(entry.at),
    )
  } catch {
    return []
  }
}

function writeConfirmations(storeDir, entries) {
  fs.mkdirSync(storeDir, { recursive: true })
  const file = confirmationFile(storeDir)
  const tmp = `${file}.${process.pid}.tmp`
  fs.writeFileSync(tmp, JSON.stringify(entries, null, 2), 'utf8')
  fs.renameSync(tmp, file)
}

/**
 * 记录一次用户确认。同 project + scopeKey 只保留最新一条（时间戳覆盖），
 * 全局按 LRU 截断到 MAX_ENTRIES 条。
 */
export function recordConfirmation({
  storeDir,
  project,
  scopeKey,
  text,
  at = Date.now(),
  windowHours = DEFAULT_WINDOW_HOURS,
} = {}) {
  const projectId = String(project ?? '').trim()
  const scope = String(scopeKey ?? '').trim()
  if (projectId === '' || scope === '') return undefined
  const entry = {
    project: projectId,
    scopeKey: scope,
    text: String(text ?? '').slice(0, MAX_TEXT_LENGTH),
    at: Number.isFinite(at) ? at : Date.now(),
    windowHours: Number.isFinite(windowHours) && windowHours > 0 ? windowHours : DEFAULT_WINDOW_HOURS,
  }
  const entries = readConfirmations(storeDir)
  const kept = entries.filter((item) => !(item.project === entry.project && item.scopeKey === entry.scopeKey))
  kept.push(entry)
  kept.sort((a, b) => a.at - b.at)
  writeConfirmations(storeDir, kept.slice(-MAX_ENTRIES))
  return entry
}

/**
 * 是否存在仍在有效期内的确认。now 可注入以便测试。
 */
export function hasConfirmation({
  storeDir,
  project,
  scopeKey,
  now = Date.now(),
  withinHours = DEFAULT_WINDOW_HOURS,
} = {}) {
  const projectId = String(project ?? '').trim()
  const scope = String(scopeKey ?? '').trim()
  if (projectId === '' || scope === '') return false
  const limit = (Number.isFinite(withinHours) && withinHours > 0 ? withinHours : DEFAULT_WINDOW_HOURS) * 3600 * 1000
  for (const entry of readConfirmations(storeDir)) {
    if (entry.project !== projectId || entry.scopeKey !== scope) continue
    if (entry.at > now + CLOCK_SKEW_MS) continue
    const windowMs = (Number.isFinite(entry.windowHours) && entry.windowHours > 0 ? entry.windowHours : DEFAULT_WINDOW_HOURS) * 3600 * 1000
    const effective = Math.min(limit, windowMs)
    if (now - entry.at <= effective) return true
  }
  return false
}

/** 最新一条确认（测试与提示文案用）。 */
export function latestConfirmation({ storeDir, project, scopeKey } = {}) {
  const projectId = String(project ?? '').trim()
  const scope = String(scopeKey ?? '').trim()
  if (projectId === '' || scope === '') return undefined
  const matches = readConfirmations(storeDir).filter(
    (entry) => entry.project === projectId && entry.scopeKey === scope,
  )
  if (matches.length === 0) return undefined
  return matches.reduce((newest, entry) => (entry.at > newest.at ? entry : newest))
}

export const CONFIRMATION_CONSTANTS = {
  CONFIRMATION_FILE,
  MAX_ENTRIES,
  DEFAULT_WINDOW_HOURS,
  MAX_TEXT_LENGTH,
}
