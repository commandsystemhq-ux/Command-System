import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { z } from 'zod'
import { calculateActualCostUsd, routeTask, type ModelTier } from '../../lib/ai/modelRouter'
import { omniOperationSchema, type OmniOperation } from '../../lib/airtable/schemas'

const tableContextSchema = z.object({
  id: z.string().uuid(),
  name: z.string().max(120),
  fields: z.array(z.object({ id: z.string().uuid(), name: z.string().max(120) }).strict()).max(100),
}).strict()

const planSchema = z.object({
  operations: z.array(omniOperationSchema).max(100),
  explanation: z.string().max(2000).optional(),
}).strict()

const providerResponseSchema = z.object({
  model: z.string().optional(),
  choices: z.array(z.object({
    message: z.object({ content: z.string().nullable().optional() }).optional(),
  }).passthrough()).optional(),
  usage: z.object({
    prompt_tokens: z.number().int().nonnegative().optional(),
    completion_tokens: z.number().int().nonnegative().optional(),
  }).optional(),
}).passthrough()

export type OmniTableContext = z.infer<typeof tableContextSchema>
export type OmniPlan = {
  operations: OmniOperation[]
  explanation: string
  mode: 'live'|'dry_run'
}

let serviceClient: SupabaseClient | undefined

export async function planOmniRequest(input: {
  organizationId: string
  request: string
  tables: unknown
}): Promise<OmniPlan> {
  const parsedTables = tableContextSchema.array().safeParse(input.tables)
  if (!parsedTables.success) throw new Error('OMNI_CONTEXT_INVALID')
  const request = input.request.trim()
  if (!request || request.length > 8000) throw new Error('OMNI_REQUEST_INVALID')

  const apiKey = process.env.AI_API_KEY
  const baseUrl = process.env.AI_BASE_URL
  if (!apiKey || !baseUrl) {
    const operations = deterministicPlan(request, parsedTables.data)
    return {
      operations,
      explanation: operations.length
        ? 'معاينة محلية؛ راجع العمليات قبل تطبيقها.'
        : 'لم أجد طلب تغيير محدداً. اكتب إجراءً واضحاً أو اسأل عن بياناتك الحالية.',
      mode: 'dry_run',
    }
  }

  const url = chatCompletionUrl(baseUrl)
  const estimatedInputTokens = Math.max(1, Math.ceil((request.length + JSON.stringify(parsedTables.data).length + 1500) / 4))
  const estimatedOutputTokens = 1200
  const quota = await loadQuota(input.organizationId)
  const remainingBudgetUsd = Math.max(0, quota.monthlyBudgetUsd - quota.currentPeriodCostUsd)
  const route = routeTask({
    taskType: 'complex_workflow',
    estimatedInputTokens,
    estimatedOutputTokens,
    remainingBudgetUsd,
    hardStopEnabled: quota.hardStopEnabled,
  })
  if (quota.hardStopEnabled && route.estimatedCostUsd > remainingBudgetUsd) throw new Error('QUOTA_EXCEEDED')
  const response = await generatePlan(url, apiKey, route.primaryModel, request, parsedTables.data)
  const responseData = providerResponseSchema.safeParse(response)
  if (!responseData.success) throw new Error('OMNI_PROVIDER_RESPONSE_INVALID')
  const content = responseData.data.choices?.[0]?.message?.content?.trim()
  if (!content) throw new Error('OMNI_PROVIDER_RESPONSE_EMPTY')
  let decoded: unknown
  try {
    decoded = JSON.parse(content) as unknown
  } catch {
    throw new Error('OMNI_PROVIDER_PLAN_INVALID')
  }
  const plan = planSchema.safeParse(decoded)
  if (!plan.success) throw new Error('OMNI_PROVIDER_PLAN_INVALID')
  const operations = enforceExplicitRecords(plan.data.operations, request)
  const modelId = responseData.data.model && isKnownModel(responseData.data.model)
    ? responseData.data.model
    : route.primaryModel
  const inputTokens = responseData.data.usage?.prompt_tokens ?? estimatedInputTokens
  const outputTokens = responseData.data.usage?.completion_tokens ?? Math.max(1, Math.ceil(content.length / 4))
  await recordUsage({
    organizationId: input.organizationId,
    tier: route.tier,
    modelId,
    inputTokens,
    outputTokens,
    costUsd: calculateActualCostUsd(modelId, inputTokens, outputTokens),
  })
  return {
    operations,
    explanation: plan.data.explanation ?? 'تحقّق من المعاينة قبل التطبيق.',
    mode: 'live',
  }
}

