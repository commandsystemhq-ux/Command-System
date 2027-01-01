import { describe, expect, it } from 'vitest'
import {
  evaluateAirtableFormula,
  formatAirtableFormula,
  parseAirtableFormula,
  type AirtableFormulaFunction,
} from '../../src/lib/airtable/formulaEngine'
import {
  buildDependencyGraph,
  findDependencyCycle,
  recalculateDependentFields,
  topologicalFieldOrder,
} from '../../src/lib/airtable/dependencyGraph'
import type { AirtableFieldDefinition } from '../../src/lib/airtable/fieldTypes'

const formulaFields = [
  { id: 'field-price', name: 'السعر' },
  { id: 'field-tags', name: 'الوسوم' },
]

function run(source: string, fields: Record<string, unknown> = {}, recordId = 'record-1') {
  return evaluateAirtableFormula(parseAirtableFormula(source, formulaFields), { fields, recordId, now: new Date('2026-12-31T12:34:56.000Z') })
}

describe('Airtable safe formula AST', () => {
  it('supports all required formula functions', () => {
    const cases: Array<[AirtableFormulaFunction, string, unknown]> = [
      ['IF', 'IF(1 = 1, "yes", "no")', 'yes'],
      ['SWITCH', 'SWITCH("a", "a", 1, "b", 2, 0)', 1],
      ['AND', 'AND(TRUE, 2 > 1)', true],
      ['OR', 'OR(FALSE, 2 > 1)', true],
      ['NOT', 'NOT(FALSE)', true],
      ['CONCATENATE', 'CONCATENATE("a", "b")', 'ab'],
      ['LEFT', 'LEFT("hello", 2)', 'he'],
      ['RIGHT', 'RIGHT("hello", 2)', 'lo'],
      ['MID', 'MID("hello", 2, 3)', 'ell'],
      ['LEN', 'LEN("hello")', 5],
      ['FIND', 'FIND("ll", "hello")', 3],
      ['SUBSTITUTE', 'SUBSTITUTE("a-b-a", "a", "x", 2)', 'a-b-x'],
      ['LOWER', 'LOWER("ABC")', 'abc'],
      ['UPPER', 'UPPER("abc")', 'ABC'],
      ['TRIM', 'TRIM("  a  ")', 'a'],
      ['SUM', 'SUM(1, 2, 3)', 6],
      ['AVERAGE', 'AVERAGE(2, 4)', 3],
      ['MIN', 'MIN(2, 4)', 2],
      ['MAX', 'MAX(2, 4)', 4],
      ['ROUND', 'ROUND(2.345, 2)', 2.35],
      ['ABS', 'ABS(-4)', 4],
      ['MOD', 'MOD(7, 4)', 3],
      ['TODAY', 'TODAY()', '2026-12-31T00:00:00.000Z'],
      ['NOW', 'NOW()', '2026-12-31T12:34:56.000Z'],
      ['DATEADD', 'DATEADD("2026-12-31T00:00:00.000Z", 2, "days")', '2027-01-02T00:00:00.000Z'],
      ['DATETIME_DIFF', 'DATETIME_DIFF("2026-12-31", "2027-01-02", "days")', 2],
      ['DATETIME_FORMAT', 'DATETIME_FORMAT("2026-12-31T12:34:56.000Z", "YYYY-MM-DD")', '2026-12-31'],
      ['BLANK', 'BLANK()', null],
      ['ARRAYJOIN', 'ARRAYJOIN({الوسوم}, " / ")', 'أ / ب'],
      ['RECORD_ID', 'RECORD_ID()', 'record-1'],
    ]
    for (const [name, source, expected] of cases) {
      const fields = name === 'ARRAYJOIN' ? { 'field-tags': ['أ', 'ب'] } : {}
      expect(run(source, fields), `${name} should evaluate`).toEqual(expected)
    }
    expect(() => run('ERROR("stop")')).toThrow('FORMULA_ERROR')
  })

  it('binds references to field IDs so a rename does not change evaluation', () => {
    const ast = parseAirtableFormula('{السعر} * 2', formulaFields)
    expect(formatAirtableFormula(ast, [{ id: 'field-price', name: 'القيمة' }, formulaFields[1]!])).toBe('({القيمة} * 2)')
    expect(evaluateAirtableFormula(ast, { fields: { 'field-price': 12 }, recordId: 'r' })).toBe(24)
  })

  it('rejects injection, malformed syntax, unknown fields, and division by zero', () => {
    expect(() => parseAirtableFormula('process.exit(1)', formulaFields)).toThrow()
    expect(() => parseAirtableFormula('new Function("return 1")()', formulaFields)).toThrow()
    expect(() => parseAirtableFormula('{غير موجود}', formulaFields)).toThrow('FORMULA_FIELD_UNKNOWN')
    expect(() => run('1 / 0')).toThrow('FORMULA_DIVISION_BY_ZERO')
  })
})

describe('Airtable field dependency graph', () => {
  const formulas = (id: string, name: string, dependencyIds: string[]): AirtableFieldDefinition => ({
    id,
    name,
    type: 'formula',
    width: 160,
    options: {
      formulaAst: {
        type: 'call',
        name: 'SUM',
        arguments: dependencyIds.map((fieldId) => ({ type: 'field', fieldId })),
      },
    },
  })

  it('detects two- and three-field cycles and orders acyclic dependencies', () => {
    const fields = [formulas('a', 'A', ['source']), formulas('b', 'B', ['a']), { id: 'source', name: 'Source', type: 'number' as const, width: 120 }]
    expect(findDependencyCycle(buildDependencyGraph(fields))).toBeNull()
    expect(topologicalFieldOrder(buildDependencyGraph(fields))).toEqual(['source', 'a', 'b'])
    expect(findDependencyCycle(buildDependencyGraph([formulas('a', 'A', ['b']), formulas('b', 'B', ['a'])]))).toEqual(['a', 'b', 'a'])
    expect(findDependencyCycle(buildDependencyGraph([
      formulas('a', 'A', ['b']), formulas('b', 'B', ['c']), formulas('c', 'C', ['a']),
    ]))).toEqual(['a', 'b', 'c', 'a'])
  })

  it('recalculates only dependent fields in topological order', () => {
    const graph = buildDependencyGraph([
      formulas('formula-a', 'A', ['source']),
      formulas('formula-b', 'B', ['formula-a']),
      formulas('unrelated', 'Unrelated', ['other-source']),
      { id: 'source', name: 'Source', type: 'number', width: 100 },
      { id: 'other-source', name: 'Other', type: 'number', width: 100 },
    ])
    const recalculated: string[] = []
    expect(recalculateDependentFields(graph, ['source'], (fieldId) => recalculated.push(fieldId)))
      .toEqual(['formula-a', 'formula-b'])
    expect(recalculated).toEqual(['formula-a', 'formula-b'])
  })
})
