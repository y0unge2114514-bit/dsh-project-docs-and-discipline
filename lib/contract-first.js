/**
 * 契约先行（M7）：写 SQL / 调用接口之前，必须先自省真实 schema。
 *
 * 为什么需要它：`% 1______`、模板字符串里的反引号这类错误，编译器一秒就抓；
 * 但「`usage_records` 里根本没有 `workspace_id` 列」不是语法错误，编译器看不见，
 * 要等到 SQL 真正执行才报。弱模型就会改三次 SQL、重启三次去看结果——而
 * `PRAGMA table_info(usage_records)` 一条命令两秒就能拿到真值。
 *
 * 这里做的是最小可判定的版本：本会话里观测到过一次 schema 自省（PRAGMA /
 * DESCRIBE / SHOW COLUMNS ...），就把「表 → 真实列名」记进账本；此后写入语句
 * 里出现账本中没有的列，拒一次并回传账本里的真实列。账本里没有的表不拦——
 * 宁可漏，不可误伤。
 */

/** 能把「表结构」读出来的命令。<1> 是表名所在的捕获组。 */
const PROBE_PATTERNS = [
  // 显式 PRAGMA：`PRAGMA table_info(t)`
  { re: /PRAGMA\s+table_x?info\s*\(\s*([A-Za-z0-9_.]+)\s*\)/i, table: 1 },
  // 驱动层写法：`db.pragma('table_info(t)')` / `cursor.execute("table_info(t)")`
  { re: /table_x?info\s*\(\s*([A-Za-z0-9_.]+)\s*\)/i, table: 1 },
  { re: /DESCRIBE\s+(?:TABLE\s+)?([A-Za-z0-9_.]+)/i, table: 1 },
  { re: /SHOW\s+COLUMNS\s+FROM\s+([A-Za-z0-9_.]+)/i, table: 1 },
  { re: /SHOW\s+FULL\s+COLUMNS\s+FROM\s+([A-Za-z0-9_.]+)/i, table: 1 },
]

