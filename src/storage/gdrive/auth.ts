import { driveScope, signInRequired } from './api'

type OAuth = typeof google.accounts.oauth2
export type DriveAuthStatus = 'signed-out' | 'connected' | 'expired'

const scriptUrl = 'https://accounts.google.com/gsi/client'
let loading: Promise<OAuth> | undefined

function oauthLibrary() {
  return (window as Window & { google?: typeof google }).google?.accounts?.oauth2
}

export function loadDriveSignIn(): Promise<OAuth> {
  const ready = oauthLibrary()
  if (ready) return Promise.resolve(ready)
  loading ??= new Promise<OAuth>((resolve, reject) => {
    const script = document.createElement('script')
    script.src = scriptUrl
    script.async = true
    const failed = () => {
      clearTimeout(timeout)
      script.remove()
      reject(new Error('Google sign-in could not load. Check your connection and try again.'))
    }
    const timeout = setTimeout(failed, 20_000)
    script.onload = () => {
      clearTimeout(timeout)
      const library = oauthLibrary()
      if (library) resolve(library)
      else failed()
    }
    script.onerror = failed
    document.head.append(script)
  }).catch((error: unknown) => {
    loading = undefined
    throw error
  })
  return loading
}

export class DriveAuth {
  private access?: { token: string; expires: number }
  private state: DriveAuthStatus = 'signed-out'
  private readonly listeners = new Set<() => void>()
  private timer?: ReturnType<typeof setTimeout>
  private signingIn = false
  private generation = 0

  constructor(readonly clientId: string) {}

  readonly snapshot = () => this.state

  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  readonly token = () => {
    const access = this.access
    if (!access || Date.now() >= access.expires) {
      if (access) this.expire(access.token)
      throw signInRequired()
    }
    return access.token
  }

  readonly expire = (token: string) => {
    if (this.access?.token === token) this.clear('expired')
  }

  signOut() {
    this.generation += 1
    this.clear('signed-out')
  }

  private publish(state: DriveAuthStatus) {
    if (state === this.state) return
    this.state = state
    this.listeners.forEach((listener) => listener())
  }

  private clear(state: DriveAuthStatus) {
    clearTimeout(this.timer)
    this.access = undefined
    this.publish(state)
  }

  async signIn(verify?: (token: string) => Promise<void>) {
    if (this.signingIn) throw new Error('Google sign-in is already open.')
    const oauth = oauthLibrary()
    if (!oauth) throw new Error('Google sign-in is still loading. Try again.')
    if (!/^[a-z\d][a-z\d-]{1,199}\.apps\.googleusercontent\.com$/iu.test(this.clientId)) {
      throw new Error('Enter a Google Web application OAuth client ID.')
    }

    this.signingIn = true
    const generation = this.generation
    try {
      const response = await new Promise<google.accounts.oauth2.TokenResponse>((resolve, reject) => {
        const client = oauth.initTokenClient({
          client_id: this.clientId,
          scope: driveScope,
          include_granted_scopes: false,
          callback: resolve,
          error_callback: ({ type }) => reject(new Error(type === 'popup_closed'
            ? 'Google sign-in was closed.' : 'Google sign-in could not open. Allow the popup and try again.')),
        })
        client.requestAccessToken({ prompt: this.state === 'signed-out' ? 'select_account' : '' })
      })
      const seconds = Number(response.expires_in)
      if (response.error || !response.access_token || !Number.isFinite(seconds) || seconds <= 0 ||
        !oauth.hasGrantedAllScopes(response, driveScope)) {
        throw new Error('Google did not grant Chrona access to your Drive files.')
      }
      const expires = Date.now() + seconds * 1000
      await verify?.(response.access_token)
      if (generation !== this.generation || Date.now() >= expires) throw signInRequired()
      this.access = { token: response.access_token, expires }
      clearTimeout(this.timer)
      this.timer = setTimeout(() => this.expire(response.access_token), Math.max(0, Math.min(2_147_483_647, expires - Date.now())))
      this.publish('connected')
    } finally {
      this.signingIn = false
    }
  }
}
