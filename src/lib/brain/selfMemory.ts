import type { ArabicDialect } from './systemBlueprint'

export type MemoryEntryType = 'winning_reply' | 'owner_faq' | 'policy_note'

export interface MemoryEntry {
  id: string
  entryType: MemoryEntryType
  questionPattern: string
  approvedAnswer: string
  dialect: string | null
  confidence: number
  usageCount: number
  isActive: boolean
}

export interface ConversationMessage {
  role: 'customer' | 'assistant' | 'user' | 'agent'
  content: string
}

export interface WinningReplyCandidate {
  entryType: 'winning_reply'
  questionPattern: string
  approvedAnswer: string
  dialect: ArabicDialect
  confidence: number
}

const DIALECT_MARKERS: ReadonlyArray<[ArabicDialect, RegExp]> = [
  ['saudi_najdi', /(?:وش|أبي|ابي|وشلون|مره|هالحين)/u],
  ['saudi_hijazi', /(?:دحين|أبغى|ابغى|إيش|فين)/u],
  ['emirati', /(?:شو|أبا|ابا|وايد|جي)/u],
  ['kuwaiti', /(?:شلون|أبي|ابي|وايد|مو)/u],
  ['egyptian', /(?:عايز|عاوز|إزاي|ازاي|كده|دلوقتي)/u],
  ['levantine', /(?:شو|بدي|كيف|هلق|كتير)/u],
]

function normalized(value: string): string {
  return value
    .normalize('NFKC')
    .toLocaleLowerCase()
    .replace(/[إأآٱ]/g, 'ا')
    .replace(/[ى]/g, 'ي')
    .replace(/[ؤئ]/g, 'ء')
    .replace(/[\u064B-\u065F\u0670ـ]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
}

function identifyDialect(text: string): ArabicDialect {
  return DIALECT_MARKERS.find(([, marker]) => marker.test(text))?.[0] ?? 'msa'
}

export function extractWinningReplies(
  messages: readonly ConversationMessage[],
  outcome: 'won' | 'closed' | 'lost' | 'open',
): WinningReplyCandidate[] {
  if (outcome !== 'won' && outcome !== 'closed') return []
  const candidates: WinningReplyCandidate[] = []
  for (let index = 0; index < messages.length; index += 1) {
    const message = messages[index]
    if (!message || (message.role !== 'customer' && message.role !== 'user')) continue
    let answerIndex = index + 1
    while (answerIndex < messages.length
      && messages[answerIndex]?.role !== 'assistant'
      && messages[answerIndex]?.role !== 'agent'
      && messages[answerIndex]?.role !== 'customer'
      && messages[answerIndex]?.role !== 'user') answerIndex += 1
    const question = message.content.trim()
    const reply = answerIndex < messages.length
      && (messages[answerIndex]?.role === 'assistant' || messages[answerIndex]?.role === 'agent')
      ? messages[answerIndex]!.content.trim()
      : ''
    if (normalized(question).length < 8 || reply.length < 12 || reply.length > 4_000) continue
    candidates.push({
      entryType: 'winning_reply',
      questionPattern: question.slice(0, 1_000),
      approvedAnswer: reply.slice(0, 4_000),
      dialect: identifyDialect(question),
      confidence: outcome === 'won' ? 0.9 : 0.75,
    })
    index = answerIndex < messages.length
      && (messages[answerIndex]?.role === 'assistant' || messages[answerIndex]?.role === 'agent')
      ? answerIndex
      : index
  }
  return candidates
}

export interface KnowledgeItem {
  name: string
  description?: string | null
  category?: string | null
}

export interface KnowledgeGap {
  normalizedQuestion: string
  question: string
  occurrences: number
}

function tokenSet(value: string): Set<string> {
  return new Set(normalized(value).split(/\s+/).filter((token) => token.length > 1))
}

function overlapsEnough(question: string, known: string): boolean {
  const questionTokens = tokenSet(question)
  const knownTokens = tokenSet(known)
  if (!questionTokens.size || !knownTokens.size) return false
  let overlap = 0
  for (const token of questionTokens) if (knownTokens.has(token)) overlap += 1
  return overlap / questionTokens.size >= 0.6
}

export function detectKnowledgeGap(
  question: string,
  knowledgeItems: readonly KnowledgeItem[],
  memoryEntries: readonly MemoryEntry[],
  existingGaps: readonly KnowledgeGap[] = [],
): KnowledgeGap | null {
  const cleanQuestion = question.trim()
  const normalizedQuestion = normalized(cleanQuestion)
  if (normalizedQuestion.length < 5) return null
  const knownFacts = knowledgeItems.flatMap((item) =>
    [item.name, item.description ?? '', item.category ?? ''])
  const activeMemory = memoryEntries
    .filter((entry) => entry.isActive)
    .flatMap((entry) => [entry.questionPattern, entry.approvedAnswer])
  if ([...knownFacts, ...activeMemory].some((fact) => overlapsEnough(cleanQuestion, fact))) {
    return null
  }
  const occurrences = existingGaps.find((gap) =>
    gap.normalizedQuestion === normalizedQuestion)?.occurrences ?? 0
  return {
    normalizedQuestion,
    question: cleanQuestion.slice(0, 2_000),
    occurrences: occurrences + 1,
  }
}

export function matchMemoryEntries(
  question: string,
  memoryEntries: readonly MemoryEntry[],
  limit = 5,
): MemoryEntry[] {
  const queryTokens = tokenSet(question)
  if (!queryTokens.size) return []
  return memoryEntries
    .filter((entry) => entry.isActive)
    .map((entry) => {
      const patternTokens = tokenSet(entry.questionPattern)
      const answerTokens = tokenSet(entry.approvedAnswer)
      const patternOverlap = [...queryTokens].filter((token) => patternTokens.has(token)).length
      const answerOverlap = [...queryTokens].filter((token) => answerTokens.has(token)).length
      const score = (patternOverlap * 2 + answerOverlap) / (queryTokens.size * 3)
      return { entry, score }
    })
    .filter(({ score }) => score >= 0.2)
    .sort((left, right) =>
      right.score - left.score
      || right.entry.confidence - left.entry.confidence
      || right.entry.usageCount - left.entry.usageCount)
    .slice(0, Math.max(0, limit))
    .map(({ entry }) => entry)
}
