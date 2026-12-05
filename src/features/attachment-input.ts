import type { ClipboardEvent, DragEvent } from 'react'

const imageExtensions = new Map([
  ['image/png', '.png'], ['image/jpeg', '.jpg'], ['image/webp', '.webp'], ['image/gif', '.gif'],
])

export function namedAttachment(file: File) {
  let name = file.name.trim()
  const extension = imageExtensions.get(file.type)
  const genericImageName = /^image(?:\.[a-z\d]+)?$/iu.test(name)
  if (extension && (genericImageName || !/\.[a-z\d]{1,16}$/iu.test(name))) {
    name = (genericImageName ? 'image' : name || 'image') + extension
  }
  if (name === file.name && name) return file
  return new File([file], name || 'attachment', { type: file.type, lastModified: file.lastModified })
}

function transferredFile(transfer: DataTransfer | null) {
  if (!transfer) return
  const first = transfer.files[0]
  if (first) return first
  for (const item of Array.from(transfer.items)) {
    if (item.kind !== 'file') continue
    const file = item.getAsFile()
    if (file) return file
  }
}

function hasFiles(transfer: DataTransfer | null) {
  // File bytes are normally inaccessible until the drop event.
  return !!transfer && (transfer.types.includes('Files') || Array.from(transfer.items).some((item) => item.kind === 'file'))
}

export function attachmentTransferHandlers(onFile: (file: File) => void, disabled: boolean) {
  function accept(event: ClipboardEvent<HTMLElement> | DragEvent<HTMLElement>, file?: File) {
    event.preventDefault()
    event.stopPropagation()
    if (file && !disabled) onFile(file)
  }

  return {
    onPasteCapture(event: ClipboardEvent<HTMLElement>) {
      const file = transferredFile(event.clipboardData)
      if (file) accept(event, file)
    },
    onDragOverCapture(event: DragEvent<HTMLElement>) {
      if (!hasFiles(event.dataTransfer)) return
      event.preventDefault()
      event.dataTransfer.dropEffect = disabled ? 'none' : 'copy'
    },
    onDropCapture(event: DragEvent<HTMLElement>) {
      const file = transferredFile(event.dataTransfer)
      if (file || hasFiles(event.dataTransfer)) accept(event, file)
    },
  }
}
