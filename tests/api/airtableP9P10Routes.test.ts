import { createHash } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { createApiApp, FixedWindowRateLimiter } from '../../src/server/api/app'
import { ApiError } from '../../src/server/api/errors'

const baseId = '81000000-0000-4000-8000-000000000001'
const tableId = '82000000-0000-4000-8000-000000000001'
const recordId = '83000000-0000-4000-8000-000000000001'
const token = `cs_pat_${'a'.repeat(43)}`
const tokenHash = createHash('sha256').update(token).digest('hex')

function createPublicApi(overrides: {
  getPublicApiRecords?: (input: {
    tokenHash: string
    baseId: string
    tableId: string
    limit: number
    filterFieldId: string | null
    filterValue: string | null
    sortFieldId: string | null
    sortDirection: 'asc'|'desc'
    afterValue: string | null
    afterId: string | null
  }) => Promise<unknown>
  mutatePublicApiRecord?: (input: {
    tokenHash: string
    baseId: string
    tableId: string
    recordId: string | null
    action: 'create'|'patch'|'delete'
    cells: Record<string, unknown>
  }) => Promise<string>
} = {}, rateLimit = 120) {
  const authenticatePersonalToken = vi.fn(async (hash: string) => hash === tokenHash ? {
    tokenId: recordId, organizationId: '84000000-0000-4000-8000-000000000001',
    baseId, scopes: ['read','write'], createdBy: null,
  } : null)
  const getPublicApiRecords = overrides.getPublicApiRecords ?? vi.fn(async () => [])
  const mutatePublicApiRecord = overrides.mutatePublicApiRecord ?? vi.fn(async () => recordId)
  const app = createApiApp({
    authenticatePersonalToken,
    getPublicApiRecords,
    mutatePublicApiRecord,
  }, new FixedWindowRateLimiter(100), new FixedWindowRateLimiter(rateLimit))
  return { app, authenticatePersonalToken, getPublicApiRecords, mutatePublicApiRecord }
}

describe('Batch 3-B public records API', () => {
  it('hashes bearer tokens server-side and returns cursor pages without internal cursor fields', async () => {
    const fieldId = '85000000-0000-4000-8000-000000000001'
    const list = vi.fn(async () => [
      { id: recordId, cells: { [fieldId]: 'one' }, sort_value: 'one' },
      { id: '83000000-0000-4000-8000-000000000002', cells: { [fieldId]: 'two' }, sort_value: 'two' },
    ])
    const { app, authenticatePersonalToken, getPublicApiRecords } = createPublicApi({ getPublicApiRecords: list })
    const response = await app.request(
      `/api/v1/bases/${baseId}/tables/${tableId}/records?limit=1&filterFieldId=${fieldId}&filterValue=one&sortFieldId=${fieldId}&sortDirection=desc`,
      { headers: { authorization: `Bearer ${token}` } },
    )
    expect(response.status).toBe(200)
    const body = await response.json() as { items: Array<Record<string, unknown>>; nextCursor: string | null }
    expect(body.items).toEqual([{ id: recordId, cells: { [fieldId]: 'one' } }])
    expect(body.nextCursor).toBeTruthy()
    expect(getPublicApiRecords).toHaveBeenCalledWith(expect.objectContaining({
      tokenHash, baseId, tableId, limit: 1, filterFieldId: fieldId,
      filterValue: 'one', sortFieldId: fieldId, sortDirection: 'desc',
    }))
    expect(authenticatePersonalToken).toHaveBeenCalledWith(tokenHash)
  })

  it('uses the token-scoped mutation service and returns soft-delete confirmation', async () => {
    const mutate = vi.fn(async () => recordId)
    const { app, mutatePublicApiRecord } = createPublicApi({ mutatePublicApiRecord: mutate })
    const post = await app.request(`/api/v1/bases/${baseId}/tables/${tableId}/records`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ cells: { title: 'Requested value' } }),
    })
    expect(post.status).toBe(201)
    expect(await post.json()).toEqual({ id: recordId })
    const deleted = await app.request(`/api/v1/bases/${baseId}/tables/${tableId}/records/${recordId}`, {
      method: 'DELETE',
      headers: { authorization: `Bearer ${token}` },
    })
    expect(deleted.status).toBe(200)
    expect(await deleted.json()).toEqual({ id: recordId, deleted: true })
    expect(mutatePublicApiRecord).toHaveBeenNthCalledWith(1, expect.objectContaining({
      action: 'create', tokenHash, cells: { title: 'Requested value' },
    }))
    expect(mutatePublicApiRecord).toHaveBeenNthCalledWith(2, expect.objectContaining({
      action: 'delete', recordId,
    }))
  })

  it('rejects invalid credentials, scopes, cross-base access, cursors, and rate-limited requests', async () => {
    const { app } = createPublicApi({
      getPublicApiRecords: async () => { throw new ApiError(403, 'FORBIDDEN') },
    }, 1)
    expect((await app.request(`/api/v1/bases/${baseId}/tables/${tableId}/records`)).status).toBe(401)
    const denied = await app.request(`/api/v1/bases/${baseId}/tables/${tableId}/records`, {
      headers: { authorization: `Bearer ${token}` },
    })
    expect(denied.status).toBe(403)
    const limited = await app.request(`/api/v1/bases/${baseId}/tables/${tableId}/records`, {
      headers: { authorization: `Bearer ${token}` },
    })
    expect(limited.status).toBe(429)
    expect(limited.headers.get('retry-after')).toBe('60')

    const badCursorApp = createPublicApi()
    const badCursor = await badCursorApp.app.request(
      `/api/v1/bases/${baseId}/tables/${tableId}/records?cursor=not-a-cursor`,
      { headers: { authorization: `Bearer ${token}` } },
    )
    expect(badCursor.status).toBe(400)
    const crossBase = createPublicApi({
      getPublicApiRecords: async () => { throw new ApiError(404, 'NOT_FOUND') },
    })
    const crossBaseResponse = await crossBase.app.request(
      `/api/v1/bases/81000000-0000-4000-8000-000000000002/tables/${tableId}/records`,
      { headers: { authorization: `Bearer ${token}` } },
    )
    expect(crossBaseResponse.status).toBe(404)
  })
})
