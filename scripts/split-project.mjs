#!/usr/bin/env node
/**
 * 把误归档的章节从一个项目文档搬到另一个项目文档。
 *
 * 为什么需要它：多个独立项目被写进了同一个项目（例如短视频《键语之间》与电子书
 * 调研全部躺在「数学教学 HTML 课件」项目的 COLLAB/WORKLOG 里），手动剪切有四个
 * 风险：切错段落、把代码块切断、改完忘留指针、重跑把正文复制两份。所以这里默认
 * dry-run，只在显式 --apply 时落盘，落盘前对两个文件都留 .bak，原处只留一行指针。
 *
 * 用法：
 *   node scripts/split-project.mjs --from teaching-area --doc collab/COLLAB.md \
 *     --to keyu-zhijian --match "/键语之间/" [--match "/电子书调研/"] [--apply] \
 *     [--create --title "示例短片" --root "<项目根目录>" --summary "一句话"]
 *
 * 不带 --apply 时只打印将要搬走的标题与字数，不动任何文件。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { mergeSections, parseSections, replaceWithPointers, selectSections, summarize } from '../lib/split-sections.js'
import { createProject, projectPaths, readDoc, writeDoc } from '../lib/store.js'

const PLUGIN_ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)))
const SEP = String.fromCharCode(92)

function defaultStore() {
  return ['D:', 'DSHworkingArea', '.dsh-docs'].join(SEP)
}

/** 被拆掉的段落原处留下的指针。刻意不含被匹配的关键词，避免重跑时又被当成待搬段落。 */
function pointerFor(section, target) {
  const heading = section.heading.replace(/^##\s+/, '')
  return `## ${heading}\n\n本节已移出到项目 \`${target.id}\`（${target.title}），原文见该项目的 ${target.doc}。`
}

function parseArgs(argv) {
  const options = { matches: [], apply: false, create: false, store: defaultStore() }
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    const next = () => {
      index += 1
      if (index >= argv.length) throw new Error(`${arg} 缺少取值`)
      return argv[index]
    }
    if (arg === '--from') options.from = next()
    else if (arg === '--doc') options.doc = next()
    else if (arg === '--to') options.to = next()
    else if (arg === '--match') options.matches.push(next())
    else if (arg === '--store') options.store = next()
    else if (arg === '--title') options.title = next()
    else if (arg === '--root') options.root = next()
    else if (arg === '--summary') options.summary = next()
    else if (arg === '--apply') options.apply = true
    else if (arg === '--create') options.create = true
    else if (arg === '--help' || arg === '-h') options.help = true
    else throw new Error(`不认识的参数：${arg}`)
  }
  return options
}

