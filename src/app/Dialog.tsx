import { useLayoutEffect, useRef } from 'react'
import type { ReactNode } from 'react'

export function Dialog({ title, onClose, children, busy = false, wide = false }: {
  title: string
  onClose(): void
  children: ReactNode
  busy?: boolean
  wide?: boolean
}) {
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
  return <dialog ref={dialog} className={wide ? 'dialog dialog-wide' : 'dialog'} aria-label={title}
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
