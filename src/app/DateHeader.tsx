import { useState } from 'react'
import type { KeyboardEvent, MouseEvent } from 'react'
import { dateObject, offsetDate } from '../workspace/dates'
import type { Locale } from '../workspace/dates'
import { Icon } from './icons'

export function DateHeader({ date, today, locale, onDate, onToday }: {
  date: string
  today: string
  locale: Locale
  onDate(date: string): void
  onToday(): void
}) {
  const [nativeVisible, setNativeVisible] = useState(false)
  const label = new Intl.DateTimeFormat(locale, {
    weekday: 'long', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC',
  }).format(dateObject(date))
  const previous = offsetDate(date, -1)
  const next = offsetDate(date, 1)

  function openPicker(event: MouseEvent<HTMLInputElement> | KeyboardEvent<HTMLInputElement>) {
    try {
      event.currentTarget.showPicker()
    } catch {
      setNativeVisible(true)
    }
  }

  return <header className="date-header" aria-label="Journal dates">
    <div className="date-navigation">
      <button type="button" className="icon-button date-step" aria-label="Previous day" disabled={previous === date}
        onClick={() => onDate(previous)}><Icon name="chevron-left" /></button>
      <label className={'date-label' + (nativeVisible ? ' native-date' : '')}>
        <span aria-hidden="true">{label}</span>
        <input aria-label="Journal date" type="date" min="1000-01-01" max="9999-12-31" value={date}
          onClick={openPicker} onBlur={() => setNativeVisible(false)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' || event.key === ' ') openPicker(event)
            else if (event.key.length === 1 || event.key.startsWith('Arrow')) setNativeVisible(true)
          }}
          onChange={(event) => onDate(event.target.value)} />
      </label>
      <button type="button" className="icon-button date-step" aria-label="Next day" disabled={next === date}
        onClick={() => onDate(next)}><Icon name="chevron-right" /></button>
    </div>
    {date !== today && <button type="button" className="today" onClick={onToday}>Today</button>}
  </header>
}
