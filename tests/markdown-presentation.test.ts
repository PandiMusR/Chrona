import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import { EditorState } from '@codemirror/state'
import type { DecorationSet } from '@codemirror/view'
import { EditorView } from '@codemirror/view'
import { describe, expect, it } from 'vitest'
import {
  attachmentNotePath,
  AttachmentLinkWidget,
  buildMarkdownDecorations,
  HorizontalRuleWidget,
  TaskCheckboxWidget,
} from '../src/editor/markdownPresentation'
import { storagePath } from '../src/storage/provider'

interface DecorationEntry {
  from: number
  to: number
  className?: string
  tagName?: string
  widget?: unknown
  replace: boolean
}

function collect(doc: string, cursor: number | { anchor: number; head: number }, options?: { editable?: boolean; note?: string }) {
  const selection = typeof cursor === 'number' ? { anchor: cursor } : cursor
  const state = EditorState.create({
    doc,
    selection,
    extensions: [
      markdown({ base: markdownLanguage }),
      EditorView.editable.of(options?.editable ?? true),
      attachmentNotePath.of(options?.note ? storagePath(options.note) : undefined),
    ],
  })
  const set: DecorationSet = buildMarkdownDecorations(state, [{ from: 0, to: doc.length }])
  const entries: DecorationEntry[] = []
  set.between(0, doc.length, (from, to, value) => {
    const spec = value.spec as { class?: string; tagName?: string; widget?: unknown; inclusive?: boolean }
    entries.push({
      from,
      to,
      className: spec.class,
      tagName: spec.tagName,
      widget: spec.widget,
      replace: spec.widget !== undefined || (from < to && spec.class === undefined && spec.tagName === undefined),
    })
  })
  return { state, entries }
}

