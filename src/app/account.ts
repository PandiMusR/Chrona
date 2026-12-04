import type { AccountWebDAV } from '../../shared/dav-paths'
import type { WebDAVProfile } from '../storage/webdav/transport'

const deviceWorkspace = 'chrona:prefer-device-workspace'

export function prefersDeviceWorkspace() {
  try { return localStorage.getItem(deviceWorkspace) === 'true' } catch { return false }
}

export function preferDeviceWorkspace(prefer: boolean) {
  try {
    if (prefer) localStorage.setItem(deviceWorkspace, 'true')
    else localStorage.removeItem(deviceWorkspace)
  } catch { /* Use the workspace for this session. */ }
}

export function accountProfile(saved: AccountWebDAV): WebDAVProfile {
  return { ...saved, appPassword: '', useAccount: true }
}

export async function readServerAccount(signal: AbortSignal) {
  try {
    const response = await fetch(new URL('api/config', document.baseURI), {
      cache: 'no-store', signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
    })
    if (response.ok) return await response.json() as { ingressSignIn?: boolean; accountWebDAV?: AccountWebDAV }
  } catch { /* Static deployments and offline launches can use device preferences. */ }
}

async function updateAccount(path: string, method: string, data?: object) {
  const response = await fetch(new URL('api/account/' + path, document.baseURI), {
    method, redirect: 'error', cache: 'no-store',
    ...(data && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) }),
  })
  if (response.status === 401) throw new Error('Your Chrona session expired. Sign in again in another tab, then retry.')
  if (!response.ok) {
    const plain = response.headers.get('Content-Type')?.startsWith('text/plain')
    throw new Error(plain ? await response.text() : 'Could not update the Chrona account.')
  }
  return response
}

export async function saveAccountWebDAV(profile: WebDAVProfile): Promise<AccountWebDAV> {
  return (await updateAccount('webdav', 'PUT', profile)).json()
}

export async function clearAccountWebDAV() {
  await updateAccount('webdav', 'DELETE')
}

export async function changeAccountPassword(values: { currentPassword: string; newPassword: string; confirmation: string }) {
  await updateAccount('password', 'POST', values)
}
