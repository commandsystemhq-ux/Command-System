import { majorToMinor } from '../commerce/moneyAndVat'

export type TriggerProvider =
  | 'instagram'
  | 'tiktok_leads'
  | 'snap_leads'
  | 'meta_leads'
  | 'salla'
  | 'zid'
  | 'shopify'
  | 'internal'

export type TriggerKind =
  | 'comment'
  | 'direct_message'
  | 'lead_form'
  | 'order_created'
  | 'order_updated'
  | 'abandoned_cart'
  | 'payment_completed'

export interface TriggerCustomer {
  id: string | null
  name: string | null
  username: string | null
  phone: string | null
  email: string | null
}

export interface TriggerOrder {
  id: string | null
  status: string | null
  currency: string | null
  totalMinor: number | null
  checkoutUrl: string | null
}

export interface NormalizedTriggerEvent {
  provider: TriggerProvider
  kind: TriggerKind
  /** Provider event identifier, used for idempotency. */
  eventId: string
  /** Provider's own event name, e.g. `order.created` or `orders/paid`. */
  providerEvent: string
  occurredAt: string | null
  customer: TriggerCustomer
  text: string | null
  keywordMatches: string[]
  /** Flattened lead-form answers keyed by the provider's field name. */
  fields: Record<string, string>
  order: TriggerOrder | null
}

export const DEFAULT_TRIGGER_KEYWORDS: readonly string[] = ['مهتم', 'السعر', 'سعر']

type Json = Record<string, unknown>

function obj(value: unknown): Json {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Json : {}
}

function arr(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

function str(value: unknown): string | null {
  if (typeof value === 'string') return value.trim() || null
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return null
}

function pick(root: unknown, ...paths: string[]): unknown {
  for (const path of paths) {
    let current: unknown = root
    for (const key of path.split('.')) {
      if (current === null || typeof current !== 'object') { current = undefined; break }
      current = (current as Json)[key]
    }
    if (current !== undefined && current !== null && current !== '') return current
  }
  return undefined
}

function isoTime(value: unknown): string | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    const milliseconds = value < 1e12 ? value * 1000 : value
    const date = new Date(milliseconds)
    return Number.isNaN(date.getTime()) ? null : date.toISOString()
  }
  const text = str(value)
  if (!text) return null
  const date = new Date(text)
  return Number.isNaN(date.getTime()) ? null : date.toISOString()
}

