/**
 * 版本命名规则：CalVer + 同日 hotfix 序号。
 *
 * 规则本身是一条 L1 `rule` 事实，可以显示在 L3 状态卡里；同时发布脚本用
 * 同一个纯函数做硬校验，避免只靠提醒。时区固定为 Asia/Shanghai，与项目
 * 文档里的日期口径一致。
 */

export const NAMING_CARD_ID = 'release-version-naming'
export const NAMING_RULE_TEXT = '发布版本号必须遵循 CalVer：当天首版为 YY.MM.DD，同日后续版为 YY.MM.DD-hotfix.N（N 从 1 连续递增），日期按 Asia/Shanghai；HOST_BUILD 与 CLIENT_BUILD 必须同为 YYYYMMDD-(N+1)（首版 N=0，即 -1）。'
export const NAMING_FACT = Object.freeze({
  kind: 'rule',
  text: NAMING_RULE_TEXT,
  sourceRefs: Object.freeze(['m63038', 'm63143']),
})

const VERSION_RE = /^(\d{2})\.(\d{2})\.(\d{2})(?:-hotfix\.(\d+))?$/
const BUILD_RE = /^(\d{4})(\d{2})(\d{2})-(\d+)$/

/** 取 Asia/Shanghai 当天的 YY.MM.DD 与 YYYYMMDD。 */
export function todayInShanghai(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now)
  const map = Object.fromEntries(parts.map((part) => [part.type, part.value]))
  const yyyy = map.year
  const mm = map.month
  const dd = map.day
  return {
    yyyy,
    ymd: `${yyyy}${mm}${dd}`,
    version: `${yyyy.slice(-2)}.${mm}.${dd}`,
  }
}

export function parseCalVer(version) {
  const match = VERSION_RE.exec(String(version ?? '').trim())
  if (!match) return null
  const hotfix = match[4] === undefined ? null : Number(match[4])
  if (hotfix !== null && (!Number.isSafeInteger(hotfix) || hotfix < 1)) return null
  return {
    date: `${match[1]}.${match[2]}.${match[3]}`,
    hotfix,
    buildSeq: hotfix === null ? 1 : hotfix + 1,
  }
}

export function parseBuildCode(build) {
  const match = BUILD_RE.exec(String(build ?? '').trim())
  if (!match) return null
  const seq = Number(match[4])
  if (!Number.isSafeInteger(seq) || seq < 1) return null
  return { ymd: `${match[1]}${match[2]}${match[3]}`, seq }
}

function sameDayInfo(existingVersions, date) {
  const hotfixes = []
  let hasBase = false
  for (const raw of Array.isArray(existingVersions) ? existingVersions : []) {
    const parsed = parseCalVer(raw)
    if (!parsed || parsed.date !== date) continue
    if (parsed.hotfix === null) hasBase = true
    else hotfixes.push(parsed.hotfix)
  }
  hotfixes.sort((a, b) => a - b)
  return { hasBase, hotfixes }
}

/**
 * 计算当天下一版应该叫什么。已有版本必须带日期，不接受任意字符串。
 * @returns {{version:string, hotfix:number|null, buildSeq:number, errors:string[]}}
 */
export function expectedVersionForDay(existingVersions, date) {
  const { hasBase, hotfixes } = sameDayInfo(existingVersions, date)
  const errors = []
  if (hotfixes.length > 0 && !hasBase) errors.push('existing_hotfix_without_base')
  for (let i = 0; i < hotfixes.length; i += 1) {
    if (hotfixes[i] !== i + 1) {
      errors.push('existing_hotfix_gap')
      break
    }
  }
  if (!hasBase && hotfixes.length === 0) {
    return { version: date, hotfix: null, buildSeq: 1, errors }
  }
  const maxHotfix = hotfixes.length > 0 ? hotfixes[hotfixes.length - 1] : 0
  const hotfix = maxHotfix + 1
  return { version: `${date}-hotfix.${hotfix}`, hotfix, buildSeq: hotfix + 1, errors }
}

function pushBuildErrors(errors, label, raw, expected, today) {
  const parsed = parseBuildCode(raw)
  if (!parsed) {
    errors.push(`${label}_invalid`)
    return
  }
  if (parsed.ymd !== today.ymd) errors.push(`${label}_date_mismatch`)
  if (parsed.seq !== expected.buildSeq) errors.push(`${label}_sequence_mismatch`)
}

/**
 * 发布前硬校验：版本日期必须是上海今天、序号必须紧接同日已有版本，
 * 且 HOST_BUILD / CLIENT_BUILD 与包版本一致。
 */
export function validateVersionNaming({
  version,
  hostBuild,
  clientBuild,
  existingVersions = [],
  now = new Date(),
} = {}) {
  const today = todayInShanghai(now)
  const errors = []
  const parsed = parseCalVer(version)
  if (!parsed) errors.push('invalid_version_format')
  else if (parsed.date !== today.version) errors.push('version_date_not_today')

  const expected = expectedVersionForDay(existingVersions, today.version)
  errors.push(...expected.errors)
  if (parsed && parsed.date === today.version && String(version).trim() !== expected.version) {
    errors.push('version_sequence_mismatch')
  }
  pushBuildErrors(errors, 'host_build', hostBuild, expected, today)
  pushBuildErrors(errors, 'client_build', clientBuild, expected, today)

  return {
    ok: errors.length === 0,
    errors: [...new Set(errors)],
    today,
    expected,
    parsed,
  }
}

export function namingFailureMessage(result) {
  const lines = ['版本命名校验未通过：']
  const expected = result?.expected
  if (expected) {
    lines.push(`- 今天（Asia/Shanghai）应发布：${expected.version}；构建号应为 ${result.today?.ymd}-${expected.buildSeq}`)
  }
  const labels = {
    invalid_version_format: '版本号格式应为 YY.MM.DD 或 YY.MM.DD-hotfix.N',
    version_date_not_today: '版本号日期不是今天（按 Asia/Shanghai）',
    version_sequence_mismatch: '同日版本序号不连续或重复',
    existing_hotfix_without_base: '当天已有 hotfix 但缺少首版基础版本',
    existing_hotfix_gap: '当天已有 hotfix 序号存在断档',
    host_build_invalid: 'HOST_BUILD 格式应为 YYYYMMDD-N',
    client_build_invalid: 'CLIENT_BUILD 格式应为 YYYYMMDD-N',
    host_build_date_mismatch: 'HOST_BUILD 日期不是今天',
    client_build_date_mismatch: 'CLIENT_BUILD 日期不是今天',
    host_build_sequence_mismatch: 'HOST_BUILD 序号与版本不匹配',
    client_build_sequence_mismatch: 'CLIENT_BUILD 序号与版本不匹配',
  }
  for (const code of result?.errors ?? []) lines.push(`- ${code}：${labels[code] ?? code}`)
  lines.push(`- 规则事实：${NAMING_RULE_TEXT}`)
  return lines.join('\n')
}
