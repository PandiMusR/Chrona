import { storagePath } from '../storage/provider'

export type Workspace = 'Diary' | 'Progress'
export type Locale = 'id-ID' | 'en'

export interface Preferences {
  locale: Locale
  timeZone: string
}

export const defaultPreferences: Preferences = { locale: 'id-ID', timeZone: 'Asia/Jakarta' }

const indonesiaZones: Record<string, string> = {
  'Asia/Jakarta': 'WIB',
  'Asia/Pontianak': 'WIB',
  'Asia/Makassar': 'WITA',
  'Asia/Ujung_Pandang': 'WITA',
  'Asia/Jayapura': 'WIT',
}

export function dateAt(timeZone: string, now = new Date()) {
  const formatter = new Intl.DateTimeFormat('en-GB', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
  })
  const parts = Object.fromEntries(formatter.formatToParts(now).map(({ type, value }) => [type, value]))
  return [parts.year, parts.month, parts.day].join('-')
}

export function timeAt(timeZone: string, now = new Date()) {
  const formatter = new Intl.DateTimeFormat('en-GB', {
    timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZoneName: 'longOffset',
  })
  const parts = Object.fromEntries(formatter.formatToParts(now).map(({ type, value }) => [type, value]))
  const zone = indonesiaZones[timeZone] ?? parts.timeZoneName?.replace('GMT', 'UTC') ?? 'UTC'
  return { hhmm: parts.hour + ':' + parts.minute, zone }
}

export function dateObject(date: string) {
  return new Date(date + 'T12:00:00Z')
}

export function isDate(date: string) {
  if (!/^[1-9]\d{3}-\d{2}-\d{2}$/.test(date)) return false
  const parsed = dateObject(date)
  return !Number.isNaN(parsed.valueOf()) && parsed.toISOString().slice(0, 10) === date
}

export function offsetDate(date: string, days: number) {
  const moment = dateObject(date)
  moment.setUTCDate(moment.getUTCDate() + days)
  if (moment.getUTCFullYear() < 1000) return '1000-01-01'
  if (moment.getUTCFullYear() > 9999) return '9999-12-31'
  return moment.toISOString().slice(0, 10)
}

export function monthFolder(date: string, locale: Locale) {
  const month = new Intl.DateTimeFormat(locale, { month: 'long', timeZone: 'UTC' }).format(dateObject(date))
  return date.slice(5, 7) + '-' + month
}

export function monthPath(workspace: Workspace, date: string, locale: Locale) {
  return storagePath([workspace, date.slice(0, 4), monthFolder(date, locale)].join('/'))
}

export function noteTemplate(workspace: Workspace, date: string, locale: Locale) {
  const weekday = new Intl.DateTimeFormat(locale, { weekday: 'long', timeZone: 'UTC' }).format(dateObject(date))
  return '# ' + workspace + ' ' + date + ' (' + weekday + ')\n\n'
}

export function validZone(timeZone: string) {
  try {
    new Intl.DateTimeFormat('en', { timeZone })
    return true
  } catch {
    return false
  }
}
