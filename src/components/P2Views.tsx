import { useEffect, useState, type FormEvent } from 'react'
import { z } from 'zod'
import { SUBSCRIPTION_PLANS, TOKEN_TOPUP_PACKS } from '../lib/billing/plans'
import { createInternalConversationNote, parseInternalMentions, type OrganizationMentionMember } from '../lib/team/internalNotes'
import { assignTeamAgent, parseRoutingStrategy, type RoutingAgent, type RoutingLanguage, type RoutingStrategy } from '../lib/team/routing'
import { evaluateSlaStatus, formatSlaCountdown, formatSlaStatus, type SlaTimerState } from '../lib/team/sla'
import {
  callP2Api,
  loadInboxConversations,
  loadInboxDraft,
  loadInboxMessages,
  type InboxConversation,
  type InboxMessage,
  type P2Workspace,
} from '../lib/p2/live'
import './P2Views.css'
import './SimpleModeOverrides.css'

type UiMode = 'shadow' | 'autopilot' | 'human_takeover'
type PaymentMethod = 'instapay' | 'payoneer' | 'bank_transfer'

const INBOX_CONTACTS = [
  { id: 'reem', name: 'ريم العتيبي', phone: '+966 55 210 3010', score: 88, temperature: 'hot', dialect: 'نجدي', agent: 'Sales', unread: 2 },
  { id: 'khaled', name: 'خالد منصور', phone: '+966 54 733 4210', score: 58, temperature: 'warm', dialect: 'حجازي', agent: 'Booking', unread: 1 },
  { id: 'noura', name: 'نورة سالم', phone: '+966 50 612 8472', score: 24, temperature: 'cold', dialect: 'إنجليزي', agent: 'Support', unread: 0 },
] as const

type InboxContact = {
  id: string
  name: string
  phone: string
  score: number
  temperature: 'hot' | 'warm' | 'cold'
  dialect: string
  agent: string
  unread: number
}

const MODE_LABELS: Record<UiMode, string> = {
  shadow: 'Shadow · مراجعة قبل الإرسال',
  autopilot: 'Auto-Pilot · إرسال تلقائي',
  human_takeover: 'Human Takeover · بيد الفريق',
}
const SIMPLE_MODE_LABELS: Record<UiMode, string> = {
  shadow: 'تُحفظ الردود المقترحة لتراجعها قبل الإرسال',
  autopilot: 'يرد النظام على عملائك تلقائيًا',
  human_takeover: 'أنت تتولى الرد على هذه المحادثة الآن',
}

const organizationMemberSchema = z.object({ user_id: z.string().uuid() })
const profileSchema = z.object({ id: z.string().uuid(), full_name: z.string().nullable() })
const routingRuleSchema = z.object({
  strategy: z.enum(['round_robin', 'specialty', 'language']),
  agent_configs: z.array(z.object({
    user_id: z.string().uuid(),
    name: z.string().optional(),
    is_active: z.boolean().default(true),
    specialties: z.array(z.enum(['sales', 'support', 'booking', 'followup', 'vip'])).default([]),
    languages: z.array(z.enum(['saudi_najdi', 'saudi_hijazi', 'emirati', 'kuwaiti', 'egyptian', 'levantine', 'english', 'spanish'])).default([]),
  })),
  last_assigned_user_id: z.string().uuid().nullable().optional(),
})
const teamSlaPolicySchema = z.object({
  id: z.string().uuid(),
  first_response_minutes: z.number(),
  resolution_minutes: z.number(),
})
const teamSlaTimerSchema = z.object({
  first_response_due_at: z.string(),
  first_responded_at: z.string().nullable(),
  resolution_due_at: z.string(),
  resolved_at: z.string().nullable(),
  updated_at: z.string(),
})

