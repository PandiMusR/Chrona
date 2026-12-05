import { expect, it, vi } from 'vitest'
import type { ClipboardEvent, DragEvent } from 'react'
import { attachmentTransferHandlers, namedAttachment } from '../src/features/attachment-input'

it.each([
  ['image/png', '', 'image.png'],
  ['image/jpeg', 'image.png', 'image.jpg'],
  ['image/webp', 'Screenshot', 'Screenshot.webp'],
  ['image/gif', '', 'image.gif'],
])('names %s clipboard files from their MIME type without altering bytes', async (type, name, expected) => {
  const bytes = new Uint8Array([0, 13, 255, 9])
  const original = new File([bytes], name, { type, lastModified: 42 })
  const file = namedAttachment(original)
  expect(file).toMatchObject({ name: expected, type, lastModified: 42 })
  expect(new Uint8Array(await file.arrayBuffer())).toEqual(bytes)
})

it('preserves an existing filename and gives unnamed non-images a fallback name', () => {
  const file = new File(['notes'], 'notes.txt', { type: 'text/plain' })
  expect(namedAttachment(file)).toBe(file)
  expect(namedAttachment(new File(['binary'], '')).name).toBe('attachment')
})

it('handles clipboard files exposed in items and leaves text-only paste alone', () => {
  const image = new File(['image'], '', { type: 'image/png' })
  const onFile = vi.fn()
  const handlers = attachmentTransferHandlers(onFile, false)
  const event = {
    clipboardData: { files: [], items: [{ kind: 'string' }] }, preventDefault: vi.fn(), stopPropagation: vi.fn(),
  }
  handlers.onPasteCapture(event as unknown as ClipboardEvent<HTMLElement>)
  expect(event.preventDefault).not.toHaveBeenCalled()
  expect(onFile).not.toHaveBeenCalled()
  event.clipboardData.items.push({ kind: 'file', getAsFile: () => image } as DataTransferItem)
  handlers.onPasteCapture(event as unknown as ClipboardEvent<HTMLElement>)
  expect(event.preventDefault).toHaveBeenCalledOnce()
  expect(event.stopPropagation).toHaveBeenCalledOnce()
  expect(onFile).toHaveBeenCalledWith(image)
})

it('accepts file drag-over in protected mode and consumes drops while busy', () => {
  const onFile = vi.fn()
  const handlers = attachmentTransferHandlers(onFile, false)
  const dataTransfer = { types: ['Files'], files: [] as File[], items: [], dropEffect: 'none' }
  const event = { dataTransfer, preventDefault: vi.fn(), stopPropagation: vi.fn() }
  const drop = event as unknown as DragEvent<HTMLElement>
  handlers.onDragOverCapture(drop)
  expect(event.preventDefault).toHaveBeenCalledOnce()
  expect(dataTransfer.dropEffect).toBe('copy')
  const file = new File(['notes'], 'notes.txt')
  dataTransfer.files.push(file)
  attachmentTransferHandlers(onFile, true).onDropCapture(drop)
  expect(event.stopPropagation).toHaveBeenCalledOnce()
  expect(onFile).not.toHaveBeenCalled()
  handlers.onDropCapture(drop)
  expect(onFile).toHaveBeenCalledWith(file)
})
