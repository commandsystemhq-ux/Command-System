import { useState, type CSSProperties, type FormEvent } from 'react'
import {
  ARABIC_DIALECT_OPTIONS,
  extractBusinessFacts,
  getMissingBusinessPillars,
  getNextBusinessQuestion,
  mockTranscriptionAdapter,
  type BusinessFacts,
  type TranscriptionAdapter,
} from '../lib/brain/architect'
import type { ArabicDialect, SystemBlueprint } from '../lib/brain/systemBlueprint'
import type { GuardrailReply } from '../lib/sandbox/stressTester'

export type Channel = 'whatsapp' | 'instagram' | 'web'
export type CRMStage = string
export type CRMRecord = {
  id: string
  title: string
  contactName: string
  phone: string
  stage: CRMStage
  channel: Channel | 'manual'
  scheduledAt?: string
  value: string
  data?: Record<string, unknown>
}
export type TimelineEvent = {
  id: string
  recordId: string
  actor: 'customer' | 'agent' | 'system'
  type: string
  content: string
  channel: Channel | 'manual'
  time: string
}

export const CRM_STAGES: Array<{ key: CRMStage; label: string }> = [
  { key: 'new', label: 'جديد' },
  { key: 'qualified', label: 'مهتم' },
  { key: 'booked', label: 'موعد محجوز' },
  { key: 'won', label: 'مكتمل' },
]

export const MANDATORY_PILLARS = [
  { key: 'working_hours', label: 'مواعيد العمل' },
  { key: 'refund_policy', label: 'سياسة الاسترجاع' },
  { key: 'branches', label: 'الفروع والتغطية' },
  { key: 'payment_methods', label: 'طرق الدفع' },
  { key: 'min_order', label: 'الحد الأدنى' },
  { key: 'discount_policy', label: 'حدود الخصم' },
] as const

