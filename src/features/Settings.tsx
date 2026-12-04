import { useEffect, useRef, useState } from 'react'
import type { AccountWebDAV } from '../../shared/dav-paths'
import { changeAccountPassword } from '../app/account'
import { Dialog } from '../app/Dialog'
import { PasswordField } from '../app/PasswordField'
import type { Theme } from '../app/theme'
import type { DriveAuthStatus } from '../storage/gdrive/auth'
import type { DrivePreferences, StorageMode } from '../storage/gdrive/preferences'
import type { LocalProvider, RestorePlan } from '../storage/local'
import { ZipBackup } from '../storage/backup'
import { messageFor } from '../storage/provider'
import { dateAt, validZone } from '../workspace/dates'
import type { Preferences } from '../workspace/dates'
import { downloadBlob } from './download'
import { StorageSettings } from './StorageSettings'
import type { WebDAVConnection } from './StorageSettings'

type Persistence = 'unknown' | 'granted' | 'best-effort' | 'unavailable'

interface Props {
  onClose(): void
  preferences: Preferences
  onPreferences(value: Preferences): void
  theme: Theme
  onTheme(theme: Theme): void
  online: boolean
  local: LocalProvider
  connection?: WebDAVConnection
  initialMode?: StorageMode
  drivePreferences?: DrivePreferences
  driveStatus: DriveAuthStatus
  onDriveSignIn(preferences: DrivePreferences, clientId: string): Promise<void>
  onDriveSignOut(): void
  onChronaSignOut?(): Promise<void>
  accountWebDAV?: AccountWebDAV
  onUseSavedWebDAV(saved: AccountWebDAV): Promise<void>
  onClearSavedWebDAV(): Promise<void>
  onConnect(connection?: WebDAVConnection, saveForAccount?: boolean): Promise<void>
  onForget(): Promise<void>
  onRestore(): void
  requestInstall?: () => void
}

