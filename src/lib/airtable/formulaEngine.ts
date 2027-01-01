export type FormulaValue = string | number | boolean | null | FormulaValue[]

export type FormulaNode =
  | { type: 'literal'; value: string | number | boolean | null }
  | { type: 'field'; fieldId: string }
  | { type: 'unary'; operator: 'NOT' | '+' | '-'; operand: FormulaNode }
  | { type: 'binary'; operator: string; left: FormulaNode; right: FormulaNode }
  | { type: 'call'; name: AirtableFormulaFunction; arguments: FormulaNode[] }

export type AirtableFormulaFunction =
  | 'IF' | 'SWITCH' | 'AND' | 'OR' | 'NOT' | 'CONCATENATE'
  | 'LEFT' | 'RIGHT' | 'MID' | 'LEN' | 'FIND' | 'SUBSTITUTE'
  | 'LOWER' | 'UPPER' | 'TRIM' | 'SUM' | 'AVERAGE' | 'MIN' | 'MAX'
  | 'ROUND' | 'ABS' | 'MOD' | 'TODAY' | 'NOW' | 'DATEADD'
  | 'DATETIME_DIFF' | 'DATETIME_FORMAT' | 'BLANK' | 'ERROR'
  | 'ARRAYJOIN' | 'RECORD_ID'

export type FormulaFieldReference = { id: string; name: string }

type Token = {
  type: 'number' | 'string' | 'identifier' | 'field' | 'operator' | 'punctuation' | 'eof'
  value: string
}

type FormulaEvaluationContext = {
  fields: Readonly<Record<string, unknown>>
  recordId: string
  now: Date
}

const FUNCTION_NAMES = new Set<AirtableFormulaFunction>([
  'IF', 'SWITCH', 'AND', 'OR', 'NOT', 'CONCATENATE',
  'LEFT', 'RIGHT', 'MID', 'LEN', 'FIND', 'SUBSTITUTE',
  'LOWER', 'UPPER', 'TRIM', 'SUM', 'AVERAGE', 'MIN', 'MAX',
  'ROUND', 'ABS', 'MOD', 'TODAY', 'NOW', 'DATEADD',
  'DATETIME_DIFF', 'DATETIME_FORMAT', 'BLANK', 'ERROR',
  'ARRAYJOIN', 'RECORD_ID',
])

const FORBIDDEN_NAMES = new Set([
  '__proto__', 'prototype', 'constructor', 'process', 'global',
  'globalthis', 'window', 'document', 'function', 'eval', 'require',
  'import', 'this',
])

export const FORMULA_SIGNATURES: Readonly<Record<AirtableFormulaFunction, string>> = {
  IF: 'IF(condition, valueIfTrue, valueIfFalse)',
  SWITCH: 'SWITCH(expression, match, result, ..., default?)',
  AND: 'AND(value1, value2, ...)',
  OR: 'OR(value1, value2, ...)',
  NOT: 'NOT(value)',
  CONCATENATE: 'CONCATENATE(value1, value2, ...)',
  LEFT: 'LEFT(text, count)',
  RIGHT: 'RIGHT(text, count)',
  MID: 'MID(text, start, count)',
  LEN: 'LEN(text)',
  FIND: 'FIND(searchFor, text, start?)',
  SUBSTITUTE: 'SUBSTITUTE(text, old, new, occurrence?)',
  LOWER: 'LOWER(text)',
  UPPER: 'UPPER(text)',
  TRIM: 'TRIM(text)',
  SUM: 'SUM(value1, value2, ...)',
  AVERAGE: 'AVERAGE(value1, value2, ...)',
  MIN: 'MIN(value1, value2, ...)',
  MAX: 'MAX(value1, value2, ...)',
  ROUND: 'ROUND(number, precision?)',
  ABS: 'ABS(number)',
  MOD: 'MOD(number, divisor)',
  TODAY: 'TODAY()',
  NOW: 'NOW()',
  DATEADD: 'DATEADD(date, amount, unit)',
  DATETIME_DIFF: 'DATETIME_DIFF(start, end, unit)',
  DATETIME_FORMAT: 'DATETIME_FORMAT(date, format)',
  BLANK: 'BLANK()',
  ERROR: 'ERROR(message?)',
  ARRAYJOIN: 'ARRAYJOIN(values, separator?)',
  RECORD_ID: 'RECORD_ID()',
}

