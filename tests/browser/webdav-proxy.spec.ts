import { startLocalIfNeeded } from './local-onboarding'
import { once } from 'node:events'
import { serve } from '@hono/node-server'
import { expect, test } from '@playwright/test'
import { request } from 'undici'
import { createApp } from '../../server/app'
import { loadProxyConfig } from '../../server/config'
import { startMockWebDAV } from '../fixtures/webdav'

test('connects through the authenticated same-origin WebDAV proxy from Settings', async ({ browser }) => {
  const mock = await startMockWebDAV()
  const note = '/dav/Personal/Diary/2026/12-Desember/2026-12-04.md'
  const upstream = 'https://dav.chrona.test/dav'
  const ingress = { username: 'chrona', password: 'test-ingress-password' }
  mock.setFile(note, '# Proxied diary')
  let app = createApp()
  const server = serve({ fetch: (request, environment) => app.fetch(request, environment), port: 0, hostname: '127.0.0.1' })
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('The Hono test server did not bind.')
  const origin = 'http://127.0.0.1:' + address.port
  app = createApp(loadProxyConfig({
    CHRONA_PUBLIC_ORIGIN: origin, CHRONA_INGRESS_USERNAME: ingress.username, CHRONA_INGRESS_PASSWORD: ingress.password,
    CHRONA_PROXY_TARGETS: JSON.stringify([{ id: 'nextcloud', label: 'Nextcloud', baseUrl: upstream, root: '/Personal' }]),
  }), { send: (_target, destination, init) => request(mock.origin + destination.pathname, init) })

  const context = await browser.newContext({ httpCredentials: ingress })
  try {
    const page = await context.newPage()
    await page.clock.setFixedTime(new Date('2026-12-04T16:02:00Z'))
    await page.goto(origin + '/')
    await startLocalIfNeeded(page)
    const editor = page.getByRole('textbox', { name: 'Markdown editor' })
    await expect(editor).toBeVisible()
    await page.getByRole('button', { name: 'Settings' }).click()
    const settings = page.getByRole('dialog', { name: 'Settings' })
    await settings.getByLabel('Storage provider').selectOption('webdav')
    await settings.getByLabel('Connection route').selectOption('nextcloud')
    await expect(settings.getByLabel('Base URL')).toHaveValue(upstream)
    await settings.getByLabel('Username').fill('alex')
    await settings.getByLabel('App Password').fill('test-app-password')
    await settings.getByRole('button', { name: 'Use WebDAV' }).click()
    await expect(settings.getByText('WebDAV connected.')).toBeVisible()
    await settings.getByRole('button', { name: 'Close' }).click()
    await expect(editor).toContainText('Proxied diary')
    await editor.fill('# Saved through the proxy')
    await expect(page.getByText('Saved', { exact: true })).toBeVisible()
    expect(mock.files.get(note)?.bytes.toString()).toBe('# Saved through the proxy')
    expect(mock.requests.find((entry) => entry.path === note && entry.method === 'PUT')?.headers.authorization)
      .toBe('Basic ' + Buffer.from('alex:test-app-password').toString('base64'))
    await page.reload()
    await expect(editor).not.toContainText('Saved through the proxy')
  } finally {
    await context.close()
    await Promise.all([mock.close(), new Promise<void>((resolve) => { server.close(() => resolve()) })])
  }
})
