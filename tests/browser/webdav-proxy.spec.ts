import { startLocalIfNeeded } from './local-onboarding'
import { readFile } from 'node:fs/promises'
import { once } from 'node:events'
import { serve } from '@hono/node-server'
import { expect, test } from '@playwright/test'
import { request } from 'undici'
import { createApp } from '../../server/app'
import { loadIngressConfig, loadProxyConfig } from '../../server/config'
import { startMockWebDAV } from '../fixtures/webdav'
import { temporaryAccount } from '../fixtures/account'
import { davAccount, davAuthorization } from '../../shared/dav-paths'
import type { Page } from '@playwright/test'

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
  const account = await temporaryAccount(ingress.password)
  const { origin } = server
  server.setApp(createApp(loadProxyConfig({
    CHRONA_PUBLIC_ORIGIN: origin, ...ingressEnv,
    CHRONA_PROXY_TARGETS: JSON.stringify([{ id: 'nextcloud', label: 'Nextcloud', baseUrl: upstream, root: '/Personal' }]),
  }), { account: account.account, send: (_target, destination, init) => request(mock.origin + destination.pathname, init) }))

  const context = await browser.newContext({ colorScheme: 'dark' })
  try {
    const page = await context.newPage()
    await page.clock.setFixedTime(new Date('2026-12-04T16:02:00Z'))
    await page.goto(origin + '/')
    await expect(page).toHaveURL(origin + '/login')
    await expect(page.getByRole('heading', { name: 'Sign in to Chrona' })).toBeVisible()
    await expect(page.locator('html')).toHaveCSS('background-color', 'rgb(20, 20, 19)')
    await page.getByRole('button', { name: 'Show password', exact: true }).click()
    await expect(page.getByLabel('Password', { exact: true })).toHaveAttribute('type', 'text')
    await page.getByRole('button', { name: 'Hide password', exact: true }).click()
    await page.getByLabel('Username').fill(ingress.username)
    await page.getByLabel('Password', { exact: true }).fill('incorrect')
    await page.getByRole('button', { name: 'Sign in' }).click()
    await expect(page.getByRole('alert')).toHaveText('The username or password is incorrect.')
    await page.getByLabel('Username').fill(ingress.username)
    await page.getByLabel('Password', { exact: true }).fill(ingress.password)
    await page.getByRole('button', { name: 'Sign in' }).click()
    await expect(page).toHaveURL(origin + '/')
    expect((await context.cookies(origin)).find((cookie) => cookie.name === 'chrona_session'))
      .toMatchObject({ httpOnly: true, sameSite: 'Lax' })
    await startLocalIfNeeded(page)
    const editor = page.getByRole('textbox', { name: 'Markdown editor' })
    await expect(editor).toBeVisible()
    await page.getByRole('button', { name: 'Settings' }).click()
    const settings = page.getByRole('dialog', { name: 'Settings' })
    await settings.getByRole('tab', { name: 'Storage' }).click()
    await settings.getByLabel('Storage provider').selectOption('webdav')
    await settings.getByLabel('Connection route').selectOption('nextcloud')
    await expect(settings.getByLabel('Base URL')).toHaveValue(upstream)
    await settings.getByLabel('Username').fill('alex')
    await settings.getByLabel('App Password', { exact: true }).fill('test-app-password')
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
        reply.writeHead(423).end()
        return true
      }
    })
    await editor.fill('# A new draft')
    await expect(page.getByRole('alert')).toContainText('Close it in Nextcloud Text or unlock it on the server, then retry.')
    await page.getByRole('button', { name: 'Settings' }).click()
    await settings.getByRole('tab', { name: 'Account' }).click()
    await settings.getByRole('button', { name: 'Sign out', exact: true }).click()
    await expect(settings.getByRole('alert')).toHaveText('Resolve unsaved notes before signing out.')
    await settings.getByRole('button', { name: 'Close' }).click()
    await expect(editor).toContainText('A new draft')
    mock.setIntercept(undefined)
    await page.getByRole('button', { name: 'Retry save' }).click()
    await expect(page.getByText('Saved', { exact: true })).toBeVisible()
    expect(mock.files.get(note)?.bytes.toString()).toBe('# A new draft')
    await page.reload()
    await expect(editor).toBeVisible()
    await expect(editor).not.toContainText('A new draft')
    await page.evaluate(async () => { await navigator.serviceWorker.ready })
    await page.getByRole('button', { name: 'Settings' }).click()
    await settings.getByRole('tab', { name: 'Account' }).click()
    await settings.getByRole('button', { name: 'Sign out', exact: true }).click()
    await expect(page).toHaveURL(origin + '/login')
    await page.goto(origin + '/')
    await expect(page.getByRole('heading', { name: 'Sign in to Chrona' })).toBeVisible()
    const response = await context.request.get(origin + '/api/webdav-targets')
    expect(response.status()).toBe(401)
    expect(response.headers()['www-authenticate']).toBeUndefined()
  } finally {
    await context.close()
    await Promise.all([mock.close(), server.close(), account.close()])
  }
})

