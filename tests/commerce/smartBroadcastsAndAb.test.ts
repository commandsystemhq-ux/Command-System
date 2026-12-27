import { describe, expect, it } from 'vitest'
import {
  assignExperimentVariant,
  assignmentBucket,
  assignVariant,
  effectiveSplitPct,
  evaluateExperiment,
  md5Hex,
} from '../../src/lib/commerce/abTesting'
import {
  buildBroadcastPlan,
  isInQuietHours,
  nextAllowedTime,
  parseSegmentFilter,
  pickDueBatch,
  renderBroadcastTemplate,
  segmentAudience,
  type AudienceContact,
} from '../../src/lib/commerce/smartBroadcasts'

function contact(overrides: Partial<AudienceContact> & { recordId: string }): AudienceContact {
  return {
    name: null,
    phone: `+9665000${overrides.recordId.padStart(5, '0')}`,
    stage: null,
    leadTemperature: null,
    dialect: null,
    branchCode: null,
    tags: [],
    optedOut: false,
    fields: {},
    ...overrides,
  }
}

function contacts(count: number): AudienceContact[] {
  return Array.from({ length: count }, (_, index) => contact({ recordId: String(index + 1).padStart(4, '0'), name: `عميل ${index + 1}` }))
}

const at = (iso: string) => new Date(iso)

