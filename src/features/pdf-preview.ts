import { getDocument, GlobalWorkerOptions } from 'pdfjs-dist/build/pdf.min.mjs'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'

GlobalWorkerOptions.workerSrc = workerUrl

export function renderFirstPage(file: Blob, canvas: HTMLCanvasElement, onDone: (pages: number) => void,
  onError: () => void) {
  let cancelled = false
  let destroy: (() => Promise<void>) | undefined
  let cancelRender: (() => void) | undefined

  async function render() {
    const bytes = new Uint8Array(await file.arrayBuffer())
    if (cancelled) return
    const task = getDocument({ data: bytes, stopAtErrors: true })
    destroy = () => task.destroy()
    const document = await task.promise
    if (cancelled) return
    const page = await document.getPage(1)
    if (cancelled) return
    const original = page.getViewport({ scale: 1 })
    const viewport = page.getViewport({ scale: Math.min(1.6, 1400 / Math.max(original.width, original.height)) })
    canvas.width = Math.ceil(viewport.width)
    canvas.height = Math.ceil(viewport.height)
    const rendering = page.render({ canvas, viewport })
    cancelRender = () => rendering.cancel()
    await rendering.promise
    if (!cancelled) onDone(document.numPages)
  }

  void render().catch(() => { if (!cancelled) onError() })
  return () => {
    cancelled = true
    cancelRender?.()
    void destroy?.().catch(() => undefined)
  }
}
