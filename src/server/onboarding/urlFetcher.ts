import { lookup } from 'node:dns/promises'
import { isIP } from 'node:net'
import { request as httpRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'

export const MAX_URL_BODY_BYTES = 1_000_000
export const URL_FETCH_TIMEOUT_MS = 8_000
const MAX_REDIRECTS = 3
interface ResolvedAddress {
  address: string
  family: number
}

export interface FetchedOnboardingPage {
  url: string
  title: string
  description: string
  openGraphTitle: string
  openGraphDescription: string
  text: string
}

export interface SafeWebhookResponse {
  statusCode: number
  redirected: boolean
}

function isPrivateIpv4(address: string): boolean {
  const octets = address.split('.').map(Number)
  if (octets.length !== 4 || octets.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) {
    return true
  }
  const [first, second] = octets as [number, number, number, number]
  return first === 0 || first === 10 || first === 127
    || (first === 100 && second >= 64 && second <= 127)
    || (first === 169 && second === 254)
    || (first === 172 && second >= 16 && second <= 31)
    || (first === 192 && second === 168)
    || (first === 198 && (second === 18 || second === 19))
    || first >= 224
}

function isPrivateIpv6(address: string): boolean {
  const raw = address.toLowerCase().split('%')[0] ?? ''
  const pieces = raw.split('::')
  if (pieces.length > 2) return true
  const left = pieces[0] ? pieces[0]!.split(':') : []
  const right = pieces[1] ? pieces[1]!.split(':') : []
  let groups = [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right]
  if (groups.length !== 8 || groups.some((group) => !/^[0-9a-f]{1,4}$/.test(group))) return true
  const bytes = groups.flatMap((group) => {
    const word = Number.parseInt(group, 16)
    return [word >> 8, word & 0xff]
  })
  if (bytes.every((byte) => byte === 0)
    || bytes.slice(0, 15).every((byte) => byte === 0) && bytes[15] === 1) return true
  if (bytes.slice(0, 10).every((byte) => byte === 0) && bytes[10] === 0xff && bytes[11] === 0xff) {
    const mappedIpv4 = bytes.slice(12).join('.')
    return isPrivateIpv4(mappedIpv4)
  }
  return (bytes[0]! & 0xfe) === 0xfc
    || (bytes[0] === 0xfe && (bytes[1]! & 0xc0) === 0x80)
    || bytes[0] === 0xff
}

function isPrivateAddress(address: string): boolean {
  const version = isIP(address)
  if (version === 4) return isPrivateIpv4(address)
  if (version === 6) return isPrivateIpv6(address)
  return true
}

function hostnameOf(url: URL): string {
  return url.hostname.replace(/^\[|\]$/g, '').toLowerCase()
}

export async function validatePublicHttpUrl(value: string): Promise<{ url: URL; addresses: ResolvedAddress[] }> {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new Error('INVALID_URL')
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('UNSUPPORTED_URL_SCHEME')
  if (url.username || url.password) throw new Error('URL_CREDENTIALS_NOT_ALLOWED')
  const hostname = hostnameOf(url)
  if (!hostname || hostname === 'localhost' || hostname.endsWith('.localhost')
    || hostname.endsWith('.local') || hostname.endsWith('.internal')) {
    throw new Error('PRIVATE_URL_BLOCKED')
  }
  const literalVersion = isIP(hostname)
  const addresses = literalVersion
    ? [{ address: hostname, family: literalVersion }]
    : await lookupWithTimeout(hostname)
  if (addresses.length === 0 || addresses.some(({ address }) => isPrivateAddress(address))) {
    throw new Error('PRIVATE_URL_BLOCKED')
  }
  return { url, addresses }
}

async function lookupWithTimeout(hostname: string): Promise<ResolvedAddress[]> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      lookup(hostname, { all: true, verbatim: true }),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('URL_FETCH_TIMEOUT')), URL_FETCH_TIMEOUT_MS)
      }),
    ])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

export async function resolveSafeRedirect(
  currentUrl: string | URL,
  location: string,
): Promise<{ url: URL; addresses: ResolvedAddress[] }> {
  let target: URL
  try {
    target = new URL(location, currentUrl)
  } catch {
    throw new Error('INVALID_URL')
  }
  return validatePublicHttpUrl(target.toString())
}

