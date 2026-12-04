import { startLocalIfNeeded } from './local-onboarding'
import { once } from 'node:events'
import { serve } from '@hono/node-server'
import { expect, test } from '@playwright/test'
import { request } from 'undici'
import { createApp } from '../../server/app'
import { loadIngressConfig, loadProxyConfig } from '../../server/config'
import { startMockWebDAV } from '../fixtures/webdav'

async function startChrona() {
  let app = createApp()
  const server = serve({ fetch: (request, environment) => app.fetch(request, environment), port: 0, hostname: '127.0.0.1' })
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('The Hono test server did not bind.')
  return {
    origin: 'http://127.0.0.1:' + address.port,
    setApp(next: typeof app) { app = next },
    close: () => new Promise<void>((resolve) => { server.close(() => resolve()) }),
  }
}

const ingress = { username: 'chrona', password: 'test-ingress-password' }
const ingressEnv = {
  CHRONA_INGRESS_USERNAME: ingress.username, CHRONA_INGRESS_PASSWORD: ingress.password,
}

test('connects through the authenticated same-origin WebDAV proxy from Settings', async ({ browser }) => {
  const mock = await startMockWebDAV()
  const note = '/dav/Personal/Diary/2026/12-Desember/2026-12-04.md'
  const upstream = 'https://dav.chrona.test/dav'
  mock.setFile(note, '# Proxied diary')
  const server = await startChrona()
  const { origin } = server
  server.setApp(createApp(loadProxyConfig({
    CHRONA_PUBLIC_ORIGIN: origin, ...ingressEnv,
    CHRONA_PROXY_TARGETS: JSON.stringify([{ id: 'nextcloud', label: 'Nextcloud', baseUrl: upstream, root: '/Personal' }]),
  }), { send: (_target, destination, init) => request(mock.origin + destination.pathname, init) }))

  const context = await browser.newContext({ colorScheme: 'dark' })
  try {
    const page = await context.newPage()
    await page.clock.setFixedTime(new Date('2026-12-04T16:02:00Z'))
    await page.goto(origin + '/')
    await expect(page).toHaveURL(origin + '/login')
    await expect(page.getByRole('heading', { name: 'Sign in to Chrona' })).toBeVisible()
    await expect(page.locator('html')).toHaveCSS('background-color', 'rgb(20, 20, 19)')
    await page.getByLabel('Username').fill(ingress.username)
    await page.getByLabel('Password').fill('incorrect')
    await page.getByRole('button', { name: 'Sign in' }).click()
    await expect(page.getByRole('alert')).toHaveText('The username or password is incorrect.')
    await page.getByLabel('Username').fill(ingress.username)
    await page.getByLabel('Password').fill(ingress.password)
    await page.getByRole('button', { name: 'Sign in' }).click()
    await expect(page).toHaveURL(origin + '/')
    expect((await context.cookies(origin)).find((cookie) => cookie.name === 'chrona_session'))
      .toMatchObject({ httpOnly: true, sameSite: 'Lax' })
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
    mock.setIntercept((entry, reply) => {
      if (entry.path === note && entry.method === 'PUT') {
        reply.writeHead(503).end()
        return true
      }
    })
    await editor.fill('# A new draft')
    await page.getByRole('button', { name: 'Settings' }).click()
    await settings.getByRole('button', { name: 'Sign out', exact: true }).click()
    await expect(settings.getByRole('alert')).toHaveText('Resolve unsaved notes before signing out.')
    await settings.getByRole('button', { name: 'Close' }).click()
    await expect(editor).toContainText('A new draft')
    mock.setIntercept(undefined)
    await editor.fill('# Saved after retry')
    await expect(page.getByText('Saved', { exact: true })).toBeVisible()
    await page.reload()
    await expect(editor).toBeVisible()
    await expect(editor).not.toContainText('Saved after retry')
    await page.evaluate(async () => { await navigator.serviceWorker.ready })
    await page.getByRole('button', { name: 'Settings' }).click()
    await settings.getByRole('button', { name: 'Sign out', exact: true }).click()
    await expect(page).toHaveURL(origin + '/login')
    await page.goto(origin + '/')
    await expect(page.getByRole('heading', { name: 'Sign in to Chrona' })).toBeVisible()
    const response = await context.request.get(origin + '/api/webdav-targets')
    expect(response.status()).toBe(401)
    expect(response.headers()['www-authenticate']).toBeUndefined()
  } finally {
    await context.close()
    await Promise.all([mock.close(), server.close()])
  }
})

test('replaces an existing offline shell when sign-in is enabled and keeps local notes', async ({ page }) => {
  const server = await startChrona()
  const { origin } = server
  try {
    await page.goto(origin)
    await startLocalIfNeeded(page)
    const editor = page.getByRole('textbox', { name: 'Markdown editor' })
    await editor.fill('# A local note')
    await expect(page.getByText('Saved', { exact: true })).toBeVisible()
    const precached = () => page.evaluate(async () => (await caches.keys()).some((name) => name.includes('precache')))
    await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true)
    await expect.poll(precached).toBe(true)
    server.setApp(createApp(undefined, { ingress: loadIngressConfig({ CHRONA_PUBLIC_ORIGIN: origin, ...ingressEnv }) }))
    await page.evaluate(async () => { await (await navigator.serviceWorker.ready).update() })
    await expect.poll(precached).toBe(false)
    await page.goto(origin)
    await expect(page).toHaveURL(origin + '/login')
    await page.getByLabel('Username').fill(ingress.username)
    await page.getByLabel('Password').fill(ingress.password)
    await page.getByRole('button', { name: 'Sign in' }).click()
    await expect(editor).toContainText('A local note')
  } finally {
    await server.close()
  }
})
