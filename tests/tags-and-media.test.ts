import 'fake-indexeddb/auto'
import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import { EditorState } from '@codemirror/state'
import { describe, expect, it } from 'vitest'
import { buildMarkdownDecorations } from '../src/editor/markdownPresentation'
import { createThumbnailQueue, isRetryableThumbnailError, loadThumbnailWithRetry } from '../src/app/MediaGallery'
import { LocalProvider } from '../src/storage/local'
import { StorageError, storagePath } from '../src/storage/provider'
import type { FileSnapshot, StoragePath, StorageProvider } from '../src/storage/provider'
import { isImageAttachment, parseAttachmentDate } from '../src/workspace/attachments'
import { extractTags, findTagMatches, normalizeTag } from '../src/workspace/markdown'
import { WorkspaceFiles } from '../src/workspace/workspace'

function setup() {
  const local = new LocalProvider(crypto.randomUUID())
  return { local, files: new WorkspaceFiles(local) }
}

describe('#tag extraction and normalization', () => {
  it('extracts lowercase inline tags while ignoring headings, URL fragments, hex colors, and code', () => {
    const source = [
      '# Diary 2026-12-04',
      '',
      '## Morning #Gratitude',
      '',
      'Focusing on #Deep_Work and #v1-release during #2026.',
      'Repeated #deep_work should deduplicate and normalize.',
      'Skip URL fragments like https://example.com/page#anchor and [docs](https://example.com/guide#intro).',
      'Skip CSS hex colors #faf9f6, #1c1917, #1c191766, #fff, #000, #f0a.',
      'Skip glued tokens like foo#bar, (#paren), and **bold**#glued.',
      'Keep valid words like #cafe and #todo.',
      'Skip overlong tag #abcdefghijklmnopqrstuvwxyz01234567.',
      'Skip inline `#inline-tag` and code blocks:',
      '',
      '```md',
      '#fenced-tag',
      '# Another heading',
      '```',
      '',
      '    #indented-tag',
      '',
      'Two tags in a row: #alpha #BETA',
    ].join('\n')

    expect(extractTags(source)).toEqual([
      'gratitude',
      'deep_work',
      'v1-release',
      '2026',
      'cafe',
      'todo',
      'alpha',
      'beta',
    ])
  })

  it('normalizes valid tags and rejects invalid ones', () => {
    expect(normalizeTag('#Travel')).toBe('travel')
    expect(normalizeTag('  work_2-q4  ')).toBe('work_2-q4')
    expect(normalizeTag('#')).toBeNull()
    expect(normalizeTag('#-bad')).toBeNull()
    expect(normalizeTag('#has space')).toBeNull()
    expect(normalizeTag('#abcdefghijklmnopqrstuvwxyz01234567')).toBeNull()
  })

  it('finds exact offsets for consecutive tags in plain text', () => {
    const text = '#One #two #faf9f6 foo#bar #Three.'
    const matches = findTagMatches(text)
    expect(matches.map(({ start, end, raw, tag }) => ({ slice: text.slice(start, end), raw, tag }))).toEqual([
      { slice: '#One', raw: '#One', tag: 'one' },
      { slice: '#two', raw: '#two', tag: 'two' },
      { slice: '#Three', raw: '#Three', tag: 'three' },
    ])
  })

  it('decorates valid #tag tokens in CodeMirror Live Preview without styling headings, hex colors, URLs, or code', () => {
    const doc = [
      '# Heading',
      'Note with #Focus and #faf9f6 and https://example.com#section',
      'Inline `#code-tag` here',
      '```',
      '#fenced',
      '```',
      '- [x] Finished #Done',
    ].join('\n')
    const state = EditorState.create({
      doc,
      selection: { anchor: doc.length },
      extensions: [markdown({ base: markdownLanguage })],
    })
    const set = buildMarkdownDecorations(state, [{ from: 0, to: doc.length }])
    const decorated: Array<{ text: string; tag?: string }> = []
    set.between(0, doc.length, (from, to, value) => {
      const spec = value.spec as { class?: string; attributes?: Record<string, string> }
      if (spec.class === 'cm-md-tag') {
        decorated.push({ text: doc.slice(from, to), tag: spec.attributes?.['data-tag'] })
      }
    })
    expect(decorated).toEqual([
      { text: '#Focus', tag: 'focus' },
      { text: '#Done', tag: 'done' },
    ])
  })
})

