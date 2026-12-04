import { Hono } from 'hono'
import { HTTPException } from 'hono/http-exception'
import { serveStatic } from '@hono/node-server/serve-static'
import type { IngressConfig, ProxyConfig } from './config.js'
import { mountIngress } from './ingress.js'
import { createProxy } from './proxy.js'
import { createUpstream } from './upstream.js'
import type { SendUpstream } from './upstream.js'

interface AppOptions {
  staticRoot?: string
  send?: SendUpstream
  googleClientId?: string
  ingress?: IngressConfig
}

export function createApp(config?: ProxyConfig, options: AppOptions = {}) {
  const app = new Hono()
  const ingress = config?.ingress ?? options.ingress
  if (ingress) mountIngress(app, ingress)

  if (config) {
    app.get('/api/webdav-targets', (c) => {
      c.header('Cache-Control', 'no-store')
      return c.json([...config.targets.values()].map(({ id, label, baseUrl, root }) => ({ id, label, baseUrl, root })))
    })
    const proxy = createProxy(config, options.send ?? createUpstream())
    app.all('/api/webdav-proxy', (c) => proxy(c.req.raw))
  }
  app.get('/api/config', (c) => {
    c.header('Cache-Control', 'no-store')
    return c.json({ googleClientId: options.googleClientId?.trim() || '', ...(ingress && { ingressSignIn: true }) })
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
