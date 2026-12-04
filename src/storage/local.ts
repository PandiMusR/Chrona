import { openDB } from 'idb'
import type { DBSchema, IDBPTransaction } from 'idb'
import { parentPath, StorageError, storagePath } from './provider'
import type {
  DeleteCondition, DirectoryGuard, FileMutation, FileSnapshot, FileWrite, Revision,
  StorageEntry, StoragePath, StorageProvider, WriteCondition,
} from './provider'

interface FileRecord {
  path: StoragePath
  revision: Revision
  size: number
}

interface StagedFile {
  batch: string
  path: StoragePath
  bytes: Blob
  createdAt: number
}

interface WorkspaceDB extends DBSchema {
  files: { key: StoragePath; value: FileRecord }
  bytes: { key: StoragePath; value: Blob }
  staging: { key: [string, StoragePath]; value: StagedFile; indexes: { batch: string; createdAt: number } }
}

interface RestorePlan {
  readonly stage: string
  readonly missing: readonly StoragePath[]
  readonly identical: readonly StoragePath[]
  readonly conflicts: readonly StoragePath[]
  readonly guards: readonly { path: StoragePath; revision: Revision | undefined }[]
}

function fileRange(directory: StoragePath | null) {
  return directory === null ? undefined : IDBKeyRange.bound(directory + '/', directory + '0', false, true)
}

function children(records: readonly FileRecord[], directory: StoragePath | null): StorageEntry[] {
  const start = directory ? directory.length + 1 : 0
  const entries = new Map<StoragePath, StorageEntry>()
  for (const record of records) {
    const separator = record.path.indexOf('/', start)
    if (separator === -1) {
      entries.set(record.path, { kind: 'file', ...record })
    } else {
      const path = storagePath(record.path.slice(0, separator))
      entries.set(path, { kind: 'directory', path })
    }
  }
  return [...entries.values()].sort((left, right) => left.path.localeCompare(right.path))
}

function sameListing(left: readonly StorageEntry[], right: readonly StorageEntry[]) {
  const byPath = new Map(right.map((entry) => [entry.path, entry]))
  return left.length === right.length && left.every((entry) => {
    const other = byPath.get(entry.path)
    return entry.kind === 'file'
      ? other?.kind === 'file' && entry.revision === other.revision
      : other?.kind === 'directory'
  })
}

function checkCondition(path: StoragePath, record: FileRecord | undefined, condition: WriteCondition | DeleteCondition) {
  const allowed = condition.kind === 'create' ? !record : record?.revision === condition.expected
  if (!allowed) throw new StorageError('conflict', 'This file changed since it was opened.', path)
}

function createRecord(path: StoragePath, bytes: Blob): FileRecord {
  return { path, size: bytes.size, revision: crypto.randomUUID() as Revision }
}

async function finishTransaction<T extends readonly ('files' | 'bytes' | 'staging')[], R>(
  tx: IDBPTransaction<WorkspaceDB, T, 'readwrite'>,
  action: () => Promise<R>,
  signal?: AbortSignal,
): Promise<R> {
  const abort = () => {
    try { tx.abort() } catch { /* The transaction already ended. */ }
  }
  signal?.addEventListener('abort', abort, { once: true })
  void tx.done.catch(() => undefined)
  try {
    signal?.throwIfAborted()
    const result = await action()
    await tx.done
    return result
  } catch (error) {
    abort()
    await tx.done.catch(() => undefined)
    signal?.throwIfAborted()
    if (error instanceof DOMException && error.name === 'QuotaExceededError') {
      throw new StorageError('quota', 'Device storage is full. Free some space and try again.')
    }
    throw error
  } finally {
    signal?.removeEventListener('abort', abort)
  }
}

async function sameBytes(first: Blob, second: Blob) {
  if (first.size !== second.size) return false
  const chunkSize = 1024 * 1024
  for (let offset = 0; offset < first.size; offset += chunkSize) {
    const [left, right] = await Promise.all([
      first.slice(offset, offset + chunkSize).arrayBuffer(),
      second.slice(offset, offset + chunkSize).arrayBuffer(),
    ])
    const compare = new Uint8Array(right)
    if (!new Uint8Array(left).every((byte, index) => byte === compare[index])) return false
  }
  return true
}

export class LocalProvider implements StorageProvider {
  private readonly db
  private requestedPersistence = false

  constructor(name = 'chrona') {
    this.db = openDB<WorkspaceDB>(name, 1, {
      upgrade(db) {
        db.createObjectStore('files', { keyPath: 'path' })
        db.createObjectStore('bytes')
        const staging = db.createObjectStore('staging', { keyPath: ['batch', 'path'] })
        staging.createIndex('batch', 'batch')
        staging.createIndex('createdAt', 'createdAt')
      },
      blocking(_current, _next, event) {
        const database = event.target as IDBDatabase | null
        database?.close()
      },
    })
  }

  async list(directory: StoragePath | null, signal?: AbortSignal): Promise<readonly StorageEntry[]> {
    signal?.throwIfAborted()
    const records = await (await this.db).getAll('files', fileRange(directory))
    signal?.throwIfAborted()
    return children(records, directory)
  }

  async read(path: StoragePath, signal?: AbortSignal): Promise<FileSnapshot> {
    signal?.throwIfAborted()
    const db = await this.db
    const tx = db.transaction(['files', 'bytes'])
    const [record, bytes] = await Promise.all([tx.objectStore('files').get(path), tx.objectStore('bytes').get(path)])
    await tx.done
    signal?.throwIfAborted()
    if (!record || !bytes) throw new StorageError('not-found', 'This file is no longer available.', path)
    return { bytes, revision: record.revision }
  }

