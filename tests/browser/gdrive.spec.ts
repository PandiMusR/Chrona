import { expect, test } from '@playwright/test'
import { mockDrive } from '../fixtures/drive'

test('offers all three storage choices and starts Local in one click', async ({ page }) => {
  await page.goto('/')
  const picker = page.getByRole('region', { name: 'Where should your notes live?' })
  await expect(picker).toBeVisible()
  const desktop = await page.locator('.app-shell').evaluate((shell) => {
    const bounds = (selector: string) => shell.querySelector(selector)!.getBoundingClientRect()
    const { top, bottom } = bounds('main')
    const onboarding = bounds('.storage-onboarding')
    return {
      horizontalOffset: Math.abs(onboarding.left + onboarding.width / 2 - innerWidth / 2),
      verticalOffset: Math.abs(onboarding.top + onboarding.height / 2 - (top + bottom) / 2),
      leftInset: bounds('.brand').left,
      rightInset: innerWidth - bounds('.settings-button').right,
    }
  })
  expect(desktop.horizontalOffset).toBeLessThan(1)
  expect(desktop.verticalOffset).toBeLessThan(1)
  expect(Math.abs(desktop.leftInset - desktop.rightInset)).toBeLessThan(1)
  const actionWidths = await picker.getByRole('button').evaluateAll((buttons) => buttons.map((button) => button.clientWidth))
  expect(new Set(actionWidths).size).toBe(1)
  await expect(page.getByRole('navigation', { name: 'Workspaces' })).toBeHidden()
  await expect(picker.getByText('Local (Offline)', { exact: true })).toBeVisible()
  await expect(picker.getByRole('button', { name: 'Set up WebDAV' })).toBeVisible()
  await expect(picker.getByRole('button', { name: 'Set up Google Drive' })).toBeVisible()
  await page.setViewportSize({ width: 390, height: 844 })
  const mobileBrand = (await page.getByText('Chrona', { exact: true }).boundingBox())!
  const mobileSettings = (await page.getByRole('button', { name: 'Settings' }).boundingBox())!
  expect(mobileBrand.x).toBeLessThan(24)
  expect(mobileSettings.x + mobileSettings.width).toBeGreaterThan(366)
  await picker.getByRole('button', { name: 'Start with Local' }).click()
  await expect(page.getByRole('textbox', { name: 'Markdown editor' })).toBeVisible()
  await page.reload()
  await expect(page.getByRole('textbox', { name: 'Markdown editor' })).toBeVisible()
  await expect(picker).toHaveCount(0)
})

test.describe('Google Drive onboarding with mocked GIS and Drive v3', () => {
  test.use({ serviceWorkers: 'block' })

  test('sets up Drive, preserves a draft after token expiry, and saves it after sign-in', async ({ page }) => {
    const mock = mockDrive(2)
    const cors = {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, PATCH, PUT, OPTIONS',
      'Access-Control-Allow-Headers': 'authorization, content-type, x-upload-content-type, x-upload-content-length, content-range',
      'Access-Control-Expose-Headers': 'Location',
    }
    await page.route('https://www.googleapis.com/**', async (route) => {
      const request = route.request()
      if (request.method() === 'OPTIONS') {
        await route.fulfill({ status: 204, headers: cors })
        return
      }
      const data = request.postDataBuffer()
      const response = await mock.fetch(request.url(), {
        method: request.method(), headers: request.headers(), body: data ? Uint8Array.from(data) : undefined,
      })
      await route.fulfill({ status: response.status, headers: { ...Object.fromEntries(response.headers), ...cors },
        body: Buffer.from(await response.arrayBuffer()) })
    })
    await page.route('https://accounts.google.com/gsi/client', (route) => route.fulfill({
      contentType: 'application/javascript',
      body: `
        let number = 0
        window.oauthRequests = []
        window.google = { accounts: { oauth2: {
          initTokenClient(config) {
            window.oauthRequests.push({ clientId: config.client_id, scope: config.scope, incremental: config.include_granted_scopes })
            return { requestAccessToken() {
              setTimeout(() => config.callback({ access_token: 'mock-token-' + ++number, expires_in: 3600, scope: config.scope }), 0)
            } }
          },
          hasGrantedAllScopes(response, scope) { return response.scope === scope },
        } } }
      `,
    }))
    await page.clock.setFixedTime(new Date('2026-12-04T16:02:00Z'))
    await page.goto('/')
    await page.getByRole('button', { name: 'Set up Google Drive' }).click()
    const settings = page.getByRole('dialog', { name: 'Settings' })
    await expect(settings.getByLabel('Storage provider')).toHaveValue('gdrive')
    await settings.getByLabel('Client ID override').fill('123-chrona-test.apps.googleusercontent.com')
    await settings.getByLabel('Root folder name').fill('Writing desk')
    await settings.getByRole('button', { name: 'Sign in to Google Drive' }).click()
    await expect(settings.getByText('Google Drive · Connected')).toBeVisible()
    await settings.getByRole('button', { name: 'Close' }).click()
    const editor = page.getByRole('textbox', { name: 'Markdown editor' })
    await editor.fill('# Saved to Drive')
    await expect(page.getByText('Saved', { exact: true })).toBeVisible()
    const stored = [...mock.files.values()].find((file) => file.name === '2026-12-04.md')!
    const beforeExpiry = stored.bytes.toString()
    expect(beforeExpiry.trimEnd()).toBe('# Saved to Drive')

    mock.rejectedTokens.add('mock-token-1')
    await editor.fill('# Keep this draft through sign-in')
    await expect(page.getByText('Your Google Drive session expired.')).toBeVisible()
    await expect(editor).toContainText('Keep this draft through sign-in')
    expect(stored.bytes.toString()).toBe(beforeExpiry)
    await page.getByRole('button', { name: 'Sign in again' }).click()
    await expect(page.getByText('Saved', { exact: true })).toBeVisible()
    expect(stored.bytes.toString().trimEnd()).toBe('# Keep this draft through sign-in')
    await expect(editor).toContainText('Keep this draft through sign-in')
    const auth = await page.evaluate(() => (window as Window & { oauthRequests?: unknown[] }).oauthRequests)
    expect(auth).toEqual(Array(2).fill({ clientId: '123-chrona-test.apps.googleusercontent.com',
      scope: 'https://www.googleapis.com/auth/drive.file', incremental: false }))
    const local = await page.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage }))
    expect(local).not.toContain('mock-token-')

    await page.getByRole('button', { name: 'Settings' }).click()
    await settings.getByRole('tab', { name: 'Storage' }).click()
    await settings.getByRole('button', { name: 'Sign out of Google Drive' }).click()
    await expect(settings.getByText('Google Drive · Signed out')).toBeVisible()
    expect(await page.evaluate(() => (window as Window & { oauthRequests?: unknown[] }).oauthRequests?.length)).toBe(2)
    await settings.getByRole('button', { name: 'Close' }).click()
    await page.reload()
    await expect(page.getByRole('heading', { name: 'Open your Drive workspace' })).toBeVisible()
  })
})
