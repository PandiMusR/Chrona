import { useLayoutEffect, useState } from 'react'

export type Theme = 'light' | 'dark' | 'system'

const storageKey = 'chrona:theme'

function readTheme(): Theme {
  try {
    const saved = localStorage.getItem(storageKey)
    if (saved === 'light' || saved === 'dark') return saved
  } catch { /* Use the system appearance in restricted browser profiles. */ }
  return 'system'
}

export function useTheme() {
  const [theme, setTheme] = useState(readTheme)

  useLayoutEffect(() => {
    const system = window.matchMedia('(prefers-color-scheme: dark)')
    const apply = () => {
      const dark = theme === 'dark' || (theme === 'system' && system.matches)
      document.documentElement.dataset.theme = dark ? 'dark' : 'light'
      document.querySelector('meta[name="theme-color"]')?.setAttribute('content', dark ? '#141413' : '#FAF9F6')
    }
    apply()
    if (theme !== 'system') return
    system.addEventListener('change', apply)
    return () => system.removeEventListener('change', apply)
  }, [theme])

  function changeTheme(value: Theme) {
    setTheme(value)
    try { localStorage.setItem(storageKey, value) } catch { /* Apply it for this session. */ }
  }

  return { theme, changeTheme }
}
