import type { SystemBlueprint } from '../brain/systemBlueprint'
import { majorToMinor, type SupportedCurrency } from '../commerce/moneyAndVat'

/** Converts Arabic-Indic and Persian digits to ASCII so numbers can be parsed. */
export function toLatinDigits(text: string): string {
  return text
    .replace(/[٠-٩]/g, (digit) => String(digit.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (digit) => String(digit.charCodeAt(0) - 0x06f0))
}

export interface InvoiceDraft {
  customer: string
  currency: SupportedCurrency
  taxRateBps: number
  items: Array<{ name: string; quantity: number; unitPriceMinor: number }>
}

export type PendingQuestion = 'stages' | 'invoice' | 'broadcast' | null

export type EngineerIntent =
  | { kind: 'rollback' }
  | { kind: 'whatsapp' }
  | { kind: 'invoice'; draft: InvoiceDraft | null }
  | { kind: 'broadcast'; template: string }
  | { kind: 'stages'; labels: string[] | null }
  | { kind: 'faq'; topic: string; answer: string }
  | { kind: 'edit'; command: string }
  | { kind: 'help' }
  | { kind: 'unknown' }

const CURRENCY_WORDS: Array<[RegExp, SupportedCurrency]> = [
  [/(?:ريال|ر\.?\s?س|sar)/iu, 'SAR'],
  [/(?:درهم|aed)/iu, 'AED'],
  [/(?:جنيه|egp)/iu, 'EGP'],
  [/(?:دينار|kwd)/iu, 'KWD'],
  [/(?:دولار|usd|\$)/iu, 'USD'],
  [/(?:يورو|eur|€)/iu, 'EUR'],
]

/** Standard VAT per currency (basis points); currencies without a standard rate use 0. */
const VAT_BY_CURRENCY: Record<SupportedCurrency, number> = {
  SAR: 1500, AED: 500, EGP: 1400, EUR: 2100, KWD: 0, USD: 0,
}

const NAME_STOP_WORDS = new Set([
  'ريال', 'درهم', 'جنيه', 'دينار', 'دولار', 'يورو', 'بسعر', 'ب', 'مبلغ', 'قيمة', 'عن', 'على', 'x',
])

export function parseInvoiceRequest(text: string): InvoiceDraft | null {
  const latin = toLatinDigits(text)
  const currency = CURRENCY_WORDS.find(([pattern]) => pattern.test(latin))?.[1] ?? 'SAR'
  let quantity = 1
  let priceText: string | null = null
  const multiply = /(\d+(?:\.\d+)?)\s*[x×*]\s*(\d+(?:\.\d+)?)/iu.exec(latin)
  if (multiply) {
    quantity = Number(multiply[1])
    priceText = multiply[2] ?? null
  } else {
    priceText = /(\d+(?:\.\d+)?)/u.exec(latin)?.[1] ?? null
  }
  if (!priceText || !Number.isFinite(quantity) || quantity <= 0 || quantity > 100_000) return null

  let unitPriceMinor: number
  try {
    unitPriceMinor = majorToMinor(priceText, currency)
  } catch {
    return null
  }
  if (unitPriceMinor <= 0) return null

  const nameMatch = /(?:فاتورة|عرض سعر)\s+(?:للعميل\s+|لـ\s*|باسم\s+|ل)\s*([\u0621-\u064A]+(?:\s+[\u0621-\u064A]+)?)/u.exec(text)
  const words = (nameMatch?.[1] ?? '').split(/\s+/).filter((word) => word && !NAME_STOP_WORDS.has(word))
  return {
    customer: words.join(' ') || 'العميل',
    currency,
    taxRateBps: VAT_BY_CURRENCY[currency],
    items: [{ name: 'خدمة', quantity, unitPriceMinor }],
  }
}

function splitList(value: string): string[] {
  return value.split(/[،,>←\n]+/u).map((part) => part.trim()).filter(Boolean).slice(0, 12)
}

/** Maps friendly spoken Arabic onto the strict grammar understood by the chat editor. */
export function normalizeEditCommand(text: string): string | null {
  const clean = text.trim()
  const withArabicLam = (value: string) => {
    const label = value.trim().replace(/[.!؟?]+$/u, '')
    return label.startsWith('لل') ? `ال${label.slice(2)}` : label
  }
  const addField = /^(?:ضيف|أضف|اضف|زود|زوّد)\s+(?:عمود|حقل)(?:\s+جديد)?\s+(.+)$/u.exec(clean)
  if (addField?.[1]) return `أضف حقل ${withArabicLam(addField[1])}`
  const removeField = /^(?:شيل|احذف|امسح|أزل|ازل)\s+(?:عمود|حقل)\s+(.+)$/u.exec(clean)
  if (removeField?.[1]) return `احذف حقل ${withArabicLam(removeField[1])}`
  const addStage = /^(?:ضيف|أضف|اضف|زود|زوّد)\s+مرحلة\s+(.+)$/u.exec(clean)
  if (addStage?.[1]) return `أضف مرحلة ${addStage[1].trim()}`
  return clean
}

const EDIT_START = /^(?:ضيف|أضف|اضف|زود|زوّد|احذف|شيل|امسح|أزل|ازل|غيّر|غير|بدّل|بدل|رتّب|رتب|أعد|اعد|اجعل|خل|حد\s|الخصم|خصم|سياسة|مواعيد|ساعات|الدوام|لهجة|اللهجة)/u

export function classifyEngineerMessage(text: string, pending: PendingQuestion = null): EngineerIntent {
  const clean = text.trim()
  if (pending === 'stages') return { kind: 'stages', labels: splitList(clean) }
  if (pending === 'invoice') return { kind: 'invoice', draft: parseInvoiceRequest(clean) }
  if (pending === 'broadcast') return { kind: 'broadcast', template: clean }

  if (/(?:رجّ?عني|رجعني|ارجع|رجوع|تراجع|الغ[يى]\s+آخر|لآخر\s+تعديل|آخر\s+تعديل)/u.test(clean)) {
    return { kind: 'rollback' }
  }
  if (/(?:واتس(?:اب)?|whatsapp)/iu.test(clean)
    && /(?:اربط|ربط|وصّ?ل|فعّ?ل|ضيف|اضف|أضف|عايز|عاوز|ابغى|أبغى)/u.test(clean)) {
    return { kind: 'whatsapp' }
  }
  if (/(?:فاتورة|عرض\s+سعر|invoice|quote)/iu.test(clean)) {
    return { kind: 'invoice', draft: parseInvoiceRequest(clean) }
  }
  if (/(?:حملة|تذكير|ابعت\s+(?:رسالة|رسايل|عرض)|ارسل\s+(?:رسالة|رسايل|عرض)|أرسل\s+(?:رسالة|رسايل|عرض))/u.test(clean)) {
    const custom = /[:：]\s*(.{4,500})$/u.exec(clean)?.[1]?.trim()
    const template = custom
      ?? (/عرض/u.test(clean)
        ? 'أهلاً {{name}} 👋 عندنا عرض خاص ليك. حابب أرسل لك التفاصيل؟'
        : 'أهلاً {{name}} 👋 تذكير بسيط بموعدك معنا. لو محتاج تغيّره رد علينا هنا.')
    return { kind: 'broadcast', template }
  }
  const faq = /^(?:ضيف|أضف|اضف)\s+(?:رد|إجابة|اجابة)\s+(?:عن|على|لـ)\s*(.+?)\s*[:：]\s*(.{2,500})$/u.exec(clean)
  if (faq?.[1] && faq[2]) {
    const topic = faq[1].trim()
    const answer = faq[2].trim()
    if (/(?:استرجاع|استبدال|ارجاع|إرجاع)/u.test(topic)) return { kind: 'edit', command: `سياسة الاسترجاع: ${answer}` }
    if (/(?:مواعيد|ساعات|دوام)/u.test(topic)) return { kind: 'edit', command: `مواعيد العمل: ${answer}` }
    return { kind: 'faq', topic, answer }
  }
  const stages = /^(?:غيّر|غير|عدّل|عدل|بدّل|بدل)\s+مراحل(?:\s+[\u0621-\u064A]+)?(?:\s*(?:إلى|الى)?\s*[:：]?\s*(.+))?$/u.exec(clean)
  if (stages) return { kind: 'stages', labels: stages[1] ? splitList(stages[1]) : null }
  if (EDIT_START.test(clean)) {
    const command = normalizeEditCommand(clean)
    if (command) return { kind: 'edit', command }
  }
  if (/(?:مساعدة|ساعدني|تقدر|بتعمل|ايه\s+اللي|إيه\s+اللي|اعمل\s+ايه)/u.test(clean)
    || /^(?:مرحبا|اهلا|أهلاً|أهلا|هلا|السلام|صباح|مساء)/u.test(clean)) {
    return { kind: 'help' }
  }
  return { kind: 'unknown' }
}

export const ENGINEER_SUGGESTIONS: readonly string[] = [
  'ضيف عمود للمدينة',
  'اعملي فاتورة لأحمد ٣ × ١٥٠ ريال',
  'ابعت حملة تذكير',
  'رجّعني لآخر تعديل',
]

/** Plain-Arabic one-liners for the friendly "what can you do" answer. */
export const ENGINEER_CAPABILITIES: readonly string[] = [
  'أضيف أو أشيل عمود في جدول العملاء («ضيف عمود للمدينة»)',
  'أغيّر مراحل المبيعات أو سياسة الاسترجاع والخصم',
  'أجهّز فاتورة أو عرض سعر جاهز للطباعة',
  'أجهّز حملة رسائل محترمة لمواعيد الراحة وبدون إزعاج',
  'أحفظ ردود جاهزة وأرجّعك لآخر تعديل في أي وقت',
]

export const DEFAULT_QUIET_HOURS = { start: '22:00', end: '09:00' } as const

export function timezoneForDialect(dialect: string): string {
  switch (dialect) {
    case 'emirati': return 'Asia/Dubai'
    case 'kuwaiti': return 'Asia/Kuwait'
    case 'egyptian': return 'Africa/Cairo'
    case 'levantine': return 'Asia/Beirut'
    default: return 'Asia/Riyadh'
  }
}

export function inferIndustry(text: string): string {
  if (/(?:عيادة|اسنان|أسنان|طبيب|دكتور|مستشفى|صحي|جلدية)/u.test(text)) return 'عيادة'
  if (/(?:عقار|عقارات|شقق|فلل|ايجار|إيجار|تطوير)/u.test(text)) return 'عقارات'
  if (/(?:دورة|دورات|تعليم|تدريب|اكاديمية|أكاديمية|مدرسة)/u.test(text)) return 'دورات تعليمية'
  if (/(?:دعم|صيانة|خدمة\s+عملاء)/u.test(text)) return 'دعم فني'
  return 'متجر إلكتروني'
}

export const FRIENDLY_QUESTIONS: Record<string, string> = {
  working_hours: 'مواعيد شغلكم إيه؟ (مثال: يوميًا من ٩ صباحًا لـ ١٠ مساءً)',
  refund_policy: 'سياسة الاسترجاع أو الاستبدال عندكم إيه؟',
  branches: 'عندكم فروع ولا بتغطوا مناطق معيّنة؟',
  payment_methods: 'العملاء بيدفعوا إزاي؟ (مدى، كاش، تحويل…)',
  min_order: 'في حد أدنى للطلب أو الحجز؟',
  discount_policy: 'أكبر خصم تسمح بيه كام؟',
}

export const SKIP_WORDS = /^(?:مش\s+عارف|مش\s+عارفه|تخطى|تخطي|بعدين|لاحقا|لاحقًا|مفيش|لا\s+يوجد)$/u
export const BUILD_NOW_WORDS = /^(?:ابني|ابنيه|ابنِ|كمل|كمّل|يلا|جاهز|خلاص|ابدأ|ابدا)(?:\s+(?:النظام|دلوقتي|الآن|كده))?$/u

const DIALECT_LABELS: Record<string, string> = {
  saudi_najdi: 'سعودي نجدي', saudi_hijazi: 'سعودي حجازي', emirati: 'إماراتي',
  kuwaiti: 'كويتي', egyptian: 'مصري', levantine: 'شامي', msa: 'فصحى',
}

/** Plain-Arabic description of what changed between two blueprints (no field paths or keys). */
export function describeBlueprintChange(from: SystemBlueprint, to: SystemBlueprint): string[] {
  const lines: string[] = []
  const labelsOf = (items: ReadonlyArray<{ key: string; labelAr: string }>) => new Map(items.map((item) => [item.key, item.labelAr]))
  const compare = (kind: string, before: Map<string, string>, after: Map<string, string>) => {
    for (const [key, label] of after) {
      if (!before.has(key)) lines.push(`أضفت ${kind} «${label}»`)
      else if (before.get(key) !== label) lines.push(`غيّرت اسم ${kind} «${before.get(key)}» إلى «${label}»`)
    }
    for (const [key, label] of before) if (!after.has(key)) lines.push(`شلت ${kind} «${label}»`)
  }
  compare('عمود', labelsOf(from.crm.fields), labelsOf(to.crm.fields))
  compare('مرحلة', labelsOf(from.crm.stages), labelsOf(to.crm.stages))
  const orderOf = (blueprint: SystemBlueprint) => blueprint.crm.stages.map((stage) => stage.key).join('|')
  if (lines.length === 0 && orderOf(from) !== orderOf(to)) lines.push('رتّبت المراحل بالترتيب الجديد')
  if (from.policy.maxDiscountPct !== to.policy.maxDiscountPct) lines.push(`أقصى خصم بقى ${to.policy.maxDiscountPct}٪`)
  if (from.pillars.voice.tone !== to.pillars.voice.tone) lines.push(`نبرة الرد بقت «${to.pillars.voice.tone}»`)
  if (from.dialect !== to.dialect) lines.push(`لهجة الرد بقت ${DIALECT_LABELS[to.dialect] ?? 'الجديدة'}`)
  if (JSON.stringify(from.policy.refundRules) !== JSON.stringify(to.policy.refundRules)) lines.push('حدّثت سياسة الاسترجاع')
  if (from.policy.workingHours.statement !== to.policy.workingHours.statement) lines.push('حدّثت مواعيد العمل')
  return lines.length > 0 ? lines.slice(0, 5) : ['حدّثت إعدادات النظام']
}