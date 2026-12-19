import { messageFor, StorageError } from '../storage/provider'
import type { StoragePath } from '../storage/provider'
import { AttachmentLinkError } from './workspace'
import type { Note, WorkspaceFiles } from './workspace'

interface SessionState {
  readonly note: Note
  readonly draft: string
  readonly status: 'idle' | 'pending' | 'saving' | 'saved' | 'conflict' | 'error'
  readonly error?: string
  readonly busy: boolean
}

export const REVALIDATE_COOLDOWN_MS = 3_000

export type RevalidateResult = 'skipped' | 'unchanged' | 'updated' | 'created' | 'deleted' | 'conflict'

export interface RevalidateOptions {
  signal?: AbortSignal
  online?: boolean
  cooldownMs?: number
}

export class NoteSession {
  private state: SessionState
  private timer: ReturnType<typeof setTimeout> | undefined
  private saveInFlight: Promise<boolean> | undefined
  private revalidateAbort: AbortController | undefined
  private lastCheckedAt: number
  private readonly listeners = new Set<() => void>()

  constructor(note: Note, private readonly files: WorkspaceFiles, private readonly template: string) {
    this.state = { note, draft: note.source, status: note.exists ? 'saved' : 'idle', busy: false }
    this.lastCheckedAt = Date.now()
  }

  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  readonly snapshot = () => this.state

  get unsaved() {
    return this.state.draft !== this.state.note.source || this.state.status === 'saving' || this.state.busy
  }

  private get dirty() {
    return this.state.draft !== this.state.note.source ||
      this.state.status === 'pending' ||
      this.state.status === 'error'
  }

  private isRevalidateBlocked() {
    return Boolean(this.saveInFlight) ||
      this.state.busy ||
      this.state.status === 'saving' ||
      this.state.status === 'conflict'
  }

  abortRevalidate() {
    this.revalidateAbort?.abort()
    this.revalidateAbort = undefined
  }

  async revalidate(options: RevalidateOptions = {}): Promise<RevalidateResult> {
    if (this.revalidateAbort) return 'skipped'
    if (options.signal?.aborted) return 'skipped'
    const online = options.online !== false &&
      (typeof navigator === 'undefined' || navigator.onLine !== false)
    if (!online) return 'skipped'
    if (this.isRevalidateBlocked()) return 'skipped'
    const cooldownMs = options.cooldownMs ?? REVALIDATE_COOLDOWN_MS
    if (Date.now() - this.lastCheckedAt < cooldownMs) return 'skipped'

    const before = this.state.note
    const controller = new AbortController()
    const onAbort = () => controller.abort()
    options.signal?.addEventListener('abort', onAbort, { once: true })
    this.revalidateAbort = controller
    this.lastCheckedAt = Date.now()

    try {
      const latest = await this.files.readNote(before.path, this.template, controller.signal)
      if (controller.signal.aborted || options.signal?.aborted) return 'skipped'
      if (this.isRevalidateBlocked()) return 'skipped'
      const current = this.state.note
      if (current.path !== before.path || current.revision !== before.revision || current.exists !== before.exists) {
        return 'skipped'
      }

      this.lastCheckedAt = Date.now()
      const changed = latest.exists !== current.exists ||
        latest.revision !== current.revision ||
        (latest.exists && latest.source !== current.source)
      if (!changed) return 'unchanged'

      if (this.dirty) {
        this.publish({
          status: 'conflict',
          error: 'This note changed elsewhere. Review your draft before saving.',
        })
        return 'conflict'
      }

      const existenceChanged = latest.exists !== current.exists
      if (existenceChanged) this.files.invalidatePath(latest.path)
      this.publish({
        note: latest,
        draft: latest.source,
        status: latest.exists ? 'saved' : 'idle',
        error: undefined,
      })
      if (!current.exists && latest.exists) return 'created'
      if (current.exists && !latest.exists) return 'deleted'
      return 'updated'
    } catch {
      if (!controller.signal.aborted && !options.signal?.aborted) {
        this.lastCheckedAt = Date.now()
      }
      return 'skipped'
    } finally {
      options.signal?.removeEventListener('abort', onAbort)
      if (this.revalidateAbort === controller) this.revalidateAbort = undefined
    }
  }

