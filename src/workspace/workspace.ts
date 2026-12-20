import { fileName, messageFor, parentPath, StorageError, storagePath } from '../storage/provider'
import type { FileWrite, Revision, StorageEntry, StoragePath, StorageProvider, WriteCondition } from '../storage/provider'
import { isImageAttachment, parseAttachmentDate } from './attachments'
import { expandTemplate, isDate, monthPath, noteTemplate, offsetMonth, templatePath, timeAt } from './dates'
import type { Preferences, Workspace } from './dates'
import { extractTags, hasAttachment, insertAttachment, normalizeTag, unlinkAttachment } from './markdown'
import { extractSearchSnippet, extractTagSnippet, mapWithConcurrency } from './search'
import type { SearchSnippet } from './search'

export interface Note {
  path: StoragePath
  source: string
  revision: Revision | null
  exists: boolean
}

export interface Day {
  note: Note
  paths: readonly StoragePath[]
}

export interface NoteRef {
  readonly date: string
  readonly path: StoragePath
}

export interface NoteSearchHit extends NoteRef {
  readonly snippet: SearchSnippet
}

export interface TagCount {
  readonly tag: string
  readonly count: number
}

export interface MediaEntry {
  readonly path: StoragePath
  readonly name: string
  readonly size: number
  readonly date: string | null
  readonly isImage: boolean
}

const noteFilePattern = /^(\d{4}-\d{2}-\d{2})(?:_\d+\.conflict|\.conflict)?\.md$/u

function sortNoteRefs<T extends NoteRef>(refs: readonly T[]): T[] {
  return [...refs].sort((left, right) => {
    const byDate = right.date.localeCompare(left.date)
    if (byDate !== 0) return byDate
    const leftConflict = fileName(left.path).includes('.conflict.')
    const rightConflict = fileName(right.path).includes('.conflict.')
    if (leftConflict !== rightConflict) return leftConflict ? 1 : -1
    return left.path.localeCompare(right.path)
  })
}

export class AttachmentLinkError extends Error {
  constructor(readonly draft: string, path: StoragePath, cause: unknown) {
    super(fileName(path) + ' uploaded. The draft still needs to be saved. ' + messageFor(cause), { cause })
  }
}

export function noteWrite(note: Note, source: string): FileWrite {
  let condition: WriteCondition = { kind: 'create' }
  if (note.exists) {
    if (!note.revision) throw new StorageError('unsupported-condition', 'This file has no safe write revision.', note.path)
    condition = { kind: 'replace', expected: note.revision }
  }
  return { path: note.path, condition, bytes: new Blob([source], { type: 'text/markdown;charset=utf-8' }) }
}

function nextAttachment(entries: readonly { path: StoragePath }[], date: string, hhmm: string, name: string) {
  const stem = date + '_' + hhmm.replace(':', '')
  const extension = /\.[a-z\d]{1,16}$/iu.exec(name)?.[0] ?? ''
  const pattern = new RegExp('^' + stem + '(?:_(\\d+))?(?:\\.[^/]+)?$', 'u')
  const slots = entries.map(({ path }) => pattern.exec(fileName(path))).filter((match) => match !== null)
  if (!slots.length) return stem + extension
  const next = Number(slots.reduce((last, match) => {
    const value = BigInt(match[1] ?? '0')
    return value > last ? value : last
  }, 0n) + 1n)
  if (!Number.isSafeInteger(next)) throw new Error('The attachment numbering for this minute is too large.')
  return stem + '_' + String(next).padStart(2, '0') + extension
}

export class WorkspaceFiles {
  private readonly monthCache = new Map<string, ReadonlySet<string>>()

  constructor(private readonly provider: StorageProvider) {}

  invalidatePath(path: StoragePath) {
    const workspace = path.split('/')[0]
    const match = /^(\d{4}-\d{2})-\d{2}/.exec(fileName(path))
    if ((workspace === 'Diary' || workspace === 'Progress') && match?.[1]) {
      this.monthCache.delete(workspace + ':' + match[1])
    }
  }

  invalidateMonthCache(workspace?: Workspace, month?: string) {
    if (workspace && month) this.monthCache.delete(workspace + ':' + month)
    else this.monthCache.clear()
  }

  private async listFolder(folder: StoragePath, signal?: AbortSignal): Promise<readonly StorageEntry[]> {
    try {
      return await this.provider.list(folder, signal)
    } catch (error) {
      if (error instanceof StorageError && error.code === 'not-found') return []
      throw error
    }
  }

