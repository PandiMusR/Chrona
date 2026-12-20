import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { AccountWebDAV } from '../../shared/dav-paths'
import { FormattingTools } from '../editor/FormattingTools'
import type { EditorCommands } from '../editor/MarkdownEditor'
import { AttachDialog } from '../features/AttachDialog'
import { SearchDialog } from '../features/SearchDialog'
import { StorageOnboarding } from '../features/StorageOnboarding'
import type { WebDAVConnection } from '../features/StorageSettings'
import { usePwa } from '../pwa/usePwa'
import { DriveApi } from '../storage/gdrive/api'
import { DriveAuth } from '../storage/gdrive/auth'
import { rememberedStorage, saveDrivePreferences, saveStorageChoice } from '../storage/gdrive/preferences'
import type { DrivePreferences, StorageMode } from '../storage/gdrive/preferences'
import { GDriveProvider, openDriveRoot } from '../storage/gdrive/provider'
import { LocalProvider } from '../storage/local'
import { fileName, messageFor } from '../storage/provider'
import type { Revision, StoragePath } from '../storage/provider'
import { rememberedConnection, rememberConnection } from '../storage/webdav/credentials'
import { dateAt, defaultPreferences, isDate, noteTemplate, timeAt, validZone } from '../workspace/dates'
import type { Preferences, Workspace } from '../workspace/dates'
import { appendUnfinishedTasks, insertEntry, toggleTask } from '../workspace/markdown'
import { NoteSession } from '../workspace/session'
import { WorkspaceFiles } from '../workspace/workspace'
import type { MediaEntry, Note } from '../workspace/workspace'
import { accountProfile, clearAccountWebDAV, preferDeviceWorkspace, prefersDeviceWorkspace, readServerAccount,
  saveAccountWebDAV } from './account'
import { DateHeader } from './DateHeader'
import { Icon } from './icons'
import { useTheme } from './theme'

const MarkdownEditor = lazy(() => import('../editor/MarkdownEditor').then((module) => ({ default: module.MarkdownEditor })))
const MarkdownPreview = lazy(() => import('../editor/MarkdownPreview').then((module) => ({ default: module.MarkdownPreview })))
const Lightbox = lazy(() => import('../features/Lightbox'))
const Settings = lazy(() => import('../features/Settings'))
const local = new LocalProvider()
const localFiles = new WorkspaceFiles(local)

interface DriveConnection {
  preferences: DrivePreferences
  auth: DriveAuth
  provider: GDriveProvider
}

const disconnected = () => 'signed-out' as const
const noAuthSubscription = () => () => undefined

interface Selection {
  workspace: Workspace
  date: string
  path?: StoragePath
}

interface OpenNote {
  selection: Selection
  session: NoteSession
  paths: readonly StoragePath[]
}

function readPreferences(): Preferences {
  try {
    const raw = localStorage.getItem('chrona:preferences')
    if (raw) {
      const saved = JSON.parse(raw) as Partial<Preferences>
      if (typeof saved.timeZone === 'string' && validZone(saved.timeZone)) {
        return { locale: saved.locale === 'en' ? 'en' : 'id-ID', timeZone: saved.timeZone }
      }
    }
  } catch { /* Storage can be unavailable in a restricted browser profile. */ }
  return defaultPreferences
}

