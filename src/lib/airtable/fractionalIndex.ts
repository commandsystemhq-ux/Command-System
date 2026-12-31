const ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz'
const WIDTH = 12
const BASE = BigInt(ALPHABET.length)
const MAX_VALUE = BASE ** BigInt(WIDTH) - 1n

function decode(position: string): bigint {
  if (position.length !== WIDTH) throw new Error('INVALID_POSITION_KEY')
  let value = 0n
  for (const character of position) {
    const digit = ALPHABET.indexOf(character)
    if (digit < 0) throw new Error('INVALID_POSITION_KEY')
    value = value * BASE + BigInt(digit)
  }
  return value
}

function encode(value: bigint): string {
  if (value < 0n || value > MAX_VALUE) throw new Error('POSITION_OUT_OF_RANGE')
  let remainder = value
  let result = ''
  for (let index = 0; index < WIDTH; index += 1) {
    result = ALPHABET[Number(remainder % BASE)] + result
    remainder /= BASE
  }
  return result
}

export function fractionalIndexBetween(before: string | null, after: string | null): string {
  const lower = before === null ? 0n : decode(before)
  const upper = after === null ? MAX_VALUE : decode(after)
  if (lower >= upper) throw new Error('POSITION_BOUNDS_INVALID')
  if (upper - lower < 2n) throw new Error('POSITION_REBALANCE_REQUIRED')
  return encode(lower + (upper - lower) / 2n)
}

export function rebalanceFractionalIndexes(count: number): string[] {
  if (!Number.isSafeInteger(count) || count < 0) throw new Error('INVALID_POSITION_COUNT')
  if (BigInt(count) >= MAX_VALUE) throw new Error('POSITION_COUNT_TOO_LARGE')
  const interval = MAX_VALUE / BigInt(count + 1)
  return Array.from({ length: count }, (_, index) => encode(interval * BigInt(index + 1)))
}
