import { HighlightStyle, syntaxHighlighting, syntaxTree } from '@codemirror/language'
import { Annotation, Facet } from '@codemirror/state'
import type { EditorState, Range } from '@codemirror/state'
import { Decoration, EditorView, ViewPlugin, WidgetType } from '@codemirror/view'
import type { ViewUpdate } from '@codemirror/view'
import { tags } from '@lezer/highlight'
import type { SyntaxNode } from '@lezer/common'
import { fileName } from '../storage/provider'
import type { StoragePath } from '../storage/provider'
import { attachmentPath, findTagMatches, normalizeTag } from '../workspace/markdown'

export const immediateEdit = Annotation.define<boolean>()

export const attachmentNotePath = Facet.define<StoragePath | undefined, StoragePath | undefined>({
  combine: (values) => values.at(-1),
})

export const attachmentHandlerFacet = Facet.define<((path: StoragePath) => void) | undefined, ((path: StoragePath) => void) | undefined>({
  combine: (values) => values.at(-1),
})

export const tagHandlerFacet = Facet.define<((tag: string) => void) | undefined, ((tag: string) => void) | undefined>({
  combine: (values) => values.at(-1),
})

const excludedTagNodeNames = new Set([
  'FencedCode',
  'CodeBlock',
  'InlineCode',
  'HTMLBlock',
  'HTMLTag',
  'URL',
  'Link',
  'Image',
  'Autolink',
  'HeaderMark',
])

const headingLines = [1, 2, 3, 4, 5, 6].map((level) =>
  Decoration.line({ class: `cm-md-heading cm-md-heading-${level}` }))
const headingMarker = Decoration.mark({ class: 'cm-md-marker' })
const hiddenMarker = Decoration.replace({})
const codeLine = Decoration.line({ class: 'cm-md-code' })
const inlineCodeMark = Decoration.mark({ class: 'cm-md-inline-code' })
const taskDoneMark = Decoration.mark({ class: 'cm-md-task-done' })

export class TaskCheckboxWidget extends WidgetType {
  constructor(
    readonly checked: boolean,
    readonly markerOffset: number,
    readonly editable: boolean,
  ) {
    super()
  }

  override eq(other: TaskCheckboxWidget) {
    return other.checked === this.checked && other.markerOffset === this.markerOffset && other.editable === this.editable
  }

  override toDOM(view: EditorView) {
    const wrap = document.createElement('label')
    wrap.className = 'cm-md-task-box'
    const input = document.createElement('input')
    input.type = 'checkbox'
    input.className = 'cm-md-task-checkbox'
    input.checked = this.checked
    input.disabled = !this.editable
    input.setAttribute('aria-label', 'Toggle task')

    const preventFocusShift = (event: Event) => {
      // Keep selection out of `- [ ]` during pointer down so the widget stays mounted through click/change.
      event.preventDefault()
    }
    wrap.addEventListener('mousedown', preventFocusShift)
    input.addEventListener('mousedown', preventFocusShift)
    input.addEventListener('change', () => {
      if (!view.state.facet(EditorView.editable)) {
        input.checked = this.checked
        return
      }
      let pos: number
      try {
        pos = view.posAtDOM(wrap)
      } catch {
        return
      }
      const offset = pos + this.markerOffset
      if (!/^\[[ xX]\]$/.test(view.state.doc.sliceString(offset - 1, offset + 2))) {
        input.checked = this.checked
        return
      }
      view.dispatch({
        changes: { from: offset, to: offset + 1, insert: input.checked ? 'x' : ' ' },
        annotations: immediateEdit.of(true),
      })
    })

    wrap.appendChild(input)
    return wrap
  }

  override ignoreEvent(event: Event) {
    return event.type === 'mousedown' || event.type === 'pointerdown' || event.type === 'touchstart' ||
      event.type === 'click' || event.type === 'change'
  }
}

export class HorizontalRuleWidget extends WidgetType {
  override eq(other: WidgetType) {
    return other instanceof HorizontalRuleWidget
  }

  override toDOM(view: EditorView) {
    const wrap = document.createElement('span')
    wrap.className = 'cm-md-hr-wrap'
    const hr = document.createElement('hr')
    hr.className = 'cm-md-hr'
    wrap.appendChild(hr)
    wrap.addEventListener('mousedown', (event) => {
      if (event.button !== 0) return
      let pos: number
      try {
        pos = view.posAtDOM(wrap)
      } catch {
        return
      }
      event.preventDefault()
      view.dispatch({ selection: { anchor: pos }, scrollIntoView: true })
      view.focus()
    })
    return wrap
  }