function NoteScreen({ selection, session, paths, preferences, files, remote, chooseFile, onCopy, onDelete, onTag, onMediaChange }: {
  selection: Selection
  session: NoteSession
  paths: readonly StoragePath[]
  preferences: Preferences
  files: WorkspaceFiles
  remote: boolean
  chooseFile(path: StoragePath): void
  onCopy(note: Note): void
  onDelete(path: StoragePath): void
  onTag(tag: string): void
  onMediaChange(): void
}) {
  const state = useSyncExternalStore(session.subscribe, session.snapshot)
  const [mode, setMode] = useState<'write' | 'read'>('write')
  const [cursor, setCursor] = useState<{ position: number }>()
  const [attach, setAttach] = useState<{ file?: File }>()
  const [lightbox, setLightbox] = useState<StoragePath>()
  const [notice, setNotice] = useState('')
  const [pulling, setPulling] = useState(false)
  const pullAbort = useRef<AbortController | undefined>(undefined)
  const editor = useRef<EditorCommands>(null)
  const loadAttachment = useCallback((path: StoragePath, signal: AbortSignal) => files.readAttachment(path, signal), [files])

  useEffect(() => () => pullAbort.current?.abort(), [])
  const disabled = state.busy
  const isCopy = fileName(state.note.path).endsWith('.conflict.md')
  const choices = [...new Set([state.note.path, ...paths])]
  const labels = {
    idle: 'New note',
    pending: 'Unsaved',
    saving: 'Saving…',
    saved: 'Saved',
    conflict: 'Conflict',
    error: 'Save failed',
  }

  async function addFile(file: File, caption: string) {
    const before = session.snapshot().draft
    const added = await session.mutate(async (note, source) => ({
      note: await files.addAttachment(note, source, selection.date, preferences.timeZone, file, caption),
      result: true,
    }))
    if (!added && session.snapshot().draft === before) throw new Error('Resolve the note’s save error before attaching this file.')
    setAttach(undefined)
    if (added) onMediaChange()
    setNotice(added ? 'Attachment saved. Click the link to view it.' : '')
  }

  async function removeAttachment(path: StoragePath, expected: Revision) {
    const removed = await session.mutate(async (note, source) => {
      const result = await files.removeAttachment(note, source, path, expected)
      return { note: result.note, result }
    })
    if (!removed) throw new Error('Resolve the note’s save error before removing this file.')
    setLightbox(undefined)
    onMediaChange()
    setNotice(removed.cleanupError ? 'Link removed. The remote file was kept. ' + removed.cleanupError :
      removed.shared ? 'Link removed. Another note still uses the original file.' : 'Attachment removed.')
  }

  async function pullUnfinished() {
    if (disabled || pulling || state.status === 'conflict') return
    pullAbort.current?.abort()
    const controller = new AbortController()
    pullAbort.current = controller
    setPulling(true)
    setNotice('')
    try {
      const prior = await files.findMostRecentPriorNote(selection.workspace, selection.date, preferences, controller.signal)
      if (controller.signal.aborted) return
      if (!prior) {
        setNotice('No prior unfinished tasks found.')
        return
      }
      const { source, added } = appendUnfinishedTasks(session.snapshot().draft, prior.source)
      if (added.length === 0) {
        setNotice('No prior unfinished tasks found.')
        return
      }
      setMode('write')
      session.edit(source, true)
      const priorLabel = fileName(prior.path).replace(/(?:_\d+\.conflict|\.conflict)?\.md$/u, '')
      setNotice(`Pulled ${added.length} unfinished ${added.length === 1 ? 'task' : 'tasks'} from ${priorLabel}.`)
    } catch (error) {
      if (!controller.signal.aborted) setNotice(messageFor(error))
    } finally {
      if (!controller.signal.aborted) setPulling(false)
    }
  }

  return <>
    <section className="writing-surface" aria-label="Daily note">
      <div className="note-bar">
        <div className="view-toggle" role="group" aria-label="Note view">
          <button type="button" aria-pressed={mode === 'write'} onClick={() => setMode('write')}>Write</button>
          <button type="button" aria-pressed={mode === 'read'} onClick={() => setMode('read')}>Read</button>
        </div>
        <span className={'save-status' + (state.error ? ' status-error' : '')} role="status">
          <span className="save-dot" aria-hidden="true" /><span className="save-label">{labels[state.status]}</span>
        </span>
        <div className="note-actions">
          {mode === 'write' && <FormattingTools disabled={disabled} onFormat={(command) => editor.current?.format(command)} />}
          {selection.workspace === 'Diary' && <button type="button" className="entry-button" aria-label="New Entry"
            disabled={disabled} onClick={() => {
              const time = timeAt(preferences.timeZone)
              const entry = insertEntry(session.snapshot().draft, time.hhmm + ' ' + time.zone)
              setMode('write')
              session.edit(entry.source, true)
              setCursor({ position: entry.cursor })
            }}><Icon name="plus" /> Entry</button>}
          {selection.workspace === 'Progress' && <button type="button" className="pull-button"
            disabled={disabled || pulling || state.status === 'conflict'}
            onClick={() => void pullUnfinished()}>{pulling ? 'Pulling…' : 'Pull unfinished'}</button>}
          <button type="button" className="icon-button attach-button" aria-label="Attach file or photo" title="Attach file or photo"
            disabled={disabled} onClick={() => setAttach({})}><Icon name="attach" /></button>
        </div>
      </div>
      {choices.length > 1 && <div className="file-picker">
        <label>Note file
          <select value={state.note.path} onChange={(event) => {
            const path = choices.find((choice) => choice === event.target.value)
            if (path) chooseFile(path)
          }} disabled={disabled}>
            {choices.map((choice) => <option key={choice} value={choice}>{choice.split('/').slice(-2).join('/')}</option>)}
          </select>
        </label>
      </div>}
      {state.error && <div className="save-error" role="alert">
        <p>{state.error}</p>
        <div className="button-row">
          {state.status === 'conflict' ? <>
            <button className="button" disabled={disabled} onClick={() => {
              if (window.confirm('Replace this draft with the currently saved note?')) void session.resolve('reload', selection.date)
            }}>{remote ? 'Reload Remote' : 'Reload Saved'}</button>
            <button className="button danger" disabled={disabled} onClick={() => {
              if (window.confirm('Overwrite the currently saved note with this draft?')) void session.resolve('force', selection.date)
            }}>Force Overwrite</button>
            <button className="button" disabled={disabled} onClick={() => {
              void session.resolve('copy', selection.date).then((copy) => { if (copy) onCopy(copy) })
            }}>Save as Conflict Copy</button>
          </> : <button className="button" disabled={disabled} onClick={() => void session.flush()}>Retry save</button>}
        </div>
      </div>}
      {notice && <p className="note-notice" role="status">{notice}</p>}
      <Suspense fallback={<p className="editor-loading" role="status">Opening editor…</p>}>
        <MarkdownEditor ref={editor} value={state.draft} onChange={(value, immediate) => session.edit(value, immediate)}
          notePath={state.note.path} onAttachment={(path) => { setNotice(''); setLightbox(path) }} onTag={onTag}
          disabled={disabled} hidden={mode !== 'write'} cursor={cursor} onAttachFile={(file) => setAttach({ file })} />
        {mode === 'read' && <MarkdownPreview source={state.draft} path={state.note.path} disabled={disabled}
          onAttachment={(path) => { setNotice(''); setLightbox(path) }} onTag={onTag}
          onToggle={(rendered, offset, checked) => {
            if (session.snapshot().draft === rendered) session.edit(toggleTask(rendered, offset, checked), true)
          }} />}
      </Suspense>
    </section>
    <footer className="note-footer">
      <code>{state.note.path}</code>
      {isCopy && state.note.exists && <button className="button danger" disabled={disabled || session.unsaved}
        onClick={() => {
          if (window.confirm('Delete this conflict copy?')) {
            void session.deleteCopy().then((path) => { if (path) onDelete(path) })
          }
        }}>Delete conflict copy</button>}
    </footer>
    {attach && <AttachDialog initialFile={attach.file} onClose={() => setAttach(undefined)} onAttach={addFile} />}
    {lightbox && <Suspense fallback={<p className="note-notice" role="status">Opening attachment…</p>}>
      <Lightbox key={lightbox} path={lightbox} load={loadAttachment} onClose={() => setLightbox(undefined)}
        onRemove={(revision) => removeAttachment(lightbox, revision)} />
    </Suspense>}
  </>
}

