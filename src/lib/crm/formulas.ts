export type FormulaValue = string | number | boolean | Date | null

export type FormulaNode =
  | { type: 'literal'; value: FormulaValue }
  | { type: 'field'; name: string }
  | { type: 'unary'; operator: 'NOT' | '+' | '-'; operand: FormulaNode }
  | { type: 'binary'; operator: string; left: FormulaNode; right: FormulaNode }
  | { type: 'call'; name: string; arguments: FormulaNode[] }

interface Token {
  type: 'number' | 'string' | 'identifier' | 'operator' | 'punctuation' | 'eof'
  value: string
}

const FORBIDDEN_NAMES = new Set([
  '__proto__',
  'prototype',
  'constructor',
  'process',
  'global',
  'globalthis',
  'window',
  'document',
  'function',
  'eval',
  'require',
  'import',
  'this',
])

const FORMULA_FUNCTIONS = new Set([
  'IF',
  'CONCAT',
  'SUM',
  'AVG',
  'ROUND',
  'MIN',
  'MAX',
  'DAYS_SINCE',
])

function tokenize(source: string): Token[] {
  const tokens: Token[] = []
  let index = 0
  while (index < source.length) {
    const character = source[index] ?? ''
    if (/\s/.test(character)) {
      index += 1
      continue
    }
    const number = /^(?:\d+(?:\.\d*)?|\.\d+)/.exec(source.slice(index))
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
          if (escaped === undefined) throw new Error('INVALID_FORMULA_STRING')
          const escapes: Record<string, string> = {
            '\\': '\\',
            '"': '"',
            "'": "'",
            n: '\n',
            r: '\r',
            t: '\t',
          }
          const decoded = escapes[escaped]
          if (decoded === undefined) throw new Error('INVALID_FORMULA_ESCAPE')
          value += decoded
          index += 2
          continue
        }
        value += next
        index += 1
      }
      if (!closed) throw new Error('UNTERMINATED_FORMULA_STRING')
      tokens.push({ type: 'string', value })
      continue
    }
    const identifier = /^[A-Za-z_][A-Za-z0-9_]*/.exec(source.slice(index))
    if (identifier) {
      const value = identifier[0]
      if (FORBIDDEN_NAMES.has(value.toLowerCase())) throw new Error('UNSAFE_FORMULA_IDENTIFIER')
      tokens.push({ type: 'identifier', value })
      index += value.length
      continue
    }
    const operator = /^(?:>=|<=|!=|[+\-*/=<>])/.exec(source.slice(index))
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
    throw new Error('INVALID_FORMULA_TOKEN')
  }
  tokens.push({ type: 'eof', value: '' })
  return tokens
}

class FormulaParser {
  private index = 0
  private readonly tokens: Token[]

  constructor(tokens: Token[]) {
    this.tokens = tokens
  }

  private current(): Token {
    return this.tokens[this.index] ?? { type: 'eof', value: '' }
  }

  private consume(value?: string): Token {
    const token = this.current()
    if (value !== undefined && token.value.toUpperCase() !== value) {
      throw new Error('INVALID_FORMULA_SYNTAX')
    }
    this.index += 1
    return token
  }

  parse(): FormulaNode {
    const node = this.parseOr()
    if (this.current().type !== 'eof') throw new Error('INVALID_FORMULA_SYNTAX')
    return node
  }

  private parseOr(): FormulaNode {
    let node = this.parseAnd()
    while (this.current().value.toUpperCase() === 'OR') {
      this.consume()
      node = { type: 'binary', operator: 'OR', left: node, right: this.parseAnd() }
    }
    return node
  }

  private parseAnd(): FormulaNode {
    let node = this.parseComparison()
    while (this.current().value.toUpperCase() === 'AND') {
      this.consume()
      node = { type: 'binary', operator: 'AND', left: node, right: this.parseComparison() }
    }
    return node
  }

