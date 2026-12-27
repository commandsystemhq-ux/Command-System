import { z } from 'zod'
import { routeTask, type RouteResult } from '../ai/modelRouter'

export const BlueprintLocaleSchema = z.enum(['ar', 'en'])
export const ArabicDialectSchema = z.enum([
  'saudi_najdi',
  'saudi_hijazi',
  'emirati',
  'kuwaiti',
  'egyptian',
  'levantine',
  'msa',
])

const shortText = z.string().trim().min(1).max(240)
const textList = z.array(shortText).max(20)
const entityFieldSchema = z.object({
  key: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/),
  labelAr: shortText,
  labelEn: shortText,
  type: z.enum(['text', 'number', 'email', 'phone', 'date', 'select', 'boolean']),
  required: z.boolean(),
}).strict()
const pipelineStageSchema = z.object({
  key: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/),
  labelAr: shortText,
  labelEn: shortText,
  order: z.number().int().min(0).max(99),
}).strict()
const starterRecordSchema = z.object({
  title: shortText,
  contactName: shortText,
  stageKey: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/),
  data: z.record(z.string(), z.unknown()).default({}),
}).strict()
const workingHoursSchema = z.object({
  timezone: shortText,
  statement: shortText,
  days: textList,
  opensAt: z.string().regex(/^\d{2}:\d{2}$/),
  closesAt: z.string().regex(/^\d{2}:\d{2}$/),
}).strict()

export const SystemBlueprintSchema = z.object({
  version: z.literal(1),
  name: shortText,
  locale: BlueprintLocaleSchema,
  dialect: ArabicDialectSchema,
  pillars: z.object({
    business: z.object({
      name: shortText,
      industry: shortText,
      description: shortText,
    }).strict(),
    audience: z.object({
      primary: shortText,
      painPoints: textList,
    }).strict(),
    offer: z.object({
      valueProposition: shortText,
      services: textList,
    }).strict(),
    voice: z.object({
      tone: shortText,
      avoidTerms: textList,
    }).strict(),
    channels: z.object({
      enabled: z.array(z.enum(['web', 'email', 'phone', 'messaging'])).max(4),
      responseHours: z.number().int().min(0).max(168),
    }).strict(),
    guardrails: z.object({
      disallowedTopics: textList,
      privacyRules: textList,
      requireHumanReview: z.boolean(),
    }).strict(),
  }).strict(),
  crm: z.object({
    entityKey: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/),
    entityLabelAr: shortText,
    entityLabelEn: shortText,
    fields: z.array(entityFieldSchema).min(1).max(40),
    stages: z.array(pipelineStageSchema).min(1).max(20),
  }).strict(),
  agent: z.object({
    instructions: shortText,
  }).strict(),
  policy: z.object({
    maxDiscountPct: z.number().int().min(0).max(100),
    refundRules: textList,
    prohibitedPromises: textList,
    workingHours: workingHoursSchema,
    minOrder: shortText,
    branches: textList,
    paymentMethods: textList,
    starterRecords: z.array(starterRecordSchema).max(20),
  }).strict(),
}).strict().superRefine((blueprint, context) => {
  const fieldKeys = blueprint.crm.fields.map((field) => field.key)
  const stageKeys = blueprint.crm.stages.map((stage) => stage.key)
  const stageOrders = blueprint.crm.stages.map((stage) => stage.order)
  if (new Set(fieldKeys).size !== fieldKeys.length) {
    context.addIssue({ code: 'custom', path: ['crm', 'fields'], message: 'CRM field keys must be unique' })
  }
  if (new Set(stageKeys).size !== stageKeys.length) {
    context.addIssue({ code: 'custom', path: ['crm', 'stages'], message: 'CRM stage keys must be unique' })
  }
  if (new Set(stageOrders).size !== stageOrders.length) {
    context.addIssue({ code: 'custom', path: ['crm', 'stages'], message: 'CRM stage order values must be unique' })
  }
  if (blueprint.policy.starterRecords.some((record) => !stageKeys.includes(record.stageKey))) {
    context.addIssue({ code: 'custom', path: ['policy', 'starterRecords'], message: 'Starter record stage must exist in the pipeline' })
  }
})

export type SystemBlueprint = z.infer<typeof SystemBlueprintSchema>
export type BlueprintLocale = z.infer<typeof BlueprintLocaleSchema>
export type ArabicDialect = z.infer<typeof ArabicDialectSchema>

