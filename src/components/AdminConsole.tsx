import { lazy, Suspense, useState } from 'react'
import {
  CommandBrainView,
  CRMWorkspace,
  OmnichannelSimulator,
  RecordDrawer,
  SandboxLab,
} from './P1Views'
import { respondWithGuardrails } from '../lib/sandbox/stressTester'
import { AgentAutomationView, BillingView, UnifiedInboxView } from './P2Views'
import { KnowledgeCard, MemoryLearningView, P3Overview, TimeMachineView } from './P3Views'
import type { CommandSystem } from '../lib/app/useCommandSystem'
import { NewRecordDialog } from './NewRecordDialog'

const FlowchartStudioView = lazy(() => import('./P4StudioViews').then((module) => ({ default: module.FlowchartStudioView })))
const IntegrationsWatchdogView = lazy(() => import('./P4StudioViews').then((module) => ({ default: module.IntegrationsWatchdogView })))
const CommerceView = lazy(() => import('./P4CommerceViews').then((module) => ({ default: module.CommerceView })))
const BroadcastsAbView = lazy(() => import('./P4CommerceViews').then((module) => ({ default: module.BroadcastsAbView })))

type ViewId = 'overview' | 'brain' | 'sandbox' | 'crm' | 'simulator' | 'members' | 'vault' | 'audit' | 'router' | 'inbox' | 'agents' | 'billing' | 'memory' | 'timeMachine' | 'flowchart' | 'integrations' | 'commerce' | 'broadcasts'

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

export function AdminConsole({ system }: { system: CommandSystem }) {
  const { workspace, previewMode, records, setRecords, crmNotice, events, activeRecord, setActiveRecord, addingRecord, setAddingRecord, blueprint, businessFacts, setBusinessFacts, brainNotice, stageLabels, sandboxSteps, sandboxRunning, readiness, personaResults, sandboxError, moveRecord, handleBrainEdit, handleBlueprintGeneration, sendSimulatorMessage, addNote, saveBooking, addRecord, startSandbox, addEvent, reloadPersistedRecords } = system
  const [view, setView] = useState<ViewId>('overview')
  const [dark, setDark] = useState(true)
  const [logoFailed, setLogoFailed] = useState(false)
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
        <a className="theme-toggle" href="#/"><span>⌂</span>العودة للتطبيق</a>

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
          onGenerate={async (industry) => { await handleBlueprintGeneration(industry) }}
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
        {view === 'crm' && <CRMWorkspace key={`${workspace.status}-${workspace.organizationId ?? 'no-org'}`} records={records} activities={events} stages={stageLabels} fields={blueprint.crm.fields} onMove={moveRecord} onOpen={setActiveRecord} onAdd={() => setAddingRecord(true)} workspace={workspace} loadNotice={crmNotice} onMerged={reloadPersistedRecords} />}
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
