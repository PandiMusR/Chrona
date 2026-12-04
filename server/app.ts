import { Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { serveStatic } from '@hono/node-server/serve-static'
import { davSegments, pathStartsWith, validDavCredentials } from '../shared/dav-paths.js'
import type { AccountStore } from './account-store.js'
import type { IngressConfig, ProxyConfig } from './config.js'
import { accountBody, mountIngress, sameOrigin } from './ingress.js'
import { createProxy } from './proxy.js'
import { createUpstream } from './upstream.js'
import type { SendUpstream } from './upstream.js'

interface AppOptions {
  staticRoot?: string
  send?: SendUpstream
  googleClientId?: string
  ingress?: IngressConfig
  account?: AccountStore
}

export function createApp(config?: ProxyConfig, options: AppOptions = {}) {
  const app = new Hono()
  const ingress = config?.ingress ?? options.ingress
  const account = options.account
  if (ingress) {
    if (!account) throw new Error('Chrona sign-in requires account storage.')
    mountIngress(app, ingress, account)
    app.delete('/api/account/webdav', sameOrigin(ingress.origin), async (c) => {
      await account.clearWebDAV()
      return c.body(null, 204)
    })
  }

  if (config && account) {
    app.get('/api/webdav-targets', (c) => {
      c.header('Cache-Control', 'no-store')
      return c.json([...config.targets.values()].map(({ id, label, baseUrl, root }) => ({ id, label, baseUrl, root })))
    })
    app.put('/api/account/webdav', sameOrigin(config.origin), accountBody, async (c) => {
      const data = await c.req.json<Record<string, unknown>>().catch(() => undefined)
      const { proxyTarget, baseUrl, rootPath, username, appPassword, trustLastModified } = data ?? {}
      const target = typeof proxyTarget === 'string' ? config.targets.get(proxyTarget) : undefined
      if (!target || target.baseUrl !== baseUrl) return c.text('Select an available WebDAV proxy target.', 400)
      if (typeof rootPath !== 'string' || typeof username !== 'string' || typeof appPassword !== 'string' ||
        !validDavCredentials(username.trim(), appPassword)) return c.text('Enter a valid WebDAV username and app password.', 400)
      let root: string[]
      try { root = davSegments(rootPath.trim()) } catch { return c.text('Enter a valid WebDAV root path.', 400) }
      if (!pathStartsWith(root, target.rootSegments)) return c.text('The workspace is outside the configured proxy root.', 403)
      await account.saveWebDAV({
        proxyTarget: target.id, baseUrl: target.baseUrl, rootPath: '/' + root.join('/'),
        username: username.trim(), trustLastModified: trustLastModified === true,
      }, appPassword)
      return c.json(account.webdav)
    })
    const proxy = createProxy(config, options.send ?? createUpstream(), account)
    app.all('/api/webdav-proxy', (c) => proxy(c.req.raw))
  }
  app.get('/api/config', (c) => {
    c.header('Cache-Control', 'no-store')
    return c.json({ googleClientId: options.googleClientId?.trim() || '',
      ...(ingress && { ingressSignIn: true, accountWebDAV: account?.webdav }) })
  })
  app.all('/api/*', (c) => c.body(null, 404, { 'Cache-Control': 'no-store' }))

  const root = options.staticRoot ?? './dist'
  app.use('*', serveStatic({
    root,
    onFound(path, c) {
      c.header('X-Content-Type-Options', 'nosniff')
      c.header('Cache-Control', ingress ? 'private, no-store' :
        path.includes('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache')
    },
  }))
  // Chrona has a single entry URL. Missing assets and API paths retain their 404.
  app.get('/', serveStatic({ root, path: './index.html' }))
  app.onError((error, c) => error instanceof HTTPException ? error.getResponse() :
    c.text('Chrona could not complete the request.', 500))
  return app
}