  override ignoreEvent(event: Event) {
    return event.type === 'mousedown' || event.type === 'pointerdown'
  }
}

export class AttachmentLinkWidget extends WidgetType {
  constructor(
    readonly label: string,
    readonly path: StoragePath,
    readonly url: string,
  ) {
    super()
  }

  override eq(other: AttachmentLinkWidget) {
    return other.label === this.label && other.path === this.path && other.url === this.url
  }

  override toDOM() {
    const anchor = document.createElement('a')
    anchor.className = 'cm-md-attachment-link'
    anchor.setAttribute('href', this.url)
    anchor.setAttribute('data-attachment-path', this.path)
    anchor.textContent = this.label
    return anchor
  }
}

const horizontalRuleReplace = Decoration.replace({ widget: new HorizontalRuleWidget() })

function selectionOnLines(state: EditorState, from: number, to: number) {
  const firstLine = state.doc.lineAt(from).from
  const lastLine = state.doc.lineAt(Math.max(from, to)).to
  return state.selection.ranges.some((range) => range.from <= lastLine && range.to >= firstLine)
}

function selectionOverlaps(state: EditorState, from: number, to: number) {
  return state.selection.ranges.some((range) => range.from <= to && range.to >= from)
}

function isNestedAttachmentLink(node: SyntaxNode, state: EditorState, notePath: StoragePath | undefined) {
  if (!notePath) return false
  for (let parent = node.parent; parent; parent = parent.parent) {
    if (parent.name !== 'Link' && parent.name !== 'Image') continue
    const urlNode = parent.getChild('URL')
    if (urlNode && attachmentPath(notePath, state.doc.sliceString(urlNode.from, urlNode.to))) return true
  }
  return false
}

