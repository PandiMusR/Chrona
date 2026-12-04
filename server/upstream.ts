import { lookup } from 'node:dns/promises'
import type { LookupAddress } from 'node:dns'
import { isIP } from 'node:net'
import type { LookupFunction } from 'node:net'
import ipaddr from 'ipaddr.js'
import { Agent, request } from 'undici'
import type { Dispatcher } from 'undici'
import type { ProxyTarget } from './config.js'

export class AddressDenied extends Error {}

const specialIPv4 = ['192.0.0.0/24', '192.88.99.0/24', '168.63.129.16/32'].map(ipaddr.parseCIDR)
const globalIPv6 = ipaddr.parseCIDR('2000::/3')

export function allowedAddress(value: string, target: ProxyTarget) {
  if (!ipaddr.isValid(value) || value.includes('%')) return false
  const address = ipaddr.process(value)
  if (address.toString() === 'fd00:ec2::254') return false
  const range = address.range()
  if (range === 'private' || range === 'uniqueLocal') {
    return target.privateCidrs.some(([network, bits]) =>
      address.kind() === network.kind() && address.match(network as never, bits))
  }
  if (range !== 'unicast') return false
  if (address.kind() === 'ipv4') {
    return !specialIPv4.some(([network, bits]) => address.match(network as ipaddr.IPv4, bits))
  }
  return address.match(globalIPv6[0] as ipaddr.IPv6, globalIPv6[1])
}

export async function checkedAddresses(hostname: string, target: ProxyTarget,
  resolve: (host: string) => Promise<LookupAddress[]> = (host) => lookup(host, { all: true })) {
  const host = hostname.replace(/^\[|\]$/gu, '')
  const family = isIP(host)
  const answers = family ? [{ address: host, family }] : await resolve(host)
  if (!answers.length || answers.some(({ address }) => !allowedAddress(address, target))) {
    throw new AddressDenied('WebDAV destination denied.')
  }
  return answers
}

function pinnedLookup(target: ProxyTarget): LookupFunction {
  return (host, options, callback) => {
    if (host !== target.endpoint.hostname) {
      callback(new AddressDenied('WebDAV destination denied.') as NodeJS.ErrnoException, '', 0)
      return
    }
    void checkedAddresses(host, target).then((answers) => {
      const selected = answers.filter((answer) => !options.family || answer.family === options.family)
      if (!selected.length) throw new AddressDenied('WebDAV destination denied.')
      if (options.all) callback(null, selected)
      else callback(null, selected[0]!.address, selected[0]!.family)
    }).catch((error: NodeJS.ErrnoException) => callback(error, '', 0))
  }
}

export type SendUpstream = (target: ProxyTarget, url: URL, options: Omit<Dispatcher.RequestOptions, 'origin' | 'path'>) =>
  Promise<Dispatcher.ResponseData>

export function createUpstream(): SendUpstream {
  const agents = new Map<string, Agent>()
  return async (target, url, options) => {
    const host = target.endpoint.hostname.replace(/^\[|\]$/gu, '')
    if (isIP(host)) await checkedAddresses(host, target)
    let agent = agents.get(target.id)
    if (!agent) {
      agent = new Agent({ connections: 4, connect: { lookup: pinnedLookup(target), rejectUnauthorized: true } })
      agents.set(target.id, agent)
    }
    try {
      return await request(url, { ...options, dispatcher: agent })
    } catch (error) {
      if (error instanceof Error && error.cause instanceof AddressDenied) throw error.cause
      throw error
    }
  }
}
