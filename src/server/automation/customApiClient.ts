import { request as httpRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'
import {
  resolveSafeRedirect,
  validatePublicHttpUrl,
} from '../onboarding/urlFetcher'

export const CUSTOM_API_MAX_BODY_BYTES = 1_000_000
export const CUSTOM_API_TIMEOUT_MS = 8_000
const MAX_REDIRECTS = 3

export type CustomApiMethod = 'GET' | 'POST' | 'PUT' | 'PATCH'
type ResolvedAddress = { address: string; family: number }

export interface CustomApiRequest {
  method: CustomApiMethod
  path?: string
  body?: unknown
}

export interface CustomGraphqlRequest {
  query: string
  variables?: Record<string, unknown>
  path?: string
}

export interface CustomApiResponse {
  status: number
  headers: Record<string, string>
  body: string
}

export interface CustomApiTransportRequest {
  url: URL
  addresses: ResolvedAddress[]
  method: CustomApiMethod
  headers: Record<string, string>
  body: Uint8Array
  timeoutMs: number
  maxBodyBytes: number
}

export type CustomApiTransport = (
  input: CustomApiTransportRequest,
) => Promise<CustomApiResponse>

export interface CustomApiClientOptions {
  endpoint: string
  secret?: string
  secretHeader?: string
  secretPrefix?: string
  headers?: Record<string, string>
  timeoutMs?: number
  maxBodyBytes?: number
  transport?: CustomApiTransport
  urlValidation?: {
    validatePublicHttpUrl: typeof validatePublicHttpUrl
    resolveSafeRedirect: typeof resolveSafeRedirect
  }
}

function headersToRecord(headers: import('node:http').IncomingHttpHeaders): Record<string, string> {
  const result: Record<string, string> = {}
  for (const [name, value] of Object.entries(headers)) {
    if (typeof value === 'string') result[name.toLowerCase()] = value
    else if (Array.isArray(value)) result[name.toLowerCase()] = value.join(', ')
  }
  return result
}

const pinnedRequest: CustomApiTransport = (input) => new Promise((resolve, reject) => {
  const selected = input.addresses[0]
  if (!selected) {
    reject(new Error('CUSTOM_API_DNS_LOOKUP_FAILED'))
    return
  }
  const requester = input.url.protocol === 'https:' ? httpsRequest : httpRequest
  let settled = false
  const request = requester(input.url, {
    method: input.method,
    headers: input.headers,
    lookup: (_hostname, _options, callback) => {
      callback(null, selected.address, selected.family)
    },
  }, (response) => {
    const chunks: Buffer[] = []
    let totalBytes = 0
    response.on('data', (chunk: Buffer | string) => {
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      totalBytes += bytes.byteLength
      if (totalBytes > input.maxBodyBytes) {
        request.destroy(new Error('CUSTOM_API_BODY_TOO_LARGE'))
        return
      }
      chunks.push(bytes)
    })
    response.on('end', () => {
      if (settled) return
      settled = true
      resolve({
        status: response.statusCode ?? 0,
        headers: headersToRecord(response.headers),
        body: Buffer.concat(chunks).toString('utf8'),
      })
    })
    response.on('error', (error) => {
      if (settled) return
      settled = true
      reject(error)
    })
  })
  const timeout = setTimeout(() => request.destroy(new Error('CUSTOM_API_TIMEOUT')), input.timeoutMs)
  request.on('close', () => clearTimeout(timeout))
  request.on('error', (error) => {
    if (settled) return
    settled = true
    clearTimeout(timeout)
    reject(error)
  })
  request.end(input.body)
})

function validHeaders(input: Record<string, string> | undefined): Record<string, string> {
  const headers: Record<string, string> = {}
  for (const [name, value] of Object.entries(input ?? {})) {
    if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(name)
      || /^(host|content-length|connection|transfer-encoding|proxy-authorization)$/i.test(name)
      || /[\r\n]/.test(value)) {
      throw new Error('CUSTOM_API_HEADERS_INVALID')
    }
    headers[name.toLowerCase()] = value
  }
  return headers
}

function targetUrl(endpoint: URL, path?: string): URL {
  if (path === undefined || path === '') return new URL(endpoint)
  if (/^[a-z][a-z\d+.-]*:/i.test(path) || path.startsWith('//')) {
    throw new Error('CUSTOM_API_PATH_INVALID')
  }
  let target: URL
  try {
    target = new URL(path, endpoint)
  } catch {
    throw new Error('CUSTOM_API_PATH_INVALID')
  }
  if (target.origin !== endpoint.origin || target.username || target.password) {
    throw new Error('CUSTOM_API_PATH_INVALID')
  }
  return target
}