export default function Settings({ onClose, preferences, onPreferences, theme, onTheme, online, local,
  connection, initialMode, drivePreferences, driveStatus, onDriveSignIn, onDriveSignOut,
  onConnect, onForget, onRestore, requestInstall, onChronaSignOut, accountWebDAV, onUseSavedWebDAV,
  onClearSavedWebDAV }: Props) {
  const [locale, setLocale] = useState(preferences.locale)
  const [timeZone, setTimeZone] = useState(preferences.timeZone)
  const [persistence, setPersistence] = useState<Persistence>('unknown')
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const [passwordForm, setPasswordForm] = useState(0)
  const [plan, setPlan] = useState<RestorePlan>()
  const fileInput = useRef<HTMLInputElement>(null)
  const backup = new ZipBackup(local)

  useEffect(() => {
    let cancelled = false
    if (!navigator.storage?.persisted) {
      setPersistence('unavailable')
      return
    }
    void navigator.storage.persisted().then((allowed) => {
      if (!cancelled) setPersistence(allowed ? 'granted' : 'best-effort')
    }).catch(() => { if (!cancelled) setPersistence('unavailable') })
    return () => { cancelled = true }
  }, [])

  async function handle(action: () => Promise<void>) {
    setBusy(true)
    setNotice('')
    setError('')
    try { await action() } catch (failure) { setError(messageFor(failure)) } finally { setBusy(false) }
  }

  function close() {
    if (plan) void backup.discard(plan).catch(() => undefined)
    onClose()
  }

  const remote = !!connection || !!drivePreferences
  const workspace = <section className="settings-section">
    <h3>Workspace</h3>
    <StorageSettings online={online} connection={connection} busy={busy} run={(action) => void handle(action)}
      mode={initialMode} drivePreferences={drivePreferences} driveStatus={driveStatus}
      ingressSignIn={!!onChronaSignOut} accountWebDAV={accountWebDAV}
      onUseSavedWebDAV={onUseSavedWebDAV} onClearSavedWebDAV={onClearSavedWebDAV}
      onConnect={onConnect} onForget={onForget} onDriveSignIn={onDriveSignIn} onDriveSignOut={onDriveSignOut} />
    {!remote && <p>{{
      unknown: 'Checking device storage…',
      granted: 'Persistent storage is enabled for this browser.',
      'best-effort': 'Browser storage is active. Export a ZIP to keep a separate backup.',
      unavailable: 'This browser cannot report persistent storage. Export a ZIP to keep a separate backup.',
    }[persistence]}</p>}
    {!remote && persistence === 'best-effort' && navigator.storage?.persist &&
      <button className="button" disabled={busy} onClick={() => void handle(async () => {
        const granted = await navigator.storage.persist()
        setPersistence(granted ? 'granted' : 'best-effort')
        setNotice(granted ? 'Persistent storage enabled.' : 'The browser kept storage in best-effort mode.')
      })}>Request persistent storage</button>}
  </section>

  return <Dialog title="Settings" onClose={close} busy={busy} stickyHeader>
    {initialMode && workspace}
    <fieldset className="settings-section">
      <legend>Theme</legend>
      <div className="theme-choices">
        {(['light', 'dark', 'system'] as const).map((value) => <label key={value} className="theme-option">
          <input type="radio" name="theme" value={value} checked={theme === value} onChange={() => onTheme(value)} />
          <span>{value[0]!.toUpperCase() + value.slice(1)}</span>
        </label>)}
      </div>
    </fieldset>
    <section className="settings-section">
      <h3>Dates and time</h3>
      <form className="settings-form" onSubmit={(event) => {
        event.preventDefault()
        if (!validZone(timeZone.trim())) {
          setError('Enter a valid time zone, such as Asia/Jakarta.')
          return
        }
        onPreferences({ locale, timeZone: timeZone.trim() })
        setError('')
        setNotice('Preferences saved.')
      }}>
        <label>Date language
          <select value={locale} onChange={(event) => setLocale(event.target.value === 'en' ? 'en' : 'id-ID')}>
            <option value="id-ID">Indonesian</option><option value="en">English</option>
          </select>
        </label>
        <label>Time zone
          <input value={timeZone} onChange={(event) => setTimeZone(event.target.value)} list="time-zones" required />
          <datalist id="time-zones">
            {[...new Set(['Asia/Jakarta', 'Asia/Makassar', 'Asia/Jayapura', 'Asia/Singapore', 'UTC',
              ...Intl.supportedValuesOf('timeZone')])].map((zone) => <option key={zone} value={zone} />)}
          </datalist>
        </label>
        <button className="button" disabled={busy}>Save preferences</button>
      </form>
    </section>
    {!initialMode && workspace}
    {onChronaSignOut && <section className="settings-section">
      <h3>Chrona session</h3>
      <button className="button" disabled={busy} onClick={() => void handle(onChronaSignOut)}>Sign out</button>
      <details className="password-settings">
        <summary>Change password</summary>
        <form key={passwordForm} className="settings-form" onSubmit={(event) => {
          event.preventDefault()
          const values = new FormData(event.currentTarget)
          const currentPassword = String(values.get('currentPassword') ?? '')
          const newPassword = String(values.get('newPassword') ?? '')
          const confirmation = String(values.get('confirmation') ?? '')
          void handle(async () => {
            if (newPassword !== confirmation) throw new Error('The new passwords do not match.')
            await changeAccountPassword({ currentPassword, newPassword, confirmation })
            setPasswordForm((version) => version + 1)
            setNotice('Password changed. Other Chrona sessions were signed out.')
          })
        }}>
          <PasswordField label="Current password" name="currentPassword" autoComplete="current-password"
            required maxLength={1024} disabled={busy} />
          <PasswordField label="New password" name="newPassword" autoComplete="new-password"
            required minLength={16} maxLength={1024} disabled={busy} />
          <PasswordField label="Confirm new password" name="confirmation" autoComplete="new-password"
            required minLength={16} maxLength={1024} disabled={busy} />
          <button className="button" disabled={busy}>Update password</button>
        </form>
      </details>
    </section>}
    <section className="settings-section">
      <h3>{remote ? 'Local ZIP backup' : 'ZIP backup'}</h3>
      <div className="button-row">
        <button className="button" disabled={busy} onClick={() => void handle(async () => {
          downloadBlob(await backup.export(), 'Chrona-' + dateAt(preferences.timeZone) + '.zip')
        })}>Export ZIP</button>
        <input ref={fileInput} type="file" accept=".zip,application/zip" aria-label="Choose ZIP backup" hidden
          onChange={(event) => {
            const file = event.target.files?.[0]
            event.target.value = ''
            if (!file) return
            void handle(async () => {
              if (plan) await backup.discard(plan)
              setPlan(undefined)
              setPlan(await backup.inspect(file))
            })
          }} />
        <button className="button" disabled={busy} onClick={() => fileInput.current?.click()}>Import ZIP</button>
      </div>
      {plan && <div className="import-plan">
        <p>{plan.missing.length} new · {plan.identical.length} identical · {plan.conflicts.length} conflicting</p>
        {plan.conflicts.length > 0 && <><p>These paths already contain different files.</p><ul>
          {plan.conflicts.map((path) => <li key={path}>{path}</li>)}
        </ul></>}
        <div className="button-row">
          <button className="button primary" disabled={busy || !!plan.conflicts.length} onClick={() => void handle(async () => {
            await backup.commit(plan)
            setPlan(undefined)
            setNotice('Backup restored.')
            onRestore()
          })}>Restore files</button>
          <button className="button" disabled={busy} onClick={() => void handle(async () => {
            await backup.discard(plan)
            setPlan(undefined)
          })}>Cancel import</button>
        </div>
      </div>}
    </section>
    <section className="settings-section">
      <h3>Install Chrona</h3>
      {requestInstall ? <button className="button" onClick={requestInstall}>Install app</button> :
        <p>Use your browser’s installation menu. On iOS, open Share in Safari and select Add to Home Screen.</p>}
    </section>
    {busy && <p role="status">Working…</p>}
    {notice && <p role="status">{notice}</p>}
    {error && <p className="status-error" role="alert">{error}</p>}
  </Dialog>
}
