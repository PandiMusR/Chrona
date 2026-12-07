import 'fake-indexeddb/auto'
import { BlobReader, BlobWriter, ZipReader, ZipWriter, configure } from '@zip.js/zip.js'
import { describe, expect, it } from 'vitest'
import { ZipBackup } from '../src/storage/backup'
import { LocalProvider } from '../src/storage/local'
import { fileName, StorageError, storagePath } from '../src/storage/provider'
import type { StorageProvider } from '../src/storage/provider'
import { dateAt, defaultPreferences, monthDays, monthFolder, noteTemplate, offsetMonth, timeAt } from '../src/workspace/dates'
import { insertEntry, toggleTask } from '../src/workspace/markdown'
import { NoteSession } from '../src/workspace/session'
import { WorkspaceFiles } from '../src/workspace/workspace'

configure({ useWebWorkers: false })

const date = '2026-12-04'
const path = storagePath('Diary/2026/12-Desember/' + date + '.md')
const attachment = storagePath('Diary/2026/12-Desember/attachments/' + date + '_2302.png')
const photo = new File([new Uint8Array([220, 0, 14, 255])], 'photo.png')
const now = new Date('2026-12-04T16:02:00Z')

function setup() {
  const local = new LocalProvider(crypto.randomUUID())
  return { local, workspace: new WorkspaceFiles(local) }
}

