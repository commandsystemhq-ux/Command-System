import type { SupabaseClient } from '@supabase/supabase-js'

export interface OrganizationMentionMember {
  id: string
  username?: string | null
  handle?: string | null
  displayName?: string | null
}

export interface ParsedInternalMentions {
  mentionedUserIds: string[]
  recognizedHandles: string[]
  unknownHandles: string[]
}

function normalizeHandle(value: string): string {
  return value.replace(/^@/, '').normalize('NFKC').toLocaleLowerCase()
}

export function parseInternalMentions(
  body: string,
  members: readonly OrganizationMentionMember[],
): ParsedInternalMentions {
  const memberByHandle = new Map<string, OrganizationMentionMember>()
  for (const member of members) {
    for (const handle of [member.username, member.handle, member.displayName]) {
      if (handle?.trim()) memberByHandle.set(normalizeHandle(handle.trim()), member)
    }
  }
  const handles = new Set<string>()
  for (const match of body.matchAll(/(?<![A-Za-z0-9._%+-])@([\p{L}\p{N}][\p{L}\p{N}_.-]{0,39})/gu)) {
    if (match[1]) handles.add(normalizeHandle(match[1]))
  }
  const mentionedUserIds = new Set<string>()
  const recognizedHandles: string[] = []
  const unknownHandles: string[] = []
  for (const handle of handles) {
    const member = memberByHandle.get(handle)
    if (member) {
      mentionedUserIds.add(member.id)
      recognizedHandles.push(handle)
    } else {
      unknownHandles.push(handle)
    }
  }
  return {
    mentionedUserIds: Array.from(mentionedUserIds),
    recognizedHandles,
    unknownHandles,
  }
}

export async function createInternalConversationNote(input: {
  client: SupabaseClient
  organizationId: string
  conversationId: string
  body: string
  members: readonly OrganizationMentionMember[]
}): Promise<{ id: string; mentions: ParsedInternalMentions }> {
  const body = input.body.trim()
  if (!body || body.length > 4_000) throw new Error('INTERNAL_NOTE_LENGTH_INVALID')
  const mentions = parseInternalMentions(body, input.members)
  const { data, error } = await input.client.rpc('create_conversation_internal_note', {
    p_org_id: input.organizationId,
    p_conversation_id: input.conversationId,
    p_body: body,
    p_mentions: mentions.mentionedUserIds,
  })
  if (error) throw new Error('INTERNAL_NOTE_CREATE_FAILED')
  if (typeof data !== 'string') throw new Error('INTERNAL_NOTE_RESULT_INVALID')
  return { id: data, mentions }
}