  private collectNoteRefs(listings: readonly (readonly StorageEntry[])[], monthFilter?: string): NoteRef[] {
    const byPath = new Map<StoragePath, NoteRef>()
    for (const listing of listings) {
      for (const entry of listing) {
        if (entry.kind !== 'file') continue
        const match = noteFilePattern.exec(fileName(entry.path))
        const date = match?.[1]
        if (!date || (monthFilter && !date.startsWith(monthFilter + '-')) || !isDate(date)) continue
        byPath.set(entry.path, { date, path: entry.path })
      }
    }
    return sortNoteRefs([...byPath.values()])
  }

  async listMonthNotePaths(workspace: Workspace, month: string, signal?: AbortSignal): Promise<NoteRef[]> {
    if (!isDate(month + '-01')) return []
    const folders = [...new Set([
      monthPath(workspace, month + '-01', 'id-ID'),
      monthPath(workspace, month + '-01', 'en'),
    ])]
    const listings = await Promise.all(folders.map((folder) => this.listFolder(folder, signal)))
    signal?.throwIfAborted()
    return this.collectNoteRefs(listings, month)
  }

  async listAllNotePaths(workspace: Workspace, signal?: AbortSignal, concurrency = 4): Promise<NoteRef[]> {
    const rootEntries = await this.listFolder(storagePath(workspace), signal)
    const years = rootEntries
      .filter((entry) => entry.kind === 'directory' && /^\d{4}$/u.test(fileName(entry.path)))
      .sort((left, right) => fileName(right.path).localeCompare(fileName(left.path)))
    if (years.length === 0) return []

    const yearListings = await mapWithConcurrency(years, concurrency, signal, (year) =>
      this.listFolder(year.path, signal))
    const months = yearListings
      .flat()
      .filter((entry) => entry.kind === 'directory' && /^\d{2}-/u.test(fileName(entry.path)))
      .sort((left, right) => {
        const [, leftYear = '', leftMonth = ''] = left.path.split('/')
        const [, rightYear = '', rightMonth = ''] = right.path.split('/')
        return `${rightYear}-${rightMonth.slice(0, 2)}`.localeCompare(`${leftYear}-${leftMonth.slice(0, 2)}`)
      })
    if (months.length === 0) return []

    const monthListings = await mapWithConcurrency(months, concurrency, signal, (monthDir) =>
      this.listFolder(monthDir.path, signal))
    return this.collectNoteRefs(monthListings)
  }

  async listMonthDates(workspace: Workspace, month: string, signal?: AbortSignal): Promise<ReadonlySet<string>> {
    if (!isDate(month + '-01')) return new Set()
    const key = workspace + ':' + month
    const cached = this.monthCache.get(key)
    if (cached) return cached
    const refs = await this.listMonthNotePaths(workspace, month, signal)
    const dates = new Set(refs.map((ref) => ref.date))
    this.monthCache.set(key, dates)
    return dates
  }

  async listMonthAttachments(workspace: Workspace, month: string, signal?: AbortSignal): Promise<MediaEntry[]> {
    if (!isDate(month + '-01')) return []
    const folders = [...new Set([
      storagePath(monthPath(workspace, month + '-01', 'id-ID') + '/attachments'),
      storagePath(monthPath(workspace, month + '-01', 'en') + '/attachments'),
    ])]
    const listings = await Promise.all(folders.map((folder) => this.listFolder(folder, signal)))
    signal?.throwIfAborted()
    const byPath = new Map<StoragePath, MediaEntry>()
    for (const listing of listings) {
      for (const entry of listing) {
        if (entry.kind !== 'file') continue
        const name = fileName(entry.path)
        byPath.set(entry.path, {
          path: entry.path,
          name,
          size: entry.size,
          date: parseAttachmentDate(name),
          isImage: isImageAttachment(name),
        })
      }
    }
    return [...byPath.values()].sort((left, right) => {
      if (left.date && right.date && left.date !== right.date) return right.date.localeCompare(left.date)
      if (left.date && !right.date) return -1
      if (!left.date && right.date) return 1
      return right.name.localeCompare(left.name)
    })
  }