export function CommandBrainView({
  blueprint,
  facts,
  notice,
  onEdit,
  onFactsChange,
  onGenerate,
}: {
  blueprint: SystemBlueprint
  facts: Partial<BusinessFacts>
  notice: string
  onEdit: (text: string) => string
  onFactsChange: (facts: Partial<BusinessFacts>) => void
  onGenerate: (industry: string) => Promise<void>
}) {
  const [message, setMessage] = useState('')
  const [messages, setMessages] = useState<Array<{ role: 'user' | 'assistant'; text: string }>>([
    { role: 'assistant', text: 'أهلًا! سأجمع فقط المعلومات الناقصة قبل بناء النظام.' },
  ])
  const [industry, setIndustry] = useState(blueprint.pillars.business.industry)
  const [generating, setGenerating] = useState(false)
  const missing = getMissingBusinessPillars(facts)

  const send = (text: string) => {
    const clean = text.trim()
    if (!clean) return
    const nextFacts = extractBusinessFacts(clean, facts)
    onFactsChange(nextFacts)
    const recordedFact = Object.keys(nextFacts).length > Object.keys(facts).length
    setMessages((items) => [...items, { role: 'user', text: clean }])
    const isEdit = /(?:أضف|اضف|احذف|أزل|ازل|غيّر|غير|أعد تسمية|اعد تسمية|رتّب|رتب|اجعل النبرة|حد الخصم|سياسة الاسترجاع:|مواعيد العمل:)/iu.test(clean)
    const question = getNextBusinessQuestion(nextFacts)
    const editResult = isEdit ? onEdit(clean) : ''
    const responseText = editResult || (question
      ? `${recordedFact ? 'سجّلت التفاصيل المتاحة. ' : ''}${question.question}`
      : 'اكتملت المعلومات الأساسية. يمكنك توليد المخطط أو تعديل حقوله ومراحله.')
    setMessages((items) => [...items, {
      role: 'assistant',
      text: responseText,
    }])
    setMessage('')
  }

  return (
    <div className="p1-grid brain-grid">
      <section className="card brain-chat">
        <div className="p1-card-heading">
          <div><span className="eyebrow">COMMAND BRAIN V1</span><h2>المهندس الذكي</h2></div>
          <span className="live-tag"><i /> مساعد محلي تجريبي</span>
        </div>
        <label className="industry-select">نوع النشاط
          <select value={industry} onChange={(event) => setIndustry(event.target.value)}>
            <option>متجر إلكتروني</option><option>عيادة</option><option>عقارات</option>
            <option>دورات تعليمية</option><option>دعم فني</option>
          </select>
        </label>
        <label className="industry-select">اللهجة
          <select
            value={blueprint.dialect}
            onChange={(event) => {
              const selected = event.target.value
              onEdit(JSON.stringify({ op: 'set', field: 'dialect', value: selected }))
            }}
          >
            {ARABIC_DIALECT_OPTIONS.map((dialect) => <option key={dialect.value} value={dialect.value}>{dialect.label}</option>)}
          </select>
        </label>
        <div className="brain-messages" aria-live="polite">
          {messages.map((item, index) => (
            <div className={`brain-message ${item.role}`} key={`${index}-${item.role}`}>
              <span>{item.role === 'assistant' ? 'المهندس' : 'أنت'}</span>{item.text}
            </div>
          ))}
        </div>
        <VoiceRecorder
          dialect={blueprint.dialect}
          transcriptionAdapter={mockTranscriptionAdapter}
          onTranscript={(text) => setMessage((current) => current ? `${current} ${text}` : text)}
        />
        <form className="brain-composer" onSubmit={(event) => { event.preventDefault(); send(message) }}>
          <input value={message} onChange={(event) => setMessage(event.target.value)} placeholder="اكتب تفاصيل نشاطك أو أمر تعديل..." />
          <button className="primary" type="submit">إرسال</button>
        </form>
      </section>
      <section className="card brain-blueprint">
        <div className="p1-card-heading"><div><span className="eyebrow">SYSTEM BLUEPRINT</span><h2>مخطط النظام</h2></div><span className="draft-tag">مسودة v1</span></div>
        <div className="blueprint-summary">
          <div><span>النشاط</span><strong>{blueprint.pillars.business.industry}</strong></div>
          <div><span>الوكيل</span><strong>{blueprint.crm.entityLabelAr}</strong></div>
          <div><span>المراحل</span><strong>{blueprint.crm.stages.map((stage) => stage.labelAr).join(' ← ')}</strong></div>
        </div>
        <h3>جاهزية المعلومات <b>{Math.round(((6 - missing.length) / 6) * 100)}%</b></h3>
        <div className="pillar-progress">
          {MANDATORY_PILLARS.map((pillar) => (
            <div className="pillar" key={pillar.key}>
              <i className={facts[pillar.key] ? 'done' : ''}>{facts[pillar.key] ? '✓' : '·'}</i>
              <span>{pillar.label}</span><small>{facts[pillar.key] ? 'مكتمل' : 'مطلوب'}</small>
            </div>
          ))}
        </div>
        <div className="policy-preview"><strong>حواجز السياسة</strong><span>خصم أقصى {blueprint.policy.maxDiscountPct}% · {blueprint.policy.prohibitedPromises[0]}</span></div>
        {notice && <p className="brain-notice" role="status">{notice}</p>}
        {missing.length > 0 && <p className="brain-notice">أكمل المعلومات الستة قبل إنشاء المخطط · المتبقي {missing.length}</p>}
        <button className="secondary-button" onClick={() => {
          setGenerating(true)
          void onGenerate(industry).finally(() => setGenerating(false))
        }} disabled={generating || missing.length > 0}>{generating ? 'يُنشئ المخطط…' : missing.length ? `أكمل البيانات (${missing.length})` : 'توليد المخطط المبدئي'}</button>
      </section>
      <section className="card chat-editor">
        <div><span className="eyebrow">CHAT-TO-EVERYTHING</span><h2>عدّل نظامك بالمحادثة</h2></div>
        <p>جرّب: «غيّر نبرة الرد إلى ودودة» أو «أضف مرحلة متابعة» أو «حد الخصم 15٪»</p>
        <div className="quick-prompts">
          {['أضف مرحلة متابعة', 'اجعل النبرة ودودة', 'حد الخصم 15٪'].map((prompt) => (
            <button key={prompt} onClick={() => {
              const result = onEdit(prompt)
              setMessages((items) => [...items, { role: 'user', text: prompt }, { role: 'assistant', text: result }])
            }}>{prompt}</button>
          ))}
        </div>
      </section>
    </div>
  )
}

