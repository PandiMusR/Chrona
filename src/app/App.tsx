import { lazy, Suspense, useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { FormattingTools } from '../editor/FormattingTools'
import type { EditorCommands } from '../editor/MarkdownEditor'
import { AttachDialog } from '../features/AttachDialog'
import type { WebDAVConnection } from '../features/StorageSettings'
import { usePwa } from '../pwa/usePwa'
import { LocalProvider } from '../storage/local'
import { fileName, messageFor } from '../storage/provider'
import type { Revision, StoragePath } from '../storage/provider'
import { rememberedConnection, rememberConnection } from '../storage/webdav/credentials'
import { dateAt, defaultPreferences, isDate, noteTemplate, timeAt, validZone } from '../workspace/dates'
import type { Preferences, Workspace } from '../workspace/dates'
import { insertEntry, toggleTask } from '../workspace/markdown'
import { NoteSession } from '../workspace/session'
import { WorkspaceFiles } from '../workspace/workspace'
import type { Note } from '../workspace/workspace'
import { DateHeader } from './DateHeader'
import { Icon } from './icons'
import { useTheme } from './theme'

const MarkdownEditor = lazy(() => import('../editor/MarkdownEditor').then((module) => ({ default: module.MarkdownEditor })))
const MarkdownPreview = lazy(() => import('../editor/MarkdownPreview').then((module) => ({ default: module.MarkdownPreview })))
const Lightbox = lazy(() => import('../features/Lightbox'))
const Settings = lazy(() => import('../features/Settings'))
const local = new LocalProvider()
const localFiles = new WorkspaceFiles(local)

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

function NoteScreen({ selection, session, paths, preferences, files, remote, chooseFile, onCopy, onDelete }: {
  selection: Selection
  session: NoteSession
  paths: readonly StoragePath[]
  preferences: Preferences
  files: WorkspaceFiles
  remote: boolean
  chooseFile(path: StoragePath): void
  onCopy(note: Note): void
  onDelete(path: StoragePath): void
}) {
  const state = useSyncExternalStore(session.subscribe, session.snapshot)
  const [mode, setMode] = useState<'write' | 'preview'>('write')
  const [cursor, setCursor] = useState<{ position: number }>()
  const [attach, setAttach] = useState(false)
  const [lightbox, setLightbox] = useState<StoragePath>()
  const [notice, setNotice] = useState('')
  const editor = useRef<EditorCommands>(null)
  const loadAttachment = useCallback((path: StoragePath, signal: AbortSignal) => files.readAttachment(path, signal), [files])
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
    setAttach(false)
    setNotice(added ? 'Attachment saved. Open it in Preview.' : '')
  }

  async function removeAttachment(path: StoragePath, expected: Revision) {
    const removed = await session.mutate(async (note, source) => {
      const result = await files.removeAttachment(note, source, path, expected)
      return { note: result.note, result }
    })
    if (!removed) throw new Error('Resolve the note’s save error before removing this file.')
    setLightbox(undefined)
    setNotice(removed.cleanupError ? 'Link removed. The remote file was kept. ' + removed.cleanupError :
      removed.shared ? 'Link removed. Another note still uses the original file.' : 'Attachment removed.')
  }

  return <>
    <section className="writing-surface" aria-label="Daily note">
      <div className="note-bar">
        <div className="view-toggle" role="group" aria-label="Note view">
          <button type="button" aria-pressed={mode === 'write'} onClick={() => setMode('write')}>Write</button>
          <button type="button" aria-pressed={mode === 'preview'} onClick={() => setMode('preview')}>Preview</button>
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
          <button type="button" className="icon-button attach-button" aria-label="Attach file or photo" title="Attach file or photo"
            disabled={disabled} onClick={() => setAttach(true)}><Icon name="attach" /></button>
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
        <MarkdownEditor ref={editor} value={state.draft} onChange={(value) => session.edit(value)} disabled={disabled}
          hidden={mode !== 'write'} cursor={cursor} />
        {mode === 'preview' && <MarkdownPreview source={state.draft} path={state.note.path} disabled={disabled}
          onAttachment={(path) => { setNotice(''); setLightbox(path) }}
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
    {attach && <AttachDialog onClose={() => setAttach(false)} onAttach={addFile} />}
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
  const [settings, setSettings] = useState(false)
  const [updateError, setUpdateError] = useState('')
  const [connection, setConnection] = useState<WebDAVConnection>()
  const [files, setFiles] = useState(localFiles)
  const [storageReady, setStorageReady] = useState(false)
  const sessions = useRef(new Map<StoragePath, NoteSession>())
  const pwa = usePwa()
  const active = open?.selection === selection ? open : undefined

  useEffect(() => {
    let cancelled = false
    void rememberedConnection().then(async (profile) => {
      if (!profile || cancelled) return
      const { WebDAVProvider } = await import('../storage/webdav/provider')
      if (cancelled) return
      const provider = new WebDAVProvider(profile)
      setConnection({ profile, provider, remember: true })
      setFiles(new WorkspaceFiles(provider))
    }).catch(() => undefined).finally(() => { if (!cancelled) setStorageReady(true) })
    return () => { cancelled = true }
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
    if (!storageReady) return
    const controller = new AbortController()
    setLoadError('')
    void files.openDay(selection.workspace, selection.date, preferences, selection.path, controller.signal)
      .then(({ note, paths }) => {
        if (controller.signal.aborted) return
        const previous = sessions.current.get(note.path)
        const session = previous?.unsaved || previous?.snapshot().status === 'conflict'
          ? previous
          : new NoteSession(note, files, noteTemplate(selection.workspace, selection.date, preferences.locale))
        sessions.current.set(note.path, session)
        setOpen({ selection, paths, session })
      }).catch((error: unknown) => {
        if (!controller.signal.aborted) setLoadError(messageFor(error))
      })
    return () => controller.abort()
  }, [selection, preferences, refresh, files, storageReady])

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

  async function changeStorage(next?: WebDAVConnection) {
    const pending = [...sessions.current.values()]
    await Promise.all(pending.map((session) => session.flush()))
    if (pending.some((session) => session.unsaved)) {
      throw new Error('Resolve unsaved notes before switching storage.')
    }
    if (next?.remember || connection?.remember) await rememberConnection(next?.remember ? next.profile : undefined)
    sessions.current.clear()
    setOpen(undefined)
    setSelection((current) => ({ ...current, path: undefined }))
    setConnection(next)
    setFiles(next ? new WorkspaceFiles(next.provider) : localFiles)
  }

  async function forgetConnection() {
    await rememberConnection()
    setConnection((current) => current && { ...current, remember: false })
  }

  return <div className="app-shell">
    <header className="masthead">
      <div className="brand">Chrona</div>
      <nav className="workspace-nav" aria-label="Workspaces">
        {(['Diary', 'Progress'] as const).map((workspace) => <button key={workspace} type="button"
          aria-label={workspace === 'Diary' ? 'Diary' : 'Progress Notes'}
          aria-pressed={selection.workspace === workspace} onClick={() => {
            if (selection.workspace !== workspace) navigate({ workspace, date: selection.date })
          }}>
          {workspace}
        </button>)}
      </nav>
      <button type="button" className="icon-button settings-button" aria-label="Settings" title="Settings" onClick={() => {
        void active?.session.flush()
        setSettings(true)
      }}><Icon name="settings" /><span>Settings</span></button>
    </header>
    <main className="main-content">
      <DateHeader date={selection.date} today={today} locale={preferences.locale}
        onDate={(date) => navigate({ ...selection, date, path: undefined })}
        onToday={() => navigate({ ...selection, date: dateAt(preferences.timeZone), path: undefined })} />
      {pwa.updateReady && <div className="update-bar" role="status">
        <span>{updateError || 'An app update is ready.'}</span>
        <button className="button" onClick={async () => {
          await Promise.all([...sessions.current.values()].map((session) => session.flush()))
          if ([...sessions.current.values()].some((session) => session.unsaved)) {
            setUpdateError('Resolve unsaved notes before updating.')
            return
          }
          await pwa.update()
        }}>Update app</button>
      </div>}
      {loadError ? <div className="save-error" role="alert"><p>{loadError}</p>
        <button className="button" onClick={() => setRefresh((count) => count + 1)}>Retry opening note</button>
      </div> : active ? <NoteScreen key={active.session.snapshot().note.path} selection={selection}
        session={active.session} paths={active.paths} preferences={preferences} files={files} remote={!!connection}
        chooseFile={(path) => navigate({ ...selection, path })}
        onCopy={(note) => {
          sessions.current.delete(active.session.snapshot().note.path)
          setSelection({ ...selection, path: note.path })
        }}
        onDelete={(path) => {
          sessions.current.delete(path)
          setSelection({ ...selection, path: undefined })
        }} /> : <p className="muted" role="status">Opening note…</p>}
    </main>
    {settings && <Suspense fallback={<p className="note-notice" role="status">Opening settings…</p>}>
      <Settings onClose={() => setSettings(false)} preferences={preferences} onPreferences={changePreferences}
        theme={theme} onTheme={changeTheme} online={pwa.online} local={local}
        connection={connection} onConnect={changeStorage} onForget={forgetConnection}
        onRestore={() => { if (!connection) setRefresh((count) => count + 1) }} requestInstall={pwa.requestInstall} />
    </Suspense>}
  </div>
}
