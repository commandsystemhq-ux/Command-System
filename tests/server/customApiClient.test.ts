import { describe, expect, it, vi } from 'vitest'
import {
  createCustomApiClient,
  type CustomApiTransport,
  type CustomApiClientOptions,
} from '../../src/server/automation/customApiClient'

const publicAddress = [{ address: '93.184.216.34', family: 4 }]
const makeUrlValidation = (
  resolveRedirect?: CustomApiClientOptions['urlValidation'] extends infer T
    ? T extends { resolveSafeRedirect: infer R } ? R : never
    : never,
) => ({
  validatePublicHttpUrl: vi.fn(async (value: string) => ({
    url: new URL(value),
    addresses: publicAddress,
  })),
  resolveSafeRedirect: resolveRedirect ?? vi.fn(async (current: string | URL, location: string) => ({
    url: new URL(location, current),
    addresses: publicAddress,
  })),
})

describe('custom API client', () => {
  it('pins validated addresses, allows only REST verbs, and injects secrets on the server', async () => {
    const transport = vi.fn<CustomApiTransport>(async (request) => {
      expect(request.addresses).toEqual(publicAddress)
      return { status: 200, headers: {}, body: '{"ok":true}' }
    })
    const client = createCustomApiClient({
      endpoint: 'https://api.example.test/v1/',
      secret: 'private-token',
      headers: { 'x-client': 'server-configured' },
      transport,
      urlValidation: makeUrlValidation(),
    })

    await client.request({ method: 'POST', path: 'items', body: { name: 'one' } })
    expect(transport).toHaveBeenCalledOnce()
    const sent = transport.mock.calls[0]?.[0]
    expect(sent?.headers.authorization).toBe('Bearer private-token')
    expect(sent?.headers['x-client']).toBe('server-configured')
    expect(sent?.url.hostname).toBe('api.example.test')
    await expect(client.request({ method: 'DELETE' as never })).rejects.toThrow('CUSTOM_API_METHOD_NOT_ALLOWED')
    expect(transport).toHaveBeenCalledOnce()
  })

  it('sends GraphQL query and variables only using POST', async () => {
    const transport = vi.fn<CustomApiTransport>(async (request) => ({
      status: 200,
      headers: {},
      body: new TextDecoder().decode(request.body),
    }))
    const client = createCustomApiClient({
      endpoint: 'https://93.184.216.34/graphql',
      transport,
    })
    const response = await client.graphql({
      query: 'query Item($id: ID!) { item(id: $id) { id } }',
      variables: { id: 'item-1' },
    })
    expect(transport.mock.calls[0]?.[0].method).toBe('POST')
    expect(JSON.parse(response.body)).toEqual({
      query: 'query Item($id: ID!) { item(id: $id) { id } }',
      variables: { id: 'item-1' },
    })
  })

  it('revalidates each redirect and blocks a private redirect target', async () => {
    const validation = makeUrlValidation(vi.fn(async () => {
      throw new Error('PRIVATE_URL_BLOCKED')
    }))
    const transport = vi.fn<CustomApiTransport>(async () => ({
      status: 302,
      headers: { location: 'http://127.0.0.1/admin' },
      body: '',
    }))
    const client = createCustomApiClient({
      endpoint: 'https://93.184.216.34/start',
      transport,
      urlValidation: validation,
    })
    await expect(client.request({ method: 'GET' })).rejects.toThrow('PRIVATE_URL_BLOCKED')
    expect(validation.validatePublicHttpUrl).toHaveBeenCalledOnce()
    expect(validation.resolveSafeRedirect).toHaveBeenCalledOnce()
    expect(transport).toHaveBeenCalledOnce()
  })

  it('revalidates and blocks a redirect to another origin before forwarding credentials', async () => {
    const transport = vi.fn<CustomApiTransport>()
      .mockResolvedValueOnce({
        status: 302,
        headers: { location: 'https://other.example.test/next' },
        body: '',
      })
    const client = createCustomApiClient({
      endpoint: 'https://api.example.test/start',
      secret: 'server-only',
      transport,
      urlValidation: makeUrlValidation(),
    })
    await expect(client.request({ method: 'GET' })).rejects.toThrow('CUSTOM_API_CROSS_ORIGIN_REDIRECT_BLOCKED')
    expect(transport.mock.calls[0]?.[0].headers.authorization).toBe('Bearer server-only')
    expect(transport).toHaveBeenCalledOnce()
  })

  it('enforces response and request body limits', async () => {
    const transport = vi.fn<CustomApiTransport>(async () => ({
      status: 200,
      headers: {},
      body: '12345',
    }))
    const client = createCustomApiClient({
      endpoint: 'https://93.184.216.34/',
      maxBodyBytes: 4,
      transport,
    })
    await expect(client.request({ method: 'POST', body: '12345' }))
      .rejects.toThrow('CUSTOM_API_BODY_TOO_LARGE')
    await expect(client.request({ method: 'GET' })).rejects.toThrow('CUSTOM_API_BODY_TOO_LARGE')
  })
})
