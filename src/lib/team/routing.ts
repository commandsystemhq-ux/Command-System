export type RoutingStrategy = 'round_robin' | 'specialty' | 'language'
export type AgentSpecialty = 'sales' | 'support' | 'booking' | 'followup' | 'vip'
export type RoutingLanguage =
  | 'saudi_najdi'
  | 'saudi_hijazi'
  | 'emirati'
  | 'kuwaiti'
  | 'egyptian'
  | 'levantine'
  | 'english'
  | 'spanish'

export interface RoutingAgent {
  userId: string
  name: string
  isActive: boolean
  specialties: AgentSpecialty[]
  languages: RoutingLanguage[]
}

export interface RoutingAssignment {
  agent: RoutingAgent | null
  strategy: RoutingStrategy
  reason: 'round_robin' | 'specialty_match' | 'language_match' | 'fallback' | 'no_active_agents'
}

function activeAgents(agents: readonly RoutingAgent[]): RoutingAgent[] {
  return agents.filter((agent) => agent.isActive && agent.userId.trim())
}

export function selectRoundRobinAgent(
  agents: readonly RoutingAgent[],
  lastAssignedUserId: string | null,
): RoutingAgent | null {
  const active = activeAgents(agents)
  if (active.length === 0) return null
  const cursorIndex = active.findIndex((agent) => agent.userId === lastAssignedUserId)
  return active[(cursorIndex + 1) % active.length] ?? active[0] ?? null
}

export function assignTeamAgent(input: {
  strategy: RoutingStrategy
  agents: readonly RoutingAgent[]
  lastAssignedUserId: string | null
  specialty?: AgentSpecialty | null
  language?: RoutingLanguage | null
}): RoutingAssignment {
  const active = activeAgents(input.agents)
  if (active.length === 0) {
    return { agent: null, strategy: input.strategy, reason: 'no_active_agents' }
  }
  if (input.strategy === 'specialty' && input.specialty) {
    const matches = active.filter((agent) => agent.specialties.includes(input.specialty!))
    if (matches.length > 0) {
      return {
        agent: selectRoundRobinAgent(matches, input.lastAssignedUserId),
        strategy: input.strategy,
        reason: 'specialty_match',
      }
    }
  }
  if (input.strategy === 'language' && input.language) {
    const matches = active.filter((agent) => agent.languages.includes(input.language!))
    if (matches.length > 0) {
      return {
        agent: selectRoundRobinAgent(matches, input.lastAssignedUserId),
        strategy: input.strategy,
        reason: 'language_match',
      }
    }
  }
  const agent = selectRoundRobinAgent(active, input.lastAssignedUserId)
  return {
    agent,
    strategy: input.strategy,
    reason: input.strategy === 'round_robin' ? 'round_robin' : 'fallback',
  }
}

export function parseRoutingStrategy(value: unknown): RoutingStrategy {
  if (value === 'round_robin' || value === 'specialty' || value === 'language') return value
  throw new Error('INVALID_ROUTING_STRATEGY')
}
