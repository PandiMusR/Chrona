import { expect } from '@playwright/test'
import type { Page } from '@playwright/test'

export async function startLocalIfNeeded(page: Page) {
  const local = page.getByRole('button', { name: 'Start with Local' })
  const editor = page.getByRole('textbox', { name: 'Markdown editor' })
  await expect(local.or(editor)).toBeVisible()
  if (await local.isVisible()) await local.click()
}