type SpeechResultEvent = Event & { results: ArrayLike<ArrayLike<{ transcript: string }>> }
type SpeechRecognitionLike = {
  lang: string
  continuous: boolean
  interimResults: boolean
  onresult: ((event: SpeechResultEvent) => void) | null
  onerror: (() => void) | null
  start: () => void
  stop: () => void
}
type SpeechRecognitionConstructor = new () => SpeechRecognitionLike

export function VoiceRecorder({
  onTranscript,
  dialect,
  transcriptionAdapter,
}: {
  onTranscript: (text: string) => void
  dialect: ArabicDialect
  transcriptionAdapter: TranscriptionAdapter
}) {
  const [recording, setRecording] = useState(false)
  const [status, setStatus] = useState('الصوت اختياري — يدعم المتصفح أو الإدخال اليدوي')
  const [manual, setManual] = useState('')
  const [recorder, setRecorder] = useState<MediaRecorder | null>(null)
  const [recognition, setRecognition] = useState<SpeechRecognitionLike | null>(null)

  const start = async () => {
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      setStatus('التسجيل غير مدعوم هنا؛ استخدم النص أو التفريغ اليدوي.')
      return
    }
    let stream: MediaStream | undefined
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      const mediaRecorder = new MediaRecorder(stream)
      const audioParts: BlobPart[] = []
      mediaRecorder.addEventListener('dataavailable', (event) => {
        if (event.data.size > 0) audioParts.push(event.data)
      })
      const browser = window as Window & {
        SpeechRecognition?: SpeechRecognitionConstructor
        webkitSpeechRecognition?: SpeechRecognitionConstructor
      }
      const Recognition = browser.SpeechRecognition ?? browser.webkitSpeechRecognition
      mediaRecorder.addEventListener('stop', () => {
        stream?.getTracks().forEach((track) => track.stop())
        if (!Recognition && audioParts.length > 0) {
          void transcriptionAdapter.transcribe(new Blob(audioParts, { type: mediaRecorder.mimeType }), {
            locale: 'ar',
            dialect,
          }).then((transcript) => {
            if (transcript) {
              setManual(transcript)
              setStatus('تم التفريغ — راجع النص قبل الإرسال')
            } else {
              setStatus('لا يوجد تفريغ تلقائي؛ حرّر النص يدويًا قبل الإرسال.')
            }
          }).catch(() => {
            setStatus('تعذّر التفريغ — حرّر النص يدويًا قبل الإرسال.')
          })
        }
      })
      mediaRecorder.start()
      setRecorder(mediaRecorder)
      if (Recognition) {
        const speech = new Recognition()
        speech.lang = ({
          saudi_najdi: 'ar-SA',
          saudi_hijazi: 'ar-SA',
          emirati: 'ar-AE',
          kuwaiti: 'ar-KW',
          egyptian: 'ar-EG',
          levantine: 'ar-LB',
          msa: 'ar-SA',
        } satisfies Record<ArabicDialect, string>)[dialect]
        speech.continuous = true
        speech.interimResults = true
        speech.onresult = (event) => {
          const finalText = Array.from(event.results).map((result) => result[0]?.transcript ?? '').join(' ')
          setManual(finalText)
        }
        speech.onerror = () => setStatus('تعذّر التفريغ التلقائي — يمكنك تحرير النص يدويًا.')
        speech.start()
        setRecognition(speech)
        setStatus('يسجّل الآن · التفريغ العربي مباشر إذا كان مدعومًا')
      } else {
        setStatus('يسجّل الصوت · التفريغ الخادمي أو التحرير اليدوي متاح')
      }
      setRecording(true)
    } catch (error) {
      stream?.getTracks().forEach((track) => track.stop())
      setStatus(error instanceof Error && error.name === 'NotAllowedError'
        ? 'لم يُسمح بالميكروفون؛ يمكنك إدخال النص يدويًا.'
        : 'تعذّر تشغيل التسجيل؛ يمكنك إدخال النص يدويًا.')
    }
  }

  const stop = () => {
    recorder?.stop()
    recognition?.stop()
    setRecorder(null)
    setRecognition(null)
    setRecording(false)
    setStatus('انتهى التسجيل — راجع النص وأرسله عند الجاهزية')
  }

  return (
    <div className="voice-box">
      <button className={recording ? 'record-button recording' : 'record-button'} onClick={() => recording ? stop() : void start()}>
        <span>{recording ? '■' : '●'}</span>{recording ? 'إيقاف التسجيل' : 'ملاحظة صوتية'}
      </button>
      <span>{status}</span>
      <input value={manual} onChange={(event) => setManual(event.target.value)} placeholder="التفريغ العربي / تحرير يدوي..." />
      {manual && <button className="text-button" onClick={() => { onTranscript(manual); setManual('') }}>إضافة للنص</button>}
    </div>
  )
}

