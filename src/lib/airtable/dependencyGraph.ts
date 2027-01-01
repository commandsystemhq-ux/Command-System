import { formulaDependencies, readFormulaAst } from './formulaEngine'
import type { AirtableFieldDefinition } from './fieldTypes'

export type DependencyGraph = ReadonlyMap<string, ReadonlySet<string>>

export function buildDependencyGraph(fields: readonly AirtableFieldDefinition[]): Map<string, Set<string>> {
  const knownIds = new Set(fields.map((field) => field.id))
  const graph = new Map<string, Set<string>>()
  for (const field of fields) {
    const dependencies = new Set<string>()
    const options = field.options ?? {}
    if (field.type === 'formula') {
      const ast = readFormulaAst(options.formulaAst)
      if (ast) for (const fieldId of formulaDependencies(ast)) dependencies.add(fieldId)
    }
    if (['lookup', 'count', 'rollup'].includes(field.type)) {
      if (typeof options.linkedFieldId === 'string') dependencies.add(options.linkedFieldId)
      if ((field.type === 'lookup' || field.type === 'rollup') && typeof options.lookupFieldId === 'string') {
        dependencies.add(options.lookupFieldId)
      }
      if (field.type === 'rollup' && typeof options.rollupFieldId === 'string') dependencies.add(options.rollupFieldId)
    }
    graph.set(field.id, new Set([...dependencies].filter((id) => knownIds.has(id))))
  }
  return graph
}

export function findDependencyCycle(graph: DependencyGraph): string[] | null {
  const active = new Set<string>()
  const complete = new Set<string>()
  const path: string[] = []
  const visit = (fieldId: string): string[] | null => {
    if (complete.has(fieldId)) return null
    if (active.has(fieldId)) {
      const cycleStart = path.indexOf(fieldId)
      return [...path.slice(cycleStart), fieldId]
    }
    active.add(fieldId)
    path.push(fieldId)
    for (const dependency of graph.get(fieldId) ?? []) {
      const cycle = visit(dependency)
      if (cycle) return cycle
    }
    path.pop()
    active.delete(fieldId)
    complete.add(fieldId)
    return null
  }
  for (const fieldId of graph.keys()) {
    const cycle = visit(fieldId)
    if (cycle) return cycle
  }
  return null
}

export function topologicalFieldOrder(graph: DependencyGraph): string[] {
  const cycle = findDependencyCycle(graph)
  if (cycle) throw new Error(`FIELD_DEPENDENCY_CYCLE:${cycle.join(' → ')}`)
  const visited = new Set<string>()
  const result: string[] = []
  const visit = (fieldId: string) => {
    if (visited.has(fieldId)) return
    visited.add(fieldId)
    for (const dependency of graph.get(fieldId) ?? []) visit(dependency)
    result.push(fieldId)
  }
  for (const fieldId of graph.keys()) visit(fieldId)
  return result
}

export function dependentFieldIds(graph: DependencyGraph, changedFieldIds: Iterable<string>): Set<string> {
  const dependents = new Map<string, Set<string>>()
  for (const [fieldId, dependencies] of graph) {
    for (const dependency of dependencies) {
      const current = dependents.get(dependency) ?? new Set<string>()
      current.add(fieldId)
      dependents.set(dependency, current)
    }
  }
  const affected = new Set<string>()
  const pending = [...changedFieldIds]
  while (pending.length) {
    const changed = pending.shift()
    if (!changed) continue
    for (const dependent of dependents.get(changed) ?? []) {
      if (affected.has(dependent)) continue
      affected.add(dependent)
      pending.push(dependent)
    }
  }
  return affected
}

export function recalculateDependentFields(
  graph: DependencyGraph,
  changedFieldIds: Iterable<string>,
  recalculate: (fieldId: string) => void,
): string[] {
  const affected = dependentFieldIds(graph, changedFieldIds)
  const order = topologicalFieldOrder(graph)
  const scheduled = order.filter((fieldId) => affected.has(fieldId))
  for (const fieldId of scheduled) recalculate(fieldId)
  return scheduled
}
