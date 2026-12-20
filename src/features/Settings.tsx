import { useEffect, useId, useRef, useState } from 'react'
import type { KeyboardEvent } from 'react'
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
import type { Preferences, Workspace } from '../workspace/dates'
import type { WorkspaceFiles } from '../workspace/workspace'
import { downloadBlob } from './download'
import { StorageSettings } from './StorageSettings'
import type { WebDAVConnection } from './StorageSettings'

type Persistence = 'unknown' | 'granted' | 'best-effort' | 'unavailable'
type SettingsTab = 'general' | 'storage' | 'account'

const TABS: ReadonlyArray<{ id: SettingsTab; label: string }> = [
  { id: 'general', label: 'General' },
  { id: 'storage', label: 'Storage' },
  { id: 'account', label: 'Account' },
]

interface Props {
  onClose(): void
  preferences: Preferences
  onPreferences(value: Preferences): void
  theme: Theme
  onTheme(theme: Theme): void
  online: boolean
  local: LocalProvider
  files: WorkspaceFiles
  onTemplateChange(): void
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

export default function Settings({ onClose, preferences, onPreferences, theme, onTheme, online, local, files,
  onTemplateChange, connection, initialMode, drivePreferences, driveStatus, onDriveSignIn, onDriveSignOut,
  onConnect, onForget, onRestore, requestInstall, onChronaSignOut, accountWebDAV, onUseSavedWebDAV,
  onClearSavedWebDAV }: Props) {
  const [tab, setTab] = useState<SettingsTab>(() => (initialMode ? 'storage' : 'general'))
  const [locale, setLocale] = useState(preferences.locale)
  const [timeZone, setTimeZone] = useState(preferences.timeZone)
  const [templateWorkspace, setTemplateWorkspace] = useState<Workspace>('Diary')
  const [templateText, setTemplateText] = useState('')
  const [templateSaved, setTemplateSaved] = useState(false)
  const [templateLoading, setTemplateLoading] = useState(true)
  const [persistence, setPersistence] = useState<Persistence>('unknown')
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const [passwordForm, setPasswordForm] = useState(0)
  const [plan, setPlan] = useState<RestorePlan>()
  const fileInput = useRef<HTMLInputElement>(null)
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([])
  const baseId = useId()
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

  useEffect(() => {
    const controller = new AbortController()
    setTemplateLoading(true)
    void files.readTemplate(templateWorkspace, controller.signal)
      .then((content) => {
        if (controller.signal.aborted) return
        setTemplateText(content ?? '')
        setTemplateSaved(content !== null && content.trim().length > 0)
      })
      .catch((failure: unknown) => {
        if (!controller.signal.aborted) {
          setTemplateText('')
          setTemplateSaved(false)
          setError(messageFor(failure))
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setTemplateLoading(false)
      })
    return () => controller.abort()
  }, [files, templateWorkspace])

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

  function selectTab(next: SettingsTab) {
    setTab(next)
    if (!busy) {
      setNotice('')
      setError('')
    }
  }

  function onTabKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const current = TABS.findIndex((item) => item.id === tab)
    if (current < 0) return
    let next = -1
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') next = (current + 1) % TABS.length
    else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') next = (current - 1 + TABS.length) % TABS.length
    else if (event.key === 'Home') next = 0
    else if (event.key === 'End') next = TABS.length - 1
    if (next < 0) return
    event.preventDefault()
    selectTab(TABS[next]!.id)
    tabRefs.current[next]?.focus()
  }

  const remote = !!connection || !!drivePreferences
  const navigation = <nav className="settings-nav" aria-label="Settings sections">
    <div className="settings-tabs" role="tablist" aria-label="Settings sections" onKeyDown={onTabKeyDown}>
      {TABS.map((item, index) => <button
        key={item.id}
        ref={(node) => { tabRefs.current[index] = node }}
        type="button"
        role="tab"
        id={`${baseId}-tab-${item.id}`}
        aria-selected={tab === item.id}
        aria-controls={`${baseId}-panel-${item.id}`}
        tabIndex={tab === item.id ? 0 : -1}
        className="settings-tab"
        onClick={() => selectTab(item.id)}>
        {item.label}
      </button>)}
    </div>
  </nav>

  return <Dialog title="Settings" onClose={close} busy={busy} className="dialog-settings" navigation={navigation}>
    <div role="tabpanel" id={`${baseId}-panel-general`} aria-labelledby={`${baseId}-tab-general`} hidden={tab !== 'general'}>
      <section className="settings-section settings-section--first">
        <div className="setting-row" role="radiogroup" aria-labelledby={`${baseId}-theme-label`}>
          <span id={`${baseId}-theme-label`} className="setting-label">Theme</span>
          <div className="theme-choices">
            {(['light', 'dark', 'system'] as const).map((value) => <label key={value} className="theme-option">
              <input type="radio" name="theme" value={value} checked={theme === value} onChange={() => onTheme(value)} />
              <span>{value[0]!.toUpperCase() + value.slice(1)}</span>
            </label>)}
          </div>
        </div>
      </section>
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
          <label className="setting-row">
            <span className="setting-label">Date language</span>
            <select value={locale} onChange={(event) => setLocale(event.target.value === 'en' ? 'en' : 'id-ID')}>
              <option value="id-ID">Indonesian</option><option value="en">English</option>
            </select>
          </label>
          <label className="setting-row">
            <span className="setting-label">Time zone</span>
            <input value={timeZone} onChange={(event) => setTimeZone(event.target.value)} list="time-zones" required />
            <datalist id="time-zones">
              {[...new Set(['Asia/Jakarta', 'Asia/Makassar', 'Asia/Jayapura', 'Asia/Singapore', 'UTC',
                ...Intl.supportedValuesOf('timeZone')])].map((zone) => <option key={zone} value={zone} />)}
            </datalist>
          </label>
          <div className="setting-row setting-row--actions">
            <span className="setting-spacer" aria-hidden="true" />
            <button className="button" disabled={busy}>Save preferences</button>
          </div>
        </form>
      </section>
      <section className="settings-section">
        <h3>Daily templates</h3>
        <div className="settings-form">
          <div className="setting-row" role="radiogroup" aria-labelledby={`${baseId}-template-workspace-label`}>
            <span id={`${baseId}-template-workspace-label`} className="setting-label">Workspace</span>
            <div className="theme-choices">
              {(['Diary', 'Progress'] as const).map((item) => <label key={item} className="theme-option">
                <input type="radio" name="template-workspace" value={item}
                  checked={templateWorkspace === item}
                  onChange={() => {
                    setTemplateWorkspace(item)
                    if (!busy) { setNotice(''); setError('') }
                  }} />
                <span>{item}</span>
              </label>)}
            </div>
          </div>
          <label className="template-field">
            <span className="setting-label">Template Markdown</span>
            <textarea
              className="template-textarea"
              rows={6}
              value={templateText}
              disabled={busy || templateLoading}
              aria-label={`${templateWorkspace} daily template`}
              placeholder={`# ${templateWorkspace} {{date}} ({{weekday}})\n\n{{time}}\n`}
              onChange={(event) => setTemplateText(event.target.value)}
            />
          </label>
          <p className="settings-hint">
            Variables: <code>{'{{date}}'}</code>, <code>{'{{weekday}}'}</code>, <code>{'{{time}}'}</code> · Saved to{' '}
            <code>{`_templates/${templateWorkspace.toLowerCase()}.md`}</code>.
          </p>
          <div className="button-row">
            <button type="button" className="button" disabled={busy || templateLoading}
              onClick={() => void handle(async () => {
                await files.saveTemplate(templateWorkspace, templateText)
                const saved = templateText.trim().length > 0
                setTemplateSaved(saved)
                if (!saved) setTemplateText('')
                onTemplateChange()
                setNotice(saved
                  ? `${templateWorkspace} template saved.`
                  : `${templateWorkspace} template reset to default.`)
              })}>Save template</button>
            <button type="button" className="button button-quiet" disabled={busy || templateLoading || !templateSaved}
              onClick={() => void handle(async () => {
                await files.resetTemplate(templateWorkspace)
                setTemplateText('')
                setTemplateSaved(false)
                onTemplateChange()
                setNotice(`${templateWorkspace} template reset to default.`)
              })}>Reset to default</button>
          </div>
        </div>
      </section>
    </div>

    <div role="tabpanel" id={`${baseId}-panel-storage`} aria-labelledby={`${baseId}-tab-storage`} hidden={tab !== 'storage'}>
      <section className="settings-section settings-section--first">
        <StorageSettings online={online} connection={connection} busy={busy} run={(action) => void handle(action)}
          mode={initialMode} drivePreferences={drivePreferences} driveStatus={driveStatus}
          ingressSignIn={!!onChronaSignOut} accountWebDAV={accountWebDAV}
          onUseSavedWebDAV={onUseSavedWebDAV} onClearSavedWebDAV={onClearSavedWebDAV}
          onConnect={onConnect} onForget={onForget} onDriveSignIn={onDriveSignIn} onDriveSignOut={onDriveSignOut} />
        {!remote && <p className="storage-persistence">{{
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
    </div>

    <div role="tabpanel" id={`${baseId}-panel-account`} aria-labelledby={`${baseId}-tab-account`} hidden={tab !== 'account'}>
      {onChronaSignOut && <section className="settings-section settings-section--first">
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
            <PasswordField className="setting-row" label="Current password" name="currentPassword" autoComplete="current-password"
              required maxLength={1024} disabled={busy} />
            <PasswordField className="setting-row" label="New password" name="newPassword" autoComplete="new-password"
              required minLength={16} maxLength={1024} disabled={busy} />
            <PasswordField className="setting-row" label="Confirm new password" name="confirmation" autoComplete="new-password"
              required minLength={16} maxLength={1024} disabled={busy} />
            <div className="setting-row setting-row--actions">
              <span className="setting-spacer" aria-hidden="true" />
              <button className="button" disabled={busy}>Update password</button>
            </div>
          </form>
        </details>
      </section>}
      <section className={'settings-section' + (onChronaSignOut ? '' : ' settings-section--first')}>
        <h3>Install Chrona</h3>
        {requestInstall ? <button className="button" onClick={requestInstall}>Install app</button> :
          <p>Use your browser’s installation menu. On iOS, open Share in Safari and select Add to Home Screen.</p>}
      </section>
    </div>

    {busy && <p className="settings-feedback" role="status">Working…</p>}
    {notice && <p className="settings-feedback" role="status">{notice}</p>}
    {error && <p className="settings-feedback status-error" role="alert">{error}</p>}
  </Dialog>
}
