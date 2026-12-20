import { useEffect, useMemo, useRef, useState } from 'react'
import { StorageError } from '../storage/provider'
import type { FileSnapshot, StoragePath } from '../storage/provider'
import { attachmentExtension, attachmentMimeType } from '../workspace/attachments'
import { dateObject } from '../workspace/dates'
import type { Locale } from '../workspace/dates'
import type { MediaEntry } from '../workspace/workspace'

export const MEDIA_THUMBNAIL_CONCURRENCY = 3
export const MEDIA_OBSERVER_ROOT_MARGIN = '120px'
const THUMBNAIL_RETRY_DELAY_MS = 400

export interface ThumbnailQueue {
  schedule<T>(task: (signal: AbortSignal) => Promise<T>, signal: AbortSignal): Promise<T>
}

export function createThumbnailQueue(limit = MEDIA_THUMBNAIL_CONCURRENCY): ThumbnailQueue {
  const maxConcurrent = Math.max(1, limit)
  let active = 0
  const pending: Array<() => void> = []

  function drain() {
    while (active < maxConcurrent && pending.length > 0) {
      const next = pending.shift()!
      next()
    }
  }

  return {
    schedule<T>(task: (signal: AbortSignal) => Promise<T>, signal: AbortSignal): Promise<T> {
      if (signal.aborted) {
        return Promise.reject(signal.reason ?? new DOMException('Aborted', 'AbortError'))
      }
      return new Promise<T>((resolve, reject) => {
        let started = false
        const onAbort = () => {
          if (started) return
          const index = pending.indexOf(run)
          if (index !== -1) pending.splice(index, 1)
          reject(signal.reason ?? new DOMException('Aborted', 'AbortError'))
        }
        const run = () => {
          if (signal.aborted) {
            onAbort()
            return
          }
          started = true
          signal.removeEventListener('abort', onAbort)
          active += 1
          Promise.resolve()
            .then(() => task(signal))
            .then(resolve, reject)
            .finally(() => {
              active -= 1
              drain()
            })
        }
        signal.addEventListener('abort', onAbort, { once: true })
        pending.push(run)
        drain()
      })
    },
  }
}

export function isRetryableThumbnailError(error: unknown): boolean {
  if (error instanceof DOMException && error.name === 'AbortError') return false
  if (error instanceof StorageError) return error.code === 'offline' || error.code === 'io'
  return true
}

function waitAbortable(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.reject(signal.reason ?? new DOMException('Aborted', 'AbortError'))
  if (ms <= 0) return Promise.resolve()
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      globalThis.clearTimeout(timer)
      reject(signal.reason ?? new DOMException('Aborted', 'AbortError'))
    }
    const timer = globalThis.setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

export async function loadThumbnailWithRetry(
  queue: ThumbnailQueue,
  loadAttachment: (path: StoragePath, signal: AbortSignal) => Promise<FileSnapshot>,
  path: StoragePath,
  signal: AbortSignal,
  retryDelayMs = THUMBNAIL_RETRY_DELAY_MS,
): Promise<FileSnapshot> {
  try {
    return await queue.schedule((activeSignal) => loadAttachment(path, activeSignal), signal)
  } catch (error) {
    if (signal.aborted || !isRetryableThumbnailError(error)) throw error
    await waitAbortable(retryDelayMs, signal)
    return queue.schedule((activeSignal) => loadAttachment(path, activeSignal), signal)
  }
}

function formatShortDate(date: string, locale: Locale) {
  return new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(dateObject(date))
}

function MediaTile({
  entry,
  locale,
  rootRef,
  queue,
  loadAttachment,
  onSelect,
}: {
  entry: MediaEntry
  locale: Locale
  rootRef: React.RefObject<HTMLDivElement | null>
  queue: ThumbnailQueue
  loadAttachment(path: StoragePath, signal: AbortSignal): Promise<FileSnapshot>
  onSelect(entry: MediaEntry): void
}) {
  const buttonRef = useRef<HTMLButtonElement>(null)
  const [visible, setVisible] = useState(() => typeof IntersectionObserver === 'undefined')
  const [thumbUrl, setThumbUrl] = useState('')
  const [failed, setFailed] = useState(false)
  const [retryCount, setRetryCount] = useState(0)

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
      { root: rootRef.current, rootMargin: MEDIA_OBSERVER_ROOT_MARGIN },
    )
    observer.observe(target)
    return () => observer.disconnect()
  }, [entry.isImage, visible, rootRef])

  useEffect(() => {
    if (!entry.isImage || !visible) return
    const controller = new AbortController()
    let objectUrl = ''
    setFailed(false)
    void loadThumbnailWithRetry(queue, loadAttachment, entry.path, controller.signal)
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
  }, [entry.isImage, entry.path, entry.name, visible, queue, loadAttachment, retryCount])

  const extension = (attachmentExtension(entry.name) || 'file').toUpperCase().slice(0, 6)
  const dateLabel = entry.date ? formatShortDate(entry.date, locale) : null
  const label = dateLabel ? `${entry.name}, ${dateLabel}` : entry.name
  const showImage = entry.isImage && thumbUrl && !failed

  return (
    <div className="media-tile-wrap">
      <button
        ref={buttonRef}
        type="button"
        className="media-tile"
        data-path={entry.path}
        data-date={entry.date ?? undefined}
        data-kind={entry.isImage ? 'image' : 'file'}
        data-thumb-state={entry.isImage ? (showImage ? 'loaded' : failed ? 'failed' : 'loading') : 'file'}
        aria-label={label}
        title={label}
        onClick={() => onSelect(entry)}>
        <span className="media-tile-frame">
          {showImage ? (
            <img src={thumbUrl} alt={entry.name} loading="lazy" onError={() => setFailed(true)} />
          ) : (
            <span className="media-tile-badge" aria-hidden="true">{extension}</span>
          )}
        </span>
        {dateLabel && <span className="media-tile-date">{dateLabel}</span>}
      </button>
      {entry.isImage && failed && (
        <button
          type="button"
          className="media-tile-retry"
          aria-label={`Retry thumbnail for ${entry.name}`}
          onClick={() => setRetryCount((count) => count + 1)}>
          Retry
        </button>
      )}
    </div>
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
  const queue = useMemo(() => createThumbnailQueue(MEDIA_THUMBNAIL_CONCURRENCY), [])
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
          queue={queue}
          loadAttachment={loadAttachment}
          onSelect={onSelect}
        />
      ))}
    </div>
  )
}