describe('workspace Markdown', () => {
  it('formats dates and inserts entries before the real attachment section', () => {
    expect(dateAt('Asia/Jakarta', new Date('2026-12-04T18:00:00Z'))).toBe('2026-12-05')
    expect(timeAt('Asia/Jakarta', now)).toEqual({ hhmm: '23:02', zone: 'WIB' })
    expect(monthFolder(date, 'en')).toBe('12-December')
    const header = noteTemplate('Diary', date, 'id-ID')
    expect(header).toBe('# Diary 2026-12-04 (Jumat)\n\n')
    const source = header + '```\n## Attachments\n```\n\n---\n\n## Attachments\n- link\n'
    const inserted = insertEntry(source, '22:45 WIB')
    expect(inserted.source).toContain('```\n\n## 22:45 WIB\n\n\n---')
    expect(inserted.source[inserted.cursor]).toBe('\n')
    expect(toggleTask('> - [ ] task\n', 5, true)).toBe('> - [x] task\n')
    expect(offsetMonth('2026-12', 1)).toBe('2027-01')
    expect(offsetMonth('2026-01', -1)).toBe('2025-12')
    expect(monthDays('2024-02')).toMatchObject({ firstWeekday: 3, days: expect.arrayContaining(['2024-02-29']) })
    expect(monthDays('2024-02').days).toHaveLength(29)
  })

  it('indexes month entries from directory listings only, handles missing or dual-locale folders, and invalidates on note creation or deletion', async () => {
    const { local, workspace } = setup()
    let listCalls = 0
    let readCalls = 0
    const spyProvider: StorageProvider = {
      list(directory, signal) {
        listCalls += 1
        return local.list(directory, signal)
      },
      read(target, signal) {
        readCalls += 1
        return local.read(target, signal)
      },
      write: (file, signal) => local.write(file, signal),
      delete: (target, condition, signal) => local.delete(target, condition, signal),
      writeBatch: (files, signal, guards) => local.writeBatch(files, signal, guards),
    }
    const indexed = new WorkspaceFiles(spyProvider)

    // Missing month folder returns an empty set without error and caches the result.
    expect([...await indexed.listMonthDates('Diary', '2026-11')]).toEqual([])
    expect(readCalls).toBe(0)
    const callsAfterFirstMissing = listCalls
    expect([...await indexed.listMonthDates('Diary', '2026-11')]).toEqual([])
    expect(listCalls).toBe(callsAfterFirstMissing)

    // Populating Indonesian + English folders plus an attachment and non-date markdown file.
    await local.write({
      path: storagePath('Diary/2026/12-Desember/2026-12-04.md'),
      condition: { kind: 'create' },
      bytes: new Blob(['id entry']),
    })
    await local.write({
      path: storagePath('Diary/2026/12-December/2026-12-06.md'),
      condition: { kind: 'create' },
      bytes: new Blob(['en entry']),
    })
    await local.write({
      path: storagePath('Diary/2026/12-Desember/2026-12-06.conflict.md'),
      condition: { kind: 'create' },
      bytes: new Blob(['conflict']),
    })
    await local.write({
      path: storagePath('Diary/2026/12-Desember/notes.md'),
      condition: { kind: 'create' },
      bytes: new Blob(['ignored']),
    })
    await local.write({
      path: storagePath('Diary/2026/12-Desember/attachments/2026-12-04_2302.png'),
      condition: { kind: 'create' },
      bytes: new Blob(['img']),
    })

    const decDates = await indexed.listMonthDates('Diary', '2026-12')
    expect([...decDates].sort()).toEqual(['2026-12-04', '2026-12-06'])
    expect(readCalls).toBe(0)

    // Cached hit avoids further StorageProvider.list calls.
    const callsAfterDec = listCalls
    await indexed.listMonthDates('Diary', '2026-12')
    expect(listCalls).toBe(callsAfterDec)

    // Creating a new note via WorkspaceFiles.save invalidates that month's cache.
    const newNotePath = storagePath('Diary/2026/12-Desember/2026-12-07.md')
    const saved = await indexed.save({ path: newNotePath, source: '', revision: null, exists: false }, 'today')
    expect([...await indexed.listMonthDates('Diary', '2026-12')].sort()).toEqual(['2026-12-04', '2026-12-06', '2026-12-07'])
    expect(listCalls).toBeGreaterThan(callsAfterDec)

    // Updating an existing note keeps the cache warm.
    const callsBeforeUpdate = listCalls
    await indexed.save(saved, 'today updated')
    await indexed.listMonthDates('Diary', '2026-12')
    expect(listCalls).toBe(callsBeforeUpdate)

    // Deleting a conflict copy invalidates the month's cache.
    const copy = await indexed.saveCopy(saved, '2026-12-08', 'copy')
    expect([...await indexed.listMonthDates('Diary', '2026-12')]).toContain('2026-12-08')
    await indexed.deleteCopy(copy)
    expect([...await indexed.listMonthDates('Diary', '2026-12')]).not.toContain('2026-12-08')

    // Provider throwing not-found on list() is treated as empty.
    const throwingFiles = new WorkspaceFiles({
      ...spyProvider,
      async list(dir) {
        throw new StorageError('not-found', 'Missing folder', dir ?? undefined)
      },
    })
    expect([...await throwingFiles.listMonthDates('Progress', '2026-10')]).toEqual([])
    expect(fileName(newNotePath)).toBe('2026-12-07.md')
  })

  it('keeps an existing month folder when switching locale', async () => {
    const { workspace } = setup()
    const day = await workspace.openDay('Diary', date, defaultPreferences)
    await workspace.save(day.note, day.note.source + 'Entry')
    const en = { ...defaultPreferences, locale: 'en' as const }
    expect((await workspace.openDay('Diary', date, en)).note.path).toBe(path)
    const tomorrow = await workspace.openDay('Diary', '2026-12-05', en)
    expect(tomorrow.note.path).toContain('12-Desember')
    expect(tomorrow.note.source).toContain('Saturday')
  })
})

