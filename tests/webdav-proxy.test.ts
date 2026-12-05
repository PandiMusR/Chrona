import { request } from 'undici'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createApp } from '../server/app'
import { loadProxyConfig } from '../server/config'
import { allowedAddress, checkedAddresses } from '../server/upstream'
import type { SendUpstream } from '../server/upstream'
import { davAccount, davAuthorization, davTargetBase } from '../shared/dav-paths'
import { storagePath } from '../src/storage/provider'
import { WebDAVProvider } from '../src/storage/webdav/provider'
import { startMockWebDAV } from './fixtures/webdav'
import { temporaryAccount } from './fixtures/account'

const chrona = 'https://chrona.test'
const baseUrl = 'https://dav.chrona.test/dav'
const username = 'chrona'
const password = 'test-ingress-password'
const root = '/Personal'
const appPassword = 'Basic ' + Buffer.from('alex:test-app-password').toString('base64')
let mock: Awaited<ReturnType<typeof startMockWebDAV>>
let account: Awaited<ReturnType<typeof temporaryAccount>>

beforeEach(async () => { [mock, account] = await Promise.all([startMockWebDAV(), temporaryAccount(password)]) })
afterEach(async () => { vi.unstubAllGlobals(); await Promise.all([mock.close(), account.close()]) })

function config(endpoint = baseUrl, limits: Record<string, string> = {}) {
  return loadProxyConfig({
    CHRONA_PUBLIC_ORIGIN: chrona, CHRONA_INGRESS_USERNAME: username, CHRONA_INGRESS_PASSWORD: password,
    CHRONA_PROXY_TARGETS: JSON.stringify([{ id: 'nextcloud', label: 'Nextcloud', baseUrl: endpoint, root,
      privateCidrs: ['192.168.10.20/32'] }]),
    ...limits,
  })!
}

function url(path = '/Personal/', target = 'nextcloud') {
  return chrona + '/api/webdav-proxy?' + new URLSearchParams({ target, path })
}

async function sessionCookie(app: ReturnType<typeof createApp>) {
  const response = await app.request(chrona + '/login', {
    method: 'POST', headers: { Origin: chrona }, body: new URLSearchParams({ username, password }),
  })
  expect(response.status).toBe(303)
  return response.headers.get('set-cookie')!.split(';')[0]!
}

function headers(cookie?: string, extra: HeadersInit = {}) {
  const result = new Headers({ Origin: chrona,
    [davAuthorization]: appPassword, [davTargetBase]: baseUrl, Depth: '1' })
  if (cookie) result.set('Cookie', cookie)
  new Headers(extra).forEach((value, name) => result.set(name, value))
  return result
}

function fixture(options = config()) {
  const send = vi.fn<SendUpstream>(async (_target, destination, params) =>
    request(mock.origin + destination.pathname, params))
  return { app: createApp(options, { send, account: account.account }), send }
}

it('keeps proxy and target discovery disabled by default and requires separate ingress credentials when enabled', async () => {
  const staticApp = createApp()
  expect((await staticApp.request(url())).status).toBe(404)
  expect((await staticApp.request(chrona + '/api/webdav-targets')).status).toBe(404)
  const { app, send } = fixture()
  const denied = await app.request(url(), { method: 'PROPFIND', headers: headers() })
  expect(denied.status).toBe(401)
  expect(denied.headers.get('www-authenticate')).toBeNull()
  expect(send).not.toHaveBeenCalled()
  const targets = await app.request(chrona + '/api/webdav-targets', { headers: { Cookie: await sessionCookie(app) } })
  expect(await targets.json()).toEqual([{ id: 'nextcloud', label: 'Nextcloud', baseUrl, root }])
  expect(targets.headers.get('cache-control')).toBe('no-store')
  expect((await staticApp.request(chrona + '/api/account/webdav', { method: 'DELETE' })).status).toBe(404)
})

