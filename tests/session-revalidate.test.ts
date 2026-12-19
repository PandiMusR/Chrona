import 'fake-indexeddb/auto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { LocalProvider } from '../src/storage/local'
import { StorageError, storagePath } from '../src/storage/provider'
import type { StorageProvider } from '../src/storage/provider'
import { REVALIDATE_COOLDOWN_MS, NoteSession } from '../src/workspace/session'
import { WorkspaceFiles } from '../src/workspace/workspace'

const date = '2026-12-04'
const path = storagePath('Diary/2026/12-Desember/' + date + '.md')
const template = '# Diary 2026-12-04 (Jumat)\n\n'

function setup() {
  const local = new LocalProvider(crypto.randomUUID())
  return { local, workspace: new WorkspaceFiles(local) }
}

function advanceClock(ms = REVALIDATE_COOLDOWN_MS + 100) {
  vi.setSystemTime(Date.now() + ms)
}

function useFakeDate() {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-04T16:02:00Z'))
}

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('NoteSession auto-refresh on focus', () => {
  it('silently refreshes a clean editor when the stored revision changes', async () => {
    useFakeDate()
    const { workspace } = setup()
    const initial = await workspace.save(await workspace.readNote(path), '# First version')
    const session = new NoteSession(initial, workspace, template)

    const remote = await workspace.save(initial, '# Updated from another device')
    advanceClock()

    await expect(session.revalidate()).resolves.toBe('updated')
    expect(session.snapshot()).toMatchObject({
      draft: '# Updated from another device',
      status: 'saved',
      error: undefined,
      note: { revision: remote.revision, exists: true },
    })

    // Continued editing uses the refreshed revision and saves with zero conflict.
    session.edit('# Updated from another device\n\nContinued here', true)
    await expect(session.flush()).resolves.toBe(true)
    expect(session.snapshot()).toMatchObject({
      draft: '# Updated from another device\n\nContinued here',
      status: 'saved',
      error: undefined,
    })
  })

  it('silently refreshes an untouched empty day created remotely and invalidates the month cache', async () => {
    useFakeDate()
    const { local, workspace } = setup()
    const empty = await workspace.readNote(path, template)
    expect(empty.exists).toBe(false)

    // Warm the month cache while the day is still missing.
    expect([...await workspace.listMonthDates('Diary', '2026-12')]).toEqual([])
    const session = new NoteSession(empty, workspace, template)

    // Create the file directly in storage (simulating another device).
    const revision = await local.write({
      path,
      condition: { kind: 'create' },
      bytes: new Blob(['# Created on phone']),
    })

    advanceClock()
    await expect(session.revalidate()).resolves.toBe('created')
    expect(session.snapshot()).toMatchObject({
      draft: '# Created on phone',
      status: 'saved',
      error: undefined,
      note: { exists: true, revision },
    })

    // Month cache was invalidated so the new day now appears in calendar/entries listings.
    expect([...await workspace.listMonthDates('Diary', '2026-12')]).toEqual([date])
  })

  it('updates a clean editor when a provider has null revisions and bytes changed', async () => {
    useFakeDate()
    let remoteText = '# Original'
    const provider: StorageProvider = {
      list: async () => [],
      read: async () => ({ bytes: new Blob([remoteText]), revision: null }),
      write: async () => null,
      delete: async () => undefined,
    }
    const workspace = new WorkspaceFiles(provider)
    const opened = await workspace.readNote(path, template)
    const session = new NoteSession(opened, workspace, template)

    remoteText = '# Changed without ETag'
    advanceClock()
    await expect(session.revalidate()).resolves.toBe('updated')
    expect(session.snapshot()).toMatchObject({
      draft: '# Changed without ETag',
      status: 'saved',
      note: { revision: null, exists: true },
    })
  })

  it('protects a dirty draft and surfaces conflict immediately when the remote revision changes', async () => {
    useFakeDate()
    const { workspace } = setup()
    const initial = await workspace.save(await workspace.readNote(path), '# Base')
    const session = new NoteSession(initial, workspace, template)

    // Make local dirty without flushing yet.
    session.edit('# My unsaved draft')
    expect(session.snapshot()).toMatchObject({ draft: '# My unsaved draft', status: 'pending' })

    // Remote saves a newer revision while the user has unsaved edits.
    await workspace.save(initial, '# Remote edit')
    advanceClock()

    await expect(session.revalidate()).resolves.toBe('conflict')
    expect(session.snapshot()).toMatchObject({
      draft: '# My unsaved draft',
      status: 'conflict',
    })
    expect(session.snapshot().error).toBeTruthy()
  })

  it('upgrades a failed save error to conflict if remote changed without losing the draft', async () => {
    useFakeDate()
    const { local, workspace } = setup()
    let failWrite = true
    const flaky: StorageProvider = {
      list: (dir, signal) => local.list(dir, signal),
      read: (target, signal) => local.read(target, signal),
      async write(file, signal) {
        if (failWrite) throw new StorageError('offline', 'Network dropped.', file.path)
        return local.write(file, signal)
      },
      delete: (target, condition, signal) => local.delete(target, condition, signal),
    }
    const flakyWorkspace = new WorkspaceFiles(flaky)
    const initial = await workspace.save(await workspace.readNote(path), '# Base')
    const session = new NoteSession(initial, flakyWorkspace, template)

    session.edit('# Offline draft', true)
    await expect(session.flush()).resolves.toBe(false)
    expect(session.snapshot()).toMatchObject({ draft: '# Offline draft', status: 'error' })

    failWrite = false
    await workspace.save(initial, '# Remote update')
    advanceClock()

    await expect(session.revalidate()).resolves.toBe('conflict')
    expect(session.snapshot()).toMatchObject({
      draft: '# Offline draft',
      status: 'conflict',
    })
  })

  it('throttles revalidation within the cooldown window and resets cooldown on save', async () => {
    useFakeDate()
    const { local, workspace } = setup()
    const initial = await workspace.save(await workspace.readNote(path), '# First')
    const readSpy = vi.spyOn(local, 'read')
    const session = new NoteSession(initial, workspace, template)

    // Immediately after open: within cooldown, skipped without reading storage.
    await expect(session.revalidate()).resolves.toBe('skipped')
    expect(readSpy).toHaveBeenCalledTimes(0)

    // Past cooldown: performs a single check.
    advanceClock()
    await expect(session.revalidate()).resolves.toBe('unchanged')
    expect(readSpy).toHaveBeenCalledTimes(1)

    // Another focus right after: throttled again.
    advanceClock(500)
    await expect(session.revalidate()).resolves.toBe('skipped')
    expect(readSpy).toHaveBeenCalledTimes(1)

    // Saving resets the cooldown timer.
    advanceClock(REVALIDATE_COOLDOWN_MS)
    session.edit('# Saved locally', true)
    await expect(session.flush()).resolves.toBe(true)
    const readsAfterSave = readSpy.mock.calls.length
    await expect(session.revalidate()).resolves.toBe('skipped')
    expect(readSpy).toHaveBeenCalledTimes(readsAfterSave)
  })

  it('skips silently when offline', async () => {
    useFakeDate()
    const { local, workspace } = setup()
    const initial = await workspace.save(await workspace.readNote(path), '# First')
    const readSpy = vi.spyOn(local, 'read')
    const session = new NoteSession(initial, workspace, template)
    await workspace.save(initial, '# Remote update')
    advanceClock()

    await expect(session.revalidate({ online: false })).resolves.toBe('skipped')
    expect(readSpy).toHaveBeenCalledTimes(0)
    expect(session.snapshot()).toMatchObject({ draft: '# First', status: 'saved' })

    vi.stubGlobal('navigator', { onLine: false })
    await expect(session.revalidate()).resolves.toBe('skipped')
    expect(readSpy).toHaveBeenCalledTimes(0)
    expect(session.snapshot()).toMatchObject({ draft: '# First', status: 'saved' })
  })

  it('skips silently when busy, already in conflict, aborted, or when reading fails', async () => {
    useFakeDate()
    const { local, workspace } = setup()
    let failRead = false
    const flaky: StorageProvider = {
      list: (dir, signal) => local.list(dir, signal),
      async read(target, signal) {
        if (failRead) throw new StorageError('offline', 'Temporary error', target)
        return local.read(target, signal)
      },
      write: (file, signal) => local.write(file, signal),
      delete: (target, condition, signal) => local.delete(target, condition, signal),
    }
    const flakyWorkspace = new WorkspaceFiles(flaky)
    const initial = await workspace.save(await workspace.readNote(path), '# First')
    const session = new NoteSession(initial, flakyWorkspace, template)

    // Pre-aborted signal skips without mutating state.
    advanceClock()
    const aborted = new AbortController()
    aborted.abort()
    await expect(session.revalidate({ signal: aborted.signal })).resolves.toBe('skipped')

    // Read failure is silent and keeps current state intact.
    failRead = true
    await expect(session.revalidate()).resolves.toBe('skipped')
    expect(session.snapshot()).toMatchObject({ draft: '# First', status: 'saved' })
    expect(session.snapshot().error).toBeUndefined()

    // Conflict state skips subsequent revalidations.
    failRead = false
    await workspace.save(initial, '# Remote')
    session.edit('# Local draft', true)
    await expect(session.flush()).resolves.toBe(false)
    expect(session.snapshot().status).toBe('conflict')
    advanceClock()
    await expect(session.revalidate()).resolves.toBe('skipped')
  })

  it('handles a clean day deleted remotely and invalidates the month cache', async () => {
    useFakeDate()
    const { local, workspace } = setup()
    const initial = await workspace.save(await workspace.readNote(path), '# Temporary note')
    expect([...await workspace.listMonthDates('Diary', '2026-12')]).toEqual([date])
    const session = new NoteSession(initial, workspace, template)

    await local.delete(path, { kind: 'delete', expected: initial.revision! })
    advanceClock()

    await expect(session.revalidate()).resolves.toBe('deleted')
    expect(session.snapshot()).toMatchObject({
      draft: template,
      status: 'idle',
      error: undefined,
      note: { exists: false, revision: null },
    })
    expect([...await workspace.listMonthDates('Diary', '2026-12')]).toEqual([])
  })
})
