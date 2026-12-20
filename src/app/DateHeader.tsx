import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { messageFor } from '../storage/provider'
import type { FileSnapshot, StoragePath } from '../storage/provider'
import { dateObject, monthDays, offsetDate, offsetMonth } from '../workspace/dates'
import type { Locale, Workspace } from '../workspace/dates'
import type { MediaEntry } from '../workspace/workspace'
import { Icon } from './icons'
import { MediaGallery } from './MediaGallery'

function formatFullDate(date: string, locale: Locale) {
  return new Intl.DateTimeFormat(locale, {
    weekday: 'long', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC',
  }).format(dateObject(date))
}

function formatEntryDate(date: string, locale: Locale) {
  const parsed = dateObject(date)
  const dayMonth = new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(parsed)
  const weekday = new Intl.DateTimeFormat(locale, { weekday: 'long', timeZone: 'UTC' }).format(parsed)
  return `${dayMonth} · ${weekday}`
}

export function DateHeader({
  date,
  today,
  locale,
  workspace,
  loadMonthDates,
  loadMonthAttachments,
  loadAttachment,
  cacheVersion = 0,
  onDate,
  onToday,
  onOpenMedia,
}: {
  date: string
  today: string
  locale: Locale
  workspace: Workspace
  loadMonthDates(month: string, signal: AbortSignal): Promise<ReadonlySet<string>>
  loadMonthAttachments(month: string, signal: AbortSignal): Promise<readonly MediaEntry[]>
  loadAttachment(path: StoragePath, signal: AbortSignal): Promise<FileSnapshot>
  cacheVersion?: number
  onDate(date: string): void
  onToday(): void
  onOpenMedia(entry: MediaEntry): void
}) {
  const [open, setOpen] = useState(false)
  const [tab, setTab] = useState<'calendar' | 'entries' | 'media'>('calendar')
  const [viewMonth, setViewMonth] = useState(() => date.slice(0, 7))
  const [monthDates, setMonthDates] = useState<ReadonlySet<string>>(() => new Set())
  const [mediaEntries, setMediaEntries] = useState<readonly MediaEntry[]>([])
  const [loading, setLoading] = useState(false)
  const [mediaLoading, setMediaLoading] = useState(false)
  const [error, setError] = useState('')
  const [mediaError, setMediaError] = useState('')
  const triggerRef = useRef<HTMLButtonElement>(null)
  const popoverRef = useRef<HTMLDivElement>(null)
  const mediaPanelRef = useRef<HTMLDivElement>(null)
  const popoverId = useId()
  const calendarTabId = useId()
  const entriesTabId = useId()
  const mediaTabId = useId()

  const label = formatFullDate(date, locale)
  const previous = offsetDate(date, -1)
  const next = offsetDate(date, 1)
  const previousMonth = offsetMonth(viewMonth, -1)
  const nextMonth = offsetMonth(viewMonth, 1)

  const monthLabel = useMemo(() => new Intl.DateTimeFormat(locale, {
    month: 'long', year: 'numeric', timeZone: 'UTC',
  }).format(dateObject(viewMonth + '-01')), [locale, viewMonth])

  const weekdays = useMemo(() => Array.from({ length: 7 }, (_, index) =>
    new Intl.DateTimeFormat(locale, { weekday: 'short', timeZone: 'UTC' }).format(new Date(Date.UTC(2026, 11, 7 + index, 12)))),
  [locale])

  const { firstWeekday, days } = useMemo(() => monthDays(viewMonth), [viewMonth])
  const entryDates = useMemo(() => [...monthDates].sort((left, right) => right.localeCompare(left)), [monthDates])

  useEffect(() => {
    if (!open) return
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        event.preventDefault()
        setOpen(false)
        triggerRef.current?.focus()
      }
    }
    function onPointerDown(event: PointerEvent) {
      const target = event.target
      if (!(target instanceof Node)) return
      if (popoverRef.current?.contains(target) || triggerRef.current?.contains(target)) return
      setOpen(false)
    }
    document.addEventListener('keydown', onKeyDown)
    document.addEventListener('pointerdown', onPointerDown)
    return () => {
      document.removeEventListener('keydown', onKeyDown)
      document.removeEventListener('pointerdown', onPointerDown)
    }
  }, [open])

  useEffect(() => {
    if (!open || tab === 'media') return
    const controller = new AbortController()
    setLoading(true)
    setError('')
    void loadMonthDates(viewMonth, controller.signal)
      .then((dates) => {
        if (!controller.signal.aborted) setMonthDates(dates)
      })
      .catch((cause: unknown) => {
        if (!controller.signal.aborted) {
          setMonthDates(new Set())
          setError(messageFor(cause))
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false)
      })
    return () => controller.abort()
  }, [open, tab, viewMonth, workspace, loadMonthDates, cacheVersion])

  useEffect(() => {
    if (!open || tab !== 'media') return
    const controller = new AbortController()
    setMediaLoading(true)
    setMediaError('')
    setMediaEntries([])
    void loadMonthAttachments(viewMonth, controller.signal)
      .then((entries) => {
        if (!controller.signal.aborted) setMediaEntries(entries)
      })
      .catch((cause: unknown) => {
        if (!controller.signal.aborted) {
          setMediaEntries([])
          setMediaError(messageFor(cause))
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setMediaLoading(false)
      })
    return () => controller.abort()
  }, [open, tab, viewMonth, workspace, loadMonthAttachments, cacheVersion])

  function selectDate(nextDate: string) {
    setOpen(false)
    onDate(nextDate)
  }

  return <header className="date-header" aria-label="Journal dates">
    <div className="date-navigation">
      <button type="button" className="icon-button date-step" aria-label="Previous day" disabled={previous === date}
        onClick={() => { setOpen(false); onDate(previous) }}><Icon name="chevron-left" /></button>
      <div className="date-picker-anchor">
        <button type="button" ref={triggerRef} className="date-label date-trigger"
          aria-label={`Journal date: ${label}`} aria-expanded={open} aria-haspopup="dialog"
          aria-controls={open ? popoverId : undefined}
          onClick={() => {
            if (open) {
              setOpen(false)
            } else {
              setViewMonth(date.slice(0, 7))
              setTab('calendar')
              setOpen(true)
            }
          }}>{label}</button>
        {open && <div className="date-popover-backdrop">
          <div ref={popoverRef} id={popoverId} className="date-popover" role="dialog" aria-label="Choose journal date">
            <div className="date-popover-tabs" role="tablist" aria-label="Date navigation view">
              <button type="button" id={calendarTabId} role="tab" aria-selected={tab === 'calendar'}
                onClick={() => setTab('calendar')}>Calendar</button>
              <button type="button" id={entriesTabId} role="tab" aria-selected={tab === 'entries'}
                onClick={() => setTab('entries')}>Entries</button>
              <button type="button" id={mediaTabId} role="tab" aria-selected={tab === 'media'}
                onClick={() => setTab('media')}>Media</button>
            </div>
            <div className="date-month-bar">
              <button type="button" className="icon-button date-month-step" aria-label="Previous month"
                disabled={previousMonth === viewMonth} onClick={() => setViewMonth(previousMonth)}>
                <Icon name="chevron-left" />
              </button>
              <span className="date-month-title">{monthLabel}</span>
              <button type="button" className="icon-button date-month-step" aria-label="Next month"
                disabled={nextMonth === viewMonth} onClick={() => setViewMonth(nextMonth)}>
                <Icon name="chevron-right" />
              </button>
              {tab === 'calendar' && <button type="button" className="date-popover-today"
                disabled={date === today && viewMonth === today.slice(0, 7)}
                onClick={() => {
                  if (date !== today) {
                    setOpen(false)
                    onToday()
                  } else {
                    setViewMonth(today.slice(0, 7))
                  }
                }}>Today</button>}
            </div>
            {tab === 'calendar' ? <div className="date-calendar-panel" role="tabpanel" aria-labelledby={calendarTabId}>
              <div className="date-weekdays" aria-hidden="true">
                {weekdays.map((weekday) => <span key={weekday}>{weekday}</span>)}
              </div>
              <div className="date-grid">
                {Array.from({ length: firstWeekday }, (_, index) => <span key={'empty-' + index} className="date-cell-empty" aria-hidden="true" />)}
                {days.map((day) => {
                  const hasEntry = monthDates.has(day)
                  const isActive = day === date
                  const isToday = day === today
                  return <button key={day} type="button"
                    className={'date-cell' + (isActive ? ' active' : '') + (isToday ? ' is-today' : '')}
                    data-date={day} data-has-entry={hasEntry ? 'true' : undefined}
                    aria-label={formatFullDate(day, locale) + (hasEntry ? ', has entry' : '')}
                    aria-current={isActive ? 'date' : undefined}
                    onClick={() => selectDate(day)}>
                    <span className="date-cell-num">{Number(day.slice(8))}</span>
                    <span className={'date-cell-dot' + (hasEntry ? ' visible' : '')} aria-hidden="true" />
                  </button>
                })}
              </div>
            </div> : tab === 'entries' ? <div className="date-entries-panel" role="tabpanel" aria-labelledby={entriesTabId}>
              {error ? <p className="date-entries-empty status-error" role="alert">{error}</p> :
                loading && entryDates.length === 0 ? <p className="date-entries-empty" role="status">Checking entries…</p> :
                entryDates.length === 0 ? <p className="date-entries-empty">No entries in this month.</p> :
                <ul className="date-entries-list">
                  {entryDates.map((entryDate) => <li key={entryDate}>
                    <button type="button" className={'date-entry-item' + (entryDate === date ? ' active' : '')}
                      data-date={entryDate} aria-current={entryDate === date ? 'date' : undefined}
                      onClick={() => selectDate(entryDate)}>
                      <span>{formatEntryDate(entryDate, locale)}</span>
                      {entryDate === today && <span className="date-entry-today">Today</span>}
                    </button>
                  </li>)}
                </ul>}
            </div> : <div ref={mediaPanelRef} className="date-media-panel" role="tabpanel" aria-labelledby={mediaTabId}>
              <MediaGallery
                key={`${workspace}:${viewMonth}`}
                entries={mediaEntries}
                loading={mediaLoading}
                error={mediaError}
                locale={locale}
                panelRef={mediaPanelRef}
                loadAttachment={loadAttachment}
                onSelect={(entry) => {
                  setOpen(false)
                  onOpenMedia(entry)
                }}
              />
            </div>}
          </div>
        </div>}
      </div>
      <button type="button" className="icon-button date-step" aria-label="Next day" disabled={next === date}
        onClick={() => { setOpen(false); onDate(next) }}><Icon name="chevron-right" /></button>
    </div>
    {date !== today && <button type="button" className="today" onClick={() => { setOpen(false); onToday() }}>Today</button>}
  </header>
}