function TeamCollaborationPanel({
  demo,
  workspace,
  conversationId,
  conversationCreatedAt,
  customerName,
  assignedUserId,
  simple = false,
}: {
  demo: boolean
  workspace: P2Workspace
  conversationId?: string
  conversationCreatedAt?: string
  customerName: string
  assignedUserId?: string | null
  simple?: boolean
}) {
  const [members, setMembers] = useState<OrganizationMentionMember[]>(() =>
    demo ? [{ id: 'preview-user', username: 'sara', displayName: 'سارة' }] : [])
  const [agents, setAgents] = useState<RoutingAgent[]>(() =>
    demo ? [{ userId: 'preview-user', name: 'سارة', isActive: true, specialties: ['sales'], languages: ['saudi_najdi'] }] : [])
  const [currentAssigneeId, setCurrentAssigneeId] = useState<string | null>(() =>
    demo ? 'preview-user' : assignedUserId ?? null)
  const [strategy, setStrategy] = useState<RoutingStrategy>('round_robin')
  const [language, setLanguage] = useState<RoutingLanguage>('saudi_najdi')
  const [lastAssignedUserId, setLastAssignedUserId] = useState<string | null>(null)
  const [notes, setNotes] = useState<Array<{ id: string; author: string; body: string; createdAt: string }>>(() =>
    demo ? [{ id: 'preview-note', author: 'الفريق', body: 'ملاحظة داخلية تجريبية: راجع توفر المخزون قبل الرد.', createdAt: new Date().toISOString() }] : [])
  const [noteBody, setNoteBody] = useState('')
  const [timer, setTimer] = useState<SlaTimerState | null>(() => demo ? {
    startedAt: new Date(Date.now() - 3 * 60_000).toISOString(),
    firstResponseDueAt: new Date(Date.now() + 2 * 60_000).toISOString(),
    firstRespondedAt: null,
    resolutionDueAt: new Date(Date.now() + 45 * 60_000).toISOString(),
    resolvedAt: null,
  } : null)
  const [policyId, setPolicyId] = useState('')
  const [policyMinutes, setPolicyMinutes] = useState<{ first: number; resolution: number } | null>(null)
  const [now, setNow] = useState(() => Date.now())
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const [notesOpen, setNotesOpen] = useState(false)

  useEffect(() => {
    const interval = window.setInterval(() => setNow(Date.now()), 30_000)
    return () => window.clearInterval(interval)
  }, [])

  useEffect(() => {
    if (demo) return
    if (workspace.status !== 'ready' || !workspace.client || !workspace.organizationId || !conversationId) return
    let active = true
    const load = async () => {
      const { data: memberRows, error: memberError } = await workspace.client!
        .from('organization_members').select('user_id').eq('organization_id', workspace.organizationId!)
      if (memberError) throw new Error('TEAM_MEMBERS_LOAD_FAILED')
      const parsedMembers = organizationMemberSchema.array().parse(memberRows)
      const ids = parsedMembers.map((member) => member.user_id)
      const { data: profileRows, error: profileError } = ids.length
        ? await workspace.client!.from('profiles').select('id, full_name').in('id', ids)
        : { data: [], error: null }
      if (profileError) throw new Error('TEAM_PROFILES_LOAD_FAILED')
      const profiles = profileSchema.array().parse(profileRows ?? [])
      const nextMembers = parsedMembers.map((member) => {
        const name = profiles.find((profile) => profile.id === member.user_id)?.full_name ?? member.user_id.slice(0, 8)
        return { id: member.user_id, username: name.replace(/\s+/g, ''), displayName: name }
      })
      const [{ data: ruleRow, error: ruleError }, { data: noteRows, error: noteError },
        { data: timerRow, error: timerError }, { data: policyRows, error: policyError }] = await Promise.all([
        workspace.client!.from('team_routing_rules').select('strategy, agent_configs, last_assigned_user_id')
          .eq('organization_id', workspace.organizationId!).eq('is_active', true).maybeSingle(),
        workspace.client!.from('conversation_internal_notes').select('id, author_user_id, body, created_at')
          .eq('organization_id', workspace.organizationId!).eq('conversation_id', conversationId).order('created_at', { ascending: true }),
        workspace.client!.from('sla_timers').select('first_response_due_at, first_responded_at, resolution_due_at, resolved_at, updated_at')
          .eq('organization_id', workspace.organizationId!).eq('conversation_id', conversationId).maybeSingle(),
        workspace.client!.from('sla_policies').select('id, first_response_minutes, resolution_minutes')
          .eq('organization_id', workspace.organizationId!).eq('is_active', true).order('updated_at', { ascending: false }).limit(1),
      ])
      if (ruleError || noteError || timerError || policyError) throw new Error('TEAM_COLLABORATION_LOAD_FAILED')
      const rule = ruleRow ? routingRuleSchema.parse(ruleRow) : null
      const policy = teamSlaPolicySchema.array().parse(policyRows ?? [])[0]
      const memberById = new Map(nextMembers.map((member) => [member.id, member]))
      const nextAgents = rule
        ? rule.agent_configs.flatMap((agent) => {
          const member = memberById.get(agent.user_id)
          return member ? [{
            userId: agent.user_id,
            name: agent.name ?? member.displayName ?? agent.user_id.slice(0, 8),
            isActive: agent.is_active,
            specialties: agent.specialties,
            languages: agent.languages,
          }] : []
        })
        : nextMembers.map((member) => ({
          userId: member.id,
          name: member.displayName ?? member.id.slice(0, 8),
          isActive: true,
          specialties: [],
          languages: [],
        }))
      const parsedNotes = z.array(z.object({
        id: z.string().uuid(), author_user_id: z.string().uuid(), body: z.string(), created_at: z.string(),
      })).parse(noteRows).map((note) => ({
        id: note.id,
        author: memberById.get(note.author_user_id)?.displayName ?? 'عضو الفريق',
        body: note.body,
        createdAt: note.created_at,
      }))
      if (!active) return
      setMembers(nextMembers)
      setCurrentAssigneeId(assignedUserId ?? null)
      setAgents(nextAgents)
      setStrategy(rule?.strategy ?? 'round_robin')
      setLastAssignedUserId(rule?.last_assigned_user_id ?? null)
      setNotes(parsedNotes)
      setPolicyId(policy?.id ?? '')
      setPolicyMinutes(policy
        ? { first: policy.first_response_minutes, resolution: policy.resolution_minutes }
        : null)
      setTimer(timerRow
        ? {
        startedAt: timerRow.updated_at,
          ...teamSlaTimerSchema.parse(timerRow),
          firstResponseDueAt: timerRow.first_response_due_at,
          firstRespondedAt: timerRow.first_responded_at,
          resolutionDueAt: timerRow.resolution_due_at,
          resolvedAt: timerRow.resolved_at,
        }
        : null)
    }
    void load().catch((error: unknown) => {
      if (active) setNotice(simple ? 'تعذر تحميل الملاحظات.' : error instanceof Error ? error.message : 'تعذر تحميل تعاون الفريق.')
    })
    return () => { active = false }
  }, [demo, workspace.status, workspace.client, workspace.organizationId, conversationId, conversationCreatedAt, assignedUserId, simple])

  const submitNote = async (event: FormEvent) => {
    event.preventDefault()
    const body = noteBody.trim()
    if (!body) return
    setBusy(true)
    setNotice('')
    try {
      if (demo) {
        setNotes((current) => [...current, {
          id: crypto.randomUUID(), author: 'أنت', body, createdAt: new Date().toISOString(),
        }])
        setNoteBody('')
        setNotice('ملاحظة داخلية للمعاينة فقط؛ لم تدخل في مسار الرسائل الصادرة.')
        return
      }
      if (!workspace.client || !workspace.organizationId || !conversationId) throw new Error('INTERNAL_NOTE_CONTEXT_REQUIRED')
      const result = await createInternalConversationNote({
        client: workspace.client,
        organizationId: workspace.organizationId,
        conversationId,
        body,
        members,
      })
      setNotes((current) => [...current, {
        id: result.id,
        author: 'أنت',
        body,
        createdAt: new Date().toISOString(),
      }])
      setNoteBody('')
      setNotice(result.mentions.unknownHandles.length
        ? `حُفظت الملاحظة؛ لم يتم العثور على: ${result.mentions.unknownHandles.join('، ')}`
        : 'حُفظت الملاحظة وأُرسلت تنبيهات الأعضاء المذكورين.')
    } catch (error) {
      setNotice(simple ? 'تعذر حفظ الملاحظة.' : error instanceof Error ? error.message : 'تعذر حفظ الملاحظة.')
    } finally {
      setBusy(false)
    }
  }

  const saveStrategy = async () => {
    if (demo) {
      setNotice('تغيير استراتيجية توجيه تجريبي محلي فقط.')
      return
    }
    if (!workspace.client || !workspace.organizationId) return
    setBusy(true)
    try {
      const { error } = await workspace.client.rpc('upsert_team_routing_rule', {
        p_org_id: workspace.organizationId,
        p_strategy: strategy,
        p_agent_configs: agents.map((agent) => ({
          user_id: agent.userId, name: agent.name, is_active: agent.isActive,
          specialties: agent.specialties, languages: agent.languages,
        })),
        p_is_active: true,
      })
      if (error) throw new Error('TEAM_ROUTING_SAVE_FAILED')
      setNotice('تم حفظ قاعدة التوجيه عبر RPC.')
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'تعذر حفظ قاعدة التوجيه.')
    } finally {
      setBusy(false)
    }
  }

  const assignConversation = async () => {
    if (!conversationId) return
    if (demo) {
      const assignment = assignTeamAgent({
        strategy, agents, lastAssignedUserId, specialty: 'sales', language,
      })
      if (!assignment.agent) {
        setNotice('لا يوجد عضو نشط متاح للتوجيه.')
        return
      }
      setLastAssignedUserId(assignment.agent.userId)
      setCurrentAssigneeId(assignment.agent.userId)
      setNotice(`تم تعيين ${assignment.agent.name} في المعاينة فقط.`)
      return
    }
    if (!workspace.client || !workspace.organizationId) return
    setBusy(true)
    try {
      const { data: assignedUserId, error } = await workspace.client.rpc('assign_conversation_by_team_rule', {
        p_org_id: workspace.organizationId,
        p_conversation_id: conversationId,
        p_specialty: 'sales',
        p_language: language,
      })
      if (error || typeof assignedUserId !== 'string') throw new Error('CONVERSATION_ASSIGNMENT_FAILED')
      setLastAssignedUserId(assignedUserId)
      setCurrentAssigneeId(assignedUserId)
      const name = agents.find((agent) => agent.userId === assignedUserId)?.name ?? assignedUserId.slice(0, 8)
      setNotice(`تم توجيه المحادثة إلى ${name}.`)
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'تعذر تعيين المحادثة.')
    } finally {
      setBusy(false)
    }
  }

  const startSla = async () => {
    if (demo) {
      setNotice('مؤقت SLA تجريبي محلي فقط.')
      return
    }
    if (!workspace.client || !workspace.organizationId || !conversationId || !policyId || !policyMinutes) {
      setNotice('أضف سياسة SLA نشطة قبل بدء المؤقت.')
      return
    }
    const started = Date.now()
    const firstResponseDueAt = new Date(started + policyMinutes.first * 60_000).toISOString()
    const resolutionDueAt = new Date(started + policyMinutes.resolution * 60_000).toISOString()
    setBusy(true)
    try {
      const { data, error } = await workspace.client.rpc('upsert_sla_timer', {
        p_org_id: workspace.organizationId,
        p_conversation_id: conversationId,
        p_policy_id: policyId,
        p_first_response_due_at: firstResponseDueAt,
        p_resolution_due_at: resolutionDueAt,
        p_status: 'on_track',
      })
      if (error || typeof data !== 'string') throw new Error('SLA_TIMER_CREATE_FAILED')
      setTimer({
        startedAt: new Date(started).toISOString(),
        firstResponseDueAt,
        firstRespondedAt: null,
        resolutionDueAt,
        resolvedAt: null,
      })
      setNotice('بدأ مؤقت SLA للمحادثة.')
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'تعذر بدء مؤقت SLA.')
    } finally {
      setBusy(false)
    }
  }

  const slaStatus = timer ? evaluateSlaStatus(timer, now) : null
  const mentions = parseInternalMentions(noteBody, members)
  const notesPanel = (
      <div className="internal-notes-panel">
        <h3>{simple ? '🔒 ملاحظات داخلية' : '🔒 ملاحظات داخلية سرية · @Mentions'}</h3>
        {notes.map((note) => <article className="internal-note" key={note.id}>
          <strong>{note.author}</strong><p>{note.body}</p><small>{new Date(note.createdAt).toLocaleString('ar')}</small>
        </article>)}
        <form onSubmit={(event) => void submitNote(event)}>
          <textarea maxLength={4_000} value={noteBody} onChange={(event) => setNoteBody(event.target.value)} placeholder={simple ? `ملاحظة داخلية حول ${customerName}…` : `ملاحظة للفريق حول ${customerName}… استخدم @اسم العضو`} />
          {mentions.unknownHandles.length > 0 && <small className="mention-warning">أسماء غير معروفة: {mentions.unknownHandles.join('، ')}</small>}
          <button className="secondary-button" disabled={busy || !noteBody.trim()}>{simple ? 'إضافة ملاحظة' : 'إضافة ملاحظة داخلية'}</button>
        </form>
      </div>
  )
  if (simple) {
    return (
      <section className="team-collaboration-panel simple-notes-panel">
        <label className="simple-switch">
          <input type="checkbox" role="switch" checked={notesOpen} onChange={(event) => setNotesOpen(event.target.checked)} />
          <span>ملاحظة داخلية (لا تُرسل للعميل)</span>
        </label>
        {notesOpen && notesPanel}
        {notice && <p className="inbox-notice" role="status">{notice}</p>}
      </section>
    )
  }
  return (
    <section className="team-collaboration-panel">
      <div className="team-routing-controls">
        <span className="team-private-badge">🔒 داخلية فقط — لا تُرسل للعميل!</span>
        <label>التوجيه
          <select value={strategy} onChange={(event) => setStrategy(parseRoutingStrategy(event.target.value))}>
            <option value="round_robin">Round-Robin</option><option value="specialty">التخصص</option><option value="language">اللغة</option>
          </select>
        </label>
        {strategy === 'language' && <label>اللهجة
          <select value={language} onChange={(event) => setLanguage(event.target.value as RoutingLanguage)}>
            {['saudi_najdi', 'saudi_hijazi', 'emirati', 'kuwaiti', 'egyptian', 'levantine', 'english', 'spanish'].map((value) => <option key={value} value={value}>{value}</option>)}
          </select>
        </label>}
        <span className="assigned-agent-badge">المعيّن: {members.find((member) => member.id === currentAssigneeId)?.displayName ?? 'غير معيّن'}</span>
        <button className="secondary-button" disabled={busy || (!demo && !['owner', 'manager'].includes(workspace.role ?? ''))} onClick={() => void saveStrategy()}>حفظ القاعدة</button>
        <button className="secondary-button" disabled={busy || !conversationId} onClick={() => void assignConversation()}>توجيه الآن</button>
        {slaStatus
          ? <span className={`sla-badge sla-${slaStatus}`}>{formatSlaStatus(slaStatus)} · {formatSlaCountdown(timer!.resolutionDueAt, now)}</span>
          : <button className="text-button" disabled={busy || !conversationId} onClick={() => void startSla()}>بدء مؤقت SLA</button>}
      </div>
      {notesPanel}
      {notice && <p className="inbox-notice" role="status">{notice}</p>}
    </section>
  )
}

