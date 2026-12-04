import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import type { Context, Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { deleteCookie, getSignedCookie, setSignedCookie } from 'hono/cookie'
import type { AccountStore } from './account-store.js'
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

export function mountIngress(app: Hono, config: IngressConfig, account: AccountStore) {
  const username = digest(config.username)
  const signingKey = randomBytes(32).toString('base64url')
  const sessions = new Map<string, { expires: number; revision: string }>()
  let passwordChecks = 0
  const cookie = {
    path: '/', httpOnly: true, sameSite: 'Lax',
    prefix: config.origin.startsWith('https:') ? 'host' : undefined,
  } as const

  async function session(c: Context) {
    const id = await getSignedCookie(c, signingKey, cookieName, cookie.prefix)
    if (!id) return
    const current = sessions.get(id)
    if (current?.revision === account.passwordRevision && current.expires > Date.now()) return id
    sessions.delete(id)
  }

  async function issueSession(c: Context, revision: string) {
    const previous = await session(c)
    if (previous) sessions.delete(previous)
    const now = Date.now()
    for (const [id, info] of sessions) {
      if (info.expires <= now || info.revision !== account.passwordRevision) sessions.delete(id)
    }
    if (sessions.size >= maxSessions) {
      const oldest = sessions.keys().next().value
      if (oldest) sessions.delete(oldest)
    }
    const id = randomBytes(32).toString('base64url')
    sessions.set(id, { expires: now + sessionSeconds * 1000, revision })
    await setSignedCookie(c, cookieName, id, signingKey, { ...cookie, maxAge: sessionSeconds })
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
  }, bodyLimit({ maxSize: 16 * 1024, onError: (c) => c.text('Sign-in form is too large.', 413) }), async (c) => {
    const form = new URLSearchParams(await c.req.text())
    const validUser = timingSafeEqual(digest(form.get('username') ?? ''), username)
    if (passwordChecks >= 2) return c.text('Chrona is busy. Try signing in again shortly.', 429)
    passwordChecks++
    try {
      const revision = await account.verifyPassword(form.get('password') ?? '')
      if (!validUser || !revision) return loginPage(c, true)
      await issueSession(c, revision)
      return c.redirect('/', 303)
    } finally {
      passwordChecks--
    }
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
  app.post('/api/account/password', sameOrigin(config.origin), accountBody, async (c) => {
    const form = await c.req.json<Record<string, unknown>>().catch(() => undefined)
    const { currentPassword, newPassword, confirmation } = form ?? {}
    if (typeof currentPassword !== 'string' || !currentPassword || typeof newPassword !== 'string' ||
      newPassword.length < 16 || newPassword.length > 1024 || newPassword !== confirmation) {
      return c.text('Enter the current password and confirm a new password of at least 16 characters.', 400)
    }
    if (passwordChecks >= 2) return c.text('Chrona is busy. Try again shortly.', 429)
    passwordChecks++
    try {
      const revision = await account.verifyPassword(currentPassword)
      if (!revision) return c.text('The current password is incorrect.', 403)
      const changed = await account.changePassword(revision, newPassword)
      if (!changed) return c.text('The password changed in another session. Sign in again.', 409)
      await issueSession(c, changed)
      return c.body(null, 204)
    } finally {
      passwordChecks--
    }
  })
}

export const sameOrigin = (origin: string) => async (c: Context, next: () => Promise<void>) => {
  if (c.req.header('Origin') !== origin) return c.text('Origin denied.', 403)
  await next()
}

export const accountBody = bodyLimit({ maxSize: 24 * 1024, onError: (c) => c.text('Account settings are too large.', 413) })
