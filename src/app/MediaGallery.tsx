import { useEffect, useRef, useState } from 'react'
import type { FileSnapshot, StoragePath } from '../storage/provider'
import { attachmentExtension, attachmentMimeType } from '../workspace/attachments'
import { dateObject } from '../workspace/dates'
import type { Locale } from '../workspace/dates'
import type { MediaEntry } from '../workspace/workspace'

function formatShortDate(date: string, locale: Locale) {
  return new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(dateObject(date))
}

function MediaTile({
  entry,
  locale,
  rootRef,
  loadAttachment,
  onSelect,
}: {
  entry: MediaEntry
  locale: Locale
  rootRef: React.RefObject<HTMLDivElement | null>
  loadAttachment(path: StoragePath, signal: AbortSignal): Promise<FileSnapshot>
  onSelect(entry: MediaEntry): void
}) {
  const buttonRef = useRef<HTMLButtonElement>(null)
  const [visible, setVisible] = useState(() => typeof IntersectionObserver === 'undefined')
  const [thumbUrl, setThumbUrl] = useState('')
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    if (!entry.isImage || visible) return
    const target = buttonRef.current
    if (!target || typeof IntersectionObserver === 'undefined') {
      setVisible(true)
      return
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((item) => item.isIntersecting)) {
          setVisible(true)
          observer.disconnect()
        }
      },
      { root: rootRef.current, rootMargin: '48px' },
    )
    observer.observe(target)
    return () => observer.disconnect()
  }, [entry.isImage, visible, rootRef])

  useEffect(() => {
    if (!entry.isImage || !visible) return
    const controller = new AbortController()
    let objectUrl = ''
    setFailed(false)
    void loadAttachment(entry.path, controller.signal)
      .then((snapshot) => {
        if (controller.signal.aborted) return
        const type = attachmentMimeType(entry.name, snapshot.bytes.type)
        if (!type.startsWith('image/')) {
          setFailed(true)
          return
        }
        objectUrl = URL.createObjectURL(snapshot.bytes.slice(0, snapshot.bytes.size, type))
        setThumbUrl(objectUrl)
      })
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true)
      })
    return () => {
      controller.abort()
      setThumbUrl('')
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [entry.isImage, entry.path, entry.name, visible, loadAttachment])

  const extension = (attachmentExtension(entry.name) || 'file').toUpperCase().slice(0, 6)
  const dateLabel = entry.date ? formatShortDate(entry.date, locale) : null
  const label = dateLabel ? `${entry.name}, ${dateLabel}` : entry.name

  return (
    <button
      ref={buttonRef}
      type="button"
      className="media-tile"
      data-path={entry.path}
      data-date={entry.date ?? undefined}
      data-kind={entry.isImage ? 'image' : 'file'}
      aria-label={label}
      title={label}
      onClick={() => onSelect(entry)}>
      <span className="media-tile-frame">
        {entry.isImage && thumbUrl && !failed ? (
          <img src={thumbUrl} alt={entry.name} loading="lazy" onError={() => setFailed(true)} />
        ) : (
          <span className="media-tile-badge" aria-hidden="true">{extension}</span>
        )}
      </span>
      {dateLabel && <span className="media-tile-date">{dateLabel}</span>}
    </button>
  )
}

export function MediaGallery({
  entries,
  loading,
  error,
  locale,
  panelRef,
  loadAttachment,
  onSelect,
}: {
  entries: readonly MediaEntry[]
  loading: boolean
  error: string
  locale: Locale
  panelRef: React.RefObject<HTMLDivElement | null>
  loadAttachment(path: StoragePath, signal: AbortSignal): Promise<FileSnapshot>
  onSelect(entry: MediaEntry): void
}) {
  if (error) return <p className="date-entries-empty status-error" role="alert">{error}</p>
  if (loading && entries.length === 0) return <p className="date-entries-empty" role="status">Checking media…</p>
  if (entries.length === 0) return <p className="date-entries-empty">No media in this month.</p>
  return (
    <div className="media-grid">
      {entries.map((entry) => (
        <MediaTile
          key={entry.path}
          entry={entry}
          locale={locale}
          rootRef={panelRef}
          loadAttachment={loadAttachment}
          onSelect={onSelect}
        />
      ))}
    </div>
  )
}
