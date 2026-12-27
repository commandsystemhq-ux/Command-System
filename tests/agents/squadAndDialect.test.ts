import { describe, expect, it } from 'vitest'
import { decideControlMode } from '../../src/lib/agents/controlModes'
import { DIALECTS, detectDialect, dialectMirrorInstructions } from '../../src/lib/agents/dialectMirror'
import { scoreLead } from '../../src/lib/agents/leadScoring'
import { routeToAgent } from '../../src/lib/agents/squad'

describe('P2 agents', () => {
  it('routes intents to all four specialists and falls back deterministically offline', async () => {
    const cases = [
      ['Can I book an appointment?', 'booking'],
      ['I have a problem with the app', 'support'],
      ['What is the price?', 'sales'],
      ['Just following up on this', 'followup'],
    ] as const
    for (const [message, expected] of cases) {
      expect((await routeToAgent(message)).agent.name).toBe(expected)
      expect((await routeToAgent(message)).usedOfflineFallback).toBe(true)
    }

    const routed = await routeToAgent('Please help', async ({ modelTier }) => {
      expect(modelTier).toBe('fast')
      return 'support'
    })
    expect(routed).toMatchObject({ intent: 'support', usedOfflineFallback: false })
    const fallback = await routeToAgent('أبي أحجز موعد', async () => {
      throw new Error('offline')
    })
    expect(fallback).toMatchObject({
      intent: 'booking',
      usedOfflineFallback: true,
      fallbackReason: 'offline',
    })
  })

  it('detects and creates mirroring instructions for all supported dialects and languages', () => {
    const samples = [
      ['وشلونك', 'saudi_najdi'],
      ['دحين أبغى أعرف', 'saudi_hijazi'],
      ['أبا موعد', 'emirati'],
      ['شلونك', 'kuwaiti'],
      ['إزاي أشتري', 'egyptian'],
      ['بدي أحجز', 'levantine'],
      ['Hello, how are you?', 'english'],
      ['Hola, ¿cuánto cuesta?', 'spanish'],
    ] as const
    expect(DIALECTS).toHaveLength(8)
    for (const [sample, expected] of samples) {
      expect(detectDialect(sample)).toBe(expected)
      expect(dialectMirrorInstructions(expected).length).toBeGreaterThan(20)
    }
  })

  it('scores leads into hot, warm, and cold bands with Arabic explanations', () => {
    expect(scoreLead({}).temperature).toBe('cold')
    expect(scoreLead({ purchaseIntent: true, asksPrice: true, urgency: true }).temperature).toBe('warm')
    const hot = scoreLead({
      purchaseIntent: true,
      asksPrice: true,
      urgency: true,
      budgetConfirmed: true,
      decisionMaker: true,
      replied: true,
      repeatEngagement: true,
      vip: true,
    })
    expect(hot.score).toBeGreaterThanOrEqual(75)
    expect(hot.temperature).toBe('hot')
    expect(hot.reasons.every((reason) => /[\u0600-\u06ff]/.test(reason))).toBe(true)
  })

  it('escalates anger and VIPs, drafts in shadow mode, sends in autopilot, and hands back after expiry', () => {
    const now = new Date('2026-12-27T12:00:00.000Z')
    expect(decideControlMode({ mode: 'autopilot', angry: true, now })).toMatchObject({
      mode: 'human_takeover',
      shouldSend: false,
      escalated: true,
    })
    expect(decideControlMode({ mode: 'autopilot', vip: true, now }).mode).toBe('human_takeover')
    expect(decideControlMode({ mode: 'shadow', now }).createDraft).toBe(true)
    expect(decideControlMode({ mode: 'autopilot', now }).shouldSend).toBe(true)
    expect(decideControlMode({
      mode: 'human_takeover',
      humanTakeoverUntil: new Date(now.getTime() - 1),
      now,
    })).toMatchObject({
      mode: 'shadow',
      createDraft: true,
      handedBack: true,
      humanTakeoverUntil: null,
    })
  })
})
