import 'fake-indexeddb/auto'
import { describe, expect, it } from 'vitest'
import { LocalProvider } from '../src/storage/local'
import { storagePath } from '../src/storage/provider'
import type { StorageProvider } from '../src/storage/provider'
import { defaultPreferences } from '../src/workspace/dates'
import { appendUnfinishedTasks, extractUnfinishedTasks } from '../src/workspace/markdown'
import { extractSearchSnippet } from '../src/workspace/search'
import { WorkspaceFiles } from '../src/workspace/workspace'

function setup() {
  const local = new LocalProvider(crypto.randomUUID())
  return { local, files: new WorkspaceFiles(local) }
}

describe('quick search', () => {
  it('extracts case-insensitive snippets with escaped regex characters and context ellipsis', () => {
    const body = 'Leading context words before alpha beta gamma delta epsilon C++ [roadmap] review and plenty of additional trailing words extending well past the seventy-two character window limit.'
    const hit = extractSearchSnippet(body, 'c++ [roadmap]')
    expect(hit).not.toBeNull()
    expect(hit?.match).toBe('C++ [roadmap]')
    expect(hit?.before.startsWith('…')).toBe(true)
    expect(hit?.after.endsWith('…')).toBe(true)
    expect(extractSearchSnippet(body, '   ')).toBeNull()
    expect(extractSearchSnippet(body, 'missing-term')).toBeNull()
  })

  it('scopes searches to this month or all months with bounded concurrency and abort cancellation', async () => {
    const { local } = setup()
    const notes: Array<[string, string]> = [
      ['Diary/2025/11-November/2025-11-10.md', 'Old lantern project note'],
      ['Diary/2026/11-November/2026-11-15.md', 'November lantern checklist'],
      ['Diary/2026/12-Desember/2026-12-01.md', 'December LANTERN kickoff'],
      ['Diary/2026/12-December/2026-12-03.md', 'Another lantern sketch'],
      ['Diary/2026/12-Desember/2026-12-04.md', 'Unrelated entry'],
      ['Progress/2026/12-Desember/2026-12-02.md', 'Progress lantern item'],
    ]
    for (const [path, text] of notes) {
      await local.write({ path: storagePath(path), condition: { kind: 'create' }, bytes: new Blob([text]) })
    }

    let inFlightReads = 0
    let maxInFlightReads = 0
    let totalReads = 0
    const spyProvider: StorageProvider = {
      list: (dir, signal) => local.list(dir, signal),
      async read(path, signal) {
        totalReads += 1
        inFlightReads += 1
        maxInFlightReads = Math.max(maxInFlightReads, inFlightReads)
        await new Promise((resolve) => setTimeout(resolve, 15))
        try {
          return await local.read(path, signal)
        } finally {
          inFlightReads -= 1
        }
      },
      write: (file, signal) => local.write(file, signal),
      delete: (path, condition, signal) => local.delete(path, condition, signal),
    }
    const files = new WorkspaceFiles(spyProvider)

    const monthHits = await files.searchNotes({
      workspace: 'Diary',
      query: 'lantern',
      scope: 'month',
      month: '2026-12',
    })
    expect(monthHits.map((hit) => hit.date)).toEqual(['2026-12-03', '2026-12-01'])
    expect(monthHits[0]?.snippet.match).toBe('lantern')
    expect(monthHits[1]?.snippet.match).toBe('LANTERN')

    maxInFlightReads = 0
    const allHits = await files.searchNotes({
      workspace: 'Diary',
      query: 'lantern',
      scope: 'all',
      month: '2026-12',
      concurrency: 2,
    })
    expect(allHits.map((hit) => hit.date)).toEqual(['2026-12-03', '2026-12-01', '2026-11-15', '2025-11-10'])
    expect(maxInFlightReads).toBeLessThanOrEqual(2)

    // Unsaved draft overrides stored content without extra read I/O.
    const drafts = new Map([[storagePath('Diary/2026/12-Desember/2026-12-04.md'), { date: '2026-12-04', source: 'Fresh lantern draft' }]])
    const draftHits = await files.searchNotes({
      workspace: 'Diary',
      query: 'lantern',
      scope: 'month',
      month: '2026-12',
      drafts,
    })
    expect(draftHits.map((hit) => hit.date)).toEqual(['2026-12-04', '2026-12-03', '2026-12-01'])

    // Aborting mid-flight cancels remaining reads cleanly.
    const readsBeforeAbort = totalReads
    const controller = new AbortController()
    const pending = files.searchNotes({
      workspace: 'Diary',
      query: 'lantern',
      scope: 'all',
      month: '2026-12',
      concurrency: 1,
      signal: controller.signal,
    })
    setTimeout(() => controller.abort(), 10)
    await expect(pending).rejects.toThrow()
    expect(totalReads - readsBeforeAbort).toBeLessThan(5)
  })
})

