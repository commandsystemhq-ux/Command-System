export type LeadTemperature = 'hot' | 'warm' | 'cold'

export interface LeadSignals {
  purchaseIntent?: boolean
  asksPrice?: boolean
  urgency?: boolean
  budgetConfirmed?: boolean
  decisionMaker?: boolean
  replied?: boolean
  repeatEngagement?: boolean
  vip?: boolean
  negativeSentiment?: boolean
}

export interface LeadScore {
  score: number
  temperature: LeadTemperature
  reasons: string[]
}

export function scoreLead(signals: LeadSignals): LeadScore {
  let score = 10
  const reasons: string[] = ['نقطة بداية أساسية لتقييم العميل المحتمل']
  const add = (active: boolean | undefined, points: number, reason: string) => {
    if (!active) return
    score += points
    reasons.push(reason)
  }

  add(signals.purchaseIntent, 25, 'أبدى نية واضحة للشراء')
  add(signals.asksPrice, 10, 'استفسر عن السعر')
  add(signals.urgency, 15, 'لديه حاجة أو موعد قريب')
  add(signals.budgetConfirmed, 15, 'أكد توفر الميزانية')
  add(signals.decisionMaker, 10, 'يشارك في اتخاذ قرار الشراء')
  add(signals.replied, 5, 'تفاعل مع المتابعة')
  add(signals.repeatEngagement, 10, 'أظهر تفاعلاً متكرراً')
  add(signals.vip, 15, 'عميل ذو أولوية عالية')
  add(signals.negativeSentiment, -25, 'أظهر انزعاجاً يحتاج إلى متابعة')

  score = Math.max(0, Math.min(100, score))
  return {
    score,
    temperature: score >= 75 ? 'hot' : score >= 40 ? 'warm' : 'cold',
    reasons,
  }
}
