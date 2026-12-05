import { davListingBody } from '../../../shared/dav-paths'
import { parentPath, StorageError, storagePath } from '../provider'
import type { DeleteCondition, FileSnapshot, FileWrite, Revision, StorageEntry, StoragePath, StorageProvider } from '../provider'
import { parseMultiStatus } from './multistatus'
import { DavTransport } from './transport'
import type { WebDAVProfile } from './transport'

const strongETag = /^"[\x21\x23-\x7e\x80-\xff]*"$/u
const httpDate = /^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun), \d{2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2}:\d{2} GMT$/u

function strongRevision(etag: string | null | undefined): Revision | null {
  return etag && strongETag.test(etag) ? etag as Revision : null
}

function headerRevision(headers: Headers) {
  return strongRevision(headers.get('ETag')) ?? strongRevision(headers.get('OC-ETag'))
}

function lastModifiedRevision(modified: string | null | undefined, trustTime: boolean) {
  if (trustTime && modified && httpDate.test(modified) && Number.isFinite(Date.parse(modified))) {
    return ('last-modified:' + modified) as Revision
  }
  return null
}

function precondition(expected: Revision): Record<string, string> {
  if (strongETag.test(expected)) return { 'If-Match': expected }
  if (expected.startsWith('last-modified:') && httpDate.test(expected.slice(14))) {
    return { 'If-Unmodified-Since': expected.slice(14) }
  }
  throw new StorageError('unsupported-condition', 'The WebDAV server did not provide a usable file revision.')
}

function failed(status: number, path: StoragePath | null, conditional = false): StorageError {
  const file = path ?? undefined
  if (status === 412 || (conditional && (status === 404 || status === 410 || status === 409))) {
    return new StorageError('conflict', 'The remote file changed or disappeared. Review the saved version before retrying.', file)
  }
  if (status === 404 || status === 410) return new StorageError('not-found', 'The WebDAV file or folder is missing.', file)
  if (status === 401 || status === 403) return new StorageError('unauthorized', 'WebDAV denied access. Check the app password and folder permissions.', file)
  if (status === 423) return new StorageError('locked',
    'This file is locked on the WebDAV server. Close it in Nextcloud Text or unlock it on the server, then retry.', file)
  if (status === 507) return new StorageError('quota', 'The WebDAV server is out of storage.', file)
  if (status === 413) return new StorageError('quota', 'The file exceeds the WebDAV upload limit.', file)
  if ([408, 502, 503, 504].includes(status)) return new StorageError('offline', 'WebDAV is temporarily unavailable. Try again when connected.', file)
  return new StorageError('io', 'WebDAV returned HTTP ' + status + '.', file)
}

async function identical(left: Blob, right: Blob) {
  if (left.size !== right.size) return false
  for (let offset = 0; offset < left.size; offset += 1024 * 1024) {
    const end = offset + 1024 * 1024
    const [a, b] = await Promise.all([left.slice(offset, end).arrayBuffer(), right.slice(offset, end).arrayBuffer()])
    const other = new Uint8Array(b)
    if (!new Uint8Array(a).every((byte, index) => byte === other[index])) return false
  }
  return true
}

function release(response: Response) {
  void response.body?.cancel().catch(() => undefined)
}

export class WebDAVProvider implements StorageProvider {
  private readonly transport: DavTransport
  private readonly trustTime: boolean
  private verification?: Promise<{ canReplace: boolean }>

  constructor(profile: WebDAVProfile, fetcher?: typeof fetch) {
    this.transport = new DavTransport(profile, fetcher)
    this.trustTime = profile.trustLastModified === true
  }

  private async properties(path: StoragePath | null, depth: '0' | '1', collection: boolean, signal?: AbortSignal) {
    const response = await this.transport.request({
      method: 'PROPFIND', path, collection, headers: { Depth: depth, 'Content-Type': 'application/xml' },
      body: davListingBody, signal,
    })
    if (response.status !== 207) {
      release(response)
      if ((response.status === 404 || response.status === 410) && path) return null
      throw failed(response.status, path)
    }
    return parseMultiStatus(response, this.transport.base.origin, this.transport.root, path)
  }

