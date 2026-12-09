import { useEffect, useState } from 'react'
import { loadDriveSignIn } from '../storage/gdrive/auth'
import type { DriveAuthStatus } from '../storage/gdrive/auth'
import { defaultGoogleClientId, readDrivePreferences } from '../storage/gdrive/preferences'
import type { DrivePreferences } from '../storage/gdrive/preferences'
import { storagePath } from '../storage/provider'

interface Props {
  status: DriveAuthStatus
  preferences?: DrivePreferences
  busy: boolean
  onSignIn(preferences: DrivePreferences, clientId: string): Promise<void>
  onSignOut(): void
  run(action: () => Promise<void>): void
}

export function DriveSettings({ status, preferences, busy, onSignIn, onSignOut, run }: Props) {
  const [form, setForm] = useState(() => preferences ?? readDrivePreferences())
  const [clientId, setClientId] = useState('')
  const [sdk, setSdk] = useState<'loading' | 'ready' | 'error'>('loading')
  const [load, setLoad] = useState(0)

  useEffect(() => {
    const request = new AbortController()
    void defaultGoogleClientId(request.signal).then((value) => {
      if (!request.signal.aborted) setClientId(value)
    })
    return () => request.abort()
  }, [])

  const effectiveClientId = form.clientIdOverride.trim() || clientId
  useEffect(() => {
    if (!effectiveClientId || status === 'connected') return
    let cancelled = false
    void loadDriveSignIn().then(() => {
      if (!cancelled) setSdk('ready')
    }, () => {
      if (!cancelled) setSdk('error')
    })
    return () => { cancelled = true }
  }, [effectiveClientId, status, load])

  return <form className="settings-form" onSubmit={(event) => {
    event.preventDefault()
    run(async () => {
      const rootName = form.rootName.trim()
      if (rootName.includes('/') || rootName.length > 128) throw new Error('Enter a single Drive folder name.')
      storagePath(rootName)
      await onSignIn({ rootName, clientIdOverride: form.clientIdOverride.trim() }, effectiveClientId)
    })
  }}>
    <p className="drive-status-line" role="status">Google Drive · {status === 'connected' ? 'Connected' : status === 'expired' ? 'Sign-in expired' : 'Signed out'}</p>
    <label className="setting-row">
      <span className="setting-label">Client ID override</span>
      <input value={form.clientIdOverride} autoComplete="off" autoCapitalize="none" spellCheck={false}
        placeholder={clientId ? 'Use deployment client ID' : '…apps.googleusercontent.com'}
        disabled={busy || status === 'connected'}
        onChange={(event) => setForm({ ...form, clientIdOverride: event.target.value })} />
    </label>
    <label className="setting-row">
      <span className="setting-label">Root folder name</span>
      <input value={form.rootName} disabled={busy || status === 'connected'} required maxLength={128}
        onChange={(event) => setForm({ ...form, rootName: event.target.value })} />
    </label>
    {!effectiveClientId && <p>Enter a Google Web application OAuth client ID to sign in.</p>}
    {effectiveClientId && status !== 'connected' && sdk === 'error' && <button type="button" className="button" onClick={() => {
      setSdk('loading')
      setLoad((value) => value + 1)
    }}>Reload Google sign-in</button>}
    <div className="button-row">
      {status === 'connected' ? <button type="button" className="button" disabled={busy}
        onClick={(event) => {
          event.preventDefault()
          onSignOut()
        }}>Sign out of Google Drive</button> :
        <button type="submit" className="button primary" disabled={busy || !effectiveClientId || sdk !== 'ready'}>
          {effectiveClientId && sdk === 'loading' ? 'Loading Google sign-in…' : 'Sign in to Google Drive'}
        </button>}
    </div>
  </form>
}
