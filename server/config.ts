import ipaddr from 'ipaddr.js'
import { davBase, davSegments } from '../shared/dav-paths.js'
import type { PublicProxyTarget } from '../shared/dav-paths.js'

export interface ProxyTarget extends PublicProxyTarget {
  endpoint: URL
  rootSegments: readonly string[]
  privateCidrs: readonly [ipaddr.IPv4 | ipaddr.IPv6, number][]
}

export interface IngressConfig {
  origin: string
  username: string
  password: string
}

export interface ProxyConfig {
  origin: string
  ingress: IngressConfig
  targets: ReadonlyMap<string, ProxyTarget>
  maxFileBytes: number
  timeoutMs: number
  requestsPerMinute: number
  concurrentRequests: number
}

function numberSetting(env: NodeJS.ProcessEnv, name: string, fallback: number, min: number, max: number) {
  const value = env[name] ? Number(env[name]) : fallback
  if (!Number.isSafeInteger(value) || value < min || value > max) throw new Error('Invalid ' + name + '.')
  return value
}

function targetConfig(value: unknown): ProxyTarget {
  if (!value || typeof value !== 'object') throw new Error('Invalid WebDAV proxy target.')
  const target = value as Record<string, unknown>
  const { id, label, baseUrl, root = '/', privateCidrs = [] } = target
  if (typeof id !== 'string' || !/^[a-z0-9][a-z0-9-]{0,39}$/u.test(id) ||
    typeof label !== 'string' || !label.trim() || label.length > 80 ||
    typeof baseUrl !== 'string' || typeof root !== 'string' ||
    !Array.isArray(privateCidrs) || !privateCidrs.every((cidr) => typeof cidr === 'string')) {
    throw new Error('Invalid WebDAV proxy target fields.')
  }
  const endpoint = davBase(baseUrl)
  const rootSegments = davSegments(root)
  return {
    id, label, baseUrl: endpoint.href, endpoint, rootSegments, root: '/' + rootSegments.join('/'),
    privateCidrs: privateCidrs.map((cidr: string) => {
      const [address, bits] = ipaddr.parseCIDR(cidr)
      const ranges = ['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', 'fc00::/7'].map(ipaddr.parseCIDR)
      const permitted = ranges.some(([parent, length]) => parent.kind() === address.kind() &&
        bits >= length && address.match(parent as never, length))
      if (!permitted) throw new Error('Private CIDRs must be within private or unique-local address space.')
      return [address, bits]
    }),
  }
}

export function loadIngressConfig(env: NodeJS.ProcessEnv): IngressConfig | undefined {
  const username = env.CHRONA_INGRESS_USERNAME
  const password = env.CHRONA_INGRESS_PASSWORD
  if (!username && !password) return undefined
  if (!username?.trim() || username.length > 1024 || !password || password.length < 16 || password.length > 1024) {
    throw new Error('Set a Chrona ingress username and a password of at least 16 characters.')
  }
  const origin = new URL(env.CHRONA_PUBLIC_ORIGIN || 'http://localhost:8080')
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(origin.hostname)
  if ((origin.protocol !== 'https:' && !(local && origin.protocol === 'http:')) ||
    origin.username || origin.password || origin.pathname !== '/' || origin.search || origin.hash) {
    throw new Error('CHRONA_PUBLIC_ORIGIN must be an HTTPS origin or a loopback HTTP origin.')
  }
  return { origin: origin.origin, username, password }
}

export function loadProxyConfig(env: NodeJS.ProcessEnv): ProxyConfig | undefined {
  if (!env.CHRONA_PROXY_TARGETS?.trim()) return undefined
  const parsed: unknown = JSON.parse(env.CHRONA_PROXY_TARGETS)
  if (!Array.isArray(parsed) || parsed.length > 20) throw new Error('CHRONA_PROXY_TARGETS must contain up to 20 targets.')
  if (!parsed.length) return undefined
  const targets = new Map<string, ProxyTarget>()
  for (const item of parsed) {
    const target = targetConfig(item)
    if (targets.has(target.id)) throw new Error('Duplicate WebDAV proxy target ID.')
    targets.set(target.id, target)
  }

  const ingress = loadIngressConfig(env)
  if (!ingress) throw new Error('Configure the Chrona ingress login before enabling the WebDAV proxy.')
  return {
    origin: ingress.origin, ingress, targets,
    maxFileBytes: numberSetting(env, 'CHRONA_PROXY_MAX_FILE_BYTES', 64 * 1024 * 1024, 1024, 1024 ** 3),
    timeoutMs: numberSetting(env, 'CHRONA_PROXY_TIMEOUT_MS', 30_000, 100, 30_000),
    requestsPerMinute: numberSetting(env, 'CHRONA_PROXY_REQUESTS_PER_MINUTE', 180, 1, 10_000),
    concurrentRequests: numberSetting(env, 'CHRONA_PROXY_CONCURRENT_REQUESTS', 8, 1, 32),
  }
}
