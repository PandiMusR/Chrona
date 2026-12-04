import { createCipheriv, createDecipheriv, randomBytes, scrypt, timingSafeEqual } from 'node:crypto'
import { link, mkdir, open, readFile, rename, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { AccountWebDAV } from '../shared/dav-paths.js'

const hashLength = 32
const fileMissing = (error: unknown) => (error as NodeJS.ErrnoException)?.code === 'ENOENT'

interface PasswordHash {
  salt: string
  hash: string
}

interface StoredWebDAV {
  profile: AccountWebDAV
  iv: string
  tag: string
  ciphertext: string
}

interface AccountState {
  version: 1
  password: PasswordHash
  webdav?: StoredWebDAV
}

function hashPassword(password: string, salt: string) {
  return new Promise<Buffer>((resolve, reject) => {
    scrypt(password, Buffer.from(salt, 'hex'), hashLength, { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 },
      (error, hash) => {
        if (error) reject(error)
        else resolve(hash)
      })
  })
}

async function newPasswordHash(password: string): Promise<PasswordHash> {
  const salt = randomBytes(16).toString('hex')
  return { salt, hash: (await hashPassword(password, salt)).toString('hex') }
}

async function writePrivate(path: string, value: string, create: boolean) {
  const temp = path + '.' + randomBytes(12).toString('hex') + '.tmp'
  const file = await open(temp, 'wx', 0o600)
  try {
    try {
      await file.writeFile(value)
      await file.sync()
    } finally { await file.close() }
    if (create) await link(temp, path)
    else await rename(temp, path)
  } finally { await rm(temp, { force: true }) }
}

async function readState(path: string): Promise<AccountState | undefined> {
  let json: string
  try { json = await readFile(path, 'utf8') } catch (error) {
    if (fileMissing(error)) return undefined
    throw error
  }
  const state = JSON.parse(json) as AccountState
  if (state?.version !== 1 || !/^[0-9a-f]{32}$/u.test(state.password?.salt) ||
    !/^[0-9a-f]{64}$/u.test(state.password?.hash)) throw new Error('Invalid Chrona account data.')
  if (state.webdav) {
    const { profile, iv, tag, ciphertext } = state.webdav
    if (typeof profile?.proxyTarget !== 'string' || typeof profile.baseUrl !== 'string' ||
      typeof profile.rootPath !== 'string' || typeof profile.username !== 'string' ||
      (profile.trustLastModified !== undefined && typeof profile.trustLastModified !== 'boolean') ||
      !/^[0-9a-f]{24}$/u.test(iv) || !/^[0-9a-f]{32}$/u.test(tag) || !/^(?:[0-9a-f]{2})+$/u.test(ciphertext)) {
      throw new Error('Invalid saved WebDAV data.')
    }
  }
  return state
}

async function readKey(path: string, configured: string | undefined, encrypted: boolean) {
  if (configured) {
    if (!/^[0-9a-f]{64}$/iu.test(configured)) throw new Error('CHRONA_DATA_KEY must contain 64 hexadecimal characters.')
    return Buffer.from(configured, 'hex')
  }
  let key: string
  try { key = await readFile(path, 'utf8') } catch (error) {
    if (!fileMissing(error) || encrypted) throw error
    key = randomBytes(32).toString('hex')
    try { await writePrivate(path, key, true) } catch (failure) {
      if ((failure as NodeJS.ErrnoException).code !== 'EEXIST') throw failure
      key = await readFile(path, 'utf8')
    }
  }
  if (!/^[0-9a-f]{64}$/u.test(key) || (await stat(path)).mode & 0o077) {
    throw new Error('Invalid or insecure Chrona data key file.')
  }
  return Buffer.from(key, 'hex')
}

function associatedData(profile: AccountWebDAV) {
  return Buffer.from(JSON.stringify([
    profile.proxyTarget, profile.baseUrl, profile.rootPath, profile.username, profile.trustLastModified ?? false,
  ]))
}

export class AccountStore {
  private pending: Promise<void> = Promise.resolve()

  private constructor(private readonly path: string, private readonly key: Buffer, private state: AccountState) {}

  static async open(directory: string, bootstrapPassword: string, configuredKey?: string) {
    await mkdir(directory, { recursive: true, mode: 0o700 })
    const path = join(directory, 'account.json')
    let state = await readState(path)
    const key = await readKey(join(directory, 'account.key'), configuredKey, !!state?.webdav)
    if (!state) {
      state = { version: 1, password: await newPasswordHash(bootstrapPassword) }
      try { await writePrivate(path, JSON.stringify(state), true) } catch (error) {
        const existing = (error as NodeJS.ErrnoException).code === 'EEXIST' && await readState(path)
        if (!existing) throw error
        state = existing
      }
    }
    const account = new AccountStore(path, key, state)
    account.readWebDAVPassword()
    return account
  }

  get passwordRevision() { return this.state.password.hash }

  async verifyPassword(password: string) {
    const current = this.state.password
    const hash = await hashPassword(password, current.salt)
    const valid = timingSafeEqual(hash, Buffer.from(current.hash, 'hex'))
    if (valid && current === this.state.password) return current.hash
  }

  private update(apply: (state: AccountState) => AccountState | undefined) {
    const operation = this.pending.then(async () => {
      const next = apply(this.state)
      if (!next) return false
      await writePrivate(this.path, JSON.stringify(next), false)
      this.state = next
      return true
    })
    this.pending = operation.then(() => undefined, () => undefined)
    return operation
  }

  async changePassword(revision: string, password: string) {
    const next = await newPasswordHash(password)
    const updated = await this.update((state) => state.password.hash === revision ? { ...state, password: next } : undefined)
    return updated ? next.hash : undefined
  }

  get webdav(): AccountWebDAV | undefined {
    const profile = this.state.webdav?.profile
    if (!profile) return
    const { proxyTarget, baseUrl, rootPath, username, trustLastModified } = profile
    return { proxyTarget, baseUrl, rootPath, username, trustLastModified }
  }

  readWebDAVPassword() {
    const saved = this.state.webdav
    if (!saved) return
    const decipher = createDecipheriv('aes-256-gcm', this.key, Buffer.from(saved.iv, 'hex'))
    decipher.setAAD(associatedData(saved.profile))
    decipher.setAuthTag(Buffer.from(saved.tag, 'hex'))
    return Buffer.concat([decipher.update(saved.ciphertext, 'hex'), decipher.final()]).toString('utf8')
  }

  async saveWebDAV(profile: AccountWebDAV, password: string) {
    const iv = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', this.key, iv)
    cipher.setAAD(associatedData(profile))
    const ciphertext = Buffer.concat([cipher.update(password, 'utf8'), cipher.final()]).toString('hex')
    const webdav = { profile, iv: iv.toString('hex'), tag: cipher.getAuthTag().toString('hex'), ciphertext }
    await this.update((state) => ({ ...state, webdav }))
  }

  async clearWebDAV() {
    await this.update((state) => state.webdav ? { ...state, webdav: undefined } : undefined)
  }
}
