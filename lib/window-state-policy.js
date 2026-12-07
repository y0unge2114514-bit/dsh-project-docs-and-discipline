/**
 * 只读取证纪律（M5）：截图不许动用户的窗口。
 *
 * 真实事故：一个 agent 为了取证调了 `SW_MAXIMIZE`，把用户当前的窗口布局改掉了。
 * 取证是只读操作，任何改变窗口可见状态（最大化 / 最小化 / 前置 / 移动 / 改尺寸）
 * 的调用都在污染用户现场——而且和拿到证据这件事毫无必要关系：
 * `PrintWindow` 能在后台把窗口画出来，只读截图本来就不需要把窗口调到前台。
 *
 * 所以这条是硬拒一次，附上替代做法。只拦第一发；用户明确要求改窗口时，重发即可。
 *
 * @module @local/dsh-project-docs/window-state-policy
 */

/** 会改变窗口可见状态/布局的调用。 */
const WINDOW_STATE_PATTERNS = [
  { pattern: /\bSW_(?:MAXIMIZE|MINIMIZE|SHOWMAXIMIZED|SHOWMINIMIZED|RESTORE|SHOW\b|SHOWNORMAL)\b/i, label: 'ShowWindow 的 SW_* 常量' },
  { pattern: /\bShowWindow(?:Async)?\s*\(/i, label: 'ShowWindow 调用' },
  { pattern: /\bSetForegroundWindow\s*\(|\bBringWindowToTop\s*\(|\bSetActiveWindow\s*\(/i, label: '把窗口抢到前台' },
  { pattern: /\bSetWindowPos\s*\(|\bMoveWindow\s*\(/i, label: '移动 / 改窗口尺寸' },
  { pattern: /\b(?:window\.)?(?:maximize|minimize|restore|setFullScreen)\s*\(\s*\)/i, label: '浏览器窗口状态 API' },
  { pattern: /-WindowStyle\s+(?:Maximized|Minimized)|\bAppActivate\b/i, label: 'PowerShell 激活 / 最大化窗口' },
]

/**
 * 这条命令是不是在改窗口状态。
 *
 * @param {string} command
 * @returns {{ label: string, match: string }|null}
 */
export function windowStateChange(command) {
  const source = typeof command === 'string' ? command : ''
  if (source.trim() === '') return null
  for (const entry of WINDOW_STATE_PATTERNS) {
    const match = entry.pattern.exec(source)
    if (match !== null) return { label: entry.label, match: String(match[0]).slice(0, 80) }
  }
  return null
}

/**
 * 只读取证的判定。
 *
 * @param {{toolName?: string, args?: object}} input
 * @returns {{ message: string }|null} null = 放行
 */
export function windowStateVerdict({ toolName, args } = {}) {
  const source = args !== null && typeof args === 'object' ? args : {}
  const command =
    typeof source.command === 'string'
      ? source.command
      : typeof source.script === 'string'
        ? source.script
        : typeof source.script_path === 'string'
          ? source.script_path
          : ''
  const change = windowStateChange(command)
  if (change === null) return null
  const shell = typeof toolName === 'string' && toolName !== '' ? toolName : 'shell'
  return {
    message:
      `只读取证纪律：这条 ${shell} 命令会改变用户的窗口状态（命中「${change.label}」：\`${change.match}\`），已拒绝一次。\n` +
      '取证必须是**只读**的——把窗口调到前台/最大化属于污染用户现场，而且通常根本不需要：\n' +
      '1) **后台截图**：Windows 用 `PrintWindow`（不激活窗口）或 PowerShell + `System.Drawing` 对窗口句柄直接绘制；\n' +
      '2) **不动窗口尺寸**：需要完整内容就截整个屏幕或把窗口交给用户，不要 `SW_MAXIMIZE`；\n' +
      '3) **浏览器场景**用 headless / Playwright 的 `screenshot()`，它不碰用户的桌面窗口。\n' +
      '如果你确实是在完成用户明确要求的「把窗口调大」，重发这条命令即可（本条只拦一次）。',
  }
}
