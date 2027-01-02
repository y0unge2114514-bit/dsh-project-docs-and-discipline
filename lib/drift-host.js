import { safeGet } from './host-compat.js'
import { DRIFT_LIGHT_PROMPT, DRIFT_SYSTEM_PROMPT } from './drift-review.js'

export function createDriftHost(ctx, hostCompat, userNotice) {
  const driftLlmOf = () => {
    let llm
    try {
      if (ctx !== null && typeof ctx === 'object' && typeof ctx.get === 'function') llm = ctx.get('llm')
    } catch {
      llm = undefined
    }
    if ((llm === undefined || llm === null) && ctx !== null && typeof ctx === 'object') {
      try {
        llm = ctx.llm
      } catch {
        llm = undefined
      }
    }
    return llm !== undefined && llm !== null && typeof llm.prepareCall === 'function' ? llm : undefined
  }
  const driftRouteOf = async (agentId, signal) => {
    const auxiliary = safeGet(ctx, 'auxiliaryModel', (svc) => typeof svc.select === 'function', hostCompat).service
    const agents = safeGet(ctx, 'agents', undefined, hostCompat).service
    let agent
    try {
      agent = agents !== undefined && typeof agents.get === 'function' ? agents.get(agentId) : undefined
    } catch {
      agent = undefined
    }
    let primary
    try {
      primary = typeof agent?.model?.current === 'function' ? agent.model.current() : undefined
    } catch {
      primary = undefined
    }
    if (primary === undefined || primary === null) {
      const defaults = safeGet(ctx, 'agentDefaultModel', undefined, hostCompat).service
      try {
        const fallback = typeof defaults?.current === 'function' ? defaults.current() : defaults?.model?.get?.()
        if (fallback !== undefined && fallback !== null) primary = fallback
      } catch {
        primary = undefined
      }
    }
    if (auxiliary !== undefined) {
      try {
        const descriptor = {
          id: 'drift-review',
          defaultModel: 'primary',
          defaultEffort: 'inherit',
          settingsNs: 'auxiliary-model-drift-review',
          label: { en: 'Goal drift review', zh: '目标偏离审核' },
        }
        const selection = await auxiliary.select(descriptor, () => {}, primary, signal)
        if (selection !== undefined && selection !== null && selection.route !== undefined) return selection
      } catch (error) {
        hostCompat.record('auxiliaryModel:drift-review', 'degraded', error instanceof Error ? error.message : String(error))
      }
    }
    if (primary !== undefined && primary !== null && typeof primary.provider === 'string' && typeof primary.model === 'string') {
      return { route: { provider: primary.provider, model: primary.model }, configure: (controls) => controls }
    }
    return undefined
  }
  const driftReviewFn = async (request) => {
    const llm = driftLlmOf()
    if (llm === undefined) throw new Error('llm service unavailable')
    const selection = await driftRouteOf(request.agentId, request.signal)
    if (selection === undefined) throw new Error('no model route for drift review')
    const system = request.kind === 'light' ? DRIFT_LIGHT_PROMPT : DRIFT_SYSTEM_PROMPT
    const activity = request.activity !== null && typeof request.activity === 'object' ? request.activity : {}
    const activityLines = []
    if (typeof activity.text === 'string' && activity.text.trim() !== '') {
      activityLines.push('', '工具调用（最近 30 次，只读/需授权标注）：', activity.text)
    }
    if (Number.isFinite(activity.readOnlyRun) && activity.readOnlyRun > 0) {
      activityLines.push(
        '',
        `连续只读调用：${activity.readOnlyRun} 次${Number.isFinite(activity.spanMinutes) && activity.spanMinutes > 0 ? `，跨度约 ${activity.spanMinutes} 分钟` : ''}`,
      )
    }
    const userText =
      request.kind === 'light'
        ? [
            `原始目标：${request.goal}`,
            '',
            '最近对话：',
            request.transcript,
            '',
            '只回答「是」或「否」。',
          ].join('\n')
        : [
            `原始目标：${request.goal}`,
            '',
            '最近对话：',
            request.transcript,
            ...activityLines,
            ...(typeof request.appeal === 'string' && request.appeal.trim() !== ''
              ? ['', '主 agent 的抗辩：', request.appeal.trim()]
              : []),
            '',
            '只返回 JSON：{"drift": true|false, "reason": "...", "evidence": "..."}',
          ].join('\n')
    const messages = [{ role: 'user', content: [{ type: 'text', text: userText }] }]
    let answer = ''
    if (typeof llm.prepareCall === 'function') {
      const prepared = await llm.prepareCall(
        { ...selection.route, maxTokens: request.kind === 'light' ? 32 : 400 },
        request.signal,
        (controls, model) => {
          const output = Math.min(request.kind === 'light' ? 32 : 400, model?.defaultMaxTokens ?? 16384)
          const configured =
            typeof selection.configure === 'function' ? selection.configure(controls, model) : controls
          return { ...configured, maxTokens: output }
        },
      )
      const options = {
        ...prepared.config,
        system,
        messages,
        sessionId: request.agentId,
        purpose: 'drift-review',
        ...(request.signal === undefined ? {} : { signal: request.signal }),
      }
      const stream = prepared.stream(options)
      for await (const chunk of stream) {
        if (chunk?.type === 'text-delta') answer += String(chunk.text ?? '')
        if (chunk?.type === 'finish') {
          const kind = chunk.reason?.kind
          if (kind === 'error' || kind === 'aborted') {
            throw new Error(chunk.reason?.failure?.message ?? `drift review stream ${kind}`)
          }
        }
      }
    } else if (typeof llm.stream === 'function') {
      const stream = llm.stream({
        ...selection.route,
        system,
        messages,
        sessionId: request.agentId,
        purpose: 'drift-review',
        ...(request.signal === undefined ? {} : { signal: request.signal }),
      })
      for await (const chunk of stream) {
        if (chunk?.type === 'text-delta') answer += String(chunk.text ?? '')
      }
    } else {
      throw new Error('llm service has no prepareCall/stream')
    }
    return answer
  }
  const deliverDriftEvent = (event) => {
    if (event === null || typeof event !== 'object') return
    const agentId = typeof event.agentId === 'string' ? event.agentId : ''
    if (agentId === '') return
    const agents = safeGet(ctx, 'agents', undefined, hostCompat).service
    let agent
    try {
      agent = agents !== undefined && typeof agents.get === 'function' ? agents.get(agentId) : undefined
    } catch {
      agent = undefined
    }
    const steerOrFollowup = (notice, followupFirst) => {
      try {
        if (followupFirst) {
          if (agent !== undefined && agent !== null && typeof agent.followup === 'function') return agent.followup(notice)
          if (agent !== undefined && agent !== null && typeof agent.steer === 'function') return agent.steer(notice)
          return undefined
        }
        if (agent !== undefined && agent !== null && typeof agent.steer === 'function') return agent.steer(notice)
        if (agent !== undefined && agent !== null && typeof agent.followup === 'function') return agent.followup(notice)
      } catch {
        // Best effort; the one-shot refusal still happens at the guard.
      }
      return undefined
    }
    if (event.type === 'hold') {
      const hold = event.hold
      const message = [
        '【nextAction】辅助模型审核认为当前操作可能偏离原始目标。',
        '',
        `原因：${hold?.reason ?? ''}`,
        hold?.evidence ? `依据：${hold.evidence}` : '',
        hold?.goal ? `原始目标：${hold.goal}` : '',
        '',
        '这是一次性纠正：下一次非只读调用会被拒绝一次并再次给出本提示，随后挂起自动解除。',
        '请先回到原始目标，再继续正常执行；人类会在方便时异步查看，不需要等待。也可用 project_docs_write → action: "drift_appeal"（reason）说明当前动作如何服务于目标。',
      ]
        .filter((line) => line !== '')
        .join('\n')
      steerOrFollowup(userNotice(message, 'drift-review', 'hold'), false)
    } else if (event.type === 'released') {
      // Only a human decision warrants a message here; guard and step-boundary
      // releases happen while the agent is already working on the same turn.
      if (event.by !== 'human') return
      const message = '【nextAction】人类已批准继续：偏离挂起已解除，请保持在原始目标上继续执行。'
      steerOrFollowup(userNotice(message, 'drift-review', 'released'), true)
    } else if (event.type === 'denied') {
      const message = [
        '【nextAction】人类认为确实偏离，要求回到原始目标。挂起已解除，你可以继续工作，但先纠正方向。',
        '',
        `原因：${event.hold?.reason ?? ''}`,
        event.hold?.goal ? `原始目标：${event.hold.goal}` : '',
      ]
        .filter((line) => line !== '')
        .join('\n')
      steerOrFollowup(userNotice(message, 'drift-review', 'denied'), true)
    }
  }
  return { review: driftReviewFn, onEvent: deliverDriftEvent }
}