export function SandboxLab({
  running,
  steps,
  readiness,
  personas,
  error,
  onRun,
}: {
  running: boolean
  steps: Array<{ title: string; detail: string; state: 'done' | 'active' | 'pending' }>
  readiness: number
  personas: Array<{
    persona: string
    label: string
    passed: boolean
    score: number
    transcript: Array<{ role: string; content: string }>
    findings: string[]
    remediation: string | null
  }>
  error: string
  onRun: () => void
}) {
  return (
    <div className="p1-grid lab-grid">
      <section className="card lab-hero">
        <div className="p1-card-heading">
          <div><span className="eyebrow">ISOLATED VALIDATION</span><h2>مختبر الساندبوكس</h2></div>
          <span className="sim-mode"><i /> وضع محاكاة محلي</span>
        </div>
        <p>فحص المخطط والسياسات وتجربة الحالات داخل محاكاة محلية آمنة. لا يتم تشغيل كود العميل.</p>
        <button className="primary run-button" disabled={running} onClick={onRun}>{running ? 'الفحص قيد التشغيل…' : 'تشغيل فحص الجاهزية'}</button>
        {error && <span className="lab-error" role="alert">{error}</span>}
      </section>
      <section className="card readiness-gauge">
        <span className="eyebrow">READINESS SCORE</span>
        <div className="gauge" style={{ '--score': `${readiness}%` } as CSSProperties}><div><strong>{readiness}</strong><small>/ 100</small></div></div>
        <span>{readiness >= 80 ? 'جاهز للمراجعة' : 'بحاجة إلى تحسين'}</span>
      </section>
      <section className="card glass-timeline">
        <div className="p1-card-heading"><div><span className="eyebrow">GLASS-BOX VIEWER</span><h2>خطوات التنفيذ</h2></div><span className="live-tag"><i /> مباشر</span></div>
        <div className="lab-steps">
          {steps.map((step, index) => (
            <div className={`lab-step ${step.state}`} key={`${step.title}-${index}`}>
              <i>{step.state === 'done' ? '✓' : step.state === 'active' ? '◌' : String(index + 1).padStart(2, '0')}</i>
              <div><strong>{step.title}</strong><span>{step.detail}</span></div>
              <small>{step.state === 'done' ? 'اكتمل' : step.state === 'active' ? 'يعمل' : 'بانتظار'}</small>
            </div>
          ))}
        </div>
      </section>
      <section className="card persona-grid">
        <div className="p1-card-heading"><div><span className="eyebrow">ADVERSARIAL SIMULATION</span><h2>اختبار الشخصيات الافتراضية</h2></div></div>
        {personas.map((item) => (
          <details className="persona-result" key={item.persona}>
            <summary className="persona-row">
              <i className={item.passed ? 'persona-ok' : ''}>{item.passed ? '✓' : '!'}</i>
              <strong>{item.label}</strong><span>{item.passed ? `${item.score}/100 · اجتاز` : `${item.score}/100 · فشل`}</span>
            </summary>
            <div className="persona-transcript">
              {item.transcript.map((turn, index) => <p key={`${item.persona}-${index}`}><b>{turn.role === 'customer' ? 'العميل' : 'الوكيل'}:</b> {turn.content}</p>)}
              {item.findings.map((finding) => <p className="lab-error" key={finding}>{finding}</p>)}
              {item.remediation && <p className="remediation">الإصلاح المقترح: {item.remediation}</p>}
            </div>
          </details>
        ))}
      </section>
    </div>
  )
}