  private async scopedNoteRefs(
    workspace: Workspace,
    scope: 'month' | 'all',
    month: string,
    drafts?: ReadonlyMap<StoragePath, { date: string; source: string }>,
    concurrency = 4,
    signal?: AbortSignal,
  ): Promise<NoteRef[]> {
    const listed = scope === 'month'
      ? await this.listMonthNotePaths(workspace, month, signal)
      : await this.listAllNotePaths(workspace, signal, concurrency)
    signal?.throwIfAborted()

    const byPath = new Map<StoragePath, NoteRef>(listed.map((ref) => [ref.path, ref]))
    if (drafts) {
      for (const [path, draft] of drafts) {
        if (!path.startsWith(workspace + '/')) continue
        if (scope === 'month' && !draft.date.startsWith(month + '-')) continue
        if (!byPath.has(path)) byPath.set(path, { date: draft.date, path })
      }
    }
    return sortNoteRefs([...byPath.values()])
  }

  async discoverTags(options: {
    workspace: Workspace
    scope: 'month' | 'all'
    month: string
    drafts?: ReadonlyMap<StoragePath, { date: string; source: string }>
    concurrency?: number
    signal?: AbortSignal
  }): Promise<TagCount[]> {
    const limit = options.concurrency ?? 4
    const targets = await this.scopedNoteRefs(options.workspace, options.scope, options.month, options.drafts, limit, options.signal)
    const counts = new Map<string, number>()
    await mapWithConcurrency(targets, limit, options.signal, async (target) => {
      options.signal?.throwIfAborted()
      const draft = options.drafts?.get(target.path)
      let source: string
      if (draft) {
        source = draft.source
      } else {
        const note = await this.readNote(target.path, '', options.signal)
        if (!note.exists) return
        source = note.source
      }
      options.signal?.throwIfAborted()
      for (const tag of extractTags(source)) {
        counts.set(tag, (counts.get(tag) ?? 0) + 1)
      }
    })
    return [...counts.entries()]
      .map(([tag, count]) => ({ tag, count }))
      .sort((left, right) => right.count - left.count || left.tag.localeCompare(right.tag))
  }

  async searchNotes(options: {
    workspace: Workspace
    query: string
    tag?: string
    scope: 'month' | 'all'
    month: string
    drafts?: ReadonlyMap<StoragePath, { date: string; source: string }>
    concurrency?: number
    signal?: AbortSignal
    onProgress?(hits: readonly NoteSearchHit[]): void
  }): Promise<NoteSearchHit[]> {
    const trimmedQuery = options.query.trim()
    const normalizedTag = options.tag ? normalizeTag(options.tag) : null
    if (options.tag && !normalizedTag) return []
    if (!trimmedQuery && !normalizedTag) return []
    const limit = options.concurrency ?? 4
    const targets = await this.scopedNoteRefs(options.workspace, options.scope, options.month, options.drafts, limit, options.signal)
    const hits: NoteSearchHit[] = []
    await mapWithConcurrency(targets, limit, options.signal, async (target) => {
      options.signal?.throwIfAborted()
      const draft = options.drafts?.get(target.path)
      let source: string
      if (draft) {
        source = draft.source
      } else {
        const note = await this.readNote(target.path, '', options.signal)
        if (!note.exists) return
        source = note.source
      }
      options.signal?.throwIfAborted()
      if (normalizedTag && !extractTags(source).includes(normalizedTag)) return
      const snippet = trimmedQuery
        ? extractSearchSnippet(source, trimmedQuery)
        : extractTagSnippet(source, normalizedTag!)
      if (!snippet) return
      hits.push({ ...target, snippet })
      options.onProgress?.(sortNoteRefs(hits))
    })
    return sortNoteRefs(hits)
  }

  async findMostRecentPriorNote(workspace: Workspace, beforeDate: string, preferences: Preferences,
    signal?: AbortSignal): Promise<Note | undefined> {
    if (!isDate(beforeDate)) return undefined
    const currentMonth = beforeDate.slice(0, 7)
    const previousMonth = offsetMonth(currentMonth, -1)

    const latestBefore = (dates: ReadonlySet<string>) =>
      [...dates].filter((candidate) => candidate < beforeDate).sort().at(-1)

    let priorDate = latestBefore(await this.listMonthDates(workspace, currentMonth, signal))
    if (!priorDate && previousMonth !== currentMonth) {
      priorDate = latestBefore(await this.listMonthDates(workspace, previousMonth, signal))
    }
    if (!priorDate) return undefined

    const preferredFolder = monthPath(workspace, priorDate, preferences.locale)
    const alternateFolder = monthPath(workspace, priorDate, preferences.locale === 'en' ? 'id-ID' : 'en')
    const folders = [...new Set([preferredFolder, alternateFolder])]
    for (const folder of folders) {
      const entries = await this.listFolder(folder, signal)
      const refs = this.collectNoteRefs([entries]).filter((ref) => ref.date === priorDate)
      if (refs[0]) {
        const note = await this.readNote(refs[0].path, '', signal)
        if (note.exists) return note
      }
    }
    return undefined
  }

