import type { Definition, ListItem, Nodes, Parent, PhrasingContent, Root } from 'mdast'
import remarkGfm from 'remark-gfm'
import remarkParse from 'remark-parse'
import { unified } from 'unified'
import { parentPath, storagePath } from '../storage/provider'
import type { StoragePath } from '../storage/provider'

const parser = unified().use(remarkParse).use(remarkGfm)

function visit(node: Nodes, apply: (node: Nodes) => void) {
  apply(node)
  if ('children' in node) for (const child of node.children) visit(child, apply)
}

function attachmentsHeading(tree: Root) {
  return tree.children.findLast((node) => node.type === 'heading' &&
    node.depth === 2 && node.children.length === 1 &&
    node.children[0]?.type === 'text' && node.children[0].value === 'Attachments')
}

function trailingNewline(source: string) {
  return source.includes('\r\n') ? '\r\n' : '\n'
}

function sectionBreak(source: string, newline: string) {
  if (!source || source.endsWith(newline.repeat(2))) return ''
  return source.endsWith(newline) ? newline : newline.repeat(2)
}

export function insertEntry(source: string, time: string) {
  const tree = parser.parse(source)
  const heading = attachmentsHeading(tree)
  let offset = heading?.position?.start.offset ?? source.length
  if (heading) {
    const previous = tree.children[tree.children.indexOf(heading) - 1]
    if (previous?.type === 'thematicBreak') offset = previous.position?.start.offset ?? offset
  }
  const before = source.slice(0, offset)
  const after = source.slice(offset)
  const newline = trailingNewline(source)
  const prefix = before + sectionBreak(before, newline) + '## ' + time + newline
  return { source: prefix + newline + (after ? newline + after : ''), cursor: prefix.length }
}

