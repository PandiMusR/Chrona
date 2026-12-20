export interface SearchSnippet {
  readonly before: string
  readonly match: string
  readonly after: string
}

function escapeRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
}

function normalizeEdges(text: string, trimLeading: boolean, trimTrailing: boolean) {
  let normalized = text.replace(/\s+/gu, ' ')
  if (trimLeading) normalized = normalized.trimStart()
  if (trimTrailing) normalized = normalized.trimEnd()
  return normalized
}

export function buildSearchPattern(query: string): RegExp | null {
  const trimmed = query.trim()
  if (!trimmed) return null
  return new RegExp(escapeRegExp(trimmed), 'iu')
}

export function extractSearchSnippet(source: string, query: string): SearchSnippet | null {
  const pattern = buildSearchPattern(query)
  if (!pattern) return null
  return extractSnippetForPattern(source, pattern)
}

export function extractTagSnippet(source: string, tag: string): SearchSnippet {
  const normalized = tag.trim().replace(/^#/u, '').toLowerCase()
  const pattern = new RegExp(`(?<=^|\\s)#${escapeRegExp(normalized)}\\b`, 'iu')
  const matched = normalized ? extractSnippetForPattern(source, pattern) : null
  if (matched) return matched
  const plain = normalizeEdges(source.slice(0, 116), true, source.length <= 116)
  return {
    before: '',
    match: '',
    after: plain + (source.length > 116 ? '…' : ''),
  }
}

function extractSnippetForPattern(source: string, pattern: RegExp): SearchSnippet | null {
  const found = pattern.exec(source)
  if (!found || found.index === undefined) return null

  const matchStart = found.index
  const matchText = found[0]
  const matchEnd = matchStart + matchText.length

  const beforeLimit = Math.max(0, matchStart - 44)
  let windowStart = beforeLimit
  if (windowStart > 0) {
    const boundary = source.slice(windowStart, matchStart).search(/\s/u)
    if (boundary !== -1 && windowStart + boundary + 1 < matchStart) {
      windowStart += boundary + 1
    }
  }

  const afterLimit = Math.min(source.length, matchEnd + 72)
  let windowEnd = afterLimit
  if (windowEnd < source.length) {
    const tail = source.slice(matchEnd, windowEnd)
    const lastSpace = tail.search(/\s\S*$/u)
    if (lastSpace > 0) windowEnd = matchEnd + lastSpace
  }

  const rawBefore = normalizeEdges(source.slice(windowStart, matchStart), windowStart === 0, false)
  const rawAfter = normalizeEdges(source.slice(matchEnd, windowEnd), false, windowEnd === source.length)

  return {
    before: (windowStart > 0 ? '…' : '') + rawBefore,
    match: matchText.replace(/\s+/gu, ' '),
    after: rawAfter + (windowEnd < source.length ? '…' : ''),
  }
}

export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  signal: AbortSignal | undefined,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  if (items.length === 0) return []
  const limit = Math.max(1, Math.min(concurrency, items.length))
  const results = new Array<R>(items.length)
  let nextIndex = 0

  async function run() {
    while (true) {
      signal?.throwIfAborted()
      const current = nextIndex
      nextIndex += 1
      if (current >= items.length) return
      results[current] = await worker(items[current]!, current)
    }
  }

  await Promise.all(Array.from({ length: limit }, run))
  signal?.throwIfAborted()
  return results
}
