import { serve } from '@hono/node-server'
import { AccountStore } from './account-store.js'
import { createApp } from './app.js'
import { loadIngressConfig, loadProxyConfig } from './config.js'

try {
  const config = loadProxyConfig(process.env)
  const ingress = config?.ingress ?? loadIngressConfig(process.env)
  const port = Number(process.env.PORT || '8080')
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid PORT.')
  const account = ingress && await AccountStore.open(
    process.env.CHRONA_DATA_DIR || '.chrona-data', ingress.password, process.env.CHRONA_DATA_KEY,
  )
  const server = serve({ fetch: createApp(config, { ingress, account, googleClientId: process.env.GOOGLE_CLIENT_ID }).fetch,
    port, hostname: '0.0.0.0' }, ({ port }) => {
    console.info('Chrona listening on port %d. WebDAV proxy %s.', port, config ? 'enabled' : 'disabled')
  })
  server.on('error', () => {
    console.error('Chrona could not start its HTTP listener.')
    process.exitCode = 1
  })
} catch {
  console.error('Chrona could not start. Check PORT, ingress and WebDAV settings, and account data directory and key.')
  process.exitCode = 1
}