describe('conditional local storage', () => {
  it('rejects stale deletes and rolls back a batch on a late conflict', async () => {
    const { local, workspace } = setup()
    const opened = await workspace.readNote(path)
    const saved = await workspace.save(opened, 'first')
    await workspace.save(saved, 'next')
    await expect(local.delete(path, { kind: 'delete', expected: saved.revision! })).rejects.toMatchObject({ code: 'conflict' })
    await expect(local.writeBatch([
      { path: attachment, bytes: photo, condition: { kind: 'create' } },
      { path, bytes: new Blob(['stale']), condition: { kind: 'replace', expected: saved.revision! } },
    ])).rejects.toMatchObject({ code: 'conflict' })
    await expect(local.read(attachment)).rejects.toMatchObject({ code: 'not-found' })
    const current = await local.read(path)
    await local.delete(path, { kind: 'delete', expected: current.revision! })
    await expect(local.read(path)).rejects.toMatchObject({ code: 'not-found' })
  })

  it('allocates suffixes across extensions and retains attachments referenced by a copy', async () => {
    const { local, workspace } = setup()
    const day = await workspace.openDay('Diary', date, defaultPreferences)
    const first = await workspace.addAttachment(day.note, day.note.source, date, 'Asia/Jakarta', photo, 'A [photo]', now)
    expect(first.source).toContain('A \\[photo\\]')
    expect(new Uint8Array(await (await local.read(attachment)).bytes.arrayBuffer())).toEqual(new Uint8Array([220, 0, 14, 255]))
    const second = await workspace.addAttachment(first, first.source, date, 'Asia/Jakarta', new File(['original'], 'file.txt'), '', now)
    expect(second.source).toContain('_2302_01.txt')
    const copy = await workspace.saveCopy(second, date, second.source)
    const revision = (await local.read(attachment)).revision!
    const result = await workspace.removeAttachment(second, second.source, attachment, revision)
    expect(result.shared).toBe(true)
    expect(result.note.source).not.toContain('_2302.png')
    await expect(local.read(attachment)).resolves.toMatchObject({ revision })
    const last = await workspace.removeAttachment(copy, copy.source, attachment, revision)
    expect(last.shared).toBe(false)
    await expect(local.read(attachment)).rejects.toMatchObject({ code: 'not-found' })
  })

  it('pauses a stale save session and preserves the draft in a conflict copy', async () => {
    const { workspace } = setup()
    const note = await workspace.save(await workspace.readNote(path), 'first')
    const session = new NoteSession(note, workspace, '')
    await workspace.save(note, 'saved elsewhere')
    session.edit('my draft', true)
    await expect(session.flush()).resolves.toBe(false)
    expect(session.snapshot()).toMatchObject({ draft: 'my draft', status: 'conflict' })
    const copy = await session.resolve('copy', date)
    expect(copy).toMatchObject({ source: 'my draft', path: expect.stringMatching(/\.conflict\.md$/) })
    expect((await workspace.readNote(path)).source).toBe('saved elsewhere')
  })
})

describe('ZIP backups', () => {
  it('stores attachments byte-for-byte, previews import, and preserves collisions', async () => {
    const { local, workspace } = setup()
    const day = await workspace.openDay('Diary', date, defaultPreferences)
    const note = await workspace.addAttachment(day.note, day.note.source, date, 'Asia/Jakarta', photo, '', now)
    const zip = await new ZipBackup(local).export()
    const reader = new ZipReader(new BlobReader(zip))
    try {
      const entries = await reader.getEntries()
      expect(entries.find((entry) => entry.filename === attachment)?.compressionMethod).toBe(0)
    } finally { await reader.close() }
    const target = setup()
    const backup = new ZipBackup(target.local)
    const plan = await backup.inspect(zip)
    expect(plan.missing).toEqual([path, attachment])
    await backup.commit(plan)
    expect((await target.workspace.readNote(path)).source).toBe(note.source)
    expect(new Uint8Array(await (await target.local.read(attachment)).bytes.arrayBuffer())).toEqual(new Uint8Array([220, 0, 14, 255]))
    const restored = await target.workspace.readNote(path)
    await target.workspace.save(restored, 'modified here')
    const blocked = await backup.inspect(zip)
    expect(blocked.conflicts).toEqual([path])
    expect(blocked.identical).toEqual([attachment])
    await expect(backup.commit(blocked)).rejects.toMatchObject({ code: 'conflict' })
    expect((await target.workspace.readNote(path)).source).toBe('modified here')
    await backup.discard(blocked)
  })

  it('rejects archive paths outside the workspace before publishing any entry', async () => {
    const archive = new ZipWriter(new BlobWriter())
    await archive.add(path, new BlobReader(new Blob(['valid'])))
    await archive.add('outside.txt', new BlobReader(new Blob(['unexpected'])))
    const { local } = setup()
    await expect(new ZipBackup(local).inspect(await archive.close())).rejects.toThrow()
    expect(await local.snapshotFiles()).toEqual([])
  })
})
