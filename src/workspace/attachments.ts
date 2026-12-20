import { isDate } from './dates'

const mediaMimeTypes: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  bmp: 'image/bmp',
  ico: 'image/x-icon',
  heic: 'image/heic',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
  m4a: 'audio/mp4',
  mp4: 'video/mp4',
  webm: 'video/webm',
  mov: 'video/quicktime',
  pdf: 'application/pdf',
  txt: 'text/plain',
  md: 'text/plain',
  csv: 'text/plain',
  log: 'text/plain',
}

const allowedMimeValues = new Set(Object.values(mediaMimeTypes))
const attachmentDatePattern = /^(\d{4}-\d{2}-\d{2})_(\d{2})(\d{2})(?:_\d+)?(?:\.[^/]+)?$/u

export function attachmentExtension(name: string): string {
  const dot = name.lastIndexOf('.')
  return dot === -1 ? '' : name.slice(dot + 1).toLowerCase()
}

export function attachmentMimeType(name: string, blobType = ''): string {
  if (allowedMimeValues.has(blobType)) return blobType
  return mediaMimeTypes[attachmentExtension(name)] ?? ''
}

export function isImageAttachment(name: string): boolean {
  return attachmentMimeType(name).startsWith('image/')
}

export function parseAttachmentDate(name: string): string | null {
  const match = attachmentDatePattern.exec(name)
  if (!match) return null
  const [, date, hour, minute] = match
  if (!date || !isDate(date)) return null
  const hh = Number(hour)
  const mm = Number(minute)
  if (hh < 0 || hh > 23 || mm < 0 || mm > 59) return null
  return date
}
