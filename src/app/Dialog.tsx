import { useLayoutEffect, useRef } from 'react'
import type { DOMAttributes, ReactNode } from 'react'

export function Dialog({ title, onClose, children, busy = false, wide = false, stickyHeader = false, ...events }: {
  title: string
  onClose(): void
  children: ReactNode
  busy?: boolean
  wide?: boolean
  stickyHeader?: boolean
} & Pick<DOMAttributes<HTMLDialogElement>, 'onPasteCapture' | 'onDragOverCapture' | 'onDropCapture'>) {
  const dialog = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const node = dialog.current
    const previous = document.activeElement
    node?.showModal()
    return () => {
      node?.close()
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus()
    }
  }, [])
  return <dialog {...events} ref={dialog} className={'dialog' + (wide ? ' dialog-wide' : '') + (stickyHeader ? ' dialog-sticky' : '')} aria-label={title}
    onCancel={(event) => { event.preventDefault(); if (!busy) onClose() }}
    onClick={(event) => { if (event.target === dialog.current && !busy) onClose() }}>
    <div className="dialog-body">
      <header className="dialog-header">
        <h2>{title}</h2>
        <button aria-label="Close" className="icon-button" disabled={busy} onClick={onClose}>×</button>
      </header>
      {children}
    </div>
  </dialog>
}
