import type { AirtableFieldDefinition } from './fieldTypes'

export type AirtableViewName = 'kanban' | 'calendar' | 'gallery' | 'timeline' | 'gantt' | 'list' | 'map' | 'today'
export type ViewRecord = Record<string, unknown> & { id: string }
export type ViewSetting = Record<string, unknown>

export type MissingViewField = {
  key: string
  label: string
  type: AirtableFieldDefinition['type']
}

export function businessDateKey(value: Date | string, timeZone: string): string | null {
  if (typeof value === 'string') {
    const dateOnly = value.match(/^(\d{4}-\d{2}-\d{2})$/)
    if (dateOnly) return dateOnly[1]
  }
  const date = value instanceof Date ? value : new Date(value)
  if (Number.isNaN(date.getTime())) return null
  const parts = new Intl.DateTimeFormat('en', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date)
  const values = Object.fromEntries(parts.map(({ type, value: part }) => [type, part]))
  return `${values.year}-${values.month}-${values.day}`
}

export type TodaySummaryRecord = { created_at?: unknown; cells?: unknown }

export function buildTodaySummary<T extends TodaySummaryRecord>(input: {
  contacts: readonly T[]
  deals: readonly T[]
  today: string
  timeZone: string
  stageFieldId?: string
  dueDateFieldId?: string
  stages: readonly string[]
  closedStages: readonly string[]
}): {
  newContacts: T[]
  overdueDeals: T[]
  dealsByStage: Array<{ name: string; count: number }>
  unassignedDeals: number
} {
  const readCell = (record: T, fieldId: string | undefined): unknown => {
    if (!fieldId || typeof record.cells !== 'object' || record.cells === null || Array.isArray(record.cells)) return undefined
    return (record.cells as Record<string, unknown>)[fieldId]
  }
  const stageFor = (record: T): string => {
    const value = readCell(record, input.stageFieldId)
    return typeof value === 'string' ? value : ''
  }
  return {
    newContacts: input.contacts.filter((record) =>
      typeof record.created_at === 'string'
      && businessDateKey(record.created_at, input.timeZone) === input.today,
    ),
    overdueDeals: input.deals.filter((record) => {
      const dueValue = readCell(record, input.dueDateFieldId)
      if (typeof dueValue !== 'string') return false
      const dueDate = businessDateKey(dueValue, input.timeZone)
      return dueDate !== null && dueDate < input.today && !input.closedStages.includes(stageFor(record))
    }),
    dealsByStage: input.stages.map((name) => ({
      name,
      count: input.deals.filter((record) => stageFor(record) === name).length,
    })),
    unassignedDeals: input.deals.filter((record) => !input.stages.includes(stageFor(record))).length,
  }
}

export function missingRequiredViewFields(
  view: AirtableViewName,
  fields: readonly AirtableFieldDefinition[],
): MissingViewField[] {
  if (view === 'kanban' && !fields.some((field) => field.type === 'single_select' || field.type === 'user')) {
    return [{ key: 'stackFieldId', label: 'الحالة', type: 'single_select' }]
  }
  if (view === 'calendar' && !fields.some((field) => field.type === 'date_time')) {
    return [{ key: 'dateFieldId', label: 'التاريخ', type: 'date_time' }]
  }
  if (view === 'gallery' && !fields.some((field) => field.type === 'attachment')) {
    return [{ key: 'coverFieldId', label: 'صورة الغلاف', type: 'attachment' }]
  }
  if (view === 'timeline' || view === 'gantt') {
    const dates = fields.filter((field) => field.type === 'date_time')
    return dates.length < 2
      ? [{ key: dates.length === 0 ? 'startFieldId' : 'endFieldId', label: dates.length === 0 ? 'تاريخ البدء' : 'تاريخ الانتهاء', type: 'date_time' }]
      : []
  }
  if (view === 'list' && !fields.some((field) => field.type === 'linked_record')) {
    return [{ key: 'parentFieldId', label: 'السجل الأب', type: 'linked_record' }]
  }
  if (view === 'map' && !fields.some((field) => field.type === 'single_line_text' && /موقع|مدينة|location|city/i.test(field.name))) {
    return [{ key: 'locationFieldId', label: 'الموقع', type: 'single_line_text' }]
  }
  return []
}