function tokenize(source: string): Token[] {
  const tokens: Token[] = []
  let index = 0
  while (index < source.length) {
    const rest = source.slice(index)
    const character = source[index] ?? ''
    if (/\s/.test(character)) {
      index += 1
      continue
    }
    const field = /^\{([^{}]+)\}/.exec(rest)
    if (field) {
      const name = field[1]?.trim()
      if (!name) throw new Error('FORMULA_FIELD_EMPTY')
      tokens.push({ type: 'field', value: name })
      index += field[0].length
      continue
    }
    const number = /^(?:\d+(?:\.\d*)?|\.\d+)/.exec(rest)
    if (number) {
      tokens.push({ type: 'number', value: number[0] })
      index += number[0].length
      continue
    }
    if (character === '"' || character === "'") {
      const quote = character
      let value = ''
      index += 1
      let closed = false
      while (index < source.length) {
        const next = source[index] ?? ''
        if (next === quote) {
          index += 1
          closed = true
          break
        }
        if (next === '\\') {
          const escaped = source[index + 1]
          const escapes: Readonly<Record<string, string>> = {
            '\\': '\\', '"': '"', "'": "'", n: '\n', r: '\r', t: '\t',
          }
          if (escaped === undefined || escapes[escaped] === undefined) throw new Error('FORMULA_ESCAPE_INVALID')
          value += escapes[escaped]
          index += 2
          continue
        }
        value += next
        index += 1
      }
      if (!closed) throw new Error('FORMULA_STRING_UNCLOSED')
      tokens.push({ type: 'string', value })
      continue
    }
    const identifier = /^[A-Za-z_][A-Za-z0-9_]*/.exec(rest)
    if (identifier) {
      if (FORBIDDEN_NAMES.has(identifier[0].toLowerCase())) throw new Error('FORMULA_IDENTIFIER_UNSAFE')
      tokens.push({ type: 'identifier', value: identifier[0] })
      index += identifier[0].length
      continue
    }
    const operator = /^(?:>=|<=|!=|[+\-*/&=<>])/.exec(rest)
    if (operator) {
      tokens.push({ type: 'operator', value: operator[0] })
      index += operator[0].length
      continue
    }
    if ('(),'.includes(character)) {
      tokens.push({ type: 'punctuation', value: character })
      index += 1
      continue
    }
    throw new Error('FORMULA_TOKEN_INVALID')
  }
  tokens.push({ type: 'eof', value: '' })
  return tokens
}

class Parser {
  private index = 0
  private readonly tokens: Token[]
  private readonly fields: readonly FormulaFieldReference[]

  constructor(tokens: Token[], fields: readonly FormulaFieldReference[]) {
    this.tokens = tokens
    this.fields = fields
  }

  private current(): Token {
    return this.tokens[this.index] ?? { type: 'eof', value: '' }
  }

  private consume(value?: string): Token {
    const token = this.current()
    if (value !== undefined && token.value.toUpperCase() !== value) throw new Error('FORMULA_SYNTAX_INVALID')
    this.index += 1
    return token
  }

  parse(): FormulaNode {
    const result = this.parseOr()
    if (this.current().type !== 'eof') throw new Error('FORMULA_SYNTAX_INVALID')
    return result
  }

  private parseOr(): FormulaNode {
    let result = this.parseAnd()
    while (this.current().value.toUpperCase() === 'OR') {
      this.consume()
      result = { type: 'binary', operator: 'OR', left: result, right: this.parseAnd() }
    }
    return result
  }

  private parseAnd(): FormulaNode {
    let result = this.parseComparison()
    while (this.current().value.toUpperCase() === 'AND') {
      this.consume()
      result = { type: 'binary', operator: 'AND', left: result, right: this.parseComparison() }
    }
    return result
  }

  private parseComparison(): FormulaNode {
    let result = this.parseConcatenation()
    while (this.current().type === 'operator' && ['=', '!=', '>', '<', '>=', '<='].includes(this.current().value)) {
      const operator = this.consume().value
      result = { type: 'binary', operator, left: result, right: this.parseConcatenation() }
    }
    return result
  }