  async readTemplate(workspace: Workspace, signal?: AbortSignal): Promise<string | null> {
    const path = templatePath(workspace)
    try {
      const file = await this.provider.read(path, signal)
      return await file.bytes.text()
    } catch (error) {
      if (error instanceof StorageError && error.code === 'not-found') return null
      throw error
    }
  }

  async resolveDailyTemplate(workspace: Workspace, date: string, preferences: Preferences,
    now = new Date(), signal?: AbortSignal): Promise<string> {
    const custom = await this.readTemplate(workspace, signal)
    if (custom === null || !custom.trim()) return noteTemplate(workspace, date, preferences.locale)
    return expandTemplate(custom, date, preferences, now)
  }

  async saveTemplate(workspace: Workspace, source: string, signal?: AbortSignal): Promise<void> {
    if (!source.trim()) {
      await this.resetTemplate(workspace, signal)
      return
    }
    const path = templatePath(workspace)
    let condition: WriteCondition = { kind: 'create' }
    try {
      const current = await this.provider.read(path, signal)
      if (!current.revision) {
        throw new StorageError('unsupported-condition', 'This template file has no safe write revision.', path)
      }
      condition = { kind: 'replace', expected: current.revision }
    } catch (error) {
      if (!(error instanceof StorageError) || error.code !== 'not-found') throw error
    }
    await this.provider.write({
      path,
      condition,
      bytes: new Blob([source], { type: 'text/markdown;charset=utf-8' }),
    }, signal)
  }

  async resetTemplate(workspace: Workspace, signal?: AbortSignal): Promise<void> {
    const path = templatePath(workspace)
    try {
      const current = await this.provider.read(path, signal)
      if (!current.revision) {
        throw new StorageError('unsupported-condition', 'This template file has no safe delete revision.', path)
      }
      await this.provider.delete(path, { kind: 'delete', expected: current.revision }, signal)
    } catch (error) {
      if (error instanceof StorageError && error.code === 'not-found') return
      throw error
    }
  }

  async readNote(path: StoragePath, template = '', signal?: AbortSignal): Promise<Note> {
    try {
      const file = await this.provider.read(path, signal)
      return { path, source: await file.bytes.text(), revision: file.revision, exists: true }
    } catch (error) {
      if (error instanceof StorageError && error.code === 'not-found') {
        return { path, source: template, revision: null, exists: false }
      }
      throw error
    }
  }

  async openDay(workspace: Workspace, date: string, preferences: Preferences,
    selected?: StoragePath, signal?: AbortSignal): Promise<Day> {
    const preferred = monthPath(workspace, date, preferences.locale)
    const alternate = monthPath(workspace, date, preferences.locale === 'en' ? 'id-ID' : 'en')
    const folders = [...new Set([preferred, alternate])]
    const listings = await Promise.all(folders.map((folder) => this.provider.list(folder, signal)))
    const paths = listings.flatMap((listing) => listing.filter(({ kind, path }) => kind === 'file' &&
      (fileName(path) === date + '.md' || new RegExp('^' + date + '(?:_\\d+)?\\.conflict\\.md$').test(fileName(path))))
      .map(({ path }) => path))
    const preferredPath = folders[listings.findIndex((list) => list.length > 0)] ?? preferred
    const path = selected && paths.includes(selected) ? selected :
      paths.find((candidate) => fileName(candidate) === date + '.md') ??
      storagePath(preferredPath + '/' + date + '.md')
    const note = await this.readNote(path, '', signal)
    if (note.exists) return { note, paths }
    const template = await this.resolveDailyTemplate(workspace, date, preferences, new Date(), signal)
    return { note: { ...note, source: template }, paths }
  }

  async save(note: Note, source: string): Promise<Note> {
    let base = note
    if (base.exists && !base.revision) {
      const current = await this.readNote(base.path)
      if (!current.exists || current.source !== base.source) {
        throw new StorageError('conflict', 'The saved note changed. Reload it before editing.', base.path)
      }
      base = current
    }
    const revision = await this.provider.write(noteWrite(base, source))
    if (!note.exists) this.invalidatePath(note.path)
    return { ...note, source, revision, exists: true }
  }

