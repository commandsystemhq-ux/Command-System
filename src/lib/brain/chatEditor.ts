import { z } from 'zod'
import { routeTask, type RouteResult } from '../ai/modelRouter'
import { SystemBlueprintSchema, type SystemBlueprint } from './systemBlueprint'

const fieldKey = z.string().regex(/^[a-z][a-z0-9_]{0,39}$/)
const editableField = z.enum([
  'name',
  'business.name',
  'business.industry',
  'business.description',
  'audience.primary',
  'offer.valueProposition',
  'voice.tone',
  'dialect',
  'policy.maxDiscountPct',
  'policy.refundRules',
  'policy.workingHours.statement',
])

export const ChatEditCommandSchema = z.discriminatedUnion('op', [
  z.object({
    op: z.literal('set'),
    field: editableField,
    value: z.union([z.string().trim().min(1).max(240), z.number().int().min(0).max(100)]),
  }).strict(),
  z.object({
    op: z.literal('field.add'),
    key: fieldKey.optional(),
    labelAr: z.string().trim().min(1).max(100),
    labelEn: z.string().trim().min(1).max(100),
    type: z.enum(['text', 'number', 'email', 'phone', 'date', 'select', 'boolean']).default('text'),
  }).strict(),
  z.object({ op: z.literal('field.remove'), key: z.string().trim().min(1).max(100) }).strict(),
  z.object({
    op: z.literal('field.rename'),
    key: z.string().trim().min(1).max(100),
    labelAr: z.string().trim().min(1).max(100),
    labelEn: z.string().trim().min(1).max(100),
  }).strict(),
  z.object({
    op: z.literal('stage.add'),
    key: fieldKey.optional(),
    labelAr: z.string().trim().min(1).max(100),
    labelEn: z.string().trim().min(1).max(100),
  }).strict(),
  z.object({
    op: z.literal('stage.rename'),
    key: z.string().trim().min(1).max(100),
    labelAr: z.string().trim().min(1).max(100),
    labelEn: z.string().trim().min(1).max(100),
  }).strict(),
  z.object({ op: z.literal('stage.reorder'), order: z.array(z.string().trim().min(1).max(100)).min(1).max(20) }).strict(),
])

export type ChatEditCommand = z.infer<typeof ChatEditCommandSchema>

export interface ChatEditDiff {
  field: string
  before: unknown
  after: unknown
}

export interface ChatEditResult {
  blueprint: SystemBlueprint
  diff: ChatEditDiff | null
  changes: ChatEditDiff[]
  route: RouteResult
}

function commandFromNaturalLanguage(text: string): unknown {
  const clean = text.trim()
  const discount = clean.match(/(?:حد(?:د)? الخصم|الخصم(?: الأقصى| الاقصى)?|خصم أقصى)\D{0,30}(\d{1,3})\s*[%٪]/iu)
  if (discount) return { op: 'set', field: 'policy.maxDiscountPct', value: Number(discount[1]) }

  const refund = clean.match(/(?:سياسة الاسترجاع|الاسترجاع والاستبدال)\s*(?:هي|:|=|إلى|الى)?\s*(.{2,240})/iu)
  if (refund) return { op: 'set', field: 'policy.refundRules', value: refund[1].trim() }

  const hours = clean.match(/(?:مواعيد العمل|ساعات العمل|الدوام)\s*(?:هي|:|=|إلى|الى)?\s*(.{2,240})/iu)
  if (hours) return { op: 'set', field: 'policy.workingHours.statement', value: hours[1].trim() }

  const tone = clean.match(/(?:غيّر|غير|اجعل|خل)(?:\s+(?:نبرة|النبرة)(?:\s+الرد|\s+الصوت)?)\s*(?:إلى|الى|:)?\s*(.{2,120})/iu)
  if (tone) return { op: 'set', field: 'voice.tone', value: tone[1].trim() }

  const dialect = clean.match(/(?:اللهجة|لهجة)\s*(?:إلى|الى|:)?\s*(.+)/iu)
  if (dialect) {
    const name = dialect[1].trim()
    const match = [
      [/نجدي/u, 'saudi_najdi'],
      [/حجازي/u, 'saudi_hijazi'],
      [/إماراتي|اماراتي/u, 'emirati'],
      [/كويتي/u, 'kuwaiti'],
      [/مصري/u, 'egyptian'],
      [/شامي/u, 'levantine'],
      [/فصحى/u, 'msa'],
    ].find(([pattern]) => (pattern as RegExp).test(name))
    if (!match) throw new Error('DIALECT_NOT_SUPPORTED')
    return { op: 'set', field: 'dialect', value: match[1] }
  }

  const addField = clean.match(/(?:أضف|اضف)\s+(?:حقل(?:اً|ا)?(?:\s+إلى\s+CRM|\s+لـ?CRM)?)\s+(.+)/iu)
  if (addField) return { op: 'field.add', labelAr: addField[1].trim(), labelEn: addField[1].trim() }

  const removeField = clean.match(/(?:احذف|أزل|ازل)\s+(?:حقل(?:\s+CRM)?\s+)?(.+)/iu)
  if (removeField) return { op: 'field.remove', key: removeField[1].trim() }

  const renameField = clean.match(/(?:غيّر|غير|أعد تسمية|اعد تسمية)\s+حقل\s+(.+?)\s+(?:إلى|الى)\s+(.+)/iu)
  if (renameField) return { op: 'field.rename', key: renameField[1].trim(), labelAr: renameField[2].trim(), labelEn: renameField[2].trim() }

  const addStage = clean.match(/(?:أضف|اضف)\s+مرحلة(?:\s+كانبان)?\s+(.+)/iu)
  if (addStage) return { op: 'stage.add', labelAr: addStage[1].trim(), labelEn: addStage[1].trim() }

  const renameStage = clean.match(/(?:غيّر|غير|أعد تسمية|اعد تسمية)\s+مرحلة\s+(.+?)\s+(?:إلى|الى)\s+(.+)/iu)
  if (renameStage) return { op: 'stage.rename', key: renameStage[1].trim(), labelAr: renameStage[2].trim(), labelEn: renameStage[2].trim() }

  const reorder = clean.match(/(?:رتّب|رتب|أعد ترتيب|اعد ترتيب)\s+(?:مراحل|المرحلة|المراحل)\s*[:：]?\s*(.+)/iu)
  if (reorder) return { op: 'stage.reorder', order: reorder[1].split(/[،,>←]+/u).map((part) => part.trim()).filter(Boolean) }

  if (clean.startsWith('{')) {
    try {
      return JSON.parse(clean) as unknown
    } catch {
      throw new Error('INVALID_EDIT_COMMAND')
    }
  }
  throw new Error('INVALID_EDIT_COMMAND')
}

