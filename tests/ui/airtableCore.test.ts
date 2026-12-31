import { describe, expect, it } from 'vitest'
import { airtableRpcArguments } from '../../src/lib/airtable/schemas'
import { fractionalIndexBetween, rebalanceFractionalIndexes } from '../../src/lib/airtable/fractionalIndex'

describe('Airtable shared contracts', () => {
  it('creates lexicographically ordered fractional positions and rebalances without collisions', () => {
    const first = fractionalIndexBetween(null, null)
    const before = fractionalIndexBetween(null, first)
    const after = fractionalIndexBetween(first, null)
    expect(before < first && first < after).toBe(true)
    expect(new Set(rebalanceFractionalIndexes(20)).size).toBe(20)
    expect(() => fractionalIndexBetween(first, fractionalIndexBetween(first, fractionalIndexBetween(first, null))))
      .not.toThrow()
    expect(() => fractionalIndexBetween(first, first)).toThrow('POSITION_BOUNDS_INVALID')
  })

  it('rejects malformed or unknown mutation payload fields before they reach the RPC', () => {
    expect(airtableRpcArguments.create_at_table.safeParse({
      p_base_id: 'not-a-uuid',
      p_name: 'Orders',
      p_is_admin: true,
    }).success).toBe(false)
    expect(airtableRpcArguments.create_at_field.safeParse({
      p_table_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      p_name: 'Status',
      p_field_type: 'untrusted_type',
    }).success).toBe(false)
  })
})