async function signIn(page: Page, origin: string, password = ingress.password) {
  await page.clock.setFixedTime(new Date('2026-12-04T16:02:00Z'))
  await page.goto(origin)
  await page.getByLabel('Username').fill(ingress.username)
  await page.getByLabel('Password', { exact: true }).fill(password)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page).toHaveURL(origin + '/')
}

test('opens a saved account workspace on a fresh device and manages the account in Settings', async ({ page, browser }) => {
  const server = await startChrona()
  const account = await temporaryAccount(ingress.password)
  const mock = await startMockWebDAV()
  const fresh = await browser.newContext({ viewport: { width: 400, height: 530 } })
  const origin = server.origin
  const upstream = 'https://dav.chrona.test/dav'
  mock.setFile('/dav/Personal/Diary/2026/12-Desember/2026-12-04.md', '# Shared diary')
  server.setApp(createApp(loadProxyConfig({
    CHRONA_PUBLIC_ORIGIN: origin, ...ingressEnv,
    CHRONA_PROXY_TARGETS: JSON.stringify([{ id: 'nextcloud', label: 'Nextcloud', baseUrl: upstream, root: '/Personal' }]),
  }), { account: account.account, send: (_target, destination, init) => request(mock.origin + destination.pathname, init) }))
  try {
    await signIn(page, origin)
    await page.getByRole('button', { name: 'Set up WebDAV' }).click()
    const settings = page.getByRole('dialog', { name: 'Settings' })
    await settings.getByLabel('Connection route').selectOption('nextcloud')
    await settings.getByLabel('Username').fill('alex')
    await settings.getByLabel('App Password', { exact: true }).fill('test-app-password')
    await settings.getByRole('button', { name: 'Show app password' }).click()
    await expect(settings.getByLabel('App Password', { exact: true })).toHaveAttribute('type', 'text')
    await settings.getByRole('button', { name: 'Hide app password' }).click()
    await settings.getByLabel('Save to Chrona account').check()
    await settings.getByRole('button', { name: 'Save and use WebDAV' }).click()
    await expect(settings.getByText('WebDAV connected.', { exact: true })).toBeVisible()
    await expect(settings.getByLabel('App Password', { exact: true })).toHaveValue('')

    // A browser can report offline even while reaching the proxy successfully.
    await fresh.addInitScript(() => Object.defineProperty(navigator, 'onLine', { get: () => false }))
    const other = await fresh.newPage()
    const proxyCall = other.waitForRequest((incoming) => incoming.url().includes('/api/webdav-proxy?'))
    await signIn(other, origin)
    await expect(other.getByRole('textbox', { name: 'Markdown editor' })).toContainText('Shared diary')
    await expect(other.getByRole('heading', { name: 'Where should your notes live?' })).toHaveCount(0)
    const headers = (await proxyCall).headers()
    expect(headers[davAccount.toLowerCase()]).toBe('1')
    expect(headers[davAuthorization.toLowerCase()]).toBeUndefined()

    await other.getByRole('button', { name: 'Settings' }).click()
    const accountSettings = other.getByRole('dialog', { name: 'Settings' })
    await accountSettings.getByRole('tab', { name: 'Storage' }).click()
    await expect(accountSettings.getByRole('definition').filter({ hasText: /^Connected$/u })).toBeVisible()
    const header = accountSettings.locator('header')
    const initialTop = (await header.boundingBox())!.y
    await accountSettings.evaluate((dialog) => { dialog.scrollTop = dialog.scrollHeight })
    await expect.poll(() => accountSettings.evaluate((dialog) => dialog.scrollTop)).toBeGreaterThan(0)
    expect(Math.abs((await header.boundingBox())!.y - initialTop)).toBeLessThan(1)
    await accountSettings.getByRole('tab', { name: 'Account' }).click()
    await accountSettings.getByText('Change password', { exact: true }).click()
    const nextPassword = 'test-password-after-change'
    await accountSettings.getByLabel('Current password', { exact: true }).fill(ingress.password)
    await accountSettings.getByLabel('New password', { exact: true }).fill(nextPassword)
    await accountSettings.getByLabel('Confirm new password', { exact: true }).fill(nextPassword)
    await accountSettings.getByRole('button', { name: 'Update password' }).click()
    await expect(accountSettings.getByText('Password changed. Other Chrona sessions were signed out.')).toBeVisible()
    await page.reload()
    await expect(page).toHaveURL(origin + '/login')
    await signIn(page, origin, nextPassword)
    await expect(page.getByRole('textbox', { name: 'Markdown editor' })).toContainText('Shared diary')

    await accountSettings.getByRole('tab', { name: 'Storage' }).click()
    await accountSettings.getByRole('button', { name: 'Clear saved account credentials' }).click()
    await expect(accountSettings.getByText('Saved account credentials cleared.')).toBeVisible()
    expect(account.account.webdav).toBeUndefined()
  } finally {
    await fresh.close()
    await Promise.all([server.close(), account.close(), mock.close()])
  }
})

