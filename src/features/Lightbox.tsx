import { useEffect, useRef, useState } from 'react'
import { Dialog } from '../app/Dialog'
import { fileName, messageFor } from '../storage/provider'
import type { FileSnapshot, Revision, StoragePath } from '../storage/provider'
import { downloadBlob } from './download'

const extensions: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp',
  avif: 'image/avif', bmp: 'image/bmp', ico: 'image/x-icon', heic: 'image/heic',
  mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', m4a: 'audio/mp4',
  mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime',
  pdf: 'application/pdf', txt: 'text/plain', md: 'text/plain', csv: 'text/plain', log: 'text/plain',
}

function previewType(name: string, blob: Blob) {
  const extension = name.split('.').at(-1)?.toLowerCase() ?? ''
  if (Object.values(extensions).includes(blob.type)) return blob.type
  return extensions[extension] ?? ''
}

function PdfPreview({ file }: { file: Blob }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const [pages, setPages] = useState<number>()
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let stopped = false
    let cancel: (() => void) | undefined
    if (file.size > 30 * 1024 ** 2) {
      setFailed(true)
      return
    }
    void import('./pdf-preview').then(({ renderFirstPage }) => {
      if (!stopped && canvas.current) cancel = renderFirstPage(file, canvas.current, setPages, () => setFailed(true))
    }).catch(() => { if (!stopped) setFailed(true) })
    return () => { stopped = true; cancel?.() }
  }, [file])
  if (failed) return <p>PDF preview is unavailable. You can download the original below.</p>
  return <div className="pdf-page">
    {pages === undefined && <p role="status">Loading PDF preview…</p>}
    {pages !== undefined && <p>Page 1 of {pages}</p>}
    <canvas ref={canvas} hidden={pages === undefined} role="img" aria-label="First PDF page" />
  </div>
}

interface Props {
  path: StoragePath
  load(path: StoragePath, signal: AbortSignal): Promise<FileSnapshot>
  onClose(): void
  onRemove(expected: Revision): Promise<void>
}

export default function Lightbox({ path, load, onClose, onRemove }: Props) {
  const [file, setFile] = useState<FileSnapshot>()
  const [url, setUrl] = useState('')
  const [text, setText] = useState('')
  const [error, setError] = useState('')
  const [previewFailed, setPreviewFailed] = useState(false)
  const [zoomed, setZoomed] = useState(false)
  const [busy, setBusy] = useState(false)
  const name = fileName(path)

  useEffect(() => {
    const request = new AbortController()
    let objectUrl = ''
    void load(path, request.signal).then(async (snapshot) => {
      if (request.signal.aborted) return
      const type = previewType(name, snapshot.bytes)
      if (type === 'text/plain' && snapshot.bytes.size <= 512 * 1024) {
        const value = await snapshot.bytes.text()
        if (!request.signal.aborted) setText(value)
      }
      if (request.signal.aborted) return
      objectUrl = URL.createObjectURL(snapshot.bytes.slice(0, snapshot.bytes.size, type))
      setUrl(objectUrl)
      setFile(snapshot)
    }).catch((failure: unknown) => { if (!request.signal.aborted) setError(messageFor(failure)) })
    return () => {
      request.abort()
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [path, load, name])

  const type = file ? previewType(name, file.bytes) : ''
  const isImage = type.startsWith('image/')
  return <Dialog title={name} onClose={onClose} wide busy={busy}>
    {error && <p role="alert" className="status-error">{error}</p>}
    {!file && !error && <p role="status">Loading attachment…</p>}
    {file && <>
      <div className={'attachment-preview' + (zoomed ? ' zoomed' : '')}>
        {previewFailed ? <p>Preview unavailable. You can download the original below.</p> :
          isImage ? <img src={url} alt={name} onError={() => setPreviewFailed(true)} /> :
          type.startsWith('audio/') ? <audio controls src={url} onError={() => setPreviewFailed(true)} /> :
          type.startsWith('video/') ? <video controls playsInline src={url} onError={() => setPreviewFailed(true)} /> :
          type === 'application/pdf' ? <PdfPreview file={file.bytes} /> :
          type === 'text/plain' && file.bytes.size <= 512 * 1024 ? <pre>{text}</pre> :
          <p>This file can be downloaded.</p>}
      </div>
      <div className="dialog-actions">
        <span className="muted">{new Intl.NumberFormat().format(file.bytes.size)} bytes</span>
        {isImage && !previewFailed && <button className="button" onClick={() => setZoomed(!zoomed)}>{zoomed ? 'Fit image' : 'Zoom in'}</button>}
        <button className="button" onClick={() => downloadBlob(file.bytes, name)}>Download original</button>
        {file.revision && <button className="button danger" disabled={busy} onClick={async () => {
          if (!file.revision || !window.confirm('Remove this attachment from the note?')) return
          setBusy(true)
          setError('')
          try { await onRemove(file.revision) } catch (failure) { setError(messageFor(failure)) } finally { setBusy(false) }
        }}>Remove</button>}
      </div>
    </>}
  </Dialog>
}