  private parseConcatenation(): FormulaNode {
    let result = this.parseAdditive()
    while (this.current().value === '&') {
      this.consume()
      result = { type: 'binary', operator: '&', left: result, right: this.parseAdditive() }
    }
    return result
  }

  private parseAdditive(): FormulaNode {
    let result = this.parseMultiplicative()
    while (this.current().value === '+' || this.current().value === '-') {
      const operator = this.consume().value
      result = { type: 'binary', operator, left: result, right: this.parseMultiplicative() }
    }
    return result
  }

  private parseMultiplicative(): FormulaNode {
    let result = this.parseUnary()
    while (this.current().value === '*' || this.current().value === '/') {
      const operator = this.consume().value
      result = { type: 'binary', operator, left: result, right: this.parseUnary() }
    }
    return result
  }

  private parseUnary(): FormulaNode {
    const token = this.current()
    if (token.value === '+' || token.value === '-') {
      this.consume()
      return { type: 'unary', operator: token.value, operand: this.parseUnary() }
    }
    if (token.type === 'identifier' && token.value.toUpperCase() === 'NOT') {
      this.consume()
      return { type: 'unary', operator: 'NOT', operand: this.parseUnary() }
    }
    return this.parsePrimary()
  }

  private parsePrimary(): FormulaNode {
    const token = this.current()
    if (token.type === 'number') {
      this.consume()
      return { type: 'literal', value: Number(token.value) }
    }
    if (token.type === 'string') {
      this.consume()
      return { type: 'literal', value: token.value }
    }
    if (token.type === 'field') {
      this.consume()
      const matches = this.fields.filter((field) => field.name.toLocaleLowerCase() === token.value.toLocaleLowerCase())
      if (!matches.length) throw new Error('FORMULA_FIELD_UNKNOWN')
      if (matches.length > 1) throw new Error('FORMULA_FIELD_AMBIGUOUS')
      return { type: 'field', fieldId: matches[0]!.id }
    }
    if (token.value === '(') {
      this.consume('(')
      const result = this.parseOr()
      this.consume(')')
      return result
    }
    if (token.type === 'identifier') {
      this.consume()
      const normalized = token.value.toUpperCase()
      if (normalized === 'TRUE') return { type: 'literal', value: true }
      if (normalized === 'FALSE') return { type: 'literal', value: false }
      if (normalized === 'NULL') return { type: 'literal', value: null }
      if (this.current().value !== '(') throw new Error('FORMULA_FIELD_BRACES_REQUIRED')
      if (!FUNCTION_NAMES.has(normalized as AirtableFormulaFunction)) throw new Error('FORMULA_FUNCTION_UNKNOWN')
      this.consume('(')
      const args: FormulaNode[] = []
      if (this.current().value !== ')') {
        args.push(this.parseOr())
        while (this.current().value === ',') {
          this.consume(',')
          args.push(this.parseOr())
        }
      }
      this.consume(')')
      return { type: 'call', name: normalized as AirtableFormulaFunction, arguments: args }
    }
    throw new Error('FORMULA_SYNTAX_INVALID')
  }
}

export function parseAirtableFormula(source: string, fields: readonly FormulaFieldReference[]): FormulaNode {
  if (!source.trim() || source.length > 4000) throw new Error('FORMULA_LENGTH_INVALID')
  return new Parser(tokenize(source), fields).parse()
}

export function formatAirtableFormula(node: FormulaNode, fields: readonly FormulaFieldReference[]): string {
  if (node.type === 'literal') {
    if (typeof node.value === 'string') return `"${node.value.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`
    if (node.value === null) return 'BLANK()'
    return String(node.value)
  }
  if (node.type === 'field') return `{${fields.find((field) => field.id === node.fieldId)?.name ?? `حقل محذوف ${node.fieldId}`}}`
  if (node.type === 'unary') return node.operator === 'NOT'
    ? `NOT(${formatAirtableFormula(node.operand, fields)})`
    : `${node.operator}(${formatAirtableFormula(node.operand, fields)})`
  if (node.type === 'binary') return `(${formatAirtableFormula(node.left, fields)} ${node.operator} ${formatAirtableFormula(node.right, fields)})`
  return `${node.name}(${node.arguments.map((argument) => formatAirtableFormula(argument, fields)).join(', ')})`
}

