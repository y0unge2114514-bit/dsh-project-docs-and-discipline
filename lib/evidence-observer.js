/**
 * 机器取证（M3）：把「贴一段看起来像证据的文字」换成「插件自己去观测」。
 *
 * 现有 `verify_deliverable` 只校验证据文字的**形状**——有没有状态行、有没有
 * 文件大小、有没有 md5 对照。它明确声明过「登记不等于成立」，但实践中模型会
 * 贴一条真实的 401、一条 `ls -l` 就登记成「已验证」，而插件毫无办法，因为它
 * 从不去看那些东西是否真的存在。
 *
 * 这里补上观测侧：调用方声明 `checks`，插件自己 `stat` 文件、算 md5、发请求，
 * 把**观测到的**状态行/字节数/哈希写进记录。每个声明的维度必须有至少一条
 * 通过的观测，否则拒绝——失败可以如实报告（观测到 401 就是 401），但失败
 * 不能再被登记成「已验证」。
 *
 * @module @local/dsh-project-docs/evidence-observer
 */

import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import http from 'node:http'
import https from 'node:https'

/** 证据维度。render 是 0.8.0 新增：成片 / 预览图 / 抽帧确实存在。 */
export const DIMENSIONS = ['request', 'file', 'env', 'render']

/** 观测的默认超时（毫秒）。 */
export const OBSERVE_TIMEOUT_MS = 10000

/** 同时进行的观测数上限：check 通常 2–6 条，上限只为挡住「一次声明二十条」的极端情况。 */
export const CHECK_CONCURRENCY = 6

/**
 * 校验并规范化调用方给的 `checks`。
 *
 * @param {unknown} input
 * @returns {{ checks: Array<object>, errors: string[] }}
 */
export function normalizeChecks(input) {
  const raw = Array.isArray(input) ? input : []
  const checks = []
  const errors = []
  raw.forEach((item, index) => {
    const entry = item !== null && typeof item === 'object' ? item : {}
    const kind = typeof entry.kind === 'string' ? entry.kind.trim() : ''
    const dimension = typeof entry.dimension === 'string' ? entry.dimension.trim() : ''
    if (dimension !== '' && !DIMENSIONS.includes(dimension)) {
      errors.push(`checks[${index}].dimension 只能是 ${DIMENSIONS.join(' / ')}（收到 ${dimension}）`)
      return
    }
    if (kind === 'file' || kind === 'same') {
      const first = typeof entry.path === 'string' ? entry.path.trim() : ''
      if (first === '') {
        errors.push(`checks[${index}]（${kind}）缺少 path`)
        return
      }
      if (kind === 'same') {
        const second = typeof entry.path_b === 'string' ? entry.path_b.trim() : ''
        if (second === '') {
          errors.push(`checks[${index}]（same）缺少 path_b：两处要比对 md5`)
          return
        }
        checks.push({ kind, path: first, path_b: second, dimension: dimension === '' ? 'env' : dimension })
        return
      }
      checks.push({ kind, path: first, dimension: dimension === '' ? 'file' : dimension })
      return
    }
    if (kind === 'http') {
      const url = typeof entry.url === 'string' ? entry.url.trim() : ''
      if (!/^https?:\/\//i.test(url)) {
        errors.push(`checks[${index}]（http）缺少有效的 url（必须 http:// 或 https:// 开头）`)
        return
      }
      const method = typeof entry.method === 'string' && entry.method.trim() !== '' ? entry.method.trim().toUpperCase() : 'GET'
      const expect = entry.expect === undefined || entry.expect === null ? null : String(entry.expect).trim()
      const timeoutMs = Number.isFinite(Number(entry.timeout_ms)) ? Math.min(Number(entry.timeout_ms), 60000) : OBSERVE_TIMEOUT_MS
      checks.push({ kind, url, method, expect, timeoutMs, dimension: dimension === '' ? 'request' : dimension })
      return
    }
    errors.push(`checks[${index}].kind 只能是 file / http / same（收到 ${kind === '' ? '空' : kind}）`)
  })
  return { checks, errors }
}

/**
 * 观测一个文件：存在性、字节数、mtime、md5。
 *
 * @param {string} path
 * @param {object} deps
 * @returns {Promise<object>}
 */