test('replaces an existing offline shell when sign-in is enabled and keeps local notes', async ({ page }) => {
  const server = await startChrona()
  const account = await temporaryAccount(ingress.password)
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
    server.setApp(createApp(undefined, { ingress: loadIngressConfig({ CHRONA_PUBLIC_ORIGIN: origin, ...ingressEnv }),
      account: account.account }))
    await page.evaluate(async () => { await (await navigator.serviceWorker.ready).update() })
    await expect.poll(precached).toBe(false)
    await page.goto(origin)
    await expect(page).toHaveURL(origin + '/login')
    await page.getByLabel('Username').fill(ingress.username)
    await page.getByLabel('Password', { exact: true }).fill(ingress.password)
    await page.getByRole('button', { name: 'Sign in' }).click()
    await expect(editor).toContainText('A local note')
  } finally {
    await Promise.all([server.close(), account.close()])
  }
})

test('loads more than 10 Media tab thumbnails cleanly under the Hono proxy concurrency cap', async ({ page }) => {
  const png = await readFile(new URL('../../public/chrona-192.png', import.meta.url))
  const mock = await startMockWebDAV()
  const upstream = 'https://dav.chrona.test/dav'
  mock.setFile('/dav/Personal/Diary/2026/12-Desember/2026-12-04.md', '# Diary with many photos')
  for (let i = 1; i <= 14; i += 1) {
    const day = String(Math.min(i, 28)).padStart(2, '0')
    mock.setFile(`/dav/Personal/Diary/2026/12-Desember/attachments/2026-12-${day}_1000.png`, png, 'image/png')
  }

  let activeImageReads = 0
  let peakImageReads = 0
  const proxyStatuses: number[] = []
  const server = await startChrona()
  const account = await temporaryAccount(ingress.password)
  const { origin } = server
  server.setApp(createApp(loadProxyConfig({
    CHRONA_PUBLIC_ORIGIN: origin,
    CHRONA_PROXY_CONCURRENT_REQUESTS: '8',
    ...ingressEnv,
    CHRONA_PROXY_TARGETS: JSON.stringify([{ id: 'nextcloud', label: 'Nextcloud', baseUrl: upstream, root: '/Personal' }]),
  }), {
    account: account.account,
    async send(_target, destination, init) {
      const isPngRead = destination.pathname.endsWith('.png') && (init?.method ?? 'GET') === 'GET'
      if (isPngRead) {
        activeImageReads += 1
        peakImageReads = Math.max(peakImageReads, activeImageReads)
        await new Promise((resolve) => setTimeout(resolve, 35))
      }
      try {
        return await request(mock.origin + destination.pathname, init)
      } finally {
        if (isPngRead) activeImageReads -= 1
      }
    },
  }))

  page.on('response', (response) => {
    if (response.url().includes('/api/webdav-proxy')) proxyStatuses.push(response.status())
  })

  try {
    await signIn(page, origin)
    await startLocalIfNeeded(page)
    const editor = page.getByRole('textbox', { name: 'Markdown editor' })
    await expect(editor).toBeVisible()
    await page.getByRole('button', { name: 'Settings' }).click()
    const settings = page.getByRole('dialog', { name: 'Settings' })
    await settings.getByRole('tab', { name: 'Storage' }).click()
    await settings.getByLabel('Storage provider').selectOption('webdav')
    await settings.getByLabel('Connection route').selectOption('nextcloud')
    await settings.getByLabel('Username').fill('alex')
    await settings.getByLabel('App Password', { exact: true }).fill('test-app-password')
    await settings.getByRole('button', { name: 'Use WebDAV' }).click()
    await expect(settings.getByText('WebDAV connected.')).toBeVisible()
    await settings.getByRole('button', { name: 'Close' }).click()
    await expect(editor).toContainText('Diary with many photos')

    await page.getByRole('button', { name: /Journal date:/ }).click()
    const popover = page.getByRole('dialog', { name: 'Choose journal date' })
    await popover.getByRole('tab', { name: 'Media' }).click()
    const tiles = popover.locator('.media-tile')
    await expect(tiles).toHaveCount(14)

    // Scroll through the media panel so every tile enters the IntersectionObserver viewport.
    const panel = popover.locator('.date-media-panel')
    await panel.evaluate((el) => { el.scrollTop = el.scrollHeight })
    await expect.poll(async () => {
      return tiles.evaluateAll((nodes) =>
        nodes.filter((node) => {
          const img = node.querySelector('img')
          return img instanceof HTMLImageElement && img.naturalWidth === 192
        }).length,
      )
    }, { timeout: 10_000 }).toBe(14)

    expect(peakImageReads).toBeLessThanOrEqual(3)
    expect(proxyStatuses).not.toContain(429)
  } finally {
    await Promise.all([server.close(), account.close(), mock.close()])
  }
})
