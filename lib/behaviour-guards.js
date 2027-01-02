/**
 * 行为门禁聚合层。
 *
 * 把九个「只做纯判断、不碰 DSH 运行时」的小模块组合成一层供 lib/index.js 接线：
 * 每次工具调用前先过 `guardToolCall`，每次工具结果回来再过 `observeToolResult`
 * 更新账本，每条 assistant 文本发出前过 `guardAssistantText`，交付前用
 * `auditEvidence` 让插件自己去观测。
 *
 * 这些底层模块各自独立、也各有测试；本文件只负责「按什么顺序调用谁、把哪个
 * 状态塞给它」，不改变它们的判定语义。
 *
 * @module @local/dsh-project-docs/behaviour-guards
 */

import {
  blockedMessage,
  classifyCall,
  emptyBudget,
  noteCall,
  noteProgress,
  passingTest,
} from './progress-budget.js'
import { duplicateMessage, hypothesisOf, registerHypothesis } from './trace-hypothesis.js'
import {
  emptyAttempts,
  isDirectProbe,
  isRestartCommand,
  noteStep,
  patchVerdict,
  restartVerdict,
} from './attempt-budget.js'
import { notePoll, waitVerdict } from './wait-policy.js'
import { windowStateVerdict } from './window-state-policy.js'
import {
  collectArtifactFacts,
  judgeDimensions,
  missingObservationMessage,
  normalizeChecks,
  observationReport,
  observeAll,
} from './evidence-observer.js'
import {
  contractMessage,
  contractVerdict,
  initialState as contractInitialState,
  normalizeContractConfig,
  observeProbe,
} from './contract-first.js'
import {
  deliverableMessage,
  deliverableVerdict,
  initialState as deliverableInitialState,
  noteWrite,
  normalizeDeliverableConfig,
} from './deliverable-contract.js'
import {
  initialState as numbersInitialState,
  normalizeNumberConfig,
  numberMessage,
  numberVerdict,
  observeNumbers,
} from './number-ledger.js'
import {
  grillVerdict,
  initialGrill,
  normalizeGrillConfig,
  noteScopeConfirmed,
} from './grill.js'
import {
  evaluateScriptWrite,
  initialScriptRation,
  noteScript,
  normalizeScriptRationConfig,
} from './script-ration.js'

/** 会写文件 / 打补丁的工具名。 */
const MUTATING_TOOLS = new Set(['write', 'edit', 'multi_edit', 'apply_patch'])

/**
 * 规范化配置：九个子门禁各自的 enabled（以及 deliverable.minFiles 等）。
 * 总开关 `config.behaviourGuards === false` 时全部关闭。
 *
 * @param {object} [config]
 * @returns {object}
 */
export function normalizeBehaviourConfig(config) {
  const raw = config !== null && typeof config === 'object' ? config : {}
  const off = raw.behaviourGuards === false
  // 幂等：lib/index.js 会先归一一次，再把归一结果传给 guardToolCall /
  // guardAssistantText / guardDocumentNumbers 做二次归一。那时顶层原始开关名
  // 已不存在，开关藏在 sub.enabled、阈值藏在 deliverable.minFiles；只认顶层会
  // 把所有单模块开关重置为默认开、把自定义 minFiles 重置为 5。
  const sub = (key) => (raw[key] !== null && typeof raw[key] === 'object' ? raw[key] : {})
  const enabled = (topName, key) => !off && raw[topName] !== false && sub(key).enabled !== false
  const minFiles =
    Number.isInteger(raw.deliverableMinFiles) && raw.deliverableMinFiles > 0
      ? raw.deliverableMinFiles
      : Number.isInteger(sub('deliverable').minFiles) && sub('deliverable').minFiles > 0
        ? sub('deliverable').minFiles
        : undefined
  const deliverableRaw = minFiles === undefined ? raw : { ...raw, deliverableMinFiles: minFiles }
  return {
    progress: { enabled: enabled('progressBudget', 'progress') },
    trace: { enabled: enabled('traceHypothesis', 'trace') },
    attempt: { enabled: enabled('attemptBudget', 'attempt') },
    wait: { enabled: enabled('waitPolicy', 'wait') },
    window: { enabled: enabled('windowStatePolicy', 'window') },
    evidence: { enabled: enabled('evidenceObserver', 'evidence') },
    grill: { enabled: enabled('grillGate', 'grill') && normalizeGrillConfig(raw).enabled },
    scriptRation: { enabled: enabled('scriptRationGuard', 'scriptRation') && normalizeScriptRationConfig(raw).enabled },
    contract: { enabled: enabled('contractFirst', 'contract') && normalizeContractConfig(raw).enabled },
    deliverable: {
      ...normalizeDeliverableConfig(deliverableRaw),
      enabled: enabled('deliverableContract', 'deliverable'),
    },
    numbers: { enabled: enabled('numberLedger', 'numbers') && normalizeNumberConfig(raw).enabled },
  }
}

