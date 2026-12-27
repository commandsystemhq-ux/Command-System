import { describe, expect, it } from 'vitest'
import {
  ARABIC_DIALECT_OPTIONS,
  BUSINESS_PILLARS,
  extractBusinessFacts,
  getMissingBusinessPillars,
  getNextBusinessQuestion,
} from '../../src/lib/brain/architect'
import { applyChatEdit } from '../../src/lib/brain/chatEditor'
import {
  createDeterministicBlueprint,
  generateSystemBlueprint,
  SystemBlueprintSchema,
} from '../../src/lib/brain/systemBlueprint'

describe('Command Brain v1', () => {
  it('detects only the six missing business facts and asks the next concise question', () => {
    const empty = getMissingBusinessPillars({})
    expect(empty.map(({ pillar }) => pillar)).toEqual([
      'working_hours', 'refund_policy', 'branches',
      'payment_methods', 'min_order', 'discount_policy',
    ])
    expect(getNextBusinessQuestion({ working_hours: '9 صباحًا إلى 5 مساءً' })).toMatchObject({
      pillar: 'refund_policy',
      question: 'ما سياسة الاسترجاع أو الاستبدال؟',
    })
    const facts = extractBusinessFacts(
      'الاسترجاع خلال 14 يوم',
      { working_hours: '9 صباحًا إلى 5 مساءً' },
    )
    expect(facts).toMatchObject({
      working_hours: '9 صباحًا إلى 5 مساءً',
      refund_policy: 'الاسترجاع خلال 14 يوم',
    })
    expect(getMissingBusinessPillars(facts)).toHaveLength(4)
    expect(BUSINESS_PILLARS).toHaveLength(6)
  })

  it('offers the seven requested dialects', () => {
    expect(ARABIC_DIALECT_OPTIONS.map(({ value }) => value)).toEqual([
      'saudi_najdi', 'saudi_hijazi', 'emirati', 'kuwaiti',
      'egyptian', 'levantine', 'msa',
    ])
  })

  it.each([
    ['عيادة', 'appointments'],
    ['متجر إلكتروني', 'orders'],
  ])('generates validated industry CRM and policy blueprints for %s', (industry, entityKey) => {
    const result = createDeterministicBlueprint({
      businessName: 'مشروع النور',
      industry,
      facts: {
        working_hours: 'من 9 إلى 5',
        refund_policy: 'الاسترجاع خلال أسبوعين',
        branches: 'الرياض وجدة',
        payment_methods: 'مدى وتحويل',
        min_order: '100 ريال',
        discount_policy: 'خصم أقصى 15%',
      },
    })
    expect(SystemBlueprintSchema.safeParse(result).success).toBe(true)
    expect(result.crm.entityKey).toBe(entityKey)
    expect(result.crm.fields.length).toBeGreaterThan(1)
    expect(result.crm.stages.map((stage) => stage.order)).toEqual([0, 1, 2, 3])
    expect(result.agent.instructions).toContain(industry)
    expect(result.policy.maxDiscountPct).toBe(15)
    expect(result.policy.refundRules[0]).toContain('أسبوعين')
    expect(result.policy.workingHours.statement).toContain('9 إلى 5')
    expect(result.policy.workingHours.opensAt).toBe('09:00')
    expect(result.policy.workingHours.closesAt).toBe('17:00')
    expect(result.policy.starterRecords[0]?.stageKey).toBe('new')
  })

  it('routes blueprint generation through reasoning and safely falls back', async () => {
    const result = await generateSystemBlueprint({ businessName: 'مؤسسة الندى', industry: 'عيادة' })
    expect(result.source).toBe('fallback')
    expect(result.route.tier).toBe('reasoning')
    expect(result.blueprint.crm.entityKey).toBe('appointments')

    const invalid = await generateSystemBlueprint({ businessName: 'مؤسسة الندى' }, {
      generate: async () => ({ name: 'not a blueprint' }),
    })
    expect(invalid).toMatchObject({ source: 'fallback', fallbackReason: 'invalid_output' })
  })

  it('edits fields, stages, discount, refund and hours with validated diffs', () => {
    const initial = createDeterministicBlueprint({ industry: 'متجر إلكتروني' })
    const addedField = applyChatEdit(initial, 'أضف حقل رقم العميل')
    expect(addedField.blueprint.crm.fields.at(-1)?.labelAr).toBe('رقم العميل')
    expect(addedField.diff?.field).toBe('crm.fields.custom_field_4')

    const removed = applyChatEdit(addedField.blueprint, 'احذف حقل رقم الطلب')
    expect(removed.blueprint.crm.fields.some((field) => field.key === 'order_number')).toBe(false)

    const addedStage = applyChatEdit(removed.blueprint, 'أضف مرحلة متابعة')
    const renamed = applyChatEdit(addedStage.blueprint, 'غيّر مرحلة متابعة إلى مؤهل مبدئي')
    expect(renamed.blueprint.crm.stages.at(-1)?.labelAr).toBe('مؤهل مبدئي')
    const reordered = applyChatEdit(renamed.blueprint, 'رتّب المراحل: completed, new, qualified, payment_pending, custom_stage_5')
    expect(reordered.blueprint.crm.stages.map((stage) => stage.key)[0]).toBe('completed')

    const discount = applyChatEdit(reordered.blueprint, 'حد الخصم 12٪')
    const refund = applyChatEdit(discount.blueprint, 'سياسة الاسترجاع: خلال 14 يوم مع الفاتورة')
    const hours = applyChatEdit(refund.blueprint, 'مواعيد العمل: من الأحد للخميس 9 إلى 5')
    const tone = applyChatEdit(hours.blueprint, 'اجعل النبرة ودودة ومختصرة')
    const dialect = applyChatEdit(tone.blueprint, 'غيّر اللهجة إلى سعودي نجدي')
    expect(discount.blueprint.policy.maxDiscountPct).toBe(12)
    expect(refund.blueprint.policy.refundRules[0]).toContain('14 يوم')
    expect(hours.blueprint.policy.workingHours.statement).toContain('الأحد')
    expect(tone.blueprint.pillars.voice.tone).toBe('ودودة ومختصرة')
    expect(dialect.blueprint.dialect).toBe('saudi_najdi')
    expect(discount.route.tier).toBe('fast')
    expect(() => applyChatEdit(dialect.blueprint, 'احذف حقل غير موجود')).toThrow('FIELD_NOT_FOUND')
  })
})
