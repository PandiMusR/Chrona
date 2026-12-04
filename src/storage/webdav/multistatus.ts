import { SaxesParser } from 'saxes'
import { davSegments, pathStartsWith } from '../../../shared/dav-paths'
import { StorageError, storagePath } from '../provider'
import type { StoragePath } from '../provider'

interface Properties {
  etag?: string
  lastModified?: string
  size?: string
  collection?: boolean
}

interface ResponseEntry {
  href: string
  status?: number
  properties?: Properties
}

export interface DavResource extends Properties {
  path: StoragePath | null
  status?: number
}

const dav = 'DAV:'
const metadataLimit = 4 * 1024 * 1024
const statusCode = (text: string) => {
  const match = /^HTTP\/\d+(?:\.\d+)?\s+(\d{3})(?:\s|$)/u.exec(text.trim())
  return match?.[1] ? Number(match[1]) : 0
}

export async function parseMultiStatus(response: Response, origin: string, workspaceRoot: readonly string[],
  directory: StoragePath | null): Promise<DavResource[]> {
  const parser = new SaxesParser({ xmlns: true })
  const results: ResponseEntry[] = []
  const stack: { name: string; text: string }[] = []
  let entry: ResponseEntry | undefined
  let propStatus: number | undefined
  let properties: Properties | undefined
  let validRoot = false

  const invalid = () => new StorageError('io', 'The WebDAV server returned an invalid directory listing.')
  parser.on('error', () => { throw invalid() })
  parser.on('doctype', () => { throw invalid() })
  parser.on('opentag', (tag) => {
    const name = tag.uri === dav ? tag.local : ''
    const parents = stack.map((node) => node.name).join('/')
    if (stack.length >= 32) throw invalid()
    if (!stack.length) validRoot = name === 'multistatus'
    if (parents === 'multistatus' && name === 'response') entry = { href: '' }
    if (parents === 'multistatus/response' && name === 'propstat') {
      properties = {}
      propStatus = undefined
    }
    if (parents === 'multistatus/response/propstat/prop/resourcetype' && name === 'collection' && properties) {
      properties.collection = true
    }
    stack.push({ name, text: '' })
  })
  function text(value: string) {
    const element = stack.at(-1)
    if (element) element.text += value
  }
  parser.on('text', text)
  parser.on('cdata', text)
  parser.on('closetag', () => {
    const node = stack.pop()!
    const location = stack.map((item) => item.name).concat(node.name).join('/')
    if (!entry) return
    switch (location) {
      case 'multistatus/response/href': entry.href = node.text.trim(); break
      case 'multistatus/response/status': entry.status = statusCode(node.text); break
      case 'multistatus/response/propstat/status': propStatus = statusCode(node.text); break
      case 'multistatus/response/propstat/prop/getetag':
        if (properties) properties.etag = node.text.trim()
        break
      case 'multistatus/response/propstat/prop/getlastmodified':
        if (properties) properties.lastModified = node.text.trim()
        break
      case 'multistatus/response/propstat/prop/getcontentlength':
        if (properties) properties.size = node.text.trim()
        break
      case 'multistatus/response/propstat':
        if (propStatus && propStatus >= 200 && propStatus < 300) entry.properties = { ...entry.properties, ...properties }
        break
      case 'multistatus/response':
        results.push(entry)
        entry = undefined
        break
    }
  })

  const reader = response.body?.getReader()
  if (!reader) throw invalid()
  const decoder = new TextDecoder()
  let bytes = 0
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      bytes += value.byteLength
      if (bytes > metadataLimit) throw new StorageError('io', 'The WebDAV directory listing exceeds 4 MiB.')
      parser.write(decoder.decode(value, { stream: true }))
    }
    parser.write(decoder.decode()).close()
  } finally {
    await reader.cancel().catch(() => undefined)
  }
  if (!validRoot) throw invalid()

  const parent = [...workspaceRoot, ...(directory ? davSegments(directory) : [])]
  const resources: DavResource[] = []
  for (const result of results) {
    try {
      if (!/^\/(?!\/)|^https:/iu.test(result.href)) continue
      const url = new URL(result.href, origin)
      if (url.origin !== origin || url.username || url.password || url.search || url.hash) continue
      const path = davSegments(url.pathname, true)
      if (!pathStartsWith(path, parent) || path.length > parent.length + 1) continue
      const relative = path.slice(workspaceRoot.length).join('/')
      resources.push({
        path: relative ? storagePath(relative) : null,
        status: result.status ?? (result.properties ? 200 : undefined),
        ...result.properties,
      })
    } catch { /* An unrelated or malformed href never becomes a workspace entry. */ }
  }
  return resources
}
