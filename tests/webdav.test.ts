import { afterEach, beforeEach, expect, it } from 'vitest'
import { WebDAVProvider } from '../src/storage/webdav/provider'
import { storagePath } from '../src/storage/provider'
import { NoteSession } from '../src/workspace/session'
import { WorkspaceFiles } from '../src/workspace/workspace'
import { startMockWebDAV } from './fixtures/webdav'

const profile = { baseUrl: 'https://dav.chrona.test/dav/', rootPath: '/Personal', username: 'journal', appPassword: 'test-app-password' }
const workspacePath = 'Diary/2026/12-Desember/2026-12-04.md'
const path = storagePath(workspacePath)
const remotePath = '/dav/Personal/' + workspacePath
let mock: Awaited<ReturnType<typeof startMockWebDAV>>

beforeEach(async () => { mock = await startMockWebDAV() })
afterEach(async () => { await mock.close() })

function provider(options: Partial<typeof profile> & { trustLastModified?: boolean } = {}) {
  return new WebDAVProvider({ ...profile, ...options }, (resource, init) => {
    const url = new URL(String(resource))
    return fetch(mock.origin + url.pathname, init)
  })
}

function write() {
  return { path, bytes: new Blob(['# First draft'], { type: 'text/markdown' }), condition: { kind: 'create' as const } }
}

it('parses 207 children and ignores failed properties and paths outside the selected folder', async () => {
  mock.setFile(remotePath, '# Diary')
  mock.setFile('/dav/Personal/Diary/2026/12-Desember/attachments/receipt.png', 'image bytes')
  mock.setListing([
    '<d:response><d:href>/dav/Personal/Diary/2026/12-Desember/hidden.md</d:href><d:status>HTTP/1.1 403 Forbidden</d:status></d:response>',
    '<d:response><d:href>https://different.test/dav/Personal/Diary/2026/12-Desember/wrong.md</d:href><d:propstat><d:prop/><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>',
    '<d:response><d:href>/dav/Personal/Diary/2026/12-Desember/attachments/nested.md</d:href><d:propstat><d:prop/><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>',
  ].join(''))
  const dav = provider()
  const list = await dav.list(storagePath('Diary/2026/12-Desember'))
  expect(list).toEqual([
    { kind: 'file', path, revision: '"revision-1"', size: 7 },
    { kind: 'directory', path: 'Diary/2026/12-Desember/attachments' },
  ])
  expect(mock.requests[0]?.headers.depth).toBe('1')
  await expect(dav.list(storagePath('Progress'))).resolves.toEqual([])
  expect(await mock.requests.filter((request) => request.method === 'GET')).toHaveLength(0)
})

