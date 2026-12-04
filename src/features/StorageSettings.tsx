import { useEffect, useRef, useState } from 'react'
import type { PublicProxyTarget } from '../../shared/dav-paths'
import type { DriveAuthStatus } from '../storage/gdrive/auth'
import type { DrivePreferences, StorageMode } from '../storage/gdrive/preferences'
import { WebDAVProvider } from '../storage/webdav/provider'
import { normalizeProfile } from '../storage/webdav/transport'
import type { WebDAVProfile } from '../storage/webdav/transport'
import { DriveSettings } from './DriveSettings'

export interface WebDAVConnection {
  profile: WebDAVProfile
  provider: WebDAVProvider
  remember: boolean
}

interface Props {
  online: boolean
  busy: boolean
  connection?: WebDAVConnection
  mode?: StorageMode
  drivePreferences?: DrivePreferences
  driveStatus: DriveAuthStatus
  run(action: () => Promise<void>): void
  onConnect(connection?: WebDAVConnection): Promise<void>
  onForget(): Promise<void>
  onDriveSignIn(preferences: DrivePreferences, clientId: string): Promise<void>
  onDriveSignOut(): void
}

const emptyProfile: WebDAVProfile = { baseUrl: '', rootPath: '/', username: '', appPassword: '' }

export function StorageSettings({ online, busy, connection, mode: initialMode, drivePreferences, driveStatus,
  run, onConnect, onForget, onDriveSignIn, onDriveSignOut }: Props) {
  const [mode, setMode] = useState<StorageMode>(initialMode ?? (connection ? 'webdav' : drivePreferences ? 'gdrive' : 'local'))
  const [profile, setProfile] = useState(connection?.profile ?? emptyProfile)
  const [remember, setRemember] = useState(connection?.remember ?? false)
  const [targets, setTargets] = useState<PublicProxyTarget[]>([])
  const [report, setReport] = useState('')
  const tested = useRef<{ profile: WebDAVProfile; provider: WebDAVProvider } | undefined>(undefined)

  useEffect(() => {
    const cancellation = new AbortController()
    void fetch(new URL('api/webdav-targets', document.baseURI), {
      credentials: 'same-origin', cache: 'no-store', signal: cancellation.signal,
    }).then(async (response) => {
      if (!response.ok) return
      const available: unknown = await response.json()
      if (!cancellation.signal.aborted && Array.isArray(available)) setTargets(available)
    }).catch(() => undefined)
    return () => cancellation.abort()
  }, [])

  function field(key: keyof WebDAVProfile, value: string | boolean | undefined) {
    setReport('')
    setProfile((current) => ({ ...current, [key]: value }))
  }

  function chooseTarget(id: string) {
    const target = targets.find((candidate) => candidate.id === id)
    setReport('')
    setProfile((current) => ({
      ...current, proxyTarget: target?.id,
      baseUrl: target?.baseUrl ?? current.baseUrl, rootPath: target?.root ?? current.rootPath,
    }))
  }

  async function check(activate: boolean) {
    setReport('')
    const normalized = normalizeProfile(profile)
    const previous = tested.current
    const provider = previous && JSON.stringify(previous.profile) === JSON.stringify(normalized)
      ? previous.provider : new WebDAVProvider(normalized)
    const result = await provider.testConnection()
    tested.current = { profile: normalized, provider }
    if (activate) await onConnect({ profile: normalized, provider, remember })
    setReport(result.canReplace ? (activate ? 'WebDAV connected.' : 'Connection and conditional writes verified.') :
      'Connected. Existing files need a safe revision before they can be edited.')
  }

  return <>
    <dl className="workspace-status">
      <dt>Storage</dt><dd>{connection ? 'WebDAV' : drivePreferences ? 'Google Drive' : 'Local workspace'}</dd>
      <dt>Connection</dt><dd>{online ? 'Online' : 'Offline'}</dd>
    </dl>
    <div className="settings-form webdav-settings">
      <label>Storage provider
        <select value={mode} disabled={busy} onChange={(event) => {
          setReport('')
          const value = event.target.value
          setMode(value === 'webdav' || value === 'gdrive' ? value : 'local')
        }}>
          <option value="local">Local</option>
          <option value="webdav">WebDAV</option>
          <option value="gdrive">Google Drive</option>
        </select>
      </label>
      {mode === 'local' && (connection || drivePreferences) && <button className="button" disabled={busy} onClick={() => run(async () => {
        await onConnect()
        setRemember(false)
        setProfile(emptyProfile)
        tested.current = undefined
        setReport('Local workspace active.')
      })}>Use Local storage</button>}
    </div>
      {mode === 'webdav' && <form className="settings-form" onSubmit={(event) => {
        event.preventDefault()
        run(() => check(true))
      }}>
        {(targets.length > 0 || profile.proxyTarget) && <label>Connection route
          <select value={profile.proxyTarget ?? ''} disabled={busy} onChange={(event) => chooseTarget(event.target.value)}>
            <option value="">Direct WebDAV</option>
            {targets.map((target) => <option key={target.id} value={target.id}>Proxy · {target.label}</option>)}
            {profile.proxyTarget && !targets.some((target) => target.id === profile.proxyTarget) &&
              <option value={profile.proxyTarget}>Saved proxy target</option>}
          </select>
        </label>}
        <label>Base URL
          <input type="url" placeholder="https://cloud.example.com/remote.php/dav/files/alex/"
            value={profile.baseUrl} onChange={(event) => field('baseUrl', event.target.value)}
            autoCapitalize="none" spellCheck={false} readOnly={!!profile.proxyTarget} disabled={busy} required />
        </label>
        <label>Root Path
          <input placeholder="/Personal" value={profile.rootPath} onChange={(event) => field('rootPath', event.target.value)}
            autoCapitalize="none" spellCheck={false} disabled={busy} />
        </label>
        <label>Username
          <input value={profile.username} onChange={(event) => field('username', event.target.value)}
            autoCapitalize="none" autoComplete="off" spellCheck={false} disabled={busy} required />
        </label>
        <label>App Password
          <input type="password" value={profile.appPassword} onChange={(event) => field('appPassword', event.target.value)}
            autoComplete="off" disabled={busy} required />
        </label>
        <label className="settings-checkbox">
          <input type="checkbox" checked={remember} disabled={busy} onChange={(event) => setRemember(event.target.checked)} />
          Remember on this device
        </label>
        {remember && <p>The app password is stored in this browser. Scripts on this site can access it. On shared devices, use session-only access.</p>}
        <details>
          <summary>Advanced WebDAV options</summary>
          <label className="settings-checkbox">
            <input type="checkbox" checked={profile.trustLastModified ?? false} disabled={busy}
              onChange={(event) => field('trustLastModified', event.target.checked)} />
            Trust Last-Modified revisions
          </label>
          <p>Use this only if every file change on your server produces a distinct timestamp.</p>
        </details>
        <div className="button-row">
          <button type="button" className="button" disabled={busy} onClick={() => run(() => check(false))}>Test Connection</button>
          <button className="button primary" disabled={busy}>Use WebDAV</button>
          {connection?.remember && <button type="button" className="button" disabled={busy} onClick={() => run(async () => {
            await onForget()
            setRemember(false)
            setReport('App password forgotten. The current WebDAV session stays connected.')
          })}>Forget credentials</button>}
        </div>
      </form>}
    {mode === 'gdrive' && <DriveSettings status={driveStatus} preferences={drivePreferences} busy={busy}
      run={run} onSignIn={onDriveSignIn} onSignOut={onDriveSignOut} />}
    {report && <p className="storage-report" role="status">{report}</p>}
  </>
}