/**
 * 初始状态。window / evidence 无状态，故不在这里。
 *
 * @returns {object}
 */
export function initialBehaviourState() {
  return {
    progress: emptyBudget(),
    trace: { history: [] },
    attempt: emptyAttempts(),
    wait: {},
    contract: contractInitialState(),
    deliverable: deliverableInitialState(),
    numbers: numbersInitialState(),
    grill: initialGrill(),
    scriptRation: initialScriptRation(),
  }
}

/** 从 args 里取「命令文本」（pwsh / shell 类调用）。 */
function commandOf(args) {
  const source = args !== null && typeof args === 'object' ? args : {}
  for (const key of ['command', 'script', 'script_path']) {
    if (typeof source[key] === 'string' && source[key].trim() !== '') return source[key]
  }
  return ''
}

/** 从 args 里取「被写的文件路径」。 */
function fileOf(args) {
  const source = args !== null && typeof args === 'object' ? args : {}
  for (const key of ['path', 'file', 'file_path', 'target']) {
    if (typeof source[key] === 'string' && source[key].trim() !== '') return source[key]
  }
  return ''
}

/** 从 args 里汇总「可能含 SQL / 写入语句的文本」。 */
function contentOf(args) {
  const source = args !== null && typeof args === 'object' ? args : {}
  const parts = []
  for (const key of ['content', 'new_string', 'new_str', 'command', 'script', 'text']) {
    if (typeof source[key] === 'string' && source[key] !== '') parts.push(source[key])
  }
  return parts.join('\n')
}

/**
 * 工具调用前门禁。依次：重启 / 补丁 → 等待 → 窗口状态 → 契约。命中第一条就返回它的 message。
 *
 * @param {{state?: object, toolName?: string, args?: object, config?: object, now?: string}} input
 * @returns {{block: string|undefined, state: object}}
 */
export function guardToolCall({ state, toolName, args, config } = {}) {
  const current = state !== null && typeof state === 'object' ? state : initialBehaviourState()
  const cfg = normalizeBehaviourConfig(config)
  const name = typeof toolName === 'string' ? toolName : ''
  const command = commandOf(args)

  // 无进展中断：硬拦后续工具调用，只留「交复盘」和「问人类」两个出口。
  // 旧实现只在回合末发一行提示（guardAssistantText），模型仍可继续一轮轮只读调查——
  // 8 分钟空转实测就是这样绕过的。这里改成真拒绝：先交 retro_report 再继续。
  if (cfg.progress.enabled && current.progress !== undefined && current.progress !== null && current.progress.blocked === true) {
    if (name !== 'ask_user_question') {
      const message = blockedMessage(current.progress, {})
      return { block: message, state: current }
    }
  }

  // 交付物契约（M8）：写了 ≥ minFiles 个文件且全是报告/数据/文档、没有任何代码文件 → 拦一次。
  // 旧实现只 noteWrite 记账、从不调 deliverableVerdict，state.warned 永远不置位（死代码）。
  // 只拦写工具（MUTATING_TOOLS），并且拦过一次就置 warned 不再重复拦。
  if (cfg.deliverable.enabled && MUTATING_TOOLS.has(name)) {
    const verdict = deliverableVerdict(current.deliverable, { minFiles: cfg.deliverable.minFiles })
    if (verdict.block === true) {
      const message = deliverableMessage(verdict, current.deliverable)
      return { block: message, state: { ...current, deliverable: { ...current.deliverable, warned: true } } }
    }
  }

  // 0.7.0 grill：还没和人类对齐边界就写产品代码 → 拦。写项目文档本身在 lib/index.js
  // 就被豁免掉了（project_docs* 不经过这层），所以「先写契约」不会自锁。
  if (cfg.grill.enabled) {
    const verdict = grillVerdict({ enabled: true, state: current.grill, mutating: MUTATING_TOOLS.has(name) })
    if (verdict.block === true) return { block: verdict.message, state: current }
  }

  // 0.7.0 脚本配给：第二个「只差常量」的脚本、或本会话第 3 个新脚本 → 拦。
  if (cfg.scriptRation.enabled && MUTATING_TOOLS.has(name)) {
    const verdict = evaluateScriptWrite({ state: current.scriptRation, path: fileOf(args), content: contentOf(args) })
    if (verdict.block === true) return { block: verdict.message, state: current }
  }

  if (cfg.attempt.enabled) {
    if (isRestartCommand(command)) {
      const verdict = restartVerdict(current.attempt)
      if (verdict !== null) return { block: verdict.message, state: current }
    }
    if (MUTATING_TOOLS.has(name)) {
      const verdict = patchVerdict(current.attempt, fileOf(args))
      if (verdict !== null) return { block: verdict.message, state: current }
    }
  }

  if (cfg.wait.enabled) {
    const verdict = waitVerdict({ toolName: name, args })
    if (verdict !== null) return { block: verdict.message, state: current }
    // 同一 job 连续非阻塞轮询超限 → 拒一次（notePoll 已测但从未接线）。
    // 只对 wait !== true 的短轮询计数；阻塞等待由上面的 waitVerdict 负责。
    if (name === 'job_output' && !(args !== null && typeof args === 'object' && args.wait === true)) {
      const jobId = typeof args === 'object' && args !== null && typeof args.job_id === 'string' ? args.job_id : ''
      const peek = notePoll(current.wait, jobId)
      if (peek.message !== null) {
        // 拦一次后计数归零，避免永久锁死；下一次重新累计。
        return { block: peek.message, state: { ...current, wait: { jobId, polls: 0 } } }
      }
    }
  }

  if (cfg.window.enabled) {
    const verdict = windowStateVerdict({ toolName: name, args })
    if (verdict !== null) return { block: verdict.message, state: current }
  }

  if (cfg.contract.enabled) {
    const text = contentOf(args)
    if (text !== '') {
      const verdict = contractVerdict({ state: current.contract, text })
      if (verdict.block === true) {
        return { block: contractMessage(verdict.unknown, current.contract), state: current }
      }
    }
  }

  return { block: undefined, state: current }
}

