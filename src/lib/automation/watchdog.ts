export type WatchdogIncidentType = 'api_down' | 'rate_limit' | 'http_5xx' | 'schema_drift' | 'timeout'

export interface FailureInput {
  statusCode?: number | null
  errorMessage?: string | null
  latencyMs?: number | null
  /** Parsed `Retry-After` header in milliseconds, when the provider supplied one. */
  retryAfterMs?: number | null
  timeoutMs?: number
}

export interface FailureClassification {
  incidentType: Exclude<WatchdogIncidentType, 'schema_drift'>
  retryable: boolean
}

const DEFAULT_TIMEOUT_MS = 15_000
const NETWORK_DOWN = /econnrefused|enotfound|econnreset|eai_again|ehostunreach|enetunreach|socket hang up|fetch failed|network/i
const TIMEOUT = /timeout|timed out|etimedout|aborterror|aborted/i

/** Returns null when the call succeeded or failed for a non-recoverable client reason (4xx). */
export function classifyFailure(input: FailureInput): FailureClassification | null {
  const status = input.statusCode ?? null
  const message = input.errorMessage ?? ''
  if (status === 429) return { incidentType: 'rate_limit', retryable: true }
  if (status === 504 || status === 408) return { incidentType: 'timeout', retryable: true }
  if (status === 502 || status === 503) return { incidentType: 'api_down', retryable: true }
  if (status !== null && status >= 500 && status <= 599) return { incidentType: 'http_5xx', retryable: true }
  if (status !== null && status >= 200 && status < 500) return null
  if (TIMEOUT.test(message)) return { incidentType: 'timeout', retryable: true }
  if (NETWORK_DOWN.test(message)) return { incidentType: 'api_down', retryable: true }
  if (input.latencyMs != null && input.latencyMs >= (input.timeoutMs ?? DEFAULT_TIMEOUT_MS)) {
    return { incidentType: 'timeout', retryable: true }
  }
  return message ? { incidentType: 'api_down', retryable: true } : null
}

export interface BackoffOptions {
  baseMs?: number
  maxMs?: number
  /** Fraction of the delay randomized in both directions, 0..1. */
  jitterRatio?: number
  random?: () => number
  retryAfterMs?: number | null
}

/** Exponential backoff with jitter; never shorter than a provider-supplied Retry-After. */
export function computeBackoffMs(attempt: number, options: BackoffOptions = {}): number {
  if (!Number.isSafeInteger(attempt) || attempt < 0) throw new Error('INVALID_BACKOFF_ATTEMPT')
  const base = options.baseMs ?? 1_000
  const max = options.maxMs ?? 300_000
  const jitterRatio = options.jitterRatio ?? 0.25
  if (base <= 0 || max < base || jitterRatio < 0 || jitterRatio > 1) throw new Error('INVALID_BACKOFF_OPTIONS')
  const sample = (options.random ?? Math.random)()
  if (!(sample >= 0 && sample <= 1)) throw new Error('INVALID_RANDOM_SAMPLE')
  const exponential = Math.min(base * 2 ** Math.min(attempt, 30), max)
  const jittered = Math.round(exponential * (1 - jitterRatio + 2 * jitterRatio * sample))
  const floor = Math.max(0, Math.min(options.retryAfterMs ?? 0, max))
  return Math.min(max, Math.max(jittered, floor))
}

// ---------- Schema drift ----------

export type SchemaSnapshot = Record<string, string>

function jsonKind(value: unknown): string {
  if (value === null) return 'null'
  if (Array.isArray(value)) return 'array'
  return typeof value
}

/** Flattens a JSON payload into `path -> type` pairs. Array items are merged under `path[]`. */
export function buildSchemaSnapshot(payload: unknown, maxDepth = 6): SchemaSnapshot {
  const snapshot: SchemaSnapshot = {}
  const visit = (value: unknown, path: string, depth: number) => {
    const kind = jsonKind(value)
    if (kind === 'array') {
      snapshot[path] = 'array'
      if (depth < maxDepth) for (const item of (value as unknown[]).slice(0, 20)) visit(item, `${path}[]`, depth + 1)
      return
    }
    if (kind === 'object' && depth < maxDepth) {
      const entries = Object.entries(value as Record<string, unknown>)
      if (path) snapshot[path] = 'object'
      for (const [key, nested] of entries) visit(nested, path ? `${path}.${key}` : key, depth + 1)
      return
    }
    if (path) {
      // Keep the first concrete type seen, but never let null mask a real one.
      if (snapshot[path] === undefined || snapshot[path] === 'null') snapshot[path] = kind
    }
  }
  visit(payload, '', 0)
  return snapshot
}

export interface SchemaRename {
  from: string
  to: string
}

export interface SchemaTypeChange {
  path: string
  from: string
  to: string
}

export interface SchemaDriftReport {
  drifted: boolean
  missing: string[]
  added: string[]
  typeChanged: SchemaTypeChange[]
  renamed: SchemaRename[]
}

function parentOf(path: string): string {
  const index = path.lastIndexOf('.')
  return index === -1 ? '' : path.slice(0, index)
}