function deterministicPlan(request: string, tables: OmniTableContext[]): OmniOperation[] {
  const englishTable = /\b(?:create|add|make)\s+(?:a\s+)?table(?:\s+(?:called|named))?\s+(.+?)(?:\s+with\s+(?:fields|columns)\s+(.+))?$/i.exec(request)
  const arabicTable = /(?:أنشئ|انشئ|أضف|اضف|اعمل)\s+(?:لي\s+)?جدول(?:اً|ا)?\s+(?:باسم\s+)?(.+?)(?:\s+(?:مع\s+حقول|بحقول)\s+(.+))?$/i.exec(request)
  const match = englishTable ?? arabicTable
  if (match?.[1]) {
    const name = cleanName(match[1])
    const fields = match[2] ? parseFieldNames(match[2]) : []
    if (!name) return []
    return [{
      type: 'table',
      name,
      fields: fields.map((field) => ({ name: field, fieldType: 'single_line_text' })),
    }]
  }
  const fieldMatch = /\b(?:add|create)\s+(?:a\s+)?field\s+(.+?)\s+to\s+(.+)|(?:أضف|اضف|أنشئ|انشئ)\s+حقل\s+(.+?)\s+إلى\s+(.+)/i.exec(request)
  const fieldName = cleanName(fieldMatch?.[1] ?? fieldMatch?.[3] ?? '')
  const tableName = cleanName(fieldMatch?.[2] ?? fieldMatch?.[4] ?? '')
  const table = tables.find((candidate) => candidate.name.toLocaleLowerCase() === tableName.toLocaleLowerCase())
  if (fieldName && table) {
    return [{ type: 'field', tableId: table.id, name: fieldName, fieldType: 'single_line_text' }]
  }
  const viewMatch = /\b(?:create|add)\s+(?:a\s+)?view\s+(.+?)\s+for\s+(.+)|(?:أنشئ|انشئ|أضف|اضف)\s+عرض\s+(.+?)\s+ل(?:جدول\s+)?(.+)/i.exec(request)
  const viewName = cleanName(viewMatch?.[1] ?? viewMatch?.[3] ?? '')
  const viewTableName = cleanName(viewMatch?.[2] ?? viewMatch?.[4] ?? '')
  const viewTable = tables.find((candidate) => candidate.name.toLocaleLowerCase() === viewTableName.toLocaleLowerCase())
  if (viewName && viewTable) {
    const viewType = /kanban|كانبان/i.test(request) ? 'kanban'
      : /calendar|تقويم/i.test(request) ? 'calendar'
        : /gallery|معرض/i.test(request) ? 'gallery' : 'grid'
    return [{ type: 'view', tableId: viewTable.id, name: viewName, viewType, config: {} }]
  }
  const recordMatch = /\b(?:create|add)\s+(?:a\s+)?record\s+(?:in|to)\s+(.+?)(?:\s+with\s+(.+))?$/i.exec(request)
    ?? /(?:أنشئ|انشئ|أضف|اضف)\s+(?:لي\s+)?سجل(?:اً|ا)?\s+(?:في|بجدول)\s+(.+?)(?:\s+مع\s+(.+))?/i.exec(request)
  const recordTableName = cleanName(recordMatch?.[1] ?? '')
  const recordTable = tables.find((candidate) => candidate.name.toLocaleLowerCase() === recordTableName.toLocaleLowerCase())
  if (recordTable) {
    const providedValues = recordMatch?.[2] ?? ''
    const cells: Record<string, unknown> = {}
    for (const pair of providedValues.split(/[,،;]/)) {
      const match = /^\s*(.+?)\s*[:=]\s*(.+?)\s*$/.exec(pair)
      const field = recordTable.fields.find((item) => item.name.toLocaleLowerCase() === match?.[1]?.toLocaleLowerCase())
      if (field && match?.[2]) cells[field.id] = match[2]
    }
    return [{ type: 'record', tableId: recordTable.id, cells, explicitlyRequested: true }]
  }
  return []
}

function parseFieldNames(value: string): string[] {
  return value.split(/،|,|\s+and\s+|\s+و\s+|\s+و(?=ال)|(?<=\S)و(?=ال)/i)
    .map(cleanName).filter(Boolean).slice(0, 40)
}

