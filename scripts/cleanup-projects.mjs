#!/usr/bin/env node
/**
 * 项目库清理：给「总览」项目打 overview 标记、删掉确认是空壳的项目目录。
 *
 * 为什么需要它：总览项目的 root 常常是十几个项目的父目录，路径匹配会把子项目里
 * 开的会话统统算进总览（历史上十个项目就这样被并进了一个文档库）；空壳项目则是
 * 建了名字却没 root、没文档的残留，只会在项目栏里占位。
 *
 * 默认 dry-run，只打印计划，--apply 才动文件。删项目前逐项校验：没有文档、
 * 没有留言、没有工具、没有认领，否则拒绝删除——库里的东西不能靠「看起来是空的」。
 * 没有 project.json 的残目录同样要 --allow-corrupt，并且**先整目录备份再删**。
 *
 * 用法：
 *   node scripts/cleanup-projects.mjs --store <库目录> --mark-overview <项目id> --delete <项目id> [--delete ...]
 *   node scripts/cleanup-projects.mjs ... --apply [--allow-corrupt]
 */
import { cp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'

const args = process.argv.slice(2)

function flag(name) {
  return args.includes(name)
}

function values(name) {
  const list = []
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] === name && typeof args[index + 1] === 'string') list.push(args[index + 1])
  }
  return list
}

function usage() {
  console.log('用法: node scripts/cleanup-projects.mjs --store <库目录> --mark-overview <id> --delete <id> [--apply] [--allow-corrupt]')
}

if (flag('--help') || args.length === 0) {
  usage()
  process.exit(0)
}

const storeArg = values('--store')[0]
if (storeArg === undefined) {
  usage()
  process.exit(1)
}
const storeDir = path.resolve(storeArg)
const markOverview = values('--mark-overview')
const toDelete = values('--delete')
const apply = flag('--apply')
const allowCorrupt = flag('--allow-corrupt')

async function countFiles(dir) {
  try {
    const entries = await readdir(dir, { withFileTypes: true })
    let total = 0
    for (const entry of entries) {
      if (entry.isDirectory()) total += await countFiles(path.join(dir, entry.name))
      else total += 1
    }
    return total
  } catch {
    return 0
  }
}

async function projectState(id) {
  const root = path.join(storeDir, 'projects', id)
  const metaPath = path.join(root, 'project.json')
  let meta
  try {
    meta = JSON.parse(await readFile(metaPath, 'utf8'))
  } catch {
    meta = undefined
  }
  let exists = true
  try {
    await readdir(root)
  } catch {
    exists = false
  }
  if (!exists) return undefined
  const docs =
    (await countFiles(path.join(root, 'docs', 'project'))) +
    (await countFiles(path.join(root, 'docs', 'collab'))) +
    (await countFiles(path.join(root, 'docs', 'credential')))
  const boards = (await countFiles(path.join(root, 'board', 'human'))) + (await countFiles(path.join(root, 'board', 'agent')))
  const tools = await countFiles(path.join(root, 'tools'))
  const claims = await countFiles(path.join(root, 'claims'))
  const evidence = await countFiles(path.join(root, 'evidence'))
  // 没有 project.json 的目录不是空壳的同义词：库里可能躺着取证记录或一篇
  // 连项目元数据都丢了的工作日志。这种「残目录」按原样列出来，删之前先备份。
  const corrupt = meta === undefined
  const title = corrupt ? id : typeof meta.title === 'string' && meta.title !== '' ? meta.title : id
  return {
    id,
    root,
    metaPath,
    meta: corrupt ? { id, title, root: '', corrupt: true } : meta,
    docs,
    boards,
    tools,
    claims,
    evidence,
    corrupt,
  }
}

const problems = []
const plans = []

for (const id of markOverview) {
  const state = await projectState(id)
  if (state === undefined) {
    problems.push(`总览标记失败：项目 ${id} 不存在（没有 project.json）`)
    continue
  }
  if (state.meta.overview === true) {
    console.log(`跳过 ${id}：已经是总览标记`)
    continue
  }
  plans.push({ kind: 'overview', id, state })
}

for (const id of toDelete) {
  const state = await projectState(id)
  if (state === undefined) {
    problems.push(`删除失败：项目 ${id} 不存在`)
    continue
  }
  const nonEmpty = []
  if (state.docs > 0) nonEmpty.push(`文档 ${state.docs} 个`)
  if (state.boards > 0) nonEmpty.push(`留言 ${state.boards} 条`)
  if (state.tools > 0) nonEmpty.push(`工具 ${state.tools} 个`)
  if (state.claims > 0) nonEmpty.push(`认领 ${state.claims} 条`)
  if (state.evidence > 0) nonEmpty.push(`取证记录 ${state.evidence} 份`)
  if (state.corrupt && !allowCorrupt) {
    problems.push(`拒绝删除 ${id}：目录里没有 project.json（残目录），确认要删请加 --allow-corrupt`)
    continue
  }
  if (nonEmpty.length > 0 && !allowCorrupt) {
    problems.push(`拒绝删除 ${id}：仍有 ${nonEmpty.join('、')}——空壳才删（确要删加 --allow-corrupt，会先备份）`)
    continue
  }
  plans.push({ kind: 'delete', id, state, nonEmpty })
}

for (const plan of plans) {
  if (plan.kind === 'overview') {
    console.log(`将标记总览：${plan.id}（root=${plan.state.meta.root || '空'}）`)
  } else {
    const note = plan.nonEmpty.length > 0 ? `，内含 ${plan.nonEmpty.join('、')}` : ''
    console.log(`将删除：${plan.id}（标题=${plan.state.meta.title ?? plan.id}，root=${plan.state.meta.root || '空'}${note}）`)
  }
}

if (problems.length > 0) {
  for (const problem of problems) console.log(`✗ ${problem}`)
  process.exit(1)
}

if (plans.length === 0) {
  console.log('没有需要处理的项目')
  process.exit(0)
}

if (!apply) {
  console.log(`\n共 ${plans.length} 项待处理（dry-run，未改动任何文件；加 --apply 生效）`)
  process.exit(0)
}

for (const plan of plans) {
  if (plan.kind === 'overview') {
    const next = { ...plan.state.meta, overview: true }
    await writeFile(plan.state.metaPath, `${JSON.stringify(next, null, 2)}\n`, 'utf8')
    console.log(`✓ 已标记总览：${plan.id}`)
  } else {
    // 删之前整目录复制到备份区：残目录里可能躺着取证记录或丢了元数据的工作日志，
    // 「从项目栏消失」和「内容消失」是两件事，只做前者。
    const stamp = new Date().toISOString().replace(/[:.]/g, '-')
    const backup = path.join(storeDir, '.backups', 'removed-projects', `${stamp}-${plan.id}`)
    await mkdir(path.dirname(backup), { recursive: true })
    await cp(plan.state.root, backup, { recursive: true })
    await rm(plan.state.root, { recursive: true, force: true })
    console.log(`✓ 已移除：${plan.id}（备份：${backup}）`)
  }
}

console.log(`\n完成：${plans.length} 项`)