export function parseChatEditCommand(input: string | unknown): ChatEditCommand {
  const candidate = typeof input === 'string' ? commandFromNaturalLanguage(input) : input
  const result = ChatEditCommandSchema.safeParse(candidate)
  if (!result.success) throw new Error('INVALID_EDIT_COMMAND')
  if (result.data.op === 'set') {
    if (result.data.field === 'policy.maxDiscountPct') {
      if (typeof result.data.value !== 'number') throw new Error('INVALID_EDIT_VALUE')
    } else if (typeof result.data.value !== 'string') {
      throw new Error('INVALID_EDIT_VALUE')
    }
  }
  return result.data
}

function resolveField(blueprint: SystemBlueprint, key: string): number {
  const normalized = key.toLocaleLowerCase()
  return blueprint.crm.fields.findIndex((field) =>
    field.key.toLocaleLowerCase() === normalized
    || field.labelAr.toLocaleLowerCase() === normalized
    || field.labelEn.toLocaleLowerCase() === normalized,
  )
}

function resolveStage(blueprint: SystemBlueprint, key: string): number {
  const normalized = key.toLocaleLowerCase()
  return blueprint.crm.stages.findIndex((stage) =>
    stage.key.toLocaleLowerCase() === normalized
    || stage.labelAr.toLocaleLowerCase() === normalized
    || stage.labelEn.toLocaleLowerCase() === normalized,
  )
}

function applySet(blueprint: SystemBlueprint, field: z.infer<typeof editableField>, value: string | number): ChatEditDiff {
  const read = (): unknown => {
    switch (field) {
      case 'name': return blueprint.name
      case 'business.name': return blueprint.pillars.business.name
      case 'business.industry': return blueprint.pillars.business.industry
      case 'business.description': return blueprint.pillars.business.description
      case 'audience.primary': return blueprint.pillars.audience.primary
      case 'offer.valueProposition': return blueprint.pillars.offer.valueProposition
      case 'voice.tone': return blueprint.pillars.voice.tone
      case 'dialect': return blueprint.dialect
      case 'policy.maxDiscountPct': return blueprint.policy.maxDiscountPct
      case 'policy.refundRules': return blueprint.policy.refundRules
      case 'policy.workingHours.statement': return blueprint.policy.workingHours.statement
    }
  }
  const before = read()
  switch (field) {
    case 'name':
      if (typeof value !== 'string') throw new Error('INVALID_EDIT_VALUE')
      blueprint.name = value
      break
    case 'business.name':
      if (typeof value !== 'string') throw new Error('INVALID_EDIT_VALUE')
      blueprint.pillars.business.name = value
      break
    case 'business.industry':
      if (typeof value !== 'string') throw new Error('INVALID_EDIT_VALUE')
      blueprint.pillars.business.industry = value
      break
    case 'business.description':
      if (typeof value !== 'string') throw new Error('INVALID_EDIT_VALUE')
      blueprint.pillars.business.description = value
      break
    case 'audience.primary':
      if (typeof value !== 'string') throw new Error('INVALID_EDIT_VALUE')
      blueprint.pillars.audience.primary = value
      break
    case 'offer.valueProposition':
      if (typeof value !== 'string') throw new Error('INVALID_EDIT_VALUE')
      blueprint.pillars.offer.valueProposition = value
      break
    case 'voice.tone':
      if (typeof value !== 'string') throw new Error('INVALID_EDIT_VALUE')
      blueprint.pillars.voice.tone = value
      break
    case 'dialect':
      blueprint.dialect = value as SystemBlueprint['dialect']
      break
    case 'policy.maxDiscountPct':
      if (typeof value !== 'number') throw new Error('INVALID_EDIT_VALUE')
      blueprint.policy.maxDiscountPct = value
      break
    case 'policy.refundRules':
      if (typeof value !== 'string') throw new Error('INVALID_EDIT_VALUE')
      blueprint.policy.refundRules = [value]
      break
    case 'policy.workingHours.statement':
      if (typeof value !== 'string') throw new Error('INVALID_EDIT_VALUE')
      blueprint.policy.workingHours.statement = value
      break
  }
  return { field, before, after: read() }
}

