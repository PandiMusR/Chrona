import { startLocalIfNeeded } from './local-onboarding'
import { readFile } from 'node:fs/promises'
import { expect, test } from '@playwright/test'
import type { Locator, Page } from '@playwright/test'

const fixedTime = new Date('2026-12-04T16:02:00Z')
const date = '2026-12-04'
const original = await readFile(new URL('../../public/chrona-192.png', import.meta.url))

function editor(page: Page) {
  return page.getByRole('textbox', { name: 'Markdown editor' })
}

async function openToday(page: Page) {
  await page.clock.setFixedTime(fixedTime)
  await page.goto('/')
  await startLocalIfNeeded(page)
  await expect(editor(page)).toBeVisible()
}

async function waitForOfflineSupport(page: Page) {
  await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true)
}

async function transfer(target: Locator, kind: 'paste' | 'drop',
  payload: { text?: string; file?: { name: string; type: string; bytes: number[] } }) {
  return target.evaluate((node, { kind, payload }) => {
    const data = new DataTransfer()
    if (payload.text) data.setData('text/plain', payload.text)
    if (payload.file) {
      const { name, type, bytes } = payload.file
      data.items.add(new File([new Uint8Array(bytes)], name, { type }))
    }
    const options = { bubbles: true, cancelable: true, composed: true }
    if (kind === 'paste') {
      return !node.dispatchEvent(new ClipboardEvent('paste', { ...options, clipboardData: data }))
    }
    const dragOver = new DragEvent('dragover', { ...options, dataTransfer: data })
    node.dispatchEvent(dragOver)
    return dragOver.defaultPrevented && !node.dispatchEvent(new DragEvent('drop', { ...options, dataTransfer: data }))
  }, { kind, payload })
}

