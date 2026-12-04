import { fileName, parentPath, StorageError, storagePath } from '../provider'
import type { DeleteCondition, FileWrite, Revision, StorageEntry, StoragePath, StorageProvider } from '../provider'
import { DriveApi, driveQueryValue, folderType } from './api'
import type { DriveFile } from './api'

const workspaceMarker = 'chronaWorkspace'
const isMissing = (error: unknown) => error instanceof StorageError && error.code === 'not-found'

function revision(file: DriveFile): Revision | null {
  return file.version && /^\d+$/u.test(file.version) ? (file.id + ':' + file.version) as Revision : null
}

function duplicate(name: string, path?: StoragePath): never {
  throw new StorageError('conflict', 'Drive has multiple items named “' + name + '” in this folder. Rename or move the duplicates in Drive, then try again.', path)
}

function changed(path: StoragePath) {
  return new StorageError('conflict', 'The Drive file changed, moved, or was removed. Review the saved version before retrying.', path)
}

function requireFolder(item: DriveFile, path?: StoragePath) {
  if (item.mimeType !== folderType) throw new StorageError('io', 'A Drive file occupies the folder name “' + item.name + '”.', path)
  return item
}

function requirePlainFile(item: DriveFile, path: StoragePath) {
  if (item.mimeType.startsWith('application/vnd.google-apps.')) {
    throw new StorageError('io', 'This path points to a Google Workspace item. Chrona needs a plain file.', path)
  }
  return item
}

async function uniqueChild(api: DriveApi, parent: string, name: string, path?: StoragePath, signal?: AbortSignal) {
  const query = driveQueryValue(parent) + ' in parents and trashed = false and name = ' + driveQueryValue(name)
  const found = (await api.list(query, path, signal)).filter((item) => item.name === name && !item.trashed)
  if (found.length > 1) duplicate(name, path)
  return found[0]
}

export async function openDriveRoot(api: DriveApi, name: string, knownId?: string) {
  if (knownId) {
    const root = await api.metadata(knownId).catch((error: unknown) => {
      if (!isMissing(error)) throw error
      return undefined
    })
    if (!root || root.trashed || root.name !== name || root.appProperties?.[workspaceMarker] !== '1') {
      throw new StorageError('conflict', 'This sign-in cannot open the same Chrona folder. Sign in with the original Google account.')
    }
    return requireFolder(root).id
  }
  const existing = await uniqueChild(api, 'root', name)
  if (existing) {
    if (existing.appProperties?.[workspaceMarker] !== '1') {
      throw new StorageError('conflict', 'A different Drive item already uses that name. Choose another Chrona folder name.')
    }
    return requireFolder(existing).id
  }

  const id = await api.generateId()
  let created: DriveFile
  try {
    created = await api.createFolder({ id, name, parents: ['root'], appProperties: { [workspaceMarker]: '1' } })
  } catch (error) {
    if (!(error instanceof StorageError) || !['offline', 'conflict'].includes(error.code)) throw error
    const confirmed = await api.metadata(id).catch(() => null)
    if (!confirmed || confirmed.trashed || confirmed.name !== name || confirmed.appProperties?.[workspaceMarker] !== '1') throw error
    created = confirmed
  }
  const indexed = await uniqueChild(api, 'root', name)
  if (indexed && indexed.id !== created.id) duplicate(name)
  return requireFolder(created).id
}

async function identical(left: Blob, right: Blob) {
  if (left.size !== right.size) return false
  const segment = 1024 * 1024
  for (let offset = 0; offset < left.size; offset += segment) {
    const [a, b] = await Promise.all([left.slice(offset, offset + segment).arrayBuffer(), right.slice(offset, offset + segment).arrayBuffer()])
    const rightBytes = new Uint8Array(b)
    if (!new Uint8Array(a).every((byte, index) => byte === rightBytes[index])) return false
  }
  return true
}

export class GDriveProvider implements StorageProvider {
  private readonly folders = new Map<string, Promise<DriveFile>>()
  private readonly pending = new Map<string, string>()
  private readonly mutations = new Map<StoragePath, Promise<unknown>>()

  constructor(readonly rootId: string, private readonly api: DriveApi) {}

