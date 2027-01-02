import { randomUUID } from 'node:crypto'

function validPath(value) {
  return typeof value === 'string' && value.length <= 512 && value.split('/').every(part =>
    part && part !== '.' && part !== '..' && !/[.: ]$/.test(part) && !part.includes(String.fromCharCode(92)) && !part.includes(':') && !part.includes(String.fromCharCode(0)))
}

export function nestedEditPath(code) {
  const prefix = 'inspect(await tools.edit('
  if (typeof code !== 'string' || code.length > 32000 || !code.startsWith(prefix) || !code.endsWith('))')) return null
  let input
  try { input = JSON.parse(code.slice(prefix.length, -2)) } catch { return null }
  if (!input || code !== `${prefix}${JSON.stringify(input)}))`) return null
  if (!validPath(input.file_path) || typeof input.old_string !== 'string' || typeof input.new_string !== 'string') return null
  return Object.keys(input).length === 3 ? input.file_path : null
}

export function createMandates(now = Date.now) {
  const records = new Map()
  const current = ({ id, grant, project }) => {
    const row = records.get(id)
    if (!row || !['running', 'paused'].includes(row.status)) return row
    const time = now()
    if (time >= row.until) row.status = 'expired'
    else if (!grant || row.grantId !== grant.grantId || grant.expiresAt <= time || project !== row.project || !row.scopes.every(s => grant.scopes.includes(s))) row.status = 'invalidated'
    else return row
    row.revision = randomUUID()
    return row
  }
  const view = ctx => {
    const row = current(ctx)
    return row ? structuredClone(row) : null
  }
  function control(ctx, input) {
    const row = current(ctx)
    const { id, project, grant } = ctx
    const { action, revision, goal, until, maxSteps, maxFailures, scopes, paths } = input
    const reject = error => ({ ok: false, error, state: view(ctx) })
    if (row ? revision !== row.revision : revision != null) return reject('stale_revision')
    if (action === 'start') {
      if (row && ['running', 'paused'].includes(row.status)) return reject('already_active')
      if (!id || !project || input.project !== project || !grant?.grantId || input.grantId !== grant.grantId) return reject('binding_or_grant')
      if (!Number.isSafeInteger(until) || until <= now() || !(until <= grant.expiresAt)) return reject('deadline')
      if (typeof goal !== 'string' || !goal.trim() || goal.length > 500 || ![maxSteps, maxFailures].every(n => Number.isSafeInteger(n) && n > 0 && n <= 10000)) return reject('invalid_budget')
      if (!Array.isArray(scopes) || scopes.length !== 1 || scopes[0] !== 'edit' || !grant.scopes.includes('edit')) return reject('scope')
      if (!Array.isArray(paths) || !paths.length || paths.length > 50 || !paths.every(validPath)) return reject('paths')
      if (input.nestedEdit === true && !grant.scopes.includes('shell')) return reject('scope')
      records.set(id, { revision: randomUUID(), nestedEdit: input.nestedEdit === true, grantId: grant.grantId, project, goal: goal.trim(), startedAt: now(), until, maxSteps, maxFailures, scopes: [...scopes], paths: [...paths], files: [], steps: 0, failures: 0, status: 'running' })
    } else {
      if (!row) return reject('missing')
      if (action === 'exit' && row.status === 'revoked') {
        records.delete(id)
        return { ok: true, state: null }
      }
      if (action === 'pause' && row.status === 'running') row.status = 'paused'
      else if (action === 'resume' && row.status === 'paused') row.status = 'running'
      else if (action === 'revoke' && row.status !== 'revoked') row.status = 'revoked'
      else return reject('invalid_transition')
      row.revision = randomUUID()
    }
    return { ok: true, state: view(ctx) }
  }
  function block(ctx, scopes, file) {
    const row = current(ctx)
    if (!row || !scopes.length) return undefined
    if (row.status !== 'running') return `托管已中止（${row.status}）`
    if (!scopes.every(s => row.scopes.includes(s)) || !validPath(file) || !row.paths.some(p => file === p || file.startsWith(p + '/'))) return '超出托管范围'
  }
  function step(ctx) {
    const row = current(ctx)
    if (row?.status !== 'running') return
    if (row.steps < row.maxSteps) row.steps++
    else { row.status = 'exhausted'; row.revision = randomUUID() }
  }
  function result(ctx, revision, { failed, file }) {
    const row = current(ctx)
    if (row?.status !== 'running' || revision !== row.revision) return
    if (failed) {
      row.failures++
      if (row.failures >= row.maxFailures) {
        row.status = 'exhausted'
        row.revision = randomUUID()
      }
    } else if (file && !block(ctx, ['edit'], file) && !row.files.includes(file) && row.files.length < 100) {
      row.files.push(file)
    }
  }
  return { has: id => records.has(id), control, view, block, step, result, dispose: id => records.delete(id) }
}