test('writes a timestamped entry, preserves the uploaded PNG, and restores a ZIP', async ({ page, browser }) => {
  await openToday(page)
  await page.getByRole('button', { name: 'New Entry' }).click()
  await expect(editor(page)).toBeFocused()
  await expect(editor(page).locator('.cm-md-heading-2')).toContainText('23:02 WIB')
  await page.keyboard.insertText('First entry')
  await expect(page.getByText('Saved', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Attach file or photo' }).click()
  const dialog = page.getByRole('dialog', { name: 'Attach file or photo' })
  await dialog.getByLabel('File or photo').setInputFiles({ name: 'receipt.png', mimeType: 'image/png', buffer: original })
  await dialog.getByLabel(/caption/i).fill('Receipt')
  await dialog.getByRole('button', { name: 'Attach file', exact: true }).click()
  await expect(dialog).toBeHidden()

  await page.getByRole('button', { name: 'Read' }).click()
  await expect(page.getByRole('img')).toHaveCount(0)
  await page.getByRole('link', { name: /receipt/i }).click()
  const preview = page.getByRole('dialog', { name: date + '_2302.png' })
  await expect(preview.getByRole('img')).toBeVisible()
  await expect.poll(() => preview.getByRole('img').evaluate((img) => (img as HTMLImageElement).naturalWidth)).toBe(192)
  const download = page.waitForEvent('download')
  await preview.getByRole('button', { name: 'Download original' }).click()
  expect(await readFile(await (await download).path())).toEqual(original)
  await preview.getByRole('button', { name: 'Close' }).click()

  await page.getByRole('button', { name: 'Settings' }).click()
  await page.getByRole('tab', { name: 'Storage' }).click()
  const exportDownload = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Export ZIP' }).click()
  const zip = await (await exportDownload).path()

  const restoredContext = await browser.newContext({ baseURL: page.url() })
  try {
    const restored = await restoredContext.newPage()
    await openToday(restored)
    await restored.getByRole('button', { name: 'Settings' }).click()
    await restored.getByRole('tab', { name: 'Storage' }).click()
    await restored.getByLabel('Choose ZIP backup').setInputFiles(zip)
    await expect(restored.getByText('2 new · 0 identical · 0 conflicting')).toBeVisible()
    await restored.getByRole('button', { name: 'Restore files' }).click()
    await expect(restored.getByText('Backup restored.')).toBeVisible()
    await restored.getByRole('button', { name: 'Close' }).click()
    await expect(editor(restored)).toContainText('First entry')
    await restored.getByRole('button', { name: 'Read' }).click()
    await restored.getByRole('link', { name: /receipt/i }).click()
    await expect(restored.getByRole('img')).toBeVisible()
    restored.on('dialog', (warning) => void warning.accept())
    await restored.getByRole('button', { name: 'Remove', exact: true }).click()
    await expect(restored.getByRole('link', { name: /receipt/i })).toHaveCount(0)
    await expect(restored.getByText('Attachment removed.')).toBeVisible()
  } finally {
    await restoredContext.close()
  }
})

test('pastes clipboard images from the editor and attachment dialog and saves the original bytes', async ({ page }) => {
  await openToday(page)
  const source = editor(page)
  const dialog = page.getByRole('dialog', { name: 'Attach file or photo' })
  const caption = dialog.getByLabel(/caption/i)
  await source.focus()
  await transfer(source, 'paste', { text: 'Catatan dari clipboard' })
  await expect(source).toContainText('Catatan dari clipboard')
  await expect(dialog).toBeHidden()

  const file = { name: '', type: 'image/png', bytes: [...original] }
  expect(await transfer(source, 'paste', { file, text: 'Alternate clipboard text' })).toBe(true)
  await expect(caption).toBeFocused()
  await expect(dialog.getByText('image.png', { exact: true })).toBeVisible()
  await expect(dialog.getByText(/ bytes$/u)).toHaveText(new Intl.NumberFormat().format(original.length) + ' bytes')
  const thumbnail = dialog.getByRole('img', { name: 'Preview of image.png' })
  await expect.poll(() => thumbnail.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBe(192)
  await caption.fill('Screenshot')
  await page.keyboard.press('Enter')
  await expect(dialog).toBeHidden()
  await expect(source.getByRole('link', { name: '23:02 WIB, Screenshot' })).toHaveAttribute('href', './attachments/2026-12-04_2302.png')
  await expect(source).not.toContainText('Alternate clipboard text')

  await page.getByRole('button', { name: 'Attach file or photo' }).click()
  expect(await transfer(caption, 'paste', { text: 'Caption text' })).toBe(false)
  expect(await transfer(dialog, 'paste', { file: { ...file, name: 'image.png' } })).toBe(true)
  await expect(caption).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(dialog).toBeHidden()
  await expect(source.getByRole('link', { name: '23:02 WIB', exact: true })).toHaveAttribute('href', './attachments/2026-12-04_2302_01.png')

  // Clicking the attachment link directly in Write mode opens the Lightbox modal.
  await source.getByRole('link', { name: /Screenshot/u }).click()
  const writeLightbox = page.getByRole('dialog', { name: '2026-12-04_2302.png' })
  await expect(writeLightbox.getByRole('img')).toBeVisible()
  await writeLightbox.getByRole('button', { name: 'Close' }).click()

  await page.getByRole('button', { name: 'Read' }).click()
  await page.getByRole('link', { name: /Screenshot/u }).click()
  const lightbox = page.getByRole('dialog', { name: '2026-12-04_2302.png' })
  const downloading = page.waitForEvent('download')
  await lightbox.getByRole('button', { name: 'Download original' }).click()
  expect(await readFile(await (await downloading).path())).toEqual(original)
})

test('drops a file on the editor or dialog and attaches the current selection', async ({ page }) => {
  await openToday(page)
  const source = editor(page)
  const dialog = page.getByRole('dialog', { name: 'Attach file or photo' })
  expect(await transfer(source, 'drop', { file: { name: 'previous.txt', type: 'text/plain', bytes: [65] } })).toBe(true)
  await expect(dialog.getByText('previous.txt', { exact: true })).toBeVisible()
  expect(await transfer(dialog.getByRole('heading'), 'drop', {
    file: { name: 'replacement.csv', type: 'text/csv', bytes: [66, 67] },
  })).toBe(true)
  await expect(dialog.getByText('replacement.csv', { exact: true })).toBeVisible()
  await expect(dialog.getByText('previous.txt', { exact: true })).toHaveCount(0)
  await expect(dialog.getByLabel(/caption/i)).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(dialog).toBeHidden()
  await expect(source.getByRole('link', { name: '23:02 WIB', exact: true })).toHaveAttribute('href', './attachments/2026-12-04_2302.csv')
})

test('persists a nested GFM checkbox and cold-starts offline at phone width', async ({ page, context }) => {
  await page.setViewportSize({ width: 393, height: 852 })
  await openToday(page)
  await page.getByRole('button', { name: 'Progress Notes', exact: true }).click()
  await editor(page).fill('# Daily\n\n- [ ] Parent\n  - [ ] Nested\n\n| A | B |\n|---|---|\n| 1 | 2 |')
  await expect(page.getByText('Saved', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Read' }).click()
  const tasks = page.getByRole('checkbox', { name: 'Toggle task' })
  await expect(tasks).toHaveCount(2)
  await tasks.nth(1).check()
  await expect(tasks.nth(1)).toBeChecked()
  await expect(tasks.nth(0)).not.toBeChecked()
  await expect(page.getByRole('table')).toBeVisible()
  await expect(page.getByText('Saved', { exact: true })).toBeVisible()
  await waitForOfflineSupport(page)

  const precached = await page.evaluate(async () => {
    const name = (await caches.keys()).find((key) => key.includes('precache'))
    return name ? (await (await caches.open(name)).keys()).map((request) => request.url) : []
  })
  expect(precached.some((url) => url.includes('index.html'))).toBe(true)
  expect(precached.some((url) => /pdf(?:-preview|\.worker)/.test(url))).toBe(false)
  await context.setOffline(true)
  const cold = await context.newPage()
  await cold.setViewportSize({ width: 393, height: 852 })
  await openToday(cold)
  await cold.getByRole('button', { name: 'Progress Notes', exact: true }).click()
  await cold.getByRole('button', { name: 'Read' }).click()
  await expect(cold.getByRole('checkbox').nth(1)).toBeChecked()
  await expect.poll(() => cold.evaluate(() => document.documentElement.scrollWidth)).toBe(393)
  await cold.getByRole('button', { name: 'Settings' }).click()
  await cold.getByRole('tab', { name: 'Storage' }).click()
  await expect(cold.getByRole('dialog', { name: 'Settings' }).getByText('Offline', { exact: true })).toBeVisible()
  await expect(cold.getByRole('button', { name: 'Export ZIP' })).toBeVisible()
})

test('offers all conflict actions across tabs and conditionally deletes a copy', async ({ page, context }) => {
  await openToday(page)
  const stale = await context.newPage()
  await openToday(stale)
  await editor(page).fill('# Diary\n\nSaved in the first tab.')
  await expect(page.getByText('Saved', { exact: true })).toBeVisible()
  await editor(stale).fill('# Diary\n\nDraft from the second tab.')
  await expect(stale.getByRole('button', { name: 'Reload Saved' })).toBeVisible()
  await expect(stale.getByRole('button', { name: 'Force Overwrite' })).toBeVisible()
  await stale.getByRole('button', { name: 'Save as Conflict Copy' }).click()
  await expect(stale.getByRole('button', { name: 'Delete conflict copy' })).toBeVisible()
  await expect(editor(stale)).toContainText('Draft from the second tab.')
  stale.on('dialog', (warning) => void warning.accept())
  await stale.getByRole('button', { name: 'Delete conflict copy' }).click()
  await expect(editor(stale)).toContainText('Saved in the first tab.')
})

function tinyPdf() {
  const content = '1 0 0 rg 20 20 80 80 re f\n'
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count 1 /Kids [3 0 R] >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 120 120] /Contents 4 0 R >>',
    '<< /Length ' + content.length + ' >>\nstream\n' + content + 'endstream',
  ]
  let data = '%PDF-1.4\n'
  const entries = objects.map((object, index) => {
    const position = data.length
    data += (index + 1) + ' 0 obj\n' + object + '\nendobj\n'
    return String(position).padStart(10, '0') + ' 00000 n \n'
  })
  const xref = data.length
  data += 'xref\n0 5\n0000000000 65535 f \n' + entries.join('') +
    'trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n' + xref + '\n%%EOF\n'
  return Buffer.from(data, 'ascii')
}

test('downloads an original PDF offline before loading its renderer on demand', async ({ page, context }) => {
  const originalPdf = tinyPdf()
  await openToday(page)
  await waitForOfflineSupport(page)
  await page.getByRole('button', { name: 'Attach file or photo' }).click()
  await page.getByLabel('File or photo', { exact: true }).setInputFiles({ name: 'page.pdf', mimeType: 'application/pdf', buffer: originalPdf })
  await page.getByRole('button', { name: 'Attach file', exact: true }).click()
  await expect(page.getByRole('dialog')).toBeHidden()
  await context.setOffline(true)

  const cold = await context.newPage()
  await openToday(cold)
  await cold.getByRole('button', { name: 'Read' }).click()
  await cold.getByRole('link', { name: '23:02 WIB' }).click()
  await expect(cold.getByText(/PDF preview is unavailable/)).toBeVisible()
  const download = cold.waitForEvent('download')
  await cold.getByRole('button', { name: 'Download original' }).click()
  expect(await readFile(await (await download).path())).toEqual(originalPdf)

  await context.setOffline(false)
  await openToday(page)
  await page.getByRole('button', { name: 'Read' }).click()
  await page.getByRole('link', { name: '23:02 WIB' }).click()
  await expect(page.getByRole('img', { name: 'First PDF page' })).toBeVisible()
})

test('applies and persists theme overrides and follows system changes in System mode', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' })
  await openToday(page)
  const root = page.locator('html')
  await expect(root).toHaveCSS('background-color', 'rgb(20, 20, 19)')

  await page.getByRole('button', { name: 'Settings' }).click()
  const settings = page.getByRole('dialog', { name: 'Settings' })
  await expect(settings.getByRole('radio', { name: 'System' })).toBeChecked()
  await settings.getByRole('radio', { name: 'Light' }).check()
  await expect(root).toHaveCSS('background-color', 'rgb(250, 249, 246)')
  await settings.getByRole('button', { name: 'Close' }).click()
  await page.reload()
  await expect(root).toHaveAttribute('data-theme', 'light')
  await page.getByRole('button', { name: 'Settings' }).click()
  await expect(settings.getByRole('radio', { name: 'Light' })).toBeChecked()
  await settings.getByRole('radio', { name: 'Dark' }).check()
  await page.emulateMedia({ colorScheme: 'light' })
  await expect(root).toHaveAttribute('data-theme', 'dark')
  await settings.getByRole('radio', { name: 'System' }).check()
  await expect(root).toHaveAttribute('data-theme', 'light')
  await page.emulateMedia({ colorScheme: 'dark' })
  await expect(root).toHaveAttribute('data-theme', 'dark')
})

test('renders Settings in a 3-tab editorial layout on desktop and mobile viewports', async ({ page }) => {
  await openToday(page)
  await page.getByRole('button', { name: 'Settings' }).click()
  const settings = page.getByRole('dialog', { name: 'Settings' })
  await expect(settings).toBeVisible()
  await expect(settings).toHaveCSS('background-color', 'rgb(250, 249, 246)')

  const generalTab = settings.getByRole('tab', { name: 'General' })
  const storageTab = settings.getByRole('tab', { name: 'Storage' })
  const accountTab = settings.getByRole('tab', { name: 'Account' })
  await expect(generalTab).toHaveAttribute('aria-selected', 'true')
  await expect(settings.getByLabel('Date language')).toHaveCSS('font-weight', '400')
  await expect(settings.getByLabel('Date language')).toHaveCSS('font-size', '14px')
  await expect(settings.getByLabel('Time zone')).toHaveCSS('font-weight', '400')
  await expect(settings.getByLabel('Time zone')).toHaveCSS('font-size', '14px')

  // Desktop (> 640px) stacks tabs vertically in the left rail next to the content pane.
  const desktopTabs = await Promise.all([generalTab.boundingBox(), storageTab.boundingBox(), accountTab.boundingBox()])
  expect(desktopTabs[1]!.y).toBeGreaterThan(desktopTabs[0]!.y)
  expect(desktopTabs[0]!.x).toBe(desktopTabs[1]!.x)

  // Keyboard arrow navigation switches tabs and Dark mode uses warm matte charcoal (#181715).
  await generalTab.focus()
  await page.keyboard.press('ArrowDown')
  await expect(storageTab).toHaveAttribute('aria-selected', 'true')
  await expect(settings.getByLabel('Storage provider')).toBeVisible()
  await page.keyboard.press('ArrowDown')
  await expect(accountTab).toHaveAttribute('aria-selected', 'true')
  await expect(settings.getByRole('heading', { name: 'Install Chrona' })).toBeVisible()

  await generalTab.click()
  await settings.getByRole('radio', { name: 'Dark' }).check()
  await expect(settings).toHaveCSS('background-color', 'rgb(24, 23, 21)')

  // Mobile (<= 640px) collapses tabs into a horizontal underline bar below the sticky header.
  await page.setViewportSize({ width: 390, height: 844 })
  const headerBox = (await settings.locator('header').boundingBox())!
  const mobileTabs = await Promise.all([generalTab.boundingBox(), storageTab.boundingBox(), accountTab.boundingBox()])
  expect(mobileTabs[0]!.y).toBeGreaterThanOrEqual(headerBox.y + headerBox.height - 1)
  expect(Math.abs(mobileTabs[0]!.y - mobileTabs[1]!.y)).toBeLessThan(2)
  expect(mobileTabs[1]!.x).toBeGreaterThan(mobileTabs[0]!.x)
  expect(mobileTabs[2]!.x).toBeGreaterThan(mobileTabs[1]!.x)
})

test('keeps mobile writing controls compact and styles Markdown without altering its source', async ({ page }) => {
  const viewport = { width: 390, height: 844 }
  await page.setViewportSize(viewport)
  await openToday(page)
  const dateTrigger = page.getByRole('button', { name: /Journal date:/ })
  await expect(dateTrigger).toContainText('Jumat, 4 Des 2026')
  await expect(page.getByRole('button', { name: 'Today' })).toHaveCount(0)
  await page.getByRole('button', { name: 'Previous day' }).click()
  await expect(dateTrigger).toContainText('Kamis, 3 Des 2026')
  await page.getByRole('button', { name: 'Today' }).click()
  await expect(dateTrigger).toContainText('Jumat, 4 Des 2026')
  await dateTrigger.click()
  const popover = page.getByRole('dialog', { name: 'Choose journal date' })
  await expect(popover).toBeVisible()
  await popover.locator('button[data-date="2026-12-07"]').click()
  await expect(popover).toBeHidden()
  await expect(editor(page)).toContainText('2026-12-07')
  await page.getByRole('button', { name: 'Today' }).click()
  await expect(editor(page)).toContainText(date)
  const area = await editor(page).boundingBox()
  expect(area!.y).toBeLessThan(165)
  expect(area!.height / viewport.height).toBeGreaterThanOrEqual(0.65)

  const source = '# Heading\n\n## Section\n\nMy first line.\n\n```\n# Literal in code\n```'
  await editor(page).fill(source)
  const headings = editor(page).locator('.cm-md-heading')
  await expect(headings).toHaveCount(2)
  await expect(headings.first()).toHaveText('Heading')
  await expect(headings.first().getByText('Heading', { exact: true })).toHaveCSS('text-decoration-line', 'none')
  await expect(editor(page).locator('.cm-md-marker')).toHaveCount(0)
  await expect(editor(page).locator('.cm-md-code').filter({ hasText: 'Literal in code' })).toHaveCSS('font-family', /monospace/)
  await expect(editor(page).locator('.cm-line').filter({ hasText: 'My first line.' })).not.toHaveCSS('font-family', /monospace/)

  await editor(page).press('Control+Home')
  await expect(headings.first()).toHaveText('# Heading')
  await expect(editor(page).locator('.cm-md-marker').first()).toHaveCSS('color', 'rgb(120, 113, 108)')

  await editor(page).press('Control+End')
  await editor(page).press('Enter')
  await page.getByRole('button', { name: 'Markdown formatting' }).click()
  await page.getByRole('button', { name: 'Bold' }).click()
  await expect(editor(page)).toBeFocused()
  await expect(editor(page)).toContainText('****')
  await editor(page).press('Control+z')
  await expect(editor(page)).not.toContainText('****')
})

test('supports Obsidian-style Live Preview in Write mode without mutating raw Markdown', async ({ page }) => {
  await openToday(page)
  const source = editor(page)
  await source.fill('')
  await source.focus()

  // Type heading, horizontal rule, inline formatting, and a task list using Enter-key continuation.
  await page.keyboard.type('# Live Heading')
  await page.keyboard.press('Enter')
  await page.keyboard.press('Enter')
  await page.keyboard.type('---')
  await page.keyboard.press('Enter')
  await page.keyboard.press('Enter')
  await page.keyboard.type('Check **bold**, *italic*, and `code`.')
  await page.keyboard.press('Enter')
  await page.keyboard.press('Enter')
  await page.keyboard.type('- [ ] First task')
  await page.keyboard.press('Enter')
  await page.keyboard.type('Second task')

  // While cursor is at end of "Second task", both checkboxes stay interactive.
  const checkboxes = source.getByRole('checkbox', { name: 'Toggle task' })
  await expect(checkboxes).toHaveCount(2)
  await expect(checkboxes.nth(0)).not.toBeChecked()
  await expect(checkboxes.nth(1)).not.toBeChecked()

  // Heading marker, horizontal rule, and inline delimiters are hidden when cursor is elsewhere.
  await expect(source.locator('.cm-md-heading-1')).toHaveText('Live Heading')
  const hr = source.locator('hr.cm-md-hr')
  await expect(hr).toHaveCount(1)
  const hrBox = await hr.boundingBox()
  expect(hrBox!.width).toBeGreaterThan(200)
  expect(hrBox!.height).toBeLessThanOrEqual(2)
  await expect(source.locator('.cm-line', { hasText: 'Check bold, italic, and code.' })).toBeVisible()
  await expect(source.locator('.cm-md-inline-code')).toHaveText('code')

  // Clicking the first checkbox immediately toggles it, styles completed text, and saves immediately.
  await checkboxes.nth(0).click()
  await expect(checkboxes.nth(0)).toBeChecked()
  await expect(source.locator('.cm-md-task-done')).toHaveText('First task')
  await expect(source.locator('.cm-md-task-done')).toHaveCSS('text-decoration-line', 'line-through')
  await expect(page.getByText('Saved', { exact: true })).toBeVisible()

  // Untoggling and retoggling in Write mode keeps raw Markdown and done styling in sync.
  await checkboxes.nth(0).click()
  await expect(checkboxes.nth(0)).not.toBeChecked()
  await expect(source.locator('.cm-md-task-done')).toHaveCount(0)
  await checkboxes.nth(0).click()
  await expect(checkboxes.nth(0)).toBeChecked()
  await expect(page.getByText('Saved', { exact: true })).toBeVisible()

  // Moving cursor onto the horizontal rule (via click or keyboard) reveals raw `---`.
  await source.locator('hr.cm-md-hr').click()
  await expect(source.locator('hr.cm-md-hr')).toHaveCount(0)
  await expect(source).toContainText('---')
  // Moving away hides raw `---` back into <hr>.
  await source.press('ArrowDown')
  await expect(source.locator('hr.cm-md-hr')).toHaveCount(1)

  // Moving cursor into `**bold**` reveals `**` while keeping `*` and `` ` `` hidden.
  await source.getByText('bold', { exact: true }).click()
  await expect(source.locator('.cm-line', { hasText: '**bold**' })).toContainText('Check **bold**, italic, and code.')

  // Moving cursor to column 0 of the heading reveals `# ` and keeps caret/typing working at col 0.
  await source.press('Control+Home')
  await expect(source.locator('.cm-md-heading-1')).toHaveText('# Live Heading')

  // Moving cursor inside `- [x]` reveals the raw marker syntax cleanly.
  const firstTaskLine = source.locator('.cm-line', { hasText: 'First task' })
  await firstTaskLine.click()
  await source.press('Home')
  await expect(firstTaskLine).toContainText('- [x] First task')
  await expect(checkboxes).toHaveCount(1)

  // Clicking + Entry inserts a timestamped heading and puts the caret on the blank line below.
  await page.getByRole('button', { name: 'New Entry' }).click()
  await expect(source).toBeFocused()
  await expect(source.locator('.cm-md-heading-2', { hasText: '23:02 WIB' })).toBeVisible()
  await page.keyboard.type('Diary note')
  await expect(page.getByText('Saved', { exact: true })).toBeVisible()

  // Read tab renders the persisted raw Markdown accurately, and reload preserves everything.
  await page.getByRole('button', { name: 'Read' }).click()
  const previewTasks = page.getByRole('checkbox', { name: 'Toggle task' })
  await expect(previewTasks).toHaveCount(2)
  await expect(previewTasks.nth(0)).toBeChecked()
  await expect(previewTasks.nth(1)).not.toBeChecked()
  await expect(page.locator('.markdown-preview hr')).toHaveCount(1)

  await page.reload()
  await expect(source).toBeVisible()
  await expect(source.getByRole('checkbox', { name: 'Toggle task' }).nth(0)).toBeChecked()
  await expect(source.locator('.cm-md-task-done')).toHaveText('First task')
})

test('toggles Write | Read mode and navigates past notes via Calendar dots and Entries tab', async ({ page }) => {
  await openToday(page)
  const source = editor(page)
  await source.fill('# Diary 2026-12-04\n\nToday entry.')
  await expect(page.getByText('Saved', { exact: true })).toBeVisible()

  // Navigate to 2026-12-01 and create a past note.
  const dateTrigger = page.getByRole('button', { name: /Journal date:/ })
  await dateTrigger.click()
  const popover = page.getByRole('dialog', { name: 'Choose journal date' })
  await popover.locator('button[data-date="2026-12-01"]').click()
  await expect(popover).toBeHidden()
  await source.fill('# Diary 2026-12-01\n\nEarlier note from Dec 1.')
  await expect(page.getByText('Saved', { exact: true })).toBeVisible()

  // Verify Write | Read toggle renders read-only view and switches back cleanly.
  const readButton = page.getByRole('button', { name: 'Read', exact: true })
  const writeButton = page.getByRole('button', { name: 'Write', exact: true })
  await readButton.click()
  await expect(readButton).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByLabel('Read note')).toContainText('Earlier note from Dec 1.')
  await expect(source).toBeHidden()
  await writeButton.click()
  await expect(writeButton).toHaveAttribute('aria-pressed', 'true')
  await expect(source).toBeVisible()

  // Reopen Calendar tab and verify entry dots appear only on dates with saved notes.
  await dateTrigger.click()
  await expect(popover).toBeVisible()
  await expect(popover.locator('button[data-date="2026-12-01"]')).toHaveAttribute('data-has-entry', 'true')
  await expect(popover.locator('button[data-date="2026-12-04"]')).toHaveAttribute('data-has-entry', 'true')
  await expect(popover.locator('button[data-date="2026-12-02"]')).not.toHaveAttribute('data-has-entry', 'true')

  // Browsing to an empty month shows no error and a quiet empty state in Entries.
  await popover.getByRole('button', { name: 'Previous month' }).click()
  await expect(popover.locator('.date-month-title')).toHaveText('November 2026')
  await popover.getByRole('tab', { name: 'Entries' }).click()
  await expect(popover.getByText('No entries in this month.')).toBeVisible()
  await popover.getByRole('button', { name: 'Next month' }).click()

  // Entries tab lists only existing notes newest-first and jumps to the selected date.
  const entries = popover.locator('.date-entry-item')
  await expect(entries).toHaveCount(2)
  await expect(entries.nth(0)).toContainText('4 Des · Jumat')
  await expect(entries.nth(1)).toContainText('1 Des · Selasa')
  await entries.nth(0).click()
  await expect(popover).toBeHidden()
  await expect(source).toContainText('Today entry.')

  // Escape and outside clicks close the popover cleanly.
  await dateTrigger.click()
  await expect(popover).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(popover).toBeHidden()

  await dateTrigger.click()
  await expect(popover).toBeVisible()
  await page.locator('.masthead').click()
  await expect(popover).toBeHidden()
})

test('searches notes with Ctrl+K and the top-bar button across This month and All months', async ({ page }) => {
  await openToday(page)
  const source = editor(page)
  await source.fill('# Diary 2026-12-04\n\nPlanning the harbor walk.')
  await expect(page.getByText('Saved', { exact: true })).toBeVisible()

  await page.getByRole('button', { name: 'Previous day' }).click()
  await page.getByRole('button', { name: 'Previous day' }).click()
  await expect(page.getByRole('button', { name: /Journal date:/ })).toContainText('2 Des')
  await source.fill('# Diary 2026-12-02\n\nFound a quiet Harbor bench.')
  await expect(page.getByText('Saved', { exact: true })).toBeVisible()

  await page.getByRole('button', { name: /Journal date:/ }).click()
  const popover = page.getByRole('dialog', { name: 'Choose journal date' })
  await popover.getByRole('button', { name: 'Previous month' }).click()
  await popover.locator('button[data-date="2026-11-28"]').click()
  await source.fill('# Diary 2026-11-28\n\nNovember harbor fog.')
  await expect(page.getByText('Saved', { exact: true })).toBeVisible()

  await page.getByRole('button', { name: 'Today', exact: true }).click()
  await page.getByRole('button', { name: 'Progress Notes' }).click()
  await source.fill('# Progress 2026-12-04\n\nProgress harbor task.')
  await expect(page.getByText('Saved', { exact: true })).toBeVisible()

  await page.getByRole('button', { name: 'Diary', exact: true }).click()
  await expect(source).toContainText('Planning the harbor walk.')

  // Open via Ctrl+K, verify default This month scope and keyboard navigation.
  await page.keyboard.press('Control+k')
  const searchDialog = page.getByRole('dialog', { name: 'Search Diary' })
  await expect(searchDialog).toBeVisible()
  const searchInput = searchDialog.getByRole('textbox', { name: 'Search notes' })
  await expect(searchInput).toBeFocused()
  await expect(searchDialog.getByRole('button', { name: 'This month' })).toHaveAttribute('aria-pressed', 'true')

  await searchInput.fill('harbor')
  const options = searchDialog.getByRole('option')
  await expect(options).toHaveCount(2)
  await expect(options.nth(0)).toHaveAttribute('data-date', '2026-12-04')
  await expect(options.nth(1)).toHaveAttribute('data-date', '2026-12-02')
  await expect(options.nth(1).locator('mark')).toHaveText('Harbor')

  await page.keyboard.press('ArrowDown')
  await expect(options.nth(1)).toHaveAttribute('aria-selected', 'true')
  await page.keyboard.press('Enter')
  await expect(searchDialog).toBeHidden()
  await expect(source).toContainText('Found a quiet Harbor bench.')

  // Top-bar Search button opens the dialog and Escape closes it.
  await page.getByRole('button', { name: 'Search notes' }).click()
  await expect(searchDialog).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(searchDialog).toBeHidden()

  // Switching to All months finds older months and clicking opens the note.
  await page.getByRole('button', { name: 'Search notes' }).click()
  await searchDialog.getByRole('button', { name: 'All months' }).click()
  await searchInput.fill('harbor')
  await expect(options).toHaveCount(3)
  await expect(options.nth(2)).toHaveAttribute('data-date', '2026-11-28')
  await options.nth(2).click()
  await expect(searchDialog).toBeHidden()
  await expect(source).toContainText('November harbor fog.')
})

test('pulls unfinished checklists from the most recent prior Progress note', async ({ page }) => {
  await openToday(page)
  const source = editor(page)
  await expect(page.getByRole('button', { name: 'Pull unfinished' })).toHaveCount(0)

  await page.getByRole('button', { name: 'Progress Notes' }).click()
  const pullButton = page.getByRole('button', { name: 'Pull unfinished' })
  await expect(pullButton).toBeVisible()

  await pullButton.click()
  await expect(page.getByText('No prior unfinished tasks found.')).toBeVisible()

  // Create a prior-month Progress note with completed, unfinished, and fenced tasks.
  await page.getByRole('button', { name: /Journal date:/ }).click()
  const popover = page.getByRole('dialog', { name: 'Choose journal date' })
  await popover.getByRole('button', { name: 'Previous month' }).click()
  await popover.locator('button[data-date="2026-11-30"]').click()
  await source.fill([
    '# Progress 2026-11-30',
    '',
    '- [x] Finished yesterday',
    '- [ ] Ship release',
    '- [ ] Review docs',
    '',
    '```md',
    '- [ ] Ignored code fence task',
    '```',
    '',
  ].join('\n'))
  await expect(page.getByText('Saved', { exact: true })).toBeVisible()

  await page.getByRole('button', { name: 'Today', exact: true }).click()
  await source.fill('# Progress 2026-12-04\n\n- [ ] Review docs\n')
  await expect(page.getByText('Saved', { exact: true })).toBeVisible()

  await pullButton.click()
  await expect(page.getByText('Pulled 1 unfinished task from 2026-11-30.')).toBeVisible()
  await expect(page.getByText('Saved', { exact: true })).toBeVisible()
  await expect(source).toContainText('Ship release')
  await expect(source).toContainText('Review docs')
  await expect(source).not.toContainText('Finished yesterday')
  await expect(source).not.toContainText('Ignored code fence task')

  await page.reload()
  await page.getByRole('button', { name: 'Progress Notes' }).click()
  await expect(source).toContainText('Ship release')
  const checkboxes = source.getByRole('checkbox', { name: 'Toggle task' })
  await expect(checkboxes).toHaveCount(2)

  await pullButton.click()
  await expect(page.getByText('No prior unfinished tasks found.')).toBeVisible()
})

test('silently auto-refreshes a clean note on focus and allows continued editing without conflict', async ({ page, context }) => {
  await openToday(page)
  const firstSource = editor(page)
  await firstSource.fill('# Diary\n\nInitial version.')
  await expect(page.getByText('Saved', { exact: true })).toBeVisible()

  const other = await context.newPage()
  await openToday(other)
  await editor(other).fill('# Diary\n\nUpdated from another device.')
  await expect(other.getByText('Saved', { exact: true })).toBeVisible()

  // Advance past the focus revalidation cooldown without disturbing real timers.
  await page.clock.setFixedTime(new Date(fixedTime.getTime() + 4_000))
  await page.bringToFront()
  await page.evaluate(() => {
    window.dispatchEvent(new Event('focus'))
  })

  await expect(firstSource).toContainText('Updated from another device.')
  await expect(page.getByRole('button', { name: 'Reload Saved' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Force Overwrite' })).toHaveCount(0)
  await expect(page.getByText('Saved', { exact: true })).toBeVisible()

  await firstSource.fill('# Diary\n\nUpdated from another device.\nContinued locally.')
  await expect(page.getByText('Saved', { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Reload Saved' })).toHaveCount(0)
  await expect(other.getByText('Reload Saved')).toHaveCount(0)
})

test('styles #tags quietly, filters via Ctrl+K chips, and opens Search when clicking a tag in Read or Write mode', async ({ page }) => {
  await openToday(page)
  const source = editor(page)

  // Note on 2026-12-04 with mixed-case tags, hex color, URL fragment, and code block.
  await source.fill([
    '# Diary 2026-12-04',
    '',
    'Morning espresso #Travel and #Focus',
    'Paper color #faf9f6 and https://example.com#anchor',
    'Inline `#ignored` code',
    '',
    '```md',
    '#fenced',
    '```',
  ].join('\n'))
  await expect(page.getByText('Saved', { exact: true })).toBeVisible()

  // Verify Write mode decorates only valid #tag tokens subtly.
  await expect(source.locator('.cm-md-tag')).toHaveCount(2)
  await expect(source.locator('.cm-md-tag').nth(0)).toHaveText('#Travel')
  await expect(source.locator('.cm-md-tag').nth(1)).toHaveText('#Focus')

  // Create another note in December (2026-12-02) with #travel and different text.
  await page.getByRole('button', { name: 'Previous day' }).click()
  await page.getByRole('button', { name: 'Previous day' }).click()
  await source.fill('# Diary 2026-12-02\n\nTrain tickets booked #travel')
  await expect(page.getByText('Saved', { exact: true })).toBeVisible()

  // Create a note in November (2026-11-28) with #travel and #autumn.
  await page.getByRole('button', { name: /Journal date:/ }).click()
  const popover = page.getByRole('dialog', { name: 'Choose journal date' })
  await popover.getByRole('button', { name: 'Previous month' }).click()
  await popover.locator('button[data-date="2026-11-28"]').click()
  await source.fill('# Diary 2026-11-28\n\nQuiet station #travel #autumn')
  await expect(page.getByText('Saved', { exact: true })).toBeVisible()

  // Return to today (2026-12-04).
  await page.getByRole('button', { name: 'Today', exact: true }).click()
  await expect(source).toContainText('Morning espresso')

  // Ctrl+K surfaces tag chips for This month and combines with free-text search.
  await page.keyboard.press('Control+k')
  const searchDialog = page.getByRole('dialog', { name: 'Search Diary' })
  const tagChips = searchDialog.locator('.search-tag')
  await expect(tagChips).toHaveCount(2)
  await expect(searchDialog.locator('.search-tag[data-tag="travel"]')).toContainText('#travel')
  await expect(searchDialog.locator('.search-tag[data-tag="travel"]')).toContainText('2')
  await expect(searchDialog.locator('.search-tag[data-tag="focus"]')).toContainText('#focus')

  await searchDialog.locator('.search-tag[data-tag="travel"]').click()
  await expect(searchDialog.locator('.search-tag[data-tag="travel"]')).toHaveAttribute('aria-pressed', 'true')
  const options = searchDialog.getByRole('option')
  await expect(options).toHaveCount(2)
  await expect(options.nth(0)).toHaveAttribute('data-date', '2026-12-04')
  await expect(options.nth(1)).toHaveAttribute('data-date', '2026-12-02')

  // Combine selected tag with free-text query.
  await searchDialog.getByRole('textbox', { name: 'Search notes' }).fill('train')
  await expect(options).toHaveCount(1)
  await expect(options.nth(0)).toHaveAttribute('data-date', '2026-12-02')

  // Clear query and switch to All months to discover #autumn and see 3 #travel notes.
  await searchDialog.getByRole('textbox', { name: 'Search notes' }).fill('')
  await searchDialog.getByRole('button', { name: 'All months' }).click()
  await expect(searchDialog.locator('.search-tag[data-tag="autumn"]')).toBeVisible()
  await expect(options).toHaveCount(3)
  await page.keyboard.press('Escape')
  await expect(searchDialog).toBeHidden()

  // Ctrl+clicking a #tag in Write mode opens Search pre-filtered to that tag.
  await source.locator('.cm-md-tag[data-tag="focus"]').click({ modifiers: ['Control'] })
  await expect(searchDialog).toBeVisible()
  await expect(searchDialog.locator('.search-tag[data-tag="focus"]')).toHaveAttribute('aria-pressed', 'true')
  await expect(options).toHaveCount(1)
  await expect(options.nth(0)).toHaveAttribute('data-date', '2026-12-04')
  await page.keyboard.press('Escape')

  // Clicking a #tag in Read mode opens Search pre-filtered to that tag.
  await page.getByRole('button', { name: 'Read', exact: true }).click()
  const readTags = page.getByLabel('Read note').locator('.md-tag')
  await expect(readTags).toHaveCount(2)
  await readTags.nth(0).click()
  await expect(searchDialog).toBeVisible()
  await expect(searchDialog.locator('.search-tag[data-tag="travel"]')).toHaveAttribute('aria-pressed', 'true')
  await expect(options).toHaveCount(2)
})

test('browses monthly attachments in the Media tab and jumps to the note from Lightbox', async ({ page }) => {
  await openToday(page)
  const source = editor(page)
  await source.fill('# Diary 2026-12-04\n\nToday with photo.')
  await expect(page.getByText('Saved', { exact: true })).toBeVisible()

  // Attach an image on 2026-12-04.
  await page.getByRole('button', { name: 'Attach file or photo' }).click()
  const attachDialog = page.getByRole('dialog', { name: 'Attach file or photo' })
  await attachDialog.getByLabel('File or photo').setInputFiles({
    name: 'desk.png',
    mimeType: 'image/png',
    buffer: original,
  })
  await attachDialog.getByRole('button', { name: 'Attach file', exact: true }).click()
  await expect(attachDialog).toBeHidden()

  // Go to 2026-12-02 and attach a PDF.
  await page.getByRole('button', { name: 'Previous day' }).click()
  await page.getByRole('button', { name: 'Previous day' }).click()
  await source.fill('# Diary 2026-12-02\n\nDay with receipt PDF.')
  await expect(page.getByText('Saved', { exact: true })).toBeVisible()

  await page.getByRole('button', { name: 'Attach file or photo' }).click()
  await attachDialog.getByLabel('File or photo').setInputFiles({
    name: 'receipt.pdf',
    mimeType: 'application/pdf',
    buffer: tinyPdf(),
  })
  await attachDialog.getByRole('button', { name: 'Attach file', exact: true }).click()
  await expect(attachDialog).toBeHidden()

  // Navigate to 2026-12-01 (a different day in the same month).
  await page.getByRole('button', { name: 'Previous day' }).click()
  await source.fill('# Diary 2026-12-01\n\nNo media here.')
  await expect(page.getByText('Saved', { exact: true })).toBeVisible()

  // Open Date Popover -> Media tab.
  await page.getByRole('button', { name: /Journal date:/ }).click()
  const popover = page.getByRole('dialog', { name: 'Choose journal date' })
  await expect(popover.getByRole('tab', { name: 'Calendar' })).toBeVisible()
  await expect(popover.getByRole('tab', { name: 'Entries' })).toBeVisible()
  await popover.getByRole('tab', { name: 'Media' }).click()

  const tiles = popover.locator('.media-tile')
  await expect(tiles).toHaveCount(2)
  await expect(tiles.nth(0)).toHaveAttribute('data-date', '2026-12-04')
  await expect(tiles.nth(0)).toHaveAttribute('data-kind', 'image')
  await expect.poll(() => tiles.nth(0).locator('img').evaluate((img) => (img as HTMLImageElement).naturalWidth)).toBe(192)
  await expect(tiles.nth(1)).toHaveAttribute('data-date', '2026-12-02')
  await expect(tiles.nth(1)).toHaveAttribute('data-kind', 'file')
  await expect(tiles.nth(1)).toContainText('PDF')

  // Switching to an empty month shows a quiet empty state.
  await popover.getByRole('button', { name: 'Previous month' }).click()
  await expect(popover.getByText('No media in this month.')).toBeVisible()
  await popover.getByRole('button', { name: 'Next month' }).click()
  await expect(tiles).toHaveCount(2)

  // Clicking the image opens Lightbox with "Open note" that jumps to 2026-12-04.
  await tiles.nth(0).click()
  await expect(popover).toBeHidden()
  const lightbox = page.getByRole('dialog', { name: '2026-12-04_2302.png' })
  await expect(lightbox.getByRole('img')).toBeVisible()
  await lightbox.getByRole('button', { name: 'Open note' }).click()
  await expect(lightbox).toBeHidden()
  await expect(source).toContainText('Today with photo.')
})

test('saves a custom Progress template, expands it on an empty day, persists checkbox edits, and resets to default', async ({ page }) => {
  await openToday(page)
  const source = editor(page)

  // Save a custom Progress template in Settings -> General.
  await page.getByRole('button', { name: 'Settings' }).click()
  const settings = page.getByRole('dialog', { name: 'Settings' })
  await settings.getByRole('radio', { name: 'Progress', exact: true }).check()
  const templateBox = settings.getByRole('textbox', { name: 'Progress daily template' })
  await expect(templateBox).toBeVisible()
  await templateBox.fill('# Focus {{date}} ({{weekday}})\nStarted {{time}}\n\n- [ ] Morning check\n- [ ] Ship release\n')
  await settings.getByRole('button', { name: 'Save template' }).click()
  await expect(settings.getByText('Progress template saved.')).toBeVisible()
  await settings.getByRole('button', { name: 'Close' }).click()

  // Switch to Progress Notes on an empty day (2026-12-04).
  await page.getByRole('button', { name: 'Progress Notes', exact: true }).click()
  await expect(source).toContainText('# Focus 2026-12-04 (Jumat)')
  await expect(source).toContainText('Started 23:02 WIB')
  // Lazy-creation rule: status remains "New note" until edited.
  await expect(page.getByText('New note', { exact: true })).toBeVisible()

  const checkboxes = source.getByRole('checkbox', { name: 'Toggle task' })
  await expect(checkboxes).toHaveCount(2)
  await checkboxes.nth(0).click()
  await expect(checkboxes.nth(0)).toBeChecked()
  await expect(page.getByText('Saved', { exact: true })).toBeVisible()

  // Reload and confirm the edited note persisted cleanly.
  await page.reload()
  await page.getByRole('button', { name: 'Progress Notes', exact: true }).click()
  await expect(source).toContainText('Focus 2026-12-04 (Jumat)')
  await expect(source.getByRole('checkbox', { name: 'Toggle task' }).nth(0)).toBeChecked()
  await expect(source.getByRole('checkbox', { name: 'Toggle task' }).nth(1)).not.toBeChecked()

  // Next empty day (2026-12-05) gets the custom template.
  await page.getByRole('button', { name: 'Next day' }).click()
  await expect(source).toContainText('Focus 2026-12-05 (Sabtu)')
  await expect(page.getByText('New note', { exact: true })).toBeVisible()

  // Reset the Progress template to default; the untouched empty day reverts immediately.
  await page.getByRole('button', { name: 'Settings' }).click()
  await settings.getByRole('radio', { name: 'Progress', exact: true }).check()
  await settings.getByRole('button', { name: 'Reset to default' }).click()
  await expect(settings.getByText('Progress template reset to default.')).toBeVisible()
  await settings.getByRole('button', { name: 'Close' }).click()
  await expect(source).toContainText('Progress 2026-12-05 (Sabtu)')
  await expect(source).not.toContainText('Morning check')

  // The already saved note on 2026-12-04 remains untouched.
  await page.getByRole('button', { name: 'Previous day' }).click()
  await expect(source).toContainText('Focus 2026-12-04 (Jumat)')
  await expect(source.getByRole('checkbox', { name: 'Toggle task' }).nth(0)).toBeChecked()
})
