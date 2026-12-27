import { z } from 'zod'
import { md5Hex } from './abTesting'

export type LeadTemperature = 'hot' | 'warm' | 'cold'

export interface AudienceContact {
  recordId: string
  name: string | null
  phone: string | null
  stage: string | null
  leadTemperature: LeadTemperature | null
  dialect: string | null
  branchCode: string | null
  tags: string[]
  optedOut: boolean
  fields: Record<string, string>
}

export interface SegmentFilter {
  stages?: string[]
  leadTemperatures?: LeadTemperature[]
  dialects?: string[]
  branchCodes?: string[]
  /** A contact matches when it has ANY of these tags. */
  tags?: string[]
}

const stringListSchema = z.array(z.string())
const temperatureSchema = z.enum(['hot', 'warm', 'cold'])

function readList(source: Record<string, unknown>, ...keys: string[]): string[] | undefined {
  for (const key of keys) {
    const parsed = stringListSchema.safeParse(source[key])
    if (parsed.success) {
      const cleaned = parsed.data.map((item) => item.trim()).filter((item) => item.length > 0)
      if (cleaned.length > 0) return cleaned
    }
  }
  return undefined
}

/** Tolerant parser: anything unknown or invalid is dropped; accepts camelCase and snake_case keys. */
export function parseSegmentFilter(value: unknown): SegmentFilter {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return {}
  const source = value as Record<string, unknown>
  const filter: SegmentFilter = {}

  const stages = readList(source, 'stages')
  if (stages) filter.stages = stages

  const rawTemperatures = readList(source, 'leadTemperatures', 'lead_temperatures')
  if (rawTemperatures) {
    const temperatures: LeadTemperature[] = []
    for (const item of rawTemperatures) {
      const parsed = temperatureSchema.safeParse(item.toLowerCase())
      if (parsed.success && !temperatures.includes(parsed.data)) temperatures.push(parsed.data)
    }
    if (temperatures.length > 0) filter.leadTemperatures = temperatures
  }

  const dialects = readList(source, 'dialects')
  if (dialects) filter.dialects = dialects
  const branchCodes = readList(source, 'branchCodes', 'branch_codes')
  if (branchCodes) filter.branchCodes = branchCodes
  const tags = readList(source, 'tags')
  if (tags) filter.tags = tags

  return filter
}

function lowerSet(values: readonly string[] | undefined): Set<string> | null {
  if (!values || values.length === 0) return null
  return new Set(values.map((value) => value.trim().toLowerCase()))
}

function hasPhone(contact: AudienceContact): boolean {
  return typeof contact.phone === 'string' && contact.phone.trim().length > 0
}

export function segmentAudience(
  contacts: readonly AudienceContact[],
  filter: SegmentFilter,
): { eligible: AudienceContact[]; optedOut: AudienceContact[]; withoutPhone: AudienceContact[]; excluded: number } {
  const stages = lowerSet(filter.stages)
  const temperatures = lowerSet(filter.leadTemperatures)
  const dialects = lowerSet(filter.dialects)
  const branches = lowerSet(filter.branchCodes)
  const tags = lowerSet(filter.tags)

  const eligible: AudienceContact[] = []
  const optedOut: AudienceContact[] = []
  const withoutPhone: AudienceContact[] = []
  let excluded = 0

  for (const contact of contacts) {
    const matches =
      (!stages || (contact.stage !== null && stages.has(contact.stage.trim().toLowerCase()))) &&
      (!temperatures || (contact.leadTemperature !== null && temperatures.has(contact.leadTemperature))) &&
      (!dialects || (contact.dialect !== null && dialects.has(contact.dialect.trim().toLowerCase()))) &&
      (!branches || (contact.branchCode !== null && branches.has(contact.branchCode.trim().toLowerCase()))) &&
      (!tags || contact.tags.some((tag) => tags.has(tag.trim().toLowerCase())))

    if (!matches) {
      excluded += 1
    } else if (contact.optedOut) {
      optedOut.push(contact)
    } else if (!hasPhone(contact)) {
      withoutPhone.push(contact)
    } else {
      eligible.push(contact)
    }
  }

  return { eligible, optedOut, withoutPhone, excluded }
}

const MINUTE_MS = 60_000
const formatterCache = new Map<string, Intl.DateTimeFormat>()