it('keeps the account password off the browser and injects it only within its configured workspace', async () => {
  const { app, send } = fixture()
  const cookie = await sessionCookie(app)
  const path = '/Personal/Journal'
  mock.setFile('/dav' + path + '/note.md', 'private note')
  const accountUrl = chrona + '/api/account/webdav'
  const data = { proxyTarget: 'nextcloud', baseUrl, rootPath: path, username: 'alex', appPassword: 'test-app-password' }
  const save = (value = data, origin = chrona, session = cookie) => app.request(accountUrl, {
    method: 'PUT', headers: { Cookie: session, Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify(value),
  })
  expect((await save(data, chrona, '')).status).toBe(401)
  expect((await save(data, 'https://other.test')).status).toBe(403)
  expect((await save({ ...data, baseUrl: 'https://other.test/dav' })).status).toBe(400)
  expect((await save({ ...data, rootPath: '/Other' })).status).toBe(403)

  const saved = await save()
  expect(saved.status).toBe(200)
  expect(saved.headers.get('cache-control')).toContain('no-store')
  expect(await saved.json()).toEqual({
    proxyTarget: 'nextcloud', baseUrl, rootPath: path, username: 'alex', trustLastModified: false,
  })
  const bootstrap = await app.request(chrona + '/api/config', { headers: { Cookie: cookie } })
  expect(await bootstrap.text()).not.toMatch(/test-app-password|ciphertext|appPassword/u)
  const accountHeaders = headers(cookie, { [davAccount]: '1' })
  expect((await app.request(url(path + '/note.md'), { headers: accountHeaders })).status).toBe(400)
  accountHeaders.delete(davAuthorization)
  expect((await app.request(url('/Personal/outside.md'), { headers: accountHeaders })).status).toBe(403)
  expect(send).not.toHaveBeenCalled()
  expect(await (await app.request(url(path + '/note.md'), { headers: accountHeaders })).text()).toBe('private note')
  expect(mock.requests.at(-1)?.headers.authorization).toBe(appPassword)
  expect(mock.requests.at(-1)?.headers.cookie).toBeUndefined()
  expect((await app.request(accountUrl, { method: 'DELETE', headers: { Cookie: cookie, Origin: chrona } })).status).toBe(204)
  expect((await app.request(url(path + '/note.md'), { headers: accountHeaders })).status).toBe(403)
})

it('routes the storage provider through Hono, caps depth, and forwards only the selected credential and conditional headers', async () => {
  const { app, send } = fixture()
  const cookie = await sessionCookie(app)
  vi.stubGlobal('document', { baseURI: chrona + '/' })
  const provider = new WebDAVProvider({ baseUrl, rootPath: root, username: 'alex', appPassword: 'test-app-password',
    proxyTarget: 'nextcloud' }, async (resource, init) => {
    const requestHeaders = new Headers(init?.headers)
    requestHeaders.set('Authorization', 'Basic ignored')
    requestHeaders.set('Origin', chrona)
    requestHeaders.set('Cookie', cookie)
    requestHeaders.set('X-Forwarded-Host', 'chrona.test')
    requestHeaders.set('Accept-Encoding', 'gzip, br')
    return app.request(String(resource), { ...init, headers: requestHeaders })
  })
  const item = storagePath('Diary/2026/12-Desember/2026-12-04.md')
  const revision = await provider.write({ path: item, bytes: new Blob(['note']), condition: { kind: 'create' } })
  const remotePath = '/dav/Personal/' + item
  mock.setIntercept((incoming, reply) => {
    const file = mock.files.get(incoming.path)
    if (incoming.path === remotePath && file && (incoming.method === 'GET' || incoming.method === 'HEAD')) {
      reply.writeHead(200, { ETag: 'W/' + file.etag, 'OC-ETag': file.etag, 'Content-Length': file.bytes.length })
        .end(incoming.method === 'GET' ? file.bytes : undefined)
      return true
    }
  })
  const snapshot = await provider.read(item)
  expect(await snapshot.bytes.text()).toBe('note')
  expect(snapshot.revision).toBe(revision)
  expect(mock.requests.at(-1)).toMatchObject({ method: 'GET', path: remotePath, headers: { 'accept-encoding': 'identity' } })
  const head = await app.request(url('/Personal/' + item), {
    method: 'HEAD', headers: headers(cookie, { 'Accept-Encoding': 'gzip, br' }),
  })
  expect(head.status).toBe(200)
  expect(head.headers.get('content-length')).toBe('4')
  expect(head.headers.get('oc-etag')).toBe(revision)
  expect(mock.requests.at(-1)).toMatchObject({ method: 'HEAD', path: remotePath, headers: { 'accept-encoding': 'identity' } })
  const replaced = await provider.write({ path: item, bytes: new Blob(['revised']),
    condition: { kind: 'replace', expected: snapshot.revision! } })
  expect(mock.requests.at(-1)).toMatchObject({ method: 'PUT', path: remotePath, headers: { 'if-match': revision } })
  await provider.delete(item, { kind: 'delete', expected: replaced! })
  expect(send.mock.calls.some(([, , options]) => options.method === 'MKCOL')).toBe(true)
  const forwarded = mock.requests.find((call) => call.method === 'PROPFIND')!
  expect(forwarded.headers.authorization).toBe(appPassword)
  expect(forwarded.headers.cookie).toBeUndefined()
  expect(forwarded.headers['x-forwarded-host']).toBeUndefined()
  expect(forwarded.headers.depth).toBe('1')
  expect(forwarded.body.toString()).toContain('getetag')
  const response = await app.request(url(), { method: 'PROPFIND', headers: headers(cookie) })
  expect(response.status).toBe(207)
  expect(response.headers.get('content-disposition')).toBe('attachment')
  expect(response.headers.get('x-content-type-options')).toBe('nosniff')
  expect(response.headers.get('set-cookie')).toBeNull()
  await response.text()
})

it('enforces the method and origin guardrails, exact configuration and root boundary', async () => {
  const { app, send } = fixture()
  const cookie = await sessionCookie(app)
  expect((await app.request(url(), { method: 'POST', headers: headers(cookie) })).status).toBe(405)
  expect((await app.request(url(), { method: 'PROPFIND', headers: headers(cookie, { Origin: 'https://other.test' }) })).status).toBe(403)
  expect((await app.request(url(), { method: 'PROPFIND', headers: headers(cookie, { Depth: 'infinity' }) })).status).toBe(400)
  expect((await app.request(url('/Outside/'), { method: 'PROPFIND', headers: headers(cookie) })).status).toBe(403)
  expect((await app.request(url('/Personal/../'), { method: 'PROPFIND', headers: headers(cookie) })).status).toBe(400)
  expect((await app.request(url('/Personal/'), { method: 'PROPFIND', headers: headers(cookie, { [davTargetBase]: 'https://other.test/dav' }) })).status)
    .toBe(403)
  expect((await app.request(url('/Personal/note.md'), { method: 'PUT', headers: headers(cookie), body: 'note' })).status).toBe(428)
  expect(send).not.toHaveBeenCalled()
})

it('rejects loopback and metadata, permits explicit private ranges, and rejects mixed DNS answers', async () => {
  const target = config().targets.get('nextcloud')!
  expect(allowedAddress('127.0.0.1', target)).toBe(false)
  expect(allowedAddress('169.254.169.254', target)).toBe(false)
  expect(allowedAddress('::1', target)).toBe(false)
  expect(allowedAddress('192.168.10.20', target)).toBe(true)
  expect(allowedAddress('192.168.10.21', target)).toBe(false)
  await expect(checkedAddresses('dav.chrona.test', target, async () => [
    { address: '8.8.8.8', family: 4 }, { address: '127.0.0.1', family: 4 },
  ])).rejects.toThrow('destination denied')
  const loopback = 'https://127.0.0.1/dav'
  const blocked = createApp(config(loopback), { account: account.account })
  expect((await blocked.request(url(), {
    method: 'PROPFIND', headers: headers(await sessionCookie(blocked), { [davTargetBase]: loopback }),
  })).status).toBe(403)
})

it('rejects redirects, applies streaming upload limits, and rate limits authenticated clients', async () => {
  const { app, send } = fixture(config(baseUrl, { CHRONA_PROXY_MAX_FILE_BYTES: '1024', CHRONA_PROXY_REQUESTS_PER_MINUTE: '4' }))
  const cookie = await sessionCookie(app)
  mock.setIntercept((incoming, reply) => {
    if (incoming.path === '/dav/Personal/redirect') {
      reply.writeHead(302, { Location: 'https://other.test/' }).end()
      return true
    }
  })
  const redirected = await app.request(url('/Personal/redirect'), { method: 'GET', headers: headers(cookie) })
  expect(redirected.status).toBe(502)
  expect(redirected.headers.get('location')).toBeNull()
  const tooBig = await app.request(url('/Personal/huge'), {
    method: 'PUT', headers: headers(cookie, { 'If-None-Match': '*', 'Content-Length': '2048' }), body: new Uint8Array(2048),
  })
  expect(tooBig.status).toBe(413)
  const body = new ReadableStream<Uint8Array>({
    start(controller) { controller.enqueue(new Uint8Array(768)); controller.enqueue(new Uint8Array(768)); controller.close() },
  })
  const streamed = await app.request(new Request(url('/Personal/chunks'), {
    method: 'PUT', headers: headers(cookie, { 'If-None-Match': '*' }), body, duplex: 'half',
  } as RequestInit))
  expect(streamed.status).toBe(413)
  expect(mock.files.has('/dav/Personal/chunks')).toBe(false)
  const missing = await app.request(url('/Personal/missing'), { method: 'GET', headers: headers(cookie) })
  expect(missing.status).toBe(404)
  const rateLimited = await app.request(url('/Personal/missing'), { method: 'GET', headers: headers(cookie) })
  expect(rateLimited.status).toBe(429)
  expect(send).toHaveBeenCalledTimes(3)
})