it('creates missing parents, replaces and deletes conditionally, and reports a 412 or a vanished file', async () => {
  const dav = provider()
  const first = await dav.write(write())
  expect(first).toMatch(/^"revision-/)
  const calls = mock.requests.filter((request) => request.method === 'MKCOL').map(({ path }) => path)
  expect(calls).toEqual(['/dav/Personal/Diary', '/dav/Personal/Diary/2026', '/dav/Personal/Diary/2026/12-Desember'])
  expect(mock.requests.find((request) => request.path === remotePath && request.method === 'PUT')?.headers['if-none-match']).toBe('*')
  expect(mock.files.size).toBe(1)
  const second = await dav.write({ path, bytes: new Blob(['second']), condition: { kind: 'replace', expected: first! } })
  expect(mock.requests.findLast((request) => request.path === remotePath && request.method === 'PUT')?.headers['if-match']).toBe(first)
  await expect(dav.write(write())).rejects.toMatchObject({ code: 'conflict', path })
  await expect(dav.delete(path, { kind: 'delete', expected: first! })).rejects.toMatchObject({ code: 'conflict', path })
  await dav.delete(path, { kind: 'delete', expected: second! })
  expect(mock.requests.findLast((request) => request.method === 'DELETE')?.headers['if-match']).toBe(second)
  await expect(dav.read(path)).rejects.toMatchObject({ code: 'not-found' })
  await expect(dav.write({ path, bytes: new Blob(['stale']), condition: { kind: 'replace', expected: second! } })).rejects.toMatchObject({ code: 'conflict' })
})

it('verifies conditions on a temporary resource before allowing writes and reads validators back when omitted', async () => {
  mock.ignoreWriteConditions()
  await expect(provider().write(write())).rejects.toMatchObject({ code: 'unsupported-condition' })
  expect(mock.files.has(remotePath)).toBe(false)
  expect(mock.files.size).toBe(0)
})

it('only opts into Last-Modified conditions when configured and obtains a revision after PUT', async () => {
  mock.onlyLastModified()
  mock.omitRevisionOnWrite()
  const readOnly = provider()
  expect(await readOnly.testConnection()).toEqual({ canReplace: false })
  expect(await readOnly.write(write())).toBe(null)
  const dav = provider({ trustLastModified: true })
  expect(await dav.testConnection()).toEqual({ canReplace: true })
  const note = await dav.read(path)
  expect(note.revision).toMatch(/^last-modified:/)
  const revision = await dav.write({ path, bytes: new Blob(['checked']), condition: { kind: 'replace', expected: note.revision! } })
  expect(mock.requests.findLast((request) => request.path === remotePath && request.method === 'PUT')?.headers['if-unmodified-since'])
    .toBe(note.revision!.slice('last-modified:'.length))
  expect(revision).not.toBe(note.revision)
})

it('confirms a weakened GET tag with a file PROPFIND before using it in If-Match', async () => {
  const file = mock.setFile(remotePath, '# Original')
  mock.setIntercept((request, reply) => {
    if (request.path === remotePath && request.method === 'GET') {
      reply.writeHead(200, { ETag: 'W/' + file.etag, 'OC-ETag': 'W/' + file.etag }).end(file.bytes)
      return true
    }
  })
  const dav = provider()
  const snapshot = await dav.read(path)
  expect(await snapshot.bytes.text()).toBe('# Original')
  expect(snapshot.revision).toBe(file.etag)
  expect(mock.requests.at(-1)).toMatchObject({ path: remotePath, method: 'PROPFIND', headers: { depth: '0' } })
  await dav.write({ path, bytes: new Blob(['# Updated']), condition: { kind: 'replace', expected: snapshot.revision! } })
  expect(mock.requests.findLast((request) => request.path === remotePath && request.method === 'PUT')?.headers['if-match'])
    .toBe(file.etag)
  // The intercepted GET still returns the original bytes as a cached CDN might.
  expect((await dav.read(path)).revision).toBeNull()
})

it('reports locked writes and deletes so the user can close or unlock the file and retry', async () => {
  mock.setFile(remotePath, '# Original')
  mock.setIntercept((request, reply) => {
    if (request.path === remotePath && (request.method === 'PUT' || request.method === 'DELETE')) {
      reply.writeHead(423).end()
      return true
    }
  })
  const dav = provider()
  const { revision } = await dav.read(path)
  const locked = { code: 'locked', path, message: /locked on the WebDAV server.*Nextcloud Text.*retry/u }
  await expect(dav.write({ path, bytes: new Blob(['# Draft']), condition: { kind: 'replace', expected: revision! } }))
    .rejects.toMatchObject(locked)
  await expect(dav.delete(path, { kind: 'delete', expected: revision! })).rejects.toMatchObject(locked)
  expect(mock.files.get(remotePath)?.bytes.toString()).toBe('# Original')
})

it('retries the link save after an attachment has uploaded, without creating another file', async () => {
  const dav = provider()
  const files = new WorkspaceFiles(dav)
  const note = await files.save(await files.readNote(path), '# Original')
  const session = new NoteSession(note, files, '# Original')
  let fail = true
  mock.setIntercept((request, response) => {
    if (fail && request.path === remotePath && request.method === 'PUT') {
      fail = false
      response.writeHead(503).end()
      return true
    }
  })
  const image = new File([new Uint8Array([0, 9, 255])], 'receipt.png', { type: 'image/png' })
  const result = await session.mutate(async (current, draft) => ({
    note: await files.addAttachment(current, draft, '2026-12-04', 'Asia/Jakarta', image, 'Receipt',
      new Date('2026-12-04T15:02:00Z')),
    result: true,
  }))
  expect(result).toBeUndefined()
  expect(session.snapshot().status).toBe('error')
  expect(session.snapshot().draft).toContain('./attachments/2026-12-04_2202.png')
  const imageWrites = () => mock.requests.filter((request) => request.path.endsWith('.png') && request.method === 'PUT')
  const attempts = imageWrites().length
  expect(await session.flush()).toBe(true)
  expect(imageWrites()).toHaveLength(attempts)
  const images = [...mock.files].filter(([name]) => name.endsWith('.png'))
  expect(images).toHaveLength(1)
  expect(images[0]?.[1].bytes).toEqual(Buffer.from([0, 9, 255]))
  expect((await files.readNote(path)).source).toContain('Receipt')
})

it('preserves the draft link inside a conflict copy after a remote attachment save races', async () => {
  const dav = provider()
  const files = new WorkspaceFiles(dav)
  const saved = await files.save(await files.readNote(path), '# Original')
  const session = new NoteSession(saved, files, '# Template')
  mock.setFile(remotePath, '# Another device')
  const image = new File(['image'], 'photo.png')
  await session.mutate(async (note, draft) => ({
    note: await files.addAttachment(note, draft, '2026-12-04', 'Asia/Jakarta', image, '', new Date('2026-12-04T16:00:00Z')),
    result: true,
  }))
  expect(session.snapshot().status).toBe('conflict')
  const copy = await session.resolve('copy', '2026-12-04')
  expect(copy?.source).toContain('./attachments/2026-12-04_2300.png')
  expect((await files.readNote(path)).source).toBe('# Another device')
  expect([...mock.files.keys()].filter((name) => name.endsWith('.png'))).toHaveLength(1)
})