export const BlueprintIntakeSchema = z.object({
  businessName: z.string().optional(),
  industry: z.string().optional(),
  description: z.string().optional(),
  audience: z.string().optional(),
  painPoints: z.array(z.string()).optional(),
  valueProposition: z.string().optional(),
  services: z.array(z.string()).optional(),
  tone: z.string().optional(),
  locale: BlueprintLocaleSchema.optional(),
  dialect: ArabicDialectSchema.optional(),
  channels: z.array(z.enum(['web', 'email', 'phone', 'messaging'])).optional(),
  facts: z.object({
    working_hours: z.string().optional(),
    refund_policy: z.string().optional(),
    branches: z.string().optional(),
    payment_methods: z.string().optional(),
    min_order: z.string().optional(),
    discount_policy: z.string().optional(),
  }).optional(),
}).passthrough()

export type BlueprintIntake = z.infer<typeof BlueprintIntakeSchema>

function boundedText(value: unknown, fallback: string): string {
  if (typeof value !== 'string') return fallback
  const clean = Array.from(value)
    .filter((character) => {
      const codePoint = character.codePointAt(0) ?? 0
      return codePoint > 31 && codePoint !== 127
    })
    .join('')
    .trim()
    .slice(0, 240)
  return clean || fallback
}

function boundedList(value: unknown, fallback: string[]): string[] {
  if (!Array.isArray(value)) return fallback
  return value
    .filter((item): item is string => typeof item === 'string')
    .map((item) => boundedText(item, ''))
    .filter(Boolean)
    .slice(0, 20)
}

function industryBlueprint(industry: string) {
  if (/عياد|طبي|clinic/i.test(industry)) {
    return {
      entityKey: 'appointments',
      ar: 'المواعيد',
      en: 'Appointments',
      fields: [
        ['appointment_type', 'نوع الموعد', 'Appointment type', 'select', true],
        ['specialty', 'التخصص', 'Specialty', 'text', false],
        ['scheduled_at', 'وقت الموعد', 'Appointment time', 'date', false],
      ] as const,
      stages: [['new', 'طلب جديد', 'New'], ['qualified', 'مؤهل', 'Qualified'], ['booked', 'موعد محجوز', 'Booked'], ['completed', 'مكتمل', 'Completed']] as const,
    }
  }
  if (/عقار|عقارات|real estate|property/i.test(industry)) {
    return {
      entityKey: 'properties',
      ar: 'الفرص العقارية',
      en: 'Property leads',
      fields: [
        ['property_type', 'نوع العقار', 'Property type', 'select', true],
        ['budget', 'الميزانية', 'Budget', 'number', false],
        ['area', 'المنطقة', 'Area', 'text', false],
      ] as const,
      stages: [['new', 'استفسار جديد', 'New inquiry'], ['qualified', 'مؤهل', 'Qualified'], ['viewing', 'معاينة', 'Viewing'], ['closed', 'مغلق', 'Closed']] as const,
    }
  }
  if (/دور|تعليم|course|education/i.test(industry)) {
    return {
      entityKey: 'enrollments',
      ar: 'طلبات التسجيل',
      en: 'Enrollments',
      fields: [
        ['course_name', 'اسم الدورة', 'Course name', 'text', true],
        ['level', 'المستوى', 'Level', 'select', false],
        ['start_date', 'تاريخ البداية', 'Start date', 'date', false],
      ] as const,
      stages: [['new', 'استفسار', 'Inquiry'], ['qualified', 'مهتم', 'Interested'], ['enrolled', 'مسجل', 'Enrolled'], ['completed', 'مكتمل', 'Completed']] as const,
    }
  }
  if (/دعم|تقني|support|technical/i.test(industry)) {
    return {
      entityKey: 'support_cases',
      ar: 'طلبات الدعم',
      en: 'Support cases',
      fields: [
        ['issue_type', 'نوع المشكلة', 'Issue type', 'select', true],
        ['priority', 'الأولوية', 'Priority', 'select', false],
        ['device', 'الجهاز', 'Device', 'text', false],
      ] as const,
      stages: [['new', 'جديد', 'New'], ['triage', 'قيد الفرز', 'Triaged'], ['in_progress', 'قيد الحل', 'In progress'], ['resolved', 'تم الحل', 'Resolved']] as const,
    }
  }
  return {
    entityKey: 'orders',
    ar: 'الطلبات',
    en: 'Orders',
    fields: [
      ['order_number', 'رقم الطلب', 'Order number', 'text', true],
      ['product', 'المنتج', 'Product', 'text', false],
      ['amount', 'قيمة الطلب', 'Order amount', 'number', false],
    ] as const,
    stages: [['new', 'جديد', 'New'], ['qualified', 'مهتم', 'Qualified'], ['payment_pending', 'بانتظار الدفع', 'Payment pending'], ['completed', 'مكتمل', 'Completed']] as const,
  }
}

