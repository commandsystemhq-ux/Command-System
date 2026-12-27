import { routeTask, type ModelTier } from '../ai/modelRouter'

export type AgentName = 'sales' | 'support' | 'booking' | 'followup'
export type AgentIntent = 'sales' | 'support' | 'booking' | 'followup'

export interface SquadAgent {
  name: AgentName
  purpose: string
  taskType: string
}

export const SQUAD_AGENTS: Record<AgentName, SquadAgent> = {
  sales: {
    name: 'sales',
    purpose: 'تأهيل العملاء المحتملين والإجابة عن أسئلة المنتجات والشراء',
    taskType: 'sales_reply',
  },
  support: {
    name: 'support',
    purpose: 'حل مشكلات العملاء والإجابة عن أسئلة الدعم',
    taskType: 'customer_support',
  },
  booking: {
    name: 'booking',
    purpose: 'تنسيق المواعيد والحجوزات وتأكيدها',
    taskType: 'booking_assistant',
  },
  followup: {
    name: 'followup',
    purpose: 'متابعة المحادثات والعملاء الذين لم يردوا',
    taskType: 'lead_followup',
  },
}

export interface AgentRoute {
  agent: SquadAgent
  intent: AgentIntent
  modelTier: ModelTier
  confidence: number
  usedOfflineFallback: boolean
  fallbackReason?: string
}

export type IntentClassifier = (input: {
  message: string
  modelTier: ModelTier
}) => Promise<AgentIntent | null>

const INTENT_TERMS: Record<AgentIntent, readonly string[]> = {
  booking: [
    'book', 'booking', 'appointment', 'schedule', 'reserve', 'حجز', 'احجز',
    'موعد', 'مواعيد', 'احجزي',
  ],
  support: [
    'help', 'support', 'problem', 'issue', 'broken', 'refund', 'مشكلة', 'مساعدة',
    'دعم', 'لا يعمل', 'استرجاع', 'شكوى',
  ],
  followup: [
    'follow up', 'following up', 'reminder', 'checking in', 'تذكير', 'متابعة',
    'أتابع', 'اتابع', 'ما رديت', 'لم ترد',
  ],
  sales: [
    'price', 'pricing', 'buy', 'purchase', 'cost', 'offer', 'product', 'السعر',
    'شراء', 'أشتري', 'اشتري', 'عرض', 'منتج', 'كم سعر',
  ],
}

function classifyOffline(message: string): AgentIntent {
  const normalized = message.toLocaleLowerCase()
  for (const intent of ['booking', 'support', 'followup', 'sales'] as const) {
    if (INTENT_TERMS[intent].some((term) => normalized.includes(term))) return intent
  }
  return 'sales'
}

export async function routeToAgent(
  message: string,
  classifier?: IntentClassifier,
): Promise<AgentRoute> {
  const modelTier = routeTask({
    taskType: 'intent_classification',
    estimatedInputTokens: Math.max(1, Math.ceil(message.length / 4)),
    estimatedOutputTokens: 16,
  }).tier

  let intent: AgentIntent | null = null
  let fallbackReason: string | undefined
  if (classifier) {
    try {
      intent = await classifier({ message, modelTier })
      if (intent === null) fallbackReason = 'classifier returned no intent'
    } catch (error) {
      fallbackReason = error instanceof Error ? error.message : 'classifier failed'
    }
  } else {
    fallbackReason = 'no classifier configured'
  }

  const usedOfflineFallback = intent === null
  intent ??= classifyOffline(message)
  return {
    agent: SQUAD_AGENTS[intent],
    intent,
    modelTier,
    confidence: usedOfflineFallback ? 0.6 : 0.95,
    usedOfflineFallback,
    ...(fallbackReason === undefined ? {} : { fallbackReason }),
  }
}