describe('Live Preview decorations', () => {
  it('renders task checkboxes while typing task text and reveals raw syntax when cursor enters the marker', () => {
    const doc = '- [ ] Buy milk\n- [x] Done task'
    // Cursor at end of "Buy milk" (on line 1, outside `- [ ]`)
    const whileTyping = collect(doc, doc.indexOf('milk') + 4)
    const widgets = whileTyping.entries.filter((entry) => entry.widget instanceof TaskCheckboxWidget)
    expect(widgets).toHaveLength(2)
    expect(widgets[0]).toMatchObject({ from: 0, to: 5 })
    expect((widgets[0]?.widget as TaskCheckboxWidget).checked).toBe(false)
    expect(widgets[1]).toMatchObject({ from: 15, to: 20 })
    expect((widgets[1]?.widget as TaskCheckboxWidget).checked).toBe(true)
    const doneMark = whileTyping.entries.find((entry) => entry.className === 'cm-md-task-done')
    expect(doneMark).toMatchObject({ from: 21, to: doc.length })

    // Cursor inside `- [ ]` marker (e.g. col 3 inside `[ ]` or col 0)
    for (const pos of [0, 3, 5]) {
      const insideMarker = collect(doc, pos)
      const activeWidgets = insideMarker.entries.filter((entry) => entry.widget instanceof TaskCheckboxWidget)
      expect(activeWidgets).toHaveLength(1)
      expect(activeWidgets[0]).toMatchObject({ from: 15, to: 20 })
      expect(insideMarker.entries.some((entry) => entry.from === 0 && entry.to === 5 && entry.className === 'cm-md-marker')).toBe(true)
    }

    // Cursor right after `- [ ] ` (at index 6) keeps checkbox visible
    const afterSpace = collect(doc, 6)
    expect(afterSpace.entries.filter((entry) => entry.widget instanceof TaskCheckboxWidget)).toHaveLength(2)
  })

  it('hides ATX heading markers away from the cursor and reveals them when cursor enters the line', () => {
    const doc = '# Heading\n\n## Section\n\nBody'
    const away = collect(doc, doc.length)
    expect(away.entries.filter((entry) => entry.className?.includes('cm-md-heading'))).toHaveLength(2)
    expect(away.entries.some((entry) => entry.from === 0 && entry.to === 2 && entry.replace)).toBe(true)
    expect(away.entries.some((entry) => entry.from === 11 && entry.to === 14 && entry.replace)).toBe(true)
    expect(away.entries.some((entry) => entry.className === 'cm-md-marker')).toBe(false)

    // Cursor enters line 1 (`# Heading`)
    const onHeading = collect(doc, 4)
    expect(onHeading.entries.some((entry) => entry.from === 0 && entry.to === 1 && entry.className === 'cm-md-marker')).toBe(true)
    expect(onHeading.entries.some((entry) => entry.from === 0 && entry.to === 2 && entry.replace)).toBe(false)
    // Line 2 (`## Section`) remains hidden
    expect(onHeading.entries.some((entry) => entry.from === 11 && entry.to === 14 && entry.replace)).toBe(true)
  })

  it('replaces thematic breaks with HorizontalRuleWidget when cursor is on another line', () => {
    const doc = 'Before\n\n---\n\n***\n\nAfter'
    const away = collect(doc, doc.length)
    const hrs = away.entries.filter((entry) => entry.widget instanceof HorizontalRuleWidget)
    expect(hrs).toHaveLength(2)
    expect(hrs[0]).toMatchObject({ from: 8, to: 11 })
    expect(hrs[1]).toMatchObject({ from: 13, to: 16 })

    const onFirstHr = collect(doc, 9)
    const hrsWhenEditing = onFirstHr.entries.filter((entry) => entry.widget instanceof HorizontalRuleWidget)
    expect(hrsWhenEditing).toHaveLength(1)
    expect(hrsWhenEditing[0]).toMatchObject({ from: 13, to: 16 })
    expect(onFirstHr.entries.some((entry) => entry.from === 8 && entry.to === 11 && entry.className === 'cm-md-marker')).toBe(true)
  })

  it('hides inline emphasis and code delimiters outside cursor span and reveals them inside', () => {
    const doc = 'Say **bold** *em* `code` end'
    const away = collect(doc, doc.length)
    const replaced = away.entries.filter((entry) => entry.replace).map((entry) => doc.slice(entry.from, entry.to))
    expect(replaced).toEqual(['**', '**', '*', '*', '`', '`'])
    expect(away.entries.some((entry) => entry.className === 'cm-md-inline-code' && doc.slice(entry.from, entry.to) === 'code')).toBe(true)

    // Cursor inside `**bold**`
    const insideBold = collect(doc, doc.indexOf('bold') + 2)
    const replacedWhenInBold = insideBold.entries.filter((entry) => entry.replace).map((entry) => doc.slice(entry.from, entry.to))
    expect(replacedWhenInBold).toEqual(['*', '*', '`', '`'])
    expect(insideBold.entries.filter((entry) => entry.className === 'cm-md-marker').map((entry) => doc.slice(entry.from, entry.to)))
      .toEqual(['**', '**'])
  })

  it('renders attachment links cleanly when cursor is outside and skips external links or code blocks', () => {
    const note = 'Diary/2026/12-Desember/2026-12-04.md'
    const doc = [
      '- [23:02 WIB, Receipt](./attachments/2026-12-04_2302.png)',
      '- [External](https://example.com)',
      '![](/attachments-not-relative/a.png)',
      '![]( ./attachments/2026-12-04_2303.png )',
      '```\n# Not heading\n- [ ] Not task\n```',
      'End',
    ].join('\n')
    const away = collect(doc, doc.length, { note })
    const linkMark = away.entries.find((entry) => entry.className === 'cm-md-attachment-link' && entry.tagName === 'a')
    expect(linkMark).toBeDefined()
    expect(doc.slice(linkMark!.from, linkMark!.to)).toBe('23:02 WIB, Receipt')
    // External link URL is NOT hidden
    expect(away.entries.some((entry) => doc.slice(entry.from, entry.to).includes('https://example.com') && entry.replace)).toBe(false)
    // Empty-alt relative attachment image renders via AttachmentLinkWidget fallback
    expect(away.entries.some((entry) => entry.widget instanceof AttachmentLinkWidget)).toBe(true)
    // Code block contents are not turned into headings or checkboxes
    expect(away.entries.filter((entry) => entry.className?.includes('cm-md-heading'))).toHaveLength(0)
    expect(away.entries.filter((entry) => entry.widget instanceof TaskCheckboxWidget)).toHaveLength(0)

    // Cursor inside attachment link reveals full Markdown syntax
    const insideLink = collect(doc, 10, { note })
    expect(insideLink.entries.some((entry) => entry.className === 'cm-md-attachment-link')).toBe(false)
  })

  it('handles indented, ordered, multi-space, and read-only task lists cleanly', () => {
    const doc = '- [x]   Parent\n  - [ ] Nested\n1. [ ] Ordered'
    const away = collect(doc, doc.length, { editable: false })
    const widgets = away.entries.filter((entry) => entry.widget instanceof TaskCheckboxWidget)
    expect(widgets).toHaveLength(3)
    expect(widgets.every((entry) => (entry.widget as TaskCheckboxWidget).editable === false)).toBe(true)
    expect(widgets[1]).toMatchObject({ from: 17, to: 22 })
    expect(widgets[2]).toMatchObject({ from: 33, to: 36 })
    const doneMark = away.entries.find((entry) => entry.className === 'cm-md-task-done')
    expect(doneMark).toMatchObject({ from: 8, to: 14 })

    // Cursor at column 0 of the indented task reveals `- [ ]`
    const atIndentedLineStart = collect(doc, 15)
    expect(atIndentedLineStart.entries.filter((entry) => entry.widget instanceof TaskCheckboxWidget)).toHaveLength(2)
    expect(atIndentedLineStart.entries.some((entry) => entry.from === 17 && entry.to === 22 && entry.className === 'cm-md-marker')).toBe(true)
  })
})