describe('quiet hours', () => {
  it('handles the midnight wrap in Asia/Riyadh with inclusive start and exclusive end', () => {
    const check = (iso: string) => isInQuietHours(at(iso), 'Asia/Riyadh', '22:00', '09:00')
    expect(check('2026-06-01T18:59:59Z')).toBe(false) // 21:59:59
    expect(check('2026-06-01T19:00:00Z')).toBe(true) // 22:00 start inclusive
    expect(check('2026-06-01T23:30:00Z')).toBe(true) // 02:30
    expect(check('2026-06-02T05:59:59Z')).toBe(true) // 08:59:59
    expect(check('2026-06-02T06:00:00Z')).toBe(false) // 09:00 end exclusive
    expect(check('2026-06-02T09:00:00Z')).toBe(false) // noon
  })

  it('handles Africa/Cairo in winter (UTC+2)', () => {
    const check = (iso: string) => isInQuietHours(at(iso), 'Africa/Cairo', '22:00', '09:00')
    expect(check('2026-01-15T19:59:00Z')).toBe(false) // 21:59
    expect(check('2026-01-15T20:00:00Z')).toBe(true) // 22:00
    expect(check('2026-01-16T06:59:00Z')).toBe(true) // 08:59
    expect(check('2026-01-16T07:00:00Z')).toBe(false) // 09:00
  })

  it('handles Asia/Dubai (UTC+4)', () => {
    const check = (iso: string) => isInQuietHours(at(iso), 'Asia/Dubai', '22:00', '09:00')
    expect(check('2026-03-10T17:59:00Z')).toBe(false)
    expect(check('2026-03-10T18:00:00Z')).toBe(true)
    expect(check('2026-03-11T04:59:00Z')).toBe(true)
    expect(check('2026-03-11T05:00:00Z')).toBe(false)
  })

  it('handles Europe/Madrid summer time (CEST) and winter time (CET)', () => {
    const summer = (iso: string) => isInQuietHours(at(iso), 'Europe/Madrid', '22:00', '09:00')
    expect(summer('2026-07-15T19:59:00Z')).toBe(false) // 21:59 CEST
    expect(summer('2026-07-15T20:00:00Z')).toBe(true) // 22:00 CEST
    expect(summer('2026-07-16T06:59:00Z')).toBe(true) // 08:59 CEST
    expect(summer('2026-07-16T07:00:00Z')).toBe(false) // 09:00 CEST

    const winter = (iso: string) => isInQuietHours(at(iso), 'Europe/Madrid', '22:00', '09:00')
    expect(winter('2026-01-15T20:59:00Z')).toBe(false) // 21:59 CET
    expect(winter('2026-01-15T21:00:00Z')).toBe(true) // 22:00 CET
    expect(winter('2026-01-16T07:59:00Z')).toBe(true) // 08:59 CET
    expect(winter('2026-01-16T08:00:00Z')).toBe(false) // 09:00 CET
  })

  it('supports same-day windows, disabled windows and equal bounds', () => {
    expect(isInQuietHours(at('2026-06-01T10:00:00Z'), 'Asia/Riyadh', '13:00', '15:00')).toBe(true) // 13:00
    expect(isInQuietHours(at('2026-06-01T12:00:00Z'), 'Asia/Riyadh', '13:00', '15:00')).toBe(false) // 15:00
    expect(isInQuietHours(at('2026-06-01T10:00:00Z'), 'Asia/Riyadh', null, '09:00')).toBe(false)
    expect(isInQuietHours(at('2026-06-01T10:00:00Z'), 'Asia/Riyadh', '22:00', null)).toBe(false)
    expect(isInQuietHours(at('2026-06-01T10:00:00Z'), 'Asia/Riyadh', '13:00', '13:00')).toBe(false)
  })

  it('throws INVALID_TIMEZONE for unknown zones', () => {
    expect(() => isInQuietHours(new Date(), 'Mars/Olympus', '22:00', '09:00')).toThrow('INVALID_TIMEZONE')
    expect(() => nextAllowedTime(new Date(), 'Nope', '22:00', '09:00')).toThrow('INVALID_TIMEZONE')
  })

  it('nextAllowedTime lands exactly at the window end', () => {
    expect(nextAllowedTime(at('2026-06-01T20:30:45Z'), 'Asia/Riyadh', '22:00', '09:00').toISOString()).toBe('2026-06-02T06:00:00.000Z')
    expect(nextAllowedTime(at('2026-06-01T02:10:30Z'), 'Asia/Riyadh', '22:00', '09:00').toISOString()).toBe('2026-06-01T06:00:00.000Z')
    expect(nextAllowedTime(at('2026-03-10T19:00:00Z'), 'Asia/Dubai', '22:00', '09:00').toISOString()).toBe('2026-03-11T05:00:00.000Z')
    expect(nextAllowedTime(at('2026-07-15T21:00:00Z'), 'Europe/Madrid', '22:00', '09:00').toISOString()).toBe('2026-07-16T07:00:00.000Z')
    expect(nextAllowedTime(at('2026-01-15T22:30:00Z'), 'Europe/Madrid', '22:00', '09:00').toISOString()).toBe('2026-01-16T08:00:00.000Z')
    expect(nextAllowedTime(at('2026-01-15T20:00:00Z'), 'Africa/Cairo', '22:00', '09:00').toISOString()).toBe('2026-01-16T07:00:00.000Z')
  })

  it('nextAllowedTime returns the same instant when allowed and is DST-safe across the spring switch', () => {
    const allowed = at('2026-06-01T10:00:00Z')
    expect(nextAllowedTime(allowed, 'Asia/Riyadh', '22:00', '09:00')).toBe(allowed)
    // 23:30 CET on 28 March; 09:00 on 29 March is already CEST (UTC+2).
    const result = nextAllowedTime(at('2026-03-28T22:30:00Z'), 'Europe/Madrid', '22:00', '09:00')
    expect(result.toISOString()).toBe('2026-03-29T07:00:00.000Z')
    expect(isInQuietHours(result, 'Europe/Madrid', '22:00', '09:00')).toBe(false)
    expect(isInQuietHours(new Date(result.getTime() - 60_000), 'Europe/Madrid', '22:00', '09:00')).toBe(true)
  })
})

