const invalidSegment = /[\\/%:;?#\u0000-\u001f\u007f]/u

export function davSegments(path: string, encoded = false): string[] {
  const trimmed = path.replace(/^\//u, '').replace(/\/$/u, '')
  if (!trimmed) {
    if (path === '' || path === '/') return []
    throw new Error('Invalid WebDAV path.')
  }
  return trimmed.split('/').map((part) => {
    const value = encoded ? decodeURIComponent(part) : part
    if (!value || value === '.' || value === '..' || invalidSegment.test(value)) {
      throw new Error('Invalid WebDAV path segment.')
    }
    return value
  })
}

export function pathStartsWith(path: readonly string[], prefix: readonly string[]) {
  return prefix.length <= path.length && prefix.every((part, index) => path[index] === part)
}

export function davBase(value: string): URL {
  const match = /^https:\/\/[^/\\?#]+(\/[^\\?#]*)?$/iu.exec(value.trim())
  if (!match) throw new Error('Enter an HTTPS WebDAV Base URL without query parameters or a fragment.')
  const url = new URL(value.trim())
  if (url.username || url.password) throw new Error('Enter credentials in the username and app password fields.')
  url.pathname = '/' + davSegments(match[1] ?? '/', true).map(encodeURIComponent).join('/')
  return url
}

export function davUrl(origin: string, segments: readonly string[], collection: boolean) {
  const url = new URL(origin)
  url.pathname = '/' + segments.map(encodeURIComponent).join('/') + (collection && segments.length ? '/' : '')
  return url
}

export const DAV_METHODS = ['PROPFIND', 'MKCOL', 'GET', 'PUT', 'DELETE', 'HEAD'] as const
export type DavMethod = typeof DAV_METHODS[number]

export const davAuthorization = 'X-Chrona-DAV-Authorization'
export const davAccount = 'X-Chrona-DAV-Account'
export const davTargetBase = 'X-Chrona-DAV-Base'

export interface AccountWebDAV {
  proxyTarget: string
  baseUrl: string
  rootPath: string
  username: string
  trustLastModified?: boolean
}

export function validDavCredentials(username: string, appPassword: string) {
  return !!username && !/[:\u0000-\u001f\u007f]/u.test(username) && !!appPassword &&
    new TextEncoder().encode(username + ':' + appPassword).length <= 2048
}

export interface PublicProxyTarget {
  id: string
  label: string
  baseUrl: string
  root: string
}

export const davListingBody = '<d:propfind xmlns:d="DAV:"><d:prop><d:resourcetype/><d:getetag/><d:getlastmodified/><d:getcontentlength/></d:prop></d:propfind>'
