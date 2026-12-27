import { lazy, Suspense, useEffect, useState } from 'react'
import {
  CommandBrainView,
  CRMWorkspace,
  OmnichannelSimulator,
  RecordDrawer,
  SandboxLab,
  type Channel,
  type CRMRecord,
  type CRMStage,
  type TimelineEvent,
} from './components/P1Views'
import { syncOmnichannelMessage } from './lib/simulator/omnichannelSync'
import { applyChatEdit } from './lib/brain/chatEditor'
import { generateSystemBlueprint, createDeterministicBlueprint } from './lib/brain/systemBlueprint'
import type { BusinessFacts } from './lib/brain/architect'
import { validateBlueprintInLab } from './lib/sandbox/blueprintLab'
import { respondWithGuardrails, type StressCaseResult } from './lib/sandbox/stressTester'
import { AgentAutomationView, BillingView, UnifiedInboxView } from './components/P2Views'
import { useP2Workspace } from './lib/p2/useWorkspace'
import { KnowledgeCard, MemoryLearningView, P3Overview, TimeMachineView } from './components/P3Views'
import { loadPersistedCRMRecords } from './lib/crm/live'
const FlowchartStudioView = lazy(() => import('./components/P4StudioViews').then((module) => ({ default: module.FlowchartStudioView })))
const IntegrationsWatchdogView = lazy(() => import('./components/P4StudioViews').then((module) => ({ default: module.IntegrationsWatchdogView })))
const CommerceView = lazy(() => import('./components/P4CommerceViews').then((module) => ({ default: module.CommerceView })))
const BroadcastsAbView = lazy(() => import('./components/P4CommerceViews').then((module) => ({ default: module.BroadcastsAbView })))

type ViewId = 'overview' | 'brain' | 'sandbox' | 'crm' | 'simulator' | 'members' | 'vault' | 'audit' | 'router' | 'inbox' | 'agents' | 'billing' | 'memory' | 'timeMachine' | 'flowchart' | 'integrations' | 'commerce' | 'broadcasts'
type SandboxStep = { title: string; detail: string; state: 'done' | 'active' | 'pending' }

const previewMode = !import.meta.env.VITE_SUPABASE_URL
  || !import.meta.env.VITE_SUPABASE_ANON_KEY

const navItems: Array<{ id: ViewId; label: string; icon: string; priority: 'P0' | 'P1' | 'P2' | 'P3' | 'P4' }> = [
  { id: 'overview', label: 'نظرة عامة', icon: '▦', priority: 'P1' },
  { id: 'brain', label: 'المهندس الذكي', icon: '✳', priority: 'P1' },
  { id: 'sandbox', label: 'مختبر الساندبوكس', icon: '⌘', priority: 'P1' },
  { id: 'crm', label: 'CRM الديناميكي', icon: '▤', priority: 'P1' },
  { id: 'simulator', label: 'محاكي القنوات', icon: '◉', priority: 'P1' },
  { id: 'members', label: 'الفريق والصلاحيات', icon: '◎', priority: 'P0' },
  { id: 'vault', label: 'خزنة المفاتيح', icon: '◇', priority: 'P0' },
  { id: 'audit', label: 'سجل التدقيق', icon: '≡', priority: 'P0' },
  { id: 'router', label: 'موجّه النماذج والتكلفة', icon: '⌁', priority: 'P0' },
  { id: 'inbox', label: 'صندوق الوارد الموحد', icon: '◉', priority: 'P2' },
  { id: 'agents', label: 'فريق الوكلاء والأتمتة', icon: '⌘', priority: 'P2' },
  { id: 'billing', label: 'الاشتراك والفوترة', icon: '＄', priority: 'P2' },
  { id: 'memory', label: 'الذاكرة والتعلم الذاتي', icon: '✧', priority: 'P3' },
  { id: 'timeMachine', label: 'آلة الزمن والفروع', icon: '◷', priority: 'P3' },
  { id: 'flowchart', label: 'استوديو الأتمتة المرئي', icon: '⋔', priority: 'P4' },
  { id: 'integrations', label: 'التكاملات وحارس الإصلاح', icon: '⛓', priority: 'P4' },
  { id: 'commerce', label: 'الفروع والعملات والفواتير', icon: '￡', priority: 'P4' },
  { id: 'broadcasts', label: 'الحملات الذكية واختبارات A/B', icon: '✉', priority: 'P4' },
]