export function UnifiedInboxView({ demo, workspace, simple = false }: { demo: boolean; workspace: P2Workspace; simple?: boolean }) {
  const [contactId, setContactId] = useState<string>(INBOX_CONTACTS[0].id)
  const [mode, setMode] = useState<UiMode>('shadow')
  const [draft, setDraft] = useState('أهلًا ريم، المنتج متوفر ويسعدنا مساعدتك في اختيار المقاس المناسب. هل تفضلين الاستلام أم التوصيل؟')
  const [draftStatus, setDraftStatus] = useState<'waiting' | 'approved' | 'dismissed'>('waiting')
  const [takeoverRemainingSeconds, setTakeoverRemainingSeconds] = useState<number | null>(null)
  const [liveConversations, setLiveConversations] = useState<InboxConversation[]>([])
  const [liveMessages, setLiveMessages] = useState<InboxMessage[]>([])
  const [liveMessagesConversationId, setLiveMessagesConversationId] = useState('')
  const [liveDraft, setLiveDraft] = useState<{ id: string; content: string } | null>(null)
  const [liveDraftConversationId, setLiveDraftConversationId] = useState('')
  const [liveError, setLiveError] = useState('')
  const [composerText, setComposerText] = useState('')
  const [sending, setSending] = useState(false)
  const takeoverActive = takeoverRemainingSeconds !== null && takeoverRemainingSeconds > 0
  const contacts: InboxContact[] = demo
    ? INBOX_CONTACTS.map((item) => ({ ...item }))
    : liveConversations.map((conversation) => ({
      id: conversation.id,
      name: conversation.contact_name ?? conversation.external_contact_id,
      phone: conversation.external_contact_id,
      score: conversation.lead_score,
      temperature: conversation.lead_temperature,
      dialect: 'غير محدد',
      agent: 'غير محدد',
      unread: 0,
    }))
  const activeContactId = !demo && liveConversations.length > 0
    && !liveConversations.some((item) => item.id === contactId)
    ? liveConversations[0].id
    : contactId
  const selectedConversation = liveConversations.find((item) => item.id === activeContactId)
  const selectedConversationId = selectedConversation?.id
  const displayedMode = mode === 'human_takeover' && takeoverRemainingSeconds === 0 ? 'shadow' : mode
  const displayedMessages = liveMessagesConversationId === selectedConversation?.id ? liveMessages : []
  const displayedDraft = liveDraftConversationId === selectedConversation?.id ? liveDraft : null
  const contact = contacts.find((item) => item.id === activeContactId)
    ?? (demo ? INBOX_CONTACTS[0] : {
      id: '',
      name: 'لا توجد محادثات بعد',
      phone: '',
      score: 0,
      temperature: 'cold' as const,
      dialect: 'غير محدد',
      agent: 'غير محدد',
      unread: 0,
    })

  useEffect(() => {
    const client = workspace.client
    const organizationId = workspace.organizationId
    if (demo || workspace.status !== 'ready' || !client || !organizationId) return
    let active = true
    const refresh = async () => {
      try {
        const conversations = await loadInboxConversations(client, organizationId)
        if (active) {
          setLiveConversations(conversations)
          setLiveError('')
          const selected = conversations.find((item) => item.id === (selectedConversationId ?? contactId))
          if (selected) setMode(selected.control_mode)
          setTakeoverRemainingSeconds(selected?.human_takeover_until
            ? Math.max(0, Math.ceil((new Date(selected.human_takeover_until).getTime() - Date.now()) / 1000))
            : null)
        }
      } catch {
        if (active) setLiveError(simple ? 'تعذر تحميل المحادثات.' : 'تعذر تحميل المحادثات من Supabase.')
      }
    }
    void refresh()
    const channel = client.channel(`p2-inbox:${organizationId}`)
      .on('postgres_changes', {
        event: '*',
        schema: 'public',
        table: 'conversations',
        filter: `organization_id=eq.${organizationId}`,
      }, () => { void refresh() })
      .on('postgres_changes', {
        event: '*',
        schema: 'public',
        table: 'messages',
        filter: `organization_id=eq.${organizationId}`,
      }, () => {
        void refresh()
        if (selectedConversationId) {
          void loadInboxMessages(client, organizationId, selectedConversationId)
            .then((messages) => {
              if (active) {
                setLiveMessages(messages)
                setLiveMessagesConversationId(selectedConversationId)
              }
            })
            .catch(() => { if (active) setLiveError('تعذر تحديث الرسائل.') })
          void loadInboxDraft(client, organizationId, selectedConversationId)
            .then((nextDraft) => {
              if (active) {
                setLiveDraft(nextDraft)
                setLiveDraftConversationId(selectedConversationId)
              }
            })
            .catch(() => { if (active) setLiveError('تعذر تحديث المسودة.') })
        }
      }).subscribe()
    return () => {
      active = false
      void client.removeChannel(channel)
    }
  }, [demo, workspace.status, workspace.client, workspace.organizationId, selectedConversationId, contactId, simple])

  useEffect(() => {
    if (demo || workspace.status !== 'ready' || !workspace.client || !workspace.organizationId || !selectedConversationId) {
      return
    }
    let active = true
    void loadInboxMessages(workspace.client, workspace.organizationId, selectedConversationId)
      .then((messages) => {
        if (active) {
          setLiveMessages(messages)
          setLiveMessagesConversationId(selectedConversationId)
        }
      })
      .catch(() => { if (active) setLiveError('تعذر تحميل الرسائل.') })
    void loadInboxDraft(workspace.client, workspace.organizationId, selectedConversationId)
      .then((nextDraft) => {
        if (active) {
          setLiveDraft(nextDraft)
          setLiveDraftConversationId(selectedConversationId)
          if (nextDraft) setDraft(nextDraft.content)
        }
      })
      .catch(() => { if (active) setLiveError('تعذر تحميل المسودة.') })
    return () => { active = false }
  }, [demo, workspace.status, workspace.client, workspace.organizationId, selectedConversationId])

  useEffect(() => {
    if (!takeoverActive) return
    const timer = window.setInterval(() => {
      setTakeoverRemainingSeconds((remaining) =>
        remaining === null ? null : Math.max(0, remaining - 1))
    }, 1_000)
    return () => window.clearInterval(timer)
  }, [takeoverActive])

  const changeMode = (nextMode: UiMode) => {
    void (async () => {
      if (!demo) {
        if (workspace.status !== 'ready' || !workspace.client || !workspace.organizationId || !selectedConversation) {
          setLiveError('سجّل الدخول واختر مؤسسة لتغيير وضع التحكم.')
          return
        }
        const until = nextMode === 'human_takeover'
          ? new Date(Date.now() + 30 * 60_000).toISOString()
          : null
        const { error } = await workspace.client.rpc('switch_conversation_control_mode', {
          p_org_id: workspace.organizationId,
          p_conversation_id: selectedConversation.id,
          p_mode: nextMode,
          p_human_takeover_until: until,
        })
        if (error) {
          setLiveError('تعذر تحديث وضع التحكم.')
          return
        }
      }
      setMode(nextMode)
      setTakeoverRemainingSeconds(nextMode === 'human_takeover' ? 30 * 60 : null)
      setLiveError('')
    })()
  }

  const submitMessage = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (demo) {
      setComposerText('')
      setLiveError('تم إرسال الرسالة في المعاينة التجريبية.')
      return
    }
    if (!workspace.accessToken || !workspace.organizationId || !selectedConversation || !composerText.trim()) return
    setSending(true)
    try {
      await callP2Api('/api/inbox/send', workspace.accessToken, {
        organizationId: workspace.organizationId,
        conversationId: selectedConversation.id,
        text: composerText.trim(),
      })
      setComposerText('')
      setLiveError('')
    } catch {
      setLiveError('تعذر إرسال الرسالة. تحقق من وضع المحادثة والحدود.')
    } finally {
      setSending(false)
    }
  }

  const approveDraft = async () => {
    if (demo) {
      setDraftStatus('approved')
      return
    }
    if (!workspace.accessToken || !workspace.organizationId || !selectedConversation || !displayedDraft) return
    setSending(true)
    try {
      await callP2Api('/api/inbox/send', workspace.accessToken, {
        organizationId: workspace.organizationId,
        conversationId: selectedConversation.id,
        draftRunId: displayedDraft.id,
        text: displayedDraft.content,
      })
      setLiveDraft(null)
      setLiveError('')
    } catch {
      setLiveError('تعذر اعتماد المسودة أو إرسالها.')
    } finally {
      setSending(false)
    }
  }

  return (
    <div className="p2-screen inbox-screen">
      <div className="p2-screen-heading">
        <div>{!simple && <span className="eyebrow">WHATSAPP CLOUD API</span>}<h2>{simple ? 'رسائل عملائك' : 'محادثات العملاء'}</h2></div>
        <span className={demo ? 'p2-demo-badge' : workspace.status === 'ready' ? 'p2-connected-badge' : 'p2-demo-badge'}>
          {demo ? (simple ? 'معاينة تجريبية' : 'معاينة تجريبية · بيانات محلية') : workspace.status === 'ready' ? (simple ? 'متصل' : 'متصل · Supabase Realtime') : workspaceLabel(workspace.status, simple)}
        </span>
      </div>
      {liveError && <p className="inbox-notice" role="status">{liveError}</p>}
      <div className="inbox-layout">
        <section className="card inbox-contact-list" aria-label="المحادثات">
          <div className="p2-section-heading"><h3>المحادثات</h3><span>{demo ? '3 نشطة' : `${contacts.length} محادثة`}</span></div>
          {contacts.map((item) => (
            <button
              className={`inbox-contact ${activeContactId === item.id ? 'selected' : ''}`}
              key={item.id}
              onClick={() => {
                setContactId(item.id)
                if (!demo) {
                  const selected = liveConversations.find((conversation) => conversation.id === item.id)
                  if (selected) {
                    setMode(selected.control_mode)
                    setTakeoverRemainingSeconds(selected.human_takeover_until
                      ? Math.max(0, Math.ceil((new Date(selected.human_takeover_until).getTime() - Date.now()) / 1000))
                      : null)
                  }
                }
                setDraftStatus('waiting')
                setDraft(`أهلًا ${item.name}، شكرًا لتواصلك معنا. يسعدنا تقديم المساعدة لك.`)
              }}
            >
              <span className="contact-avatar">{item.name.slice(0, 1)}</span>
              <span className="contact-copy"><strong>{item.name}</strong><small>{item.phone}</small><small>آخر رسالة · قبل {item.id === 'reem' ? 'دقيقتين' : '١٢ دقيقة'}</small></span>
              <span className={`lead-score ${item.temperature}`}><strong>{item.score}</strong><small>{item.temperature === 'hot' ? '🔥 ساخن' : item.temperature === 'warm' ? 'دافئ' : 'بارد'}</small></span>
              {item.unread > 0 && <span className="unread-count">{item.unread}</span>}
            </button>
          ))}
          {!demo && contacts.length === 0 && <p className="inbox-notice">{workspace.status === 'ready' ? 'لا توجد محادثات بعد.' : workspaceLabel(workspace.status, simple)}</p>}
        </section>

        <section className="card inbox-thread">
          <header className="thread-header">
            <span className="contact-avatar">{contact.name.slice(0, 1)}</span>
            <div><strong>{contact.name}</strong><small dir="ltr">{contact.phone}</small></div>
            {!simple && <span className="dialect-pill">{contact.dialect}</span>}
            {!simple && <span className="agent-pill">{contact.agent}</span>}
          </header>
          {displayedMode === 'human_takeover' && selectedConversation && <div className="escalation-banner">{simple
            ? <><strong>أنت تتولى الرد الآن</strong><span>أوقفنا الرد التلقائي في هذه المحادثة.</span></>
            : <><strong>تحتاج هذه المحادثة إلى تدخل بشري</strong><span>تم إيقاف الإرسال الآلي لحماية تجربة العميل.</span></>}</div>}
          {(demo || selectedConversation) && <TeamCollaborationPanel
            demo={demo}
            workspace={workspace}
            conversationId={selectedConversation?.id ?? (demo ? activeContactId : undefined)}
            conversationCreatedAt={selectedConversation?.created_at}
            customerName={contact.name}
            assignedUserId={selectedConversation?.assigned_user_id}
            simple={simple}
          />}
          <div className="thread-messages">
            {demo ? (
              <>
                <div className="thread-message incoming">هل المنتج متوفر؟ وأحتاج أعرف السعر والتوصيل. <small>10:24</small></div>
                <div className="thread-message outgoing">أكيد، يسعدنا مساعدتك. <small>10:25 · ✓✓</small></div>
                <div className="voice-note-card">
                  <div className="p2-section-heading"><strong>رسالة صوتية · 0:08</strong>{!simple && <span>لهجة {contact.dialect}</span>}</div>
                  <audio controls preload="none" src="data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YQAAAAA=" aria-label="تشغيل رسالة صوتية تجريبية" />
                  <p>التفريغ التجريبي: «أبغى أعرف إذا فيه توصيل للرياض»</p>
                </div>
                <div className="thread-message incoming">وبرضه هل فيه توصيل للرياض؟ <small>10:31</small></div>
              </>
            ) : displayedMessages.map((message) => {
              const delivery = message.metadata.delivery_status
              const tick = delivery === 'read' ? ' · ✓✓ أُقرئت'
                : delivery === 'delivered' ? ' · ✓✓'
                  : delivery === 'sent' ? ' · ✓'
                    : delivery === 'failed' ? ' · تعذر الإرسال'
                      : ''
              return <div className={`thread-message ${message.direction}`} key={message.id}>
                {message.content}<small>{new Date(message.created_at).toLocaleTimeString('ar', { hour: '2-digit', minute: '2-digit' })}{message.direction === 'outbound' ? tick : ''}</small>
              </div>
            })}
            {!demo && workspace.status !== 'ready' && <p className="inbox-notice">{workspaceLabel(workspace.status, simple)}</p>}
            {!demo && workspace.status === 'ready' && selectedConversation && displayedMessages.length === 0 && <p className="inbox-notice">لا توجد رسائل في هذه المحادثة بعد.</p>}
          </div>
          {simple ? (
            <div className="thread-controls simple-reply-mode">
              <span className="simple-reply-label">طريقة الرد</span>
              <div className="simple-pill-group" role="group" aria-label="طريقة الرد">
                <button type="button" className={displayedMode === 'autopilot' ? 'selected' : ''} aria-pressed={displayedMode === 'autopilot'} disabled={!demo && !selectedConversation} onClick={() => changeMode('autopilot')}>ردود تلقائية</button>
                <button type="button" className={displayedMode === 'shadow' ? 'selected' : ''} aria-pressed={displayedMode === 'shadow'} disabled={!demo && !selectedConversation} onClick={() => changeMode('shadow')}>أراجع قبل الإرسال</button>
                {displayedMode === 'human_takeover' && <button type="button" className="selected" aria-pressed="true">أنا أرد الآن</button>}
              </div>
              <span className={`mode-description mode-${displayedMode}`}>{SIMPLE_MODE_LABELS[displayedMode]}</span>
              {displayedMode === 'human_takeover' && takeoverRemainingSeconds !== null && <span className="handback-timer">تعود مراجعة الردود تلقائيًا خلال {Math.ceil(takeoverRemainingSeconds / 60)} دقيقة</span>}
            </div>
          ) : (
            <div className="thread-controls">
              <label>وضع التحكم
                <select value={displayedMode} disabled={!demo && !selectedConversation} onChange={(event) => changeMode(event.target.value as UiMode)}>
                  <option value="shadow">Shadow</option>
                  <option value="autopilot">Auto-Pilot</option>
                  <option value="human_takeover">Human Takeover</option>
                </select>
              </label>
              <span className={`mode-description mode-${displayedMode}`}>{MODE_LABELS[displayedMode]}</span>
              {displayedMode === 'human_takeover' && takeoverRemainingSeconds !== null && <span className="handback-timer">عودة تلقائية خلال {Math.ceil(takeoverRemainingSeconds / 60)} دقيقة</span>}
            </div>
          )}
          {displayedMode === 'shadow' && (demo ? draftStatus === 'waiting' : Boolean(displayedDraft)) && (
            <div className="draft-box">
              <div className="p2-section-heading"><strong>{simple ? 'رد مقترح' : 'اقتراح Co-Pilot'}</strong><span>مراجعة قبل الإرسال</span></div>
              <textarea value={demo ? draft : displayedDraft?.content ?? ''} onChange={(event) => {
                if (demo) setDraft(event.target.value)
                else if (displayedDraft) setLiveDraft({ ...displayedDraft, content: event.target.value })
              }} aria-label="تعديل الرد المقترح" />
              <div className="draft-actions">
                <button className="primary" disabled={sending} onClick={() => void approveDraft()}>اعتماد وإرسال</button>
                <button className="secondary-button" onClick={() => {
                  if (demo) setDraft('تم تعديل الرد. يسعدنا تقديم المساعدة.')
                  else if (displayedDraft) setLiveDraft({ ...displayedDraft, content: 'تم تعديل الرد. يسعدنا تقديم المساعدة.' })
                }}>تعديل سريع</button>
                <button className="dismiss-button" onClick={() => {
                  if (demo) setDraftStatus('dismissed')
                  else if (displayedDraft && workspace.client && workspace.organizationId) {
                    void workspace.client.rpc('transition_automation_run', {
                      p_org_id: workspace.organizationId,
                      p_run_id: displayedDraft.id,
                      p_status: 'cancelled',
                      p_result: {},
                    }).then(({ error }) => {
                      if (error) setLiveError('تعذر تجاهل المسودة.')
                      else setLiveDraft(null)
                    })
                  }
                }}>تجاهل</button>
              </div>
            </div>
          )}
          {demo && draftStatus !== 'waiting' && <p className="inbox-notice">{draftStatus === 'approved' ? 'تم اعتماد الرد وإرساله في المعاينة.' : 'تم تجاهل الرد المقترح.'}</p>}
          {displayedMode === 'autopilot' && <p className="inbox-notice">{demo ? 'الإرسال التلقائي مفعّل لهذه المحادثة التجريبية.' : 'الإرسال التلقائي مفعّل لهذه المحادثة.'}</p>}
          <form className="message-composer" onSubmit={(event) => void submitMessage(event)}>
            <input value={composerText} onChange={(event) => setComposerText(event.target.value)} placeholder="اكتب رسالة..." aria-label="اكتب رسالة" />
            <button className="primary" disabled={sending || !composerText.trim() || (!demo && !selectedConversation)}>إرسال</button>
          </form>
        </section>
      </div>
    </div>
  )
}

