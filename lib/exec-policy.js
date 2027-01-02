/**
 * 执行类工具的「命令文本」统一提取与写入判定。
 *
 * 背景：不同宿主对执行工具的命名与参数形态不一样——pwsh / bash 用 command，
 * 有的宿主用 script，当前 Harness 的 fl_bash 用 command、run_code 用 code。
 * 只读 command 的旧实现会让 fl_bash / run_code 绕过长命令、睡眠、重复读去重、
 * 断路器分桶等门禁。这里统一提取文本，并给出「这次执行是否可能改盘」的判断。
 *
 * 纯函数，不依赖 Cordis / fs。
 *
 * @module @local/dsh-project-docs/exec-policy
 */
import { isReadOnlyCommand, readOnlyCommandReason } from './link-policy.js'

/** 以 shell 命令形态执行、参数里带命令文本的工具。 */
export const SHELL_LIKE_TOOLS = ['pwsh', 'bash', 'ops_bash', 'fl_bash', 'shell']

/** 所有会执行代码/命令的工具。 */
export const EXEC_TOOLS = [...SHELL_LIKE_TOOLS, 'run_code', 'terminal']

/**
 * 代码/命令里出现这些字样，说明这次执行可能真的改了东西。
 * 宁可把只读判成写入（最多少拦一次重复读），也不要把写入判成只读（门禁失效）。
 */
const WRITE_HINTS = /(?:writeFileSync|writeFile|appendFileSync|appendFile|createWriteStream|renameSync|rename|rmSync|rmdirSync|unlinkSync|unlink|mkdirSync|mkdir|copyFileSync|copyFile|cpSync|truncateSync|Set-Content|Add-Content|Out-File|New-Item|Remove-Item|Copy-Item|Move-Item|New-ItemProperty|Set-ItemProperty|write_doc|append_doc|tools\.(?:write|edit|multi_edit|apply_patch)\s*\(|\b(?:rm|mv|cp|del|erase|mkdir|touch|chmod|chown)\s+[^\n]*|(?:^|[^=])>\s*[^\s=])/

/**
 * 从参数里取命令/代码文本：command / cmd / script / code 谁先有非空值用谁。
 * @param {object} args
 * @returns {string}
 */
export function execTextOf(args) {
  if (args === null || typeof args !== 'object') return ''
  for (const key of ['command', 'cmd', 'script', 'code', 'script_path']) {
    const value = args[key]
    if (typeof value === 'string' && value.trim() !== '') return value
  }
  return ''
}

/**
 * run_code 的代码是否包含写文件/改状态的调用；空串表示看起来只读。
 * @param {string} code
 * @returns {string}
 */
export function codeWriteReason(code) {
  const text = typeof code === 'string' ? code : ''
  if (text.trim() === '') return ''
  const match = WRITE_HINTS.exec(text)
  if (match === null) return ''
  return `代码里有写文件/改状态的调用（命中 \`${match[0].slice(0, 40)}\`）`
}

/**
 * 这次执行是否可能改盘。
 * @param {string} toolName
 * @param {object} args
 * @returns {boolean}
 */
export function isMutatingExec(toolName, args) {
  const name = typeof toolName === 'string' ? toolName : ''
  const text = execTextOf(args)
  if (text.trim() === '') return false
  if (name === 'run_code') return codeWriteReason(text) !== ''
  if (SHELL_LIKE_TOOLS.includes(name)) return !isReadOnlyCommand(text)
  if (name === 'terminal') return true
  return false
}

/**
 * 只读执行判定：空串 = 允许；否则返回原因。
 * @param {string} toolName
 * @param {object} args
 * @returns {string}
 */
export function readOnlyExecReason(toolName, args) {
  const name = typeof toolName === 'string' ? toolName : ''
  const text = execTextOf(args)
  if (name === 'run_code') return codeWriteReason(text)
  if (name === 'terminal') return '交互式终端可能修改文件'
  return readOnlyCommandReason(text)
}