function readPage(url: URL, addresses: ResolvedAddress[]): Promise<{
  statusCode: number
  location: string | null
  contentType: string
  body: Uint8Array
}> {
  return new Promise((resolve, reject) => {
    const requester = url.protocol === 'https:' ? httpsRequest : httpRequest
    const selected = addresses[0]
    if (!selected) {
      reject(new Error('URL_DNS_LOOKUP_FAILED'))
      return
    }

    let settled = false
    let timeout: ReturnType<typeof setTimeout>
    const clearTimeoutHandle = () => clearTimeout(timeout)
    const request = requester(url, {
      method: 'GET',
      headers: {
        accept: 'text/html,application/xhtml+xml;q=0.9',
        'user-agent': 'CommandSystem-Onboarding/1.0',
      },
      lookup: (_hostname, _options, callback) => {
        callback(null, selected.address, selected.family)
      },
    }, (response) => {
      const statusCode = response.statusCode ?? 0
      const location = response.headers.location ?? null
      const contentType = response.headers['content-type'] ?? ''
      if (statusCode >= 300 && statusCode < 400 && location) {
        response.resume()
        settled = true
        clearTimeoutHandle()
        resolve({ statusCode, location, contentType, body: new Uint8Array() })
        return
      }
      if (statusCode < 200 || statusCode >= 300) {
        response.resume()
        settled = true
        clearTimeoutHandle()
        reject(new Error('URL_FETCH_FAILED'))
        return
      }
      if (!/^(text\/html|application\/xhtml\+xml)(?:;|$)/i.test(contentType)) {
        response.resume()
        settled = true
        clearTimeoutHandle()
        reject(new Error('UNSUPPORTED_URL_CONTENT_TYPE'))
        return
      }
      const chunks: Buffer[] = []
      let totalBytes = 0
      response.on('data', (chunk: Buffer | string) => {
        const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
        totalBytes += bytes.byteLength
        if (totalBytes > MAX_URL_BODY_BYTES) {
          response.destroy(new Error('URL_BODY_TOO_LARGE'))
          request.destroy(new Error('URL_BODY_TOO_LARGE'))
          return
        }
        chunks.push(bytes)
      })
      response.on('end', () => {
        if (settled) return
        settled = true
        clearTimeoutHandle()
        resolve({
          statusCode,
          location,
          contentType,
          body: new Uint8Array(Buffer.concat(chunks)),
        })
      })
      response.on('error', (error) => {
        if (settled) return
        settled = true
        clearTimeoutHandle()
        reject(error)
      })
    })
    timeout = setTimeout(() => request.destroy(new Error('URL_FETCH_TIMEOUT')), URL_FETCH_TIMEOUT_MS)
    request.on('error', (error) => {
      if (settled) return
      settled = true
      clearTimeoutHandle()
      reject(error)
    })
    request.end()
  })
}

export async function postSafeWebhook(
  target: string,
  body: string,
  headers: Record<string, string>,
): Promise<SafeWebhookResponse> {
  const { url, addresses } = await validatePublicHttpUrl(target)
  const selected = addresses[0]
  if (!selected) throw new Error('URL_DNS_LOOKUP_FAILED')
  const requester = url.protocol === 'https:' ? httpsRequest : httpRequest
  return new Promise((resolve, reject) => {
    let settled = false
    let timeout: ReturnType<typeof setTimeout>
    const request = requester(url, {
      method: 'POST',
      headers: {
        ...headers,
        'content-type': 'application/json',
        'content-length': Buffer.byteLength(body),
        'user-agent': 'CommandSystem-Webhook/1.0',
      },
      lookup: (_hostname, _options, callback) => callback(null, selected.address, selected.family),
    }, (response) => {
      let responseBytes = 0
      response.on('data', (chunk: Buffer | string) => {
        responseBytes += Buffer.byteLength(chunk)
        if (responseBytes > 16_384) response.destroy(new Error('WEBHOOK_RESPONSE_TOO_LARGE'))
      })
      response.on('end', () => {
        if (settled) return
        settled = true
        clearTimeout(timeout)
        const statusCode = response.statusCode ?? 0
        resolve({ statusCode, redirected: statusCode >= 300 && statusCode < 400 })
      })
      response.on('error', (error) => {
        if (settled) return
        settled = true
        clearTimeout(timeout)
        reject(error)
      })
    })
    timeout = setTimeout(() => request.destroy(new Error('WEBHOOK_DELIVERY_TIMEOUT')), URL_FETCH_TIMEOUT_MS)
    request.on('error', (error) => {
      if (settled) return
      settled = true
      clearTimeout(timeout)
      reject(error)
    })
    request.end(body)
  })
}

