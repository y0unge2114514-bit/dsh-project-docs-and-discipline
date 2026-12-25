/**
 * host-compat — defensive boundary between this plugin and the DSH host.
 *
 * DSH is an app we do not control. When a major update renames a service,
 * changes a registration signature or throws from an event listener, the
 * failure should stay local to that capability: core document tools keep
 * working, and `project_docs status.host_compat` says what degraded.
 *
 * No third-party dependencies. Pure functions plus a small diagnostics
 * ledger; all functions are safe to call with a partial/fake ctx.
 */

function errorMessage(error) {
  if (error instanceof Error) return error.message || String(error)
  return String(error ?? 'unknown error')
}

function thenable(value) {
  return value !== null && typeof value === 'object' && typeof value.then === 'function'
}

export function createHostCompat(options = {}) {
  const limit = Number.isFinite(options.limit) && options.limit > 0 ? Math.floor(options.limit) : 50
  const logger = options.logger && typeof options.logger === 'object' ? options.logger : null
  const entries = []

  function record(capability, status, reason = '') {
    const key = String(capability || 'unknown')
    const entry = { capability: key, status: String(status || 'unknown'), reason: String(reason || ''), at: new Date().toISOString() }
    const index = entries.findIndex((item) => item.capability === key)
    if (index >= 0) entries.splice(index, 1)
    entries.push(entry)
    while (entries.length > limit) entries.shift()
    if (status !== 'ok' && logger && typeof logger.warn === 'function') {
      try { logger.warn(`[project-docs] host capability ${key} ${entry.status}: ${entry.reason}`) } catch { /* logging must never break the guard */ }
    }
    return entry
  }

  function snapshot() {
    return entries.map((item) => ({ ...item }))
  }

  return { record, snapshot, limit }
}

function resolveCompat(compat) {
  return compat && typeof compat.record === 'function' ? compat : createHostCompat()
}

function runEffect(ctx, fn, label) {
  if (ctx && typeof ctx.effect === 'function') return ctx.effect(fn, label)
  return fn()
}

/** Read a host service; never throws. Returns { ok, service?, reason? }. */
export function safeGet(ctx, name, validate, compat) {
  const c = resolveCompat(compat)
  const capability = `get:${name}`
  try {
    if (!ctx || typeof ctx.get !== 'function') {
      const reason = 'ctx.get is not a function'
      c.record(capability, 'unavailable', reason)
      return { ok: false, reason }
    }
    const service = ctx.get(name)
    if (service === undefined || service === null) {
      const reason = `${name} service unavailable`
      c.record(capability, 'unavailable', reason)
      return { ok: false, reason }
    }
    if (typeof validate === 'function') {
      let valid = false
      try { valid = validate(service) === true } catch (error) {
        const reason = `validate ${name} threw: ${errorMessage(error)}`
        c.record(capability, 'unavailable', reason)
        return { ok: false, reason }
      }
      if (!valid) {
        const reason = `${name} failed validate check`
        c.record(capability, 'unavailable', reason)
        return { ok: false, reason }
      }
    }
    c.record(capability, 'ok', '')
    return { ok: true, service }
  } catch (error) {
    const reason = errorMessage(error)
    c.record(capability, 'unavailable', reason)
    return { ok: false, reason }
  }
}

/** Run a sync or async call; sync throws return fallback synchronously, async rejections resolve fallback. */
export function safeCall(label, fn, fallback, compat) {
  const c = resolveCompat(compat)
  const capability = String(label || 'safeCall')
  try {
    const value = fn()
    if (thenable(value)) {
      return value.then(
        (resolved) => resolved,
        (error) => {
          c.record(capability, 'degraded', errorMessage(error))
          return fallback
        },
      )
    }
    return value
  } catch (error) {
    c.record(capability, 'degraded', errorMessage(error))
    return fallback
  }
}

/** Register one tool; a duplicate/invalid tool only loses that tool. */
export function safeRegisterTool(ctx, definition, compat, label) {
  const c = resolveCompat(compat)
  const name = definition && definition.name ? definition.name : 'unknown'
  const capability = `tools.register:${name}`
  try {
    if (!ctx || !ctx.tools || typeof ctx.tools.register !== 'function') {
      throw new Error('ctx.tools.register is not a function')
    }
    const dispose = runEffect(ctx, () => ctx.tools.register(definition), label || `project-docs: ${name}`)
    c.record(capability, 'ok', '')
    return { ok: true, dispose }
  } catch (error) {
    const reason = errorMessage(error)
    c.record(capability, 'degraded', reason)
    return { ok: false, reason }
  }
}

/**
 * Register a tool guard; missing/renamed tools.guard degrades to no guard but never throws.
 *
 * Returns a disposer function (not a result object) because every call site is
 * written as `ctx.effect(() => safeGuard(...))`. Cordis rejects a non-function
 * effect result with `TypeError: Invalid effect`, which would abort plugin load.
 */