const INITIAL_RULES = [
  { id: 'whatsapp_message', label: 'رسالة WhatsApp واردة', detail: 'تحليل النية وتوجيهها إلى الوكيل المناسب', enabled: true },
  { id: 'no_reply', label: 'متابعة عدم الرد', detail: 'انتظار قابل للضبط من 20 دقيقة إلى 180 يومًا', enabled: true },
  { id: 'stage_change', label: 'تغيير مرحلة CRM', detail: 'تشغيل الإجراء عند انتقال الصفقة', enabled: true },
  { id: 'cron', label: 'التذكيرات الدورية', detail: 'تجديد الاشتراك وإعادة التحكم بعد انتهاء المهلة', enabled: true },
  { id: 'webhook', label: 'Webhook موثّق', detail: 'التحقق من التوقيع قبل تشغيل الأتمتة', enabled: false },
] as const

type RuleToggle = { id: string; label: string; detail: string; enabled: boolean }

const AGENTS = [
  { id: 'sales', name: 'Sales', label: 'المبيعات', detail: 'تأهيل العملاء والإجابة عن أسئلة الشراء', model: 'Fast · Balanced' },
  { id: 'support', name: 'Support', label: 'الدعم', detail: 'حل المشكلات والإجابة عن أسئلة الخدمة', model: 'Balanced' },
  { id: 'booking', name: 'Booking', label: 'الحجوزات', detail: 'تنسيق المواعيد وتأكيد الحجوزات', model: 'Fast' },
  { id: 'followup', name: 'Follow-up', label: 'المتابعة', detail: 'متابعة العملاء وفق مهلة عدم الرد', model: 'Fast' },
] as const