/** 把 `/键语之间/` 或 `键语之间` 都转成正则，转不了就当成字面量。 */
function toPattern(text) {
  const trimmed = String(text).trim()
  const slashed = /^\/(.*)\/([gimsuy]*)$/.exec(trimmed)
  if (slashed !== null) return new RegExp(slashed[1], slashed[2].replace(/g/, ''))
  return new RegExp(trimmed.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
}

function splitDocArgument(value) {
  const parts = String(value ?? '').split('/')
  if (parts.length !== 2) throw new Error('--doc 要写成 <kind>/<文件>.md，例如 collab/COLLAB.md')
  return { kind: parts[0], name: parts[1] }
}

function stamp() {
  return new Date().toISOString().replace(/[-:]/g, '').replace(/\..+$/, '').replace('T', '-')
}

function backupOf(file) {
  const target = `${file}.bak-${stamp()}`
  fs.copyFileSync(file, target)
  return target
}

const HELP = `把误归档的章节搬到它真正的项目文档里（默认只打印计划）

  --from <项目 id>      源项目
  --doc <kind>/<name>   源文档，例如 collab/COLLAB.md 或 project/PROJECT.md
  --to <项目 id>        目标项目
  --match <正则>        按二级标题选段，可重复；/x/ 或裸字符串都行
  --create              目标项目不存在时创建（需配合 --title）
  --title <标题>        新项目标题
  --root <目录>         新项目根目录
  --summary <一句话>    新项目摘要
  --store <目录>        文档库根（默认取 DSH_HOME 下的 project-docs 目录）
  --apply               真的写入；不给就只打印将要搬走的标题
`

async function main() {
  const options = parseArgs(process.argv.slice(2))
  if (options.help) {
    console.log(HELP)
    return 0
  }
  if (options.from === undefined || options.doc === undefined || options.to === undefined) {
    console.error('缺少必填参数：--from / --doc / --to')
    console.error(HELP)
    return 2
  }
  if (options.matches.length === 0) {
    console.error('缺少 --match：至少要给一个标题正则，否则不知道搬哪几节')
    return 2
  }

  const storeDir = options.store
  const source = splitDocArgument(options.doc)
  const patterns = options.matches.map(toPattern)

  const sourceDoc = await readDoc(storeDir, options.from, source.kind, source.name)
  const parsed = parseSections(sourceDoc.content)
  const picked = selectSections(parsed.sections, patterns)
  if (picked.length === 0) {
    console.log(`没有匹配到任何章节：${options.from}/${options.doc}`)
    console.log(`标题正则：${patterns.map((item) => String(item)).join('、')}`)
    return 0
  }

  const stats = summarize(picked)
  let targetTitle = options.title ?? options.to
  let targetExists
  try {
    const paths = projectPaths(storeDir, options.to)
    targetExists = fs.existsSync(paths.root)
  } catch {
    targetExists = false
  }
  if (targetExists) {
    try {
      const meta = JSON.parse(fs.readFileSync(path.join(projectPaths(storeDir, options.to).root, 'meta.json'), 'utf8'))
      if (typeof meta.title === 'string' && meta.title !== '') targetTitle = meta.title
    } catch {
      // 目标 meta.json 缺失或损坏时保留 options.title / options.to 推得的标题。
    }
  }

  console.log(`来源：${options.from} / ${options.doc}（${sourceDoc.content.split('\n').length} 行）`)
  console.log(`目标：${options.to}（${targetTitle}）${targetExists ? '已存在' : options.create ? '将新建' : '不存在'}`)
  console.log(`匹配：${patterns.map((item) => String(item)).join('、')}`)
  console.log(`将搬走 ${stats.sections} 节、${stats.lines} 行、${stats.chars} 字：`)
  for (const section of picked) console.log(`  - ${section.heading.replace(/^##\s+/, '')}`)

  if (options.apply !== true) {
    console.log('\n这是 dry-run，没有改动任何文件。确认无误后加 --apply 再跑一次。')
    if (targetExists === false && options.create !== true) {
      console.log('注意：目标项目还不存在，真正执行时请带 --create --title。')
    }
    return 0
  }

  if (targetExists === false) {
    if (options.create !== true) {
      console.error('目标项目不存在，且没有给 --create，已中止（没有改动任何文件）')
      return 1
    }
    await createProject(storeDir, {
      id: options.to,
      title: options.title ?? options.to,
      root: options.root ?? '',
      summary: options.summary ?? '',
    })
    console.log(`已创建项目 ${options.to}`)
  }

  const sourcePaths = projectPaths(storeDir, options.from)
  const sourceFile = path.join(sourcePaths.docs[source.kind], source.name)
  const sourceBackup = backupOf(sourceFile)

  const pointerTarget = { id: options.to, title: targetTitle, doc: options.doc }
  const nextSource = replaceWithPointers(
    sourceDoc.content,
    parsed,
    picked,
    (section) => pointerFor(section, pointerTarget),
  )
  await writeDoc(storeDir, options.from, source.kind, source.name, nextSource, sourceDoc.hash)
  console.log(`已改写源文档，原处留下指针（备份：${path.basename(sourceBackup)}）`)

  const targetPaths = projectPaths(storeDir, options.to)
  const targetFile = path.join(targetPaths.docs[source.kind], source.name)
  let targetContent = ''
  let targetHash
  if (fs.existsSync(targetFile)) {
    const existing = await readDoc(storeDir, options.to, source.kind, source.name)
    targetContent = existing.content
    targetHash = existing.hash
    backupOf(targetFile)
  }
  const merged = mergeSections(targetContent, picked, { from: options.from, doc: options.doc })
  await writeDoc(storeDir, options.to, source.kind, source.name, merged, targetHash)
  console.log(`已并入目标文档：${options.to}/${options.doc}（${merged.split('\n').length} 行）`)

  console.log('\n完成。建议紧接着跑一次 node scripts/privacy-scan.mjs 与 node test/test-split-sections.mjs。')
  console.log(`插件根目录（自检用）：${PLUGIN_ROOT}`)
  return 0
}

main().then(
  (code) => process.exit(code ?? 0),
  (error) => {
    console.error(`拆分失败：${error?.message ?? error}`)
    process.exit(1)
  },
)
