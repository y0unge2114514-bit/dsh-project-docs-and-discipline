import * as store from './store.js'

export function describe(error) {
  if (error instanceof Error) return error.message
  return String(error)
}

export function sendJson(response, status, payload) {
  const body = `${JSON.stringify(payload)}\n`
  response.statusCode = status
  response.setHeader('content-type', 'application/json; charset=utf-8')
  response.setHeader('cache-control', 'no-store')
  response.end(body)
}

export async function readBody(request, limit) {
  const chunks = []
  let size = 0
  for await (const chunk of request) {
    size += chunk.length
    if (size > limit) throw new store.StoreError('invalid_input', '请求体过大')
    chunks.push(chunk)
  }
  const text = Buffer.concat(chunks).toString('utf8')
  if (text.trim() === '') return {}
  const parsed = JSON.parse(text)
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new store.StoreError('invalid_input', '请求体必须是 JSON 对象')
  }
  return parsed
}

export function fail(response, error) {
  if (error instanceof store.ConflictError) {
    sendJson(response, 409, {
      ok: false,
      error: error.code,
      message: error.message,
      ...(error.details ?? {}),
    })
    return
  }
  if (error instanceof store.NotFoundError) {
    sendJson(response, 404, { ok: false, error: error.code, message: error.message })
    return
  }
  if (error instanceof store.StoreError) {
    sendJson(response, 400, { ok: false, error: error.code, message: error.message })
    return
  }
  sendJson(response, 500, { ok: false, error: 'internal', message: describe(error) })
}
