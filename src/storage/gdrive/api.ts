import { StorageError } from '../provider'
import type { StoragePath } from '../provider'

export const driveScope = 'https://www.googleapis.com/auth/drive.file'
export const folderType = 'application/vnd.google-apps.folder'
export const driveFields = 'id,name,mimeType,parents,version,size,trashed,appProperties'
const origin = 'https://www.googleapis.com'
const simpleUploadLimit = 5 * 1024 * 1024

export interface DriveFile {
  id: string
  name: string
  mimeType: string
  parents?: string[]
  version?: string
  size?: string
  trashed?: boolean
  appProperties?: Record<string, string>
}

type FileMetadata = Partial<DriveFile>

export function driveQueryValue(value: string) {
  return "'" + value.replace(/['\\]/gu, '\\$&') + "'"
}

export function signInRequired(path?: StoragePath) {
  return new StorageError('unauthorized', 'Sign in to Google Drive again to continue.', path)
}

export class DriveApi {
  constructor(
    private readonly token: () => string,
    private readonly expire: (token: string) => void = () => undefined,
    private readonly send: typeof fetch = (input, init) => fetch(input, init),
  ) {}

  private url(path: string, params?: Record<string, string>) {
    const url = new URL(path, origin)
    Object.entries(params ?? {}).forEach(([key, value]) => url.searchParams.set(key, value))
    return url
  }

  private async request(url: URL, options: RequestInit, path?: StoragePath, signal?: AbortSignal) {
    if (url.origin !== origin || url.username || url.password) {
      throw new StorageError('io', 'Google Drive returned an invalid upload URL.', path)
    }
    signal?.throwIfAborted()
    const token = this.token()
    const headers = new Headers(options.headers)
    headers.set('Authorization', 'Bearer ' + token)
    const timeout = AbortSignal.timeout(120_000)
    let response: Response
    try {
      response = await this.send(url, {
        ...options, headers, signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        credentials: 'omit', redirect: 'error', cache: 'no-store', referrerPolicy: 'no-referrer',
      })
    } catch {
      signal?.throwIfAborted()
      throw new StorageError('offline', 'Google Drive could not be reached. Try again when connected.', path)
    }
    if (response.ok) return response
    void response.body?.cancel().catch(() => undefined)
    const { status } = response
    if (status === 401) {
      this.expire(token)
      throw signInRequired(path)
    }
    if (status === 404 || status === 410) throw new StorageError('not-found', 'The Drive item is missing or inaccessible.', path)
    if (status === 409 || status === 412) throw new StorageError('conflict', 'The Drive item changed before the operation completed.', path)
    if (status === 403) throw new StorageError('io', 'Drive denied access. Check file permissions and account limits.', path)
    if (status === 429 || status === 507 || status === 413) {
      throw new StorageError('quota', 'A Google Drive request, storage, or upload limit was reached.', path)
    }
    if (status === 408 || status >= 500) throw new StorageError('offline', 'Google Drive is temporarily unavailable.', path)
    throw new StorageError('io', 'Google Drive returned HTTP ' + status + '.', path)
  }

  async list(query: string, path?: StoragePath, signal?: AbortSignal): Promise<DriveFile[]> {
    const files: DriveFile[] = []
    const visited = new Set<string>()
    let pageToken: string | undefined
    do {
      const params = { q: query, spaces: 'drive', pageSize: '100', fields: 'nextPageToken,incompleteSearch,files(' + driveFields + ')',
        ...(pageToken ? { pageToken } : {}) }
      const response = await this.request(this.url('/drive/v3/files', params), {}, path, signal)
      const page = await response.json() as { files?: DriveFile[]; nextPageToken?: string; incompleteSearch?: boolean }
      if (page.incompleteSearch || (page.nextPageToken && visited.has(page.nextPageToken))) {
        throw new StorageError('io', 'Google Drive returned an incomplete file list. Try again.', path)
      }
      files.push(...(page.files ?? []))
      pageToken = page.nextPageToken
      if (pageToken) visited.add(pageToken)
    } while (pageToken)
    return files
  }

  async metadata(id: string, path?: StoragePath, signal?: AbortSignal): Promise<DriveFile> {
    const response = await this.request(this.url('/drive/v3/files/' + encodeURIComponent(id), { fields: driveFields }),
      {}, path, signal)
    return response.json() as Promise<DriveFile>
  }

  async download(id: string, path: StoragePath, signal?: AbortSignal) {
    const response = await this.request(this.url('/drive/v3/files/' + encodeURIComponent(id), { alt: 'media' }), {}, path, signal)
    try {
      return await response.blob()
    } catch {
      signal?.throwIfAborted()
      throw new StorageError('offline', 'The Google Drive download was interrupted.', path)
    }
  }

  async generateId(path?: StoragePath, signal?: AbortSignal) {
    const response = await this.request(this.url('/drive/v3/files/generateIds', { count: '1', space: 'drive' }), {}, path, signal)
    const { ids } = await response.json() as { ids?: string[] }
    if (!ids?.[0]) throw new StorageError('io', 'Google Drive did not allocate a file ID.', path)
    return ids[0]
  }

  async createFolder(metadata: FileMetadata, path?: StoragePath, signal?: AbortSignal): Promise<DriveFile> {
    const response = await this.request(this.url('/drive/v3/files', { fields: driveFields }), {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...metadata, mimeType: folderType }),
    }, path, signal)
    return response.json() as Promise<DriveFile>
  }

  async write(bytes: Blob, path: StoragePath, location: { create: FileMetadata } | { replace: string }, signal?: AbortSignal) {
    const create = 'create' in location
    const urlPath = '/upload/drive/v3/files' + (create ? '' : '/' + encodeURIComponent(location.replace))
    const method = create ? 'POST' : 'PATCH'
    const mimeType = bytes.type || 'application/octet-stream'
    const metadata = create ? { ...location.create, mimeType: mimeType.split(';', 1)[0] } : {}
    if (bytes.size > simpleUploadLimit) {
      const start = await this.request(this.url(urlPath, { uploadType: 'resumable', fields: driveFields }), {
        method, headers: { 'Content-Type': 'application/json', 'X-Upload-Content-Type': mimeType,
          'X-Upload-Content-Length': String(bytes.size) }, body: JSON.stringify(metadata),
      }, path, signal)
      const upload = start.headers.get('Location')
      void start.body?.cancel().catch(() => undefined)
      if (!upload) throw new StorageError('io', 'Google Drive did not return an upload session.', path)
      const session = new URL(upload)
      if (!/^\/upload\/drive\/v3\/files(?:\/[^/]+)?$/u.test(session.pathname)) {
        throw new StorageError('io', 'Google Drive returned an invalid upload session.', path)
      }
      const sent = await this.request(session, { method: 'PUT',
        headers: { 'Content-Type': mimeType, 'Content-Range': 'bytes 0-' + (bytes.size - 1) + '/' + bytes.size }, body: bytes,
      }, path, signal)
      return sent.json() as Promise<DriveFile>
    }
    if (!create) {
      // Request Drive's full File resource. Media-only upload does not need file metadata.
      const response = await this.request(this.url(urlPath, { uploadType: 'media', fields: driveFields }), {
        method, headers: { 'Content-Type': mimeType }, body: bytes,
      }, path, signal)
      return response.json() as Promise<DriveFile>
    }
    const boundary = 'chrona-' + crypto.randomUUID()
    const body = new Blob([
      '--' + boundary + '\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n' +
      JSON.stringify(metadata) + '\r\n--' + boundary + '\r\nContent-Type: ' + mimeType + '\r\n\r\n',
      bytes, '\r\n--' + boundary + '--\r\n',
    ])
    const response = await this.request(this.url(urlPath, { uploadType: 'multipart', fields: driveFields }), {
      method, headers: { 'Content-Type': 'multipart/related; boundary=' + boundary }, body,
    }, path, signal)
    return response.json() as Promise<DriveFile>
  }

  async trash(id: string, path: StoragePath, signal?: AbortSignal) {
    const response = await this.request(this.url('/drive/v3/files/' + encodeURIComponent(id), { fields: 'id,trashed' }), {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ trashed: true }),
    }, path, signal)
    void response.body?.cancel().catch(() => undefined)
  }
}