function formatterFor(timezone: string): Intl.DateTimeFormat {
  const cached = formatterCache.get(timezone)
  if (cached) return cached
  try {
    const formatter = new Intl.DateTimeFormat('en-GB', {
      timeZone: timezone,
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
    formatterCache.set(timezone, formatter)
    return formatter
  } catch {
    throw new Error('INVALID_TIMEZONE')
  }
}

/** Minutes since local midnight in the given IANA timezone. */
function localMinuteOfDay(at: Date, timezone: string): number {
  const parts = formatterFor(timezone).formatToParts(at)
  let hour = 0
  let minute = 0
  for (const part of parts) {
    if (part.type === 'hour') hour = Number(part.value) % 24
    else if (part.type === 'minute') minute = Number(part.value)
  }
  return hour * 60 + minute
}

function parseClock(value: string): number {
  const match = /^(\d{1,2}):(\d{2})(?::\d{2})?$/.exec(value.trim())
  if (!match) throw new Error('INVALID_TIME')
  const hours = Number(match[1])
  const minutes = Number(match[2])
  if (hours > 23 || minutes > 59) throw new Error('INVALID_TIME')
  return hours * 60 + minutes
}

function minuteInWindow(minute: number, start: number, end: number): boolean {
  if (start === end) return false
  return start < end ? minute >= start && minute < end : minute >= start || minute < end
}

/** Quiet window start is inclusive and end is exclusive; windows may wrap past midnight. */
export function isInQuietHours(at: Date, timezone: string, start: string | null, end: string | null): boolean {
  if (start === null || end === null) return false
  const startMinute = parseClock(start)
  const endMinute = parseClock(end)
  return minuteInWindow(localMinuteOfDay(at, timezone), startMinute, endMinute)
}

/** First instant (minute precision) outside the quiet window; returns `at` when already allowed. */
export function nextAllowedTime(at: Date, timezone: string, start: string | null, end: string | null): Date {
  if (!isInQuietHours(at, timezone, start, end)) return at
  const endMinute = parseClock(end as string)
  const floor = at.getTime() - (((at.getTime() % MINUTE_MS) + MINUTE_MS) % MINUTE_MS)
  const delta = (endMinute - localMinuteOfDay(new Date(floor), timezone) + 1440) % 1440
  const candidate = new Date(floor + delta * MINUTE_MS)
  if (localMinuteOfDay(candidate, timezone) === endMinute && !isInQuietHours(candidate, timezone, start, end)) {
    return candidate
  }
  // A DST shift inside the window: fall back to a bounded forward search.
  for (let step = 1; step <= 48 * 60; step += 1) {
    const probe = new Date(floor + step * MINUTE_MS)
    if (!isInQuietHours(probe, timezone, start, end)) return probe
  }
  return candidate
}

const DEFAULT_FALLBACKS: Record<string, string> = {
  name: 'عميلنا العزيز',
  product: 'منتجاتنا',
  branch: 'فرعنا',
  price: '',
}

const MAX_VALUE_LENGTH = 200

function isUnsafeCodePoint(code: number): boolean {
  return (
    (code <= 0x1f && code !== 0x0a && code !== 0x09) ||
    (code >= 0x7f && code <= 0x9f) ||
    (code >= 0x200b && code <= 0x200d) ||
    (code >= 0x202a && code <= 0x202e) ||
    code === 0x2060 ||
    (code >= 0x2066 && code <= 0x2069) ||
    code === 0xfeff
  )
}

function stripUnsafeChars(value: string): string {
  let out = ''
  for (const char of value.replace(/\r\n?/g, '\n')) {
    const code = char.codePointAt(0) ?? 0
    if (!isUnsafeCodePoint(code)) out += char
  }
  return out
}

function stripMarkup(value: string): string {
  return value
    .replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, '')
    .replace(/<script\b[\s\S]*$/gi, '')
    .replace(/<\/?[a-z!][^>]*>/gi, '')
}

function sanitizeText(value: string): string {
  return stripMarkup(stripUnsafeChars(value))
}

function sanitizeValue(value: string): string {
  return sanitizeText(value).trim().slice(0, MAX_VALUE_LENGTH)
}

function lowerKeys(source: Record<string, string | undefined>): Record<string, string | undefined> {
  const out: Record<string, string | undefined> = {}
  for (const [key, value] of Object.entries(source)) out[key.toLowerCase()] = value
  return out
}

export function renderBroadcastTemplate(
  template: string,
  variables: Record<string, string | undefined>,
  fallbacks?: Record<string, string>,
): string {
  const values = lowerKeys(variables)
  const defaults = lowerKeys({ ...DEFAULT_FALLBACKS, ...(fallbacks ? lowerKeys(fallbacks) : {}) })

  // Single pass: substituted values are never scanned for placeholders again.
  const rendered = sanitizeText(template).replace(/\{\{\s*([a-z0-9_]+)\s*\}\}/gi, (_match, rawKey: string) => {
    const key = rawKey.toLowerCase()
    const value = values[key]
    if (typeof value === 'string' && value.trim().length > 0) return sanitizeValue(value)
    return sanitizeValue(defaults[key] ?? '')
  })

  return rendered.replace(/\n{3,}/g, '\n\n').trim()
}

export interface BroadcastPlanInput {
  contacts: readonly AudienceContact[]
  filter: SegmentFilter
  templateBody: string
  quietHoursStart: string | null
  quietHoursEnd: string | null
  timezone: string
  maxPerMinute: number
  startAt: Date
  seed: string
  variablesFor?: (contact: AudienceContact) => Record<string, string | undefined>
  fallbacks?: Record<string, string>
}

export type PlannedStatus = 'pending' | 'skipped_opt_out' | 'deferred_quiet_hours'

export interface PlannedRecipient {
  recordId: string
  phone: string
  renderedBody: string
  scheduledFor: Date | null
  status: PlannedStatus
}

export interface BroadcastPlan {
  recipients: PlannedRecipient[]
  stats: {
    audience: number
    eligible: number
    optedOut: number
    withoutPhone: number
    deferredQuietHours: number
    firstSendAt: Date | null
    lastSendAt: Date | null
    estimatedMinutes: number
  }
}

const MAX_JITTER_SECONDS = 50

function assertRateLimit(maxPerMinute: number): void {
  if (!Number.isInteger(maxPerMinute) || maxPerMinute < 1) throw new Error('INVALID_RATE_LIMIT')
}

function jitterSeconds(seed: string, recordId: string): number {
  return Number.parseInt(md5Hex(`${seed}:${recordId}`).slice(0, 8), 16) % (MAX_JITTER_SECONDS + 1)
}

function compareIds(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

function defaultVariables(contact: AudienceContact): Record<string, string | undefined> {
  return {
    ...contact.fields,
    name: contact.name ?? contact.fields.name,
    branch: contact.branchCode ?? contact.fields.branch,
    stage: contact.stage ?? contact.fields.stage,
  }
}

export function buildBroadcastPlan(input: BroadcastPlanInput): BroadcastPlan {
  assertRateLimit(input.maxPerMinute)
  const { eligible, optedOut, withoutPhone } = segmentAudience(input.contacts, input.filter)
  const variablesFor = input.variablesFor ?? defaultVariables
  const render = (contact: AudienceContact) =>
    renderBroadcastTemplate(input.templateBody, variablesFor(contact), input.fallbacks)

  const sorted = [...eligible].sort((a, b) => compareIds(a.recordId, b.recordId))
  const startMs = input.startAt.getTime()
  let cursor = Math.ceil(startMs / MINUTE_MS) * MINUTE_MS

  const recipients: PlannedRecipient[] = []
  let deferredQuietHours = 0
  let firstSendMs: number | null = null
  let lastSendMs: number | null = null
  let groups = 0

  for (let index = 0; index < sorted.length; index += input.maxPerMinute) {
    let slot = new Date(cursor)
    let deferred = false
    if (isInQuietHours(slot, input.timezone, input.quietHoursStart, input.quietHoursEnd)) {
      slot = nextAllowedTime(slot, input.timezone, input.quietHoursStart, input.quietHoursEnd)
      deferred = true
    }
    groups += 1
    for (const contact of sorted.slice(index, index + input.maxPerMinute)) {
      const sendMs = slot.getTime() + jitterSeconds(input.seed, contact.recordId) * 1000
      if (firstSendMs === null || sendMs < firstSendMs) firstSendMs = sendMs
      if (lastSendMs === null || sendMs > lastSendMs) lastSendMs = sendMs
      if (deferred) deferredQuietHours += 1
      recipients.push({
        recordId: contact.recordId,
        phone: (contact.phone ?? '').trim(),
        renderedBody: render(contact),
        scheduledFor: new Date(sendMs),
        status: deferred ? 'deferred_quiet_hours' : 'pending',
      })
    }
    cursor = slot.getTime() + MINUTE_MS
  }

  const skipped = [...optedOut]
    .sort((a, b) => compareIds(a.recordId, b.recordId))
    .filter(hasPhone)
    .map<PlannedRecipient>((contact) => ({
      recordId: contact.recordId,
      phone: (contact.phone ?? '').trim(),
      renderedBody: render(contact),
      scheduledFor: null,
      status: 'skipped_opt_out',
    }))
  recipients.push(...skipped)

  return {
    recipients,
    stats: {
      audience: eligible.length + optedOut.length + withoutPhone.length,
      eligible: eligible.length,
      optedOut: optedOut.length,
      withoutPhone: withoutPhone.length,
      deferredQuietHours,
      firstSendAt: firstSendMs === null ? null : new Date(firstSendMs),
      lastSendAt: lastSendMs === null ? null : new Date(lastSendMs),
      estimatedMinutes: groups,
    },
  }
}

export function pickDueBatch<T extends { scheduledFor: Date | null; status: string }>(
  recipients: readonly T[],
  now: Date,
  options: { timezone: string; quietHoursStart: string | null; quietHoursEnd: string | null; maxPerMinute: number },
): T[] {
  assertRateLimit(options.maxPerMinute)
  if (isInQuietHours(now, options.timezone, options.quietHoursStart, options.quietHoursEnd)) return []
  const nowMs = now.getTime()
  return recipients
    .filter(
      (item) =>
        (item.status === 'pending' || item.status === 'deferred_quiet_hours') &&
        item.scheduledFor !== null &&
        item.scheduledFor.getTime() <= nowMs,
    )
    .map((item, order) => ({ item, order }))
    .sort((a, b) => (a.item.scheduledFor as Date).getTime() - (b.item.scheduledFor as Date).getTime() || a.order - b.order)
    .slice(0, options.maxPerMinute)
    .map(({ item }) => item)
}