export function buildMarkdownDecorations(state: EditorState, visibleRanges: readonly { from: number; to: number }[]) {
  const marks: Range<Decoration>[] = []
  const replaces: Range<Decoration>[] = []
  const excludedTagRanges: Array<{ from: number; to: number }> = []
  const tree = syntaxTree(state)
  const { doc } = state
  const notePath = state.facet(attachmentNotePath)
  const editable = state.facet(EditorView.editable)

  function addReplace(from: number, to: number, deco = hiddenMarker) {
    if (from >= to) return
    if (doc.lineAt(from).number !== doc.lineAt(to).number) return
    replaces.push(deco.range(from, to))
  }

  for (const { from, to } of visibleRanges) {
    tree.iterate({
      from,
      to,
      enter(node) {
        if (excludedTagNodeNames.has(node.name) && node.from < node.to) {
          excludedTagRanges.push({ from: node.from, to: node.to })
        }

        if (node.name === 'FencedCode' || node.name === 'CodeBlock') {
          const first = doc.lineAt(Math.max(from, node.from)).number
          const last = doc.lineAt(Math.min(to, Math.max(node.from, node.to - 1))).number
          for (let index = first; index <= last; index += 1) marks.push(codeLine.range(doc.line(index).from))
          return false
        }

        const heading = /^(?:ATX|Setext)Heading([1-6])$/.exec(node.name)
        if (heading) {
          const line = doc.lineAt(node.from)
          marks.push(headingLines[Number(heading[1]) - 1]!.range(line.from))
          if (node.name.startsWith('ATXHeading')) {
            const active = selectionOnLines(state, node.from, node.to)
            for (let child = node.node.firstChild; child; child = child.nextSibling) {
              if (child.name !== 'HeaderMark') continue
              if (active) {
                marks.push(headingMarker.range(child.from, child.to))
              } else if (child.from === node.from) {
                const rest = doc.sliceString(child.to, doc.lineAt(child.to).to)
                const space = /^[ \t]+/.exec(rest)?.[0].length ?? 0
                addReplace(child.from, child.to + space)
              } else if (child.to === node.to) {
                const leading = doc.sliceString(doc.lineAt(child.from).from, child.from)
                const space = /[ \t]+$/.exec(leading)?.[0].length ?? 0
                addReplace(child.from - space, child.to)
              }
            }
          }
          return
        }

        if (node.name === 'HeaderMark' && !node.node.parent?.name.startsWith('ATXHeading')) {
          marks.push(headingMarker.range(node.from, node.to))
          return
        }

        if (node.name === 'HorizontalRule') {
          if (selectionOnLines(state, node.from, node.to)) {
            marks.push(headingMarker.range(node.from, node.to))
          } else {
            addReplace(node.from, node.to, horizontalRuleReplace)
          }
          return
        }

        if (node.name === 'Task') {
          const marker = node.node.getChild('TaskMarker')
          if (!marker) return
          const checked = /^\[[xX]\]$/.test(doc.sliceString(marker.from, marker.to))
          const listItem = node.node.parent
          const listMark = listItem?.name === 'ListItem' ? listItem.getChild('ListMark') : null
          const markLine = listMark ? doc.lineAt(listMark.from) : null
          const isBullet = listItem?.parent?.name === 'BulletList' && listMark && markLine &&
            markLine.number === doc.lineAt(marker.to).number
          const replaceFrom = isBullet ? listMark.from : marker.from
          const replaceTo = marker.to
          const revealFrom = isBullet && /^[ \t]*$/.test(doc.sliceString(markLine.from, listMark.from))
            ? markLine.from
            : replaceFrom
          if (selectionOverlaps(state, revealFrom, replaceTo)) {
            marks.push(headingMarker.range(replaceFrom, replaceTo))
          } else {
            const markerOffset = marker.from + 1 - replaceFrom
            addReplace(replaceFrom, replaceTo, Decoration.replace({
              widget: new TaskCheckboxWidget(checked, markerOffset, editable),
            }))
          }
          const leadingSpace = /^[ \t]+/.exec(doc.sliceString(marker.to, node.to))?.[0].length ?? 0
          if (checked && node.to > marker.to + leadingSpace) {
            marks.push(taskDoneMark.range(marker.to + leadingSpace, node.to))
          }
          return
        }

        if (node.name === 'StrongEmphasis' || node.name === 'Emphasis') {
          const active = selectionOverlaps(state, node.from, node.to)
          for (let child = node.node.firstChild; child; child = child.nextSibling) {
            if (child.name !== 'EmphasisMark') continue
            if (active) marks.push(headingMarker.range(child.from, child.to))
            else addReplace(child.from, child.to)
          }
          return
        }

        if (node.name === 'Strikethrough') {
          const active = selectionOverlaps(state, node.from, node.to)
          for (let child = node.node.firstChild; child; child = child.nextSibling) {
            if (child.name !== 'StrikethroughMark') continue
            if (active) marks.push(headingMarker.range(child.from, child.to))
            else addReplace(child.from, child.to)
          }
          return
        }

        if (node.name === 'InlineCode') {
          const codeMarks = node.node.getChildren('CodeMark')
          const open = codeMarks[0]
          const close = codeMarks.at(-1)
          if (!open || !close || close.from < open.to) return
          if (open.to < close.from) marks.push(inlineCodeMark.range(open.to, close.from))
          if (selectionOverlaps(state, node.from, node.to)) {
            marks.push(headingMarker.range(open.from, open.to))
            if (close.from !== open.from) marks.push(headingMarker.range(close.from, close.to))
          } else {
            addReplace(open.from, open.to)
            if (close.from !== open.from) addReplace(close.from, close.to)
          }
          return
        }

        if ((node.name === 'Link' || node.name === 'Image') && notePath) {
          if (isNestedAttachmentLink(node.node, state, notePath)) return
          const urlNode = node.node.getChild('URL')
          if (!urlNode) return
          const url = doc.sliceString(urlNode.from, urlNode.to)
          const stored = attachmentPath(notePath, url)
          if (!stored) return
          if (selectionOverlaps(state, node.from, node.to)) return
          const linkMarks = node.node.getChildren('LinkMark')
          const openMark = linkMarks[0]
          const closeBracket = linkMarks.find((mark) => mark.from >= (openMark?.to ?? 0) && doc.sliceString(mark.from, mark.to) === ']')
          if (openMark && closeBracket && closeBracket.from > openMark.to) {
            addReplace(openMark.from, openMark.to)
            marks.push(Decoration.mark({
              tagName: 'a',
              class: 'cm-md-attachment-link',
              attributes: { href: url, 'data-attachment-path': stored },
            }).range(openMark.to, closeBracket.from))
            addReplace(closeBracket.from, node.to)
          } else if (doc.lineAt(node.from).number === doc.lineAt(node.to).number) {
            addReplace(node.from, node.to, Decoration.replace({
              widget: new AttachmentLinkWidget(fileName(stored), stored, url),
            }))
          }
        }
      },
    })
  }

  const seenLines = new Set<number>()
  for (const { from, to } of visibleRanges) {
    const firstLine = doc.lineAt(from).number
    const lastLine = doc.lineAt(to).number
    for (let lineNo = firstLine; lineNo <= lastLine; lineNo += 1) {
      if (seenLines.has(lineNo)) continue
      seenLines.add(lineNo)
      const line = doc.line(lineNo)
      for (const match of findTagMatches(line.text)) {
        const start = line.from + match.start
        const end = line.from + match.end
        if (excludedTagRanges.some((range) => start < range.to && end > range.from)) continue
        marks.push(Decoration.mark({
          class: 'cm-md-tag',
          attributes: { 'data-tag': match.tag, title: 'Ctrl/Cmd+click to filter by #' + match.tag },
        }).range(start, end))
      }
    }
  }

  replaces.sort((a, b) => a.from - b.from || a.to - b.to)
  let lastReplaceTo = -1
  for (const item of replaces) {
    if (item.from < lastReplaceTo) continue
    marks.push(item)
    lastReplaceTo = item.to
  }
  return Decoration.set(marks, true)
}

