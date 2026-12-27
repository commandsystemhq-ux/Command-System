import { useEffect, useState } from 'react'
import type { CRMRecord, Channel, CRMStage, TimelineEvent } from '../../components/P1Views'
import { syncOmnichannelMessage } from '../simulator/omnichannelSync'
import { applyChatEdit, type ChatEditResult } from '../brain/chatEditor'
import {
  createDeterministicBlueprint,
  generateSystemBlueprint,
  SystemBlueprintSchema,
  type SystemBlueprint,
} from '../brain/systemBlueprint'
import type { BusinessFacts } from '../brain/architect'
import { validateBlueprintInLab } from '../sandbox/blueprintLab'
import type { StressCaseResult } from '../sandbox/stressTester'
import { useP2Workspace } from '../p2/useWorkspace'
import { loadPersistedCRMRecords } from '../crm/live'

export const previewMode = !import.meta.env.VITE_SUPABASE_URL
  || !import.meta.env.VITE_SUPABASE_ANON_KEY

export type SandboxStep = { title: string; detail: string; state: 'done' | 'active' | 'pending' }

export const seedRecords: CRMRecord[] = [
  { id: 'record-1', title: 'استفسار عن المنتج', contactName: 'ريم العتيبي', phone: '+966 55 210 3010', stage: 'qualified', channel: 'whatsapp', value: 'ر.س 420', scheduledAt: new Date().toISOString() },
  { id: 'record-2', title: 'متابعة طلب دورة', contactName: 'خالد منصور', phone: '+966 54 733 4210', stage: 'new', channel: 'instagram', value: 'ر.س 890' },
  { id: 'record-3', title: 'حجز استشارة', contactName: 'نورة سالم', phone: '+966 50 612 8472', stage: 'booked', channel: 'web', value: 'ر.س 250', scheduledAt: new Date(Date.now() + 86400000).toISOString() },
  { id: 'record-4', title: 'تجديد اشتراك', contactName: 'عمر فهد', phone: '+966 56 220 1190', stage: 'won', channel: 'manual', value: 'ر.س 1,200' },
]

export const seedEvents: TimelineEvent[] = [
  { id: 'event-1', recordId: 'record-1', actor: 'customer', type: 'رسالة واردة', content: 'هل المنتج متوفر؟', channel: 'whatsapp', time: '10:24' },
  { id: 'event-2', recordId: 'record-1', actor: 'agent', type: 'رسالة صادرة', content: 'نعم، متوفر ويسعدنا خدمتك.', channel: 'whatsapp', time: '10:25' },
  { id: 'event-3', recordId: 'record-3', actor: 'system', type: 'حجز', content: 'تم تسجيل استشارة مبدئية.', channel: 'web', time: 'أمس' },
]

export const initialSteps: SandboxStep[] = [
  { title: 'فحص مخطط البيانات', detail: 'التحقق من الكيانات والحقول', state: 'pending' },
  { title: 'فحص حواجز السياسات', detail: 'الخصم والاسترجاع والوعود', state: 'pending' },
  { title: 'تشغيل اختبارات الشخصيات', detail: '10 سيناريوهات محلية', state: 'pending' },
  { title: 'تقييم الجاهزية', detail: 'تجميع النتائج والإصلاحات', state: 'pending' },
]

export type SystemPhase = 'welcome' | 'building' | 'ready'
export type BuildProgress = 'idle' | 'preparing' | 'done' | 'failed'
export interface KnowledgeNote { topic: string; answer: string }

const STORAGE_KEY = 'command-system:workspace:v2'

interface StoredSystem {
  blueprint: SystemBlueprint
  facts: Partial<BusinessFacts>
  records: CRMRecord[]
  events: TimelineEvent[]
  knowledge: KnowledgeNote[]
}

function readStored(): StoredSystem | null {
  if (typeof window === 'undefined') return null
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<StoredSystem> & { blueprint?: unknown }
    const blueprint = SystemBlueprintSchema.safeParse(parsed.blueprint)
    if (!blueprint.success || !Array.isArray(parsed.records) || !Array.isArray(parsed.events)) return null
    return {
      blueprint: blueprint.data,
      facts: parsed.facts ?? {},
      records: parsed.records,
      events: parsed.events,
      knowledge: Array.isArray(parsed.knowledge) ? parsed.knowledge : [],
    }
  } catch {
    return null
  }
}

const MAX_HISTORY = 20
const pause = (milliseconds: number) => new Promise<void>((resolve) => { setTimeout(resolve, milliseconds) })