  private parseComparison(): FormulaNode {
    let node = this.parseAdditive()
    while (this.current().type === 'operator'
      && ['=', '!=', '>', '<', '>=', '<='].includes(this.current().value)) {
      const operator = this.consume().value
      node = { type: 'binary', operator, left: node, right: this.parseAdditive() }
    }
    return node
  }

  private parseAdditive(): FormulaNode {
    let node = this.parseMultiplicative()
    while (this.current().value === '+' || this.current().value === '-') {
      const operator = this.consume().value
      node = { type: 'binary', operator, left: node, right: this.parseMultiplicative() }
    }
    return node
  }

  private parseMultiplicative(): FormulaNode {
    let node = this.parseUnary()
    while (this.current().value === '*' || this.current().value === '/') {
      const operator = this.consume().value
      node = { type: 'binary', operator, left: node, right: this.parseUnary() }
    }
    return node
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
    if (token.value === '(') {
      this.consume('(')
      const expression = this.parseOr()
      this.consume(')')
      return expression
    }
    if (token.type === 'identifier') {
      this.consume()
      const normalized = token.value.toUpperCase()
      if (normalized === 'TRUE') return { type: 'literal', value: true }
      if (normalized === 'FALSE') return { type: 'literal', value: false }
      if (normalized === 'NULL') return { type: 'literal', value: null }
      if (this.current().value !== '(') return { type: 'field', name: token.value }
      if (!FORMULA_FUNCTIONS.has(normalized)) throw new Error('UNKNOWN_FORMULA_FUNCTION')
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
      return { type: 'call', name: normalized, arguments: args }
    }
    throw new Error('INVALID_FORMULA_SYNTAX')
  }
}

export function parseFormula(source: string): FormulaNode {
  if (!source.trim() || source.length > 2_000) throw new Error('FORMULA_LENGTH_INVALID')
  return new FormulaParser(tokenize(source)).parse()
}

function truthy(value: FormulaValue): boolean {
  return value !== null && value !== false && value !== 0 && value !== ''
}

function numberValue(value: FormulaValue): number {
  const number = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(number)) throw new Error('FORMULA_NUMBER_REQUIRED')
  return number
}

function compareValues(left: FormulaValue, right: FormulaValue): number {
  if (left instanceof Date || right instanceof Date) {
    const leftDate = left instanceof Date ? left.getTime() : Date.parse(String(left))
    const rightDate = right instanceof Date ? right.getTime() : Date.parse(String(right))
    if (!Number.isFinite(leftDate) || !Number.isFinite(rightDate)) throw new Error('FORMULA_DATE_REQUIRED')
    return leftDate - rightDate
  }
  if (typeof left === 'number' && typeof right === 'number') return left - right
  const leftText = String(left ?? '')
  const rightText = String(right ?? '')
  return leftText === rightText ? 0 : leftText < rightText ? -1 : 1
}

function requireArity(name: string, args: FormulaValue[], min: number, max = min): void {
  if (args.length < min || args.length > max) throw new Error(`FORMULA_ARITY_${name}`)
}

