import { evaluateFormula, type FormulaValue } from './formulas'

export interface CRMRecordReference {
  id: string
  organizationId: string
  entityId?: string
  data: Record<string, unknown>
}

export interface CRMRelationReference {
  organizationId: string
  sourceRecordId: string
  targetRecordId: string
  relationKey: string
}

export type RollupOperation = 'count' | 'sum' | 'avg' | 'min' | 'max'

export interface RollupDefinition {
  name: string
  relationKey: string
  field: string
  operation: RollupOperation
}

function isDateValue(value: unknown): number | null {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.getTime()
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value !== 'string' || !value.trim()) return null
  if (/^[+-]?\d+(?:\.\d+)?$/.test(value.trim())) {
    const number = Number(value)
    return Number.isFinite(number) ? number : null
  }
  const timestamp = Date.parse(value)
  return Number.isFinite(timestamp) ? timestamp : null
}

export function resolveRelatedRecords(input: {
  recordId: string
  organizationId: string
  records: readonly CRMRecordReference[]
  relations: readonly CRMRelationReference[]
  relationKey?: string
}): CRMRecordReference[] {
  const linkedIds = new Set<string>()
  for (const relation of input.relations) {
    if (relation.organizationId !== input.organizationId
      || (input.relationKey && relation.relationKey !== input.relationKey)) continue
    if (relation.sourceRecordId === input.recordId) linkedIds.add(relation.targetRecordId)
    if (relation.targetRecordId === input.recordId) linkedIds.add(relation.sourceRecordId)
  }
  return input.records.filter((record) =>
    record.organizationId === input.organizationId
    && linkedIds.has(record.id)
    && record.id !== input.recordId)
}

export function computeRollup(input: {
  recordId: string
  organizationId: string
  relationKey: string
  field?: string
  operation: RollupOperation
  records: readonly CRMRecordReference[]
  relations: readonly CRMRelationReference[]
}): number {
  const linked = resolveRelatedRecords(input)
  if (input.operation === 'count') return linked.length
  if (!input.field) throw new Error('ROLLUP_FIELD_REQUIRED')
  const values = linked
    .map((record) => isDateValue(record.data[input.field!]))
    .filter((value): value is number => value !== null)
  if (values.length === 0) return 0
  if (input.operation === 'sum') return values.reduce((sum, value) => sum + value, 0)
  if (input.operation === 'avg') return values.reduce((sum, value) => sum + value, 0) / values.length
  if (input.operation === 'min') return Math.min(...values)
  return Math.max(...values)
}

export function resolveRollupFields(input: {
  record: CRMRecordReference
  definitions: readonly RollupDefinition[]
  records: readonly CRMRecordReference[]
  relations: readonly CRMRelationReference[]
}): Record<string, number> {
  return Object.fromEntries(input.definitions.map((definition) => [
    definition.name,
    computeRollup({
      recordId: input.record.id,
      organizationId: input.record.organizationId,
      relationKey: definition.relationKey,
      field: definition.field,
      operation: definition.operation,
      records: input.records,
      relations: input.relations,
    }),
  ]))
}

export function evaluateRecordFormula(input: {
  record: CRMRecordReference
  formula: string
  rollups?: Record<string, number>
  now?: Date
}): FormulaValue {
  return evaluateFormula(
    input.formula,
    { ...input.record.data, ...input.rollups, id: input.record.id },
    input.now,
  )
}
