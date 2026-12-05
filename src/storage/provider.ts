declare const pathBrand: unique symbol
declare const revisionBrand: unique symbol

export type StoragePath = string & { readonly [pathBrand]: true }
export type Revision = string & { readonly [revisionBrand]: true }
export type StorageEntry =
  | { readonly kind: 'directory'; readonly path: StoragePath }
  | { readonly kind: 'file'; readonly path: StoragePath; readonly size: number; readonly revision: Revision | null }

export interface FileSnapshot {
  readonly bytes: Blob
  readonly revision: Revision | null
}

export type WriteCondition =
  | { readonly kind: 'create' }
  | { readonly kind: 'replace'; readonly expected: Revision }

export interface DeleteCondition {
  readonly kind: 'delete'
  readonly expected: Revision
}

export interface FileWrite {
  readonly path: StoragePath
  readonly bytes: Blob
  readonly condition: WriteCondition
}

export interface FileDelete {
  readonly path: StoragePath
  readonly condition: DeleteCondition
}

export type FileMutation = FileWrite | FileDelete

export interface DirectoryGuard {
  readonly directory: StoragePath | null
  readonly entries: readonly StorageEntry[]
}

export interface StorageProvider {
  list(directory: StoragePath | null, signal?: AbortSignal): Promise<readonly StorageEntry[]>
  read(path: StoragePath, signal?: AbortSignal): Promise<FileSnapshot>
  write(file: FileWrite, signal?: AbortSignal): Promise<Revision | null>
  delete(path: StoragePath, condition: DeleteCondition, signal?: AbortSignal): Promise<void>
  writeBatch?(files: readonly FileMutation[], signal?: AbortSignal,
    guards?: readonly DirectoryGuard[]): Promise<readonly (Revision | null)[]>
}

type ErrorCode = 'conflict' | 'not-found' | 'offline' | 'unauthorized' | 'locked' | 'quota' | 'unsupported-condition' | 'io'

export class StorageError extends Error {
  constructor(readonly code: ErrorCode, message: string, readonly path?: StoragePath) {
    super(message)
    this.name = 'StorageError'
  }
}

export function storagePath(value: string): StoragePath {
  if (/[\\:\x00-\x1f\x7f]/u.test(value) ||
    value.split('/').some((part) => !part || part === '.' || part === '..')) {
    throw new StorageError('io', 'Invalid file path.')
  }
  return value as StoragePath
}

export function parentPath(path: StoragePath): StoragePath | null {
  const separator = path.lastIndexOf('/')
  return separator === -1 ? null : storagePath(path.slice(0, separator))
}

export function fileName(path: StoragePath): string {
  return path.slice(path.lastIndexOf('/') + 1)
}

export function messageFor(error: unknown): string {
  return error instanceof Error ? error.message : 'The operation could not be completed.'
}
