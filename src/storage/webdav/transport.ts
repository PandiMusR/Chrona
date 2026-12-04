import { davAuthorization, davBase, davSegments, davTargetBase, davUrl } from '../../../shared/dav-paths'
import type { DavMethod } from '../../../shared/dav-paths'
import { StorageError } from '../provider'
import type { StoragePath } from '../provider'

export interface WebDAVProfile {
  baseUrl: string
  rootPath: string
  username: string
  appPassword: string
  proxyTarget?: string
  trustLastModified?: boolean
}

export function normalizeProfile(profile: WebDAVProfile): WebDAVProfile {
  const baseUrl = davBase(profile.baseUrl).href
  const rootPath = '/' + davSegments(profile.rootPath.trim()).join('/')
  const username = profile.username.trim()
  if (!username || /[:\u0000-\u001f\u007f]/u.test(username) || !profile.appPassword ||
    new TextEncoder().encode(username + ':' + profile.appPassword).length > 2048) {
    throw new Error('Enter a valid WebDAV username and app password.')
  }
  return { ...profile, baseUrl, rootPath, username }
}

interface DavRequest {
  method: DavMethod
  path: StoragePath | null
  collection?: boolean
  headers?: HeadersInit
  body?: Blob | string
  signal?: AbortSignal
}

export class DavTransport {
  readonly base: URL
  readonly root: readonly string[]
  private readonly profile: WebDAVProfile
  private readonly authorization: string

  constructor(profile: WebDAVProfile, private readonly send: typeof fetch = (input, init) => fetch(input, init)) {
    this.profile = normalizeProfile(profile)
    this.base = davBase(this.profile.baseUrl)
    this.root = [...davSegments(this.base.pathname, true), ...davSegments(this.profile.rootPath)]
    const bytes = new TextEncoder().encode(this.profile.username + ':' + this.profile.appPassword)
    this.authorization = 'Basic ' + btoa(String.fromCharCode(...bytes))
  }

  async request({ method, path, collection = false, headers, body, signal }: DavRequest) {
    signal?.throwIfAborted()
    const resource = path ? davSegments(path) : []
    const outgoing = new Headers(headers)
    let url: URL
    if (this.profile.proxyTarget) {
      url = new URL('api/webdav-proxy', document.baseURI)
      const pathSegments = [...davSegments(this.profile.rootPath), ...resource]
      url.searchParams.set('target', this.profile.proxyTarget)
      url.searchParams.set('path', pathSegments.join('/') + (collection ? '/' : ''))
      outgoing.set(davAuthorization, this.authorization)
      outgoing.set(davTargetBase, this.base.href)
    } else {
      url = davUrl(this.base.origin, [...this.root, ...resource], collection)
      outgoing.set('Authorization', this.authorization)
    }

    const timeout = AbortSignal.timeout(35_000)
    try {
      return await this.send(url, {
        method, headers: outgoing, body, signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        credentials: this.profile.proxyTarget ? 'same-origin' : 'omit', redirect: 'error',
        cache: 'no-store', referrerPolicy: 'no-referrer',
      })
    } catch {
      signal?.throwIfAborted()
      if (timeout.aborted) throw new StorageError('offline', 'The WebDAV request timed out.', path ?? undefined)
      throw new StorageError('offline', this.profile.proxyTarget
        ? 'The WebDAV proxy could not be reached.'
        : 'WebDAV could not be reached. Check the network and the server’s CORS settings.', path ?? undefined)
    }
  }
}
