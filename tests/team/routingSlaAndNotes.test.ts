import type { SupabaseClient } from '@supabase/supabase-js'
import { describe, expect, it, vi } from 'vitest'
import { createInternalConversationNote, parseInternalMentions } from '../../src/lib/team/internalNotes'
import { assignTeamAgent, selectRoundRobinAgent, type RoutingAgent } from '../../src/lib/team/routing'
import { evaluateSlaStatus, formatSlaCountdown } from '../../src/lib/team/sla'

const agents: RoutingAgent[] = [
  { userId: 'a', name: 'Sales A', isActive: true, specialties: ['sales'], languages: ['egyptian'] },
  { userId: 'b', name: 'Support B', isActive: true, specialties: ['support'], languages: ['english'] },
  { userId: 'c', name: 'Offline', isActive: false, specialties: ['vip'], languages: ['emirati'] },
]

describe('team routing, internal mentions, and SLA', () => {
  it('rotates active agents and routes by specialty or language', () => {
    expect(selectRoundRobinAgent(agents, 'a')?.userId).toBe('b')
    expect(selectRoundRobinAgent(agents, 'b')?.userId).toBe('a')
    expect(assignTeamAgent({
      strategy: 'specialty', agents, lastAssignedUserId: null, specialty: 'support',
    })).toMatchObject({ agent: { userId: 'b' }, reason: 'specialty_match' })
    expect(assignTeamAgent({
      strategy: 'language', agents, lastAssignedUserId: null, language: 'english',
    })).toMatchObject({ agent: { userId: 'b' }, reason: 'language_match' })
  })

  it('resolves mentions only against organization members and writes only through the internal-note RPC', async () => {
    const members = [
      { id: 'user-1', username: 'sara', handle: 'sara-team' },
      { id: 'user-2', username: 'ali' },
    ]
    expect(parseInternalMentions('يرجى المراجعة @sara و@missing', members)).toEqual({
      mentionedUserIds: ['user-1'],
      recognizedHandles: ['sara'],
      unknownHandles: ['missing'],
    })
    const rpc = vi.fn().mockResolvedValue({ data: 'note-id', error: null })
    const client = { rpc } as unknown as SupabaseClient
    const result = await createInternalConversationNote({
      client,
      organizationId: 'org',
      conversationId: 'conversation',
      body: 'Check this, @sara',
      members,
    })
    expect(result.id).toBe('note-id')
    expect(rpc).toHaveBeenCalledTimes(1)
    expect(rpc).toHaveBeenCalledWith('create_conversation_internal_note', expect.objectContaining({
      p_mentions: ['user-1'],
      p_body: 'Check this, @sara',
    }))
    expect(Object.keys(client)).toEqual(['rpc'])
  })

  it('evaluates SLA states and formats an Arabic countdown', () => {
    const timer = {
      startedAt: new Date(0).toISOString(),
      firstResponseDueAt: new Date(10 * 60_000).toISOString(),
      firstRespondedAt: null,
      resolutionDueAt: new Date(60 * 60_000).toISOString(),
      resolvedAt: null,
    }
    expect(evaluateSlaStatus(timer, 5 * 60_000)).toBe('on_track')
    expect(evaluateSlaStatus(timer, 8 * 60_000)).toBe('at_risk')
    expect(evaluateSlaStatus(timer, 11 * 60_000)).toBe('breached')
    expect(evaluateSlaStatus({
      ...timer,
      firstRespondedAt: new Date(5 * 60_000).toISOString(),
      resolvedAt: new Date(30 * 60_000).toISOString(),
    }, 40 * 60_000)).toBe('met')
    expect(formatSlaCountdown(new Date(10 * 60_000).toISOString(), 0)).toContain('متبقي')
    expect(formatSlaCountdown(new Date(0).toISOString(), 60_000)).toContain('متأخر')
    expect(formatSlaCountdown(new Date(30_000).toISOString(), 60_000)).toContain('متأخر')
  })
})
