import { afterEach, describe, expect, it, vi } from 'vitest'
import { callP2Api } from '../../src/lib/p2/live'

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('Airtable API failure diagnostics', () => {
  it('reports the HTTP status and HTML response type without exposing the body', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('<html>routing page</html>', {
      status: 404,
      headers: { 'content-type': 'text/html' },
    })))

    await expect(callP2Api('/api/airtable/snapshot', 'token', {}))
      .rejects.toThrow('API_REQUEST_FAILED:HTTP_404_HTML')
  })

  it('reports a safe server error code with its HTTP status', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json(
      { error: 'SUPABASE_SERVER_CONFIGURATION_REQUIRED' },
      { status: 503 },
    )))

    await expect(callP2Api('/api/airtable/snapshot', 'token', {}))
      .rejects.toThrow('API_REQUEST_FAILED:HTTP_503_SUPABASE_SERVER_CONFIGURATION_REQUIRED')
  })
})
