import { createServer } from 'node:http'
import type { RequestListener } from 'node:http'
import { createServer as createSecureServer } from 'node:https'
import type { IncomingHttpHeaders, ServerResponse } from 'node:http'
import { once } from 'node:events'

export interface MockDavRequest {
  path: string
  method: string
  headers: IncomingHttpHeaders
  body: Buffer
}

interface MockFile {
  bytes: Buffer
  type: string
  etag: string
  lastModified: string
}

function xml(value: string) {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
}

function encoded(path: string) { return path.split('/').map(encodeURIComponent).join('/') }

export async function startMockWebDAV(options: { tls?: { key: Buffer; cert: Buffer }; corsOrigin?: string } = {}) {
  const files = new Map<string, MockFile>()
  const directories = new Set(['/dav', '/dav/Personal'])
  const requests: MockDavRequest[] = []
  let clock = 0
  let intercept: ((request: MockDavRequest, reply: ServerResponse) => boolean | void) | undefined
  let additionalListing = ''
  let includeETags = true
  let ignoreConditions = false
  let omitWriteRevision = false

  function setFile(path: string, bytes: Buffer | string, type = 'text/markdown') {
    const current = ++clock
    const file = {
      bytes: Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes),
      type,
      etag: '"revision-' + current + '"',
      lastModified: new Date(Date.UTC(2026, 11, 4, 0, 0, current)).toUTCString(),
    }
    files.set(path, file)
    const segments = path.split('/')
    for (let index = 2; index < segments.length; index += 1) {
      directories.add(segments.slice(0, index).join('/'))
    }
    return file
  }

  function attributes(file?: MockFile) {
    return !file ? {} : {
      ...(includeETags ? { ETag: file.etag } : {}),
      'Last-Modified': file.lastModified,
    }
  }

  function answer(path: string) {
    const collection = directories.has(path)
    const file = files.get(path)
    return '<d:response><d:href>' + xml(encoded(path) + (collection ? '/' : '')) + '</d:href>' +
      '<d:propstat><d:prop><d:resourcetype>' + (collection ? '<d:collection/>' : '') + '</d:resourcetype>' +
      (file && includeETags ? '<d:getetag>' + xml(file.etag) + '</d:getetag>' : '') +
      (file ? '<d:getcontentlength>' + file.bytes.length + '</d:getcontentlength><d:getlastmodified>' + file.lastModified + '</d:getlastmodified>' : '') +
      '</d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>'
  }

  const handle: RequestListener = async (request, reply) => {
    const url = new URL(request.url ?? '/', 'http://localhost')
    const path = decodeURIComponent(url.pathname).replace(/\/$/u, '')
    const method = request.method ?? 'GET'
    const headers = request.headers
    if (options.corsOrigin) {
      reply.setHeader('Access-Control-Allow-Origin', options.corsOrigin)
      reply.setHeader('Access-Control-Allow-Methods', 'PROPFIND, MKCOL, GET, PUT, DELETE, HEAD, OPTIONS')
      reply.setHeader('Access-Control-Allow-Headers', 'authorization, depth, content-type, if-match, if-none-match, if-unmodified-since')
      reply.setHeader('Access-Control-Expose-Headers', 'ETag, OC-ETag, Last-Modified')
      if (method === 'OPTIONS') return reply.writeHead(204).end()
    }
    const chunks: Buffer[] = []
    try {
      for await (const chunk of request) chunks.push(Buffer.from(chunk))
    } catch {
      reply.destroy()
      return
    }
    const body = Buffer.concat(chunks)
    const incoming = { path, method, headers, body }
    requests.push(incoming)
    if (intercept?.(incoming, reply)) return
    const current = files.get(path)
    const parent = path.slice(0, path.lastIndexOf('/'))

    if (method === 'PROPFIND') {
      if (!directories.has(path) && !current) return reply.writeHead(404).end()
      const members = headers.depth === '1'
        ? [...directories, ...files.keys()].filter((name) => name.slice(0, name.lastIndexOf('/')) === path)
        : []
      return reply.writeHead(207, { 'Content-Type': 'application/xml' }).end(
        '<d:multistatus xmlns:d="DAV:">' + [path, ...members].map(answer).join('') + additionalListing + '</d:multistatus>')
    }
    if (method === 'MKCOL') {
      if (directories.has(path) || current) return reply.writeHead(405).end()
      if (!directories.has(parent)) return reply.writeHead(409).end()
      directories.add(path)
      return reply.writeHead(201).end()
    }
    if (method === 'GET' || method === 'HEAD') {
      if (!current) return reply.writeHead(404).end()
      return reply.writeHead(200, { ...attributes(current), 'Content-Type': current.type,
        'Content-Length': current.bytes.length }).end(method === 'GET' ? current.bytes : undefined)
    }
    if (method === 'PUT' || method === 'DELETE') {
      if (!ignoreConditions && (
        (headers['if-none-match'] === '*' && !!current) ||
        (headers['if-match'] && (!current || (headers['if-match'] !== '*' && headers['if-match'] !== current.etag))) ||
        (typeof headers['if-unmodified-since'] === 'string' &&
          (!current || Date.parse(current.lastModified) > Date.parse(headers['if-unmodified-since'])))
      )) return reply.writeHead(412).end()
      if (method === 'DELETE') {
        if (!current) return reply.writeHead(404).end()
        files.delete(path)
        return reply.writeHead(204).end()
      }
      if (!directories.has(parent)) return reply.writeHead(409).end()
      const next = setFile(path, body, headers['content-type'])
      return reply.writeHead(current ? 204 : 201, omitWriteRevision ? {} : attributes(next)).end()
    }
    return reply.writeHead(405).end()
  }

  const server = options.tls ? createSecureServer(options.tls, handle) : createServer(handle)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Mock WebDAV server did not bind.')
  return {
    origin: (options.tls ? 'https' : 'http') + '://127.0.0.1:' + address.port, files, directories, requests, setFile,
    setListing(xml: string) { additionalListing = xml },
    setIntercept(handler: typeof intercept) { intercept = handler },
    onlyLastModified() { includeETags = false },
    ignoreWriteConditions() { ignoreConditions = true },
    omitRevisionOnWrite() { omitWriteRevision = true },
    async close() {
      await new Promise<void>((resolve, reject) => {
        server.close((error) => error ? reject(error) : resolve())
        server.closeAllConnections()
      })
    },
  }
}