describe('segmentAudience / parseSegmentFilter', () => {
  const audience: AudienceContact[] = [
    contact({ recordId: '1', stage: 'New', leadTemperature: 'hot', dialect: 'Gulf', branchCode: 'RUH', tags: ['VIP'] }),
    contact({ recordId: '2', stage: 'won', leadTemperature: 'warm', dialect: 'egyptian', branchCode: 'CAI', tags: ['promo'] }),
    contact({ recordId: '3', stage: 'new', leadTemperature: 'cold', dialect: 'gulf', branchCode: 'ruh', tags: [] }),
    contact({ recordId: '4', stage: 'new', leadTemperature: 'hot', optedOut: true }),
    contact({ recordId: '5', stage: 'new', leadTemperature: 'hot', phone: '   ' }),
    contact({ recordId: '6', stage: 'new', leadTemperature: 'hot', phone: null, optedOut: true }),
  ]

  it('filters by stage, temperature, dialect, branch and tag (case-insensitive)', () => {
    const ids = (filter: Parameters<typeof segmentAudience>[1]) => segmentAudience(audience, filter).eligible.map((item) => item.recordId)
    expect(ids({ stages: ['NEW'] })).toEqual(['1', '3'])
    expect(ids({ leadTemperatures: ['hot'] })).toEqual(['1'])
    expect(ids({ dialects: ['GULF'] })).toEqual(['1', '3'])
    expect(ids({ branchCodes: ['RUH'] })).toEqual(['1', '3'])
    expect(ids({ tags: ['vip', 'promo'] })).toEqual(['1', '2'])
    expect(ids({ stages: ['new'], leadTemperatures: ['hot'], tags: ['vip'] })).toEqual(['1'])
    expect(ids({})).toEqual(['1', '2', '3'])
  })

  it('never makes opted-out contacts eligible and reports contacts without phone', () => {
    const result = segmentAudience(audience, { stages: ['new'], leadTemperatures: ['hot'] })
    expect(result.eligible.map((item) => item.recordId)).toEqual(['1'])
    expect(result.optedOut.map((item) => item.recordId)).toEqual(['4', '6'])
    expect(result.withoutPhone.map((item) => item.recordId)).toEqual(['5'])
    expect(result.excluded).toBe(2)
  })

  it('parses filters tolerantly and accepts snake_case', () => {
    expect(parseSegmentFilter(null)).toEqual({})
    expect(parseSegmentFilter('x')).toEqual({})
    expect(parseSegmentFilter([1, 2])).toEqual({})
    expect(parseSegmentFilter({ stages: 5, tags: 'vip' })).toEqual({})
    expect(
      parseSegmentFilter({ stages: ['new'], lead_temperatures: ['HOT', 'lava'], branch_codes: ['RUH'], dialects: [], tags: ['vip'], extra: 1 }),
    ).toEqual({ stages: ['new'], leadTemperatures: ['hot'], branchCodes: ['RUH'], tags: ['vip'] })
    expect(parseSegmentFilter({ leadTemperatures: ['warm'], branchCodes: ['CAI'] })).toEqual({ leadTemperatures: ['warm'], branchCodes: ['CAI'] })
  })
})

describe('renderBroadcastTemplate', () => {
  it('substitutes variables case-insensitively with spacing tolerance', () => {
    expect(renderBroadcastTemplate('مرحباً {{name}}، {{ Product }} متاح', { NAME: 'سارة', product: 'العطر' })).toBe('مرحباً سارة، العطر متاح')
  })

  it('uses built-in and custom fallbacks and removes unknown placeholders', () => {
    expect(renderBroadcastTemplate('{{name}} - {{product}} - {{branch}} - [{{price}}]', {})).toBe('عميلنا العزيز - منتجاتنا - فرعنا - []')
    expect(renderBroadcastTemplate('{{name}}', { name: '  ' }, { name: 'ضيفنا' })).toBe('ضيفنا')
    expect(renderBroadcastTemplate('a{{unknown}}b {{ other_1 }}c', {})).toBe('ab c')
  })

  it('strips scripts, html tags and control characters', () => {
    const rendered = renderBroadcastTemplate('Hi<script>alert(1)</script> <b>there</b>\u0000\u0007\u200B\u202E!\u0085', {})
    expect(rendered).toBe('Hi there!')
    expect(renderBroadcastTemplate('x {{name}}', { name: '<img src=x onerror=1>Ali\u0001' })).toBe('x Ali')
    expect(renderBroadcastTemplate('a < b and c > d', {})).toBe('a < b and c > d')
  })

  it('keeps newlines and tabs but collapses runs of 3+ newlines and trims', () => {
    expect(renderBroadcastTemplate('\n\n a\r\n\r\n\r\n\r\nb\tc \n', {})).toBe('a\n\nb\tc')
  })

  it('never re-expands placeholders that appear inside substituted values', () => {
    expect(renderBroadcastTemplate('{{name}}', { name: '{{product}}', product: 'X' })).toBe('{{product}}')
    expect(renderBroadcastTemplate('{{name}} {{product}}', { name: '{{ {{product}} }}' })).toBe('{{ {{product}} }} منتجاتنا')
  })

  it('caps substituted values at 200 characters', () => {
    expect(renderBroadcastTemplate('{{name}}', { name: 'x'.repeat(500) })).toHaveLength(200)
  })
})

