import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Dialog } from '../app/Dialog'
import { messageFor } from '../storage/provider'
import { attachmentTransferHandlers, namedAttachment } from './attachment-input'

export function AttachDialog({ initialFile, onClose, onAttach }: {
  initialFile?: File
  onClose(): void
  onAttach(file: File, caption: string): Promise<void>
}) {
  const [file, setFile] = useState(() => initialFile && namedAttachment(initialFile))
  const [caption, setCaption] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [preview, setPreview] = useState<{ file: File; url: string }>()
  const captionInput = useRef<HTMLInputElement>(null)

  useLayoutEffect(() => {
    if (file && !busy) captionInput.current?.focus()
  }, [file, busy])

  useEffect(() => {
    if (!file?.type.startsWith('image/')) return
    const url = URL.createObjectURL(file)
    setPreview({ file, url })
    return () => URL.revokeObjectURL(url)
  }, [file])

  function selectFile(selected: File) {
    setFile(namedAttachment(selected))
    setError('')
  }

  return <Dialog title="Attach file or photo" onClose={onClose} busy={busy} {...attachmentTransferHandlers(selectFile, busy)}>
    <form className="settings-form" onSubmit={async (event) => {
      event.preventDefault()
      if (!file || busy) return
      setBusy(true)
      setError('')
      try { await onAttach(file, caption) } catch (failure) { setError(messageFor(failure)) } finally { setBusy(false) }
    }}>
      <label className="attachment-picker">
        <input aria-label="File or photo" className="sr-only" type="file" disabled={busy} onChange={(event) => {
          const selected = event.currentTarget.files?.[0]
          if (selected) selectFile(selected)
          event.currentTarget.value = ''
        }} />
        <span className="button">Choose file</span>
        <span className="muted">Paste or drop a file</span>
      </label>
      {file && <div className="attachment-selection">
        {preview && preview.file === file &&
          <img src={preview.url} alt={'Preview of ' + file.name} onError={() => setPreview(undefined)} />}
        <div>
          <strong>{file.name}</strong>
          <div className="muted">{new Intl.NumberFormat().format(file.size)} bytes</div>
        </div>
      </div>}
      <label>Caption <span className="muted">(optional)</span>
        <input ref={captionInput} value={caption} onChange={(event) => setCaption(event.target.value)} disabled={busy} />
      </label>
      {error && <p role="alert" className="status-error">{error}</p>}
      <button className="button primary" disabled={!file || busy}>{busy ? 'Saving attachment…' : 'Attach file'}</button>
    </form>
  </Dialog>
}
