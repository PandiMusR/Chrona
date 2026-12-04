import { useRef, useState } from 'react'
import type { EditorFormat } from './MarkdownEditor'

const formats = [
  { command: 'heading', label: 'Heading', icon: 'H' },
  { command: 'bold', label: 'Bold', icon: <strong>B</strong> },
  { command: 'italic', label: 'Italic', icon: <em>I</em> },
  { command: 'task', label: 'Checklist item', icon: '☑' },
  { command: 'code', label: 'Code', icon: '‹/›' },
] as const

export function FormattingTools({ disabled, onFormat }: { disabled: boolean; onFormat(format: EditorFormat): void }) {
  const [open, setOpen] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)

  return <div className="format-tools"
    onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false) }}
    onKeyDown={(event) => {
      if (event.key === 'Escape' && open) {
        setOpen(false)
        trigger.current?.focus()
      }
    }}>
    <button type="button" className="format-trigger icon-button" ref={trigger}
      aria-label="Markdown formatting" aria-expanded={open} disabled={disabled}
      onClick={() => setOpen(!open)}>Aa</button>
    <div className={'format-options' + (open ? ' open' : '')} role="group" aria-label="Markdown formatting">
      {formats.map(({ command, label, icon }) =>
        <button type="button" className="format-button icon-button" key={command} aria-label={label} title={label}
          disabled={disabled} onClick={() => { onFormat(command); setOpen(false) }}>{icon}</button>)}
    </div>
  </div>
}