export function formulaDependencies(node: FormulaNode): string[] {
  if (node.type === 'field') return [node.fieldId]
  if (node.type === 'literal') return []
  if (node.type === 'unary') return formulaDependencies(node.operand)
  if (node.type === 'binary') return [...formulaDependencies(node.left), ...formulaDependencies(node.right)]
  return node.arguments.flatMap(formulaDependencies)
}

function assertFormulaNode(value: unknown): value is FormulaNode {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const node = value as Record<string, unknown>
  if (node.type === 'literal') return node.value === null || ['string', 'number', 'boolean'].includes(typeof node.value)
  if (node.type === 'field') return typeof node.fieldId === 'string' && node.fieldId.length > 0
  if (node.type === 'unary') return ['NOT', '+', '-'].includes(String(node.operator)) && assertFormulaNode(node.operand)
  if (node.type === 'binary') return typeof node.operator === 'string' && assertFormulaNode(node.left) && assertFormulaNode(node.right)
  return node.type === 'call' && typeof node.name === 'string'
    && FUNCTION_NAMES.has(node.name as AirtableFormulaFunction)
    && Array.isArray(node.arguments) && node.arguments.every(assertFormulaNode)
}

export function readFormulaAst(value: unknown): FormulaNode | null {
  return assertFormulaNode(value) ? value : null
}

function asNumber(value: FormulaValue): number {
  if (value === null || value === '') return 0
  const result = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(result)) throw new Error('FORMULA_NUMBER_REQUIRED')
  return result
}

function asText(value: FormulaValue): string {
  return value === null ? '' : Array.isArray(value) ? value.map(asText).join(', ') : String(value)
}

function truthy(value: FormulaValue): boolean {
  return value !== null && value !== false && value !== 0 && value !== ''
}

function formulaDate(value: FormulaValue): Date {
  const date = value instanceof Date ? new Date(value) : new Date(String(value ?? ''))
  if (!Number.isFinite(date.getTime())) throw new Error('FORMULA_DATE_REQUIRED')
  return date
}

function arity(name: string, args: FormulaValue[], min: number, max = min): void {
  if (args.length < min || args.length > max) throw new Error(`FORMULA_ARITY_${name}`)
}

