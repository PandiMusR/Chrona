import { afterEach, expect, it, vi } from 'vitest'
import { createApp } from '../server/app'
import { loadIngressConfig, loadProxyConfig } from '../server/config'

const origin = 'https://chrona.test'
const credentials = { username: 'chrona', password: 'test-ingress-password' }
const env = {
  CHRONA_PUBLIC_ORIGIN: origin,
  CHRONA_INGRESS_USERNAME: credentials.username,
  CHRONA_INGRESS_PASSWORD: credentials.password,
}

function login(app: ReturnType<typeof createApp>, fields = credentials, formOrigin = origin) {
  return app.request(origin + '/login', {
    method: 'POST', headers: { Origin: formOrigin }, body: new URLSearchParams(fields),
  })
}

afterEach(() => vi.restoreAllMocks())

it('enables native sign-in without a proxy and requires complete ingress configuration', async () => {
  expect(loadIngressConfig({ CHRONA_INGRESS_USERNAME: '', CHRONA_INGRESS_PASSWORD: '' })).toBeUndefined()
  expect(() => loadIngressConfig({ CHRONA_INGRESS_USERNAME: 'chrona' })).toThrow(/at least 16/)
  expect(() => loadIngressConfig({ ...env, CHRONA_PUBLIC_ORIGIN: 'http://chrona.test' })).toThrow(/HTTPS origin/)
  expect(() => loadProxyConfig({
    CHRONA_PROXY_TARGETS: JSON.stringify([{ id: 'dav', label: 'DAV', baseUrl: 'https://dav.test' }]),
  })).toThrow(/ingress login/)

  const app = createApp(undefined, { ingress: loadIngressConfig(env) })
  const root = await app.request(origin + '/')
  expect(root.status).toBe(303)
  expect(root.headers.get('location')).toBe('/login')
  expect(root.headers.get('www-authenticate')).toBeNull()
  const page = await app.request(origin + '/login')
  expect(page.status).toBe(200)
  expect(page.headers.get('cache-control')).toContain('no-store')
  expect(await page.text()).toContain('Sign in to Chrona')
  expect((await app.request(origin + '/api/config')).status).toBe(401)
  expect((await app.request(origin + '/index.html')).headers.get('location')).toBe('/login')
  expect((await app.request(origin + '/assets/entry.js')).status).toBe(401)
  expect((await app.request(origin + '/sw.js')).headers.get('cache-control')).toContain('no-store')
})

it('rejects invalid credentials and cross-origin or oversized sign-in requests', async () => {
  const app = createApp(undefined, { ingress: loadIngressConfig(env) })
  expect((await login(app, credentials, 'https://other.test')).status).toBe(403)
  expect((await login(app, { ...credentials, password: 'x'.repeat(9000) })).status).toBe(413)
  const bad = await login(app, { ...credentials, password: 'wrong-password' })
  expect(bad.status).toBe(401)
  expect(bad.headers.get('www-authenticate')).toBeNull()
  expect(bad.headers.get('set-cookie')).toBeNull()
  const body = await bad.text()
  expect(body).toContain('The username or password is incorrect.')
  expect(body).not.toContain('wrong-password')
})

it('issues a signed HTTPS session and revokes it on sign-out', async () => {
  const app = createApp(undefined, { ingress: loadIngressConfig(env) })
  const response = await login(app)
  const setCookie = response.headers.get('set-cookie')!
  expect(setCookie).toMatch(/^__Host-chrona_session=/u)
  expect(setCookie).toContain('HttpOnly')
  expect(setCookie).toContain('SameSite=Lax')
  expect(setCookie).toContain('Secure')
  const cookie = setCookie.split(';')[0]!
  expect(response.status).toBe(303)
  expect(response.headers.get('location')).toBe('/')
  const api = (value: string) => app.request(origin + '/api/config', { headers: { Cookie: value } })
  expect(await (await api(cookie)).json()).toMatchObject({ ingressSignIn: true })
  expect((await app.request(origin + '/api/webdav-targets', { headers: { Cookie: cookie } })).status).toBe(404)
  // Keep the real signed session ID and alter its signature.
  const altered = cookie.replace(/\.[A-Za-z0-9]/u, (match) => match === '.A' ? '.B' : '.A')
  expect(altered).not.toBe(cookie)
  expect((await api(altered)).status).toBe(401)
  expect((await app.request(origin + '/logout', {
    method: 'POST', headers: { Cookie: cookie, Origin: 'https://other.test' },
  })).status).toBe(403)
  expect((await api(cookie)).status).toBe(200)
  const logout = await app.request(origin + '/logout', { method: 'POST', headers: { Cookie: cookie, Origin: origin } })
  expect(logout.status).toBe(204)
  expect(logout.headers.get('set-cookie')).toContain('Max-Age=0')
  expect((await api(cookie)).status).toBe(401)
})

it('expires sessions on the server and allows cookies on loopback HTTP', async () => {
  const local = 'http://localhost:8080'
  const app = createApp(undefined, { ingress: loadIngressConfig({ ...env, CHRONA_PUBLIC_ORIGIN: '' }) })
  const now = Date.now()
  vi.spyOn(Date, 'now').mockReturnValue(now)
  const response = await login(app, credentials, local)
  const setCookie = response.headers.get('set-cookie')!
  expect(setCookie).toMatch(/^chrona_session=/u)
  expect(setCookie).not.toContain('Secure')
  const headers = { Cookie: setCookie.split(';')[0]! }
  expect((await app.request(local + '/api/config', { headers })).status).toBe(200)
  vi.mocked(Date.now).mockReturnValue(now + 12 * 60 * 60 * 1000)
  expect((await app.request(local + '/api/config', { headers })).status).toBe(401)
})