function leafOf(path: string): string {
  return path.slice(parentOf(path).length + (parentOf(path) ? 1 : 0))
}

function normalizeName(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]/g, '')
}

function similarity(left: string, right: string): number {
  const a = normalizeName(left)
  const b = normalizeName(right)
  if (a === b) return 1
  if (!a || !b) return 0
  if (a.includes(b) || b.includes(a)) return 0.8
  const row = Array.from({ length: b.length + 1 }, (_value, index) => index)
  for (let i = 1; i <= a.length; i += 1) {
    let previous = row[0]!
    row[0] = i
    for (let j = 1; j <= b.length; j += 1) {
      const current = row[j]!
      row[j] = Math.min(row[j]! + 1, row[j - 1]! + 1, previous + (a[i - 1] === b[j - 1] ? 0 : 1))
      previous = current
    }
  }
  return 1 - row[b.length]! / Math.max(a.length, b.length)
}

/**
 * Compares the expected snapshot with an incoming payload. A removed and an added field under the
 * same parent with the same type, and similar names (or the only such pair), is reported as a rename.
 */
export function detectSchemaDrift(
  previousSnapshot: SchemaSnapshot,
  incomingPayload: unknown,
): SchemaDriftReport {
  const incoming = buildSchemaSnapshot(incomingPayload)
  // An empty array in the new payload carries no item shape, so its item fields are not "missing".
  const inEmptyArray = (path: string) => {
    const marker = path.indexOf('[]')
    if (marker === -1) return false
    const arrayPath = path.slice(0, marker)
    return incoming[arrayPath] === 'array'
      && !Object.keys(incoming).some((key) => key.startsWith(`${arrayPath}[]`))
  }
  const missing = Object.keys(previousSnapshot)
    .filter((path) => !(path in incoming) && !inEmptyArray(path))
    .sort()
  const added = Object.keys(incoming).filter((path) => !(path in previousSnapshot)).sort()
  const typeChanged = Object.keys(previousSnapshot)
    .filter((path) => path in incoming && previousSnapshot[path] !== incoming[path]
      && previousSnapshot[path] !== 'null' && incoming[path] !== 'null')
    .sort()
    .map((path) => ({ path, from: previousSnapshot[path]!, to: incoming[path]! }))

  const renamed: SchemaRename[] = []
  const unmatchedAdded = new Set(added)
  for (const from of missing) {
    const candidates = [...unmatchedAdded].filter((to) =>
      parentOf(to) === parentOf(from) && incoming[to] === previousSnapshot[from])
    const sameParentMissing = missing.filter((path) =>
      parentOf(path) === parentOf(from) && previousSnapshot[path] === previousSnapshot[from])
    const scored = candidates
      .map((to) => ({ to, score: similarity(leafOf(from), leafOf(to)) }))
      .sort((left, right) => right.score - left.score)
    const best = scored[0]
    if (best && (best.score >= 0.6 || (sameParentMissing.length === 1 && candidates.length === 1))) {
      renamed.push({ from, to: best.to })
      unmatchedAdded.delete(best.to)
    }
  }
  const renamedFrom = new Set(renamed.map((item) => item.from))
  const renamedTo = new Set(renamed.map((item) => item.to))
  const remainingMissing = missing.filter((path) => !renamedFrom.has(path))
  const remainingAdded = added.filter((path) => !renamedTo.has(path))
  return {
    drifted: renamed.length + remainingMissing.length + typeChanged.length > 0,
    missing: remainingMissing,
    added: remainingAdded,
    typeChanged,
    renamed,
  }
}

// ---------- Incident building ----------

export type WatchdogPatch =
  | { kind: 'field_remap'; remaps: SchemaRename[]; requiresReview: boolean }
  | { kind: 'retry_policy'; maxAttempts: number; nextDelayMs: number; strategy: 'exponential_jitter' }
  | { kind: 'pause_node'; reason: 'missing_fields' | 'type_changed' | 'repeated_outage'; details: string[] }

export interface WatchdogIncident {
  incidentType: WatchdogIncidentType
  statusCode: number | null
  diagnosisAr: string
  originalPayloadSample: Record<string, unknown>
  proposedPatch: WatchdogPatch
  retryCount: number
  status: 'open' | 'retrying'
}

const MAX_OUTAGE_ATTEMPTS = 4

const SENSITIVE_KEY = /secret|token|password|authorization|api[_-]?key|signature|cvv|card/i
const PII_KEY = /phone|mobile|email|name|address/i

/** Redacts credentials and personal data and bounds size before a payload is stored with an incident. */
export function sanitizePayloadSample(value: unknown, depth = 0): Record<string, unknown> {
  const clean = (input: unknown, level: number): unknown => {
    if (Array.isArray(input)) return level >= 4 ? [] : input.slice(0, 3).map((item) => clean(item, level + 1))
    if (input !== null && typeof input === 'object') {
      if (level >= 4) return {}
      return Object.fromEntries(Object.entries(input as Record<string, unknown>).slice(0, 40).map(([key, nested]) => [
        key,
        SENSITIVE_KEY.test(key) ? '[REDACTED]' : PII_KEY.test(key) && typeof nested !== 'object' ? '[PII]' : clean(nested, level + 1),
      ]))
    }
    return typeof input === 'string' && input.length > 200 ? `${input.slice(0, 200)}…` : input
  }
  const result = clean(value, depth)
  return result !== null && typeof result === 'object' && !Array.isArray(result)
    ? result as Record<string, unknown>
    : {}
}

