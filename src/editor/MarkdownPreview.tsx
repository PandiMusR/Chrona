import { createContext, useContext } from 'react'
import ReactMarkdown from 'react-markdown'
import type { Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { annotateTags, annotateTasks, attachmentPath, normalizeTag } from '../workspace/markdown'
import type { StoragePath } from '../storage/provider'

const TaskOffset = createContext<number | null>(null)
const PreviewActions = createContext<{
  onToggle(offset: number, checked: boolean): void
  disabled: boolean
}>({ onToggle() {}, disabled: true })

function TaskCheckbox({ checked }: { checked: boolean }) {
  const offset = useContext(TaskOffset)
  const { onToggle, disabled } = useContext(PreviewActions)
  return <input type="checkbox" checked={checked} disabled={offset === null || disabled}
    aria-label="Toggle task" onChange={(event) => offset !== null && onToggle(offset, event.target.checked)} />
}

interface Props {
  source: string
  path: StoragePath
  disabled: boolean
  onToggle(source: string, offset: number, checked: boolean): void
  onAttachment(path: StoragePath): void
  onTag?(tag: string): void
}

export function MarkdownPreview({ source, path, disabled, onToggle, onAttachment, onTag }: Props) {
  function linkTo(url: string | undefined, children: React.ReactNode) {
    const stored = url ? attachmentPath(path, url) : null
    if (stored) {
      return <a href={url} onClick={(event) => { event.preventDefault(); onAttachment(stored) }}>{children}</a>
    }
    if (url?.startsWith('./attachments/')) return <span>{children}</span>
    return url ? <a href={url} rel="noreferrer">{children}</a> : <span>{children}</span>
  }

  const components: Components = {
    li({ node, children, ...props }) {
      const raw = node?.properties.dataTaskOffset ?? node?.properties['data-task-offset']
      const offset = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw) : NaN
      return <TaskOffset.Provider value={Number.isInteger(offset) ? offset : null}><li {...props}>{children}</li></TaskOffset.Provider>
    },
    input({ type, checked }) {
      return type === 'checkbox' ? <TaskCheckbox checked={!!checked} /> : null
    },
    button({ node, children, ...props }) {
      const rawTag = node?.properties.dataTag ?? node?.properties['data-tag']
      const tag = typeof rawTag === 'string' ? normalizeTag(rawTag) : null
      if (tag && onTag) {
        return <button {...props} type="button" className="md-tag" data-tag={tag}
          onClick={(event) => { event.preventDefault(); onTag(tag) }}>{children}</button>
      }
      return <button {...props} type="button">{children}</button>
    },
    a({ href, children }) { return linkTo(href, children) },
    img({ src, alt }) { return linkTo(src, alt || 'Open image') },
    table({ children }) { return <div className="table-scroll"><table>{children}</table></div> },
  }
  return <div className="markdown-preview" aria-label="Read note">
    <PreviewActions.Provider value={{ disabled, onToggle: (offset, checked) => onToggle(source, offset, checked) }}>
      <ReactMarkdown skipHtml components={components} remarkPlugins={[remarkGfm, annotateTasks, annotateTags]}>{source}</ReactMarkdown>
    </PreviewActions.Provider>
  </div>
}