const markdownMarkup = ViewPlugin.fromClass(class {
  decorations
  private wasComposing = false

  constructor(view: EditorView) {
    this.decorations = buildMarkdownDecorations(view.state, view.visibleRanges)
    this.wasComposing = view.composing
  }

  update(update: ViewUpdate) {
    if (update.view.composing) {
      if (update.docChanged) this.decorations = this.decorations.map(update.changes)
      this.wasComposing = true
      return
    }
    const compositionEnded = this.wasComposing && !update.view.composing
    this.wasComposing = false
    if (
      compositionEnded ||
      update.docChanged ||
      update.selectionSet ||
      update.viewportChanged ||
      syntaxTree(update.startState) !== syntaxTree(update.state) ||
      update.startState.facet(EditorView.editable) !== update.state.facet(EditorView.editable) ||
      update.startState.facet(attachmentNotePath) !== update.state.facet(attachmentNotePath)
    ) {
      this.decorations = buildMarkdownDecorations(update.view.state, update.view.visibleRanges)
    }
  }
}, { decorations: (plugin) => plugin.decorations })

const attachmentLinkEvents = EditorView.domEventHandlers({
  mousedown(event) {
    if (event.button !== 0 || event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return false
    const target = event.target instanceof Element ? event.target.closest('a.cm-md-attachment-link') : null
    if (!target) return false
    event.preventDefault()
    return true
  },
  click(event, view) {
    if (event.button !== 0 || event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return false
    const target = event.target instanceof Element ? event.target.closest('a.cm-md-attachment-link') : null
    if (!target) return false
    event.preventDefault()
    const path = target.getAttribute('data-attachment-path')
    const href = target.getAttribute('href')
    const note = view.state.facet(attachmentNotePath)
    const open = view.state.facet(attachmentHandlerFacet)
    const verified = note && href ? attachmentPath(note, href) : null
    if (path && verified && path === verified && open) {
      open(verified)
      return true
    }
    return false
  },
})

const tagEvents = EditorView.domEventHandlers({
  mousedown(event) {
    if (event.button !== 0 || event.altKey || event.shiftKey || !(event.metaKey || event.ctrlKey)) return false
    const target = event.target instanceof Element ? event.target.closest('.cm-md-tag') : null
    if (!target) return false
    event.preventDefault()
    return true
  },
  click(event, view) {
    if (event.button !== 0 || event.altKey || event.shiftKey || !(event.metaKey || event.ctrlKey)) return false
    const target = event.target instanceof Element ? event.target.closest('.cm-md-tag') : null
    if (!target) return false
    const tag = normalizeTag(target.getAttribute('data-tag') ?? '')
    const open = view.state.facet(tagHandlerFacet)
    if (!tag || !open) return false
    event.preventDefault()
    open(tag)
    return true
  },
})

export const markdownPresentation = [
  markdownMarkup,
  attachmentLinkEvents,
  tagEvents,
  syntaxHighlighting(HighlightStyle.define([
    { tag: tags.heading, color: 'inherit' },
    { tag: tags.strong, fontWeight: '650' },
    { tag: tags.emphasis, fontStyle: 'italic' },
    { tag: tags.strikethrough, textDecoration: 'line-through' },
    { tag: tags.link, textDecoration: 'underline', textUnderlineOffset: '0.16em' },
    { tag: [tags.meta, tags.processingInstruction, tags.url, tags.quote], color: 'var(--muted)' },
  ])),
]
