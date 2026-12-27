import type { SupabaseClient } from '@supabase/supabase-js'

export interface DuplicateCandidate {
  id: string
  title: string
  contactName: string
  phone: string
  stage: string
  channel: string
  value: string
  scheduledAt?: string
  data?: Record<string, unknown>
}

export interface DuplicateMatch {
  organizationId: string
  primary: DuplicateCandidate
  duplicates: DuplicateCandidate[]
  confidence: number
  matchReasons: string[]
}

export interface MergeFieldPreview {
  field: string
  primaryValue: unknown
  duplicateValue: unknown
  chosenValue: unknown
}

export interface DuplicateMergePreview {
  primaryId: string
  duplicateId: string
  fields: MergeFieldPreview[]
  mergedData: Record<string, unknown>
}

function normalizeDigits(value: string): string {
  return value
    .replace(/[٠-٩]/g, (digit) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(digit)))
    .replace(/[۰-۹]/g, (digit) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(digit)))
}

export function normalizePhone(value: string | null | undefined): string {
  if (!value) return ''
  let digits = normalizeDigits(value).replace(/\D/g, '')
  if (digits.startsWith('00')) digits = digits.slice(2)
  if (digits.startsWith('966') && digits.length >= 12) digits = `0${digits.slice(3)}`
  else if (digits.startsWith('971') && digits.length >= 12) digits = `0${digits.slice(3)}`
  else if (digits.startsWith('20') && digits.length >= 12) digits = `0${digits.slice(2)}`
  else if (/^5\d{8}$/.test(digits)) digits = `0${digits}`
  return digits
}

export function normalizeEmail(value: string | null | undefined): string {
  return value?.trim().toLocaleLowerCase() ?? ''
}

export function normalizeArabicName(value: string | null | undefined): string {
  return (value ?? '')
    .normalize('NFKD')
    .toLocaleLowerCase()
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/[\u0300-\u036f\u064B-\u065F\u0670ـ]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .replace(/\s+/g, ' ')
}

function recordEmail(record: DuplicateCandidate): string {
  const value = record.data?.email ?? record.data?.email_address
  return typeof value === 'string' ? normalizeEmail(value) : ''
}

function recordName(record: DuplicateCandidate): string {
  return normalizeArabicName(record.contactName || String(record.data?.name ?? ''))
}

function recordDate(record: DuplicateCandidate): number {
  const value = record.data?.created_at
  const date = typeof value === 'string' ? Date.parse(value) : Number.NaN
  return Number.isFinite(date) ? date : Number.MAX_SAFE_INTEGER
}

function pairMatch(left: DuplicateCandidate, right: DuplicateCandidate): { score: number; reason: string } | null {
  const sameEmail = recordEmail(left) !== '' && recordEmail(left) === recordEmail(right)
  const leftPhone = normalizePhone(left.phone || String(left.data?.phone ?? ''))
  const rightPhone = normalizePhone(right.phone || String(right.data?.phone ?? ''))
  const samePhone = leftPhone !== '' && leftPhone === rightPhone
  const sameName = recordName(left) !== '' && recordName(left) === recordName(right)
  if (!sameEmail && !samePhone) return null
  return {
    score: sameEmail && samePhone ? 1 : sameEmail ? 0.97 : 0.94,
    reason: [sameEmail && 'email', samePhone && 'phone', sameName && 'name']
      .filter((reason): reason is string => Boolean(reason))
      .join('+'),
  }
}