function escapedCaption(value: string) {
  return value.trim().replace(/\s+/gu, ' ').replace(/[\\\x60*_[\]{}()#+.!<>|&~]/gu, '\\$&')
}

export function insertAttachment(source: string, time: string, caption: string, name: string) {
  const newline = trailingNewline(source)
  const label = caption.trim() ? time + ', ' + escapedCaption(caption) : time
  const link = '- [' + label + '](./attachments/' + encodeURIComponent(name) + ')' + newline
  const tree = parser.parse(source)
  const heading = attachmentsHeading(tree)
  if (!heading) return source + sectionBreak(source, newline) + '---' + newline.repeat(2) + '## Attachments' + newline + link

  const index = tree.children.indexOf(heading)
  const nextHeading = tree.children.slice(index + 1).find((node) => node.type === 'heading' && node.depth <= 2)
  const offset = nextHeading?.position?.start.offset ?? source.length
  const before = source.slice(0, offset)
  const after = source.slice(offset)
  return before + (before.endsWith(newline) ? '' : newline) + link + (after ? newline + after : '')
}

export function attachmentPath(note: StoragePath, url: string): StoragePath | null {
  const match = /^\.\/attachments\/([^/?#]+)$/u.exec(url)
  if (!match?.[1]) return null
  try {
    const name = decodeURIComponent(match[1])
    if (name.includes('/')) return null
    storagePath(name)
    return storagePath(parentPath(note) + '/attachments/' + name)
  } catch {
    return null
  }
}

interface Reference {
  start: number
  end: number
  text: string
}

function matchingReferences(source: string, note: StoragePath, target: StoragePath) {
  const tree = parser.parse(source)
  const definitions = new Map<string, Definition>()
  visit(tree, (node) => {
    if (node.type === 'definition' && !definitions.has(node.identifier)) definitions.set(node.identifier, node)
  })
  const refs: Reference[] = []
  visit(tree, (node) => {
    const direct = node.type === 'link' || node.type === 'image'
    const indirect = node.type === 'linkReference' || node.type === 'imageReference'
    if (!direct && !indirect) return
    const url = direct ? node.url : definitions.get(node.identifier)?.url
    const start = node.position?.start.offset
    const end = node.position?.end.offset
    if (!url || attachmentPath(note, url) !== target || start === undefined || end === undefined) return
    const text = node.type === 'image' || node.type === 'imageReference' ? node.alt ?? '' :
      node.children.map((child) => 'value' in child ? child.value : '').join('')
    refs.push({ start, end, text: escapedCaption(text) })
  })
  return refs
}

export function hasAttachment(source: string, note: StoragePath, target: StoragePath) {
  return matchingReferences(source, note, target).length > 0
}

export function unlinkAttachment(source: string, note: StoragePath, target: StoragePath) {
  const original = source
  for (const { start, end, text } of matchingReferences(original, note, target).sort((a, b) => b.start - a.start)) {
    const lineStart = original.lastIndexOf('\n', start - 1) + 1
    const nextLine = original.indexOf('\n', end)
    const lineEnd = nextLine === -1 ? original.length : nextLine + 1
    if (/^[-*+]\s+$/u.test(original.slice(lineStart, start)) && !original.slice(end, lineEnd).trim()) {
      source = source.slice(0, lineStart) + source.slice(lineEnd)
    } else {
      source = source.slice(0, start) + text + source.slice(end)
    }
  }
  return source
}

export function taskMarker(source: string, item: ListItem) {
  const start = item.position?.start.offset
  if (typeof item.checked !== 'boolean' || start === undefined) return undefined
  const marker = /^(?:[-*+]|\d{1,9}[.)])[ \t]+\[[ xX]\]/u.exec(source.slice(start))
  return marker ? start + marker[0].length - 2 : undefined
}

export function annotateTasks() {
  return (tree: Root, file: { toString(): string }) => {
    const source = file.toString()
    visit(tree, (node) => {
      if (node.type !== 'listItem') return
      const offset = taskMarker(source, node)
      if (offset !== undefined) {
        node.data = { ...node.data, hProperties: { 'data-task-offset': offset } }
      }
    })
  }
}

export function toggleTask(source: string, offset: number, checked: boolean) {
  if (!/^\[[ xX]\]$/.test(source.slice(offset - 1, offset + 2))) return source
  return source.slice(0, offset) + (checked ? 'x' : ' ') + source.slice(offset + 1)
}

export function extractUnfinishedTasks(source: string): string[] {
  const tree = parser.parse(source)
  const tasks: string[] = []
  const seen = new Set<string>()
  visit(tree, (node) => {
    if (node.type !== 'listItem' || node.checked !== false) return
    const start = node.position?.start.offset
    const end = node.position?.end.offset
    if (start === undefined || end === undefined) return
    const nestedList = node.children.find((child) => child.type === 'list')
    const stop = nestedList?.position?.start.offset ?? end
    const item = source.slice(start, stop).trimEnd().replace(/\r\n/gu, '\n')
    const content = item.replace(/^(?:[-*+]|\d{1,9}[.)])[ \t]+\[ \][ \t]*/u, '').trim()
    if (!content || seen.has(item)) return
    seen.add(item)
    tasks.push(item)
  })
  return tasks
}

export function appendUnfinishedTasks(currentSource: string, priorSource: string): { source: string; added: string[] } {
  const existing = new Set(extractUnfinishedTasks(currentSource))
  const added = extractUnfinishedTasks(priorSource).filter((task) => !existing.has(task))
  if (added.length === 0) return { source: currentSource, added: [] }

  const newline = trailingNewline(currentSource)
  const tree = parser.parse(currentSource)
  const heading = attachmentsHeading(tree)
  let offset = heading?.position?.start.offset ?? currentSource.length
  if (heading) {
    const previous = tree.children[tree.children.indexOf(heading) - 1]
    if (previous?.type === 'thematicBreak') offset = previous.position?.start.offset ?? offset
  }

  const after = currentSource.slice(offset)
  const before = after ? currentSource.slice(0, offset).trimEnd() : currentSource.slice(0, offset)
  const trimmedBefore = before.trimEnd()
  const lastLine = trimmedBefore.slice(trimmedBefore.lastIndexOf('\n') + 1)
  const endsWithList = /^(?:[-*+]|\d{1,9}[.)])[ \t]+/u.test(lastLine) && !before.endsWith(newline.repeat(2))
  const separator = endsWithList
    ? (before.endsWith(newline) ? '' : newline)
    : sectionBreak(before, newline)
  const block = added.map((task) => task.replace(/\n/gu, newline)).join(newline)
  const prefix = before + separator + block + newline
  return {
    source: after ? prefix + newline + after : prefix,
    added,
  }
}

const inlineTagPattern = /(^|\s)#([a-zA-Z0-9][a-zA-Z0-9_-]{0,31})\b/gu
const cssHexPattern = /^(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/iu
const validTagPattern = /^[a-z0-9][a-z0-9_-]{0,31}$/u
const skippedTagContainers = new Set([
  'code',
  'inlineCode',
  'html',
  'link',
  'linkReference',
  'definition',
  'image',
  'imageReference',
])

export interface TagMatch {
  readonly start: number
  readonly end: number
  readonly raw: string
  readonly tag: string
}

export function normalizeTag(raw: string): string | null {
  const lower = raw.trim().replace(/^#/u, '').toLowerCase()
  return validTagPattern.test(lower) ? lower : null
}

function isCssHexColor(tag: string): boolean {
  if (!cssHexPattern.test(tag)) return false
  if (tag.length === 6 || tag.length === 8) return true
  return /^(.)\1+$/iu.test(tag) || (/\d/u.test(tag) && /[a-f]/iu.test(tag))
}

export function findTagMatches(text: string): TagMatch[] {
  const matches: TagMatch[] = []
  inlineTagPattern.lastIndex = 0
  let found: RegExpExecArray | null
  while ((found = inlineTagPattern.exec(text)) !== null) {
    const prefix = found[1] ?? ''
    const value = found[2] ?? ''
    if (!value || isCssHexColor(value)) continue
    const start = found.index + prefix.length
    const raw = '#' + value
    matches.push({ start, end: start + raw.length, raw, tag: value.toLowerCase() })
  }
  return matches
}

function filterTextMatches(value: string, precededByInline: boolean): TagMatch[] {
  const matches = findTagMatches(value)
  if (!precededByInline) return matches
  return matches.filter((match) => match.start > 0)
}

function visitTagTextNodes(node: Nodes, onText: (text: string, precededByInline: boolean, parent: Parent, index: number) => void) {
  if (skippedTagContainers.has(node.type)) return
  if (!('children' in node)) return
  const children = [...node.children]
  for (let index = 0; index < children.length; index += 1) {
    const child = children[index]!
    if (skippedTagContainers.has(child.type)) continue
    if (child.type === 'text') {
      const previous = children[index - 1]
      const precededByInline = Boolean(previous && previous.type !== 'break')
      onText(child.value, precededByInline, node as Parent, index)
    } else if ('children' in child) {
      visitTagTextNodes(child, onText)
    }
  }
}

export function extractTags(source: string): string[] {
  const tree = parser.parse(source)
  const found = new Set<string>()
  visitTagTextNodes(tree, (text, precededByInline) => {
    for (const match of filterTextMatches(text, precededByInline)) {
      found.add(match.tag)
    }
  })
  return [...found]
}

export function annotateTags() {
  return (tree: Root) => {
    const replacements: Array<{ parent: Parent; index: number; nodes: PhrasingContent[] }> = []
    visitTagTextNodes(tree, (text, precededByInline, parent, index) => {
      const matches = filterTextMatches(text, precededByInline)
      if (matches.length === 0) return
      const nodes: PhrasingContent[] = []
      let cursor = 0
      for (const match of matches) {
        if (match.start > cursor) {
          nodes.push({ type: 'text', value: text.slice(cursor, match.start) })
        }
        nodes.push({
          type: 'inlineTag',
          data: {
            hName: 'button',
            hProperties: {
              type: 'button',
              className: ['md-tag'],
              'data-tag': match.tag,
              'aria-label': `Filter notes by tag ${match.raw}`,
            },
          },
          children: [{ type: 'text', value: match.raw }],
        } as unknown as PhrasingContent)
        cursor = match.end
      }
      if (cursor < text.length) {
        nodes.push({ type: 'text', value: text.slice(cursor) })
      }
      replacements.push({ parent, index, nodes })
    })
    for (let i = replacements.length - 1; i >= 0; i -= 1) {
      const item = replacements[i]!
      item.parent.children.splice(item.index, 1, ...item.nodes)
    }
  }
}