describe('buildBroadcastPlan', () => {
  const baseInput = {
    filter: {},
    templateBody: 'مرحباً {{name}}',
    quietHoursStart: '22:00',
    quietHoursEnd: '09:00',
    timezone: 'Asia/Riyadh',
    maxPerMinute: 10,
    startAt: at('2026-06-01T10:00:00Z'), // 13:00 Riyadh
    seed: 'campaign-1',
  }

  function perMinute(dates: (Date | null)[]): Map<number, number> {
    const counts = new Map<number, number>()
    for (const date of dates) {
      if (!date) continue
      const minute = Math.floor(date.getTime() / 60_000)
      counts.set(minute, (counts.get(minute) ?? 0) + 1)
    }
    return counts
  }

  it('never exceeds maxPerMinute in any clock minute and personalizes bodies', () => {
    const plan = buildBroadcastPlan({ ...baseInput, contacts: contacts(25) })
    expect(plan.recipients).toHaveLength(25)
    const counts = perMinute(plan.recipients.map((item) => item.scheduledFor))
    expect(Math.max(...counts.values())).toBeLessThanOrEqual(10)
    expect([...counts.values()].sort((a, b) => b - a)).toEqual([10, 10, 5])
    expect(plan.recipients.every((item) => item.status === 'pending')).toBe(true)
    expect(plan.recipients.find((item) => item.recordId === '0001')?.renderedBody).toBe('مرحباً عميل 1')
    expect(plan.stats).toMatchObject({ audience: 25, eligible: 25, optedOut: 0, withoutPhone: 0, deferredQuietHours: 0, estimatedMinutes: 3 })
    expect(plan.stats.firstSendAt?.getTime()).toBeGreaterThanOrEqual(baseInput.startAt.getTime())
    expect(plan.stats.lastSendAt?.getTime()).toBeLessThan(baseInput.startAt.getTime() + 3 * 60_000)
  })

  it('is deterministic across runs and changes with the seed', () => {
    const a = buildBroadcastPlan({ ...baseInput, contacts: contacts(25) })
    const b = buildBroadcastPlan({ ...baseInput, contacts: [...contacts(25)].reverse() })
    expect(b).toEqual(a)
    const other = buildBroadcastPlan({ ...baseInput, seed: 'campaign-2', contacts: contacts(25) })
    const times = (plan: typeof a) => plan.recipients.map((item) => item.scheduledFor?.getTime())
    expect(times(other)).not.toEqual(times(a))
  })

  it('rounds startAt up to the next minute and keeps jitter inside the minute', () => {
    const plan = buildBroadcastPlan({ ...baseInput, startAt: at('2026-06-01T10:00:20Z'), contacts: contacts(5) })
    const base = at('2026-06-01T10:01:00Z').getTime()
    for (const item of plan.recipients) {
      const offset = (item.scheduledFor as Date).getTime() - base
      expect(offset).toBeGreaterThanOrEqual(0)
      expect(offset).toBeLessThanOrEqual(50_000)
    }
  })

  it('defers slots inside quiet hours to the window end and keeps the rate cap', () => {
    const plan = buildBroadcastPlan({ ...baseInput, startAt: at('2026-06-01T18:58:00Z'), contacts: contacts(35) }) // 21:58 local
    const statuses = plan.recipients.map((item) => item.status)
    expect(statuses.filter((status) => status === 'pending')).toHaveLength(25)
    expect(statuses.filter((status) => status === 'deferred_quiet_hours')).toHaveLength(10)
    expect(plan.stats.deferredQuietHours).toBe(10)
    for (const item of plan.recipients) {
      expect(isInQuietHours(item.scheduledFor as Date, 'Asia/Riyadh', '22:00', '09:00')).toBe(false)
    }
    const deferred = plan.recipients.filter((item) => item.status === 'deferred_quiet_hours')
    const firstDeferredMinute = Math.min(...deferred.map((item) => Math.floor((item.scheduledFor as Date).getTime() / 60_000)))
    expect(firstDeferredMinute * 60_000).toBe(at('2026-06-02T06:00:00Z').getTime())
    expect(Math.max(...perMinute(plan.recipients.map((item) => item.scheduledFor)).values())).toBeLessThanOrEqual(10)
  })

  it('skips opted-out contacts and excludes contacts without phone', () => {
    const list = [
      contact({ recordId: '1' }),
      contact({ recordId: '2', optedOut: true }),
      contact({ recordId: '3', phone: null }),
      contact({ recordId: '4', phone: '  ' }),
      contact({ recordId: '5', optedOut: true, phone: null }),
    ]
    const plan = buildBroadcastPlan({ ...baseInput, contacts: list })
    expect(plan.stats).toMatchObject({ audience: 5, eligible: 1, optedOut: 2, withoutPhone: 2 })
    const optedOut = plan.recipients.find((item) => item.recordId === '2')
    expect(optedOut).toMatchObject({ status: 'skipped_opt_out', scheduledFor: null })
    expect(optedOut?.renderedBody).toBe('مرحباً عميلنا العزيز')
    expect(plan.recipients.map((item) => item.recordId).sort()).toEqual(['1', '2'])
    expect(plan.recipients.filter((item) => item.status !== 'skipped_opt_out')).toHaveLength(1)
  })

  it('applies segment filters, custom variables and fallbacks', () => {
    const list = [
      contact({ recordId: '1', stage: 'new', name: 'منى', fields: { product: 'عطر' } }),
      contact({ recordId: '2', stage: 'won', name: 'أحمد' }),
    ]
    const plan = buildBroadcastPlan({
      ...baseInput,
      contacts: list,
      filter: { stages: ['NEW'] },
      templateBody: '{{name}} / {{product}}',
      variablesFor: (item) => ({ name: item.name ?? undefined, product: item.fields.product }),
      fallbacks: { product: 'عروضنا' },
    })
    expect(plan.recipients).toHaveLength(1)
    expect(plan.recipients[0].renderedBody).toBe('منى / عطر')
  })

  it('throws INVALID_RATE_LIMIT for invalid rates', () => {
    for (const maxPerMinute of [0, -1, 1.5, Number.NaN]) {
      expect(() => buildBroadcastPlan({ ...baseInput, maxPerMinute, contacts: contacts(2) })).toThrow('INVALID_RATE_LIMIT')
    }
  })

  it('returns an empty plan for an empty audience', () => {
    const plan = buildBroadcastPlan({ ...baseInput, contacts: [] })
    expect(plan.recipients).toEqual([])
    expect(plan.stats).toMatchObject({ eligible: 0, firstSendAt: null, lastSendAt: null, estimatedMinutes: 0 })
  })
})