export function App() {
  const [preferences, setPreferences] = useState(readPreferences)
  const { theme, changeTheme } = useTheme()
  const [today, setToday] = useState(() => dateAt(preferences.timeZone))
  const [selection, setSelection] = useState<Selection>(() => ({
    workspace: 'Diary', date: dateAt(preferences.timeZone),
  }))
  const [open, setOpen] = useState<OpenNote>()
  const [loadError, setLoadError] = useState('')
  const [refresh, setRefresh] = useState(0)
  const [monthCacheVersion, setMonthCacheVersion] = useState(0)
  const [settings, setSettings] = useState(false)
  const [searchOpen, setSearchOpen] = useState(false)
  const [searchTag, setSearchTag] = useState<string>()
  const [mediaLightbox, setMediaLightbox] = useState<MediaEntry>()
  const [initialMode, setInitialMode] = useState<StorageMode>()
  const [updateError, setUpdateError] = useState('')
  const [connection, setConnection] = useState<WebDAVConnection>()
  const [drive, setDrive] = useState<DriveConnection>()
  const [reconnecting, setReconnecting] = useState(false)
  const [driveError, setDriveError] = useState('')
  const [files, setFiles] = useState(localFiles)
  const loadMonthDates = useCallback((month: string, signal: AbortSignal) =>
    files.listMonthDates(selection.workspace, month, signal), [files, selection.workspace])
  const loadMonthAttachments = useCallback((month: string, signal: AbortSignal) =>
    files.listMonthAttachments(selection.workspace, month, signal), [files, selection.workspace])
  const loadAttachment = useCallback((path: StoragePath, signal: AbortSignal) =>
    files.readAttachment(path, signal), [files])
  const openTagSearch = useCallback((tag: string) => {
    setSettings(false)
    setMediaLightbox(undefined)
    setSearchTag(tag)
    setSearchOpen(true)
  }, [])
  const [storageReady, setStorageReady] = useState(false)
  const [onboarding, setOnboarding] = useState<'choose' | 'reconnect'>()
  const [ingressSignIn, setIngressSignIn] = useState(false)
  const [accountWebDAV, setAccountWebDAV] = useState<AccountWebDAV>()
  const sessions = useRef(new Map<StoragePath, NoteSession>())
  const pwa = usePwa()
  const active = open?.selection === selection ? open : undefined
  const driveStatus = useSyncExternalStore(drive?.auth.subscribe ?? noAuthSubscription, drive?.auth.snapshot ?? disconnected)

  useEffect(() => {
    const controller = new AbortController()
    void (async () => {
      const server = await readServerAccount(controller.signal)
      if (controller.signal.aborted) return
      setIngressSignIn(server?.ingressSignIn === true)
      setAccountWebDAV(server?.accountWebDAV)
      const choice = rememberedStorage()
      const saved = server?.accountWebDAV
      const account = saved && !prefersDeviceWorkspace() ? accountProfile(saved) : undefined
      if (!account && choice === 'gdrive') {
        setOnboarding('reconnect')
        return
      }
      const profile = account ?? (server?.ingressSignIn && choice === 'local' ? undefined :
        await rememberedConnection().catch(() => undefined))
      if (controller.signal.aborted) return
      if (profile) {
        const { WebDAVProvider } = await import('../storage/webdav/provider')
        if (controller.signal.aborted) return
        const provider = new WebDAVProvider(profile)
        setConnection({ profile, provider, remember: !account })
        setFiles(new WorkspaceFiles(provider))
      } else if (!choice) {
        const roots = await local.list(null).catch(() => [])
        if (!controller.signal.aborted && roots.length === 0) setOnboarding('choose')
      }
    })().catch((error) => { if (!controller.signal.aborted) setLoadError(messageFor(error)) })
      .finally(() => { if (!controller.signal.aborted) setStorageReady(true) })
    return () => controller.abort()
  }, [])

  useEffect(() => {
    const updateToday = () => setToday(dateAt(preferences.timeZone))
    updateToday()
    const timer = window.setInterval(updateToday, 60_000)
    document.addEventListener('visibilitychange', updateToday)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', updateToday)
    }
  }, [preferences.timeZone])

  useEffect(() => {
    if (!storageReady || onboarding) return
    const controller = new AbortController()
    setLoadError('')
    void files.openDay(selection.workspace, selection.date, preferences, selection.path, controller.signal)
      .then(({ note, paths }) => {
        if (controller.signal.aborted) return
        const previous = sessions.current.get(note.path)
        const sessionTemplate = note.exists ? noteTemplate(selection.workspace, selection.date, preferences.locale) : note.source
        const session = previous?.unsaved || previous?.snapshot().status === 'conflict'
          ? previous
          : new NoteSession(note, files, sessionTemplate)
        sessions.current.set(note.path, session)
        setOpen({ selection, paths, session })
      }).catch((error: unknown) => {
        if (!controller.signal.aborted) setLoadError(messageFor(error))
      })
    return () => controller.abort()
  }, [selection, preferences, refresh, files, storageReady, onboarding])

  useEffect(() => {
    if (!storageReady || onboarding || !active) return
    const session = active.session
    const controller = new AbortController()
    const check = () => {
      if (document.visibilityState !== 'visible') return
      if (drive && driveStatus !== 'connected') return
      void session.revalidate({ signal: controller.signal, online: pwa.online }).then((result) => {
        if (controller.signal.aborted) return
        if (result === 'created' || result === 'deleted') {
          setMonthCacheVersion((count) => count + 1)
        }
      })
    }
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') check()
    }
    document.addEventListener('visibilitychange', onVisibilityChange)
    window.addEventListener('focus', check)
    return () => {
      controller.abort()
      session.abortRevalidate()
      document.removeEventListener('visibilitychange', onVisibilityChange)
      window.removeEventListener('focus', check)
    }
  }, [storageReady, onboarding, active, drive, driveStatus, pwa.online])

  useEffect(() => {
    function protectDraft(event: BeforeUnloadEvent) {
      if ([...sessions.current.values()].some((session) => session.unsaved)) event.preventDefault()
    }
    function flushOnHide() {
      if (document.visibilityState === 'hidden') {
        for (const session of sessions.current.values()) void session.flush()
      }
    }
    window.addEventListener('beforeunload', protectDraft)
    document.addEventListener('visibilitychange', flushOnHide)
    void local.cleanExpiredStages().catch(() => undefined)
    return () => {
      window.removeEventListener('beforeunload', protectDraft)
      document.removeEventListener('visibilitychange', flushOnHide)
    }
  }, [])

  useEffect(() => {
    if (onboarding) return
    function onKeyDown(event: KeyboardEvent) {
      if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        setSettings(false)
        setSearchTag(undefined)
        setSearchOpen(true)
      }
    }
    window.addEventListener('keydown', onKeyDown, { capture: true })
    return () => window.removeEventListener('keydown', onKeyDown, { capture: true })
  }, [onboarding])

  const searchDrafts = useMemo(() => {
    const drafts = new Map<StoragePath, { date: string; source: string }>()
    if (!searchOpen) return drafts
    for (const [path, session] of sessions.current) {
      const snapshot = session.snapshot()
      const match = /^(\d{4}-\d{2}-\d{2})/u.exec(fileName(path))
      if (match?.[1] && (snapshot.note.exists || snapshot.draft !== snapshot.note.source)) {
        drafts.set(path, { date: match[1], source: snapshot.draft })
      }
    }
    return drafts
  }, [searchOpen, selection.workspace, preferences.locale])

  function navigate(next: Selection) {
    if (!isDate(next.date)) return
    const session = active?.session
    if (session?.snapshot().busy) return
    if (session) {
      const path = session.snapshot().note.path
      void session.flush().then((saved) => {
        if (saved && !session.unsaved && sessions.current.get(path) === session) sessions.current.delete(path)
      })
    }
    setSelection(next)
  }

  function changePreferences(value: Preferences) {
    try { localStorage.setItem('chrona:preferences', JSON.stringify(value)) } catch { /* Apply it for this session. */ }
    void active?.session.flush()
    if (selection.date === today && value.timeZone !== preferences.timeZone) {
      navigate({ ...selection, date: dateAt(value.timeZone), path: undefined })
    }
    setPreferences(value)
  }

  async function flushDrafts() {
    const pending = [...sessions.current.values()]
    await Promise.all(pending.map((session) => session.flush()))
    return pending.every((session) => !session.unsaved)
  }

  async function flushBeforeSwitch() {
    if (!await flushDrafts()) {
      throw new Error('Resolve unsaved notes before switching storage.')
    }
  }

  function switchFiles(next: WorkspaceFiles, choice: StorageMode) {
    sessions.current.clear()
    setOpen(undefined)
    setSelection((current) => ({ ...current, path: undefined }))
    setFiles(next)
    setOnboarding(undefined)
    saveStorageChoice(choice)
  }

  async function changeStorage(next?: WebDAVConnection, saveForAccount = false) {
    await flushBeforeSwitch()
    if (saveForAccount && next && !next.profile.useAccount) {
      const { WebDAVProvider } = await import('../storage/webdav/provider')
      const previous = connection?.remember ? connection.profile : undefined
      if (previous) await rememberConnection()
      const saved = await saveAccountWebDAV(next.profile).catch(async (error: unknown) => {
        if (previous) await rememberConnection(previous).catch(() => undefined)
        throw error
      })
      const profile = accountProfile(saved)
      next = { profile, provider: new WebDAVProvider(profile), remember: false }
      setAccountWebDAV(saved)
    } else if (next?.remember || connection?.remember) {
      await rememberConnection(next?.remember ? next.profile : undefined)
    }
    if (ingressSignIn) preferDeviceWorkspace(!!accountWebDAV && !next?.profile.useAccount)
    activateWebDAV(next)
  }

  function activateWebDAV(next?: WebDAVConnection) {
    drive?.auth.signOut()
    setDrive(undefined)
    setDriveError('')
    setConnection(next)
    switchFiles(next ? new WorkspaceFiles(next.provider) : localFiles, next ? 'webdav' : 'local')
  }

  async function useSavedWebDAV(saved: AccountWebDAV) {
    const { WebDAVProvider } = await import('../storage/webdav/provider')
    const profile = accountProfile(saved)
    await changeStorage({ profile, provider: new WebDAVProvider(profile), remember: false })
  }

  async function clearSavedWebDAV() {
    const activeAccount = connection?.profile.useAccount
    if (activeAccount) await flushBeforeSwitch()
    await clearAccountWebDAV()
    setAccountWebDAV(undefined)
    preferDeviceWorkspace(false)
    if (activeAccount) activateWebDAV()
  }

  async function forgetConnection() {
    await rememberConnection()
    setConnection((current) => current && { ...current, remember: false })
  }

  async function reconnectDrive(current: DriveConnection) {
    setDriveError('')
    await current.auth.signIn(async (token) => {
      await openDriveRoot(new DriveApi(() => token), current.preferences.rootName, current.provider.rootId)
    })
    await Promise.all([...sessions.current.values()].map((session) => session.flush()))
    if (!active || loadError) setRefresh((count) => count + 1)
  }

  async function connectDrive(preferences: DrivePreferences, clientId: string) {
    if (drive && drive.preferences.rootName === preferences.rootName && drive.auth.clientId === clientId) {
      await reconnectDrive(drive)
      saveDrivePreferences(preferences)
      setDrive({ ...drive, preferences })
      return
    }
    const auth = new DriveAuth(clientId)
    let rootId = ''
    try {
      await auth.signIn(async (token) => {
        await flushBeforeSwitch()
        rootId = await openDriveRoot(new DriveApi(() => token), preferences.rootName)
      })
      if (connection?.remember) await rememberConnection()
      const provider = new GDriveProvider(rootId, new DriveApi(auth.token, auth.expire))
      drive?.auth.signOut()
      setConnection(undefined)
      setDrive({ preferences, provider, auth })
      setDriveError('')
      saveDrivePreferences(preferences)
      if (accountWebDAV) preferDeviceWorkspace(true)
      switchFiles(new WorkspaceFiles(provider), 'gdrive')
    } catch (error) {
      auth.signOut()
      throw error
    }
  }

  function openSettings(mode?: StorageMode) {
    void active?.session.flush()
    setInitialMode(mode)
    setSettings(true)
  }

  async function signOutOfChrona() {
    if (!await flushDrafts()) throw new Error('Resolve unsaved notes before signing out.')
    const response = await fetch(new URL('logout', document.baseURI), { method: 'POST', redirect: 'error' })
    if (!response.ok) throw new Error('Could not sign out of Chrona.')
    window.location.replace(new URL('login', document.baseURI))
  }

  return <div className={onboarding ? 'app-shell app-shell--onboarding' : 'app-shell'}>
    <header className="masthead">
      <div className="brand">Chrona</div>
      <nav className="workspace-nav" aria-label="Workspaces" hidden={!!onboarding}>
        {(['Diary', 'Progress'] as const).map((workspace) => <button key={workspace} type="button"
          aria-label={workspace === 'Diary' ? 'Diary' : 'Progress Notes'}
          aria-pressed={selection.workspace === workspace} onClick={() => {
            if (selection.workspace !== workspace) navigate({ workspace, date: selection.date })
          }}>
          {workspace}
        </button>)}
      </nav>
      <div className="masthead-actions">
        {!onboarding && <button type="button" className="icon-button search-button" aria-label="Search notes"
          title="Search notes (Ctrl+K)" onClick={() => { setSearchTag(undefined); setSearchOpen(true) }}><Icon name="search" /></button>}
        <button type="button" className="icon-button settings-button" aria-label="Settings" title="Settings"
          onClick={() => openSettings()}><Icon name="settings" /><span>Settings</span></button>
      </div>
    </header>
    <main className="main-content">
      {onboarding ? <StorageOnboarding reconnect={onboarding === 'reconnect'} choose={(mode) => {
        if (mode === 'local') {
          saveStorageChoice('local')
          setOnboarding(undefined)
        } else openSettings(mode)
      }} /> : <>
      <DateHeader date={selection.date} today={today} locale={preferences.locale} workspace={selection.workspace}
        loadMonthDates={loadMonthDates} loadMonthAttachments={loadMonthAttachments} loadAttachment={loadAttachment}
        cacheVersion={refresh + monthCacheVersion}
        onDate={(date) => navigate({ ...selection, date, path: undefined })}
        onToday={() => navigate({ ...selection, date: dateAt(preferences.timeZone), path: undefined })}
        onOpenMedia={(entry) => setMediaLightbox(entry)} />
      {pwa.updateReady && <div className="update-bar" role="status">
        <span>{updateError || 'An app update is ready.'}</span>
        <button className="button" onClick={async () => {
          if (!await flushDrafts()) {
            setUpdateError('Resolve unsaved notes before updating.')
            return
          }
          await pwa.update()
        }}>Update app</button>
      </div>}
      {drive && driveStatus !== 'connected' && <div className="update-bar drive-notice" role="status">
        <span>{driveError || (driveStatus === 'expired' ? 'Your Google Drive session expired.' : 'Google Drive is signed out.')}</span>
        <button className="button" disabled={reconnecting} onClick={async () => {
          setReconnecting(true)
          try { await reconnectDrive(drive) } catch (error) { setDriveError(messageFor(error)) }
          finally { setReconnecting(false) }
        }}>{reconnecting ? 'Signing in…' : 'Sign in again'}</button>
      </div>}
      {loadError ? <div className="save-error" role="alert"><p>{loadError}</p>
        <button className="button" onClick={() => setRefresh((count) => count + 1)}>Retry opening note</button>
      </div> : active ? <NoteScreen key={active.session.snapshot().note.path} selection={selection}
        session={active.session} paths={active.paths} preferences={preferences} files={files} remote={!!connection || !!drive}
        chooseFile={(path) => navigate({ ...selection, path })}
        onCopy={(note) => {
          sessions.current.delete(active.session.snapshot().note.path)
          setSelection({ ...selection, path: note.path })
        }}
        onDelete={(path) => {
          sessions.current.delete(path)
          setSelection({ ...selection, path: undefined })
        }}
        onTag={openTagSearch}
        onMediaChange={() => setMonthCacheVersion((count) => count + 1)} /> : <p className="muted" role="status">Opening note…</p>}
      </>}
    </main>
    {settings && <Suspense fallback={<p className="note-notice" role="status">Opening settings…</p>}>
      <Settings onClose={() => setSettings(false)} preferences={preferences} onPreferences={changePreferences}
        theme={theme} onTheme={changeTheme} online={pwa.online} local={local} files={files}
        onTemplateChange={() => {
          for (const [path, session] of sessions.current) {
            if (!session.snapshot().note.exists && !session.unsaved) sessions.current.delete(path)
          }
          if (active && !active.session.snapshot().note.exists && !active.session.unsaved) {
            setRefresh((count) => count + 1)
          }
        }}
        connection={connection} onConnect={changeStorage} onForget={forgetConnection}
        accountWebDAV={accountWebDAV} onUseSavedWebDAV={useSavedWebDAV} onClearSavedWebDAV={clearSavedWebDAV}
        initialMode={initialMode} drivePreferences={drive?.preferences} driveStatus={driveStatus}
        onDriveSignIn={connectDrive} onDriveSignOut={() => {
          drive?.auth.signOut()
          setDriveError('')
        }}
        onRestore={() => {
          localFiles.invalidateMonthCache()
          if (!connection && !drive) setRefresh((count) => count + 1)
        }} requestInstall={pwa.requestInstall}
        onChronaSignOut={ingressSignIn ? signOutOfChrona : undefined} />
    </Suspense>}
    {mediaLightbox && <Suspense fallback={<p className="note-notice" role="status">Opening attachment…</p>}>
      <Lightbox
        key={mediaLightbox.path}
        path={mediaLightbox.path}
        load={loadAttachment}
        onClose={() => setMediaLightbox(undefined)}
        onOpenNote={mediaLightbox.date ? () => {
          const targetDate = mediaLightbox.date!
          setMediaLightbox(undefined)
          navigate({ workspace: selection.workspace, date: targetDate, path: undefined })
        } : undefined}
      />
    </Suspense>}
    {searchOpen && !onboarding && <SearchDialog
      workspace={selection.workspace}
      month={selection.date.slice(0, 7)}
      locale={preferences.locale}
      files={files}
      drafts={searchDrafts}
      initialTag={searchTag}
      onSelect={(hit) => {
        setSearchOpen(false)
        setSearchTag(undefined)
        navigate({ workspace: selection.workspace, date: hit.date, path: hit.path })
      }}
      onClose={() => {
        setSearchOpen(false)
        setSearchTag(undefined)
      }}
    />}
  </div>
}