/**
 * 工具结果回来后更新账本。返回新 state。
 *
 * @param {{state?: object, toolName?: string, args?: object, text?: string, failed?: boolean, refused?: boolean, now?: string}} input
 * @returns {object}
 */
export function observeToolResult({ state, requestId, waitStartedAt, toolName, args, text, failed, refused, now } = {}) {
  let current = state !== null && typeof state === 'object' ? state : initialBehaviourState()
  const name = typeof toolName === 'string' ? toolName : ''
  if (name === 'ask_user_question') {
    const end = Date.parse(now)
    if (!Number.isFinite(waitStartedAt) || !Number.isFinite(end) || end <= waitStartedAt) return current
    const progress = current.progress
    if (!progress.window.length) return current
    const waits = []
    let start = waitStartedAt
    for (const interval of progress.waits ?? []) {
      if (interval[1] < start) waits.push(interval)
      else start = Math.min(start, interval[0])
    }
    waits.push([start, end])
    return { ...current, progress: { ...progress, waits } }
  }
  if (typeof requestId === 'string' && requestId.trim() && requestId !== current.requestId) {
    const reset = current.requestId && !current.progress.blocked
    current = { ...current, requestId, progress: reset ? { ...current.progress, window: [], waits: [] } : current.progress }
  }
  const command = commandOf(args)
  const file = fileOf(args)
  const at = typeof now === 'string' ? now : ''

  // 无进展预算：归类 → 记账 → 真通过则清空。
  const category = classifyCall({ toolName: name, args, text, failed, refused })
  let progress = noteCall(current.progress, category, at).state
  // Record the refusal without recording effects of a tool that did not run.
  if (refused === true) return { ...current, progress }
  if (passingTest({ text, failed })) progress = noteProgress(progress)

  // 等待纪律：只累计同一 job 的「连续非阻塞轮询」；穿插别的工具或阻塞等待说明
  // 已经去做别的步骤，计数清零，否则隔很久再轮询同一个 job 会立刻被误拦。
  let wait = current.wait
  if (name === 'job_output' && !(args !== null && typeof args === 'object' && args.wait === true)) {
    const jobId = typeof args === 'object' && args !== null && typeof args.job_id === 'string' ? args.job_id : ''
    wait = notePoll(wait, jobId).state
  } else if (name !== '') {
    wait = {}
  }

  // 尝试预算：重启 / 验证 / 打补丁 / 直连探测。
  let attempt = current.attempt
  if (isRestartCommand(command)) attempt = noteStep(attempt, 'restart')
  else if (passingTest({ text, failed })) attempt = noteStep(attempt, 'verify')
  else if (MUTATING_TOOLS.has(name) && file !== '') attempt = noteStep(attempt, 'patch', { file })
  else if (isDirectProbe(command)) attempt = noteStep(attempt, 'probe')

  // 契约先行：把 schema 自省记进账本。
  const contract = observeProbe(current.contract, { command, text })

  // 交付物契约：只记真正写成功的文件（失败 / 被拒的写入不算交付）。
  const deliverable = failed !== true && MUTATING_TOOLS.has(name) && file !== ''
    ? noteWrite(current.deliverable, file)
    : current.deliverable

  // 数字台账：把命令输出里的「数字+单位」记账。
  const numbers = observeNumbers(current.numbers, { text })

  // grill：SCOPE.md 写成功即解除门禁（失败的写入不算）。
  const docName = args !== null && typeof args === 'object' ? args.doc_name : undefined
  const grill = noteScopeConfirmed(current.grill, { docName, failed, now: at })

  // 脚本配给：只记真正写成功的脚本。
  let scriptRation = current.scriptRation
  if (failed !== true && MUTATING_TOOLS.has(name) && file !== '') {
    const nextScript = noteScript(current.scriptRation, { path: file, content: contentOf(args) })
    if (nextScript !== current.scriptRation) scriptRation = nextScript
  }

  return {
    ...(current.requestId ? { requestId: current.requestId } : {}),
    progress,
    trace: current.trace,
    attempt,
    wait,
    contract,
    deliverable,
    numbers,
    grill,
    scriptRation,
  }
}

