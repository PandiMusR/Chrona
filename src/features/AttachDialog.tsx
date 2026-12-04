import { useState } from 'react'
import { Dialog } from '../app/Dialog'
import { messageFor } from '../storage/provider'

export function AttachDialog({ onClose, onAttach }: { onClose(): void; onAttach(file: File, caption: string): Promise<void> }) {
  const [file, setFile] = useState<File>()
  const [caption, setCaption] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  return <Dialog title="Attach file or photo" onClose={onClose} busy={busy}>
    <form className="settings-form" onSubmit={async (event) => {
      event.preventDefault()
      if (!file || busy) return
      setBusy(true)
      setError('')
      try { await onAttach(file, caption) } catch (failure) { setError(messageFor(failure)) } finally { setBusy(false) }
    }}>
      <label>File or photo<input aria-label="File or photo" type="file" disabled={busy}
        onChange={(event) => setFile(event.target.files?.[0])} required /></label>
      <label>Caption <span className="muted">(optional)</span>
        <input value={caption} onChange={(event) => setCaption(event.target.value)} disabled={busy} />
      </label>
      {error && <p role="alert" className="status-error">{error}</p>}
      <button className="button primary" disabled={!file || busy}>{busy ? 'Saving attachment…' : 'Attach file'}</button>
    </form>
  </Dialog>
}
