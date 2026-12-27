import type { BillingRpcClient } from './providers'
import { TOKEN_TOPUP_PACKS } from '../../lib/billing/plans'

export type ManualPaymentMethod = 'bank_transfer' | 'payoneer' | 'instapay'

export function getTokenPackPrice(packId: string) {
  const pack = TOKEN_TOPUP_PACKS.find((item) => item.id === packId)
  if (!pack) throw new Error('TOKEN_TOPUP_PACK_NOT_FOUND')
  return pack
}

export async function submitManualPayment(
  client: BillingRpcClient,
  input: {
    organizationId: string
    amountUsd: number
    method: ManualPaymentMethod
    reference: string
  },
): Promise<string> {
  if (!(input.amountUsd > 0) || !input.reference.trim()) throw new Error('INVALID_MANUAL_PAYMENT')
  const result = await client.rpc('submit_manual_payment', {
    p_org_id: input.organizationId,
    p_amount_usd: input.amountUsd,
    p_reference: `${input.method}:${input.reference.trim()}`,
  })
  if (result.error) throw new Error(`submit_manual_payment:${result.error.message}`)
  if (typeof result.data !== 'string') throw new Error('MANUAL_PAYMENT_ID_MISSING')
  return result.data
}

export async function reviewManualPayment(
  client: BillingRpcClient,
  input: {
    organizationId: string
    requestId: string
    approve: boolean
    topupPackId?: string
  },
): Promise<{ tokensApplied: number; budgetCreditUsd: number }> {
  if (input.approve && input.topupPackId) {
    const pack = getTokenPackPrice(input.topupPackId)
    const topup = await client.rpc('approve_manual_payment_with_topup', {
      p_org_id: input.organizationId,
      p_request_id: input.requestId,
      p_idempotency_key: `manual-payment:${input.requestId}`,
      p_token_amount: pack.tokens,
      p_budget_credit_usd: pack.budgetCreditUsd,
    })
    if (topup.error) throw new Error(`approve_manual_payment_with_topup:${topup.error.message}`)
    return { tokensApplied: pack.tokens, budgetCreditUsd: pack.budgetCreditUsd }
  }

  const decision = await client.rpc('approve_manual_payment', {
    p_org_id: input.organizationId,
    p_request_id: input.requestId,
    p_approve: input.approve,
  })
  if (decision.error) throw new Error(`approve_manual_payment:${decision.error.message}`)
  return { tokensApplied: 0, budgetCreditUsd: 0 }
}
