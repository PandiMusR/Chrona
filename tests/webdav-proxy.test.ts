import { request } from 'undici'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createApp } from '../server/app'
import { loadProxyConfig } from '../server/config'
import { allowedAddress, checkedAddresses } from '../server/upstream'
import type { SendUpstream } from '../server/upstream'
import { davAuthorization, davTargetBase } from '../shared/dav-paths'
import { storagePath } from '../src/storage/provider'
import { WebDAVProvider } from '../src/storage/webdav/provider'
import { startMockWebDAV } from './fixtures/webdav'

const chrona = 'https://chrona.test'
const baseUrl = 'https://dav.chrona.test/dav'
const username = 'chrona'
const password = 'test-ingress-password'
const root = '/Personal'
const appPassword = 'Basic ' + Buffer.from('alex:test-app-password').toString('base64')
let mock: Awaited<ReturnType<typeof startMockWebDAV>>

beforeEach(async () => { mock = await startMockWebDAV() })
afterEach(async () => { vi.unstubAllGlobals(); await mock.close() })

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
  return { app: createApp(options, { send }), send }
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
    return app.request(String(resource), { ...init, headers: requestHeaders })
  })
  const item = storagePath('Diary/2026/12-Desember/2026-12-04.md')
  const revision = await provider.write({ path: item, bytes: new Blob(['note']), condition: { kind: 'create' } })
  expect(await (await provider.read(item)).bytes.text()).toBe('note')
  const head = await app.request(url('/Personal/' + item), { method: 'HEAD', headers: headers(cookie) })
  expect(head.status).toBe(200)
  expect(head.headers.get('content-length')).toBe('4')
  expect(mock.requests.at(-1)?.method).toBe('HEAD')
  await provider.delete(item, { kind: 'delete', expected: revision! })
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
  const blocked = createApp(config(loopback))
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