export function calendarDays(year: number, month: number, mode: 'month' | 'week', anchor = new Date()): Date[] {
  if (mode === 'week') {
    const start = new Date(anchor.getFullYear(), anchor.getMonth(), anchor.getDate() - anchor.getDay())
    return Array.from({ length: 7 }, (_, index) => new Date(start.getFullYear(), start.getMonth(), start.getDate() + index))
  }
  const first = new Date(year, month, 1)
  const firstVisible = new Date(year, month, 1 - first.getDay())
  return Array.from({ length: 42 }, (_, index) => new Date(firstVisible.getFullYear(), firstVisible.getMonth(), firstVisible.getDate() + index))
}

export function groupRecordsByField(rows: readonly ViewRecord[], fieldId: string): Map<string, ViewRecord[]> {
  const groups = new Map<string, ViewRecord[]>()
  for (const row of rows) {
    const value = row[fieldId]
    const key = value === null || value === undefined || value === '' ? 'بدون قيمة' : String(value)
    groups.set(key, [...(groups.get(key) ?? []), row])
  }
  return groups
}

export type HierarchyNode = { record: ViewRecord; children: HierarchyNode[] }

export function buildHierarchy(rows: readonly ViewRecord[], parentFieldId: string): HierarchyNode[] {
  const byId = new Map(rows.map((row) => [row.id, row]))
  const children = new Map<string, string[]>()
  const hasParent = new Set<string>()
  for (const row of rows) {
    const raw = row[parentFieldId]
    const parents = Array.isArray(raw) ? raw.map(String) : raw ? [String(raw)] : []
    for (const parentId of parents) {
      if (!byId.has(parentId) || parentId === row.id) continue
      const current = children.get(parentId) ?? []
      if (!current.includes(row.id)) current.push(row.id)
      children.set(parentId, current)
      hasParent.add(row.id)
    }
  }
  const visited = new Set<string>()
  const build = (id: string, ancestry: Set<string>): HierarchyNode => {
    const record = byId.get(id)
    if (!record || ancestry.has(id) || visited.has(id)) return { record: record ?? { id }, children: [] }
    visited.add(id)
    const path = new Set(ancestry).add(id)
    return {
      record,
      children: (children.get(id) ?? []).flatMap((childId) => {
        if (path.has(childId) || visited.has(childId)) return []
        return [build(childId, path)]
      }),
    }
  }
  const roots = rows.filter((row) => !hasParent.has(row.id)).map((row) => build(row.id, new Set()))
  for (const row of rows) if (!visited.has(row.id)) roots.push(build(row.id, new Set()))
  return roots
}

export type DependencyLink = { from: string; to: string }

export function recordDependencies(rows: readonly ViewRecord[], fieldId: string): DependencyLink[] {
  const known = new Set(rows.map((row) => row.id))
  return rows.flatMap((row) => {
    const raw = row[fieldId]
    const ids = Array.isArray(raw) ? raw.map(String) : raw ? [String(raw)] : []
    return ids.filter((id) => known.has(id) && id !== row.id).map((id) => ({ from: row.id, to: id }))
  })
}

export function hasDependencyCycle(recordIds: readonly string[], links: readonly DependencyLink[]): boolean {
  const graph = new Map(recordIds.map((id) => [id, [] as string[]]))
  for (const link of links) graph.get(link.from)?.push(link.to)
  const active = new Set<string>()
  const visited = new Set<string>()
  const visit = (id: string): boolean => {
    if (active.has(id)) return true
    if (visited.has(id)) return false
    active.add(id)
    for (const next of graph.get(id) ?? []) if (visit(next)) return true
    active.delete(id)
    visited.add(id)
    return false
  }
  return recordIds.some(visit)
}

export function parseLocationCoordinates(value: unknown): { latitude: number; longitude: number } | null {
  if (typeof value !== 'string') return null
  const match = /^\s*(-?\d{1,2}(?:\.\d+)?)\s*[,;]\s*(-?\d{1,3}(?:\.\d+)?)\s*$/.exec(value)
  if (!match) return null
  const latitude = Number(match[1])
  const longitude = Number(match[2])
  if (latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) return null
  return { latitude, longitude }
}

export function percentWithinDateRange(startValue: unknown, endValue: unknown, rangeStart: Date, rangeEnd: Date): {
  startPercent: number
  widthPercent: number
} | null {
  const start = Date.parse(String(startValue ?? ''))
  const end = Date.parse(String(endValue ?? ''))
  const min = rangeStart.getTime()
  const max = rangeEnd.getTime()
  if (![start, end, min, max].every(Number.isFinite) || end < start || max <= min) return null
  const span = max - min
  const left = Math.max(min, Math.min(start, max))
  const right = Math.max(left, Math.min(end, max))
  return {
    startPercent: ((left - min) / span) * 100,
    widthPercent: Math.max(1, ((right - left) / span) * 100),
  }
}
