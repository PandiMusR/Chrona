import { serve } from '@hono/node-server'
import { createApp } from './app.js'
import { loadIngressConfig, loadProxyConfig } from './config.js'

try {
  const config = loadProxyConfig(process.env)
  const ingress = config?.ingress ?? loadIngressConfig(process.env)
  const port = Number(process.env.PORT || '8080')
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid PORT.')
  const server = serve({ fetch: createApp(config, { ingress, googleClientId: process.env.GOOGLE_CLIENT_ID }).fetch,
    port, hostname: '0.0.0.0' }, ({ port }) => {
    console.info('Chrona listening on port %d. WebDAV proxy %s.', port, config ? 'enabled' : 'disabled')
  })
  server.on('error', () => {
    console.error('Chrona could not start its HTTP listener.')
    process.exitCode = 1
  })
} catch {
  console.error('Chrona configuration is invalid. Check PORT and the ingress and WebDAV proxy settings.')
  process.exitCode = 1
}
