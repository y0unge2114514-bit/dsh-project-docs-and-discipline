import fs from 'node:fs'

// One bounded cache per mounted store. Re-stat to detect external edits.
export function bindingReader(file) {
  let stamp, cached
  return () => {
    try {
      const stat = fs.statSync(file, { bigint: true, throwIfNoEntry: false })
      if (stat) {
        const key = `${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`
        if (key === stamp) return cached
        const parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          stamp = key
          cached = parsed
          return parsed
        }
      }
    } catch {
      // Unreadable bindings are not evidence of a previous selection.
    }
    stamp = cached = undefined
    return {}
  }
}

// Collapse concurrent scans; mutations during a scan require a trailing read.
export function serializedRefresh(load, publish) {
  let running
  let dirty = false
  async function drain() {
    try {
      do {
        dirty = false
        try {
          const value = await load()
          if (!dirty) publish(value)
        } catch {
          // Keep the last good snapshot; a later request retries.
        }
      } while (dirty)
    } finally {
      running = undefined
    }
  }
  return (invalidate = true) => {
    if (running) {
      if (invalidate) dirty = true
      return running
    }
    running = Promise.resolve().then(drain)
    return running
  }
}