export function applyChatEdit(input: SystemBlueprint, commandInput: string | unknown): ChatEditResult {
  const command = parseChatEditCommand(commandInput)
  const blueprint = SystemBlueprintSchema.parse(structuredClone(input))
  const changes: ChatEditDiff[] = []

  if (command.op === 'set') {
    changes.push(applySet(blueprint, command.field, command.value))
  } else if (command.op === 'field.add') {
    const key = command.key ?? `custom_field_${blueprint.crm.fields.length + 1}`
    if (blueprint.crm.fields.some((field) => field.key === key)) throw new Error('FIELD_ALREADY_EXISTS')
    blueprint.crm.fields.push({
      key,
      labelAr: command.labelAr,
      labelEn: command.labelEn,
      type: command.type,
      required: false,
    })
    changes.push({ field: `crm.fields.${key}`, before: null, after: command.labelAr })
  } else if (command.op === 'field.remove') {
    const index = resolveField(blueprint, command.key)
    if (index < 0) throw new Error('FIELD_NOT_FOUND')
    if (blueprint.crm.fields.length <= 1) throw new Error('LAST_FIELD_REQUIRED')
    const [removed] = blueprint.crm.fields.splice(index, 1)
    if (removed) changes.push({ field: `crm.fields.${removed.key}`, before: removed.labelAr, after: null })
  } else if (command.op === 'field.rename') {
    const index = resolveField(blueprint, command.key)
    if (index < 0) throw new Error('FIELD_NOT_FOUND')
    const field = blueprint.crm.fields[index]
    if (!field) throw new Error('FIELD_NOT_FOUND')
    changes.push({ field: `crm.fields.${field.key}`, before: field.labelAr, after: command.labelAr })
    field.labelAr = command.labelAr
    field.labelEn = command.labelEn
  } else if (command.op === 'stage.add') {
    const key = command.key ?? `custom_stage_${blueprint.crm.stages.length + 1}`
    if (blueprint.crm.stages.some((stage) => stage.key === key)) throw new Error('STAGE_ALREADY_EXISTS')
    blueprint.crm.stages.push({
      key,
      labelAr: command.labelAr,
      labelEn: command.labelEn,
      order: blueprint.crm.stages.length,
    })
    changes.push({ field: `crm.stages.${key}`, before: null, after: command.labelAr })
  } else if (command.op === 'stage.rename') {
    const index = resolveStage(blueprint, command.key)
    if (index < 0) throw new Error('STAGE_NOT_FOUND')
    const stage = blueprint.crm.stages[index]
    if (!stage) throw new Error('STAGE_NOT_FOUND')
    changes.push({ field: `crm.stages.${stage.key}`, before: stage.labelAr, after: command.labelAr })
    stage.labelAr = command.labelAr
    stage.labelEn = command.labelEn
  } else {
    const ordered = command.order.map((key) => {
      const index = resolveStage(blueprint, key)
      if (index < 0) throw new Error('STAGE_NOT_FOUND')
      const stage = blueprint.crm.stages[index]
      if (!stage) throw new Error('STAGE_NOT_FOUND')
      return stage
    })
    if (ordered.length !== blueprint.crm.stages.length || new Set(ordered.map((stage) => stage.key)).size !== ordered.length) {
      throw new Error('INVALID_STAGE_ORDER')
    }
    const before = blueprint.crm.stages.map((stage) => stage.key)
    blueprint.crm.stages = ordered.map((stage, order) => ({ ...stage, order }))
    changes.push({ field: 'crm.stages.order', before, after: ordered.map((stage) => stage.key) })
  }

  const validated = SystemBlueprintSchema.parse(blueprint)
  const route = routeTask({
    taskType: 'intent_classification',
    estimatedInputTokens: 300,
    estimatedOutputTokens: 300,
  })
  return { blueprint: validated, diff: changes[0] ?? null, changes, route }
}
