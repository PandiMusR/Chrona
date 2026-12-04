import { HighlightStyle, syntaxHighlighting, syntaxTree } from '@codemirror/language'
import type { Range } from '@codemirror/state'
import { Decoration, ViewPlugin } from '@codemirror/view'
import type { EditorView, ViewUpdate } from '@codemirror/view'
import { tags } from '@lezer/highlight'

const headingLines = [1, 2, 3, 4, 5, 6].map((level) =>
  Decoration.line({ class: `cm-md-heading cm-md-heading-${level}` }))
const headingMarker = Decoration.mark({ class: 'cm-md-marker' })
const codeLine = Decoration.line({ class: 'cm-md-code' })

function markup(view: EditorView) {
  const ranges: Range<Decoration>[] = []
  const tree = syntaxTree(view.state)
  const { doc } = view.state

  for (const { from, to } of view.visibleRanges) {
    tree.iterate({ from, to, enter(node) {
      const heading = /^(?:ATX|Setext)Heading([1-6])$/.exec(node.name)
      if (heading) {
        const line = doc.lineAt(node.from)
        ranges.push(headingLines[Number(heading[1]) - 1]!.range(line.from))
      } else if (node.name === 'HeaderMark') {
        ranges.push(headingMarker.range(node.from, node.to))
      } else if (node.name === 'FencedCode' || node.name === 'CodeBlock') {
        const first = doc.lineAt(Math.max(from, node.from)).number
        const last = doc.lineAt(Math.min(to, node.to - 1)).number
        for (let index = first; index <= last; index += 1) ranges.push(codeLine.range(doc.line(index).from))
        return false
      }
    } })
  }
  return Decoration.set(ranges, true)
}

const markdownMarkup = ViewPlugin.fromClass(class {
  decorations

  constructor(view: EditorView) {
    this.decorations = markup(view)
  }

  update(update: ViewUpdate) {
    if (update.docChanged || update.viewportChanged || syntaxTree(update.startState) !== syntaxTree(update.state)) {
      this.decorations = markup(update.view)
    }
  }
}, { decorations: (plugin) => plugin.decorations })

export const markdownPresentation = [
  markdownMarkup,
  syntaxHighlighting(HighlightStyle.define([
    { tag: tags.heading, color: 'inherit' },
    { tag: tags.strong, fontWeight: '650' },
    { tag: tags.emphasis, fontStyle: 'italic' },
    { tag: tags.strikethrough, textDecoration: 'line-through' },
    { tag: tags.link, textDecoration: 'underline', textUnderlineOffset: '0.16em' },
    { tag: [tags.meta, tags.processingInstruction, tags.url, tags.quote], color: 'var(--muted)' },
  ])),
]
