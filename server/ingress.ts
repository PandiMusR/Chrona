import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import type { Context, Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { deleteCookie, getSignedCookie, setSignedCookie } from 'hono/cookie'
import type { IngressConfig } from './config.js'
import { loginPage } from './login-page.js'

const cookieName = 'chrona_session'
const sessionSeconds = 12 * 60 * 60
const maxSessions = 64

// Replace an existing offline worker when sign-in is enabled on a previously public install.
const networkWorker = `
self.addEventListener('install', (event) => event.waitUntil(self.skipWaiting()))
self.addEventListener('activate', (event) => {
  event.waitUntil(Promise.all([
    caches.delete('workbox-precache-v2-' + self.registration.scope),
    caches.delete('chrona-pdf-assets'),
  ]).then(() => self.clients.claim()))
})
`

function digest(value: string) {
  return createHash('sha256').update(value).digest()
}

export function mountIngress(app: Hono, config: IngressConfig) {
  const username = digest(config.username)
  const password = digest(config.password)
  const signingKey = randomBytes(32).toString('base64url')
  const sessions = new Map<string, number>()
  const cookie = {
    path: '/', httpOnly: true, sameSite: 'Lax',
    prefix: config.origin.startsWith('https:') ? 'host' : undefined,
  } as const

  async function session(c: Context) {
    const id = await getSignedCookie(c, signingKey, cookieName, cookie.prefix)
    if (!id) return
    const expires = sessions.get(id)
    if (expires === undefined) return
    if (expires > Date.now()) return id
    sessions.delete(id)
  }

  app.use('*', async (c, next) => {
    c.header('Cache-Control', 'private, no-store')
    await next()
  })
  app.get('/sw.js', (c) => c.body(networkWorker, 200, { 'Content-Type': 'text/javascript; charset=utf-8' }))
  app.get('/login', async (c) => await session(c) ? c.redirect('/', 303) : loginPage(c))
  app.post('/login', async (c, next) => {
    if (c.req.header('Origin') !== config.origin) return c.text('Origin denied.', 403)
    if (c.req.header('Content-Type')?.split(';')[0]?.trim().toLowerCase() !== 'application/x-www-form-urlencoded') {
      return c.text('Expected a sign-in form.', 415)
    }
    await next()
  }, bodyLimit({ maxSize: 8192, onError: (c) => c.text('Sign-in form is too large.', 413) }), async (c) => {
    const form = new URLSearchParams(await c.req.text())
    const validUser = timingSafeEqual(digest(form.get('username') ?? ''), username)
    const validPassword = timingSafeEqual(digest(form.get('password') ?? ''), password)
    if (!validUser || !validPassword) return loginPage(c, true)

    const previous = await session(c)
    if (previous) sessions.delete(previous)
    const now = Date.now()
    for (const [id, expires] of sessions) if (expires <= now) sessions.delete(id)
    if (sessions.size >= maxSessions) {
      const oldest = sessions.keys().next().value
      if (oldest) sessions.delete(oldest)
    }
    const id = randomBytes(32).toString('base64url')
    sessions.set(id, now + sessionSeconds * 1000)
    await setSignedCookie(c, cookieName, id, signingKey, { ...cookie, maxAge: sessionSeconds })
    return c.redirect('/', 303)
  })
  app.post('/logout', async (c) => {
    if (c.req.header('Origin') !== config.origin) return c.text('Origin denied.', 403)
    const id = await session(c)
    if (id) sessions.delete(id)
    deleteCookie(c, cookieName, cookie)
    return c.body(null, 204)
  })
  app.use('*', async (c, next) => {
    if (await session(c)) return next()
    const api = c.req.path.startsWith('/api/')
    if (!api && c.req.method === 'GET' &&
      (c.req.path === '/' || c.req.path === '/index.html' || c.req.header('Sec-Fetch-Mode') === 'navigate')) {
      return c.redirect('/login', 303)
    }
    return c.text('Sign in to Chrona.', 401)
  })
}