export function findDuplicateGroups(
  records: readonly DuplicateCandidate[],
  organizationByRecordId: Readonly<Record<string, string>>,
  threshold = 0.9,
): DuplicateMatch[] {
  const parent = new Map<string, string>()
  const duplicateIds = new Set<string>()
  const matchedPairs: Array<{ left: string; right: string; score: number; reason: string }> = []
  const find = (id: string): string => {
    const current = parent.get(id)
    if (!current) {
      parent.set(id, id)
      return id
    }
    if (current === id) return id
    const root = find(current)
    parent.set(id, root)
    return root
  }
  const union = (left: string, right: string) => {
    const leftRoot = find(left)
    const rightRoot = find(right)
    if (leftRoot !== rightRoot) parent.set(rightRoot, leftRoot)
  }

  for (let leftIndex = 0; leftIndex < records.length; leftIndex += 1) {
    const left = records[leftIndex]
    if (!left) continue
    for (let rightIndex = leftIndex + 1; rightIndex < records.length; rightIndex += 1) {
      const right = records[rightIndex]
      if (!right) continue
      const organizationId = organizationByRecordId[left.id]
      if (!organizationId || organizationByRecordId[right.id] !== organizationId) continue
      const match = pairMatch(left, right)
      if (!match || match.score < threshold) continue
      union(left.id, right.id)
      duplicateIds.add(left.id)
      duplicateIds.add(right.id)
      matchedPairs.push({ left: left.id, right: right.id, score: match.score, reason: match.reason })
    }
  }

  const grouped = new Map<string, DuplicateCandidate[]>()
  for (const record of records) {
    const root = parent.get(record.id)
    if (!root || !duplicateIds.has(record.id)) continue
    const list = grouped.get(root) ?? []
    list.push(record)
    grouped.set(root, list)
  }
  const groups: DuplicateMatch[] = []
  for (const members of grouped.values()) {
    if (members.length < 2) continue
    const ordered = [...members].sort((left, right) =>
      recordDate(left) - recordDate(right) || left.id.localeCompare(right.id))
    const primary = ordered[0]
    if (!primary) continue
    const organizationId = organizationByRecordId[primary.id]
    if (!organizationId) continue
    const ids = new Set(members.map(({ id }) => id))
    const pairs = matchedPairs.filter(({ left, right }) => ids.has(left) && ids.has(right))
    groups.push({
      organizationId,
      primary,
      duplicates: ordered.slice(1),
      confidence: Math.max(...pairs.map(({ score }) => score)),
      matchReasons: Array.from(new Set(pairs.flatMap(({ reason }) => reason.split('+'))))
        .filter(Boolean)
        .sort(),
    })
  }
  return groups.sort((left, right) => right.confidence - left.confidence)
}

function isPresent(value: unknown): boolean {
  return value !== undefined && value !== null && value !== ''
}

export function buildMergePreview(
  primary: DuplicateCandidate,
  duplicate: DuplicateCandidate,
): DuplicateMergePreview {
  const primaryData = primary.data ?? {}
  const duplicateData = duplicate.data ?? {}
  const mergedData: Record<string, unknown> = { ...duplicateData, ...primaryData }
  for (const [key, value] of Object.entries(duplicateData)) {
    if (!isPresent(primaryData[key])) mergedData[key] = value
  }
  const fieldValues: Array<[string, unknown, unknown, unknown]> = [
    ['title', primary.title, duplicate.title, isPresent(primary.title) ? primary.title : duplicate.title],
    ['contactName', primary.contactName, duplicate.contactName, isPresent(primary.contactName) ? primary.contactName : duplicate.contactName],
    ['phone', primary.phone, duplicate.phone, isPresent(primary.phone) ? primary.phone : duplicate.phone],
    ...Array.from(new Set([...Object.keys(primaryData), ...Object.keys(duplicateData)])).map((field) => [
      `data.${field}`,
      primaryData[field],
      duplicateData[field],
      mergedData[field],
    ] as [string, unknown, unknown, unknown]),
  ]
  return {
    primaryId: primary.id,
    duplicateId: duplicate.id,
    fields: fieldValues
      .filter(([, primaryValue, duplicateValue]) =>
        JSON.stringify(primaryValue) !== JSON.stringify(duplicateValue))
      .map(([field, primaryValue, duplicateValue, chosenValue]) => ({
        field,
        primaryValue,
        duplicateValue,
        chosenValue,
      })),
    mergedData,
  }
}

export async function mergeDuplicateRecord(
  client: SupabaseClient,
  input: {
    organizationId: string
    primaryRecordId: string
    duplicateRecordId: string
    matchReason: string
  },
): Promise<string> {
  const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
  if (!uuidPattern.test(input.organizationId)
    || !uuidPattern.test(input.primaryRecordId)
    || !uuidPattern.test(input.duplicateRecordId)
    || input.primaryRecordId === input.duplicateRecordId) {
    throw new Error('DUPLICATE_MERGE_IDS_INVALID')
  }
  const { data, error } = await client.rpc('merge_crm_records', {
    p_org_id: input.organizationId,
    p_primary_id: input.primaryRecordId,
    p_merged_id: input.duplicateRecordId,
    p_match_reason: input.matchReason.slice(0, 500),
  })
  if (error) throw new Error('DUPLICATE_MERGE_RPC_FAILED')
  if (typeof data !== 'string') throw new Error('DUPLICATE_MERGE_RESULT_INVALID')
  return data
}