describe('unfinished checklist carry-over', () => {
  it('extracts unchecked GFM tasks while ignoring completed items and fenced code blocks', () => {
    const prior = [
      '# Progress 2026-12-03',
      '',
      '- [x] Completed task',
      '- [X] Uppercase completed',
      '- [ ] Ship feature',
      '* [ ] Review PR',
      '',
      '```markdown',
      '- [ ] Ignored backtick fence task',
      '```',
      '',
      '~~~',
      '- [ ] Ignored tilde fence task',
      '~~~',
      '',
      '    - [ ] Ignored indented code task',
      '',
      '- [ ] Ship feature',
      '- [ ] Fix',
    ].join('\n')

    expect(extractUnfinishedTasks(prior)).toEqual([
      '- [ ] Ship feature',
      '* [ ] Review PR',
      '- [ ] Fix',
    ])
  })

  it('skips tasks present verbatim in the current note and appends before Attachments', () => {
    const prior = [
      '- [ ] Fix',
      '- [ ] Write tests',
      '- [x] Done already',
    ].join('\n')

    const current = [
      '# Progress 2026-12-04',
      '',
      '- [ ] Fix bug',
      '- [ ] Write tests',
      '',
      '---',
      '',
      '## Attachments',
      '- [22:00 WIB](./attachments/2026-12-04_2200.png)',
      '',
    ].join('\n')

    const result = appendUnfinishedTasks(current, prior)
    expect(result.added).toEqual(['- [ ] Fix'])
    expect(result.source).toBe([
      '# Progress 2026-12-04',
      '',
      '- [ ] Fix bug',
      '- [ ] Write tests',
      '- [ ] Fix',
      '',
      '---',
      '',
      '## Attachments',
      '- [22:00 WIB](./attachments/2026-12-04_2200.png)',
      '',
    ].join('\n'))

    expect(appendUnfinishedTasks(result.source, prior).added).toEqual([])
  })

  it('locates only the single most recent prior Progress note across month boundaries using listMonthDates', async () => {
    const { local } = setup()
    await local.write({
      path: storagePath('Progress/2025/12-Desember/2025-12-10.md'),
      condition: { kind: 'create' },
      bytes: new Blob(['- [ ] Older December']),
    })
    await local.write({
      path: storagePath('Progress/2025/12-Desember/2025-12-29.md'),
      condition: { kind: 'create' },
      bytes: new Blob(['- [ ] Latest December']),
    })
    await local.write({
      path: storagePath('Diary/2026/01-Januari/2026-01-01.md'),
      condition: { kind: 'create' },
      bytes: new Blob(['- [ ] Diary task should be ignored']),
    })

    let readCount = 0
    const spyProvider: StorageProvider = {
      list: (dir, signal) => local.list(dir, signal),
      read(path, signal) {
        readCount += 1
        return local.read(path, signal)
      },
      write: (file, signal) => local.write(file, signal),
      delete: (path, condition, signal) => local.delete(path, condition, signal),
    }
    const files = new WorkspaceFiles(spyProvider)

    const prior = await files.findMostRecentPriorNote('Progress', '2026-01-02', defaultPreferences)
    expect(prior?.path).toBe(storagePath('Progress/2025/12-Desember/2025-12-29.md'))
    expect(prior?.source).toBe('- [ ] Latest December')
    expect(readCount).toBe(1)
  })
})
