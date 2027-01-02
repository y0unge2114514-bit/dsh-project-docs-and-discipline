import fs from 'node:fs/promises'

function stamp({ dev, ino, size, mtimeNs, ctimeNs }) {
  return `${dev}:${ino}:${size}:${mtimeNs}:${ctimeNs}`
}

// Cache only a stable snapshot. The path may have been replaced while the old
// handle was being read; the next lookup checks the current path independently.
export function jsonlSnapshot(build, { maxFiles = 1, maxBytes = Infinity } = {}) {
  const cache = new Map()
  return async file => {
    try {
      const current = await fs.stat(file, { bigint: true })
      const known = cache.get(file)
      if (known?.stamp === stamp(current)) return structuredClone(known.value)
      cache.delete(file)
      const handle = await fs.open(file, 'r')
      try {
        const before = await handle.stat({ bigint: true })
        const value = await build(handle)
        if (before.size <= maxBytes && stamp(before) === stamp(await handle.stat({ bigint: true }))) {
          cache.set(file, { stamp: stamp(before), value })
          while (cache.size > maxFiles) cache.delete(cache.keys().next().value)
          return structuredClone(value)
        }
        return value
      } finally {
        await handle.close()
      }
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
      cache.delete(file)
      return build(null)
    }
  }
}
