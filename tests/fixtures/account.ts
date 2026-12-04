import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AccountStore } from '../../server/account-store'

export async function temporaryAccount(password: string, key?: string) {
  const directory = await mkdtemp(join(tmpdir(), 'chrona-account-'))
  const close = () => rm(directory, { recursive: true, force: true })
  try {
    const account = await AccountStore.open(directory, password, key)
    return { account, directory, close }
  } catch (error) {
    await close()
    throw error
  }
}
