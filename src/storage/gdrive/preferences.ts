const settingsKey = 'chrona:drive-settings'
const onboardingKey = 'chrona:storage-choice'

export type StorageMode = 'local' | 'webdav' | 'gdrive'

export interface DrivePreferences {
  clientIdOverride: string
  rootName: string
}

export function readDrivePreferences(): DrivePreferences {
  try {
    const raw = localStorage.getItem(settingsKey)
    if (raw) {
      const saved = JSON.parse(raw) as Partial<DrivePreferences>
      return { clientIdOverride: typeof saved.clientIdOverride === 'string' ? saved.clientIdOverride : '',
        rootName: typeof saved.rootName === 'string' && saved.rootName ? saved.rootName : 'Chrona' }
    }
  } catch { /* Storage can be unavailable in a restricted browser. */ }
  return { clientIdOverride: '', rootName: 'Chrona' }
}

export function saveDrivePreferences(settings: DrivePreferences) {
  try { localStorage.setItem(settingsKey, JSON.stringify(settings)) } catch { /* Use the settings for this session. */ }
}

export function rememberedStorage() {
  try {
    const choice = localStorage.getItem(onboardingKey)
    if (choice === 'local' || choice === 'webdav' || choice === 'gdrive') return choice
  } catch { /* Storage choice is optional. */ }
  return undefined
}

export function saveStorageChoice(choice: StorageMode) {
  try { localStorage.setItem(onboardingKey, choice) } catch { /* Apply the choice for this session. */ }
}

export async function defaultGoogleClientId(signal: AbortSignal) {
  const build = import.meta.env.VITE_GOOGLE_CLIENT_ID?.trim() || ''
  try {
    const response = await fetch(new URL('api/config', document.baseURI), { cache: 'no-store', signal })
    if (response.ok) {
      const config = await response.json() as { googleClientId?: unknown }
      if (typeof config.googleClientId === 'string' && config.googleClientId.trim()) return config.googleClientId.trim()
    }
  } catch { /* A static deployment can use the Vite client ID. */ }
  return build
}