describe('pickDueBatch', () => {
  const options = { timezone: 'Asia/Riyadh', quietHoursStart: '22:00', quietHoursEnd: '09:00', maxPerMinute: 3 }
  const item = (id: string, iso: string | null, status: string) => ({ id, scheduledFor: iso ? at(iso) : null, status })
  const queue = [
    item('late', '2026-06-01T10:05:00Z', 'pending'),
    item('b', '2026-06-01T10:00:20Z', 'pending'),
    item('a', '2026-06-01T10:00:10Z', 'deferred_quiet_hours'),
    item('c', '2026-06-01T10:00:30Z', 'pending'),
    item('d', '2026-06-01T10:00:40Z', 'pending'),
    item('sent', '2026-06-01T09:00:00Z', 'sent'),
    item('skipped', null, 'skipped_opt_out'),
    item('opt', '2026-06-01T09:00:00Z', 'skipped_opt_out'),
  ]

  it('returns due pending items ordered by time, capped at maxPerMinute', () => {
    const batch = pickDueBatch(queue, at('2026-06-01T10:01:00Z'), options)
    expect(batch.map((entry) => entry.id)).toEqual(['a', 'b', 'c'])
  })

  it('skips future items and non pending statuses', () => {
    expect(pickDueBatch(queue, at('2026-06-01T10:00:15Z'), options).map((entry) => entry.id)).toEqual(['a'])
    expect(pickDueBatch(queue, at('2026-06-01T08:00:00Z'), options)).toEqual([])
  })

  it('returns nothing during quiet hours', () => {
    expect(pickDueBatch(queue, at('2026-06-01T19:30:00Z'), options)).toEqual([])
    expect(pickDueBatch(queue, at('2026-06-02T05:59:00Z'), options)).toEqual([])
    expect(pickDueBatch(queue, at('2026-06-02T06:00:00Z'), options).map((entry) => entry.id)).toEqual(['a', 'b', 'c'])
  })

  it('validates the rate limit', () => {
    expect(() => pickDueBatch(queue, new Date(), { ...options, maxPerMinute: 0 })).toThrow('INVALID_RATE_LIMIT')
  })
})

