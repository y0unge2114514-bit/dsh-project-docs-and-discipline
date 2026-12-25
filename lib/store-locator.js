/**
 * Stable locator for the project-docs store.
 *
 * A profile reset (DSH desktop fatal recovery rewrites cordis.patch.yml) drops
 * the plugin's configured storeDir. Without a pointer the plugin silently
 * starts against an empty default store, which looks like total memory loss.
 * This module records the last explicitly configured store in a location that
 * survives profile resets and falls back to it only when the plugin is running
 * on its default store and that default store has no projects yet.
 *
 * The pointer never overrides an explicit storeDir: changing the configured
 * store always wins and updates the pointer.
 *
 * @module @local/dsh-project-docs/store-locator
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const POINTER_FILENAME = 'project-docs-store.json'

export function defaultStoreDir(options = {}) {
  const env = options.env ?? process.env
  const cwd = options.cwd ?? process.cwd()
  return path.resolve(env.DSH_HOME ?? cwd, 'project-docs')
}

export function pointerFile(options = {}) {
  const env = options.env ?? process.env
  if (typeof env.DSH_PROJECT_DOCS_POINTER === 'string' && env.DSH_PROJECT_DOCS_POINTER.trim() !== '') {
    return path.resolve(env.DSH_PROJECT_DOCS_POINTER.trim())
  }
  const home = options.home ?? os.homedir()
  return path.join(home, '.dsh', POINTER_FILENAME)
}

export function readPointer(file) {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (parsed === null || typeof parsed !== 'object') return null
    if (typeof parsed.storeDir !== 'string' || parsed.storeDir.trim() === '') return null
    return {
      storeDir: path.resolve(parsed.storeDir.trim()),
      updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : '',
    }
  } catch {
    return null
  }
}

export function writePointer(file, storeDir) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    const payload = {
      storeDir: path.resolve(storeDir),
      updatedAt: new Date().toISOString(),
    }
    fs.writeFileSync(file, `${JSON.stringify(payload, null, 2)}\n`, 'utf8')
    return true
  } catch {
    return false
  }
}

export function hasProjects(storeDir) {
  try {
    const entries = fs.readdirSync(path.join(storeDir, 'projects'), { withFileTypes: true })
    return entries.some((entry) => entry.isDirectory())
  } catch {
    return false
  }
}

/**
 * Resolve the effective store directory.
 *
 * - explicit config.storeDir: always honored, and recorded to the pointer.
 * - missing config.storeDir: use the pointer store only when the default store
 *   has no projects and the pointer store does; otherwise use the default.
 */
export function resolveStoreDir(config, options = {}) {
  const source = config !== null && typeof config === 'object' ? config : {}
  const explicit = typeof source.storeDir === 'string' && source.storeDir.trim() !== ''
  const defaultDir = defaultStoreDir(options)
  const file = pointerFile(options)

  if (explicit) {
    const storeDir = path.resolve(source.storeDir.trim())
    writePointer(file, storeDir)
    return { storeDir, source: 'config', pointerFile: file }
  }

  const pointer = readPointer(file)
  if (pointer && pointer.storeDir !== defaultDir && !hasProjects(defaultDir) && hasProjects(pointer.storeDir)) {
    return { storeDir: pointer.storeDir, source: 'pointer', pointerFile: file, fallbackFrom: defaultDir }
  }

  return { storeDir: defaultDir, source: 'default', pointerFile: file }
}
