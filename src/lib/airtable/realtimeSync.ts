export type AirtableOperationDelta = {
  op: 'patch' | 'create' | 'delete' | 'restore' | 'link'
  entityType: 'at_records' | 'at_fields' | 'at_views' | 'at_tables'
  entityId: string
  before?: Record<string, unknown>
  after?: Record<string, unknown>
}

export type AirtableRealtimeMerge = { changedEntityIds: string[] }

export function mergeAirtableDelta<T extends { id: string }>(
  rows: readonly T[],
  delta: AirtableOperationDelta,
): T[] {
  if (delta.entityType !== 'at_records') return [...rows]
  const after = delta.after
  if (delta.op === 'delete') return rows.filter((row) => row.id !== delta.entityId)
  if (!after) return [...rows]
  const merged = { ...after, id: delta.entityId } as T
  const index = rows.findIndex((row) => row.id === delta.entityId)
  if (index < 0) return delta.op === 'create' || delta.op === 'restore' ? [...rows, merged] : [...rows]
  return rows.map((row) => row.id === delta.entityId ? merged : row)
}

export function optimisticPatch<T extends { id: string }>(
  rows: readonly T[],
  recordId: string,
  patch: Record<string, unknown>,
): T[] {
  return rows.map((row) => row.id === recordId ? { ...row, ...patch } as T : row)
}