const seedRecords: CRMRecord[] = [
  { id: 'record-1', title: 'استفسار عن المنتج', contactName: 'ريم العتيبي', phone: '+966 55 210 3010', stage: 'qualified', channel: 'whatsapp', value: 'ر.س 420', scheduledAt: new Date().toISOString() },
  { id: 'record-2', title: 'متابعة طلب دورة', contactName: 'خالد منصور', phone: '+966 54 733 4210', stage: 'new', channel: 'instagram', value: 'ر.س 890' },
  { id: 'record-3', title: 'حجز استشارة', contactName: 'نورة سالم', phone: '+966 50 612 8472', stage: 'booked', channel: 'web', value: 'ر.س 250', scheduledAt: new Date(Date.now() + 86400000).toISOString() },
  { id: 'record-4', title: 'تجديد اشتراك', contactName: 'عمر فهد', phone: '+966 56 220 1190', stage: 'won', channel: 'manual', value: 'ر.س 1,200' },
]

const seedEvents: TimelineEvent[] = [
  { id: 'event-1', recordId: 'record-1', actor: 'customer', type: 'رسالة واردة', content: 'هل المنتج متوفر؟', channel: 'whatsapp', time: '10:24' },
  { id: 'event-2', recordId: 'record-1', actor: 'agent', type: 'رسالة صادرة', content: 'نعم، متوفر ويسعدنا خدمتك.', channel: 'whatsapp', time: '10:25' },
  { id: 'event-3', recordId: 'record-3', actor: 'system', type: 'حجز', content: 'تم تسجيل استشارة مبدئية.', channel: 'web', time: 'أمس' },
]

const initialSteps: SandboxStep[] = [
  { title: 'فحص مخطط البيانات', detail: 'التحقق من الكيانات والحقول', state: 'pending' },
  { title: 'فحص حواجز السياسات', detail: 'الخصم والاسترجاع والوعود', state: 'pending' },
  { title: 'تشغيل اختبارات الشخصيات', detail: '10 سيناريوهات محلية', state: 'pending' },
  { title: 'تقييم الجاهزية', detail: 'تجميع النتائج والإصلاحات', state: 'pending' },
]