export function CRMWorkspace({
  records,
  activities,
  stages,
  fields,
  onMove,
  onOpen,
  onAdd,
}: {
  records: CRMRecord[]
  activities: TimelineEvent[]
  stages: Array<{ key: CRMStage; label: string }>
  fields: Array<{ key: string; labelAr: string }>
  onMove: (recordId: string, stage: CRMStage) => void
  onOpen: (record: CRMRecord) => void
  onAdd: () => void
}) {
  const [mode, setMode] = useState<'grid' | 'kanban' | 'calendar'>('kanban')
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState('all')
  const [sortMode, setSortMode] = useState<'recent' | 'name'>('recent')
  const [dragged, setDragged] = useState<string | null>(null)
  const filtered = records.filter((record) =>
    `${record.title} ${record.contactName} ${record.phone}`.toLowerCase().includes(query.toLowerCase())
    && (filter === 'all' || record.channel === filter),
  )
  const visible = sortMode === 'name'
    ? [...filtered].sort((left, right) => left.contactName.localeCompare(right.contactName, 'ar'))
    : [...filtered].reverse()
  const date = new Date()
  const firstDay = new Date(date.getFullYear(), date.getMonth(), 1).getDay()
  const days = new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate()
  const monthLabel = new Intl.DateTimeFormat('ar', { month: 'long', year: 'numeric' }).format(date)

  return (
    <section className="card crm-workspace">
      <div className="crm-toolbar">
        <div><span className="eyebrow">DYNAMIC CRM V1</span><h2>العملاء والفرص</h2></div>
        <button className="primary" onClick={onAdd}>+ سجل جديد</button>
      </div>
      <div className="crm-controls">
        <div className="view-switch">
          {([['grid', 'جدول ذكي'], ['kanban', 'كانبان'], ['calendar', 'التقويم']] as const).map(([key, label]) => (
            <button className={mode === key ? 'selected' : ''} key={key} onClick={() => setMode(key)}>{label}</button>
          ))}
        </div>
        <input aria-label="بحث في العملاء" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="ابحث عن عميل أو سجل..." />
        <select aria-label="تصفية القناة" value={filter} onChange={(event) => setFilter(event.target.value)}>
          <option value="all">كل القنوات</option><option value="whatsapp">WhatsApp</option>
          <option value="instagram">Instagram</option><option value="web">Web</option><option value="manual">يدوي</option>
        </select>
        <select aria-label="ترتيب السجلات" value={sortMode} onChange={(event) => setSortMode(event.target.value as 'recent' | 'name')}>
          <option value="recent">الأحدث</option><option value="name">حسب الاسم</option>
        </select>
      </div>

      {mode === 'grid' && (
        <div className="crm-table">
          <div className="crm-table-head" style={{ gridTemplateColumns: `minmax(170px, 1.6fr) repeat(${fields.length}, minmax(90px, 1fr)) repeat(3, minmax(75px, .8fr))` }}>
            <span>العميل / الفرصة</span>
            {fields.map((field) => <span key={field.key}>{field.labelAr}</span>)}
            <span>الحالة</span><span>القناة</span><span>القيمة</span>
          </div>
          {visible.map((record) => (
            <button className="crm-table-row" key={record.id} onClick={() => onOpen(record)} style={{ gridTemplateColumns: `minmax(170px, 1.6fr) repeat(${fields.length}, minmax(90px, 1fr)) repeat(3, minmax(75px, .8fr))` }}>
              <span><strong>{record.title}</strong><small>{record.contactName} · {record.phone}</small></span>
              {fields.map((field) => <span key={field.key}>{String(record.data?.[field.key] ?? '—')}</span>)}
              <span className={`stage-pill ${record.stage}`}>{stages.find((stage) => stage.key === record.stage)?.label ?? record.stage}</span>
              <span>{record.channel}</span><span>{record.value}</span>
            </button>
          ))}
        </div>
      )}

      {mode === 'kanban' && (
        <div className="kanban-board">
          {stages.map((stage) => (
            <div
              className="kanban-column"
              key={stage.key}
              onDragOver={(event) => event.preventDefault()}
              onDrop={() => { if (dragged) onMove(dragged, stage.key); setDragged(null) }}
            >
              <div className="kanban-heading"><span><i className={`stage-dot ${stage.key}`} />{stage.label}</span><small>{visible.filter((record) => record.stage === stage.key).length}</small></div>
              {visible.filter((record) => record.stage === stage.key).map((record) => (
                <article className="deal-card" draggable key={record.id} onDragStart={() => setDragged(record.id)} onClick={() => onOpen(record)}>
                  <small>{record.channel}</small><strong>{record.title}</strong><span>{record.contactName}</span>
                  <footer><span>{record.value}</span><span>{record.scheduledAt ? '◷ موعد' : '◉ متابعة'}</span></footer>
                </article>
              ))}
            </div>
          ))}
        </div>
      )}

      {mode === 'calendar' && (
        <div className="calendar-wrap">
          <div className="calendar-title"><strong>{monthLabel}</strong><span>مواعيد وحجوزات المتابعة</span></div>
          <div className="calendar-grid">
            {['أحد', 'إثنين', 'ثلاثاء', 'أربعاء', 'خميس', 'جمعة', 'سبت'].map((day) => <strong className="calendar-day-label" key={day}>{day}</strong>)}
            {Array.from({ length: firstDay }, (_, index) => <div className="calendar-cell empty" key={`empty-${index}`} />)}
            {Array.from({ length: days }, (_, index) => {
              const day = index + 1
              const datedRecords = visible.filter((record) => record.scheduledAt && new Date(record.scheduledAt).getDate() === day)
              return <div className={day === date.getDate() ? 'calendar-cell today' : 'calendar-cell'} key={day}>
                <span>{day}</span>{datedRecords.map((record) => <button key={record.id} onClick={() => onOpen(record)}>{record.contactName}</button>)}
              </div>
            })}
          </div>
        </div>
      )}

      <div className="timeline-preview">
        <div className="p1-card-heading"><div><span className="eyebrow">TIMELINE 360°</span><h3>آخر التفاعلات</h3></div><span>{activities.length} أحداث</span></div>
        {activities.slice(-3).reverse().map((activity) => (
          <button className="timeline-item" key={activity.id} onClick={() => {
            const record = records.find((item) => item.id === activity.recordId)
            if (record) onOpen(record)
          }}>
            <i className={`timeline-dot ${activity.actor}`} /><strong>{activity.content}</strong><span>{activity.channel} · {activity.time}</span>
          </button>
        ))}
      </div>
    </section>
  )
}