describe('tag discovery and filtered search', () => {
  it('discovers tags per scope and combines tag filters cleanly with free-text search', async () => {
    const { local, files } = setup()
    const notes: Array<[string, string]> = [
      ['Diary/2026/11-November/2026-11-28.md', 'November reflection #Travel #autumn'],
      ['Diary/2026/12-Desember/2026-12-01.md', 'Packing list #travel #Work'],
      ['Diary/2026/12-December/2026-12-03.md', 'Train ticket booked #TRAVEL and coffee #faf9f6'],
      ['Diary/2026/12-Desember/2026-12-04.md', 'Quiet desk day #work #focus'],
      ['Progress/2026/12-Desember/2026-12-04.md', 'Ship v1.2 #release'],
    ]
    for (const [path, body] of notes) {
      await local.write({ path: storagePath(path), condition: { kind: 'create' }, bytes: new Blob([body]) })
    }

    const monthTags = await files.discoverTags({ workspace: 'Diary', scope: 'month', month: '2026-12' })
    expect(monthTags).toEqual([
      { tag: 'travel', count: 2 },
      { tag: 'work', count: 2 },
      { tag: 'focus', count: 1 },
    ])

    const allTags = await files.discoverTags({ workspace: 'Diary', scope: 'all', month: '2026-12' })
    expect(allTags).toEqual([
      { tag: 'travel', count: 3 },
      { tag: 'work', count: 2 },
      { tag: 'autumn', count: 1 },
      { tag: 'focus', count: 1 },
    ])

    // Tag-only search works with empty query.
    const travelMonth = await files.searchNotes({
      workspace: 'Diary',
      query: '',
      tag: 'TRAVEL',
      scope: 'month',
      month: '2026-12',
    })
    expect(travelMonth.map((hit) => hit.date)).toEqual(['2026-12-03', '2026-12-01'])

    // Combining tag + free-text query narrows cleanly.
    const travelCoffee = await files.searchNotes({
      workspace: 'Diary',
      query: 'coffee',
      tag: 'travel',
      scope: 'all',
      month: '2026-12',
    })
    expect(travelCoffee.map((hit) => hit.date)).toEqual(['2026-12-03'])
    expect(travelCoffee[0]?.snippet.match).toBe('coffee')

    // Draft overrides are included in tag discovery and filtering.
    const drafts = new Map([
      [storagePath('Diary/2026/12-Desember/2026-12-04.md'), { date: '2026-12-04', source: 'Drafting #travel notes' }],
    ])
    const draftMonthTags = await files.discoverTags({ workspace: 'Diary', scope: 'month', month: '2026-12', drafts })
    expect(draftMonthTags).toEqual([
      { tag: 'travel', count: 3 },
      { tag: 'work', count: 1 },
    ])
  })
})

describe('monthly attachments listing and date parsing', () => {
  it('parses YYYY-MM-DD_HHmm attachment filenames and rejects invalid dates or times', () => {
    expect(parseAttachmentDate('2026-12-04_2302.png')).toBe('2026-12-04')
    expect(parseAttachmentDate('2026-12-04_0830_02.pdf')).toBe('2026-12-04')
    expect(parseAttachmentDate('2026-12-04_0000')).toBe('2026-12-04')
    expect(parseAttachmentDate('2026-12-04_2359.webp')).toBe('2026-12-04')
    expect(parseAttachmentDate('2026-02-30_1200.png')).toBeNull()
    expect(parseAttachmentDate('2026-12-04_2400.png')).toBeNull()
    expect(parseAttachmentDate('2026-12-04_1260.png')).toBeNull()
    expect(parseAttachmentDate('photo.png')).toBeNull()

    expect(isImageAttachment('2026-12-04_2302.png')).toBe(true)
    expect(isImageAttachment('2026-12-04_2302.WEBP')).toBe(true)
    expect(isImageAttachment('2026-12-04_2302.pdf')).toBe(false)
    expect(isImageAttachment('2026-12-04_2302.csv')).toBe(false)
  })

  it('lists attachments across id-ID and en month folders using metadata only and treats missing folders as empty', async () => {
    const { local } = setup()
    await local.write({
      path: storagePath('Diary/2026/12-Desember/attachments/2026-12-04_2302.png'),
      condition: { kind: 'create' },
      bytes: new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' }),
    })
    await local.write({
      path: storagePath('Diary/2026/12-December/attachments/2026-12-02_0915.pdf'),
      condition: { kind: 'create' },
      bytes: new Blob(['%PDF-1.4'], { type: 'application/pdf' }),
    })
    await local.write({
      path: storagePath('Diary/2026/12-Desember/attachments/misc-note.txt'),
      condition: { kind: 'create' },
      bytes: new Blob(['hello'], { type: 'text/plain' }),
    })
    await local.write({
      path: storagePath('Progress/2026/12-Desember/attachments/2026-12-05_1000.png'),
      condition: { kind: 'create' },
      bytes: new Blob([new Uint8Array([4, 5])], { type: 'image/png' }),
    })

    let readCalls = 0
    const spyProvider: StorageProvider = {
      list: (dir, signal) => local.list(dir, signal),
      read(path, signal) {
        readCalls += 1
        return local.read(path, signal)
      },
      write: (file, signal) => local.write(file, signal),
      delete: (path, condition, signal) => local.delete(path, condition, signal),
    }
    const files = new WorkspaceFiles(spyProvider)

    const december = await files.listMonthAttachments('Diary', '2026-12')
    expect(readCalls).toBe(0)
    expect(december).toEqual([
      {
        path: storagePath('Diary/2026/12-Desember/attachments/2026-12-04_2302.png'),
        name: '2026-12-04_2302.png',
        size: 3,
        date: '2026-12-04',
        isImage: true,
      },
      {
        path: storagePath('Diary/2026/12-December/attachments/2026-12-02_0915.pdf'),
        name: '2026-12-02_0915.pdf',
        size: 8,
        date: '2026-12-02',
        isImage: false,
      },
      {
        path: storagePath('Diary/2026/12-Desember/attachments/misc-note.txt'),
        name: 'misc-note.txt',
        size: 5,
        date: null,
        isImage: false,
      },
    ])

    // Missing month folder returns empty array cleanly without throwing.
    const empty = await files.listMonthAttachments('Diary', '2026-10')
    expect(empty).toEqual([])
    expect(readCalls).toBe(0)
  })
})