/**
 * assistant 文本发出前门禁。依次：无进展复盘 → 数字台账。
 * 窗口状态只在「工具调用」上判（见 guardToolCall），不扫 assistant 文本，避免误伤代码块。
 *
 * @param {{state?: object, text?: string, config?: object}} input
 * @returns {{block: string|undefined, message: string|undefined, state: object}}
 */
export function guardAssistantText({ state, text, config } = {}) {
  const current = state !== null && typeof state === 'object' ? state : initialBehaviourState()
  const cfg = normalizeBehaviourConfig(config)
  const source = typeof text === 'string' ? text : ''
  const next = { ...current }

  // 连续无进展：要求先写复盘，并用 trace-hypothesis 去重。
  if (cfg.progress.enabled && current.progress !== undefined && current.progress !== null && current.progress.blocked === true) {
    // traceHypothesis:false 时跳过「同一假设重复提交」的去重，只要求交复盘。
    // 旧实现暴露了这个开关却无条件调 hypothesisOf/registerHypothesis，开关无效。
    if (cfg.trace.enabled) {
      const history = current.trace !== undefined && current.trace !== null && Array.isArray(current.trace.history) ? current.trace.history : []
      const hypothesis = hypothesisOf(source)
      const registered = registerHypothesis(history, hypothesis)
      next.trace = { history: registered.history }
      if (registered.ok === false) {
        const message = duplicateMessage(registered.duplicate, registered.history)
        return { block: message, message, state: next }
      }
    }
    const message = blockedMessage(current.progress)
    return { block: message, message, state: next }
  }

  return { block: undefined, message: undefined, state: next }
}

/**
 * 文档数字门禁：**已从 assistant 文本前移到工具调用**（0.5.1）。
 *
 * 原因：文本门禁只能「发完再续跑」，人类看到的是先结论、后一轮对门禁的回答。
 * 数字是硬账（写进文档就改不掉），改在写文档那一刻拦，挡在结论之前。
 *
 * @param {{state?: object, text?: string, config?: object}} input
 * @returns {{block: string|undefined, message: string|undefined, state: object}}
 */
export function guardDocumentNumbers({ state, text, config } = {}) {
  const current = state !== null && typeof state === 'object' ? state : initialBehaviourState()
  const cfg = normalizeBehaviourConfig(config)
  if (cfg.numbers.enabled !== true) return { block: undefined, message: undefined, state: current }
  const source = typeof text === 'string' ? text : ''
  const verdict = numberVerdict(current.numbers, { text: source })
  if (verdict.block !== true) return { block: undefined, message: undefined, state: current }
  const message = numberMessage(verdict.mismatches)
  return { block: message, message, state: current }
}

/**
 * 机器取证：调用方声明 checks，插件自己去观测，产出报告 + 缺失维度。
 *
 * @param {{checks?: Array<object>, deps?: object, dimensionText?: string[]|string}} input
 * @returns {Promise<{report: string, dimensions: object, missing: string[], message: string}>}
 */
export async function auditEvidence({ checks, deps, dimensionText } = {}) {
  const normalized = normalizeChecks(checks)
  const observations = await observeAll(normalized.checks, deps !== null && typeof deps === 'object' ? deps : {})
  const dimensions = Array.isArray(dimensionText)
    ? dimensionText
    : typeof dimensionText === 'string' && dimensionText.trim() !== ''
      ? dimensionText.split(/[\s,]+/).filter((item) => item !== '')
      : undefined
  const judged = judgeDimensions(dimensions !== undefined && dimensions.length > 0 ? { dimensions, observations } : { observations })
  const report = observationReport(observations)
  const message = judged.satisfied === true && normalized.errors.length === 0
    ? ''
    : missingObservationMessage(judged.missing, normalized.errors)
  const facts = collectArtifactFacts(observations)
  return {
    report,
    dimensions: judged.perDimension,
    missing: judged.missing,
    message,
    artifact_hashes: facts.artifact_hashes,
    exit_code: normalized.errors.length > 0 ? 1 : facts.exit_code,
  }
}
