import { useEffect, useId, useRef, useState } from 'react'
import { Dialog } from '../app/Dialog'
import { Icon } from '../app/icons'
import { fileName, messageFor } from '../storage/provider'
import type { StoragePath } from '../storage/provider'
import { dateObject } from '../workspace/dates'
import type { Locale, Workspace } from '../workspace/dates'
import { normalizeTag } from '../workspace/markdown'
import type { NoteSearchHit, TagCount, WorkspaceFiles } from '../workspace/workspace'

function formatResultDate(date: string, locale: Locale) {
  const parsed = dateObject(date)
  const dayMonthYear = new Intl.DateTimeFormat(locale, {
    day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC',
  }).format(parsed)
  const weekday = new Intl.DateTimeFormat(locale, { weekday: 'long', timeZone: 'UTC' }).format(parsed)
  return `${dayMonthYear} · ${weekday}`
}

export function SearchDialog({
  workspace,
  month,
  locale,
  files,
  drafts,
  initialTag,
  onSelect,
  onClose,
}: {
  workspace: Workspace
  month: string
  locale: Locale
  files: WorkspaceFiles
  drafts: ReadonlyMap<StoragePath, { date: string; source: string }>
  initialTag?: string
  onSelect(hit: NoteSearchHit): void
  onClose(): void
}) {
  const [query, setQuery] = useState('')
  const [selectedTag, setSelectedTag] = useState<string | null>(() => (initialTag ? normalizeTag(initialTag) : null))
  const [scope, setScope] = useState<'month' | 'all'>('month')
  const [discoveredTags, setDiscoveredTags] = useState<TagCount[]>([])
  const [hits, setHits] = useState<NoteSearchHit[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [activeIndex, setActiveIndex] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([])
  const listboxId = useId()

  useEffect(() => {
    inputRef.current?.focus()
  }, [])

  useEffect(() => {
    optionRefs.current[activeIndex]?.scrollIntoView({ block: 'nearest' })
  }, [activeIndex])

  useEffect(() => {
    const controller = new AbortController()
    void files.discoverTags({
      workspace,
      scope,
      month,
      drafts,
      concurrency: 4,
      signal: controller.signal,
    }).then((found) => {
      if (!controller.signal.aborted) setDiscoveredTags(found)
    }).catch(() => {
      if (!controller.signal.aborted) setDiscoveredTags([])
    })
    return () => controller.abort()
  }, [scope, workspace, month, files, drafts])

  useEffect(() => {
    const trimmed = query.trim()
    if (!trimmed && !selectedTag) {
      setHits([])
      setLoading(false)
      setError('')
      setActiveIndex(0)
      return
    }

    const controller = new AbortController()
    setLoading(true)
    setError('')

    const delay = trimmed ? 120 : 0
    const timer = window.setTimeout(() => {
      void files.searchNotes({
        workspace,
        query: trimmed,
        tag: selectedTag ?? undefined,
        scope,
        month,
        drafts,
        concurrency: 4,
        signal: controller.signal,
        onProgress(partial) {
          if (!controller.signal.aborted) {
            setHits([...partial])
          }
        },
      }).then((found) => {
        if (!controller.signal.aborted) {
          setHits(found)
          setActiveIndex(0)
        }
      }).catch((cause: unknown) => {
        if (!controller.signal.aborted) {
          setHits([])
          setError(messageFor(cause))
        }
      }).finally(() => {
        if (!controller.signal.aborted) setLoading(false)
      })
    }, delay)

    return () => {
      window.clearTimeout(timer)
      controller.abort()
    }
  }, [query, selectedTag, scope, workspace, month, files, drafts])

  function onKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    if (event.key === 'ArrowDown' && hits.length > 0) {
      event.preventDefault()
      setActiveIndex((current) => (current + 1) % hits.length)
    } else if (event.key === 'ArrowUp' && hits.length > 0) {
      event.preventDefault()
      setActiveIndex((current) => (current - 1 + hits.length) % hits.length)
    } else if (event.key === 'Enter' && event.target === inputRef.current && hits[activeIndex]) {
      event.preventDefault()
      onSelect(hits[activeIndex])
    }
  }

  const trimmedQuery = query.trim()
  const activeDescendant = hits[activeIndex] ? `${listboxId}-option-${activeIndex}` : undefined
  const visibleTags: TagCount[] = selectedTag && !discoveredTags.some((entry) => entry.tag === selectedTag)
    ? [{ tag: selectedTag, count: 0 }, ...discoveredTags]
    : discoveredTags

  return <Dialog title={`Search ${workspace}`} onClose={onClose}>
    <div className="search-dialog" onKeyDown={onKeyDown}>
      <div className="search-input-wrap">
        <Icon name="search" />
        <input
          ref={inputRef}
          type="text"
          className="search-input"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value)
            setActiveIndex(0)
          }}
          placeholder={`Search ${workspace} notes…`}
          aria-label="Search notes"
          aria-controls={hits.length > 0 ? listboxId : undefined}
          aria-activedescendant={activeDescendant}
        />
      </div>

      {visibleTags.length > 0 && <div className="search-tags" role="group" aria-label="Filter by tag">
        {visibleTags.map((entry) => {
          const active = selectedTag === entry.tag
          return <button
            key={entry.tag}
            type="button"
            className="search-tag"
            aria-pressed={active}
            data-tag={entry.tag}
            onClick={() => {
              setSelectedTag((current) => (current === entry.tag ? null : entry.tag))
              setActiveIndex(0)
            }}>
            <span>#{entry.tag}</span>
            {entry.count > 0 && <span className="search-tag-count">{entry.count}</span>}
          </button>
        })}
      </div>}

      <div className="search-toolbar">
        <div className="search-scope" role="group" aria-label="Search scope">
          <button type="button" aria-pressed={scope === 'month'} onClick={() => { setScope('month'); setActiveIndex(0) }}>
            This month
          </button>
          <button type="button" aria-pressed={scope === 'all'} onClick={() => { setScope('all'); setActiveIndex(0) }}>
            All months
          </button>
        </div>
        {loading && <span className="muted search-status" role="status">Searching…</span>}
      </div>

      <div className="search-results-region">
        {error ? <p className="search-empty status-error" role="alert">{error}</p> :
          !trimmedQuery && !selectedTag ? <p className="search-empty">
            {scope === 'month' ? 'Type to search notes in this month.' : 'Type to search notes across all months.'}
          </p> :
          loading && hits.length === 0 ? <p className="search-empty" role="status">Searching notes…</p> :
          hits.length === 0 ? <p className="search-empty">
            {selectedTag
              ? (trimmedQuery
                ? (scope === 'month'
                  ? `No matches for #${selectedTag} and “${trimmedQuery}” in this month.`
                  : `No matches for #${selectedTag} and “${trimmedQuery}”.`)
                : (scope === 'month'
                  ? `No notes tagged #${selectedTag} in this month.`
                  : `No notes tagged #${selectedTag}.`))
              : (scope === 'month' ? 'No matches in this month.' : 'No matching notes found.')}
          </p> :
          <ul id={listboxId} className="search-results" role="listbox" aria-label="Search results">
            {hits.map((hit, index) => <li key={hit.path}>
              <button
                ref={(node) => { optionRefs.current[index] = node }}
                type="button"
                role="option"
                id={`${listboxId}-option-${index}`}
                aria-selected={index === activeIndex}
                className={'search-result' + (index === activeIndex ? ' active' : '')}
                data-date={hit.date}
                onMouseEnter={() => setActiveIndex(index)}
                onClick={() => onSelect(hit)}>
                <div className="search-result-meta">
                  <span className="search-result-date">{formatResultDate(hit.date, locale)}</span>
                  <span className="search-result-iso">
                    {hit.date}{fileName(hit.path).includes('.conflict.') ? ' · Conflict copy' : ''}
                  </span>
                </div>
                <span className="search-result-snippet">
                  {hit.snippet.before}
                  {hit.snippet.match && <mark>{hit.snippet.match}</mark>}
                  {hit.snippet.after}
                </span>
              </button>
            </li>)}
          </ul>}
      </div>

      <p className="search-hints muted" aria-hidden="true">
        <span>↑↓ Navigate</span>
        <span>Enter Open</span>
        <span>Esc Close</span>
      </p>
    </div>
  </Dialog>
}
