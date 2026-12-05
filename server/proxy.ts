import { Readable } from 'node:stream'
import { DAV_METHODS, davAccount, davAuthorization, davListingBody, davSegments, davTargetBase, davUrl, pathStartsWith } from '../shared/dav-paths.js'
import type { DavMethod } from '../shared/dav-paths.js'
import type { ProxyConfig } from './config.js'
import { AddressDenied } from './upstream.js'
import type { SendUpstream } from './upstream.js'
import type { AccountStore } from './account-store.js'

const listingLimit = 4 * 1024 * 1024
const etag = /^"[!#-~-ÿ]*"$/u
const date = /^[A-Za-z]{3}, \d{2} [A-Za-z]{3} \d{4} \d{2}:\d{2}:\d{2} GMT$/u
const methods = new Set<string>(DAV_METHODS)

class ProxyError extends Error {
  constructor(readonly status: number, message: string) { super(message) }
}

function error(status: number, text: string, extra: Record<string, string> = {}) {
  return new Response(text, { status, headers: {
    'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', ...extra,
  } })
}

function lengthOf(value: string | null | undefined) {
  return value && /^\d+$/u.test(value) ? Number(value) : undefined
}

function limitedBody(body: ReadableStream<Uint8Array>, maximum: number, signal: AbortSignal, onLimit: () => void) {
  return (async function* () {
    const reader = body.getReader()
    const cancel = () => { void reader.cancel(signal.reason).catch(() => undefined) }
    signal.addEventListener('abort', cancel, { once: true })
    let total = 0
    try {
      for (;;) {
        signal.throwIfAborted()
        const chunk = await reader.read()
        signal.throwIfAborted()
        if (chunk.done) return
        total += chunk.value.byteLength
        if (total > maximum) {
          onLimit()
          throw new ProxyError(413, 'Request body exceeds the proxy limit.')
        }
        yield chunk.value
      }
    } finally {
      signal.removeEventListener('abort', cancel)
      await reader.cancel().catch(() => undefined)
    }
  })()
}

function writeHeaders(headers: Headers, method: DavMethod, authorization: string | null) {
  if (!authorization || authorization.length > 4096 || !/^Basic [A-Za-z0-9+/]+={0,2}$/u.test(authorization)) {
    throw new ProxyError(400, 'A WebDAV username and app password are required.')
  }
  // Request identity upstream, including for GET and HEAD, regardless of the browser's encodings.
  const result: Record<string, string> = { authorization, 'accept-encoding': 'identity' }
  if (method === 'PROPFIND') {
    const depth = headers.get('Depth')
    if (depth !== '0' && depth !== '1') throw new ProxyError(400, 'WebDAV depth must be 0 or 1.')
    result.depth = depth
    result['content-type'] = 'application/xml; charset=utf-8'
  }
  if (method === 'PUT' || method === 'DELETE') {
    const match = headers.get('If-Match')
    const none = headers.get('If-None-Match')
    const modified = headers.get('If-Unmodified-Since')
    const count = Number(!!match) + Number(!!none) + Number(!!modified)
    if (count !== 1 || (match && match !== '*' && !etag.test(match)) ||
      (none && (none !== '*' || method !== 'PUT')) || (modified && !date.test(modified))) {
      throw new ProxyError(428, 'A valid WebDAV write precondition is required.')
    }
    if (match) result['if-match'] = match
    if (none) result['if-none-match'] = none
    if (modified) result['if-unmodified-since'] = modified
  }
  if (method === 'PUT') result['content-type'] = headers.get('Content-Type') || 'application/octet-stream'
  return result
}

function upstreamValue(value: string | string[] | undefined) {
  return typeof value === 'string' ? value : undefined
}

function allowsOrigin(request: Request, origin: string) {
  const declared = request.headers.get('Origin')
  const site = request.headers.get('Sec-Fetch-Site')
  if (site && site !== 'same-origin') return false
  if (declared !== null) return declared === origin
  return request.method === 'GET' || request.method === 'HEAD'
}