describe('md5Hex', () => {
  it('matches known vectors', () => {
    expect(md5Hex('')).toBe('d41d8cd98f00b204e9800998ecf8427e')
    expect(md5Hex('abc')).toBe('900150983cd24fb0d6963f7d28e17f72')
    expect(md5Hex('message digest')).toBe('f96b697d7cb7938d525a2f31aaf161d0')
    expect(md5Hex('The quick brown fox jumps over the lazy dog')).toBe('9e107d9d372bb6826bd81d3542a419d6')
    expect(md5Hex('12345678901234567890123456789012345678901234567890123456789012345678901234567890')).toBe(
      '57edf4a22be3c955ac49da2e2107b67a',
    )
  })

  it('hashes UTF-8 and block-boundary inputs', () => {
    expect(md5Hex('a'.repeat(55))).toBe('ef1772b6dff9a122358552954ad0df65')
    expect(md5Hex('a'.repeat(56))).toBe('3b0c8ac703f828b04c6c197006d17218')
    expect(md5Hex('a'.repeat(64))).toBe('014842d480b571495a4a0363793f7367')
    expect(md5Hex('مرحبا')).toBe('9530db02d3c8217be00c1aa98ec51861')
    expect(md5Hex('é')).toBe('66ddcd97cfdeabb2f6fb8a999b4bc76f')
    expect(md5Hex('exp-1:conv-1')).toBe('e2c902365c6ddc72ca472487f3523357')
  })
})

describe('A/B assignment', () => {
  it('computes the bucket from the first 8 hex chars of md5(experiment:conversation)', () => {
    const hash = md5Hex('exp-1:conv-1')
    expect(assignmentBucket('exp-1', 'conv-1')).toBe((Number.parseInt(hash.slice(0, 8), 16) % 10000) / 100)
    for (let i = 0; i < 200; i += 1) {
      const bucket = assignmentBucket('exp-1', `conv-${i}`)
      expect(bucket).toBeGreaterThanOrEqual(0)
      expect(bucket).toBeLessThan(100)
    }
  })

  it('is sticky and deterministic', () => {
    const first = assignVariant('exp-1', 'conv-42', 50)
    for (let i = 0; i < 20; i += 1) expect(assignVariant('exp-1', 'conv-42', 50)).toBe(first)
  })

  it('distributes close to the configured split', () => {
    for (const split of [10, 30, 50, 80]) {
      let a = 0
      for (let i = 0; i < 2000; i += 1) if (assignVariant('exp-dist', `conversation-${i}`, split) === 'a') a += 1
      expect(Math.abs(a / 2000 - split / 100)).toBeLessThan(0.04)
    }
  })

  it('handles extreme splits and clamps invalid values', () => {
    expect(assignVariant('e', 'c', 0)).toBe('b')
    expect(assignVariant('e', 'c', 100)).toBe('a')
    expect(assignVariant('e', 'c', 250)).toBe('a')
    expect(assignVariant('e', 'c', -5)).toBe('b')
  })

  it('promotes the winner to 100% of conversations only when autoPromote is on', () => {
    const base = { experimentId: 'exp-promo', trafficSplitPct: 50 }
    for (let i = 0; i < 300; i += 1) {
      const conversationId = `c-${i}`
      expect(assignExperimentVariant({ ...base, conversationId, winner: 'b', autoPromote: true })).toBe('b')
      expect(assignExperimentVariant({ ...base, conversationId, winner: 'a', autoPromote: true })).toBe('a')
    }
    const manual = new Set(
      Array.from({ length: 300 }, (_, i) => assignExperimentVariant({ ...base, conversationId: `c-${i}`, winner: 'b', autoPromote: false })),
    )
    expect(manual).toEqual(new Set(['a', 'b']))
    expect(assignExperimentVariant({ ...base, conversationId: 'c-1', winner: null, autoPromote: true })).toBe(
      assignVariant('exp-promo', 'c-1', 50),
    )
  })

  it('computes the effective split', () => {
    expect(effectiveSplitPct({ trafficSplitPct: 40, winner: 'a', autoPromote: true })).toBe(100)
    expect(effectiveSplitPct({ trafficSplitPct: 40, winner: 'b', autoPromote: true })).toBe(0)
    expect(effectiveSplitPct({ trafficSplitPct: 40, winner: 'b', autoPromote: false })).toBe(40)
    expect(effectiveSplitPct({ trafficSplitPct: 40, winner: null, autoPromote: true })).toBe(40)
  })
})