function cleanName(value: string): string {
  return value.trim().replace(/^["'«»“”]+|["'«»“”]+$/g, '').replace(/[.!؟?]+$/g, '').trim().slice(0, 120)
}

function enforceExplicitRecords(operations: OmniOperation[], request: string): OmniOperation[] {
  const explicitlyAsked = /(?:create|add|make)\s+(?:a\s+)?record\b|(?:أنشئ|انشئ|أضف|اضف)\s+(?:لي\s+)?سجل\b/i.test(request)
  return operations.filter((operation) => operation.type !== 'record' || explicitlyAsked)
}

async function generatePlan(
  url: string,
  apiKey: string,
  model: string,
  request: string,
  tables: OmniTableContext[],
): Promise<unknown> {
  const response = await fetch(url, {
    method: 'POST',
    headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      model,
      temperature: 0,
      response_format: { type: 'json_object' },
      messages: [
        {
          role: 'system',
          content: [
            'You are Omni for Command System. Return only JSON with operations and explanation.',
            'Allowed operation types: table, field, view, record. Use only supplied table IDs.',
            'Create records only when the user explicitly asks to create/add a record and provides exact values; never invent sample data.',
            'Never include unsupported or implicit operations. For unclear or read-only requests return an empty operations array.',
            'Use Arabic or English names exactly as requested. Table fields must be explicitly named in the request.',
            'For records set explicitlyRequested=true and cells must use supplied stable field IDs.',
          ].join(' '),
        },
        { role: 'user', content: JSON.stringify({ request, tables }) },
      ],
    }),
  })
  if (!response.ok) throw new Error(`OMNI_PROVIDER_ERROR:${response.status}`)
  return response.json()
}

function chatCompletionUrl(value: string): string {
  let base: URL
  try {
    base = new URL(value)
  } catch {
    throw new Error('AI_BASE_URL_INVALID')
  }
  if (base.protocol !== 'https:' && base.hostname !== 'localhost') throw new Error('AI_BASE_URL_INVALID')
  const path = base.pathname.replace(/\/+$/, '')
  if (!path.endsWith('/chat/completions')) base.pathname = `${path}/chat/completions`.replace(/^\/?/, '/')
  return base.toString()
}

async function loadQuota(organizationId: string): Promise<{
  monthlyBudgetUsd: number
  currentPeriodCostUsd: number
  hardStopEnabled: boolean
}> {
  const { data, error } = await getServiceClient().from('organization_usage_limits')
    .select('monthly_budget_usd,current_period_cost_usd,hard_stop_enabled')
    .eq('organization_id', organizationId).single()
  if (error) throw new Error('AI_USAGE_LIMITS_UNAVAILABLE')
  return {
    monthlyBudgetUsd: Number(data.monthly_budget_usd),
    currentPeriodCostUsd: Number(data.current_period_cost_usd),
    hardStopEnabled: data.hard_stop_enabled,
  }
}

async function recordUsage(input: {
  organizationId: string
  tier: ModelTier
  modelId: string
  inputTokens: number
  outputTokens: number
  costUsd: number
}): Promise<void> {
  const { error } = await getServiceClient().rpc('record_ai_usage', {
    p_org_id: input.organizationId,
    p_task_type: 'omni_plan',
    p_model_tier: input.tier,
    p_model_id: input.modelId,
    p_input_tokens: input.inputTokens,
    p_output_tokens: input.outputTokens,
    p_cost_usd: input.costUsd,
  })
  if (error) throw new Error(error.message.includes('QUOTA_EXCEEDED') ? 'QUOTA_EXCEEDED' : 'AI_USAGE_METERING_FAILED')
}

function getServiceClient(): SupabaseClient {
  if (serviceClient) return serviceClient
  const url = process.env.SUPABASE_URL ?? process.env.VITE_SUPABASE_URL
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!url || !key) throw new Error('SUPABASE_SERVER_CONFIGURATION_REQUIRED')
  serviceClient = createClient(url, key, {
    auth: { autoRefreshToken: false, persistSession: false },
  })
  return serviceClient
}

function isKnownModel(modelId: string): boolean {
  try {
    calculateActualCostUsd(modelId, 0, 0)
    return true
  } catch {
    return false
  }
}