function outputStream(body: AsyncIterable<Uint8Array>, maximum: number, finish: () => void) {
  const iterator = body[Symbol.asyncIterator]()
  let received = 0
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const chunk = await iterator.next()
        if (chunk.done) {
          finish()
          controller.close()
          return
        }
        received += chunk.value.byteLength
        if (received > maximum) throw new Error('WebDAV response exceeded its byte limit.')
        controller.enqueue(chunk.value)
      } catch {
        finish()
        await iterator.return?.().catch(() => undefined)
        controller.error(new Error('The WebDAV response was interrupted.'))
      }
    },
    async cancel() {
      finish()
      await iterator.return?.().catch(() => undefined)
    },
  })
}

export function createProxy(config: ProxyConfig, send: SendUpstream, account: AccountStore) {
  let minute = -1
  let requests = 0
  let active = 0

  return async (request: Request): Promise<Response> => {
    if (!methods.has(request.method)) return error(405, 'WebDAV method denied.', { Allow: DAV_METHODS.join(', ') })
    if (!allowsOrigin(request, config.origin)) return error(403, 'WebDAV proxy requires a same-origin request.')

    const method = request.method as DavMethod
    const query = new URL(request.url).searchParams
    if (query.getAll('target').length !== 1 || query.getAll('path').length !== 1 || Array.from(query).length !== 2) {
      return error(400, 'A proxy target and resource path are required.')
    }
    const target = config.targets.get(query.get('target')!)
    if (!target) return error(404, 'WebDAV proxy target is unavailable.')
    if (request.headers.get(davTargetBase) !== target.baseUrl) return error(403, 'The WebDAV target configuration changed.')
    const rawPath = query.get('path')!
    let destination: URL
    let parts: string[]
    try {
      parts = davSegments(rawPath)
      if (!pathStartsWith(parts, target.rootSegments)) return error(403, 'The resource is outside the configured root.')
      if (method === 'DELETE' && parts.length === target.rootSegments.length) {
        return error(403, 'The configured WebDAV root cannot be deleted.')
      }
      destination = davUrl(target.endpoint.origin, [...davSegments(target.endpoint.pathname, true), ...parts],
        rawPath.endsWith('/'))
    } catch {
      return error(400, 'Invalid WebDAV resource path.')
    }

    const now = Math.floor(Date.now() / 60_000)
    if (now !== minute) {
      minute = now
      requests = 0
    }
    if (requests >= config.requestsPerMinute || active >= config.concurrentRequests) {
      return error(429, 'Too many WebDAV requests. Try again shortly.', { 'Retry-After': '5' })
    }
    requests += 1
    active += 1
    const controller = new AbortController()
    const timeout = AbortSignal.timeout(config.timeoutMs)
    const signal = AbortSignal.any([controller.signal, request.signal, timeout])
    let limitExceeded = false
    let streaming = false
    let released = false
    const finish = () => {
      if (released) return
      released = true
      active -= 1
      timeout.removeEventListener('abort', finish)
      request.signal.removeEventListener('abort', finish)
      controller.abort()
    }
    timeout.addEventListener('abort', finish, { once: true })
    request.signal.addEventListener('abort', finish, { once: true })
    try {
      let authorization = request.headers.get(davAuthorization)
      if (request.headers.has(davAccount)) {
        if (request.headers.get(davAccount) !== '1' || authorization !== null) {
          return error(400, 'Choose one WebDAV credential source.')
        }
        const saved = account.webdav
        if (!saved || saved.proxyTarget !== target.id || saved.baseUrl !== target.baseUrl) {
          return error(403, 'The saved WebDAV account does not cover this workspace.')
        }
        const savedRoot = davSegments(saved.rootPath)
        if (!pathStartsWith(parts, savedRoot) || (method === 'DELETE' && parts.length === savedRoot.length)) {
          return error(403, 'The saved WebDAV account does not cover this operation.')
        }
        const password = account.readWebDAVPassword()
        if (!password) return error(403, 'The saved WebDAV account is unavailable.')
        authorization = 'Basic ' + Buffer.from(saved.username + ':' + password).toString('base64')
      }
      const headers = writeHeaders(request.headers, method, authorization)
      const uploadLimit = method === 'PROPFIND' ? 16 * 1024 : config.maxFileBytes
      const length = lengthOf(request.headers.get('Content-Length'))
      if (length !== undefined && length > uploadLimit) return error(413, 'Request body exceeds the proxy limit.')
      let body: string | Readable | undefined
      if (method === 'PUT' || method === 'PROPFIND') {
        const checked = request.body && limitedBody(request.body, uploadLimit, signal, () => {
          limitExceeded = true
          controller.abort()
        })
        if (method === 'PROPFIND') {
          // The upstream receives a fixed property query instead of client-supplied XML.
          if (checked) for await (const _chunk of checked) signal.throwIfAborted()
          body = davListingBody
        } else {
          body = checked ? Readable.from(checked) : undefined
          if (length !== undefined) headers['content-length'] = String(length)
        }
      } else {
        const bodylessError = () => new ProxyError(400, 'This WebDAV method does not accept a request body.')
        if (length !== undefined && length > 0) throw bodylessError()
        // A Node adapter may represent a bodyless DELETE or MKCOL as an empty stream.
        if (request.body) {
          for await (const _chunk of limitedBody(request.body, 0, signal, () => { throw bodylessError() })) {
            signal.throwIfAborted()
          }
        }
      }

      const upstream = await send(target, destination, { method, headers, body, signal,
        headersTimeout: config.timeoutMs, bodyTimeout: config.timeoutMs })
      const status = upstream.statusCode
      if (status < 200 || (status >= 300 && status < 400)) {
        upstream.body.destroy()
        return error(502, 'Unexpected WebDAV upstream response.')
      }

      const responseHeaders = new Headers({
        'Cache-Control': 'no-store',
        'Content-Disposition': 'attachment',
        'Content-Security-Policy': "sandbox; default-src 'none'",
        'X-Content-Type-Options': 'nosniff',
      })
      for (const name of ['content-type', 'etag', 'oc-etag', 'last-modified', 'retry-after']) {
        const value = upstreamValue(upstream.headers[name])
        if (value) responseHeaders.set(name, value)
      }
      const size = lengthOf(upstreamValue(upstream.headers['content-length']))
      if (method === 'HEAD' && size !== undefined && Number.isSafeInteger(size)) {
        responseHeaders.set('Content-Length', String(size))
      }
      if (status >= 400 || method === 'HEAD' || [204, 205].includes(status)) {
        upstream.body.destroy()
        return new Response(null, { status, headers: responseHeaders })
      }
      const encoding = upstreamValue(upstream.headers['content-encoding'])
      const limit = method === 'PROPFIND' ? listingLimit : config.maxFileBytes
      if ((encoding && encoding !== 'identity') || (size !== undefined && size > limit)) {
        upstream.body.destroy()
        return error(502, 'Unsupported upstream encoding or response size.')
      }
      if (size !== undefined) responseHeaders.set('Content-Length', String(size))
      const response = new Response(outputStream(upstream.body, limit, finish), { status, headers: responseHeaders })
      streaming = true
      return response
    } catch (failure) {
      if (limitExceeded) return error(413, 'Request body exceeds the proxy limit.')
      if (failure instanceof ProxyError) return error(failure.status, failure.message)
      if (failure instanceof AddressDenied) return error(403, 'WebDAV destination is denied.')
      return timeout.aborted ? error(504, 'WebDAV request timed out.') : error(502, 'Could not reach the WebDAV upstream.')
    } finally {
      if (!streaming) finish()
    }
  }
}