  async write(file: FileWrite, signal?: AbortSignal): Promise<Revision> {
    const [revision] = await this.writeBatch([file], signal)
    return revision!
  }

  async delete(path: StoragePath, condition: DeleteCondition, signal?: AbortSignal) {
    await this.writeBatch([{ path, condition }], signal)
  }

  async writeBatch(files: readonly FileMutation[], signal?: AbortSignal,
    guards: readonly DirectoryGuard[] = []): Promise<readonly (Revision | null)[]> {
    this.requestPersistence()
    const db = await this.db
    const tx = db.transaction(['files', 'bytes'], 'readwrite')
    const metadata = tx.objectStore('files')
    const data = tx.objectStore('bytes')
    return finishTransaction(tx, async () => {
      for (const guard of guards) {
        const list = children(await metadata.getAll(fileRange(guard.directory)), guard.directory)
        if (!sameListing(list, guard.entries)) {
          throw new StorageError('conflict', 'Files in this folder changed. Try again.')
        }
      }
      const revisions: (Revision | null)[] = []
      for (const file of files) {
        const existing = await metadata.get(file.path)
        checkCondition(file.path, existing, file.condition)
        if ('bytes' in file) {
          if (!existing) {
            for (let parent = parentPath(file.path); parent; parent = parentPath(parent)) {
              if (await metadata.get(parent)) throw new StorageError('conflict', 'A file blocks this folder.', file.path)
            }
            if (await metadata.count(fileRange(file.path))) {
              throw new StorageError('conflict', 'A folder already uses this path.', file.path)
            }
          }
          const record = createRecord(file.path, file.bytes)
          await Promise.all([metadata.put(record), data.put(file.bytes, file.path)])
          revisions.push(record.revision)
        } else {
          await Promise.all([metadata.delete(file.path), data.delete(file.path)])
          revisions.push(null)
        }
      }
      return revisions
    }, signal)
  }

  async snapshotFiles(): Promise<readonly { path: StoragePath; bytes: Blob }[]> {
    const db = await this.db
    const tx = db.transaction('bytes')
    const [paths, blobs] = await Promise.all([tx.store.getAllKeys(), tx.store.getAll()])
    await tx.done
    return paths.map((path, index) => ({ path, bytes: blobs[index]! }))
  }

  async stageFile(batch: string, path: StoragePath, bytes: Blob) {
    const db = await this.db
    const tx = db.transaction('staging', 'readwrite')
    await finishTransaction(tx, () => tx.store.add({ batch, path, bytes, createdAt: Date.now() }))
  }

  async discardStage(batch: string) {
    const db = await this.db
    const tx = db.transaction('staging', 'readwrite')
    await finishTransaction(tx, async () => {
      let cursor = await tx.store.index('batch').openCursor(batch)
      while (cursor) {
        await cursor.delete()
        cursor = await cursor.continue()
      }
    })
  }

  async cleanExpiredStages() {
    const db = await this.db
    const tx = db.transaction('staging', 'readwrite')
    await finishTransaction(tx, async () => {
      const cutoff = IDBKeyRange.upperBound(Date.now() - 7 * 24 * 60 * 60 * 1000)
      let cursor = await tx.store.index('createdAt').openCursor(cutoff)
      while (cursor) {
        await cursor.delete()
        cursor = await cursor.continue()
      }
    })
  }

  async inspectStage(stage: string): Promise<RestorePlan> {
    const db = await this.db
    const tx = db.transaction(['staging', 'files', 'bytes'])
    const staged = await tx.objectStore('staging').index('batch').getAll(stage)
    const current = await Promise.all(staged.map(async ({ path }) => {
      const [meta, bytes] = await Promise.all([tx.objectStore('files').get(path), tx.objectStore('bytes').get(path)])
      return { revision: meta?.revision, bytes }
    }))
    await tx.done
    const missing: StoragePath[] = []
    const identical: StoragePath[] = []
    const conflicts: StoragePath[] = []
    const guards = []
    for (const [index, file] of staged.entries()) {
      const { revision, bytes } = current[index]!
      guards.push({ path: file.path, revision })
      if (!bytes) missing.push(file.path)
      else if (await sameBytes(bytes, file.bytes)) identical.push(file.path)
      else conflicts.push(file.path)
    }
    return { stage, missing, identical, conflicts, guards }
  }

  async restore(plan: RestorePlan) {
    if (plan.conflicts.length) throw new StorageError('conflict', 'Some paths already contain different files.')
    this.requestPersistence()
    const db = await this.db
    const tx = db.transaction(['files', 'bytes', 'staging'], 'readwrite')
    const metadata = tx.objectStore('files')
    const data = tx.objectStore('bytes')
    const staging = tx.objectStore('staging')
    await finishTransaction(tx, async () => {
      for (const { path, revision } of plan.guards) {
        if ((await metadata.get(path))?.revision !== revision) {
          throw new StorageError('conflict', 'Workspace files changed. Select the ZIP again to review it.', path)
        }
      }
      for (const path of plan.missing) {
        const file = await staging.get([plan.stage, path])
        if (!file) throw new StorageError('io', 'This import expired. Select the ZIP again.')
        await Promise.all([metadata.put(createRecord(path, file.bytes)), data.put(file.bytes, path)])
      }
      for (const { path } of plan.guards) await staging.delete([plan.stage, path])
    })
  }

  private requestPersistence() {
    const storage = globalThis.navigator?.storage
    if (this.requestedPersistence || !storage?.persist) return
    this.requestedPersistence = true
    void storage.persist().catch(() => undefined)
  }
}

export type { RestorePlan }