  private async listing(path: StoragePath | null, depth: '0' | '1', signal?: AbortSignal) {
    const resources = await this.properties(path, depth, true, signal)
    if (!resources) return null
    const collection = resources.find((resource) => resource.path === path)
    if (collection?.status === 404 || collection?.status === 410) {
      if (path) return null
      throw failed(collection.status, path)
    }
    if (!collection?.collection || collection.status !== 200) {
      throw failed(collection?.status || 207, path)
    }
    return resources
  }

  async list(directory: StoragePath | null, signal?: AbortSignal): Promise<readonly StorageEntry[]> {
    const resources = await this.listing(directory, '1', signal)
    const entries = new Map<StoragePath, StorageEntry>()
    for (const item of resources ?? []) {
      const { path } = item
      if (!path || path === directory || !item.status || item.status < 200 || item.status >= 300) continue
      const size = Number(item.size)
      entries.set(path, item.collection ? { kind: 'directory', path } : {
        kind: 'file', path, size: Number.isSafeInteger(size) && size >= 0 ? size : 0,
        revision: strongRevision(item.etag) ?? lastModifiedRevision(item.lastModified, this.trustTime),
      })
    }
    return [...entries.values()].sort((a, b) => a.path.localeCompare(b.path))
  }

  async read(path: StoragePath, signal?: AbortSignal): Promise<FileSnapshot> {
    const response = await this.transport.request({ method: 'GET', path, signal })
    if (response.status !== 200) {
      release(response)
      throw failed(response.status, path)
    }
    let bytes: Blob
    try {
      bytes = await response.blob()
    } catch {
      signal?.throwIfAborted()
      throw new StorageError('offline', 'The WebDAV download was interrupted.', path)
    }
    let revision = headerRevision(response.headers)
    const etag = response.headers.get('ETag')
    const weakened = etag?.startsWith('W/') ? strongRevision(etag.slice(2)) : null
    if (!revision && weakened) {
      const resources = await this.properties(path, '0', false, signal).catch(() => null)
      signal?.throwIfAborted()
      // A newer PROPFIND revision must never be paired with older GET bytes.
      if (resources?.some((item) => item.path === path && item.status === 200 && !item.collection && item.etag === weakened)) {
        revision = weakened
      }
    }
    return { bytes, revision: revision ?? lastModifiedRevision(response.headers.get('Last-Modified'), this.trustTime) }
  }

  async checkReachability(signal?: AbortSignal) {
    await this.listing(null, '0', signal)
  }

  private async ensureParents(path: StoragePath, signal?: AbortSignal) {
    const parents: StoragePath[] = []
    for (let parent = parentPath(path); parent; parent = parentPath(parent)) parents.unshift(parent)
    for (const directory of parents) {
      const response = await this.transport.request({ method: 'MKCOL', path: directory, collection: true, signal })
      release(response)
      if (response.status === 201) continue
      if (response.status === 405 && await this.listing(directory, '0', signal)) continue
      throw failed(response.status, directory)
    }
  }

  private verified() {
    this.verification ??= this.probe().catch((error: unknown) => {
      this.verification = undefined
      throw error
    })
    return this.verification
  }

  async testConnection() {
    return this.verified()
  }