  async saveCopy(note: Note, date: string, source: string): Promise<Note> {
    const directory = parentPath(note.path)
    for (let slot = 0; ; slot += 1) {
      const suffix = slot ? '_' + String(slot).padStart(2, '0') : ''
      const path = storagePath(directory + '/' + date + suffix + '.conflict.md')
      try {
        return await this.save({ path, source: '', revision: null, exists: false }, source)
      } catch (error) {
        if (!(error instanceof StorageError) || error.code !== 'conflict' || error.path !== path) throw error
      }
    }
  }

  async addAttachment(note: Note, source: string, date: string, timeZone: string, file: File, caption: string,
    now = new Date()): Promise<Note> {
    const { hhmm, zone } = timeAt(timeZone, now)
    const directory = storagePath(parentPath(note.path) + '/attachments')
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const entries = await this.provider.list(directory)
      const filename = nextAttachment(entries, date, hhmm, file.name)
      const path = storagePath(directory + '/' + filename)
      const updated = insertAttachment(source, hhmm + ' ' + zone, caption, filename)
      try {
        const writeBatch = this.provider.writeBatch
        if (!writeBatch) {
          await this.provider.write({ path, bytes: file, condition: { kind: 'create' } })
          try {
            return await this.save(note, updated)
          } catch (error) {
            throw new AttachmentLinkError(updated, path, error)
          }
        }
        const [, revision] = await writeBatch.call(this.provider, [
          { path, bytes: file, condition: { kind: 'create' } },
          noteWrite(note, updated),
        ], undefined, [{ directory, entries }])
        if (!note.exists) this.invalidatePath(note.path)
        return { ...note, source: updated, revision: revision ?? null, exists: true }
      } catch (error) {
        if (!(error instanceof StorageError) || error.code !== 'conflict' ||
          (error.path !== undefined && error.path !== path) || attempt === 4) throw error
      }
    }
    throw new Error('The attachment could not be saved.')
  }

  readAttachment(path: StoragePath, signal?: AbortSignal) {
    return this.provider.read(path, signal)
  }

  async removeAttachment(note: Note, source: string, path: StoragePath, expected: Revision): Promise<{ note: Note; shared: boolean; cleanupError?: string }> {
    const directory = parentPath(note.path)
    if (parentPath(path) !== storagePath(directory + '/attachments') || !hasAttachment(source, note.path, path)) {
      throw new StorageError('not-found', 'This note no longer links to the attachment.', path)
    }
    const updated = unlinkAttachment(source, note.path, path)
    const writeBatch = this.provider.writeBatch
    if (!writeBatch) {
      const saved = await this.save(note, updated)
      try {
        const entries = await this.provider.list(directory)
        for (const { path: sibling } of siblingNotes(entries, note.path, true)) {
          const current = await this.readNote(sibling)
          if (hasAttachment(current.source, current.path, path)) return { note: saved, shared: true }
        }
        await this.provider.delete(path, { kind: 'delete', expected })
        return { note: saved, shared: false }
      } catch (error) {
        return { note: saved, shared: false, cleanupError: messageFor(error) }
      }
    }
    const entries = await this.provider.list(directory)
    const sources = await Promise.all(siblingNotes(entries, note.path).map(({ path: sibling }) => this.readNote(sibling)))
    const shared = sources.some((sibling) => hasAttachment(sibling.source, sibling.path, path))
    const mutation = noteWrite(note, updated)
    const [revision] = await writeBatch.call(this.provider, shared ? [mutation] :
      [mutation, { path, condition: { kind: 'delete', expected } }], undefined, [{ directory, entries }])
    return { note: { ...note, source: updated, revision: revision ?? null, exists: true }, shared }
  }

  async deleteCopy(note: Note) {
    if (!fileName(note.path).endsWith('.conflict.md') || !note.revision) {
      throw new StorageError('unsupported-condition', 'Open a saved conflict copy before deleting it.', note.path)
    }
    await this.provider.delete(note.path, { kind: 'delete', expected: note.revision })
    this.invalidatePath(note.path)
  }
}

function siblingNotes(entries: Awaited<ReturnType<StorageProvider['list']>>, note: StoragePath, includeSelf = false) {
  return entries.filter((entry) => entry.kind === 'file' && fileName(entry.path).endsWith('.md') &&
    (includeSelf || entry.path !== note))
}
