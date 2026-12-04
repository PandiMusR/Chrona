import { folderType } from '../../src/storage/gdrive/api'
import type { DriveFile } from '../../src/storage/gdrive/api'

interface MockDriveFile extends DriveFile {
  bytes: Buffer
}

interface Call { method: string; url: URL; token: string }

export function mockDrive(pageSize = 2) {
  const files = new Map<string, MockDriveFile>()
  const calls: Call[] = []
  const uploads: { id: string; bytes: Buffer }[] = []
  const rejectedTokens = new Set<string>()
  const sessions = new Map<string, { metadata: Partial<DriveFile>; replace?: string }>()
  let counter = 0
  let loseResponse = false
  let intercept: ((call: Call) => Response | undefined) | undefined

  function metadata({ bytes: _bytes, ...file }: MockDriveFile) { return file }

  function addFile(attributes: Partial<DriveFile>, bytes: Buffer | string = '') {
    const stored = Buffer.from(bytes)
    const file: MockDriveFile = {
      id: 'drive-' + ++counter, name: 'test-item', mimeType: 'text/markdown', parents: ['root'],
      version: '1', size: String(stored.length), ...attributes, bytes: stored,
    }
    files.set(file.id, file)
    return file
  }

  function queryPart(query: string, regex: RegExp) {
    return (regex.exec(query)?.[1] ?? '').replace(/\\(['\\])/gu, '$1')
  }

  async function multipart(input: Request) {
    const bytes = Buffer.from(await input.arrayBuffer())
    const boundary = input.headers.get('Content-Type')?.split('boundary=')[1] ?? ''
    const metadataStart = bytes.indexOf('\r\n\r\n') + 4
    const metadataEnd = bytes.indexOf('\r\n--' + boundary, metadataStart)
    const contentStart = bytes.indexOf('\r\n\r\n', metadataEnd) + 4
    const contentEnd = bytes.lastIndexOf('\r\n--' + boundary + '--')
    return { metadata: JSON.parse(bytes.toString('utf8', metadataStart, metadataEnd)) as Partial<DriveFile>,
      bytes: bytes.subarray(contentStart, contentEnd) }
  }

  function write(attributes: Partial<DriveFile>, bytes: Buffer, replace?: string) {
    if (replace) {
      const file = files.get(replace)
      if (!file || file.trashed) return new Response(null, { status: 404 })
      file.bytes = bytes
      file.size = String(bytes.length)
      file.version = String(Number(file.version) + 1)
      uploads.push({ id: replace, bytes })
      return Response.json(metadata(file))
    }
    if (attributes.id && files.has(attributes.id)) return new Response(null, { status: 409 })
    const created = addFile(attributes, bytes)
    uploads.push({ id: created.id, bytes })
    if (loseResponse) {
      loseResponse = false
      throw new Error('The connection closed after the upload committed.')
    }
    return Response.json(metadata(created))
  }

  const fetchMock: typeof fetch = async (resource, init) => {
    const input = new Request(resource, init)
    const url = new URL(input.url)
    const call = { method: input.method, url, token: (input.headers.get('Authorization') ?? '').replace(/^Bearer /, '') }
    calls.push(call)
    if (!call.token || rejectedTokens.has(call.token)) return new Response(null, { status: 401 })
    const injected = intercept?.(call)
    if (injected) return injected
    const path = url.pathname
    if (path === '/drive/v3/files/generateIds') return Response.json({ ids: ['allocated-' + ++counter] })
    if (path === '/drive/v3/files') {
      if (input.method === 'POST') {
        const fields = await input.json() as Partial<DriveFile>
        if (fields.id && files.has(fields.id)) return new Response(null, { status: 409 })
        return Response.json(metadata(addFile({ ...fields, mimeType: folderType })))
      }
      const query = url.searchParams.get('q') ?? ''
      const name = queryPart(query, /name = '((?:\\.|[^'])*)'/u)
      const parent = queryPart(query, /'((?:\\.|[^'])*)' in parents/u)
      const matching = [...files.values()].filter((file) => !file.trashed && file.parents?.includes(parent) && (!name || file.name === name))
      const offset = Number(url.searchParams.get('pageToken') ?? '0')
      const next = offset + pageSize
      return Response.json({ files: matching.slice(offset, next).map(metadata),
        ...(next < matching.length ? { nextPageToken: String(next) } : {}) })
    }
    if (path.startsWith('/upload/drive/v3/files')) {
      const replace = path === '/upload/drive/v3/files' ? undefined : decodeURIComponent(path.split('/').at(-1)!)
      const session = url.searchParams.get('upload_id')
      if (session) {
        const staged = sessions.get(session)
        return staged ? write(staged.metadata, Buffer.from(await input.arrayBuffer()), staged.replace) : new Response(null, { status: 404 })
      }
      const mode = url.searchParams.get('uploadType')
      if (mode === 'resumable') {
        const id = 'upload-' + ++counter
        sessions.set(id, { metadata: await input.json() as Partial<DriveFile>, replace })
        return new Response(null, { headers: { Location: 'https://www.googleapis.com' + path + '?upload_id=' + id } })
      }
      if (mode === 'multipart') {
        const data = await multipart(input)
        return write(data.metadata, data.bytes, replace)
      }
      return write({}, Buffer.from(await input.arrayBuffer()), replace)
    }
    if (path.startsWith('/drive/v3/files/')) {
      const file = files.get(decodeURIComponent(path.split('/').at(-1)!))
      if (!file) return new Response(null, { status: 404 })
      if (input.method === 'PATCH') {
        Object.assign(file, await input.json(), { version: String(Number(file.version) + 1) })
      }
      return url.searchParams.get('alt') === 'media' ?
        new Response(Uint8Array.from(file.bytes), { headers: { 'Content-Type': file.mimeType } }) : Response.json(metadata(file))
    }
    return new Response(null, { status: 404 })
  }

  return { files, calls, uploads, rejectedTokens, fetch: fetchMock, addFile, loseNextCreateResponse() { loseResponse = true },
    intercept(handler?: typeof intercept) { intercept = handler } }
}
