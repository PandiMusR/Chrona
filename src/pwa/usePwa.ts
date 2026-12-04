import { useEffect, useState } from 'react'
import { registerSW } from 'virtual:pwa-register'

interface InstallPrompt extends Event {
  prompt(): Promise<{ outcome: 'accepted' | 'dismissed' }>
}

let activate: (() => Promise<void>) | undefined
const updateListeners = new Set<() => void>()

if (import.meta.env.PROD) {
  const update = registerSW({
    immediate: true,
    onNeedRefresh() {
      activate = () => update(true)
      updateListeners.forEach((listener) => listener())
    },
    onRegisterError(error) { console.error('Chrona could not register offline support.', error) },
  })
}

export function usePwa() {
  const [install, setInstall] = useState<InstallPrompt>()
  const [online, setOnline] = useState(navigator.onLine)
  const [updateReady, setUpdateReady] = useState(Boolean(activate))

  useEffect(() => {
    const changeNetwork = () => setOnline(navigator.onLine)
    const onPrompt = (event: Event) => { event.preventDefault(); setInstall(event as InstallPrompt) }
    const onInstalled = () => setInstall(undefined)
    const onUpdate = () => setUpdateReady(true)
    updateListeners.add(onUpdate)
    window.addEventListener('online', changeNetwork)
    window.addEventListener('offline', changeNetwork)
    window.addEventListener('beforeinstallprompt', onPrompt)
    window.addEventListener('appinstalled', onInstalled)
    return () => {
      updateListeners.delete(onUpdate)
      window.removeEventListener('online', changeNetwork)
      window.removeEventListener('offline', changeNetwork)
      window.removeEventListener('beforeinstallprompt', onPrompt)
      window.removeEventListener('appinstalled', onInstalled)
    }
  }, [])

  return {
    online,
    updateReady,
    requestInstall: install ? () => { void install.prompt().finally(() => setInstall(undefined)) } : undefined,
    update: () => activate?.(),
  }
}