  private async probe() {
    await this.list(null)
    const path = storagePath('.chrona-connection-' + crypto.randomUUID() + '.tmp')
    const bytes = new Blob([crypto.randomUUID()], { type: 'text/plain' })
    let probeMayExist = true
    let originalError: unknown
    try {
      const created = await this.transport.request({
        method: 'PUT', path, headers: { 'If-None-Match': '*' }, body: bytes,
      })
      release(created)
      if (![200, 201, 204].includes(created.status)) {
        probeMayExist = created.status >= 500 || created.status === 408
        throw failed(created.status, path)
      }

      const snapshot = await this.read(path)
      const stale: Record<string, string> = snapshot.revision?.startsWith('last-modified:')
        ? { 'If-Unmodified-Since': 'Thu, 01 Jan 1970 00:00:00 GMT' }
        : { 'If-Match': '"chrona-probe-' + crypto.randomUUID() + '"' }
      const checks = [
        { method: 'PUT' as const, headers: { 'If-None-Match': '*' }, body: bytes },
        { method: 'PUT' as const, headers: stale, body: bytes },
        { method: 'DELETE' as const, headers: stale },
      ]
      for (const check of checks) {
        const response = await this.transport.request({ path, ...check })
        release(response)
        if (response.status === 423) throw failed(423, path)
        if (response.status !== 412) {
          throw new StorageError('unsupported-condition', 'This server does not reliably enforce conditional WebDAV writes.')
        }
      }
      return { canReplace: snapshot.revision !== null }
    } catch (error) {
      originalError = error
      throw error
    } finally {
      if (probeMayExist) {
        try {
          const current = await this.read(path)
          if (await identical(current.bytes, bytes)) {
            // Wildcard cleanup is limited to our own randomly named, verified probe.
            const headers = current.revision ? precondition(current.revision) : { 'If-Match': '*' }
            const cleanup = await this.transport.request({ method: 'DELETE', path, headers })
            release(cleanup)
            if (![200, 204, 404, 410].includes(cleanup.status)) throw failed(cleanup.status, path)
          }
        } catch (error) {
          if (!originalError && error instanceof StorageError && error.code === 'locked') throw error
          if (!originalError && !(error instanceof StorageError && error.code === 'not-found')) {
            throw new StorageError('io', 'WebDAV could not remove its connection test file.')
          }
        }
      }
    }
  }

  async write(file: FileWrite, signal?: AbortSignal): Promise<Revision | null> {
    const { path, bytes, condition } = file
    signal?.throwIfAborted()
    await this.verified()
    signal?.throwIfAborted()
    const create = condition.kind === 'create'
    const headers = new Headers(create ? { 'If-None-Match': '*' } : precondition(condition.expected))
    headers.set('Content-Type', bytes.type || 'application/octet-stream')
    const put = () => this.transport.request({ method: 'PUT', path, headers, body: bytes, signal })

    let response: Response
    try {
      response = await put()
      if (create && [404, 409].includes(response.status)) {
        release(response)
        await this.ensureParents(path, signal)
        response = await put()
      }
    } catch (error) {
      if (!(error instanceof StorageError) || error.code !== 'offline') throw error
      return this.recoverWrite(file, error, signal)
    }
    release(response)
    if (![200, 201, 204].includes(response.status)) {
      const error = failed(response.status, path, !create)
      if (error.code === 'offline') return this.recoverWrite(file, error, signal)
      throw error
    }
    const revision = headerRevision(response.headers) ?? lastModifiedRevision(response.headers.get('Last-Modified'), this.trustTime)
    if (revision) return revision
    let readback: FileSnapshot
    try {
      readback = await this.read(path, signal)
    } catch (error) {
      if (error instanceof StorageError && error.code === 'not-found') throw failed(404, path, true)
      // The write succeeded. Keep the bytes saved and require a reload to obtain a revision.
      if (error instanceof StorageError && error.code === 'offline') return null
      throw error
    }
    if (!await identical(readback.bytes, bytes)) throw failed(412, path, true)
    return readback.revision
  }

  private async recoverWrite(file: FileWrite, cause: StorageError, signal?: AbortSignal) {
    const readback = await this.read(file.path, signal).catch(() => null)
    signal?.throwIfAborted()
    if (readback && await identical(readback.bytes, file.bytes)) return readback.revision
    if (readback && (file.condition.kind === 'create' || readback.revision !== file.condition.expected)) {
      throw failed(412, file.path, true)
    }
    throw cause
  }

  async delete(path: StoragePath, condition: DeleteCondition, signal?: AbortSignal) {
    signal?.throwIfAborted()
    await this.verified()
    const response = await this.transport.request({ method: 'DELETE', path, headers: precondition(condition.expected), signal })
    release(response)
    if (![200, 204].includes(response.status)) throw failed(response.status, path, true)
  }
}
