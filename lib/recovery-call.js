// Recognise one complete JSON-literal invocation, never arbitrary JS fragments.
// The actual execution, shell grant, and user-defined rules retain the original call.
const actions = new Map([
  ['retro_report', ['attempts', 'hypothesis', 'next_approach']],
  ['trace_report', ['project', 'rule_id', 'trigger_id', 'target', 'evidence']],
  ['drift_review', []],
  ['drift_appeal', ['reason']],
  ['claim_work', ['project', 'agent', 'scope', 'claim_id', 'progress', 'next_step']],
  ['bind_project', ['project']],
])

export function docBootstrap(project, kind) {
  const doc_name = kind === 'project' ? 'PROJECT.md' : 'COLLAB.md'
  const args = { action: 'read_doc', project, kind, doc_name }
  return `inspect(await tools.project_docs(${JSON.stringify(args)}))`
}

export function recoveryCall(code) {
  if (typeof code !== 'string' || code.length > 32000 || !code.endsWith('))')) return null
  for (const name of ['project_docs', 'project_docs_write']) {
    const prefix = `inspect(await tools.${name}(`
    if (!code.startsWith(prefix)) continue
    let args
    try { args = JSON.parse(code.slice(prefix.length, -2)) } catch { return null }
    if (!args || typeof args.action !== 'string' || code !== `${prefix}${JSON.stringify(args)}))`) return null
    if (name === 'project_docs') {
      if (['status', 'list_projects'].includes(args.action) && Object.keys(args).length === 1) return { name, arguments: args }
      if (args.action === 'list_claims' && typeof args.project === 'string' && Object.keys(args).length === 2) return { name, arguments: args }
      if (typeof args.project !== 'string' || !['project', 'collab'].includes(args.kind)) return null
      if (code !== docBootstrap(args.project, args.kind)) return null
    } else {
      const keys = actions.get(args.action)
      if (!keys || !Object.keys(args).every(key => key === 'action' || (keys.includes(key) && typeof args[key] === 'string'))) return null
      if (['trace_report', 'claim_work', 'bind_project'].includes(args.action) && !args.project) return null
    }
    return { name, arguments: args }
  }
  return null
}