export function safeGuard(ctx, label, guard, compat) {
  const c = resolveCompat(compat)
  const capability = 'tools.guard'
  try {
    if (!ctx || !ctx.tools || typeof ctx.tools.guard !== 'function') {
      throw new Error('ctx.tools.guard is not a function')
    }
    const wrapped = (execution) => {
      try {
        return typeof guard === 'function' ? guard(execution) : undefined
      } catch (error) {
        c.record(`tools.guard:${label || 'unnamed'}`, 'degraded', errorMessage(error))
        return undefined
      }
    }
    const dispose = runEffect(ctx, () => ctx.tools.guard(wrapped), label || 'project-docs: guard')
    c.record(capability, 'ok', '')
    return typeof dispose === 'function' ? dispose : () => {}
  } catch (error) {
    const reason = errorMessage(error)
    c.record(capability, 'degraded', reason)
    return () => {}
  }
}

/** Register the HTTP panel route; missing webServer or duplicate route only loses the panel. */
export function safeRegisterRoute(ctx, route, compat, label) {
  const c = resolveCompat(compat)
  const capability = 'webServer.register'
  try {
    if (!ctx || !ctx.webServer || typeof ctx.webServer.register !== 'function') {
      throw new Error('ctx.webServer.register is not a function')
    }
    const dispose = runEffect(ctx, () => ctx.webServer.register(route), label || 'project-docs: routes')
    c.record(capability, 'ok', '')
    return { ok: true, dispose }
  } catch (error) {
    const reason = errorMessage(error)
    c.record(capability, 'degraded', reason)
    return { ok: false, reason }
  }
}

/** Register a system-prompt section; missing/invalid section only loses prompt injection. */
export function safeSection(systemPrompt, spec, compat, ctx) {
  const c = resolveCompat(compat)
  const capability = 'systemPrompt.section'
  try {
    if (!systemPrompt || typeof systemPrompt.section !== 'function') {
      throw new Error('systemPrompt.section is not a function')
    }
    const dispose = ctx && typeof ctx.effect === 'function'
      ? ctx.effect(() => systemPrompt.section(spec), `project-docs: section ${spec?.name || ''}`)
      : systemPrompt.section(spec)
    c.record(capability, 'ok', '')
    return { ok: true, dispose }
  } catch (error) {
    const reason = errorMessage(error)
    c.record(capability, 'degraded', reason)
    return { ok: false, reason }
  }
}

/**
 * Register an event listener whose failure must not reach the host.
 *
 * Waterfall events pass `(payload, next)`: if our handler throws before
 * calling next, we call next once and return its result. If it already
 * called next, we never call it again. Ordinary events just swallow.
 */
export function safeOn(ctx, event, handler, compat) {
  const c = resolveCompat(compat)
  const capability = `event:${event}`
  const wrapped = (...args) => {
    const last = args.length > 0 ? args[args.length - 1] : undefined
    const next = typeof last === 'function' ? last : undefined
    let nextCalled = false
    let nextResult
    const guardedNext = next
      ? (...nextArgs) => {
          nextCalled = true
          nextResult = next(...nextArgs)
          return nextResult
        }
      : undefined
    const callArgs = next ? [...args.slice(0, -1), guardedNext] : args

    const callNextOnce = () => {
      if (!next || nextCalled) return nextCalled ? nextResult : undefined
      nextCalled = true
      try {
        nextResult = next()
      } catch (error) {
        c.record(capability, 'degraded', errorMessage(error))
        return undefined
      }
      if (thenable(nextResult)) {
        return nextResult.then(undefined, (error) => {
          c.record(capability, 'degraded', errorMessage(error))
          return undefined
        })
      }
      return nextResult
    }

    let result
    try {
      result = typeof handler === 'function' ? handler(...callArgs) : undefined
    } catch (error) {
      c.record(capability, 'degraded', errorMessage(error))
      return callNextOnce()
    }
    if (thenable(result)) {
      return result.then(undefined, (error) => {
        c.record(capability, 'degraded', errorMessage(error))
        return callNextOnce()
      })
    }
    return result
  }

  if (!ctx || typeof ctx.on !== 'function') {
    c.record(capability, 'degraded', 'ctx.on is not a function')
    wrapped.dispose = () => {}
    return wrapped
  }

  try {
    const dispose = ctx.on(event, wrapped)
    wrapped.dispose = typeof dispose === 'function' ? dispose : () => {}
    c.record(capability, 'ok', '')
  } catch (error) {
    wrapped.dispose = () => {}
    c.record(capability, 'degraded', errorMessage(error))
  }
  return wrapped
}
