export interface SubscriptionPlan {
  id: 'starter' | 'growth' | 'pro'
  name: string
  monthlyUsd: number
  monthlyTokens: number
}

export interface TokenTopupPack {
  id: 'tokens_500k' | 'tokens_2m' | 'tokens_5m'
  tokens: number
  priceUsd: number
  budgetCreditUsd: number
}

export const SUBSCRIPTION_PLANS: readonly SubscriptionPlan[] = [
  { id: 'starter', name: 'Starter', monthlyUsd: 199, monthlyTokens: 1_000_000 },
  { id: 'growth', name: 'Growth', monthlyUsd: 299, monthlyTokens: 3_000_000 },
  { id: 'pro', name: 'Pro', monthlyUsd: 399, monthlyTokens: 6_000_000 },
]

export const TOKEN_TOPUP_PACKS: readonly TokenTopupPack[] = [
  { id: 'tokens_500k', tokens: 500_000, priceUsd: 10, budgetCreditUsd: 10 },
  { id: 'tokens_2m', tokens: 2_000_000, priceUsd: 35, budgetCreditUsd: 35 },
  { id: 'tokens_5m', tokens: 5_000_000, priceUsd: 75, budgetCreditUsd: 75 },
]