export function AgentAutomationView({ demo, workspace }: { demo: boolean; workspace: P2Workspace }) {
  const [rules, setRules] = useState<RuleToggle[]>(() =>
    INITIAL_RULES.map((rule) => ({ ...rule })))
  const [agents, setAgents] = useState<Record<string, boolean>>({
    sales: true, support: true, booking: true, followup: true,
  })
  const [waitMinutes, setWaitMinutes] = useState('20')
  const [notice, setNotice] = useState('')
  const [runs, setRuns] = useState<Array<{ id: string; status: string; detail: string }>>([])
  const [channelPhone, setChannelPhone] = useState('')
  const webhookUrl = `${window.location.origin}/api/webhooks/whatsapp`

  useEffect(() => {
    if (demo || workspace.status !== 'ready' || !workspace.client || !workspace.organizationId) return
    let active = true
    const load = async () => {
      const [ruleResult, runResult, channelResult] = await Promise.all([
        workspace.client!.from('automation_rules')
          .select('id, name, trigger_type, action_type, config, enabled')
          .eq('organization_id', workspace.organizationId!),
        workspace.client!.from('automation_runs')
          .select('id, status, result, created_at')
          .eq('organization_id', workspace.organizationId!)
          .order('created_at', { ascending: false })
          .limit(6),
        workspace.client!.from('whatsapp_channels')
          .select('phone_number, enabled')
          .eq('organization_id', workspace.organizationId!)
          .limit(1)
          .maybeSingle(),
      ])
      if (!active) return
      if (ruleResult.error || runResult.error || channelResult.error) {
        setNotice('تعذر تحميل إعدادات الأتمتة.')
        return
      }
      const storedRules = ruleResult.data ?? []
      setRules((current) => current.map((rule) => {
        const stored = storedRules.find((item) => item.trigger_type === rule.id)
        return stored ? { ...rule, enabled: stored.enabled } : rule
      }))
      const agentRules = storedRules.filter((item) => item.trigger_type === 'agent_config')
      setAgents((current) => Object.fromEntries(Object.entries(current).map(([agentId, enabled]) => {
        const stored = agentRules.find((item) => {
          const config = item.config as Record<string, unknown>
          return config.agentId === agentId
        })
        const config = stored?.config as Record<string, unknown> | undefined
        return [agentId, typeof config?.enabled === 'boolean' ? config.enabled : enabled]
      })))
      const delayRule = storedRules.find((item) => item.trigger_type === 'no_reply')
      const delaySeconds = (delayRule?.config as Record<string, unknown> | undefined)?.delay_seconds
      if (typeof delaySeconds === 'number' && Number.isInteger(delaySeconds)) {
        setWaitMinutes(String(delaySeconds / 60))
      }
      setRuns((runResult.data ?? []).map((run) => ({
        id: run.id,
        status: run.status,
        detail: typeof (run.result as Record<string, unknown> | null)?.agent === 'string'
          ? `توجيه إلى ${(run.result as Record<string, unknown>).agent}`
          : `تشغيل ${run.status}`,
      })))
      setChannelPhone(channelResult.data?.phone_number ?? '')
    }
    void load().catch(() => { if (active) setNotice('تعذر تحميل إعدادات الأتمتة.') })
    return () => { active = false }
  }, [demo, workspace.status, workspace.client, workspace.organizationId])

  const saveRule = async (rule: RuleToggle, enabled: boolean, configOverride?: Record<string, unknown>) => {
    if (demo) {
      setRules((current) => current.map((item) => item.id === rule.id ? { ...item, enabled } : item))
      return
    }
    if (!workspace.client || !workspace.organizationId || !canManage(workspace)) {
      setNotice('تحتاج إلى صلاحية مدير لتغيير قواعد التشغيل.')
      return
    }
    const { data: existing, error: lookupError } = await workspace.client
      .from('automation_rules')
      .select('id, action_type, config')
      .eq('organization_id', workspace.organizationId)
      .eq('trigger_type', rule.id)
      .limit(1)
      .maybeSingle()
    if (lookupError) {
      setNotice('تعذر تحميل قاعدة التشغيل.')
      return
    }
    const config = configOverride ?? (existing?.config as Record<string, unknown> | undefined) ?? {}
    const { error } = await workspace.client.rpc('upsert_automation_rule', {
      p_org_id: workspace.organizationId,
      p_name: rule.label,
      p_trigger_type: rule.id,
      p_action_type: existing?.action_type ?? actionTypeForRule(rule.id),
      p_config: config,
      p_rule_id: existing?.id ?? null,
      p_enabled: enabled,
    })
    if (error) {
      setNotice('تعذر حفظ قاعدة التشغيل.')
      return
    }
    setRules((current) => current.map((item) => item.id === rule.id ? { ...item, enabled } : item))
    setNotice('تم حفظ إعداد القاعدة.')
  }

  const saveAgent = async (agentId: string, enabled: boolean) => {
    if (demo) {
      setAgents((current) => ({ ...current, [agentId]: enabled }))
      return
    }
    if (!workspace.client || !workspace.organizationId || !canManage(workspace)) {
      setNotice('تحتاج إلى صلاحية مدير لتغيير الوكلاء.')
      return
    }
    const { data: existing, error: lookupError } = await workspace.client
      .from('automation_rules')
      .select('id')
      .eq('organization_id', workspace.organizationId)
      .eq('trigger_type', 'agent_config')
      .contains('config', { agentId })
      .limit(1)
      .maybeSingle()
    if (lookupError) {
      setNotice('تعذر تحميل إعداد الوكيل.')
      return
    }
    const { error } = await workspace.client.rpc('upsert_automation_rule', {
      p_org_id: workspace.organizationId,
      p_name: `إعداد الوكيل ${agentId}`,
      p_trigger_type: 'agent_config',
      p_action_type: 'agent_reply',
      p_config: { agentId, enabled },
      p_rule_id: existing?.id ?? null,
      p_enabled: true,
    })
    if (error) {
      setNotice('تعذر حفظ إعداد الوكيل.')
      return
    }
    setAgents((current) => ({ ...current, [agentId]: enabled }))
  }

  return (
    <div className="p2-screen">
      <div className="p2-screen-heading">
        <div><span className="eyebrow">DURABLE WORKFLOWS</span><h2>إعدادات الوكلاء</h2></div>
        <span className={demo ? 'p2-demo-badge' : workspace.status === 'ready' ? 'p2-connected-badge' : 'p2-demo-badge'}>
          {demo ? 'معاينة تجريبية · Trigger.dev محلي' : workspace.status === 'ready' ? 'مزامن مع Supabase' : workspaceLabel(workspace.status)}
        </span>
      </div>
      {notice && <p className="inbox-notice" role="status">{notice}</p>}
      <div className="content-grid p2-agent-grid">
        <section className="card p2-agent-card">
          <div className="p2-section-heading"><h3>فريق الوكلاء الأربعة</h3><span>توجيه النية تلقائيًا</span></div>
          {AGENTS.map((agent) => (
            <div className="agent-config-row" key={agent.id}>
              <span className={`agent-icon agent-${agent.id}`}>{agent.name.slice(0, 1)}</span>
              <div><strong>{agent.label} · {agent.name}</strong><small>{agent.detail}</small><small>التوجيه: {agent.model}</small></div>
              <button className={`toggle ${agents[agent.id] ? 'on' : ''}`} aria-pressed={agents[agent.id]} aria-label={`تفعيل ${agent.name}`} disabled={!demo && !canManage(workspace)} onClick={() => void saveAgent(agent.id, !agents[agent.id])}><i /></button>
            </div>
          ))}
        </section>
        <section className="card p2-rules-card">
          <div className="p2-section-heading"><h3>قواعد التشغيل</h3><span>إيقاف آمن افتراضيًا عند الحاجة</span></div>
          {rules.map((rule) => (
            <div className="automation-rule-row" key={rule.id}>
              <div><strong>{rule.label}</strong><small>{rule.detail}</small>{rule.id === 'no_reply' && <label className="followup-delay">المهلة بالدقائق <input type="number" min="20" max="259200" value={waitMinutes} onChange={(event) => setWaitMinutes(event.target.value)} onBlur={() => {
                const value = Number(waitMinutes)
                if (!Number.isInteger(value) || value < 20 || value > 259_200) {
                  setWaitMinutes('20')
                  setNotice('المهلة المسموحة بين 20 دقيقة و180 يومًا.')
                } else {
                  setNotice('')
                  const existing = rules.find((item) => item.id === 'no_reply')
                  if (existing) void saveRule(existing, existing.enabled, { delay_seconds: value * 60 })
                }
              }} /></label>}</div>
              <button className={`toggle ${rule.enabled ? 'on' : ''}`} aria-pressed={rule.enabled} aria-label={`تفعيل ${rule.label}`} disabled={!demo && !canManage(workspace)} onClick={() => void saveRule(rule, !rule.enabled)}><i /></button>
            </div>
          ))}
        </section>
        <section className="card p2-runs-card">
          <div className="p2-section-heading"><h3>سجل التشغيل</h3><button className="text-button" onClick={() => setNotice(demo ? 'تم تحديث قائمة التشغيل التجريبية.' : 'تُحدّث قائمة التشغيل عند إعادة فتح الشاشة.')}>تحديث</button></div>
          {(demo ? [
            ['قيد الانتظار', 'متابعة عدم الرد · 20 دقيقة', 'waiting'],
            ['مكتمل', 'توجيه رسالة واردة إلى Sales', 'done'],
            ['ملغى', 'إلغاء no_reply بعد رد العميل', 'cancelled'],
            ['مجدول', 'تذكير تجديد · غدًا 09:00', 'scheduled'],
          ] : runs.map((run) => [run.status, run.detail, run.id])).map(([status, detail, key]) => <div className="workflow-run-row" key={key}><i className={`run-status ${runStatusClass(status)}`} /><div><strong>{runStatusLabel(status)}</strong><small>{detail}</small></div><code>{key.slice(0, 8)}</code></div>)}
          {!demo && runs.length === 0 && <p className="inbox-notice">لا توجد عمليات مسجلة بعد.</p>}
        </section>
        <section className="card p2-webhook-card">
          <div className="p2-section-heading"><h3>اتصال WhatsApp Cloud API</h3><span>{demo ? 'غير متصل' : channelPhone ? 'متصل' : 'غير مهيأ'}</span></div>
          <label>معرّف رقم الهاتف<input readOnly value={demo ? 'يُضاف في إعدادات الخادم' : channelPhone || 'أضف قناة من إعدادات المؤسسة'} /></label>
          <label>عنوان Webhook<input readOnly dir="ltr" value={webhookUrl} /></label>
          <p className="warning">أسرار Meta محفوظة على الخادم فقط؛ لا تُعرض أو تُرسل إلى المتصفح.</p>
        </section>
      </div>
    </div>
  )
}