  private async parent(directory: StoragePath | null, create = false, signal?: AbortSignal): Promise<string | undefined> {
    let parent = this.rootId
    if (!directory) return parent
    let current = ''
    for (const component of directory.split('/')) {
      current = current ? current + '/' + component : component
      const path = storagePath(current)
      const item = create ? await this.ensureFolder(parent, component, path, signal) :
        await uniqueChild(this.api, parent, component, path, signal)
      if (!item) return undefined
      parent = requireFolder(item, path).id
    }
    return parent
  }

  private ensureFolder(parent: string, name: string, path: StoragePath, signal?: AbortSignal) {
    const key = JSON.stringify([parent, name])
    const running = this.folders.get(key)
    if (running) return running
    const operation = this.createFolder(parent, name, path, key, signal).finally(() => this.folders.delete(key))
    this.folders.set(key, operation)
    return operation
  }

  private async createFolder(parent: string, name: string, path: StoragePath, key: string, signal?: AbortSignal) {
    const current = await uniqueChild(this.api, parent, name, path, signal)
    if (current) {
      this.pending.delete(key)
      return requireFolder(current, path)
    }
    const id = this.pending.get(key) ?? await this.api.generateId(path, signal)
    this.pending.set(key, id)
    let created: DriveFile
    try {
      created = await this.api.createFolder({ id, name, parents: [parent] }, path, signal)
    } catch (error) {
      if (!(error instanceof StorageError) || !['offline', 'conflict'].includes(error.code)) throw error
      const confirmed = await this.api.metadata(id, path, signal).catch(() => null)
      signal?.throwIfAborted()
      if (!confirmed || confirmed.trashed || !confirmed.parents?.includes(parent) || confirmed.name !== name) throw error
      created = confirmed
    }
    const indexed = await uniqueChild(this.api, parent, name, path, signal)
    this.pending.delete(key)
    if (indexed && indexed.id !== created.id) duplicate(name, path)
    return requireFolder(created, path)
  }

  async list(directory: StoragePath | null, signal?: AbortSignal): Promise<readonly StorageEntry[]> {
    const parent = await this.parent(directory, false, signal)
    if (!parent) return []
    const entries: StorageEntry[] = []
    const seen = new Set<StoragePath>()
    for (const item of await this.api.list(driveQueryValue(parent) + ' in parents and trashed = false', directory ?? undefined, signal)) {
      if (item.trashed || item.name.includes('/')) continue
      let path: StoragePath
      try {
        path = storagePath(directory ? directory + '/' + item.name : item.name)
      } catch { continue }
      if (seen.has(path)) duplicate(item.name, path)
      seen.add(path)
      const size = Number(item.size)
      entries.push(item.mimeType === folderType ? { kind: 'directory', path } : {
        kind: 'file', path, revision: revision(item), size: Number.isSafeInteger(size) && size >= 0 ? size : 0,
      })
    }
    return entries.sort((left, right) => left.path.localeCompare(right.path))
  }

  private async find(path: StoragePath, signal?: AbortSignal) {
    const parent = await this.parent(parentPath(path), false, signal)
    if (!parent) return undefined
    const file = await uniqueChild(this.api, parent, fileName(path), path, signal)
    return file && { file: requirePlainFile(file, path), parent }
  }

  private async readVersion(file: DriveFile, parent: string, path: StoragePath, signal?: AbortSignal) {
    const bytes = await this.api.download(file.id, path, signal)
    const latest = await this.api.metadata(file.id, path, signal)
    if (latest.trashed || latest.name !== file.name || !latest.parents?.includes(parent) || latest.version !== file.version) {
      throw changed(path)
    }
    return { bytes, revision: revision(latest) }
  }

  async read(path: StoragePath, signal?: AbortSignal) {
    const entry = await this.find(path, signal)
    if (!entry) throw new StorageError('not-found', 'This file was not found in Google Drive.', path)
    return this.readVersion(entry.file, entry.parent, path, signal)
  }