/** Normalizes Arabic text for keyword matching (diacritics, alef/ya/ta-marbuta variants, case). */
export function normalizeArabicForMatch(value: string): string {
  return value
    .normalize('NFKC')
    .replace(/[\u064b-\u065f\u0670\u0640]/g, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/[\u200e\u200f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
}

export function matchTriggerKeywords(
  text: string | null,
  keywords: readonly string[] = DEFAULT_TRIGGER_KEYWORDS,
): string[] {
  if (!text) return []
  const haystack = normalizeArabicForMatch(text)
  return keywords.filter((keyword) => {
    const needle = normalizeArabicForMatch(keyword)
    return needle.length > 0 && haystack.includes(needle)
  })
}

const NO_CUSTOMER: TriggerCustomer = { id: null, name: null, username: null, phone: null, email: null }

function emptyEvent(
  provider: TriggerProvider,
  kind: TriggerKind,
  eventId: string,
  providerEvent: string,
): NormalizedTriggerEvent {
  return {
    provider, kind, eventId, providerEvent, occurredAt: null,
    customer: { ...NO_CUSTOMER }, text: null, keywordMatches: [], fields: {}, order: null,
  }
}

/** Small deterministic hash used only when a provider omits an event id. */
function fallbackId(...parts: Array<string | null>): string {
  const input = parts.map((part) => part ?? '').join('|')
  let hash = 5381
  for (let index = 0; index < input.length; index += 1) {
    hash = ((hash * 33) ^ input.charCodeAt(index)) >>> 0
  }
  return `fallback-${hash.toString(16)}`
}

// ---------- Instagram ----------

export function parseInstagramComments(
  payload: unknown,
  keywords: readonly string[] = DEFAULT_TRIGGER_KEYWORDS,
): NormalizedTriggerEvent[] {
  const events: NormalizedTriggerEvent[] = []
  for (const entry of arr(obj(payload).entry)) {
    for (const change of arr(obj(entry).changes)) {
      const changeObject = obj(change)
      if (changeObject.field !== 'comments' && changeObject.field !== 'live_comments') continue
      const value = obj(changeObject.value)
      const commentId = str(value.id)
      const text = str(value.text)
      const commenterId = str(pick(value, 'from.id'))
      if (!commentId || !commenterId) continue
      const event = emptyEvent('instagram', 'comment', commentId, 'comments')
      event.occurredAt = isoTime(obj(entry).time)
      event.customer = { ...NO_CUSTOMER, id: commenterId, username: str(pick(value, 'from.username')) }
      event.text = text
      event.keywordMatches = matchTriggerKeywords(text, keywords)
      event.fields = { media_id: str(pick(value, 'media.id')) ?? '' }
      events.push(event)
    }
  }
  return events
}

export function parseInstagramDirectMessages(payload: unknown): NormalizedTriggerEvent[] {
  const events: NormalizedTriggerEvent[] = []
  for (const entry of arr(obj(payload).entry)) {
    for (const messaging of arr(obj(entry).messaging)) {
      const item = obj(messaging)
      const message = obj(item.message)
      if (message.is_echo === true) continue
      const senderId = str(pick(item, 'sender.id'))
      const messageId = str(message.mid)
      if (!senderId || !messageId) continue
      const event = emptyEvent('instagram', 'direct_message', messageId, 'messages')
      event.occurredAt = isoTime(item.timestamp)
      event.customer = { ...NO_CUSTOMER, id: senderId }
      event.text = str(message.text)
      events.push(event)
    }
  }
  return events
}

// ---------- Lead ads ----------

function leadFields(raw: unknown): Record<string, string> {
  const fields: Record<string, string> = {}
  if (Array.isArray(raw)) {
    for (const item of raw) {
      const field = obj(item)
      const name = str(field.name ?? field.key ?? field.question)
      const rawValue = field.values ?? field.value ?? field.answer
      const value = Array.isArray(rawValue) ? str(rawValue[0]) : str(rawValue)
      if (name && value) fields[name] = value
    }
  } else {
    for (const [name, value] of Object.entries(obj(raw))) {
      const text = str(value)
      if (text) fields[name] = text
    }
  }
  return fields
}

function customerFromFields(fields: Record<string, string>): TriggerCustomer {
  const lookup = (pattern: RegExp) =>
    Object.entries(fields).find(([name]) => pattern.test(name.toLowerCase()))?.[1] ?? null
  const first = lookup(/^first[_ ]?name$/)
  const last = lookup(/^last[_ ]?name$/)
  return {
    id: null,
    username: null,
    name: lookup(/^(full[_ ]?name|name)$/) ?? ([first, last].filter(Boolean).join(' ') || null),
    phone: lookup(/phone|mobile/),
    email: lookup(/e[-_ ]?mail/),
  }
}

function leadEvent(
  provider: TriggerProvider,
  leadId: string | null,
  providerEvent: string,
  occurredAt: unknown,
  rawFields: unknown,
  extras: Record<string, string | null>,
): NormalizedTriggerEvent | null {
  if (!leadId) return null
  const event = emptyEvent(provider, 'lead_form', leadId, providerEvent)
  event.occurredAt = isoTime(occurredAt)
  event.fields = leadFields(rawFields)
  for (const [key, value] of Object.entries(extras)) if (value) event.fields[key] = value
  event.customer = customerFromFields(event.fields)
  return event
}

export function parseMetaLeadAds(payload: unknown): NormalizedTriggerEvent[] {
  const events: NormalizedTriggerEvent[] = []
  for (const entry of arr(obj(payload).entry)) {
    for (const change of arr(obj(entry).changes)) {
      const changeObject = obj(change)
      if (changeObject.field !== 'leadgen') continue
      const value = obj(changeObject.value)
      const event = leadEvent('meta_leads', str(value.leadgen_id), 'leadgen',
        value.created_time ?? obj(entry).time, value.field_data,
        { form_id: str(value.form_id), page_id: str(value.page_id), ad_id: str(value.ad_id) })
      if (event) events.push(event)
    }
  }
  return events
}

export function parseTikTokLeadAds(payload: unknown): NormalizedTriggerEvent[] {
  const root = obj(payload)
  const data = obj(root.data ?? root)
  const event = leadEvent('tiktok_leads', str(data.lead_id ?? data.leadId),
    str(root.event) ?? 'lead', data.create_time ?? data.created_at,
    data.fields ?? data.user_info ?? data.form_data,
    { form_id: str(data.form_id), advertiser_id: str(data.advertiser_id) })
  return event ? [event] : []
}

export function parseSnapchatLeadAds(payload: unknown): NormalizedTriggerEvent[] {
  const root = obj(payload)
  const data = obj(root.data ?? root)
  const event = leadEvent('snap_leads', str(data.lead_id ?? data.id),
    str(root.event) ?? 'lead', data.created_at ?? data.timestamp,
    data.answers ?? data.fields ?? data.user_data,
    { form_id: str(data.form_id), ad_account_id: str(data.ad_account_id) })
  return event ? [event] : []
}

// ---------- Commerce platforms ----------

function minorFromMajor(value: unknown, currency: string | null): number | null {
  const text = typeof value === 'number' || typeof value === 'string' ? String(value) : null
  if (!text || !currency) return null
  try {
    return majorToMinor(text, currency)
  } catch {
    return null
  }
}

function orderFrom(
  id: unknown,
  status: unknown,
  total: unknown,
  currency: unknown,
  checkoutUrl: unknown,
): TriggerOrder {
  const code = str(currency)?.toUpperCase() ?? null
  return {
    id: str(id),
    status: str(status),
    currency: code,
    totalMinor: minorFromMajor(total, code),
    checkoutUrl: str(checkoutUrl),
  }
}

function personName(first: unknown, last: unknown, full?: unknown): string | null {
  return str(full) ?? ([str(first), str(last)].filter(Boolean).join(' ') || null)
}

const SALLA_KINDS: Record<string, TriggerKind> = {
  'order.created': 'order_created',
  'order.updated': 'order_updated',
  'order.status.updated': 'order_updated',
  'abandoned.cart': 'abandoned_cart',
  'order.payment.updated': 'order_updated',
}

export function parseSallaWebhook(payload: unknown): NormalizedTriggerEvent | null {
  const root = obj(payload)
  const providerEvent = str(root.event)
  if (!providerEvent) return null
  const data = obj(root.data)
  let kind = SALLA_KINDS[providerEvent]
  if (!kind) return null
  const paymentStatus = str(pick(data, 'payment_status', 'payment.status'))?.toLowerCase()
  if (providerEvent === 'order.payment.updated' && paymentStatus === 'paid') kind = 'payment_completed'
  const id = str(data.id) ?? str(data.reference_id)
  const event = emptyEvent('salla', kind, `${providerEvent}:${id ?? fallbackId(JSON.stringify(data))}`, providerEvent)
  event.occurredAt = isoTime(root.created_at ?? data.created_at)
  const customer = obj(data.customer)
  const mobile = str(customer.mobile)
  const mobileCode = str(customer.mobile_code)
  event.customer = {
    id: str(customer.id), username: null,
    name: personName(customer.first_name, customer.last_name, customer.name),
    phone: mobile && mobileCode ? `+${mobileCode.replace(/^\+/, '')}${mobile}` : mobile,
    email: str(customer.email),
  }
  event.order = orderFrom(id,
    str(pick(data, 'status.slug', 'status.name', 'status')),
    pick(data, 'amounts.total.amount', 'total.amount', 'total'),
    pick(data, 'amounts.total.currency', 'total.currency', 'currency'),
    pick(data, 'checkout_url', 'urls.customer'))
  return event
}

const ZID_KINDS: Record<string, TriggerKind> = {
  'order.create': 'order_created',
  'order.created': 'order_created',
  'order.status.update': 'order_updated',
  'order.status.updated': 'order_updated',
  'order.payment_status.update': 'order_updated',
  'abandoned_cart.create': 'abandoned_cart',
  'abandoned_cart.created': 'abandoned_cart',
}

export function parseZidWebhook(payload: unknown): NormalizedTriggerEvent | null {
  const root = obj(payload)
  const providerEvent = str(root.event ?? root.event_name)
  if (!providerEvent) return null
  let kind = ZID_KINDS[providerEvent]
  if (!kind) return null
  const data = obj(root.data ?? root.payload ?? root)
  const paymentStatus = str(pick(data, 'payment_status', 'payment.status', 'payment.code'))?.toLowerCase()
  if (providerEvent.startsWith('order.payment_status') && paymentStatus === 'paid') kind = 'payment_completed'
  const id = str(data.id ?? data.order_id ?? data.cart_id)
  const event = emptyEvent('zid', kind, `${providerEvent}:${id ?? fallbackId(JSON.stringify(data))}`, providerEvent)
  event.occurredAt = isoTime(data.created_at ?? root.created_at)
  const customer = obj(data.customer)
  event.customer = {
    id: str(customer.id), username: null,
    name: personName(null, null, customer.name),
    phone: str(customer.mobile ?? customer.phone),
    email: str(customer.email),
  }
  event.order = orderFrom(id,
    str(pick(data, 'order_status.code', 'order_status.name', 'status')),
    pick(data, 'order_total', 'total', 'cart_total'),
    pick(data, 'currency_code', 'currency'),
    pick(data, 'checkout_url', 'cart_url'))
  return event
}

export function parseShopifyWebhook(payload: unknown, topic: string): NormalizedTriggerEvent | null {
  const data = obj(payload)
  const normalizedTopic = topic.trim().toLowerCase()
  let kind: TriggerKind | null = null
  if (normalizedTopic === 'orders/create') kind = 'order_created'
  else if (normalizedTopic === 'orders/updated') kind = 'order_updated'
  else if (normalizedTopic === 'orders/paid') kind = 'payment_completed'
  else if (normalizedTopic === 'checkouts/create' || normalizedTopic === 'checkouts/update') {
    // Only a checkout with a recovery URL that was never completed counts as abandoned.
    if (str(data.abandoned_checkout_url) && !str(data.completed_at)) kind = 'abandoned_cart'
  }
  if (!kind) return null
  const id = str(data.id) ?? str(data.token)
  const event = emptyEvent('shopify', kind, `${normalizedTopic}:${id ?? fallbackId(JSON.stringify(data))}`, normalizedTopic)
  event.occurredAt = isoTime(data.updated_at ?? data.created_at)
  const customer = obj(data.customer)
  event.customer = {
    id: str(customer.id), username: null,
    name: personName(customer.first_name, customer.last_name),
    phone: str(customer.phone ?? data.phone),
    email: str(customer.email ?? data.email),
  }
  event.order = orderFrom(id,
    str(data.financial_status ?? data.fulfillment_status),
    data.total_price, data.currency ?? data.presentment_currency,
    data.abandoned_checkout_url)
  return event
}

// ---------- Internal ----------

export function parsePaymentCompletedEvent(payload: unknown): NormalizedTriggerEvent | null {
  const root = obj(payload)
  const eventId = str(root.externalEventId ?? root.eventId)
  const amountMinor = typeof root.amountMinor === 'number' && Number.isSafeInteger(root.amountMinor)
    ? root.amountMinor : null
  if (!eventId) return null
  const event = emptyEvent('internal', 'payment_completed', eventId, 'payment_completed')
  event.occurredAt = isoTime(root.paidAt)
  event.customer = {
    ...NO_CUSTOMER, id: str(root.recordId), name: str(root.customerName),
    phone: str(root.customerPhone), email: str(root.customerEmail),
  }
  event.fields = {
    payment_link_id: str(root.paymentLinkId) ?? '',
    document_id: str(root.documentId) ?? '',
    payment_provider: str(root.provider) ?? '',
  }
  event.order = {
    id: str(root.documentId), status: 'paid',
    currency: str(root.currency)?.toUpperCase() ?? null, totalMinor: amountMinor, checkoutUrl: null,
  }
  return event
}
