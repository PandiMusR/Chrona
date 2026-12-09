import { useEffect, useRef, useState } from 'react'
import type { AccountWebDAV, PublicProxyTarget } from '../../shared/dav-paths'
import { accountProfile } from '../app/account'
import { PasswordField } from '../app/PasswordField'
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
  ingressSignIn: boolean
  accountWebDAV?: AccountWebDAV
  onConnect(connection?: WebDAVConnection, saveForAccount?: boolean): Promise<void>
  onUseSavedWebDAV(saved: AccountWebDAV): Promise<void>
  onClearSavedWebDAV(): Promise<void>
  onForget(): Promise<void>
  onDriveSignIn(preferences: DrivePreferences, clientId: string): Promise<void>
  onDriveSignOut(): void
}

const emptyProfile: WebDAVProfile = { baseUrl: '', rootPath: '/', username: '', appPassword: '' }

export function StorageSettings({ online, busy, connection, mode: initialMode, drivePreferences, driveStatus,
  run, onConnect, onForget, onDriveSignIn, onDriveSignOut, ingressSignIn, accountWebDAV, onUseSavedWebDAV,
  onClearSavedWebDAV }: Props) {
  const [mode, setMode] = useState<StorageMode>(initialMode ?? (connection ? 'webdav' : drivePreferences ? 'gdrive' : 'local'))
  const [profile, setProfile] = useState(connection?.profile ?? emptyProfile)
  const [remember, setRemember] = useState(connection?.remember ?? false)
  const [saveForAccount, setSaveForAccount] = useState(connection?.profile.useAccount ?? false)
  const [targets, setTargets] = useState<PublicProxyTarget[]>([])
  const [report, setReport] = useState('')
  const [accountStatus, setAccountStatus] = useState('Checking…')
  const tested = useRef<{ profile: WebDAVProfile; provider: WebDAVProvider } | undefined>(undefined)
  const accountProvider = connection?.profile.useAccount ? connection.provider : undefined

  useEffect(() => {
    if (!accountProvider) return
    const controller = new AbortController()
    setAccountStatus('Checking…')
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(8000)])
    void accountProvider.checkReachability(signal).then(() => {
      if (!controller.signal.aborted) setAccountStatus('Connected')
    }, () => {
      if (!controller.signal.aborted) setAccountStatus(online ? 'Unavailable' : 'Offline')
    })
    return () => controller.abort()
  }, [accountProvider, online])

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
    if (!target) setSaveForAccount(false)
    setProfile((current) => ({
      ...current, proxyTarget: target?.id,
      baseUrl: target?.baseUrl ?? current.baseUrl, rootPath: target?.root ?? current.rootPath,
    }))
  }

  const canSaveForAccount = ingressSignIn && !!profile.proxyTarget
  const reuseAccountPassword = canSaveForAccount && saveForAccount && !!accountWebDAV &&
    accountWebDAV.proxyTarget === profile.proxyTarget && accountWebDAV.baseUrl === profile.baseUrl &&
    accountWebDAV.rootPath === profile.rootPath.trim() && accountWebDAV.username === profile.username.trim() &&
    !!accountWebDAV.trustLastModified === !!profile.trustLastModified

  async function check(activate: boolean) {
    setReport('')
    const account = canSaveForAccount && saveForAccount
    const normalized = normalizeProfile({ ...profile, useAccount: reuseAccountPassword && !profile.appPassword })
    const previous = tested.current
    const provider = previous && JSON.stringify(previous.profile) === JSON.stringify(normalized)
      ? previous.provider : new WebDAVProvider(normalized)
    const result = await provider.testConnection()
    if (activate) {
      await onConnect({ profile: normalized, provider, remember: !account && remember }, account)
      if (account) {
        setProfile({ ...normalized, appPassword: '', useAccount: true })
        setRemember(false)
        tested.current = undefined
      }
    }
    if (!activate || !account) tested.current = { profile: normalized, provider }
    setReport(result.canReplace ? (activate ? 'WebDAV connected.' : 'Connection and conditional writes verified.') :
      'Connected. Existing files need a safe revision before they can be edited.')
  }

  const storageLabel = connection ? 'WebDAV' : drivePreferences ? 'Google Drive' : 'Local workspace'
  const connectionLabel = accountProvider ? accountStatus : online ? 'Online' : 'Offline'
  const statusTone = accountProvider
    ? (accountStatus === 'Connected' ? 'online' : accountStatus === 'Checking…' ? 'checking' : 'error')
    : drivePreferences
      ? (driveStatus === 'connected' ? 'online' : driveStatus === 'expired' ? 'error' : 'offline')
      : (online ? 'online' : 'offline')

  return <>
    <div className="storage-summary">
      <div className="storage-summary-row">
        <div className="storage-summary-status">
          <span className={`storage-dot storage-dot--${statusTone}`} aria-hidden="true" />
          <dl className="workspace-status">
            <dt className="sr-only">Storage</dt>
            <dd>{storageLabel}</dd>
            <span className="storage-summary-sep" aria-hidden="true">·</span>
            <dt className="sr-only">Connection</dt>
            <dd>{connectionLabel}</dd>
          </dl>
        </div>
        {accountWebDAV && <div className="storage-summary-actions">
          {!connection?.profile.useAccount && <button type="button" className="button button-quiet" disabled={busy}
            onClick={() => run(async () => {
              await onUseSavedWebDAV(accountWebDAV)
              setMode('webdav')
              setProfile(accountProfile(accountWebDAV))
              setSaveForAccount(true)
              setRemember(false)
              setReport('WebDAV connected.')
            })}>Use saved WebDAV</button>}
          <button type="button" className="button button-quiet" disabled={busy} onClick={() => run(async () => {
            await onClearSavedWebDAV()
            if (connection?.profile.useAccount) {
              setMode('local')
              setProfile(emptyProfile)
            }
            setSaveForAccount(false)
            tested.current = undefined
            setReport('Saved account credentials cleared.')
          })}>Clear saved account credentials</button>
        </div>}
      </div>
      {accountWebDAV && <p className="storage-summary-note">{connection?.profile.useAccount
        ? 'Using credentials saved to your Chrona account.'
        : 'A WebDAV workspace is saved to your Chrona account.'}</p>}
    </div>
    <div className="settings-form webdav-settings">
      <label className="setting-row">
        <span className="setting-label">Storage provider</span>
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
      {mode === 'local' && (connection || drivePreferences) && <div className="setting-row setting-row--actions">
        <span className="setting-spacer" aria-hidden="true" />
        <button className="button" disabled={busy} onClick={() => run(async () => {
          await onConnect()
          setRemember(false)
          setSaveForAccount(false)
          setProfile(emptyProfile)
          tested.current = undefined
          setReport('Local workspace active.')
        })}>Use Local storage</button>
      </div>}
    </div>
      {mode === 'webdav' && <form className="settings-form" onSubmit={(event) => {
        event.preventDefault()
        run(() => check(true))
      }}>
        {(targets.length > 0 || profile.proxyTarget) && <label className="setting-row">
          <span className="setting-label">Connection route</span>
          <select value={profile.proxyTarget ?? ''} disabled={busy} onChange={(event) => chooseTarget(event.target.value)}>
            <option value="">Direct WebDAV</option>
            {targets.map((target) => <option key={target.id} value={target.id}>Proxy · {target.label}</option>)}
            {profile.proxyTarget && !targets.some((target) => target.id === profile.proxyTarget) &&
              <option value={profile.proxyTarget}>Saved proxy target</option>}
          </select>
        </label>}
        <label className="setting-row">
          <span className="setting-label">Base URL</span>
          <input type="url" placeholder="https://cloud.example.com/remote.php/dav/files/alex/"
            value={profile.baseUrl} onChange={(event) => field('baseUrl', event.target.value)}
            autoCapitalize="none" spellCheck={false} readOnly={!!profile.proxyTarget} disabled={busy} required />
        </label>
        <label className="setting-row">
          <span className="setting-label">Root Path</span>
          <input placeholder="/Personal" value={profile.rootPath} onChange={(event) => field('rootPath', event.target.value)}
            autoCapitalize="none" spellCheck={false} disabled={busy} />
        </label>
        <label className="setting-row">
          <span className="setting-label">Username</span>
          <input value={profile.username} onChange={(event) => field('username', event.target.value)}
            autoCapitalize="none" autoComplete="off" spellCheck={false} disabled={busy} required />
        </label>
        <PasswordField className="setting-row" label="App Password" value={profile.appPassword}
          onChange={(event) => field('appPassword', event.target.value)} autoComplete="off" disabled={busy}
          required={!reuseAccountPassword} placeholder={reuseAccountPassword ? 'Leave blank to keep the saved password' : undefined} />
        {canSaveForAccount && <label className="settings-checkbox">
          <input type="checkbox" checked={saveForAccount} disabled={busy} onChange={(event) => {
            setSaveForAccount(event.target.checked)
            if (event.target.checked) setRemember(false)
          }} />
          Save to Chrona account
        </label>}
        {!saveForAccount && <label className="settings-checkbox">
          <input type="checkbox" checked={remember} disabled={busy} onChange={(event) => setRemember(event.target.checked)} />
          Remember on this device
        </label>}
        {remember && !saveForAccount && <p className="settings-hint">The app password is stored in this browser. Scripts on this site can access it. On shared devices, use session-only access.</p>}
        <details className="webdav-advanced">
          <summary>Advanced WebDAV options</summary>
          <label className="settings-checkbox">
            <input type="checkbox" checked={profile.trustLastModified ?? false} disabled={busy}
              onChange={(event) => field('trustLastModified', event.target.checked)} />
            Trust Last-Modified revisions
          </label>
          <p className="settings-hint">Use this only if every file change on your server produces a distinct timestamp.</p>
        </details>
        <div className="button-row">
          <button type="button" className="button" disabled={busy} onClick={() => run(() => check(false))}>Test Connection</button>
          <button className="button primary" disabled={busy}>{saveForAccount ? 'Save and use WebDAV' : 'Use WebDAV'}</button>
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
