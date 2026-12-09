import { startLocalIfNeeded } from './local-onboarding'
import { readFile } from 'node:fs/promises'
import { expect, test } from '@playwright/test'
import { startMockWebDAV } from '../fixtures/webdav'

const notePath = '/dav/Personal/Diary/2026/12-Desember/2026-12-04.md'

// The mock uses a self-signed loopback certificate for this test only.
test.use({ ignoreHTTPSErrors: true })

test('connects WebDAV, resolves a remote conflict, remembers only on opt-in, and returns to Local', async ({ page }) => {
  const mock = await startMockWebDAV({
    corsOrigin: 'http://127.0.0.1:4173',
    tls: {
      key: await readFile(new URL('../fixtures/tls/test-only-key.pem', import.meta.url)),
      cert: await readFile(new URL('../fixtures/tls/test-only-certificate.pem', import.meta.url)),
    },
  })
  try {
    mock.setFile(notePath, '# The remote notebook')
    await page.clock.setFixedTime(new Date('2026-12-04T16:02:00Z'))
    await page.goto('/')
    await startLocalIfNeeded(page)
    const editor = page.getByRole('textbox', { name: 'Markdown editor' })
    await editor.fill('# My local notebook')
    await expect(page.getByText('Saved', { exact: true })).toBeVisible()

    async function openSettings() {
      await page.getByRole('button', { name: 'Settings' }).click()
      return page.getByRole('dialog', { name: 'Settings' })
    }

    let settings = await openSettings()
    await settings.getByRole('tab', { name: 'Storage' }).click()
    await settings.getByLabel('Storage provider').selectOption('webdav')
    await expect(settings.getByLabel('Remember on this device')).not.toBeChecked()
    await settings.getByLabel('Base URL').fill(mock.origin + '/dav/')
    await settings.getByLabel('Root Path').fill('/Personal')
    await settings.getByLabel('Username').fill('alex')
    await settings.getByLabel('App Password', { exact: true }).fill('app-password-for-test')
    await settings.getByRole('button', { name: 'Test Connection' }).click()
    await expect(settings.getByText('Connection and conditional writes verified.')).toBeVisible()
    await settings.getByLabel('Remember on this device').check()
    await settings.getByRole('button', { name: 'Use WebDAV' }).click()
    await expect(settings.getByText('WebDAV connected.')).toBeVisible()
    await settings.getByRole('button', { name: 'Close' }).click()
    await expect(editor).toContainText('The remote notebook')

    mock.setFile(notePath, '# Newer change from another device')
    await editor.fill('# Draft from Chrona')
    await expect(page.getByRole('button', { name: 'Reload Remote' })).toBeVisible()
    await expect(editor).toContainText('Draft from Chrona')
    await page.getByRole('button', { name: 'Save as Conflict Copy' }).click()
    await expect(page.getByRole('button', { name: 'Delete conflict copy' })).toBeVisible()
    expect(mock.files.get(notePath)?.bytes.toString()).toBe('# Newer change from another device')

    await page.reload()
    await expect(editor).toContainText('Newer change from another device')
    settings = await openSettings()
    await settings.getByRole('tab', { name: 'Storage' }).click()
    await settings.getByRole('button', { name: 'Forget credentials' }).click()
    await expect(settings.getByText('App password forgotten.', { exact: false })).toBeVisible()
    await page.reload()
    await expect(editor).toContainText('My local notebook')
  } finally {
    await mock.close()
  }
})