function evaluateCall(name: AirtableFormulaFunction, args: FormulaValue[], context: FormulaEvaluationContext): FormulaValue {
  if (name === 'IF') {
    arity(name, args, 3)
    return truthy(args[0] ?? null) ? args[1] ?? null : args[2] ?? null
  }
  if (name === 'SWITCH') {
    if (args.length < 3) throw new Error('FORMULA_ARITY_SWITCH')
    const expression = args[0]
    const hasDefault = args.length % 2 === 0
    const pairEnd = hasDefault ? args.length - 1 : args.length
    for (let index = 1; index < pairEnd; index += 2) {
      if (expression === args[index]) return args[index + 1] ?? null
    }
    return hasDefault ? args[args.length - 1] ?? null : null
  }
  if (name === 'AND' || name === 'OR') {
    arity(name, args, 1, 100)
    return name === 'AND' ? args.every(truthy) : args.some(truthy)
  }
  if (name === 'NOT') {
    arity(name, args, 1)
    return !truthy(args[0] ?? null)
  }
  if (name === 'CONCATENATE') {
    arity(name, args, 1, 100)
    return args.map(asText).join('')
  }
  if (name === 'LEFT' || name === 'RIGHT') {
    arity(name, args, 2)
    const text = asText(args[0] ?? null)
    const count = Math.max(0, Math.trunc(asNumber(args[1] ?? null)))
    return name === 'LEFT' ? text.slice(0, count) : text.slice(Math.max(0, text.length - count))
  }
  if (name === 'MID') {
    arity(name, args, 3)
    return asText(args[0] ?? null).slice(
      Math.max(0, Math.trunc(asNumber(args[1] ?? null)) - 1),
      Math.max(0, Math.trunc(asNumber(args[1] ?? null)) - 1) + Math.max(0, Math.trunc(asNumber(args[2] ?? null))),
    )
  }
  if (name === 'LEN') {
    arity(name, args, 1)
    return asText(args[0] ?? null).length
  }
  if (name === 'FIND') {
    arity(name, args, 2, 3)
    const start = args[2] === undefined ? 0 : Math.max(0, Math.trunc(asNumber(args[2])) - 1)
    const found = asText(args[1] ?? null).indexOf(asText(args[0] ?? null), start)
    return found < 0 ? null : found + 1
  }
  if (name === 'SUBSTITUTE') {
    arity(name, args, 3, 4)
    const text = asText(args[0] ?? null)
    const oldValue = asText(args[1] ?? null)
    if (!oldValue) return text
    const replacement = asText(args[2] ?? null)
    const occurrence = args[3] === undefined ? 0 : Math.trunc(asNumber(args[3]))
    if (occurrence < 0) throw new Error('FORMULA_ARGUMENT_INVALID')
    if (occurrence === 0) return text.split(oldValue).join(replacement)
    let foundIndex = -1
    let fromIndex = 0
    for (let current = 0; current < occurrence; current += 1) {
      foundIndex = text.indexOf(oldValue, fromIndex)
      if (foundIndex < 0) return text
      fromIndex = foundIndex + oldValue.length
    }
    return `${text.slice(0, foundIndex)}${replacement}${text.slice(foundIndex + oldValue.length)}`
  }
  if (name === 'LOWER' || name === 'UPPER' || name === 'TRIM') {
    arity(name, args, 1)
    const text = asText(args[0] ?? null)
    return name === 'LOWER' ? text.toLocaleLowerCase() : name === 'UPPER' ? text.toLocaleUpperCase() : text.trim()
  }
  if (name === 'SUM' || name === 'AVERAGE' || name === 'MIN' || name === 'MAX') {
    arity(name, args, 1, 100)
    const values = args.filter((value) => value !== null && value !== '').map(asNumber)
    if (!values.length) return name === 'SUM' ? 0 : null
    if (name === 'SUM') return values.reduce((sum, value) => sum + value, 0)
    if (name === 'AVERAGE') return values.reduce((sum, value) => sum + value, 0) / values.length
    return name === 'MIN' ? Math.min(...values) : Math.max(...values)
  }
  if (name === 'ROUND') {
    arity(name, args, 1, 2)
    const precision = args[1] === undefined ? 0 : Math.trunc(asNumber(args[1]))
    if (precision < -10 || precision > 10) throw new Error('FORMULA_PRECISION_INVALID')
    const factor = 10 ** precision
    return Math.round((asNumber(args[0] ?? null) + Number.EPSILON) * factor) / factor
  }
  if (name === 'ABS') {
    arity(name, args, 1)
    return Math.abs(asNumber(args[0] ?? null))
  }
  if (name === 'MOD') {
    arity(name, args, 2)
    const divisor = asNumber(args[1] ?? null)
    if (divisor === 0) throw new Error('FORMULA_DIVISION_BY_ZERO')
    return asNumber(args[0] ?? null) % divisor
  }
  if (name === 'TODAY' || name === 'NOW') {
    arity(name, args, 0)
    const today = new Date(context.now)
    if (name === 'TODAY') today.setUTCHours(0, 0, 0, 0)
    return today.toISOString()
  }
  if (name === 'DATEADD') {
    arity(name, args, 3)
    const date = formulaDate(args[0] ?? null)
    const amount = asNumber(args[1] ?? null)
    const unit = asText(args[2] ?? null).toLocaleLowerCase()
    if (unit === 'day' || unit === 'days') date.setUTCDate(date.getUTCDate() + amount)
    else if (unit === 'week' || unit === 'weeks') date.setUTCDate(date.getUTCDate() + amount * 7)
    else if (unit === 'month' || unit === 'months') date.setUTCMonth(date.getUTCMonth() + amount)
    else if (unit === 'year' || unit === 'years') date.setUTCFullYear(date.getUTCFullYear() + amount)
    else if (unit === 'hour' || unit === 'hours') date.setUTCHours(date.getUTCHours() + amount)
    else if (unit === 'minute' || unit === 'minutes') date.setUTCMinutes(date.getUTCMinutes() + amount)
    else if (unit === 'second' || unit === 'seconds') date.setUTCSeconds(date.getUTCSeconds() + amount)
    else throw new Error('FORMULA_DATE_UNIT_INVALID')
    return date.toISOString()
  }
  if (name === 'DATETIME_DIFF') {
    arity(name, args, 3)
    const diff = formulaDate(args[1] ?? null).getTime() - formulaDate(args[0] ?? null).getTime()
    const unit = asText(args[2] ?? null).toLocaleLowerCase()
    const divisor = unit.startsWith('week') ? 604_800_000
      : unit.startsWith('day') ? 86_400_000
        : unit.startsWith('hour') ? 3_600_000
          : unit.startsWith('minute') ? 60_000
            : unit.startsWith('second') ? 1_000 : 1
    return Math.trunc(diff / divisor)
  }
  if (name === 'DATETIME_FORMAT') {
    arity(name, args, 2)
    const date = formulaDate(args[0] ?? null)
    const tokens: Record<string, string> = {
      YYYY: String(date.getUTCFullYear()),
      MM: String(date.getUTCMonth() + 1).padStart(2, '0'),
      DD: String(date.getUTCDate()).padStart(2, '0'),
      HH: String(date.getUTCHours()).padStart(2, '0'),
      mm: String(date.getUTCMinutes()).padStart(2, '0'),
      ss: String(date.getUTCSeconds()).padStart(2, '0'),
    }
    return asText(args[1] ?? null).replace(/YYYY|MM|DD|HH|mm|ss/g, (token) => tokens[token] ?? token)
  }
  if (name === 'BLANK') {
    arity(name, args, 0)
    return null
  }
  if (name === 'ERROR') {
    arity(name, args, 0, 1)
    throw new Error(`FORMULA_ERROR:${asText(args[0] ?? null)}`)
  }
  if (name === 'ARRAYJOIN') {
    arity(name, args, 1, 2)
    const values = args[0]
    if (!Array.isArray(values)) throw new Error('FORMULA_ARRAY_REQUIRED')
    return values.map(asText).join(args[1] === undefined ? ', ' : asText(args[1]))
  }
  arity(name, args, 0)
  return context.recordId
}