describe('evaluateExperiment', () => {
  const stats = (assigned: number, replied: number, converted = 0) => ({ assigned, replied, converted })

  it('declares no winner below the minimum sample size even with a huge lift', () => {
    const result = evaluateExperiment({ goal: 'reply', a: stats(20, 2), b: stats(20, 18), minSampleSize: 100 })
    expect(result.winner).toBeNull()
    expect(result.reason).toBe('insufficient_sample')
    expect(result.sampleProgressPct).toBe(20)
    expect(result.confidence).toBeGreaterThan(0.99)
    expect(result.liftPct).toBeCloseTo(800, 6)

    const oneSided = evaluateExperiment({ goal: 'reply', a: stats(1000, 100), b: stats(99, 80), minSampleSize: 100 })
    expect(oneSided.winner).toBeNull()
    expect(oneSided.reason).toBe('insufficient_sample')
  })

  it('detects a winner with enough sample and confidence', () => {
    const result = evaluateExperiment({ goal: 'reply', a: stats(1000, 100), b: stats(1000, 150), minSampleSize: 500 })
    expect(result.winner).toBe('b')
    expect(result.reason).toBe('winner')
    expect(result.rateA).toBeCloseTo(0.1, 10)
    expect(result.rateB).toBeCloseTo(0.15, 10)
    expect(result.liftPct).toBeCloseTo(50, 6)
    expect(result.confidence).toBeGreaterThan(0.99)
    expect(result.sampleProgressPct).toBe(100)

    const aWins = evaluateExperiment({ goal: 'reply', a: stats(1000, 200), b: stats(1000, 120), minSampleSize: 500 })
    expect(aWins.winner).toBe('a')
    expect(aWins.liftPct).toBeCloseTo(-40, 6)
  })

  it('reports no clear winner when rates are equal or the evidence is weak', () => {
    const equal = evaluateExperiment({ goal: 'reply', a: stats(1000, 100), b: stats(1000, 100), minSampleSize: 500 })
    expect(equal.winner).toBeNull()
    expect(equal.reason).toBe('no_clear_winner')
    expect(equal.confidence).toBeLessThan(0.01)
    expect(equal.liftPct).toBe(0)

    const weak = evaluateExperiment({ goal: 'reply', a: stats(1000, 100), b: stats(1000, 104), minSampleSize: 500 })
    expect(weak.winner).toBeNull()
    expect(weak.reason).toBe('no_clear_winner')
  })

  it('uses replied for reply and converted for booking / won_deal', () => {
    const a = stats(1000, 500, 10)
    const b = stats(1000, 100, 60)
    expect(evaluateExperiment({ goal: 'reply', a, b, minSampleSize: 100 }).winner).toBe('a')
    expect(evaluateExperiment({ goal: 'booking', a, b, minSampleSize: 100 }).winner).toBe('b')
    expect(evaluateExperiment({ goal: 'won_deal', a, b, minSampleSize: 100 })).toMatchObject({ rateA: 0.01, rateB: 0.06, winner: 'b' })
  })

  it('handles empty and degenerate data without NaN', () => {
    const empty = evaluateExperiment({ goal: 'reply', a: stats(0, 0), b: stats(0, 0), minSampleSize: 50 })
    expect(empty).toMatchObject({ rateA: 0, rateB: 0, liftPct: null, confidence: 0, winner: null, reason: 'insufficient_sample', sampleProgressPct: 0 })

    const zeroBase = evaluateExperiment({ goal: 'reply', a: stats(1000, 0), b: stats(1000, 50), minSampleSize: 100 })
    expect(zeroBase.liftPct).toBeNull()
    expect(zeroBase.winner).toBe('b')

    const allSuccess = evaluateExperiment({ goal: 'reply', a: stats(100, 100), b: stats(100, 100), minSampleSize: 100 })
    expect(allSuccess.confidence).toBe(0)
    expect(allSuccess.winner).toBeNull()
  })

  it('respects a custom confidence threshold', () => {
    const input = { goal: 'reply' as const, a: stats(1000, 100), b: stats(1000, 125), minSampleSize: 500 }
    const result = evaluateExperiment(input)
    expect(result.confidence).toBeGreaterThan(0.9)
    expect(evaluateExperiment({ ...input, confidenceThreshold: 0.999999 }).winner).toBeNull()
    expect(evaluateExperiment({ ...input, confidenceThreshold: 0.5 }).winner).toBe('b')
  })
})