interface PaymentRequest {
  id: string | number
  method: PaymentMethod
  amount: string
  reference: string
  status: 'pending' | 'approved'
  tokenAmount: number
  budgetCreditUsd: number
  tokenPackId: string
}

export function BillingView({ demo, workspace }: { demo: boolean; workspace: P2Workspace }) {
  const [provider, setProvider] = useState('creem')
  const [packId, setPackId] = useState<string>(TOKEN_TOPUP_PACKS[0].id)
  const [tab, setTab] = useState<'subscription' | 'manual'>('subscription')
  const [method, setMethod] = useState<PaymentMethod>('instapay')
  const [reference, setReference] = useState('')
  const [notice, setNotice] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [requests, setRequests] = useState<PaymentRequest[]>([
    { id: 1, method: 'bank_transfer', amount: '299', reference: 'TRX-•••518', status: 'pending', tokenAmount: 500_000, budgetCreditUsd: 10, tokenPackId: 'tokens_500k' },
  ])
  const selectedPack = TOKEN_TOPUP_PACKS.find((pack) => pack.id === packId) ?? TOKEN_TOPUP_PACKS[0]

  useEffect(() => {
    if (demo || workspace.status !== 'ready' || !workspace.client || !workspace.organizationId) return
    let active = true
    void workspace.client.from('manual_payment_requests')
      .select('id, amount_usd, reference, status, payment_method, token_amount, budget_credit_usd, token_pack_id')
      .eq('organization_id', workspace.organizationId)
      .order('created_at', { ascending: false })
      .limit(30)
      .then(({ data, error }) => {
        if (!active) return
        if (error) {
          setNotice('تعذر تحميل طلبات الدفع اليدوي.')
          return
        }
        setRequests((data ?? []).map((item) => ({
          id: item.id,
          method: item.payment_method as PaymentMethod,
          amount: Number(item.amount_usd).toFixed(2),
          reference: item.reference,
          status: item.status === 'approved' ? 'approved' : 'pending',
          tokenAmount: Number(item.token_amount ?? 0),
          budgetCreditUsd: Number(item.budget_credit_usd ?? 0),
          tokenPackId: item.token_pack_id ?? '',
        })))
      })
    return () => { active = false }
  }, [demo, workspace.status, workspace.client, workspace.organizationId])

  const startCheckout = async (productType: 'subscription' | 'token_topup', productId: string) => {
    if (demo) {
      setNotice(`معاينة الدفع: ${productId} عبر ${provider}.`)
      return
    }
    if (!workspace.accessToken || !workspace.organizationId) {
      setNotice(workspaceLabel(workspace.status))
      return
    }
    setSubmitting(true)
    try {
      const checkout = await callP2Api<{ checkoutUrl: string }>('/api/billing/checkout', workspace.accessToken, {
        organizationId: workspace.organizationId,
        provider,
        productType,
        productId,
        successUrl: `${window.location.origin}/?view=billing&checkout=success`,
      })
      window.location.assign(checkout.checkoutUrl)
    } catch {
      setNotice(`تعذر إنشاء جلسة دفع عبر ${provider}.`)
    } finally {
      setSubmitting(false)
    }
  }

  const submitRequest = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!reference.trim()) return
    if (demo) {
      setRequests((current) => [...current, {
        id: Date.now(),
        method,
        amount: selectedPack.priceUsd.toFixed(2),
        reference: reference.trim(),
        status: 'pending',
        tokenAmount: selectedPack.tokens,
        budgetCreditUsd: selectedPack.budgetCreditUsd,
        tokenPackId: selectedPack.id,
      }])
      setReference('')
      setNotice('تم إرسال طلب الدفع للمالك للمراجعة في المعاينة.')
      return
    }
    if (!workspace.client || !workspace.organizationId || workspace.status !== 'ready') {
      setNotice(workspaceLabel(workspace.status))
      return
    }
    setSubmitting(true)
    const { error } = await workspace.client.rpc('submit_manual_payment_with_topup', {
      p_org_id: workspace.organizationId,
      p_amount_usd: selectedPack.priceUsd,
      p_reference: reference.trim(),
      p_payment_method: method,
      p_token_pack_id: selectedPack.id,
      p_token_amount: selectedPack.tokens,
      p_budget_credit_usd: selectedPack.budgetCreditUsd,
    })
    setSubmitting(false)
    if (error) {
      setNotice('تعذر إرسال طلب الدفع.')
      return
    }
    setReference('')
    setNotice('تم إرسال الطلب للمالك للمراجعة.')
    const { data } = await workspace.client.from('manual_payment_requests')
      .select('id, amount_usd, reference, status, payment_method, token_amount, budget_credit_usd, token_pack_id')
      .eq('organization_id', workspace.organizationId)
      .order('created_at', { ascending: false })
      .limit(30)
    if (data) setRequests(data.map((item) => ({
      id: item.id,
      method: item.payment_method as PaymentMethod,
      amount: Number(item.amount_usd).toFixed(2),
      reference: item.reference,
      status: item.status === 'approved' ? 'approved' : 'pending',
      tokenAmount: Number(item.token_amount ?? 0),
      budgetCreditUsd: Number(item.budget_credit_usd ?? 0),
      tokenPackId: item.token_pack_id ?? '',
    })))
  }

  return (
    <div className="p2-screen">
      <div className="p2-screen-heading">
        <div><span className="eyebrow">SUBSCRIPTIONS & USAGE</span><h2>خطتك واستهلاكك</h2></div>
        <span className={demo ? 'p2-demo-badge' : workspace.status === 'ready' ? 'p2-connected-badge' : 'p2-demo-badge'}>
          {demo ? 'معاينة تجريبية · لا توجد دفعات حقيقية' : workspace.status === 'ready' ? 'متصل · الدفع عبر API الخادمي' : workspaceLabel(workspace.status)}
        </span>
      </div>
      <div className="billing-tabs" role="tablist" aria-label="خيارات الفوترة">
        <button className={tab === 'subscription' ? 'selected' : ''} role="tab" aria-selected={tab === 'subscription'} onClick={() => setTab('subscription')}>الاشتراك وشحن الرموز</button>
        <button className={tab === 'manual' ? 'selected' : ''} role="tab" aria-selected={tab === 'manual'} onClick={() => setTab('manual')}>الدفع اليدوي</button>
      </div>
      {tab === 'subscription' ? (
        <>
          <div className="billing-plan-grid">
            {SUBSCRIPTION_PLANS.map((plan) => <article className={`card billing-plan ${plan.id === 'growth' ? 'recommended' : ''}`} key={plan.id}>
              {plan.id === 'growth' && <span className="plan-recommended">الأكثر اختيارًا</span>}
              <span className="plan-name">{plan.name}</span><strong className="plan-price">${plan.monthlyUsd}<small> / شهريًا</small></strong>
              <p>{plan.monthlyTokens.toLocaleString('en-US')} رمز شهريًا</p><button className={plan.id === 'growth' ? 'primary' : 'secondary-button'} disabled={submitting} onClick={() => void startCheckout('subscription', plan.id)}>اختيار الخطة</button>
            </article>)}
          </div>
          <section className="card billing-topup">
            <div className="p2-section-heading"><div><span className="eyebrow">TOKEN TOP-UP</span><h3>باقات شحن الرموز</h3></div><label>مزود الدفع<select value={provider} onChange={(event) => setProvider(event.target.value)}><option value="creem">Creem.io</option><option value="polar">Polar.sh</option><option value="whop">Whop</option></select></label></div>
            <div className="topup-pack-grid">{TOKEN_TOPUP_PACKS.map((pack) => <button className={`topup-pack ${packId === pack.id ? 'selected' : ''}`} key={pack.id} onClick={() => setPackId(pack.id)}><strong>+{pack.tokens >= 1_000_000 ? `${pack.tokens / 1_000_000}M` : `${pack.tokens / 1_000}K`}</strong><span>${pack.priceUsd} · رصيد ميزانية ${pack.budgetCreditUsd}$</span></button>)}</div>
            <button className="primary" disabled={submitting} onClick={() => void startCheckout('token_topup', selectedPack.id)}>متابعة الدفع · ${selectedPack.priceUsd}</button>
          </section>
        </>
      ) : (
        <div className="manual-payment-layout">
          <section className="card manual-payment-form">
            <div className="p2-section-heading"><h3>إرسال إثبات دفع يدوي</h3><span>الدفع بانتظار موافقة المالك</span></div>
            <form onSubmit={submitRequest}>
              <label>طريقة الدفع<select value={method} onChange={(event) => setMethod(event.target.value as PaymentMethod)}><option value="instapay">InstaPay</option><option value="payoneer">Payoneer</option><option value="bank_transfer">تحويل بنكي</option></select></label>
              <label>باقة الرموز<select value={packId} onChange={(event) => setPackId(event.target.value)}>{TOKEN_TOPUP_PACKS.map((pack) => <option key={pack.id} value={pack.id}>+{pack.tokens.toLocaleString('en-US')} رمز · ${pack.priceUsd}</option>)}</select></label>
              <label>مرجع التحويل / رقم العملية<input required value={reference} onChange={(event) => setReference(event.target.value)} placeholder="أدخل مرجع التحويل" /></label>
              <div className="payment-total"><span>المبلغ المطلوب</span><strong>${selectedPack.priceUsd.toFixed(2)} USD</strong></div>
              <button className="primary" type="submit" disabled={submitting}>إرسال للمراجعة</button>
            </form>
            {notice && <p className="inbox-notice">{notice}</p>}
          </section>
          <section className="card payment-queue">
            <div className="p2-section-heading"><h3>طلبات بانتظار موافقة المالك</h3><span>{requests.filter((request) => request.status === 'pending').length} معلّق</span></div>
            {requests.map((request) => <div className="payment-request" key={request.id}>
              <div><strong>{request.method === 'instapay' ? 'InstaPay' : request.method === 'payoneer' ? 'Payoneer' : 'تحويل بنكي'}</strong><small>{request.reference} · ${request.amount}</small></div>
              {request.status === 'pending'
                ? <button className="secondary-button" disabled={!demo && workspace.role !== 'owner'} onClick={() => {
                  if (demo) {
                    setRequests((current) => current.map((item) => item.id === request.id ? { ...item, status: 'approved' } : item))
                    setNotice('تمت الموافقة التجريبية؛ لا تُضاف الرموز فعليًا في المعاينة.')
                    return
                  }
                  if (!workspace.client || !workspace.organizationId) return
                  void workspace.client.rpc('approve_manual_payment_with_topup', {
                    p_org_id: workspace.organizationId,
                    p_request_id: request.id,
                    p_idempotency_key: `manual-payment:${request.id}`,
                    p_token_amount: request.tokenAmount,
                    p_budget_credit_usd: request.budgetCreditUsd,
                  }).then(({ error }) => {
                    if (error) setNotice('تعذر اعتماد الطلب؛ يلزم حساب مالك المؤسسة.')
                    else {
                      setRequests((current) => current.map((item) => item.id === request.id ? { ...item, status: 'approved' } : item))
                      setNotice('تم اعتماد الطلب وإضافة الرموز ذريًا.')
                    }
                  })
                }}>{demo ? 'موافقة تجريبية' : 'اعتماد وشحن'}</button>
                : <span className="approved-label">تمت الموافقة</span>}
            </div>)}
            {!demo && requests.length === 0 && <p className="inbox-notice">لا توجد طلبات دفع بعد.</p>}
            <p className="warning">لا تُعتمد الدفعات ولا تُضاف الرموز إلا عبر RPC محمي وموافقة مالك المنظمة.</p>
          </section>
        </div>
      )}
      {notice && tab === 'subscription' && <p className="inbox-notice" role="status">{notice}</p>}
    </div>
  )
}

