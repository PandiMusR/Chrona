import { BlobReader, BlobWriter, ZipReader, ZipWriter } from '@zip.js/zip.js'
import { isDate, monthFolder } from '../workspace/dates'
import type { LocalProvider, RestorePlan } from './local'
import { storagePath } from './provider'

const entryLimit = 20_000
const sizeLimit = 2 * 1024 ** 3

function validateEntry(name: string, directory: boolean) {
  const path = storagePath(directory && name.endsWith('/') ? name.slice(0, -1) : name)
  const [root, year, month, item, file, ...rest] = path.split('/')
  if (root === '_templates') {
    if (directory && !year) return path
    if (!directory && !month && (year === 'diary.md' || year === 'progress.md')) return path
    throw new Error('Unexpected file or folder: ' + path)
  }
  if (root !== 'Diary' && root !== 'Progress') throw new Error('The ZIP must start with Diary, Progress, or _templates folders.')
  if (directory && !year) return path
  if (!year || !/^[1-9]\d{3}$/u.test(year)) throw new Error('Invalid year folder: ' + path)
  if (directory && !month) return path
  if (!month) throw new Error('Missing month folder: ' + path)
  const first = year + '-' + month.slice(0, 2) + '-01'
  if (!isDate(first) || ![monthFolder(first, 'en'), monthFolder(first, 'id-ID')].includes(month)) {
    throw new Error('Invalid month folder: ' + path)
  }
  if (directory && ((!item && !file) || (item === 'attachments' && !file))) return path
  if (!directory && item === 'attachments' && file && !rest.length) return path
  const date = item?.slice(0, 10) ?? ''
  if (!directory && !file && item && isDate(date) && date.startsWith(first.slice(0, 7)) &&
    /^\d{4}-\d{2}-\d{2}(?:\.md|(?:_\d+)?\.conflict\.md)$/u.test(item)) return path
  throw new Error('Unexpected file or folder: ' + path)
}

export class ZipBackup {
  constructor(private readonly local: LocalProvider) {}

  async export(): Promise<Blob> {
    const snapshot = await this.local.snapshotFiles()
    const writer = new ZipWriter(new BlobWriter('application/zip'))
    try {
      for (const { path, bytes } of snapshot) {
        await writer.add(path, new BlobReader(bytes), { level: path.includes('/attachments/') ? 0 : 5 })
      }
    } catch (error) {
      await writer.close().catch(() => undefined)
      throw error
    }
    return writer.close()
  }

  async inspect(archive: Blob): Promise<RestorePlan> {
    const batch = crypto.randomUUID()
    const reader = new ZipReader(new BlobReader(archive))
    const names = new Set<string>()
    let entryCount = 0
    let extracted = 0
    try {
      for await (const entry of reader.getEntriesGenerator()) {
        entryCount += 1
        if (entryCount > entryLimit) throw new Error('The ZIP has too many entries.')
        const path = validateEntry(entry.filename, entry.directory)
        if (names.has(path)) throw new Error('Duplicate ZIP path: ' + path)
        names.add(path)
        if (entry.directory) continue
        if (entry.encrypted || entry.uncompressedSize + extracted > sizeLimit) {
          throw new Error('Use an unencrypted ZIP containing at most 2 GiB of files.')
        }
        const chunks: Blob[] = []
        let size = 0
        const writer = new WritableStream<Uint8Array<ArrayBuffer>>({
          write(chunk) {
            size += chunk.byteLength
            extracted += chunk.byteLength
            if (size > entry.uncompressedSize || extracted > sizeLimit) throw new Error('Invalid ZIP entry size.')
            chunks.push(new Blob([chunk]))
          },
        })
        await entry.getData(writer, { checkSignature: true })
        if (size !== entry.uncompressedSize) throw new Error('Invalid ZIP entry size.')
        const bytes = new Blob(chunks, { type: path.includes('/attachments/') ? '' : 'text/markdown;charset=utf-8' })
        if (!path.includes('/attachments/')) {
          const decoder = new TextDecoder('utf-8', { fatal: true })
          const reader = bytes.stream().getReader()
          try {
            for (let next = await reader.read(); !next.done; next = await reader.read()) {
              decoder.decode(next.value, { stream: true })
            }
            decoder.decode()
          } finally {
            await reader.cancel()
          }
        }
        await this.local.stageFile(batch, path, bytes)
      }
      return await this.local.inspectStage(batch)
    } catch (error) {
      await this.local.discardStage(batch).catch(() => undefined)
      throw error
    } finally {
      await reader.close()
    }
  }

  commit(plan: RestorePlan) {
    return this.local.restore(plan)
  }

  discard(plan: RestorePlan) {
    return this.local.discardStage(plan.stage)
  }
}