async function observeFile(path, deps) {
  const fileStat = typeof deps.statFile === 'function' ? deps.statFile : defaultStatFile
  const hashFile = typeof deps.hashFile === 'function' ? deps.hashFile : defaultHashFile
  try {
    const info = await fileStat(path)
    if (info === null || info === undefined) {
      return { kind: 'file', path, exists: false, size: 0, md5: '', error: '路径不存在' }
    }
    const md5 = await hashFile(path)
    return { kind: 'file', path, exists: true, size: Number(info.size ?? 0), mtime: Number(info.mtimeMs ?? 0), md5 }
  } catch (error) {
    return { kind: 'file', path, exists: false, size: 0, md5: '', error: error && error.message ? error.message : '读取失败' }
  }
}

/**
 * 只回答「这个产物现在还在不在、指纹是什么」，不写任何记录。
 * 给 flow_status 的漂移核对用：missing 与 unreadable 必须分开，
 * 否则一次权限错误会被误报成「文件被删了」。
 *
 * @param {string} path
 * @param {object} deps
 * @returns {Promise<{md5:string}|{missing:true}|{error:string}>}
 */
export async function probeArtifactFile(path, deps = {}) {
  const fileStat = typeof deps.statFile === 'function' ? deps.statFile : defaultStatFile
  const hashFile = typeof deps.hashFile === 'function' ? deps.hashFile : defaultHashFile
  try {
    const info = await fileStat(path)
    if (info === null || info === undefined) return { missing: true }
    return { md5: String(await hashFile(path)) }
  } catch (error) {
    const code = error && typeof error.code === 'string' ? error.code : ''
    if (code === 'ENOENT' || code === 'ENOTDIR') return { missing: true }
    return { error: code || (error && error.message ? String(error.message) : '读取失败') }
  }
}

/** 发一次真实请求，只为了看状态行。 */
async function observeHttp(check, deps) {
  const request = typeof deps.request === 'function' ? deps.request : defaultRequest
  try {
    const result = await request({ url: check.url, method: check.method, timeoutMs: check.timeoutMs })
    return {
      kind: 'http',
      url: check.url,
      method: check.method,
      // Number(null) 是 0，不是 NaN —— 直接 Number.isFinite 会把「请求没通」
      // 记成 HTTP 0，于是 request 维度永远差一点点。必须先挡掉 null/undefined/''。
      status: numericOrNull(result?.status),
      bytes: numericOrNull(result?.bytes),
      headers: result !== null && typeof result?.headers === 'object' && result.headers !== null ? result.headers : {},
      error: result?.error === undefined ? null : String(result.error),
      expect: check.expect,
    }
  } catch (error) {
    return {
      kind: 'http',
      url: check.url,
      method: check.method,
      status: null,
      bytes: null,
      headers: {},
      error: error && error.message ? error.message : '请求失败',
      expect: check.expect,
    }
  }
}

/** null / undefined / 空串 → null；其余能转成有限数字就转。 */
function numericOrNull(value) {
  if (value === null || value === undefined || value === '') return null
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : null
}

/**
 * 观测所有 check。
 *
 * 并发执行，但**保持返回顺序与 checks 一致**（judgeDimensions 按顺序消费）。
 * 原实现是串行 `await`，一次 `verify_deliverable` 带 3 条 check 就是 3 倍延迟：
 * 实测 HTTP 一条 8 秒、文件两条各几十毫秒，串行直接叠加成 8 秒多的阻塞。
 * 这里改成每条独立起跑，整体耗时等于最慢的一条。
 *
 * 并发度有上限 CHECK_CONCURRENCY：check 数量通常 2–6 条，但万一调用方一次声明
 * 二十条，也不能一口气把目标站点打穿。
 *
 * @param {Array<object>} checks
 * @param {object} [deps]
 * @returns {Promise<Array<object>>}
 */