export function createCustomApiClient(options: CustomApiClientOptions) {
  if (!options.endpoint) throw new Error('CUSTOM_API_ENDPOINT_REQUIRED')
  const endpoint = new URL(options.endpoint)
  const timeoutMs = options.timeoutMs ?? CUSTOM_API_TIMEOUT_MS
  const maxBodyBytes = options.maxBodyBytes ?? CUSTOM_API_MAX_BODY_BYTES
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1
    || !Number.isSafeInteger(maxBodyBytes) || maxBodyBytes < 1
    || maxBodyBytes > CUSTOM_API_MAX_BODY_BYTES) {
    throw new Error('CUSTOM_API_LIMITS_INVALID')
  }
  const configuredHeaders = validHeaders(options.headers)
  const secretHeader = options.secretHeader ?? 'authorization'
  if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(secretHeader)
    || /^(host|content-length|connection|transfer-encoding|proxy-authorization)$/i.test(secretHeader)) {
    throw new Error('CUSTOM_API_HEADERS_INVALID')
  }
  const transport = options.transport ?? pinnedRequest
  const urlValidation = options.urlValidation ?? {
    validatePublicHttpUrl,
    resolveSafeRedirect,
  }
  const secretValue = !options.secret
    ? undefined
    : `${options.secretPrefix ?? 'Bearer '}${options.secret}`

  const send = async (
    urlValue: URL,
    method: CustomApiMethod,
    body: Uint8Array,
    headers: Record<string, string>,
  ): Promise<CustomApiResponse> => {
    let safeTarget = await urlValidation.validatePublicHttpUrl(urlValue.toString())
    const requestHeaders = { ...headers }
    if (secretValue !== undefined) requestHeaders[secretHeader.toLowerCase()] = secretValue
    for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects += 1) {
      const { url, addresses } = safeTarget
      const response = await transport({
        url,
        addresses,
        method,
        headers: requestHeaders,
        body,
        timeoutMs,
        maxBodyBytes,
      })
      if (new TextEncoder().encode(response.body).byteLength > maxBodyBytes) {
        throw new Error('CUSTOM_API_BODY_TOO_LARGE')
      }
      const location = response.headers.location
      if (response.status < 300 || response.status >= 400 || !location) return response
      if (redirects === MAX_REDIRECTS) throw new Error('CUSTOM_API_TOO_MANY_REDIRECTS')
      const next = await urlValidation.resolveSafeRedirect(url, location)
      if (next.url.origin !== url.origin) {
        throw new Error('CUSTOM_API_CROSS_ORIGIN_REDIRECT_BLOCKED')
      }
      safeTarget = next
    }
    throw new Error('CUSTOM_API_TOO_MANY_REDIRECTS')
  }

  return {
    async request(input: CustomApiRequest): Promise<CustomApiResponse> {
      if (!['GET', 'POST', 'PUT', 'PATCH'].includes(input.method)) {
        throw new Error('CUSTOM_API_METHOD_NOT_ALLOWED')
      }
      const url = targetUrl(endpoint, input.path)
      const hasBody = input.body !== undefined
      if (input.method === 'GET' && hasBody) throw new Error('CUSTOM_API_GET_BODY_NOT_ALLOWED')
      let body = new Uint8Array()
      const headers = { ...configuredHeaders }
      if (hasBody) {
        const serialized = JSON.stringify(input.body)
        body = new TextEncoder().encode(serialized)
        if (body.byteLength > maxBodyBytes) throw new Error('CUSTOM_API_BODY_TOO_LARGE')
        headers['content-type'] = 'application/json'
      }
      return send(url, input.method, body, headers)
    },
    async graphql(input: CustomGraphqlRequest): Promise<CustomApiResponse> {
      if (typeof input.query !== 'string' || input.query.trim() === ''
        || (input.variables !== undefined
          && (!input.variables || typeof input.variables !== 'object' || Array.isArray(input.variables)))) {
        throw new Error('CUSTOM_API_GRAPHQL_INPUT_INVALID')
      }
      const body = new TextEncoder().encode(JSON.stringify({
        query: input.query,
        ...(input.variables === undefined ? {} : { variables: input.variables }),
      }))
      if (body.byteLength > maxBodyBytes) throw new Error('CUSTOM_API_BODY_TOO_LARGE')
      return send(
        targetUrl(endpoint, input.path),
        'POST',
        body,
        { ...configuredHeaders, 'content-type': 'application/json' },
      )
    },
  }
}