export function useCommandSystem(options: { initialPhase?: SystemPhase } = {}) {
  const workspace = useP2Workspace(previewMode)
  const [stored] = useState(readStored)
  const [phase, setPhase] = useState<SystemPhase>(options.initialPhase ?? (stored ? 'ready' : 'welcome'))
  const [buildProgress, setBuildProgress] = useState<BuildProgress>('idle')
  const [history, setHistory] = useState<SystemBlueprint[]>([])
  const [knowledge, setKnowledge] = useState<KnowledgeNote[]>(() => stored?.knowledge ?? [])

  const [records, setRecords] = useState<CRMRecord[]>(() => stored?.records ?? (previewMode ? seedRecords : []))
  const [crmNotice, setCrmNotice] = useState('')
  const [events, setEvents] = useState<TimelineEvent[]>(() => stored?.events ?? seedEvents)
  const [activeRecord, setActiveRecord] = useState<CRMRecord | null>(null)
  const [addingRecord, setAddingRecord] = useState(false)
  const [blueprint, setBlueprint] = useState<SystemBlueprint>(() => stored?.blueprint ?? createDeterministicBlueprint({
    businessName: 'متجر Command التجريبي',
    industry: 'متجر إلكتروني',
  }))
  const [businessFacts, setBusinessFacts] = useState<Partial<BusinessFacts>>(() => stored?.facts ?? {})
  const [brainNotice, setBrainNotice] = useState('')
  const stageLabels = blueprint.crm.stages.map((stage) => ({ key: stage.key, label: stage.labelAr }))
  const [sandboxSteps, setSandboxSteps] = useState(initialSteps)
  const [sandboxRunning, setSandboxRunning] = useState(false)
  const [readiness, setReadiness] = useState(0)
  const [personaResults, setPersonaResults] = useState<StressCaseResult[]>([])
  const [sandboxError, setSandboxError] = useState('')

  useEffect(() => {
    if (workspace.status !== 'ready' || !workspace.client || !workspace.organizationId) return
    let active = true
    void loadPersistedCRMRecords(workspace.client, workspace.organizationId)
      .then((loaded) => {
        if (!active) return
        setRecords(loaded)
        setCrmNotice('')
      })
      .catch((error: unknown) => {
        if (active) setCrmNotice(error instanceof Error ? error.message : 'تعذر تحميل سجلات CRM.')
      })
    return () => { active = false }
  }, [workspace.status, workspace.client, workspace.organizationId])

  const addEvent = (input: Omit<TimelineEvent, 'id' | 'time'>) => {
    setEvents((current) => [...current, {
      ...input,
      id: crypto.randomUUID(),
      time: new Intl.DateTimeFormat('ar', { hour: '2-digit', minute: '2-digit' }).format(new Date()),
    }])
  }

  const moveRecord = (recordId: string, stage: CRMStage) => {
    const record = records.find((item) => item.id === recordId)
    if (!record || record.stage === stage) return
    setRecords((current) => current.map((item) => item.id === recordId ? { ...item, stage } : item))
    addEvent({
      recordId,
      actor: 'system',
      type: 'تغيير مرحلة',
      content: `نُقلت الفرصة إلى ${stageLabels.find((item) => item.key === stage)?.label ?? stage}`,
      channel: record.channel,
    })
  }

  const handleBrainEdit = (command: string): string => {
    try {
      const result = applyChatEdit(blueprint, command)
      setBlueprint(result.blueprint)
      setBrainNotice(`تم التحقق من البنية وإعادة اختبار السياسات: ${result.changes.map((change) => change.field).join('، ')}`)
      void validateBlueprintInLab(result.blueprint).then((report) => {
        setBrainNotice(report.ready
          ? `اجتاز المخطط الفحص المحلي بدرجة ${report.readinessScore}/100.`
          : `أُعيد الفحص؛ الجاهزية ${report.readinessScore}/100. راجع السياسات قبل التفعيل.`)
      }).catch((error: unknown) => {
        setBrainNotice(error instanceof Error ? `تعذر فحص المخطط: ${error.message}` : 'تعذر فحص المخطط.')
      })
      return `تم تحديث المخطط والتحقق من شكله بأمان: ${result.changes.map((change) => change.field).join('، ')}.`
    } catch (error) {
      const message = error instanceof Error ? error.message : 'تعذر تطبيق التعديل'
      setBrainNotice(`لم يُطبّق التعديل: ${message}`)
      return `لم أتمكن من تطبيق التعديل. تحقق من اسم الحقل أو المرحلة وحاول مجددًا.`
    }
  }

  const handleBlueprintGeneration = async (
    industry: string,
    overrides: { businessName?: string; facts?: Partial<BusinessFacts> } = {},
  ): Promise<SystemBlueprint> => {
    const result = await generateSystemBlueprint({
      businessName: overrides.businessName ?? blueprint.pillars.business.name,
      industry,
      description: blueprint.pillars.business.description,
      tone: blueprint.pillars.voice.tone,
      locale: 'ar',
      dialect: blueprint.dialect,
      facts: overrides.facts ?? businessFacts,
    })
    setBlueprint(result.blueprint)
    setRecords(result.blueprint.policy.starterRecords.map((record, index) => ({
      id: `starter-${index + 1}`,
      title: record.title,
      contactName: record.contactName,
      phone: 'غير محدد',
      stage: record.stageKey,
      channel: 'manual' as const,
      value: '—',
      data: record.data,
    })))
    setEvents([])
    setBrainNotice(result.source === 'fallback'
      ? 'تم توليد مخطط محلي مُتحقق منه. يتطلب التوليد الحي مزودًا وإعدادًا خادميًا.'
      : 'تم توليد المخطط والتحقق منه.')
    return result.blueprint
  }

  const sendSimulatorMessage = (channel: Channel, text: string, response: string) => {
    const synced = syncOmnichannelMessage({
      records,
      events,
      channel,
      message: text,
      response,
    })
    setRecords(synced.records)
    setEvents(synced.events)
  }

  const addNote = (recordId: string, text: string) => {
    const record = records.find((item) => item.id === recordId)
    if (record) addEvent({ recordId, actor: 'system', type: 'ملاحظة', content: text, channel: record.channel })
  }

  const saveBooking = (recordId: string, scheduledAt: string) => {
    const record = records.find((item) => item.id === recordId)
    const date = new Date(scheduledAt)
    if (!record || Number.isNaN(date.getTime())) return
    const isoDate = date.toISOString()
    const bookingStage = stageLabels.some((stage) => stage.key === 'booked') ? 'booked' : record.stage
    setRecords((current) => current.map((item) => item.id === recordId
      ? { ...item, scheduledAt: isoDate, stage: bookingStage }
      : item))
    addEvent({
      recordId,
      actor: 'system',
      type: 'حجز',
      content: `تم تحديد موعد ${new Intl.DateTimeFormat('ar', { dateStyle: 'medium', timeStyle: 'short' }).format(date)}.`,
      channel: record.channel,
    })
  }

  const addRecord = (
    contactName: string,
    title: string,
    channel: Channel | 'manual',
    data: Record<string, unknown>,
  ) => {
    const record: CRMRecord = {
      id: crypto.randomUUID(),
      contactName,
      title,
      phone: 'غير محدد',
      stage: 'new',
      channel,
      value: '—',
      data,
    }
    setRecords((current) => [...current, record])
    addEvent({ recordId: record.id, actor: 'system', type: 'إنشاء سجل', content: `أُنشئ سجل ${title}`, channel })
    setAddingRecord(false)
  }

  const startSandbox = async () => {
    setSandboxRunning(true)
    setSandboxError('')
    setReadiness(0)
    setPersonaResults([])
    setSandboxSteps(initialSteps.map((step, index) => ({
      ...step,
      state: index === 0 ? 'active' : 'pending',
    })))
    try {
      const report = await validateBlueprintInLab(blueprint)
      setPersonaResults(report.personaResults.cases)
      setReadiness(report.readinessScore)
      setSandboxSteps([
        { title: 'فحص مخطط البيانات', detail: report.validSchema ? 'المخطط مطابق للـ schema' : report.schemaFindings.join(' · '), state: report.validSchema ? 'done' : 'active' },
        { title: 'فحص حواجز السياسات', detail: report.validPolicy ? 'الخصم والاسترجاع والوعود صالحة' : 'توجد سياسة ناقصة أو غير صالحة', state: report.validPolicy ? 'done' : 'active' },
        { title: 'تشغيل اختبارات الشخصيات', detail: `${report.personaResults.passed}/${report.personaResults.total} اجتازت الاختبار`, state: report.personaResults.ready ? 'done' : 'active' },
        { title: 'تقييم الجاهزية', detail: report.ready ? 'جاهز للمراجعة' : 'راجع نتائج الاختبار والتوصيات', state: report.ready ? 'done' : 'active' },
      ])
      if (!report.ready) setSandboxError('لم يجتز المخطط بوابة الجاهزية؛ راجع نتائج الشخصيات والسياسات.')
    } catch (error) {
      setSandboxError(error instanceof Error ? error.message : 'تعذر إكمال الفحص المحلي.')
    } finally {
      setSandboxRunning(false)
    }
  }

  // Best-effort silent save so the system survives reloads and other devices (needs a manager role).
  const persistBlueprint = (next: SystemBlueprint) => {
    if (workspace.status !== 'ready' || !workspace.client || !workspace.organizationId) return
    const client = workspace.client
    const organizationId = workspace.organizationId
    void (async () => {
      const saved = await client.rpc('save_system_blueprint', { p_org_id: organizationId, p_blueprint: next })
      if (!saved.error && typeof saved.data === 'string') {
        await client.rpc('sync_crm_entities_from_blueprint', { p_org_id: organizationId, p_blueprint_id: saved.data })
      }
    })().catch(() => undefined)
  }

  useEffect(() => {
    if (workspace.status !== 'ready' || !workspace.client || !workspace.organizationId) return
    let active = true
    void workspace.client.from('system_blueprints').select('blueprint')
      .eq('organization_id', workspace.organizationId)
      .order('version', { ascending: false }).limit(1).maybeSingle()
      .then(({ data }) => {
        if (!active || !data) return
        const parsed = SystemBlueprintSchema.safeParse(data.blueprint)
        if (!parsed.success) return
        setBlueprint(parsed.data)
        setPhase('ready')
      })
    return () => { active = false }
  }, [workspace.status, workspace.client, workspace.organizationId])

  useEffect(() => {
    if (phase !== 'ready' || typeof window === 'undefined') return
    try {
      const snapshot: StoredSystem = { blueprint, facts: businessFacts, records, events, knowledge }
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(snapshot))
    } catch {
      // Storage can be full or blocked (private mode); the workspace keeps working in memory.
    }
  }, [phase, blueprint, businessFacts, records, events, knowledge])

  /** Builds, verifies, and opens the workspace; every technical step stays silent for the owner. */
  const buildSystem = async (
    industry: string,
    overrides: { businessName?: string; facts?: Partial<BusinessFacts> } = {},
  ): Promise<boolean> => {
    setPhase('building')
    setBuildProgress('preparing')
    try {
      let finalBlueprint = await handleBlueprintGeneration(industry, overrides)
      let report = await validateBlueprintInLab(finalBlueprint)
      if (!report.ready) {
        const fallback = createDeterministicBlueprint({
          businessName: overrides.businessName ?? blueprint.pillars.business.name,
          industry,
        })
        const retry = await validateBlueprintInLab(fallback)
        if (retry.readinessScore >= report.readinessScore) {
          finalBlueprint = fallback
          report = retry
          setBlueprint(fallback)
        }
      }
      setReadiness(report.readinessScore)
      setPersonaResults(report.personaResults.cases)
      persistBlueprint(finalBlueprint)
      setBuildProgress('done')
      await pause(900)
      setPhase('ready')
      return true
    } catch {
      setBuildProgress('failed')
      setPhase('welcome')
      return false
    }
  }

  /** Applies a natural-language edit through the chat editor and keeps one-step undo history. */
  const applyCustomerEdit = (command: string): ChatEditResult => {
    const result = applyChatEdit(blueprint, command)
    setHistory((items) => [...items, blueprint].slice(-MAX_HISTORY))
    setBlueprint(result.blueprint)
    persistBlueprint(result.blueprint)
    return result
  }

  /** Applies several edits as one undoable step (every command sees the previous command's result). */
  const applyCustomerEdits = (commands: readonly string[]): SystemBlueprint => {
    let next = blueprint
    for (const command of commands) next = applyChatEdit(next, command).blueprint
    setHistory((items) => [...items, blueprint].slice(-MAX_HISTORY))
    setBlueprint(next)
    persistBlueprint(next)
    return next
  }

  const undoLastEdit = (): { from: SystemBlueprint; to: SystemBlueprint } | null => {
    const previous = history[history.length - 1]
    if (!previous) return null
    setHistory((items) => items.slice(0, -1))
    const from = blueprint
    setBlueprint(previous)
    persistBlueprint(previous)
    return { from, to: previous }
  }

  const addKnowledge = (note: KnowledgeNote) => setKnowledge((items) => [...items, note])
  const mergeFacts = (facts: Partial<BusinessFacts>) => setBusinessFacts((current) => ({ ...current, ...facts }))

  return {
    workspace, previewMode, phase, setPhase, buildProgress, buildSystem, applyCustomerEdit, applyCustomerEdits, undoLastEdit,
    canUndo: history.length > 0, knowledge, addKnowledge, mergeFacts,
    records, setRecords, crmNotice, setCrmNotice, events, setEvents, activeRecord, setActiveRecord,
    addingRecord, setAddingRecord, blueprint, setBlueprint, businessFacts, setBusinessFacts, brainNotice,
    stageLabels, sandboxSteps, sandboxRunning, readiness, personaResults, sandboxError,
    addEvent, moveRecord, handleBrainEdit, handleBlueprintGeneration, sendSimulatorMessage,
    addNote, saveBooking, addRecord, startSandbox,
    reloadPersistedRecords: async () => {
      if (workspace.status === 'ready' && workspace.client && workspace.organizationId) {
        try {
          setRecords(await loadPersistedCRMRecords(workspace.client, workspace.organizationId))
          setCrmNotice('')
        } catch (error) {
          setCrmNotice(error instanceof Error ? error.message : 'تم الدمج لكن تعذر تحديث العرض.')
        }
      }
    },
  }
}

export type CommandSystem = ReturnType<typeof useCommandSystem>
export type { Channel, CRMStage, StressCaseResult }
