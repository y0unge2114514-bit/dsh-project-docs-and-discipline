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
import { waitVerdict } from './wait-policy.js'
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
  grillMessage,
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
  const flag = (name) => !off && raw[name] !== false
  const contract = normalizeContractConfig(raw)
  const deliverable = normalizeDeliverableConfig(raw)
  const numbers = normalizeNumberConfig(raw)
  const grill = normalizeGrillConfig(raw)
  const scriptRation = normalizeScriptRationConfig(raw)
  // 幂等：调用方可能传进来的是本函数已经规范化过的对象（lib/index.js 就是这么传的）。
  // 那时开关藏在 raw.grill.enabled / raw.scriptRation.enabled 上，必须一并认，
  // 否则 profile 里的 grillGate:false 永远关不掉门禁。
  const subOff = (key) => raw[key] !== null && typeof raw[key] === 'object' && raw[key].enabled === false
  return {
    progress: { enabled: flag('progressBudget') },
    trace: { enabled: flag('traceHypothesis') },
    attempt: { enabled: flag('attemptBudget') },
    wait: { enabled: flag('waitPolicy') },
    window: { enabled: flag('windowStatePolicy') },
    evidence: { enabled: flag('evidenceObserver') },
    grill: { enabled: flag('grillGate') && grill.enabled && subOff('grill') !== true },
    scriptRation: { enabled: flag('scriptRationGuard') && scriptRation.enabled && subOff('scriptRation') !== true },
    contract: off ? { ...contract, enabled: false } : contract,
    deliverable: off ? { ...deliverable, enabled: false } : deliverable,
    numbers: off ? { ...numbers, enabled: false } : numbers,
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
export function observeToolResult({ state, toolName, args, text, failed, refused, now } = {}) {
  const current = state !== null && typeof state === 'object' ? state : initialBehaviourState()
  const name = typeof toolName === 'string' ? toolName : ''
  const command = commandOf(args)
  const file = fileOf(args)
  const at = typeof now === 'string' ? now : ''

  // 无进展预算：归类 → 记账 → 真通过则清空。
  const category = classifyCall({ toolName: name, args, text, failed, refused })
  let progress = noteCall(current.progress, category, at).state
  // Record the refusal without recording effects of a tool that did not run.
  if (refused === true) return { ...current, progress }
  if (passingTest({ text, failed })) progress = noteProgress(progress)

  // 尝试预算：重启 / 验证 / 打补丁 / 直连探测。
  let attempt = current.attempt
  if (isRestartCommand(command)) attempt = noteStep(attempt, 'restart')
  else if (passingTest({ text, failed })) attempt = noteStep(attempt, 'verify')
  else if (MUTATING_TOOLS.has(name) && file !== '') attempt = noteStep(attempt, 'patch', { file })
  else if (isDirectProbe(command)) attempt = noteStep(attempt, 'probe')

  // 契约先行：把 schema 自省记进账本。
  const contract = observeProbe(current.contract, { command, text })

  // 交付物契约：记录写过哪些文件。
  const deliverable = MUTATING_TOOLS.has(name) && file !== '' ? noteWrite(current.deliverable, file) : current.deliverable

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
    progress,
    trace: current.trace,
    attempt,
    wait: current.wait,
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
    const history = current.trace !== undefined && current.trace !== null && Array.isArray(current.trace.history) ? current.trace.history : []
    const hypothesis = hypothesisOf(source)
    const registered = registerHypothesis(history, hypothesis)
    next.trace = { history: registered.history }
    if (registered.ok === false) {
      const message = duplicateMessage(registered.duplicate, registered.history)
      return { block: message, message, state: next }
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
