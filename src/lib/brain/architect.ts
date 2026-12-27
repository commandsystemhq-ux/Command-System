import { z } from 'zod'
import type { ArabicDialect, BlueprintLocale, SystemBlueprint } from './systemBlueprint'

export const BusinessFactsSchema = z.object({
  working_hours: z.string().trim().min(1).max(240).optional(),
  refund_policy: z.string().trim().min(1).max(240).optional(),
  branches: z.string().trim().min(1).max(240).optional(),
  payment_methods: z.string().trim().min(1).max(240).optional(),
  min_order: z.string().trim().min(1).max(240).optional(),
  discount_policy: z.string().trim().min(1).max(240).optional(),
}).strict()

export type BusinessFacts = z.infer<typeof BusinessFactsSchema>
export type BusinessPillar = keyof BusinessFacts

export interface ArchitectQuestion {
  pillar: BusinessPillar
  question: string
}

export const BUSINESS_PILLARS: readonly ArchitectQuestion[] = [
  { pillar: 'working_hours', question: 'ما أيام وساعات العمل؟' },
  { pillar: 'refund_policy', question: 'ما سياسة الاسترجاع أو الاستبدال؟' },
  { pillar: 'branches', question: 'ما الفروع أو مناطق التغطية؟' },
  { pillar: 'payment_methods', question: 'ما طرق الدفع المتاحة؟' },
  { pillar: 'min_order', question: 'هل يوجد حد أدنى للطلب أو الحجز؟' },
  { pillar: 'discount_policy', question: 'ما أعلى خصم مسموح به؟' },
]

export const ARABIC_DIALECT_OPTIONS: readonly {
  value: ArabicDialect
  label: string
}[] = [
  { value: 'saudi_najdi', label: 'سعودي نجدي' },
  { value: 'saudi_hijazi', label: 'سعودي حجازي' },
  { value: 'emirati', label: 'إماراتي' },
  { value: 'kuwaiti', label: 'كويتي' },
  { value: 'egyptian', label: 'مصري' },
  { value: 'levantine', label: 'شامي' },
  { value: 'msa', label: 'فصحى' },
]

export interface VoiceAdapter {
  adapt(input: {
    text: string
    locale: BlueprintLocale
    dialect: ArabicDialect
    tone: string
  }): Promise<string>
}

export interface TranscriptionAdapter {
  transcribe(audio: Blob, input: { locale: BlueprintLocale; dialect: ArabicDialect }): Promise<string>
}

export const mockTranscriptionAdapter: TranscriptionAdapter = {
  async transcribe() {
    return ''
  },
}

export interface ArchitectProgress {
  answeredPillars: BusinessPillar[]
  missingPillars: BusinessPillar[]
  nextQuestion: ArchitectQuestion | null
  complete: boolean
}

export function getMissingBusinessPillars(input: Partial<BusinessFacts>): ArchitectQuestion[] {
  const facts = BusinessFactsSchema.partial().parse(input)
  return BUSINESS_PILLARS.filter(({ pillar }) => !facts[pillar]?.trim())
}

export function getNextBusinessQuestion(input: Partial<BusinessFacts>): ArchitectQuestion | null {
  return getMissingBusinessPillars(input)[0] ?? null
}

export function getArchitectProgress(
  blueprint: SystemBlueprint,
  facts: Partial<BusinessFacts>,
): ArchitectProgress {
  const missingPillars = getMissingBusinessPillars(facts).map(({ pillar }) => pillar)
  const answeredPillars = BUSINESS_PILLARS
    .map(({ pillar }) => pillar)
    .filter((pillar) => !missingPillars.includes(pillar))
  return {
    answeredPillars,
    missingPillars,
    nextQuestion: getNextBusinessQuestion(facts),
    complete: missingPillars.length === 0
      && Boolean(blueprint.pillars.guardrails.privacyRules.length),
  }
}

const FACT_PATTERNS: Record<BusinessPillar, RegExp> = {
  working_hours: /(?:ساعات|مواعيد|دوام|نفتح|نغلق|من\s+\d{1,2})/iu,
  refund_policy: /(?:استرجاع|استبدال|إرجاع|إرجاع)/iu,
  branches: /(?:فروع|فرع|نغطي|تغطية|مناطق|منطقة)/iu,
  payment_methods: /(?:طرق الدفع|الدفع|مدى|فيزا|تحويل|نقد|كاش)/iu,
  min_order: /(?:حد أدنى|الحد الأدنى|أقل طلب|اقل طلب|قيمة الحجز)/iu,
  discount_policy: /(?:خصم|تخفيض|تنزيل|discount|\d{1,2}\s*[%٪])/iu,
}

export function extractBusinessFacts(
  text: string,
  existing: Partial<BusinessFacts> = {},
): Partial<BusinessFacts> {
  const clean = text.trim().slice(0, 240)
  if (!clean) return BusinessFactsSchema.partial().parse(existing)
  const facts = BusinessFactsSchema.partial().parse(existing)
  for (const { pillar } of BUSINESS_PILLARS) {
    if (!facts[pillar] && FACT_PATTERNS[pillar].test(clean)) facts[pillar] = clean
  }
  return facts
}

export function toBlueprintIntakeFacts(facts: Partial<BusinessFacts>): Partial<BusinessFacts> {
  return BusinessFactsSchema.partial().parse(facts)
}
