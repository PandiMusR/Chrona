import { openDB } from 'idb'
import type { DBSchema } from 'idb'
import type { WebDAVProfile } from './transport'

interface Connections extends DBSchema {
  profiles: {
    key: string
    value: WebDAVProfile
  }
}

function database() {
  return openDB<Connections>('chrona-connections', 1, {
    upgrade(db) { db.createObjectStore('profiles') },
  })
}

export async function rememberedConnection() {
  const db = await database()
  try {
    return (await db.getAll('profiles'))[0]
  } finally { db.close() }
}

export async function rememberConnection(profile?: WebDAVProfile) {
  const db = await database()
  try {
    const transaction = db.transaction('profiles', 'readwrite')
    const operations: Promise<unknown>[] = [transaction.store.clear()]
    if (profile) {
      const id = JSON.stringify([profile.baseUrl, profile.rootPath, profile.username, profile.proxyTarget ?? null])
      operations.push(transaction.store.put(profile, id))
    }
    await Promise.all([...operations, transaction.done])
  } finally { db.close() }
}
