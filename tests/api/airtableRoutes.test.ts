import { describe, expect, it, vi } from 'vitest'
import { createApiApp, FixedWindowRateLimiter, type ApiServices } from '../../src/server/api/app'
import { createDefaultApiServices } from '../../src/server/api/services'

const organizationId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const accessToken = 'valid-token'

function createApp(
  role: 'owner' | 'viewer',
  airtableRpc: ApiServices['airtableRpc'] = vi.fn(async () => 'created-id'),
) {
  const defaults = createDefaultApiServices()
  return {
    rpc: airtableRpc,
    app: createApiApp({
      ...defaults,
      verifyAccessToken: async (token) => token === accessToken ? { userId: 'user-1', email: null } : null,
      getMembership: async (userId, orgId) => (
        userId === 'user-1' && orgId === organizationId ? { role } : null
      ),
      airtableRpc,
    }, new FixedWindowRateLimiter(100)),
  }
}

describe('Airtable Hono API routes', () => {
  it('authenticates and returns the tenant-scoped snapshot through the user RPC', async () => {
    const snapshot = { workspaces: [], bases: [], tables: [], fields: [], records: [], views: [] }
    const { app, rpc } = createApp('owner', vi.fn(async () => snapshot))
    const response = await app.request('/api/airtable/snapshot', {
      method: 'POST',
      headers: { authorization: `Bearer ${accessToken}`, 'content-type': 'application/json' },
      body: JSON.stringify({ organizationId }),
    })
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual(snapshot)
    expect(rpc).toHaveBeenCalledWith({
      accessToken,
      organizationId,
      operation: 'get_at_workspace_snapshot',
      args: {},
    })
  })

  it('validates operation-specific RPC arguments and denies viewers before mutation', async () => {
    const owner = createApp('owner')
    const invalid = await owner.app.request('/api/airtable/rpc', {
      method: 'POST',
      headers: { authorization: `Bearer ${accessToken}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        organizationId,
        operation: 'create_at_table',
        args: { p_base_id: 'not-a-uuid', p_name: 'Orders' },
      }),
    })
    expect(invalid.status).toBe(400)
    expect(owner.rpc).not.toHaveBeenCalled()

    const viewer = createApp('viewer')
    const forbidden = await viewer.app.request('/api/airtable/rpc', {
      method: 'POST',
      headers: { authorization: `Bearer ${accessToken}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        organizationId,
        operation: 'create_at_workspace',
        args: { p_name: 'Private' },
      }),
    })
    expect(forbidden.status).toBe(403)
    expect(viewer.rpc).not.toHaveBeenCalled()
  })

  it('forwards only validated calls with the authenticated tenant context', async () => {
    const { app, rpc } = createApp('owner')
    const response = await app.request('/api/airtable/rpc', {
      method: 'POST',
      headers: { authorization: `Bearer ${accessToken}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        organizationId,
        operation: 'create_at_workspace',
        args: { p_name: 'Workspace' },
      }),
    })
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ result: 'created-id' })
    expect(rpc).toHaveBeenCalledWith({
      accessToken,
      organizationId,
      operation: 'create_at_workspace',
      args: { p_name: 'Workspace' },
    })
  })
})