function callFunction(name: string, args: FormulaValue[], now: Date): FormulaValue {
  if (name === 'IF') {
    requireArity(name, args, 3)
    return truthy(args[0] ?? null) ? args[1] ?? null : args[2] ?? null
  }
  if (name === 'CONCAT') {
    requireArity(name, args, 1, 100)
    return args.map((value) => value === null ? '' : String(value)).join('')
  }
  if (name === 'DAYS_SINCE') {
    requireArity(name, args, 1)
    const input = args[0]
    const date = input instanceof Date ? input.getTime() : Date.parse(String(input ?? ''))
    if (!Number.isFinite(date)) throw new Error('FORMULA_DATE_REQUIRED')
    return Math.floor((now.getTime() - date) / 86_400_000)
  }
  if (name === 'ROUND') {
    requireArity(name, args, 1, 2)
    const digits = args[1] === undefined ? 0 : numberValue(args[1])
    if (!Number.isInteger(digits) || digits < 0 || digits > 10) throw new Error('FORMULA_ROUND_PRECISION_INVALID')
    const factor = 10 ** digits
    return Math.round((numberValue(args[0] ?? null) + Number.EPSILON) * factor) / factor
  }
  requireArity(name, args, 1, 100)
  const numbers = args.map((value) => numberValue(value))
  if (name === 'SUM') return numbers.reduce((sum, value) => sum + value, 0)
  if (name === 'AVG') return numbers.reduce((sum, value) => sum + value, 0) / numbers.length
  if (name === 'MIN') return Math.min(...numbers)
  if (name === 'MAX') return Math.max(...numbers)
  throw new Error('UNKNOWN_FORMULA_FUNCTION')
}

function evaluateNode(
  node: FormulaNode,
  fields: Readonly<Record<string, FormulaValue>>,
  now: Date,
): FormulaValue {
  if (node.type === 'literal') return node.value
  if (node.type === 'field') {
    if (FORBIDDEN_NAMES.has(node.name.toLowerCase())) throw new Error('UNSAFE_FORMULA_IDENTIFIER')
    if (!Object.hasOwn(fields, node.name)) throw new Error('UNKNOWN_FORMULA_FIELD')
    const value = fields[node.name]
    if (value === null || typeof value === 'string' || typeof value === 'number'
      || typeof value === 'boolean' || value instanceof Date) return value
    throw new Error('UNSUPPORTED_FORMULA_FIELD_TYPE')
  }
  if (node.type === 'unary') {
    const operand = evaluateNode(node.operand, fields, now)
    if (node.operator === 'NOT') return !truthy(operand)
    const number = numberValue(operand)
    return node.operator === '-' ? -number : number
  }
  if (node.type === 'binary') {
    const left = evaluateNode(node.left, fields, now)
    if (node.operator === 'AND') return truthy(left) && truthy(evaluateNode(node.right, fields, now))
    if (node.operator === 'OR') return truthy(left) || truthy(evaluateNode(node.right, fields, now))
    const right = evaluateNode(node.right, fields, now)
    if (node.operator === '=') return left === right
      || (left !== null && right !== null && compareValues(left, right) === 0)
    if (node.operator === '!=') return !(left === right
      || (left !== null && right !== null && compareValues(left, right) === 0))
    if (['+', '-', '*', '/'].includes(node.operator)) {
      const leftNumber = numberValue(left)
      const rightNumber = numberValue(right)
      if (node.operator === '+') return leftNumber + rightNumber
      if (node.operator === '-') return leftNumber - rightNumber
      if (node.operator === '*') return leftNumber * rightNumber
      return rightNumber === 0 ? null : leftNumber / rightNumber
    }
    const comparison = compareValues(left, right)
    if (node.operator === '>') return comparison > 0
    if (node.operator === '<') return comparison < 0
    if (node.operator === '>=') return comparison >= 0
    if (node.operator === '<=') return comparison <= 0
    throw new Error('INVALID_FORMULA_OPERATOR')
  }
  if (node.name === 'IF') {
    const [condition, yes, no] = node.arguments
    if (!condition || !yes || !no) throw new Error('FORMULA_ARITY_IF')
    return truthy(evaluateNode(condition, fields, now))
      ? evaluateNode(yes, fields, now)
      : evaluateNode(no, fields, now)
  }
  const args = node.arguments.map((argument) => evaluateNode(argument, fields, now))
  return callFunction(node.name, args, now)
}

export function evaluateFormula(
  source: string | FormulaNode,
  fields: Readonly<Record<string, FormulaValue>>,
  now = new Date(),
): FormulaValue {
  const ast = typeof source === 'string' ? parseFormula(source) : source
  return evaluateNode(ast, fields, now)
}