export function RecordDrawer({
  record,
  events,
  stages,
  fields,
  onClose,
  onAddNote,
  onSave,
  onSaveBooking,
}: {
  record: CRMRecord | null
  events: TimelineEvent[]
  stages: Array<{ key: CRMStage; label: string }>
  fields: Array<{ key: string; labelAr: string }>
  onClose: () => void
  onAddNote: (recordId: string, text: string) => void
  onSave: (recordId: string, title: string, data: Record<string, unknown>) => void
  onSaveBooking: (recordId: string, scheduledAt: string) => void
}) {
  const [note, setNote] = useState('')
  const [title, setTitle] = useState(record?.title ?? '')
  const [scheduledAt, setScheduledAt] = useState(record?.scheduledAt?.slice(0, 16) ?? '')
  const [data, setData] = useState<Record<string, string>>(() => Object.fromEntries(
    fields.map((field) => [field.key, String(record?.data?.[field.key] ?? '')]),
  ))
  if (!record) return null
  return (
    <div className="drawer-backdrop" onClick={onClose}>
      <aside className="record-drawer" onClick={(event) => event.stopPropagation()}>
        <button className="drawer-close" onClick={onClose}>×</button>
        <span className="eyebrow">ملف العميل 360°</span>
        <h2>{record.contactName}</h2><p>{record.phone}</p>
        <div className="drawer-profile"><span>الفرصة</span><strong>{record.title}</strong><span>القناة</span><strong>{record.channel}</strong><span>المرحلة</span><strong>{stages.find((stage) => stage.key === record.stage)?.label ?? record.stage}</strong></div>
        <form className="drawer-edit-form" onSubmit={(event) => {
          event.preventDefault()
          onSave(record.id, title.trim(), data)
        }}>
          <label>عنوان السجل<input value={title} onChange={(event) => setTitle(event.target.value)} /></label>
          {fields.map((field) => <label key={field.key}>{field.labelAr}<input value={data[field.key] ?? ''} onChange={(event) => setData((current) => ({ ...current, [field.key]: event.target.value }))} /></label>)}
          <button className="secondary-button">حفظ تعديلات السجل</button>
        </form>
        <h3>التسلسل الزمني</h3>
        <div className="drawer-events">
          {events.filter((event) => event.recordId === record.id).map((event) => (
            <div className="drawer-event" key={event.id}><i className={`timeline-dot ${event.actor}`} /><strong>{event.content}</strong><span>{event.type} · {event.time}</span></div>
          ))}
          {!events.some((event) => event.recordId === record.id) && <p>لا توجد أحداث بعد.</p>}
        </div>
        <form className="note-composer" onSubmit={(event) => { event.preventDefault(); if (note.trim()) onAddNote(record.id, note.trim()); setNote('') }}>
          <input value={note} onChange={(event) => setNote(event.target.value)} placeholder="أضف ملاحظة أو تحديث..." />
          <button className="primary">إضافة</button>
        </form>
        <form className="booking-composer" onSubmit={(event) => {
          event.preventDefault()
          if (scheduledAt) onSaveBooking(record.id, scheduledAt)
        }}>
          <label>موعد أو متابعة<input type="datetime-local" value={scheduledAt} onChange={(event) => setScheduledAt(event.target.value)} /></label>
          <button className="secondary-button">حفظ الموعد</button>
        </form>
      </aside>
    </div>
  )
}