/** 写入型 SQL：INSERT [OR ...] INTO t (...) / REPLACE INTO t (...) */
const INSERT_SQL = /\b(?:INSERT\s+(?:OR\s+\w+\s+)?INTO|REPLACE\s+INTO)\s+([^\s(]+)\s*\(([^)]*)\)/gi
/** UPDATE t SET a = ..., b = ... [WHERE ...] */
const UPDATE_SQL = /\bUPDATE\s+([^\s(]+)\s+SET\s+([\s\S]*?)(?:\bWHERE\b|;|\n\s*\n|$)/gi

const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/

function initialState() {
  return { probed: false, tables: {} }
}

function cleanIdent(raw) {
  return String(raw ?? '')
    .trim()
    .split(/\s+/)[0]
    .replace(/["'`[\]]/g, '')
}

/**
 * 从 schema 自省的输出里抽列名。只认两种能可靠解析的形态：
 *  - 管道分隔（SQLite CLI `.mode list`）：`0|id|INTEGER|1||1`
 *  - JSON 数组：`[{"cid":0,"name":"id",...}]`
 * 解析不出来就返回空数组——空数组意味着「不记录」，于是也不会误拦。
 */
function parseColumnNames(text) {
  const raw = String(text ?? '')
  const trimmed = raw.trim()
  if (trimmed.startsWith('[')) {
    try {
      const rows = JSON.parse(trimmed)
      if (Array.isArray(rows)) {
        const names = []
        for (const row of rows) {
          if (row !== null && typeof row === 'object' && typeof row.name === 'string' && row.name !== '') {
            names.push(row.name)
          }
        }
        if (names.length > 0) return names
      }
    } catch {
      /* 不是合法 JSON，走管道解析 */
    }
  }
  const names = []
  for (const line of raw.split(/\r?\n/)) {
    const row = line.trim()
    if (row === '') continue
    if (/^cid\s*\|/i.test(row)) continue
    const pipes = row.split('|')
    if (pipes.length < 2) continue
    if (!/^\s*\d+\s*$/.test(pipes[0])) continue
    const candidate = pipes[1].trim()
    if (IDENT.test(candidate)) names.push(candidate)
  }
  return names
}

/**
 * 观测一条工具输出：如果这是一次 schema 自省，把表与列记进账本。
 * @returns 新状态（无变化时返回原对象，便于上层按引用比较）
 */
function observeProbe(state, { command, text } = {}) {
  const base = state !== null && typeof state === 'object' && state.tables !== undefined ? state : initialState()
  if (typeof command !== 'string' || command === '') return base
  for (const probe of PROBE_PATTERNS) {
    const match = probe.re.exec(command)
    if (match === null) continue
    const table = String(match[probe.table] ?? '').toLowerCase()
    if (table === '') continue
    const columns = parseColumnNames(text)
    if (columns.length === 0) continue
    return {
      probed: true,
      tables: { ...base.tables, [table]: columns },
    }
  }
  return base
}

function columnsFromList(list) {
  const out = []
  for (const piece of String(list ?? '').split(',')) {
    const name = cleanIdent(piece)
    if (name !== '' && IDENT.test(name)) out.push(name)
  }
  return out
}

/** 表名可能被反引号 / 双引号 / 方括号包着，统一剥掉再小写。 */
function cleanTable(raw) {
  return String(raw ?? '')
    .trim()
    .replace(/["'`[\]]/g, '')
    .toLowerCase()
}

/** 从一段可能含 SQL 的文本里抽出「表 → 准备写入的列」。 */
function sqlWrites(text) {
  const source = String(text ?? '')
  const out = []
  INSERT_SQL.lastIndex = 0
  let match
  while ((match = INSERT_SQL.exec(source)) !== null) {
    const columns = columnsFromList(match[2])
    if (columns.length > 0) out.push({ table: cleanTable(match[1]), columns })
  }
  UPDATE_SQL.lastIndex = 0
  while ((match = UPDATE_SQL.exec(source)) !== null) {
    const assignments = match[2]
    const columns = []
    for (const piece of assignments.split(',')) {
      const eq = piece.indexOf('=')
      if (eq < 0) continue
      const name = cleanIdent(piece.slice(0, eq))
      if (name !== '' && IDENT.test(name)) columns.push(name)
    }
    if (columns.length > 0) out.push({ table: cleanTable(match[1]), columns })
  }
  return out
}

/**
 * 判定一段文本（通常是一条 pwsh / bash 命令或一份写文件内容）里的写入语句是否
 * 引用了账本里没有的列。
 * @returns {{block: boolean, unknown: Array<{table: string, column: string}>}}
 */
function contractVerdict({ state, text } = {}) {
  if (state === null || typeof state !== 'object' || state.probed !== true) return { block: false, unknown: [] }
  const targets = sqlWrites(text)
  if (targets.length === 0) return { block: false, unknown: [] }
  const unknown = []
  for (const target of targets) {
    const known = state.tables[target.table]
    if (!Array.isArray(known) || known.length === 0) continue
    const lower = known.map((column) => column.toLowerCase())
    for (const column of target.columns) {
      if (!lower.includes(column.toLowerCase())) unknown.push({ table: target.table, column })
    }
  }
  return { block: unknown.length > 0, unknown }
}

function contractMessage(unknown, state) {
  const first = unknown[0]
  const known = first !== undefined && state !== null && state.tables !== undefined ? state.tables[first.table] : undefined
  const columnList = Array.isArray(known) && known.length > 0 ? known.join(', ') : '（没有记录）'
  const lines = [
    '**写入引用了 schema 账本里没有的列，先核对真实表结构再改。**',
    '',
  ]
  for (const item of unknown.slice(0, 6)) {
    lines.push('- `' + item.table + '.' + item.column + '` 不在账本里')
  }
  lines.push('')
  lines.push('本会话实测到 `' + first.table + '` 的列：' + columnList)
  lines.push('')
  lines.push(
    '这类错误编译器抓不到，只有真正执行 SQL 时才报。先跑一次 `PRAGMA table_info(' +
      first.table +
      ')`（或对应语言的 schema 自省），照真实列名改。',
  )
  return lines.join('\n')
}

function normalizeContractConfig(config) {
  const raw = config !== null && typeof config === 'object' ? config : {}
  return { enabled: raw.contractFirst !== false }
}

export {
  initialState,
  parseColumnNames,
  observeProbe,
  sqlWrites,
  contractVerdict,
  contractMessage,
  normalizeContractConfig,
}
