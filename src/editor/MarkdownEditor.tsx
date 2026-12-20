import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import { Annotation, Compartment, EditorState } from '@codemirror/state'
import { EditorView, minimalSetup } from 'codemirror'
import { useImperativeHandle, useLayoutEffect, useRef } from 'react'
import type { Ref } from 'react'
import { attachmentTransferHandlers } from '../features/attachment-input'
import type { StoragePath } from '../storage/provider'
import {
  attachmentHandlerFacet,
  attachmentNotePath,
  immediateEdit,
  markdownPresentation,
  tagHandlerFacet,
} from './markdownPresentation'

const externalEdit = Annotation.define<boolean>()
const formats = {
  heading: { before: '## ', lineStart: true },
  bold: { before: '**', after: '**' },
  italic: { before: '*', after: '*' },
  task: { before: '- [ ] ', lineStart: true },
  code: { before: '`', after: '`' },
} satisfies Record<string, { before: string; after?: string; lineStart?: boolean }>

export type EditorFormat = keyof typeof formats

export interface EditorCommands {
  format(command: EditorFormat): void
}

interface Props {
  value: string
  onChange(value: string, immediate?: boolean): void
  onAttachFile(file: File): void
  notePath?: StoragePath
  onAttachment?(path: StoragePath): void
  onTag?(tag: string): void
  disabled: boolean
  hidden: boolean
  cursor: { position: number } | undefined
  ref?: Ref<EditorCommands>
}

export function MarkdownEditor({ value, onChange, onAttachFile, notePath, onAttachment, onTag, disabled, hidden, cursor, ref }: Props) {
  const host = useRef<HTMLDivElement>(null)
  const editor = useRef<EditorView | null>(null)
  const editable = useRef(new Compartment())
  const notePathCompartment = useRef(new Compartment())
  const appliedCursor = useRef<Props['cursor']>(undefined)
  const latest = useRef({ value, onChange, onAttachment, onTag, disabled })
  useLayoutEffect(() => {
    latest.current = { value, onChange, onAttachment, onTag, disabled }
  }, [value, onChange, onAttachment, onTag, disabled])

  useLayoutEffect(() => {
    if (!host.current) return
    const { value, disabled } = latest.current
    const view = new EditorView({
      parent: host.current,
      state: EditorState.create({
        doc: value.replaceAll('\r\n', '\n'),
        extensions: [
          minimalSetup,
          markdown({ base: markdownLanguage }),
          notePathCompartment.current.of(attachmentNotePath.of(notePath)),
          attachmentHandlerFacet.of((path) => latest.current.onAttachment?.(path)),
          tagHandlerFacet.of((tag) => latest.current.onTag?.(tag)),
          markdownPresentation,
          EditorView.lineWrapping,
          editable.current.of(EditorView.editable.of(!disabled)),
          EditorView.contentAttributes.of({ 'aria-label': 'Markdown editor', 'aria-multiline': 'true', spellcheck: 'false' }),
          EditorView.updateListener.of((update) => {
            if (update.docChanged && !update.transactions.some((tr) => tr.annotation(externalEdit))) {
              const edited = update.state.doc.toString()
              const immediate = update.transactions.some((tr) => tr.annotation(immediateEdit))
              latest.current.onChange(latest.current.value.includes('\r\n') ? edited.replaceAll('\n', '\r\n') : edited, immediate)
            }
          }),
        ],
      }),
    })
    editor.current = view
    return () => {
      editor.current = null
      view.destroy()
    }
  }, [])

  useLayoutEffect(() => {
    const view = editor.current
    if (!view) return
    const current = view.state.doc.toString()
    const normalized = value.replaceAll('\r\n', '\n')
    if (normalized !== current) {
      let from = 0
      while (from < Math.min(normalized.length, current.length) && current[from] === normalized[from]) from += 1
      let to = current.length
      let insertEnd = normalized.length
      while (to > from && insertEnd > from && current[to - 1] === normalized[insertEnd - 1]) {
        to -= 1
        insertEnd -= 1
      }
      view.dispatch({ changes: { from, to, insert: normalized.slice(from, insertEnd) }, annotations: externalEdit.of(true) })
    }
  }, [value])

  useLayoutEffect(() => {
    editor.current?.dispatch({ effects: editable.current.reconfigure(EditorView.editable.of(!disabled)) })
  }, [disabled])

  useLayoutEffect(() => {
    editor.current?.dispatch({ effects: notePathCompartment.current.reconfigure(attachmentNotePath.of(notePath)) })
  }, [notePath])

  useLayoutEffect(() => {
    if (!cursor || appliedCursor.current === cursor || hidden || !editor.current) return
    const view = editor.current
    const position = value.slice(0, cursor.position).replaceAll('\r\n', '\n').length
    view.dispatch({ selection: { anchor: Math.min(position, view.state.doc.length) }, scrollIntoView: true })
    view.focus()
    appliedCursor.current = cursor
  }, [cursor, hidden, value])

  useImperativeHandle(ref, () => ({
    format(command) {
      const view = editor.current
      if (!view || disabled) return
      const format: { before: string; after?: string; lineStart?: boolean } = formats[command]
      const { before, after = '', lineStart } = format
      const { from, to } = view.state.selection.main
      if (lineStart) {
        const position = view.state.doc.lineAt(from).from
        view.dispatch({ changes: { from: position, insert: before }, selection: { anchor: to + before.length } })
      } else {
        const replaced = view.state.sliceDoc(from, to)
        view.dispatch({
          changes: { from, to, insert: before + replaced + after },
          selection: { anchor: from + before.length, head: to + before.length },
        })
      }
      view.focus()
    },
  }), [disabled])

  return (
    <div className="editor-pane" hidden={hidden}>
      <div ref={host} className="markdown-source" {...attachmentTransferHandlers(onAttachFile, disabled)} />
    </div>
  )
}
