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

export function offsetMonth(month: string, delta: number) {
  const [yearPart, monthPart] = month.split('-')
  const year = Number(yearPart)
  const index = Number(monthPart) - 1
  if (!Number.isInteger(year) || !Number.isInteger(index)) return month
  const total = Math.min(Math.max(year * 12 + index + delta, 1000 * 12), 9999 * 12 + 11)
  return String(Math.floor(total / 12)).padStart(4, '0') + '-' + String((total % 12) + 1).padStart(2, '0')
}

export function monthDays(month: string) {
  const first = dateObject(month + '-01')
  const firstWeekday = (first.getUTCDay() + 6) % 7
  const year = first.getUTCFullYear()
  const monthIndex = first.getUTCMonth()
  const count = new Date(Date.UTC(year, monthIndex + 1, 0, 12)).getUTCDate()
  const days = Array.from({ length: count }, (_, day) => month + '-' + String(day + 1).padStart(2, '0'))
  return { firstWeekday, days }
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

export function templatePath(workspace: Workspace) {
  return storagePath(workspace === 'Diary' ? '_templates/diary.md' : '_templates/progress.md')
}

export function expandTemplate(template: string, date: string, preferences: Preferences, now = new Date()) {
  const weekday = new Intl.DateTimeFormat(preferences.locale, { weekday: 'long', timeZone: 'UTC' }).format(dateObject(date))
  const { hhmm, zone } = timeAt(preferences.timeZone, now)
  const time = hhmm + ' ' + zone
  return template.replace(/\{\{(date|weekday|time)\}\}/gu, (_, key: string) => {
    if (key === 'date') return date
    if (key === 'weekday') return weekday
    return time
  })
}

export function validZone(timeZone: string) {
  try {
    new Intl.DateTimeFormat('en', { timeZone })
    return true
  } catch {
    return false
  }
}