function normalizeDigits(value: string): string {
  return value
    .replace(/[٠-٩]/g, (digit) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(digit)))
    .replace(/[۰-۹]/g, (digit) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(digit)))
}

function parseClock(value: string, marker: string | undefined, closing: boolean): string | null {
  const [hoursPart, minutesPart] = value.split(':')
  let hours = Number(hoursPart)
  const minutes = Number(minutesPart ?? '0')
  if (!Number.isInteger(hours) || hours < 0 || hours > 24 || minutes < 0 || minutes > 59) return null
  const isPm = /مساء|م\b|pm/i.test(marker ?? '')
  const isAm = /صباح|ص\b|am/i.test(marker ?? '')
  if (hours < 12 && isPm) hours += 12
  if (hours === 12 && isAm) hours = 0
  if (closing && hours < 12 && !isAm && !isPm) hours += 12
  if (hours > 23) return null
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`
}

function parseWorkingHours(statement: string | undefined, fallback: string) {
  const normalized = normalizeDigits(statement ?? '')
  const timePattern = /(\d{1,2}(?::\d{2})?)\s*(صباحًا|صباحا|مساءً|مساء|ص\b|م\b|am|pm)?/giu
  const matches = Array.from(normalized.matchAll(timePattern))
  const opensAt = matches[0]
    ? parseClock(matches[0][1] ?? '', matches[0][2], false)
    : null
  const closesAt = matches[1]
    ? parseClock(matches[1][1] ?? '', matches[1][2], true)
    : null
  const dayNames = ['الأحد', 'الإثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت']
  const foundDays = dayNames.filter((day) => normalized.includes(day))
  const days = foundDays.length ? foundDays : ['الأحد', 'الإثنين', 'الثلاثاء', 'الأربعاء', 'الخميس']
  const start = opensAt ?? '09:00'
  const end = closesAt ?? '18:00'
  return {
    timezone: 'Asia/Riyadh',
    statement: boundedText(statement, fallback),
    days,
    opensAt: start < end ? start : '09:00',
    closesAt: start < end ? end : '18:00',
  }
}

export function createDeterministicBlueprint(input: BlueprintIntake = {}): SystemBlueprint {
  const validatedInput = BlueprintIntakeSchema.parse(input)
  const locale = validatedInput.locale === 'en' ? 'en' : 'ar'
  const dialect = validatedInput.dialect ?? 'msa'
  const businessName = boundedText(validatedInput.businessName, locale === 'ar' ? 'مشروعي' : 'My business')
  const industry = boundedText(validatedInput.industry, locale === 'ar' ? 'متجر إلكتروني' : 'E-commerce')
  const defaults = locale === 'ar'
    ? {
        audience: 'العملاء المحتملون',
        painPoint: 'الحصول على إجابة واضحة بسرعة',
        value: 'تقديم خدمة موثوقة تلبي احتياج العميل',
        service: 'معلومات عن الخدمات',
        tone: 'ودود وواضح ومهني',
        hours: 'الأحد إلى الخميس، 9 صباحًا إلى 6 مساءً',
      }
    : {
        audience: 'Prospective customers',
        painPoint: 'Getting a clear answer quickly',
        value: 'Reliable service that meets customer needs',
        service: 'Service information',
        tone: 'Friendly, clear, and professional',
        hours: 'Sunday through Thursday, 9 AM to 6 PM',
      }
  const crm = industryBlueprint(industry)
  const facts = validatedInput.facts
  const maxDiscount = Number(normalizeDigits(facts?.discount_policy ?? '').match(/\d{1,3}/)?.[0] ?? 10)
  const workingHours = parseWorkingHours(facts?.working_hours, defaults.hours)

  return SystemBlueprintSchema.parse({
    version: 1,
    name: businessName,
    locale,
    dialect,
    pillars: {
      business: {
        name: businessName,
        industry,
        description: boundedText(validatedInput.description, locale === 'ar' ? 'مساعد لتقديم معلومات دقيقة عن النشاط.' : 'An assistant providing accurate business information.'),
      },
      audience: {
        primary: boundedText(validatedInput.audience, defaults.audience),
        painPoints: boundedList(validatedInput.painPoints, [defaults.painPoint]),
      },
      offer: {
        valueProposition: boundedText(validatedInput.valueProposition, defaults.value),
        services: boundedList(validatedInput.services, [defaults.service]),
      },
      voice: {
        tone: boundedText(validatedInput.tone, defaults.tone),
        avoidTerms: [],
      },
      channels: {
        enabled: validatedInput.channels?.slice(0, 4) ?? ['web'],
        responseHours: 24,
      },
      guardrails: {
        disallowedTopics: locale === 'ar' ? ['معلومات غير مؤكدة'] : ['Unverified claims'],
        privacyRules: locale === 'ar'
          ? ['لا تطلب بيانات حساسة غير لازمة']
          : ['Do not request unnecessary sensitive information'],
        requireHumanReview: true,
      },
    },
    crm: {
      entityKey: crm.entityKey,
      entityLabelAr: crm.ar,
      entityLabelEn: crm.en,
      fields: crm.fields.map(([key, labelAr, labelEn, type, required]) => ({
        key, labelAr, labelEn, type, required,
      })),
      stages: crm.stages.map(([key, labelAr, labelEn], order) => ({
        key, labelAr, labelEn, order,
      })),
    },
    agent: {
      instructions: locale === 'ar'
        ? `أجب عن ${industry} بنبرة ${boundedText(validatedInput.tone, defaults.tone)}. لا تخترع معلومات، والتزم بحواجز السياسة.`
        : `Answer questions about ${industry} in a ${boundedText(validatedInput.tone, defaults.tone)} tone. Never invent facts; follow policy guardrails.`,
    },
    policy: {
      maxDiscountPct: Math.max(0, Math.min(100, maxDiscount)),
      refundRules: facts?.refund_policy ? [boundedText(facts.refund_policy, 'تخضع الشروط للمراجعة')] : [locale === 'ar' ? 'تُطبّق سياسة الاسترجاع المعتمدة فقط.' : 'Use only the approved refund policy.'],
      prohibitedPromises: locale === 'ar' ? ['ضمان نتيجة غير مؤكدة', 'تأكيد توفر غير موثق'] : ['Guaranteeing an uncertain outcome', 'Claiming unverified availability'],
      workingHours,
      minOrder: boundedText(facts?.min_order, locale === 'ar' ? 'لا يوجد حد أدنى مؤكد' : 'No confirmed minimum'),
      branches: facts?.branches ? [boundedText(facts.branches, '')] : [],
      paymentMethods: facts?.payment_methods ? [boundedText(facts.payment_methods, '')] : [],
      starterRecords: [{
        title: locale === 'ar' ? 'متابعة عميل جديد' : 'Follow up with a new lead',
        contactName: locale === 'ar' ? 'عميل تجريبي' : 'Sample customer',
        stageKey: 'new',
        data: {},
      }],
    },
  })
}

export interface BlueprintExecutor {
  generate(input: BlueprintIntake, route: RouteResult): Promise<unknown>
}

export interface BlueprintGenerationResult {
  blueprint: SystemBlueprint
  source: 'executor' | 'fallback'
  route: RouteResult
  fallbackReason?: 'executor_failed' | 'invalid_output'
}

export async function generateSystemBlueprint(
  intake: BlueprintIntake,
  executor?: BlueprintExecutor,
): Promise<BlueprintGenerationResult> {
  const validatedIntake = BlueprintIntakeSchema.parse(intake)
  const route = routeTask({
    taskType: 'architecture_plan',
    estimatedInputTokens: 1400,
    estimatedOutputTokens: 1800,
  })
  if (!executor) {
    return { blueprint: createDeterministicBlueprint(validatedIntake), source: 'fallback', route }
  }
  try {
    const output = await executor.generate(validatedIntake, route)
    const parsed = SystemBlueprintSchema.safeParse(output)
    if (parsed.success) return { blueprint: parsed.data, source: 'executor', route }
    return {
      blueprint: createDeterministicBlueprint(validatedIntake),
      source: 'fallback',
      route,
      fallbackReason: 'invalid_output',
    }
  } catch {
    return {
      blueprint: createDeterministicBlueprint(validatedIntake),
      source: 'fallback',
      route,
      fallbackReason: 'executor_failed',
    }
  }
}