function App() {
  const workspace = useP2Workspace(previewMode)
  const [view, setView] = useState<ViewId>('overview')
  const [dark, setDark] = useState(true)
  const [logoFailed, setLogoFailed] = useState(false)
  const [records, setRecords] = useState(previewMode ? seedRecords : [])
  const [crmNotice, setCrmNotice] = useState('')
  const [events, setEvents] = useState(seedEvents)
  const [activeRecord, setActiveRecord] = useState<CRMRecord | null>(null)
  const [addingRecord, setAddingRecord] = useState(false)
  const [blueprint, setBlueprint] = useState(() => createDeterministicBlueprint({
    businessName: 'متجر Command التجريبي',
    industry: 'متجر إلكتروني',
  }))
  const [businessFacts, setBusinessFacts] = useState<Partial<BusinessFacts>>({})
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

  const handleBlueprintGeneration = async (industry: string) => {
    const result = await generateSystemBlueprint({
      businessName: blueprint.pillars.business.name,
      industry,
      description: blueprint.pillars.business.description,
      tone: blueprint.pillars.voice.tone,
      locale: 'ar',
      dialect: blueprint.dialect,
      facts: businessFacts,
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

  const activeTitle = navItems.find((item) => item.id === view)?.label
  return (
    <div className={dark ? 'app dark' : 'app'}>
      <aside className="sidebar">
        <div className="brand">
          {logoFailed ? (
            <svg className="brand-fallback" viewBox="0 0 48 48" role="img" aria-label="Command System">
              <path d="M37 8H19L8 18v12l11 10h8l8-7H20l-5-5v-8l6-5h11l5-7Zm-3 10H22l-5 5 9 9h8l-7-7h8l5-5H28l6-2Z" />
            </svg>
          ) : (
            <img className="brand-logo" src="/logo.png" alt="Command System" onError={() => setLogoFailed(true)} />
          )}
        </div>
        <nav aria-label="القائمة الرئيسية">
          <div className="nav-section-label">مساحة العمل</div>
          {navItems.slice(0, 9).map((item) => (
            <button
              key={item.id}
              className={view === item.id ? `nav-item active ${item.priority.toLowerCase()}` : `nav-item ${item.priority.toLowerCase()}`}
              onClick={() => setView(item.id)}
            >
              <span className="nav-icon">{item.icon}</span>
              <span>{item.label}</span>
              <small>{item.priority}</small>
            </button>
          ))}
          <div className="nav-divider" />
          <div className="nav-section-label">P2 · متاح للمعاينة</div>
          {navItems.slice(9, 12).map((item) => (
            <button
              key={item.id}
              className={view === item.id ? `nav-item active ${item.priority.toLowerCase()}` : `nav-item ${item.priority.toLowerCase()}`}
              onClick={() => setView(item.id)}
            >
              <span className="nav-icon">{item.icon}</span><span>{item.label}</span><small>P2</small>
            </button>
          ))}
          <div className="nav-divider" />
          <div className="nav-section-label">P3 · متاح للمعاينة</div>
          {navItems.slice(12, 14).map((item) => (
            <button
              key={item.id}
              className={view === item.id ? `nav-item active ${item.priority.toLowerCase()}` : `nav-item ${item.priority.toLowerCase()}`}
              onClick={() => setView(item.id)}
            >
              <span className="nav-icon">{item.icon}</span><span>{item.label}</span><small>P3</small>
            </button>
          ))}
          <div className="nav-divider" />
          <div className="nav-section-label">P4 · متاح للمعاينة</div>
          {navItems.slice(14).map((item) => (
            <button
              key={item.id}
              className={view === item.id ? `nav-item active ${item.priority.toLowerCase()}` : `nav-item ${item.priority.toLowerCase()}`}
              onClick={() => setView(item.id)}
            >
              <span className="nav-icon">{item.icon}</span><span>{item.label}</span><small>P4</small>
            </button>
          ))}
          <div className="nav-divider" />
          <div className="nav-section-label">P5+ · قريباً</div>
          <div className="nav-item soon-item" aria-disabled="true">
            <span className="nav-icon">◌</span><span>قنوات إضافية ومساعد التحليلات</span><small className="soon">قريباً</small>
          </div>
        </nav>
        <button className="theme-toggle" onClick={() => setDark((value) => !value)}>
          <span>{dark ? '☀' : '☾'}</span>{dark ? 'الوضع الفاتح' : 'الوضع الداكن'}
        </button>
      </aside>

      <main className="main">
        <header className="topbar">
          <div><span className="eyebrow">{navItems.find((item) => item.id === view)?.priority} · مساحة العمل</span><h1>{activeTitle}</h1></div>
          <div className="topbar-right">
            {previewMode && <span className="preview-badge">وضع عرض تجريبي محلي</span>}
            <span className="org-chip"><i /> {previewMode ? 'متجر Command التجريبي' : workspace.organizationName ?? 'مساحة العمل'}</span>
          </div>
        </header>

        {view === 'overview' && <P3Overview key={`${workspace.status}-${workspace.organizationId ?? 'no-org'}`} workspace={workspace} />}
        {view === 'brain' && <CommandBrainView
          blueprint={blueprint}
          facts={businessFacts}
          notice={brainNotice}
          onEdit={handleBrainEdit}
          onFactsChange={setBusinessFacts}
          onGenerate={handleBlueprintGeneration}
        />}
        {view === 'brain' && <KnowledgeCard workspace={workspace} />}
        {view === 'memory' && <MemoryLearningView key={`${workspace.status}-${workspace.organizationId ?? 'no-org'}`} workspace={workspace} />}
        <Suspense fallback={<p className="p3-muted" role="status">جارٍ تحميل الشاشة…</p>}>
        {view === 'flowchart' && <FlowchartStudioView key={`flow-${workspace.status}-${workspace.organizationId ?? 'no-org'}`} workspace={workspace} />}
        {view === 'integrations' && <IntegrationsWatchdogView key={`int-${workspace.status}-${workspace.organizationId ?? 'no-org'}`} workspace={workspace} />}
        {view === 'commerce' && <CommerceView key={`com-${workspace.status}-${workspace.organizationId ?? 'no-org'}`} workspace={workspace} />}
        {view === 'broadcasts' && <BroadcastsAbView key={`bro-${workspace.status}-${workspace.organizationId ?? 'no-org'}`} workspace={workspace} />}
        </Suspense>
        {view === 'timeMachine' && <TimeMachineView key={`${workspace.status}-${workspace.organizationId ?? 'no-org'}`} blueprint={blueprint} readiness={readiness} workspace={workspace} />}
        {view === 'sandbox' && <SandboxLab running={sandboxRunning} steps={sandboxSteps} readiness={readiness} personas={personaResults} error={sandboxError} onRun={() => void startSandbox()} />}
        {view === 'crm' && <CRMWorkspace key={`${workspace.status}-${workspace.organizationId ?? 'no-org'}`} records={records} activities={events} stages={stageLabels} fields={blueprint.crm.fields} onMove={moveRecord} onOpen={setActiveRecord} onAdd={() => setAddingRecord(true)} workspace={workspace} loadNotice={crmNotice} onMerged={async () => {
          if (workspace.status === 'ready' && workspace.client && workspace.organizationId) {
            try {
              setRecords(await loadPersistedCRMRecords(workspace.client, workspace.organizationId))
              setCrmNotice('')
            } catch (error) {
              setCrmNotice(error instanceof Error ? error.message : 'تم الدمج لكن تعذر تحديث العرض.')
            }
          }
        }} />}
        {view === 'simulator' && <OmnichannelSimulator records={records} stages={stageLabels} fields={blueprint.crm.fields} onSend={sendSimulatorMessage} respond={(text) => respondWithGuardrails(blueprint, text)} />}
        {view === 'members' && <Members />}
        {view === 'vault' && <Vault />}
        {view === 'audit' && <Audit />}
        {view === 'router' && <RouterView />}
        {view === 'inbox' && <UnifiedInboxView demo={previewMode} workspace={workspace} />}
        {view === 'agents' && <AgentAutomationView demo={previewMode} workspace={workspace} />}
        {view === 'billing' && <BillingView demo={previewMode} workspace={workspace} />}
      </main>
      <RecordDrawer key={activeRecord?.id ?? 'record-drawer'} record={activeRecord} events={events} stages={stageLabels} fields={blueprint.crm.fields} onClose={() => setActiveRecord(null)} onAddNote={addNote} onSave={(recordId, title, data) => {
        setRecords((current) => current.map((record) => record.id === recordId ? { ...record, title, data } : record))
        addEvent({ recordId, actor: 'system', type: 'تحديث سجل', content: 'تم تحديث بيانات السجل.', channel: activeRecord?.channel ?? 'manual' })
      }} onSaveBooking={saveBooking} />
      {addingRecord && <NewRecordDialog fields={blueprint.crm.fields} onClose={() => setAddingRecord(false)} onSave={addRecord} />}
      <span className="sr-only" aria-live="polite">نبرة الوكيل الحالية: {blueprint.pillars.voice.tone}، الحد الأعلى للخصم: {blueprint.policy.maxDiscountPct}٪</span>
    </div>
  )
}

function NewRecordDialog({ fields, onClose, onSave }: {
  fields: Array<{ key: string; labelAr: string }>
  onClose: () => void
  onSave: (name: string, title: string, channel: Channel | 'manual', data: Record<string, unknown>) => void
}) {
  const [name, setName] = useState('')
  const [title, setTitle] = useState('')
  const [channel, setChannel] = useState<Channel | 'manual'>('manual')
  const [data, setData] = useState<Record<string, string>>({})
  return (
    <div className="drawer-backdrop" onClick={onClose}>
      <section className="new-record-dialog card" onClick={(event) => event.stopPropagation()}>
        <button className="drawer-close" onClick={onClose}>×</button>
        <span className="eyebrow">CRM · سجل جديد</span><h2>إضافة سجل للعميل</h2>
        <form onSubmit={(event) => { event.preventDefault(); if (name.trim() && title.trim()) onSave(name.trim(), title.trim(), channel, data) }}>
          <label>اسم العميل<input required value={name} onChange={(event) => setName(event.target.value)} /></label>
          <label>عنوان الفرصة<input required value={title} onChange={(event) => setTitle(event.target.value)} /></label>
          {fields.map((field) => <label key={field.key}>{field.labelAr}<input value={data[field.key] ?? ''} onChange={(event) => setData((current) => ({ ...current, [field.key]: event.target.value }))} /></label>)}
          <label>القناة<select value={channel} onChange={(event) => setChannel(event.target.value as Channel | 'manual')}><option value="manual">يدوي</option><option value="whatsapp">WhatsApp تجريبي</option><option value="instagram">Instagram تجريبي</option><option value="web">موقع تجريبي</option></select></label>
          <button className="primary">حفظ السجل</button>
        </form>
      </section>
    </div>
  )
}

function Members() {
  const members = [['أحمد المالكي', 'owner', 'مالك'], ['سارة عبدالله', 'manager', 'مديرة'], ['يوسف حسن', 'agent', 'وكيل'], ['منى علي', 'viewer', 'مشاهدة']]
  return <section className="card table-card"><div className="card-heading"><h2>أعضاء المنظمة</h2><button className="primary">إضافة عضو</button></div><div className="table"><div className="table-head"><span>الاسم</span><span>الدور</span><span>الحالة</span></div>{members.map(([name, role, label]) => <div className="table-row" key={name}><span className="member-name"><i>{name.slice(0, 1)}</i>{name}</span><span className={`role ${role}`}>{role}</span><span>{label}</span></div>)}</div></section>
}

function Vault() {
  const secrets = [['OpenAI', 'production', 'sk-a••••9f2c'], ['Anthropic', 'automation', 'sk-a••••1a88']]
  return <section className="card table-card"><div className="card-heading"><h2>المفاتيح المشفرة</h2><span className="encrypted">AES-256-GCM</span></div>{secrets.map(([provider, label, preview]) => <div className="secret-row" key={provider}><div className="secret-icon">◇</div><div><strong>{provider}</strong><span>{label}</span></div><code>{preview}</code><span className="secure">محمية</span></div>)}<p className="warning">لا تظهر القيم الأصلية أو نصوص التشفير في هذه الواجهة.</p></section>
}

function Audit() {
  const logs = [['user', 'member.upserted', 'منذ ٢ دقائق'], ['ai_agent', 'usage.warning', 'منذ ١٢ دقيقة'], ['system', 'organization.created', 'منذ ساعة']]
  return <section className="card table-card"><div className="card-heading"><h2>الأحداث</h2><select aria-label="تصفية نوع الفاعل" defaultValue="all"><option value="all">كل الفاعلين</option><option value="user">مستخدم</option><option value="ai_agent">وكيل ذكي</option><option value="system">نظام</option></select></div>{logs.map(([actor, action, time]) => <div className="audit-row" key={action}><span className={`actor ${actor}`}>{actor}</span><strong>{action}</strong><span>{time}</span><span className="immutable">غير قابل للتعديل</span></div>)}</section>
}

function RouterView() {
  return <div className="content-grid"><section className="card router-card"><h2>توزيع المستوى</h2>{[['Fast', 'greeting · FAQ · intent', 'gpt-4o-mini'], ['Balanced', 'sales reply · support · summary', 'gpt-4o'], ['Reasoning', 'debug · architecture · security', 'o3-mini']].map(([tier, tasks, model]) => <div className="tier-row" key={tier}><div><strong>{tier}</strong><span>{tasks}</span></div><code>{model}</code></div>)}</section><section className="card meter-card"><h2>استهلاك الشهر التجريبي</h2><div className="meter"><span /></div><div className="meter-meta"><strong>62,400</strong><span>من 100,000 رمز</span></div><p>62% — الميزانية $31.20 من $50</p></section></div>
}

export default App