function evaluateNode(node: FormulaNode, context: FormulaEvaluationContext): FormulaValue {
  if (node.type === 'literal') return node.value
  if (node.type === 'field') {
    if (!Object.hasOwn(context.fields, node.fieldId)) throw new Error('FORMULA_FIELD_UNKNOWN')
    const value = context.fields[node.fieldId]
    if (value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean'
      || Array.isArray(value)) return value as FormulaValue
    throw new Error('FORMULA_VALUE_UNSUPPORTED')
  }
  if (node.type === 'unary') {
    const value = evaluateNode(node.operand, context)
    if (node.operator === 'NOT') return !truthy(value)
    const number = asNumber(value)
    return node.operator === '-' ? -number : number
  }
  if (node.type === 'binary') {
    const left = evaluateNode(node.left, context)
    if (node.operator === 'AND' && !truthy(left)) return false
    if (node.operator === 'OR' && truthy(left)) return true
    const right = evaluateNode(node.right, context)
    if (node.operator === 'AND') return truthy(right)
    if (node.operator === 'OR') return truthy(right)
    if (node.operator === '&') return asText(left) + asText(right)
    if (node.operator === '=' || node.operator === '!=') {
      const equal = left === right || (left !== null && right !== null && asText(left) === asText(right))
      return node.operator === '=' ? equal : !equal
    }
    if (['>', '<', '>=', '<='].includes(node.operator)) {
      const comparison = typeof left === 'number' && typeof right === 'number'
        ? left - right : asText(left).localeCompare(asText(right), undefined, { numeric: true })
      if (node.operator === '>') return comparison > 0
      if (node.operator === '<') return comparison < 0
      if (node.operator === '>=') return comparison >= 0
      return comparison <= 0
    }
    if (node.operator === '+' && (typeof left === 'string' || typeof right === 'string')) return asText(left) + asText(right)
    const first = asNumber(left)
    const second = asNumber(right)
    if (node.operator === '+') return first + second
    if (node.operator === '-') return first - second
    if (node.operator === '*') return first * second
    if (node.operator === '/') {
      if (second === 0) throw new Error('FORMULA_DIVISION_BY_ZERO')
      return first / second
    }
    throw new Error('FORMULA_OPERATOR_INVALID')
  }
  if (node.name === 'IF') {
    if (node.arguments.length !== 3) throw new Error('FORMULA_ARITY_IF')
    return truthy(evaluateNode(node.arguments[0]!, context))
      ? evaluateNode(node.arguments[1]!, context)
      : evaluateNode(node.arguments[2]!, context)
  }
  if (node.name === 'SWITCH') {
    if (node.arguments.length < 3) throw new Error('FORMULA_ARITY_SWITCH')
    const expression = evaluateNode(node.arguments[0]!, context)
    const hasDefault = node.arguments.length % 2 === 0
    const pairEnd = hasDefault ? node.arguments.length - 1 : node.arguments.length
    for (let index = 1; index < pairEnd; index += 2) {
      if (expression === evaluateNode(node.arguments[index]!, context)) return evaluateNode(node.arguments[index + 1]!, context)
    }
    return hasDefault ? evaluateNode(node.arguments[node.arguments.length - 1]!, context) : null
  }
  if (node.name === 'AND') {
    if (!node.arguments.length) throw new Error('FORMULA_ARITY_AND')
    return node.arguments.every((argument) => truthy(evaluateNode(argument, context)))
  }
  if (node.name === 'OR') {
    if (!node.arguments.length) throw new Error('FORMULA_ARITY_OR')
    return node.arguments.some((argument) => truthy(evaluateNode(argument, context)))
  }
  const args = node.arguments.map((argument) => evaluateNode(argument, context))
  return evaluateCall(node.name, args, context)
}

