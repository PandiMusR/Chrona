import { expect, it } from 'vitest'
import { createApp } from '../server/app'
import { DriveApi, folderType, signInRequired } from '../src/storage/gdrive/api'
import { GDriveProvider, openDriveRoot } from '../src/storage/gdrive/provider'
import { storagePath } from '../src/storage/provider'
import { NoteSession } from '../src/workspace/session'
import { WorkspaceFiles } from '../src/workspace/workspace'
import { mockDrive } from './fixtures/drive'

const path = storagePath('Diary/2026/12-December/2026-12-04.md')

async function setup(pageSize = 1) {
  const mock = mockDrive(pageSize)
  let token = 'token-1'
  const api = new DriveApi(() => { if (!token) throw signInRequired(); return token },
    (expired) => { if (token === expired) token = '' }, mock.fetch)
  const rootId = await openDriveRoot(api, "Sam's Chrona")
  const provider = new GDriveProvider(rootId, api)
  return { mock, provider, api, rootId, token: () => token, reauth: () => { token = 'token-2' } }
}

it('maps nested paths to Drive IDs, paginates metadata, and reads content only on demand', async () => {
  const { mock, provider, api, rootId } = await setup()
  expect(await openDriveRoot(api, "Sam's Chrona")).toBe(rootId)
  const revision = await provider.write({ path, bytes: new Blob(['# A day']), condition: { kind: 'create' } })
  const directory = storagePath('Diary/2026/12-December')
  const month = [...mock.files.values()].find((file) => file.name === '12-December')!
  mock.addFile({ name: '2026-12-03.md', parents: [month.id] }, '# Yesterday')
  expect((await provider.list(directory)).map((entry) => entry.path)).toEqual([
    'Diary/2026/12-December/2026-12-03.md', path,
  ])
  expect(mock.calls.some(({ url }) => url.searchParams.has('pageToken'))).toBe(true)
  expect(mock.calls.some(({ url }) => url.searchParams.get('alt') === 'media')).toBe(false)
  const current = await provider.read(path)
  expect(current.revision).toBe(revision)
  expect(await current.bytes.text()).toBe('# A day')
  expect([...mock.files.values()].filter((file) => file.mimeType === folderType).map((file) => file.name))
    .toEqual(["Sam's Chrona", 'Diary', '2026', '12-December'])
})

it('refuses duplicate-name paths across pages and detects stale writes and deletes', async () => {
  const { mock, provider } = await setup()
  const old = await provider.write({ path, bytes: new Blob(['first']), condition: { kind: 'create' } })
  const updated = await provider.write({ path, bytes: new Blob(['current']), condition: { kind: 'replace', expected: old! } })
  await expect(provider.write({ path, bytes: new Blob(['stale']), condition: { kind: 'replace', expected: old! } }))
    .rejects.toMatchObject({ code: 'conflict', path })
  await expect(provider.delete(path, { kind: 'delete', expected: old! })).rejects.toMatchObject({ code: 'conflict', path })
  const item = [...mock.files.values()].find((entry) => entry.name.endsWith('04.md'))!
  const duplicate = mock.addFile({ name: item.name, parents: item.parents }, 'separate')
  await expect(provider.read(path)).rejects.toMatchObject({ code: 'conflict', path })
  await expect(provider.list(storagePath('Diary/2026/12-December'))).rejects.toMatchObject({ code: 'conflict' })
  mock.files.delete(duplicate.id)
  await provider.delete(path, { kind: 'delete', expected: updated! })
  expect(item.trashed).toBe(true)
  await expect(provider.read(path)).rejects.toMatchObject({ code: 'not-found' })
})

it('retries attachment link saves using the uploaded original after token expiry', async () => {
  const { mock, provider, token, reauth } = await setup()
  const files = new WorkspaceFiles(provider)
  const saved = await files.save(await files.readNote(path), '# Diary')
  const session = new NoteSession(saved, files, '# Diary')
  const original = new Uint8Array([1, 0, 255, 4])
  const attachment = new File([original], 'rain.png', { type: 'image/png' })
  mock.intercept(({ method, url }) => method === 'PATCH' && url.searchParams.get('uploadType') === 'media'
    ? new Response(null, { status: 401 }) : undefined)
  await session.mutate(async (note, source) => ({
    note: await files.addAttachment(note, source, '2026-12-04', 'Asia/Jakarta', attachment, 'Rain', new Date('2026-12-04T16:02:00Z')),
    result: true,
  }))
  expect(token()).toBe('')
  expect(session.snapshot().status).toBe('error')
  expect(session.snapshot().draft).toContain('./attachments/2026-12-04_2302.png')
  const image = [...mock.files.values()].find((item) => item.name.endsWith('.png'))!
  expect(image.bytes).toEqual(Buffer.from(original))

  mock.intercept()
  reauth()
  expect(await session.flush()).toBe(true)
  expect((await files.readNote(path)).source).toContain('Rain')
  expect(mock.uploads.filter(({ id }) => id === image.id)).toHaveLength(1)
})

it('uses a Drive upload session for large original files', async () => {
  const { mock, provider } = await setup()
  const target = storagePath('Diary/2026/12-December/attachments/2026-12-04_2302.bin')
  const original = new Uint8Array(5 * 1024 * 1024 + 1).fill(0xd7)
  await provider.write({ path: target, bytes: new Blob([original]), condition: { kind: 'create' } })
  const resumed = mock.calls.find(({ url }) => url.searchParams.get('uploadType') === 'resumable')
  expect(resumed?.method).toBe('POST')
  expect(mock.calls.some(({ method, url }) => method === 'PUT' && url.searchParams.has('upload_id'))).toBe(true)
  expect(Buffer.from(await (await provider.read(target)).bytes.arrayBuffer()).equals(Buffer.from(original))).toBe(true)
})

it('recovers a committed upload by generated ID and serializes concurrent creates in one workspace', async () => {
  const { mock, provider } = await setup()
  mock.loseNextCreateResponse()
  const file = { path, bytes: new Blob(['committed bytes']), condition: { kind: 'create' as const } }
  const [first, second] = await Promise.allSettled([provider.write(file), provider.write(file)])
  expect(first).toMatchObject({ status: 'fulfilled', value: expect.stringMatching(/^allocated-.+:1$/u) })
  expect(second).toMatchObject({ status: 'rejected', reason: { code: 'conflict' } })
  expect(mock.uploads).toHaveLength(1)
})

it('publishes the Drive client ID as uncached runtime configuration', async () => {
  const response = await createApp(undefined, { googleClientId: '123-test.apps.googleusercontent.com' }).request('/api/config')
  expect(response.headers.get('Cache-Control')).toBe('no-store')
  expect(await response.json()).toEqual({ googleClientId: '123-test.apps.googleusercontent.com' })
})