  private async serialize<T>(path: StoragePath, action: () => Promise<T>) {
    const previous = this.mutations.get(path)
    const current = (previous ?? Promise.resolve()).catch(() => undefined).then(action)
    this.mutations.set(path, current)
    try {
      return await current
    } finally {
      if (this.mutations.get(path) === current) this.mutations.delete(path)
    }
  }

  write(file: FileWrite, signal?: AbortSignal): Promise<Revision | null> {
    return this.serialize(file.path, () => this.writeFile(file, signal))
  }

  private async writeFile(file: FileWrite, signal?: AbortSignal) {
    if (file.condition.kind === 'replace') return this.replace(file, file.condition.expected, signal)
    const { path, bytes } = file
    const parent = await this.parent(parentPath(path), true, signal)
    if (!parent) throw new StorageError('io', 'The Google Drive parent folder could not be opened.', path)
    const name = fileName(path)
    const key = JSON.stringify([parent, name])
    const current = await uniqueChild(this.api, parent, name, path, signal)
    const pendingId = this.pending.get(key)
    if (current) {
      if (current.id === pendingId && await this.confirmUpload(current, parent, file, signal)) {
        this.pending.delete(key)
        return revision(current)
      }
      throw new StorageError('conflict', 'A file or folder with this name already exists in Drive.', path)
    }

    const id = pendingId ?? await this.api.generateId(path, signal)
    this.pending.set(key, id)
    let uploaded: DriveFile
    try {
      if (await uniqueChild(this.api, parent, name, path, signal)) throw changed(path)
      uploaded = await this.api.write(bytes, path, { create: { id, name, parents: [parent] } }, signal)
    } catch (error) {
      const recovered = await this.recover(id, parent, file, error, signal)
      if (!recovered) throw error
      uploaded = recovered
    }
    const indexed = await uniqueChild(this.api, parent, name, path, signal)
    this.pending.delete(key)
    if (indexed && indexed.id !== uploaded.id) duplicate(name, path)
    return revision(uploaded)
  }

  private async confirmUpload(snapshot: DriveFile, parent: string, file: FileWrite, signal?: AbortSignal) {
    if (snapshot.trashed || snapshot.name !== fileName(file.path) || !snapshot.parents?.includes(parent)) return false
    return identical((await this.readVersion(requirePlainFile(snapshot, file.path), parent, file.path, signal)).bytes, file.bytes)
  }

  private async recover(id: string, parent: string, file: FileWrite, error: unknown, signal?: AbortSignal) {
    if (!(error instanceof StorageError) || !['conflict', 'offline'].includes(error.code)) return undefined
    try {
      const snapshot = await this.api.metadata(id, file.path, signal)
      if (await this.confirmUpload(snapshot, parent, file, signal)) return snapshot
    } catch (failure) {
      signal?.throwIfAborted()
      if (failure instanceof StorageError && failure.code === 'unauthorized') throw failure
    }
    return undefined
  }

  private async current(path: StoragePath, expected: Revision, signal?: AbortSignal) {
    const entry = await this.find(path, signal)
    if (!entry || revision(entry.file) !== expected) throw changed(path)
    let latest: DriveFile
    try {
      latest = await this.api.metadata(entry.file.id, path, signal)
    } catch (error) {
      if (isMissing(error)) throw changed(path)
      throw error
    }
    if (revision(latest) !== expected || latest.name !== fileName(path) || latest.trashed ||
      !latest.parents?.includes(entry.parent)) throw changed(path)
    return { id: latest.id, parent: entry.parent }
  }

  private async replace(file: FileWrite, expected: Revision, signal?: AbortSignal) {
    const { id, parent } = await this.current(file.path, expected, signal)
    try {
      return revision(await this.api.write(file.bytes, file.path, { replace: id }, signal))
    } catch (error) {
      if (isMissing(error)) throw changed(file.path)
      const recovered = await this.recover(id, parent, file, error, signal)
      if (recovered) return revision(recovered)
      throw error
    }
  }

  delete(path: StoragePath, condition: DeleteCondition, signal?: AbortSignal) {
    return this.serialize(path, async () => {
      const { id } = await this.current(path, condition.expected, signal)
      try {
        await this.api.trash(id, path, signal)
      } catch (error) {
        if (isMissing(error)) throw changed(path)
        throw error
      }
    })
  }
}