export async function observeAll(checks, deps = {}) {
  const list = Array.isArray(checks) ? checks : []
  const results = new Array(list.length)

  const observeOne = async (check) => {
    let observation = null
    if (check.kind === 'file') observation = await observeFile(check.path, deps)
    else if (check.kind === 'same') {
      // 两侧比对本身也可以并发：读的是两个不同的文件。
      const [first, second] = await Promise.all([
        observeFile(check.path, deps),
        observeFile(check.path_b, deps),
      ])
      observation = {
        kind: 'same',
        path: check.path,
        path_b: check.path_b,
        md5: first.exists ? first.md5 : '',
        md5_b: second.exists ? second.md5 : '',
        equal: first.exists && second.exists && first.md5 !== '' && first.md5 === second.md5,
        error: first.exists && second.exists ? null : '有一侧不存在',
      }
    } else if (check.kind === 'http') observation = await observeHttp(check, deps)
    if (observation === null || observation === undefined) return null
    // 把 check 上声明的维度带到观测上：render 这类维度无法从 kind 推断，
    // 不带下来 judgeDimensions 会把它归到 file，导致「声明了 render 却永远缺」。
    return check.dimension !== undefined ? { ...observation, dimension: check.dimension } : observation
  }

  let cursor = 0
  const worker = async () => {
    while (cursor < list.length) {
      const index = cursor
      cursor += 1
      results[index] = await observeOne(list[index])
    }
  }
  const workers = Array.from(
    { length: Math.min(CHECK_CONCURRENCY, list.length) },
    () => worker(),
  )
  await Promise.all(workers)
  return results.filter((item) => item !== null && item !== undefined)
}

/**
 * 从观测结果自动收集交接所需的事实：产物 md5 与退出码。
 * 全部观测通过 → exit_code 0；有任一观测失败 → 1（没有观测时不猜，给 0）。
 *
 * @param {Array<object>} observations
 * @returns {{ artifact_hashes: Record<string,string>, exit_code: number }}
 */
export function collectArtifactFacts(observations = []) {
  const list = Array.isArray(observations) ? observations : []
  const artifact_hashes = {}
  let ok = true
  for (const observation of list) {
    if (observation === null || typeof observation !== 'object') continue
    if (observation.kind === 'file' || observation.kind === 'same') {
      if (typeof observation.path === 'string' && observation.path !== '' && typeof observation.md5 === 'string' && observation.md5 !== '') {
        artifact_hashes[observation.path] = observation.md5
      }
      if (
        observation.kind === 'same' &&
        typeof observation.path_b === 'string' &&
        observation.path_b !== '' &&
        typeof observation.md5_b === 'string' &&
        observation.md5_b !== ''
      ) {
        artifact_hashes[observation.path_b] = observation.md5_b
      }
    }
    if (!observationPasses(observation)) ok = false
  }
  return { artifact_hashes, exit_code: ok ? 0 : 1 }
}

/** 某条观测是否满足它的维度。 */
function observationPasses(observation) {
  if (observation === null || typeof observation !== 'object') return false
  if (observation.kind === 'file') return observation.exists === true && Number(observation.size ?? 0) > 0
  if (observation.kind === 'same') return observation.equal === true
  if (observation.kind === 'http') {
    // 同样先挡 null：Number(null) === 0 会让「没通」被当成 HTTP 0。
    const status = numericOrNull(observation.status)
    if (status !== null) {
      if (status >= 200 && status < 400) return true
      if (observation.expect !== null && observation.expect !== undefined && String(observation.expect) === String(status)) return true
      return false
    }
    // 请求根本没通：只有调用方显式 expect:'unreachable' 时才算「如实观测到不可达」。
    return String(observation.expect ?? '') === 'unreachable'
  }
  return false
}

/**
 * 判断声明的维度是否都有机器观测撑腰。
 *
 * @param {{dimensions?: string[], observations?: Array<object>}} input
 * @returns {{ satisfied: boolean, missing: string[], perDimension: object, failedChecks: Array<object> }}
 */
export function judgeDimensions({ dimensions = DIMENSIONS, observations = [] } = {}) {
  const wanted = Array.isArray(dimensions) && dimensions.length > 0 ? dimensions : DIMENSIONS
  const list = Array.isArray(observations) ? observations : []
  const perDimension = {}
  const missing = []
  for (const dimension of wanted) {
    const relevant = list.filter((observation) => observation !== null && typeof observation === 'object' && (observation.dimension ?? guessDimension(observation)) === dimension)
    const passed = relevant.filter((observation) => observationPasses(observation))
    perDimension[dimension] = {
      observed: relevant.length,
      passed: passed.length,
    }
    if (passed.length === 0) missing.push(dimension)
  }
  return {
    satisfied: missing.length === 0,
    missing,
    perDimension,
    failedChecks: list.filter((observation) => !observationPasses(observation)),
  }
}