function decodeHtml(value: string): string {
  const decodeCodePoint = (input: string, radix: number) => {
    const codePoint = Number.parseInt(input, radix)
    if (!Number.isSafeInteger(codePoint) || codePoint < 0 || codePoint > 0x10ffff
      || (codePoint >= 0xd800 && codePoint <= 0xdfff)) return ' '
    return String.fromCodePoint(codePoint)
  }
  return value
    .replace(/&nbsp;|&#160;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_match, number: string) => decodeCodePoint(number, 10))
    .replace(/&#x([0-9a-f]+);/gi, (_match, number: string) => decodeCodePoint(number, 16))
}

function metaContent(html: string, key: string): string {
  const tags = html.match(/<meta\b[^>]*>/gi) ?? []
  for (const tag of tags) {
    const name = /\b(?:name|property)\s*=\s*["']([^"']+)["']/i.exec(tag)?.[1]
    const content = /\bcontent\s*=\s*["']([^"']*)["']/i.exec(tag)?.[1]
    if (name?.toLowerCase() === key.toLowerCase() && content) return decodeHtml(content).trim()
  }
  return ''
}

function extractVisibleText(html: string): string {
  return decodeHtml(
    html
      .replace(/<(script|style|noscript|svg|template)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, ' ')
      .replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(/<(?:br|\/p|\/div|\/li|\/h[1-6]|\/tr|\/section)\b[^>]*>/gi, '\n')
      .replace(/<[^>]+>/g, ' ')
      .replace(/[ \t]+/g, ' ')
      .replace(/\n\s+/g, '\n'),
  ).replace(/\n{3,}/g, '\n\n').trim().slice(0, 100_000)
}

function validateInstagramProfile(url: URL): void {
  const hostname = hostnameOf(url)
  if (hostname !== 'instagram.com' && hostname !== 'www.instagram.com') {
    throw new Error('INSTAGRAM_HOST_REQUIRED')
  }
  const path = url.pathname.split('/').filter(Boolean)
  if (path.length !== 1 || /^(accounts|explore|direct|reels|stories|p)$/i.test(path[0] ?? '')) {
    throw new Error('PUBLIC_INSTAGRAM_PROFILE_REQUIRED')
  }
}

export function parseOnboardingHtml(html: string, url: string): FetchedOnboardingPage {
  const title = decodeHtml(/<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? '').trim()
  return {
    url,
    title: title.slice(0, 240),
    description: metaContent(html, 'description').slice(0, 500),
    openGraphTitle: metaContent(html, 'og:title').slice(0, 240),
    openGraphDescription: metaContent(html, 'og:description').slice(0, 500),
    text: extractVisibleText(html),
  }
}

export async function fetchOnboardingUrl(
  value: string,
  sourceType: 'website_url' | 'instagram_url' = 'website_url',
): Promise<FetchedOnboardingPage> {
  let safeTarget = await validatePublicHttpUrl(value)
  for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects += 1) {
    const { url, addresses } = safeTarget
    if (sourceType === 'instagram_url') validateInstagramProfile(url)
    const response = await readPage(url, addresses)
    if (response.statusCode >= 300 && response.statusCode < 400 && response.location) {
      if (redirects === MAX_REDIRECTS) throw new Error('TOO_MANY_URL_REDIRECTS')
      safeTarget = await resolveSafeRedirect(url, response.location)
      continue
    }
    const html = new TextDecoder().decode(response.body)
    return parseOnboardingHtml(html, url.toString())
  }
  throw new Error('TOO_MANY_URL_REDIRECTS')
}