describe('MediaGallery thumbnail concurrency queue and retry', () => {
  it('caps concurrent thumbnail reads to 3 across 14 items and skips aborted queued tasks', async () => {
    const queue = createThumbnailQueue(3)
    let inFlight = 0
    let maxInFlight = 0
    const started: number[] = []
    const controllers = Array.from({ length: 14 }, () => new AbortController())

    const jobs = controllers.map((controller, index) =>
      queue.schedule(async () => {
        started.push(index)
        inFlight += 1
        maxInFlight = Math.max(maxInFlight, inFlight)
        await new Promise((resolve) => setTimeout(resolve, 15))
        inFlight -= 1
        return index
      }, controller.signal),
    )

    // Cancel a queued task before it starts; it must reject without invoking the worker.
    controllers[10]!.abort()
    const results = await Promise.allSettled(jobs)

    expect(maxInFlight).toBeLessThanOrEqual(3)
    expect(started).not.toContain(10)
    expect(results[10]?.status).toBe('rejected')
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(13)
  })

  it('retries once on transient 429/offline errors, skips non-retryable errors, and respects concurrency', async () => {
    const queue = createThumbnailQueue(3)
    const attempts = new Map<string, number>()
    const snapshot: FileSnapshot = { bytes: new Blob([new Uint8Array([1])]), revision: null }

    const loader = async (path: StoragePath): Promise<FileSnapshot> => {
      const count = (attempts.get(path) ?? 0) + 1
      attempts.set(path, count)
      if (path.endsWith('rate-limited.png') && count === 1) {
        throw new StorageError('io', 'WebDAV returned HTTP 429.', path)
      }
      if (path.endsWith('offline.png') && count === 1) {
        throw new StorageError('offline', 'WebDAV is temporarily unavailable.', path)
      }
      if (path.endsWith('missing.png')) {
        throw new StorageError('not-found', 'Missing.', path)
      }
      if (path.endsWith('always-fail.png')) {
        throw new StorageError('io', 'WebDAV returned HTTP 500.', path)
      }
      return snapshot
    }

    const controller = new AbortController()
    const ok429 = await loadThumbnailWithRetry(queue, loader, storagePath('a/rate-limited.png'), controller.signal, 5)
    expect(ok429).toBe(snapshot)
    expect(attempts.get(storagePath('a/rate-limited.png'))).toBe(2)

    const okOffline = await loadThumbnailWithRetry(queue, loader, storagePath('a/offline.png'), controller.signal, 5)
    expect(okOffline).toBe(snapshot)
    expect(attempts.get(storagePath('a/offline.png'))).toBe(2)

    await expect(loadThumbnailWithRetry(queue, loader, storagePath('a/missing.png'), controller.signal, 5))
      .rejects.toThrow('Missing.')
    expect(attempts.get(storagePath('a/missing.png'))).toBe(1)

    await expect(loadThumbnailWithRetry(queue, loader, storagePath('a/always-fail.png'), controller.signal, 5))
      .rejects.toThrow('HTTP 500')
    expect(attempts.get(storagePath('a/always-fail.png'))).toBe(2)

    expect(isRetryableThumbnailError(new StorageError('unauthorized', 'Denied'))).toBe(false)
    expect(isRetryableThumbnailError(new StorageError('offline', 'Down'))).toBe(true)
    expect(isRetryableThumbnailError(new StorageError('io', 'HTTP 429'))).toBe(true)
  })
})
