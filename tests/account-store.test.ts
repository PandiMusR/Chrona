import { randomBytes } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { AccountStore } from '../server/account-store'
import { temporaryAccount } from './fixtures/account'

const bootstrap = 'test-bootstrap-password'
const appPassword = 'test-nextcloud-app-password'
const profile = { proxyTarget: 'nextcloud', baseUrl: 'https://dav.chrona.test/dav', rootPath: '/Personal', username: 'alex' }

it('encrypts saved credentials with fresh IVs and restores them from a private data directory', async () => {
  const { account, directory, close } = await temporaryAccount(bootstrap)
  try {
    const path = join(directory, 'account.json')
    await account.saveWebDAV(profile, appPassword)
    const first = await readFile(path, 'utf8')
    await account.saveWebDAV(profile, appPassword)
    const second = await readFile(path, 'utf8')
    expect(second).not.toContain(bootstrap)
    expect(second).not.toContain(appPassword)
    expect(JSON.parse(second).webdav.iv).not.toBe(JSON.parse(first).webdav.iv)
    expect(JSON.parse(second).webdav.ciphertext).not.toBe(JSON.parse(first).webdav.ciphertext)
    expect((await stat(path)).mode & 0o777).toBe(0o600)
    expect((await stat(join(directory, 'account.key'))).mode & 0o777).toBe(0o600)
    const restored = await AccountStore.open(directory, 'ignored-bootstrap-password')
    expect(restored.webdav).toMatchObject(profile)
    expect(restored.readWebDAVPassword()).toBe(appPassword)
    expect(await restored.verifyPassword(bootstrap)).toBeDefined()
    await restored.clearWebDAV()
    const cleared = await AccountStore.open(directory, bootstrap)
    expect(cleared.webdav).toBeUndefined()
    expect(cleared.readWebDAVPassword()).toBeUndefined()
  } finally { await close() }
})

it('uses the configured key and commits concurrent account changes without losing either update', async () => {
  const key = randomBytes(32).toString('hex')
  const { account, directory, close } = await temporaryAccount(bootstrap, key)
  try {
    const updatedPassword = 'chrona-password-after-update'
    const revision = (await account.verifyPassword(bootstrap))!
    await Promise.all([account.saveWebDAV(profile, appPassword), account.changePassword(revision, updatedPassword)])
    expect(await account.verifyPassword(bootstrap)).toBeUndefined()
    await expect(stat(join(directory, 'account.key'))).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(AccountStore.open(directory, bootstrap, randomBytes(32).toString('hex'))).rejects.toThrow()
    const restored = await AccountStore.open(directory, bootstrap, key)
    expect(await restored.verifyPassword(updatedPassword)).toBeDefined()
    expect(restored.readWebDAVPassword()).toBe(appPassword)
  } finally { await close() }
})