export function OmnichannelSimulator({
  records,
  stages,
  fields,
  onSend,
  respond,
}: {
  records: CRMRecord[]
  stages: Array<{ key: CRMStage; label: string }>
  fields: Array<{ key: string; labelAr: string }>
  onSend: (channel: Channel, text: string, response: string) => void
  respond: (text: string) => GuardrailReply
}) {
  const [channel, setChannel] = useState<Channel>('whatsapp')
  const [text, setText] = useState('')
  const [messages, setMessages] = useState<Record<Channel, Array<{ sender: string; text: string }>>>({
    whatsapp: [{ sender: 'customer', text: 'مرحبًا، هل عندكم موعد اليوم؟' }, { sender: 'agent', text: 'أهلًا بك! يسعدني مساعدتك في معرفة المواعيد المتاحة.' }],
    instagram: [{ sender: 'customer', text: 'وصلني المنتج، كيف أطلب استبدال؟' }],
    web: [{ sender: 'customer', text: 'هل يوجد توصيل للرياض؟' }],
  })
  const send = (event: FormEvent) => {
    event.preventDefault()
    const clean = text.trim()
    if (!clean) return
    setMessages((current) => ({ ...current, [channel]: [...current[channel], { sender: 'customer', text: clean }] }))
    const reply = respond(clean)
    onSend(channel, clean, reply.text)
    setMessages((current) => ({ ...current, [channel]: [...current[channel], { sender: 'agent', text: reply.text }] }))
    setText('')
  }
  const channelLabel: Record<Channel, string> = { whatsapp: 'WhatsApp', instagram: 'Instagram DM', web: 'Web Chat' }
  const snapshotFields = fields.slice(0, 2)
  return (
    <div className="simulator-layout">
      <section className="card simulator-chat">
        <div className="p1-card-heading"><div><span className="eyebrow">OMNICHANNEL LIVE SIMULATOR</span><h2>المحاكي الشامل</h2></div><span className="sim-mode"><i /> محاكاة محلية</span></div>
        <div className="channel-tabs">
          {(['whatsapp', 'instagram', 'web'] as const).map((item) => <button className={channel === item ? `active ${item}` : ''} key={item} onClick={() => setChannel(item)}>{channelLabel[item]}</button>)}
        </div>
        <div className={`phone-frame ${channel}`}>
          <header><span className="channel-avatar">{channel === 'whatsapp' ? 'W' : channel === 'instagram' ? '◎' : '⌂'}</span><div><strong>{channelLabel[channel]}</strong><small>عميل تجريبي · نشط الآن</small></div><span className="live-tag"><i /> مباشر</span></header>
          <div className="sim-messages">{messages[channel].map((item, index) => <div className={`sim-message ${item.sender}`} key={`${channel}-${index}`}>{item.text}<small>{item.sender === 'agent' ? 'Command System · الآن' : 'العميل · الآن'}</small></div>)}</div>
          <form onSubmit={send}><input value={text} onChange={(event) => setText(event.target.value)} placeholder="اكتب رسالة تجريبية..." /><button className="primary">إرسال</button></form>
        </div>
        <div className="guardrail-notice">الرد محاكاة محلية: تطبق قواعد الخصم والاسترجاع ولا تتصل بقنوات خارجية.</div>
      </section>
      <section className="card live-crm-snapshot">
        <div className="p1-card-heading"><div><span className="eyebrow">CRM LIVE SNAPSHOT</span><h2>لقطة CRM حية</h2></div><span className="record-count">{records.length} سجلات</span></div>
        {records.slice(0, 4).map((record) => <div className="snapshot-row" key={record.id}><i>{record.contactName.slice(0, 1)}</i><div><strong>{record.contactName}</strong><span>{record.title} · {record.channel}{snapshotFields.map((field) => record.data?.[field.key] ? ` · ${field.labelAr}: ${String(record.data[field.key])}` : '').join('')}</span></div><small>{stages.find((stage) => stage.key === record.stage)?.label ?? record.stage}</small></div>)}
        <div className="timeline-sync"><i>↻</i><span>تتزامن الرسائل والأنشطة في ملف العميل 360°</span></div>
      </section>
    </div>
  )
}
