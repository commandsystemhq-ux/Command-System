export type ExperimentGoal = 'reply' | 'booking' | 'won_deal'
export type Variant = 'a' | 'b'

const MD5_SHIFTS = [
  7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
  5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
  4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
  6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
] as const

const MD5_CONSTANTS: readonly number[] = Array.from(
  { length: 64 },
  (_, index) => Math.floor(Math.abs(Math.sin(index + 1)) * 0x100000000) | 0,
)

function rotateLeft(value: number, shift: number): number {
  return (value << shift) | (value >>> (32 - shift))
}

function wordToHexLittleEndian(word: number): string {
  let out = ''
  for (let byte = 0; byte < 4; byte += 1) {
    out += ((word >>> (byte * 8)) & 0xff).toString(16).padStart(2, '0')
  }
  return out
}

/** Pure TypeScript MD5 (UTF-8 input) so the same code runs in browsers and servers. */
export function md5Hex(input: string): string {
  const bytes = new TextEncoder().encode(input)
  const length = bytes.length
  const paddedLength = (((length + 8) >>> 6) + 1) * 64
  const padded = new Uint8Array(paddedLength)
  padded.set(bytes)
  padded[length] = 0x80
  const view = new DataView(padded.buffer)
  view.setUint32(paddedLength - 8, (length << 3) >>> 0, true)
  view.setUint32(paddedLength - 4, Math.floor(length / 0x20000000), true)

  let a0 = 0x67452301 | 0
  let b0 = 0xefcdab89 | 0
  let c0 = 0x98badcfe | 0
  let d0 = 0x10325476 | 0

  for (let offset = 0; offset < paddedLength; offset += 64) {
    let a = a0
    let b = b0
    let c = c0
    let d = d0
    for (let i = 0; i < 64; i += 1) {
      let f: number
      let g: number
      if (i < 16) {
        f = (b & c) | (~b & d)
        g = i
      } else if (i < 32) {
        f = (d & b) | (~d & c)
        g = (5 * i + 1) % 16
      } else if (i < 48) {
        f = b ^ c ^ d
        g = (3 * i + 5) % 16
      } else {
        f = c ^ (b | ~d)
        g = (7 * i) % 16
      }
      const word = view.getUint32(offset + g * 4, true)
      f = (f + a + MD5_CONSTANTS[i] + word) | 0
      a = d
      d = c
      c = b
      b = (b + rotateLeft(f, MD5_SHIFTS[i])) | 0
    }
    a0 = (a0 + a) | 0
    b0 = (b0 + b) | 0
    c0 = (c0 + c) | 0
    d0 = (d0 + d) | 0
  }

  return wordToHexLittleEndian(a0) + wordToHexLittleEndian(b0) + wordToHexLittleEndian(c0) + wordToHexLittleEndian(d0)
}

/** Deterministic bucket in [0, 100). The database RPC uses the identical formula. */
export function assignmentBucket(experimentId: string, conversationId: string): number {
  const hash = md5Hex(`${experimentId}:${conversationId}`)
  return (Number.parseInt(hash.slice(0, 8), 16) % 10000) / 100
}

function clampPct(value: number): number {
  if (!Number.isFinite(value)) return 50
  return Math.min(100, Math.max(0, value))
}

export function assignVariant(experimentId: string, conversationId: string, trafficSplitPct: number): Variant {
  return assignmentBucket(experimentId, conversationId) < clampPct(trafficSplitPct) ? 'a' : 'b'
}

export interface VariantStats {
  assigned: number
  replied: number
  converted: number
}

export interface ExperimentEvaluation {
  goal: ExperimentGoal
  rateA: number
  rateB: number
  liftPct: number | null
  confidence: number
  sampleA: number
  sampleB: number
  minSampleSize: number
  sampleProgressPct: number
  winner: Variant | null
  reason: 'insufficient_sample' | 'no_clear_winner' | 'winner'
}

function successCount(goal: ExperimentGoal, stats: VariantStats): number {
  const raw = goal === 'reply' ? stats.replied : stats.converted
  return Math.min(Math.max(0, raw), Math.max(0, stats.assigned))
}

function rate(successes: number, assigned: number): number {
  return assigned > 0 ? successes / assigned : 0
}

/** Error function, Abramowitz and Stegun 7.1.26 (max error about 1.5e-7). */
function erf(x: number): number {
  const sign = x < 0 ? -1 : 1
  const abs = Math.abs(x)
  const t = 1 / (1 + 0.3275911 * abs)
  const poly = ((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592
  return sign * (1 - poly * t * Math.exp(-abs * abs))
}

function normalCdf(z: number): number {
  return 0.5 * (1 + erf(z / Math.SQRT2))
}

/** 1 - two-sided p-value of a pooled two-proportion z-test; 0 when undefined. */
function twoProportionConfidence(successA: number, totalA: number, successB: number, totalB: number): number {
  if (totalA <= 0 || totalB <= 0) return 0
  const pooled = (successA + successB) / (totalA + totalB)
  const standardError = Math.sqrt(pooled * (1 - pooled) * (1 / totalA + 1 / totalB))
  if (!Number.isFinite(standardError) || standardError === 0) return 0
  const z = (successB / totalB - successA / totalA) / standardError
  const pValue = 2 * (1 - normalCdf(Math.abs(z)))
  return Math.min(1, Math.max(0, 1 - pValue))
}

export function evaluateExperiment(input: {
  goal: ExperimentGoal
  a: VariantStats
  b: VariantStats
  minSampleSize: number
  confidenceThreshold?: number
}): ExperimentEvaluation {
  const { goal, a, b } = input
  const threshold = input.confidenceThreshold ?? 0.95
  const minSampleSize = Math.max(1, Math.floor(Number.isFinite(input.minSampleSize) ? input.minSampleSize : 1))
  const sampleA = Math.max(0, a.assigned)
  const sampleB = Math.max(0, b.assigned)
  const successA = successCount(goal, a)
  const successB = successCount(goal, b)
  const rateA = rate(successA, sampleA)
  const rateB = rate(successB, sampleB)
  const liftPct = rateA === 0 ? null : ((rateB - rateA) / rateA) * 100
  const confidence = twoProportionConfidence(successA, sampleA, successB, sampleB)
  const sampleProgressPct = Math.min(100, Math.round((100 * Math.min(sampleA, sampleB)) / minSampleSize))

  let winner: Variant | null = null
  let reason: ExperimentEvaluation['reason']
  if (sampleA < minSampleSize || sampleB < minSampleSize) {
    reason = 'insufficient_sample'
  } else if (confidence >= threshold && rateA !== rateB) {
    winner = rateA > rateB ? 'a' : 'b'
    reason = 'winner'
  } else {
    reason = 'no_clear_winner'
  }

  return { goal, rateA, rateB, liftPct, confidence, sampleA, sampleB, minSampleSize, sampleProgressPct, winner, reason }
}

export function effectiveSplitPct(experiment: {
  trafficSplitPct: number
  winner: Variant | null
  autoPromote: boolean
}): number {
  if (experiment.autoPromote && experiment.winner === 'a') return 100
  if (experiment.autoPromote && experiment.winner === 'b') return 0
  return clampPct(experiment.trafficSplitPct)
}

export function assignExperimentVariant(input: {
  experimentId: string
  conversationId: string
  trafficSplitPct: number
  winner: Variant | null
  autoPromote: boolean
}): Variant {
  if (input.autoPromote && input.winner) return input.winner
  return assignVariant(input.experimentId, input.conversationId, input.trafficSplitPct)
}