export function evaluateAirtableFormula(
  node: FormulaNode,
  input: { fields: Readonly<Record<string, unknown>>; recordId: string; now?: Date },
): FormulaValue {
  return evaluateNode(node, { ...input, now: input.now ?? new Date() })
}

export function formulaErrorMessage(error: unknown): string {
  const code = error instanceof Error ? error.message.split(':', 1)[0] : ''
  const messages: Readonly<Record<string, string>> = {
    FORMULA_LENGTH_INVALID: 'أدخل صيغة قصيرة وصالحة.',
    FORMULA_SYNTAX_INVALID: 'تحقّق من الأقواس والعوامل وترتيب الصيغة.',
    FORMULA_FIELD_EMPTY: 'اكتب اسم الحقل داخل الأقواس المعقوفة.',
    FORMULA_FIELD_UNKNOWN: 'الحقل المشار إليه غير موجود في هذا الجدول.',
    FORMULA_FIELD_AMBIGUOUS: 'يوجد أكثر من حقل بالاسم نفسه؛ أعد تسمية أحدها.',
    FORMULA_FIELD_BRACES_REQUIRED: 'استخدم {اسم الحقل} للإشارة إلى حقل.',
    FORMULA_FUNCTION_UNKNOWN: 'اسم الدالة غير مدعوم.',
    FORMULA_ARITY_IF: 'تحتاج IF إلى شرط وقيمتين.',
    FORMULA_ARITY_SWITCH: 'تحقّق من أزواج القيم في SWITCH.',
    FORMULA_DIVISION_BY_ZERO: 'لا يمكن القسمة على صفر.',
    FORMULA_NUMBER_REQUIRED: 'تتطلب هذه العملية قيمة رقمية.',
    FORMULA_DATE_REQUIRED: 'أدخل تاريخاً صالحاً.',
    FORMULA_DATE_UNIT_INVALID: 'وحدة التاريخ غير مدعومة.',
    FORMULA_IDENTIFIER_UNSAFE: 'هذا التعبير غير مسموح به.',
    FORMULA_TOKEN_INVALID: 'تحتوي الصيغة على رمز غير مدعوم.',
    FORMULA_STRING_UNCLOSED: 'أغلق النص بعلامة اقتباس.',
    FORMULA_ESCAPE_INVALID: 'تسلسل الهروب في النص غير صالح.',
  }
  return messages[code] ?? 'تعذّر تقييم الصيغة؛ راجع المدخلات والدالة.'
}