function workspaceLabel(status: P2Workspace['status'], simple = false): string {
  switch (status) {
    case 'demo': return 'معاينة تجريبية'
    case 'loading': return 'جارٍ التحقق من الجلسة...'
    case 'signed_out': return simple ? 'سجّل الدخول لفتح بيانات نشاطك.' : 'سجّل الدخول في Supabase لفتح بيانات المؤسسة.'
    case 'no_org': return 'لا توجد مؤسسة مرتبطة بحسابك.'
    case 'ready': return 'متصل'
    case 'error': return simple ? 'تعذر الاتصال؛ حاول مرة أخرى.' : 'تعذر الاتصال؛ تحقق من إعدادات Supabase.'
  }
}

function canManage(workspace: P2Workspace): boolean {
  return workspace.role === 'owner' || workspace.role === 'manager'
}

function actionTypeForRule(ruleId: string): string {
  switch (ruleId) {
    case 'whatsapp_message': return 'agent_reply'
    case 'no_reply': return 'send_whatsapp'
    case 'stage_change': return 'append_crm_activity'
    case 'cron': return 'renewal_reminder'
    case 'webhook': return 'append_crm_activity'
    default: return 'agent_reply'
  }
}

function runStatusClass(status: string): string {
  if (status === 'completed') return 'done'
  if (status === 'cancelled') return 'cancelled'
  if (status === 'failed') return 'cancelled'
  if (status === 'scheduled') return 'scheduled'
  return 'waiting'
}

function runStatusLabel(status: string): string {
  const labels: Record<string, string> = {
    pending: 'قيد الانتظار',
    draft: 'مسودة',
    approved: 'معتمد',
    running: 'جارٍ',
    completed: 'مكتمل',
    failed: 'فشل',
    cancelled: 'ملغى',
    scheduled: 'مجدول',
  }
  return labels[status] ?? status
}