  private publish(update: Partial<SessionState>) {
    this.state = { ...this.state, ...update }
    this.listeners.forEach((listener) => listener())
  }

  edit(draft: string, immediate = false) {
    if (this.state.busy || draft === this.state.draft) return
    clearTimeout(this.timer)
    if (this.state.status === 'conflict') {
      this.publish({ draft })
      return
    }
    this.publish({ draft, status: 'pending', error: undefined })
    if (immediate) void this.flush()
    else this.timer = setTimeout(() => void this.flush(), 500)
  }

  async flush(): Promise<boolean> {
    clearTimeout(this.timer)
    if (this.saveInFlight) {
      if (!await this.saveInFlight) return false
      return this.flush()
    }
    const { note, draft, status } = this.state
    if (status === 'conflict') return false
    if (note.source === draft) {
      if (status === 'pending') this.publish({ status: note.exists ? 'saved' : 'idle' })
      return true
    }
    this.abortRevalidate()
    this.publish({ status: 'saving', error: undefined })
    const pending = this.files.save(note, draft).then((saved) => {
      this.lastCheckedAt = Date.now()
      this.publish({ note: saved, status: this.state.draft === draft ? 'saved' : 'pending' })
      return true
    }, (error: unknown) => {
      this.failed(error)
      return false
    })
    this.saveInFlight = pending
    const saved = await pending
    this.saveInFlight = undefined
    return saved
  }

  async mutate<T>(action: (note: Note, source: string) => Promise<{ note: Note; result: T }>) {
    if (this.state.busy) return
    this.abortRevalidate()
    this.publish({ busy: true })
    try {
      if (!await this.flush()) return
      const { note, result } = await action(this.state.note, this.state.draft)
      this.lastCheckedAt = Date.now()
      this.publish({ note, draft: note.source, status: 'saved', error: undefined })
      return result
    } catch (error) {
      if (error instanceof AttachmentLinkError) {
        this.publish({ draft: error.draft })
        this.failed(error, this.requiresResolution(error.cause))
      } else if (this.requiresResolution(error)) this.failed(error)
      else throw error
    } finally {
      this.publish({ busy: false })
    }
  }

  async resolve(choice: 'reload' | 'force' | 'copy', date: string) {
    if (this.state.busy) return undefined
    this.abortRevalidate()
    this.publish({ busy: true })
    try {
      const { draft, note } = this.state
      if (choice === 'copy') return await this.files.saveCopy(note, date, draft)
      const latest = await this.files.readNote(note.path, this.template)
      const saved = choice === 'force' ? await this.files.save(latest, draft) : latest
      this.lastCheckedAt = Date.now()
      this.publish({ note: saved, draft: saved.source, status: saved.exists ? 'saved' : 'idle', error: undefined })
    } catch (error) {
      this.failed(error, true)
    } finally {
      this.publish({ busy: false })
    }
    return undefined
  }

  async deleteCopy(): Promise<StoragePath | undefined> {
    if (this.state.busy || this.unsaved) return undefined
    this.abortRevalidate()
    this.publish({ busy: true })
    try {
      await this.files.deleteCopy(this.state.note)
      return this.state.note.path
    } catch (error) {
      this.failed(error)
      return undefined
    } finally {
      this.publish({ busy: false })
    }
  }

  private failed(error: unknown, keepConflict = false) {
    const conflict = keepConflict || this.requiresResolution(error)
    this.publish({ status: conflict ? 'conflict' : 'error', error: messageFor(error) })
  }

  private requiresResolution(error: unknown) {
    return error instanceof StorageError && error.path === this.state.note.path &&
      (error.code === 'conflict' || error.code === 'unsupported-condition')
  }
}