function describePaths(paths: string[]): string {
  return paths.slice(0, 5).map((path) => `«${path}»`).join('، ')
}

export interface BuildIncidentInput {
  failure?: FailureInput
  drift?: SchemaDriftReport
  payloadSample?: unknown
  /** Number of earlier failed attempts for this event. */
  attempt?: number
  random?: () => number
}

/** Builds a plain-Arabic incident with a structured, safe, one-click patch. Returns null when nothing is wrong. */
export function buildWatchdogIncident(input: BuildIncidentInput): WatchdogIncident | null {
  const attempt = input.attempt ?? 0
  const sample = sanitizePayloadSample(input.payloadSample ?? {})
  const failure = input.failure ? classifyFailure(input.failure) : null

  if (failure) {
    const statusCode = input.failure?.statusCode ?? null
    const nextDelayMs = computeBackoffMs(attempt, {
      retryAfterMs: input.failure?.retryAfterMs ?? null,
      ...(input.random ? { random: input.random } : {}),
    })
    const seconds = Math.max(1, Math.round(nextDelayMs / 1000))
    const exhausted = attempt + 1 >= MAX_OUTAGE_ATTEMPTS
    if (failure.incidentType === 'api_down' && exhausted) {
      return {
        incidentType: 'api_down', statusCode, retryCount: attempt, originalPayloadSample: sample, status: 'open',
        diagnosisAr: 'الخدمة الخارجية لا تستجيب منذ عدة محاولات. أوقفنا هذه الخطوة مؤقتًا حتى لا تضيع الرسائل، ويمكنك استئنافها بضغطة واحدة عند عودة الخدمة.',
        proposedPatch: { kind: 'pause_node', reason: 'repeated_outage', details: [`المحاولات: ${attempt + 1}`] },
      }
    }
    const copy: Record<FailureClassification['incidentType'], string> = {
      rate_limit: `الخدمة الخارجية طلبت إبطاء الطلبات. سنعيد المحاولة بعد ${seconds} ثانية بشكل تلقائي.`,
      http_5xx: `حدث خطأ مؤقت في الخدمة الخارجية. سنعيد المحاولة بعد ${seconds} ثانية.`,
      api_down: `الخدمة الخارجية غير متاحة حاليًا. سنعيد المحاولة بعد ${seconds} ثانية.`,
      timeout: `الخدمة الخارجية تأخرت في الرد. سنعيد المحاولة بعد ${seconds} ثانية.`,
    }
    return {
      incidentType: failure.incidentType, statusCode, retryCount: attempt, originalPayloadSample: sample, status: 'retrying',
      diagnosisAr: copy[failure.incidentType],
      proposedPatch: { kind: 'retry_policy', maxAttempts: MAX_OUTAGE_ATTEMPTS, nextDelayMs, strategy: 'exponential_jitter' },
    }
  }

  const drift = input.drift
  if (drift?.drifted) {
    const parts: string[] = []
    if (drift.renamed.length) {
      parts.push(`تغيّر اسم ${drift.renamed.length === 1 ? 'حقل' : 'حقول'}: ${drift.renamed.slice(0, 3).map((item) => `«${item.from}» أصبح «${item.to}»`).join('، ')}`)
    }
    if (drift.missing.length) parts.push(`حقول مفقودة: ${describePaths(drift.missing)}`)
    if (drift.typeChanged.length) {
      parts.push(`تغيّر نوع الحقول: ${describePaths(drift.typeChanged.map((item) => item.path))}`)
    }
    const onlyRenames = drift.renamed.length > 0 && drift.missing.length === 0 && drift.typeChanged.length === 0
    const proposedPatch: WatchdogPatch = onlyRenames
      ? { kind: 'field_remap', remaps: drift.renamed, requiresReview: drift.renamed.some((item) => item.from.split('.').length > 3) }
      : {
        kind: 'pause_node',
        reason: drift.typeChanged.length ? 'type_changed' : 'missing_fields',
        details: [...drift.missing, ...drift.typeChanged.map((item) => item.path)].slice(0, 20),
      }
    return {
      incidentType: 'schema_drift', statusCode: null, retryCount: attempt, originalPayloadSample: sample, status: 'open',
      diagnosisAr: `غيّر المزوّد شكل البيانات المرسلة. ${parts.join('. ')}. ${onlyRenames
        ? 'يمكنك تطبيق الإصلاح المقترح بضغطة واحدة لربط الحقول الجديدة تلقائيًا.'
        : 'أوقفنا الخطوة المتأثرة مؤقتًا إلى أن تراجع التغيير.'}`,
      proposedPatch,
    }
  }
  return null
}
