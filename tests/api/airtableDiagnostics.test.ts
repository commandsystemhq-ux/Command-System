import { afterEach, describe, expect, it, vi } from 'vitest'
import { createDefaultApiServices } from '../../src/server/api/services'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

describe('Airtable schema diagnostics', () => {
  it('identifies an RPC function missing from the deployed database schema', async () => {
    vi.stubEnv('VITE_SUPABASE_URL', 'https://project.supabase.co')
    vi.stubEnv('VITE_SUPABASE_ANON_KEY', 'public-test-key')
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({
      code: 'PGRST202',
      message: 'Could not find function in schema cache',
      details: '',
      hint: '',
    }, { status: 404 })))

    await expect(createDefaultApiServices().airtableRpc({
      accessToken: 'session-token',
      organizationId: '00000000-0000-4000-8000-000000000001',
      operation: 'get_at_workspace_snapshot',
      args: {},
    })).rejects.toThrow('AIRTABLE_SCHEMA_NOT_DEPLOYED')
  })
})