/** 从观测本身推断它属于哪个维度（observeAll 不回填 dimension）。 */
function guessDimension(observation) {
  if (observation.kind === 'http') return 'request'
  if (observation.kind === 'same') return 'env'
  return 'file'
}

/**
 * 把观测结果写成一段给人看的记录（进项目文档的 evidence 末尾）。
 *
 * @param {Array<object>} observations
 * @returns {string}
 */
export function observationReport(observations = []) {
  const list = Array.isArray(observations) ? observations : []
  if (list.length === 0) return '（无机器观测）'
  const lines = list.map((observation) => {
    if (observation.kind === 'file') {
      const size = Number(observation.size ?? 0)
      const md5 = typeof observation.md5 === 'string' && observation.md5 !== '' ? ` md5=${observation.md5}` : ''
      return `- 文件 ${observation.path}：${observation.exists === true ? `${size} B${md5}` : `不存在（${observation.error ?? '未知原因'}）`}`
    }
    if (observation.kind === 'same') {
      return `- 两处哈希 ${observation.path} ↔ ${observation.path_b}：${observation.equal === true ? `一致 md5=${observation.md5}` : `不一致（${observation.md5 || '空'} vs ${observation.md5_b || '空'}）`}`
    }
    const status = observation.status === null ? '无响应' : `HTTP ${observation.status}`
    const bytes = observation.bytes === null ? '' : ` ${observation.bytes} B`
    const error = observation.error === null || observation.error === undefined ? '' : ` error=${observation.error}`
    return `- 请求 ${observation.method ?? 'GET'} ${observation.url}：${status}${bytes}${error}`
  })
  return lines.join('\n')
}

/** 维度缺失时的说明。 */
export function missingObservationMessage(missing = [], errors = []) {
  const parts = []
  if (errors.length > 0) parts.push(`checks 本身有问题：\n${errors.map((error) => `- ${error}`).join('\n')}`)
  parts.push(
    `**机器取证未通过：${missing.join(' / ')} 维度没有任何通过的观测。**\n` +
      '现在 verify_deliverable 会自己观测，不再相信文字。请在 `checks` 里给能观测的东西：\n' +
      '- `{kind:"http", url:"http://…", expect: 200}` —— 插件自己发请求，记录真实状态行；\n' +
      '- `{kind:"file", path:"绝对路径"}` —— 插件自己 stat + 算 md5；\n' +
      '- `{kind:"same", path:"本地", path_b:"远端/解包副本"}` —— 两处 md5 是否一致。\n' +
      '失败可以如实报告：观测到 401/超时就把 `expect` 写成 `401` 或 `"unreachable"`，并在 summary 里写明未实测。',
  )
  return parts.join('\n\n')
}

/** 默认：stat 文件。 */
async function defaultStatFile(path) {
  const info = await stat(path)
  return { size: info.size, mtimeMs: info.mtimeMs }
}

/** 默认：流式算 md5（大文件也不吃内存）。 */
function defaultHashFile(path) {
  return new Promise((resolve, reject) => {
    const hash = createHash('md5')
    const stream = createReadStream(path)
    stream.on('error', reject)
    stream.on('data', (chunk) => hash.update(chunk))
    stream.on('end', () => resolve(hash.digest('hex')))
  })
}

/** 默认：发一次请求拿状态行（不跟随重定向，3xx 本身也是有效观测）。 */
function defaultRequest({ url, method, timeoutMs }) {
  return new Promise((resolve) => {
    let settled = false
    const finish = (value) => {
      if (settled) return
      settled = true
      resolve(value)
    }
    const client = url.toLowerCase().startsWith('https://') ? https : http
    let request_
    try {
      request_ = client.request(url, { method, timeout: timeoutMs, rejectUnauthorized: false }, (response) => {
        let bytes = 0
        response.on('data', (chunk) => {
          bytes += chunk.length
        })
        response.on('end', () => finish({ status: response.statusCode, headers: response.headers, bytes }))
        response.on('error', (error) => finish({ status: response.statusCode, headers: response.headers, bytes, error: error.message }))
      })
    } catch (error) {
      finish({ status: null, headers: {}, bytes: null, error: error.message })
      return
    }
    request_.on('timeout', () => {
      request_.destroy()
      finish({ status: null, headers: {}, bytes: null, error: `超时 ${timeoutMs}ms` })
    })
    request_.on('error', (error) => finish({ status: null, headers: {}, bytes: null, error: error.message }))
    request_.end()
  })
}
