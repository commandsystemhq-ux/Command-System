import { useEffect, useState, type CSSProperties, type FormEvent } from 'react'
import { CalendarClock, Mic, RotateCw, Square } from 'lucide-react'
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
import { MANDATORY_PILLARS } from './p1Constants'
import { buildMergePreview, findDuplicateGroups, mergeDuplicateRecord, type DuplicateMatch } from '../lib/crm/duplicateMerger'
import { evaluateFormula } from '../lib/crm/formulas'
import { computeRollup, resolveRelatedRecords, type CRMRelationReference } from '../lib/crm/relationsAndRollups'
import type { P2Workspace } from '../lib/p2/live'
import './SimpleModeOverrides.css'

export type Channel = 'whatsapp' | 'instagram' | 'web'
const SIMPLE_CHANNEL_LABELS: Record<Channel | 'manual', string> = {
  whatsapp: 'واتساب', instagram: 'إنستغرام', web: 'الموقع', manual: 'يدوي',
}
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
  persisted?: boolean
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
        {recording ? <Square size={16} strokeWidth={1.75} aria-hidden="true" /> : <Mic size={16} strokeWidth={1.75} aria-hidden="true" />}
        <span>{recording ? 'إيقاف التسجيل' : 'ملاحظة صوتية'}</span>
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
  workspace,
  onMerged,
  loadNotice,
  simple = false,
}: {
  records: CRMRecord[]
  activities: TimelineEvent[]
  stages: Array<{ key: CRMStage; label: string }>
  fields: Array<{ key: string; labelAr: string; type?: string }>
  onMove: (recordId: string, stage: CRMStage) => void
  onOpen: (record: CRMRecord) => void
  onAdd: () => void
  workspace?: P2Workspace
  onMerged?: (primaryId: string, duplicateId: string) => void | Promise<void>
  loadNotice?: string
  simple?: boolean
}) {
  const [mode, setMode] = useState<'grid' | 'kanban' | 'calendar' | 'gallery' | 'map' | 'timeline'>('kanban')
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState('all')
  const [sortMode, setSortMode] = useState<'recent' | 'name'>('recent')
  const [dragged, setDragged] = useState<string | null>(null)
  const [formula, setFormula] = useState('SUM(1, 2)')
  const [rollupOperation, setRollupOperation] = useState<'count' | 'sum' | 'avg' | 'min' | 'max'>('count')
  const [rollupField, setRollupField] = useState('amount')
  const [relationKey, setRelationKey] = useState('related')
  const [relations, setRelations] = useState<CRMRelationReference[]>([])
  const [relationError, setRelationError] = useState('')
  const [duplicateGroup, setDuplicateGroup] = useState<DuplicateMatch | null>(null)
  const [duplicateId, setDuplicateId] = useState('')
  const [duplicateNotice, setDuplicateNotice] = useState('')
  useEffect(() => {
    const client = workspace?.client
    const organizationId = workspace?.organizationId
    if (simple || workspace?.status !== 'ready' || !client || !organizationId) {
      return
    }
    let active = true
    void (async () => {
      try {
        const { data, error } = await client
          .from('crm_relations')
          .select('organization_id, source_record_id, target_record_id, relation_key')
          .eq('organization_id', organizationId)
        if (error) throw new Error('CRM_RELATIONS_LOAD_FAILED')
        if (!active) return
        setRelations((data ?? []).map((row) => ({
          organizationId: row.organization_id,
          sourceRecordId: row.source_record_id,
          targetRecordId: row.target_record_id,
          relationKey: row.relation_key,
        })))
        setRelationError('')
      } catch (error) {
        if (active) setRelationError(error instanceof Error ? error.message : 'تعذر تحميل العلاقات.')
      }
    })()
    return () => { active = false }
  }, [simple, workspace?.status, workspace?.client, workspace?.organizationId])
  const channelName = (channel: Channel | 'manual'): string => simple ? SIMPLE_CHANNEL_LABELS[channel] : channel
  const filtered = records.filter((record) =>
    `${record.title} ${record.contactName} ${record.phone}`.toLowerCase().includes(query.toLowerCase())
    && (filter === 'all' || record.channel === filter),
  )
  const visible = sortMode === 'name'
    ? [...filtered].sort((left, right) => left.contactName.localeCompare(right.contactName, 'ar'))
    : [...filtered].reverse()
  const [date] = useState(() => new Date())
  const firstDay = new Date(date.getFullYear(), date.getMonth(), 1).getDay()
  const days = new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate()
  const monthLabel = new Intl.DateTimeFormat('ar', { month: 'long', year: 'numeric' }).format(date)
  const rollupFields = fields.filter((field) => field.type === 'number' || field.type === 'date')
  const relationKeys = Array.from(new Set(['related', ...relations.map((relation) => relation.relationKey)]))
  const duplicateCandidates = workspace?.status === 'ready'
    ? visible.filter((record) => record.persisted)
    : visible
  const organizationByRecordId = Object.fromEntries(duplicateCandidates.map((record) => [
    record.id,
    workspace?.organizationId ?? 'preview-org',
  ]))
  const duplicateGroups = findDuplicateGroups(duplicateCandidates, organizationByRecordId)
  const selectedDuplicate = duplicateGroup?.duplicates.find((record) => record.id === duplicateId)
  const mergePreview = duplicateGroup && selectedDuplicate
    ? buildMergePreview(duplicateGroup.primary, selectedDuplicate)
    : null
  const openDuplicateGroup = (group: DuplicateMatch) => {
    setDuplicateGroup(group)
    setDuplicateId(group.duplicates[0]?.id ?? '')
    setDuplicateNotice('')
  }
  const mergeSelectedDuplicate = async () => {
    if (!duplicateGroup || !selectedDuplicate) return
    if (!workspace?.client || !workspace.organizationId) {
      setDuplicateNotice('معاينة فقط: لم يتم تنفيذ دمج أو تغيير بيانات.')
      return
    }
    try {
      await mergeDuplicateRecord(workspace.client, {
        organizationId: workspace.organizationId,
        primaryRecordId: duplicateGroup.primary.id,
        duplicateRecordId: selectedDuplicate.id,
        matchReason: duplicateGroup.matchReasons.join(','),
      })
      await onMerged?.(duplicateGroup.primary.id, selectedDuplicate.id)
      setDuplicateNotice('تم الدمج وحُفظ سجل النسخة المؤرشفة.')
    } catch (error) {
      setDuplicateNotice(error instanceof Error ? error.message : 'تعذر دمج السجل.')
    }
  }
  const formulaValue = (record: CRMRecord): string => {
    try {
      const result = evaluateFormula(formula, {
        ...(record.data ?? {}),
        id: record.id,
        name: record.contactName,
        title: record.title,
        phone: record.phone,
      })
      return result === null ? '—' : String(result)
    } catch {
      return 'صيغة غير صالحة'
    }
  }
  const relationCount = (record: CRMRecord): number => {
    const linkedIds = Array.isArray(record.data?.relatedRecordIds)
      ? record.data.relatedRecordIds.filter((value): value is string => typeof value === 'string')
      : []
    const databaseLinks = resolveRelatedRecords({
      recordId: record.id,
      organizationId: workspace?.organizationId ?? 'preview-org',
      records: records.map((candidate) => ({
        id: candidate.id,
        organizationId: workspace?.organizationId ?? 'preview-org',
        data: candidate.data ?? {},
      })),
      relations,
    })
    return new Set([...databaseLinks.map((item) => item.id), ...linkedIds]).size
  }
  const rollupValue = (record: CRMRecord): number => computeRollup({
    recordId: record.id,
    organizationId: workspace?.organizationId ?? 'preview-org',
    relationKey,
    field: rollupOperation === 'count' ? undefined : rollupField,
    operation: rollupOperation,
    records: records.map((candidate) => ({
      id: candidate.id,
      organizationId: workspace?.organizationId ?? 'preview-org',
      data: candidate.data ?? {},
    })),
    relations: [...relations, ...records.flatMap((candidate) => {
      const linked = Array.isArray(candidate.data?.relatedRecordIds)
        ? candidate.data.relatedRecordIds.filter((value): value is string => typeof value === 'string')
        : []
      return linked.map((targetRecordId) => ({
        organizationId: workspace?.organizationId ?? 'preview-org',
        sourceRecordId: candidate.id,
        targetRecordId,
        relationKey: 'related',
      }))
    })],
  })
  const getMapPosition = (record: CRMRecord, index: number): { x: number; y: number; city: string } => {
    const city = String(record.data?.city ?? record.data?.branch ?? '')
    const known: Record<string, [number, number]> = {
      'الرياض': [0.67, 0.4], 'جدة': [0.31, 0.54], 'مكة': [0.35, 0.61],
      'الدمام': [0.82, 0.48], 'دبي': [0.79, 0.66], 'القاهرة': [0.24, 0.72],
    }
    const coordinate = known[city] ?? [0.2 + ((index * 37) % 60) / 100, 0.2 + ((index * 23) % 55) / 100]
    return { x: coordinate[0] * 700, y: coordinate[1] * 320, city: city || 'موقع غير محدد' }
  }

  return (
    <section className="card crm-workspace">
      <div className="crm-toolbar">
        {simple
          ? <div><h2>عملاؤك</h2></div>
          : <div><span className="eyebrow">DYNAMIC CRM V1</span><h2>العملاء والفرص</h2></div>}
        <button className="primary" onClick={onAdd}>{simple ? '+ عميل جديد' : '+ سجل جديد'}</button>
      </div>
      <div className="crm-controls">
        {simple ? (
          <>
            <div className="view-switch simple-view-switch">
              {([['grid', 'جدول'], ['kanban', 'كانبان'], ['calendar', 'التقويم']] as const).map(([key, label]) => (
                <button className={mode === key ? 'selected' : ''} key={key} onClick={() => setMode(key)}>{label}</button>
              ))}
            </div>
            <select
              className="simple-extra-view"
              aria-label="عرض إضافي"
              value={mode === 'gallery' || mode === 'map' || mode === 'timeline' ? mode : ''}
              onChange={(event) => setMode(event.target.value === '' ? 'kanban' : event.target.value as 'gallery' | 'map' | 'timeline')}
            >
              <option value="">عرض إضافي</option>
              <option value="gallery">معرض</option>
              <option value="map">خريطة</option>
              <option value="timeline">الجدول الزمني</option>
            </select>
          </>
        ) : (
          <div className="view-switch">
            {([
              ['grid', 'جدول ذكي'], ['kanban', 'كانبان'], ['calendar', 'التقويم'],
              ['gallery', 'معرض'], ['map', 'خريطة'], ['timeline', 'الجدول الزمني'],
            ] as const).map(([key, label]) => (
              <button className={mode === key ? 'selected' : ''} key={key} onClick={() => setMode(key)}>{label}</button>
            ))}
          </div>
        )}
        {loadNotice && <p className="p3-notice" role="status">{loadNotice}</p>}
        {!simple && relationError && <p className="p3-notice" role="status">{relationError}</p>}
        <input aria-label="بحث في العملاء" value={query} onChange={(event) => setQuery(event.target.value)} placeholder={simple ? 'ابحث عن عميل...' : 'ابحث عن عميل أو سجل...'} />
        <select aria-label="تصفية القناة" value={filter} onChange={(event) => setFilter(event.target.value)}>
          {simple ? (
            <>
              <option value="all">كل القنوات</option><option value="whatsapp">واتساب</option>
              <option value="instagram">إنستغرام</option><option value="web">الموقع</option><option value="manual">يدوي</option>
            </>
          ) : (
            <>
              <option value="all">كل القنوات</option><option value="whatsapp">WhatsApp</option>
              <option value="instagram">Instagram</option><option value="web">Web</option><option value="manual">يدوي</option>
            </>
          )}
        </select>
        <select aria-label="ترتيب السجلات" value={sortMode} onChange={(event) => setSortMode(event.target.value as 'recent' | 'name')}>
          <option value="recent">الأحدث</option><option value="name">حسب الاسم</option>
        </select>
        {!simple && <button className="secondary-button" onClick={() => duplicateGroups[0] && openDuplicateGroup(duplicateGroups[0])}>
          كشف ودمج المكررين · {duplicateGroups.length}
        </button>}
      </div>

      {mode === 'grid' && (
        <>
        {!simple && <div className="crm-grid-computations">
          <label className="crm-formula-input">صيغة آمنة (AST)
            <input value={formula} maxLength={2_000} onChange={(event) => setFormula(event.target.value)} />
          </label>
          <label>Rollup
            <select value={rollupOperation} onChange={(event) => setRollupOperation(event.target.value as typeof rollupOperation)}>
              {(['count', 'sum', 'avg', 'min', 'max'] as const).map((operation) => <option key={operation} value={operation}>{operation}</option>)}
            </select>
          </label>
          <label>علاقة
            <select value={relationKey} onChange={(event) => setRelationKey(event.target.value)}>
              {relationKeys.map((key) => <option key={key} value={key}>{key}</option>)}
            </select>
          </label>
          {rollupOperation !== 'count' && <label>حقل رقمي
            <select value={rollupField} onChange={(event) => setRollupField(event.target.value)}>
              {rollupFields.map((field) => <option key={field.key} value={field.key}>{field.labelAr}</option>)}
            </select>
          </label>}
        </div>}
        <div className="crm-table">
          <div className="crm-table-head" style={{ gridTemplateColumns: `minmax(170px, 1.6fr) repeat(${fields.length}, minmax(90px, 1fr)) repeat(${simple ? 3 : 6}, minmax(75px, .8fr))` }}>
            <span>العميل / الفرصة</span>
            {fields.map((field) => <span key={field.key}>{field.labelAr}</span>)}
            {!simple && <><span>العلاقات</span><span>Rollup · {rollupOperation}</span><span>Formula</span></>}<span>الحالة</span><span>القناة</span><span>القيمة</span>
          </div>
          {visible.map((record) => (
            <button className="crm-table-row" key={record.id} onClick={() => onOpen(record)} style={{ gridTemplateColumns: `minmax(170px, 1.6fr) repeat(${fields.length}, minmax(90px, 1fr)) repeat(${simple ? 3 : 6}, minmax(75px, .8fr))` }}>
              <span><strong>{record.title}</strong><small>{record.contactName} · {record.phone}</small></span>
              {fields.map((field) => <span key={field.key}>{String(record.data?.[field.key] ?? '—')}</span>)}
              {!simple && <><span>{relationCount(record) > 0 ? relationCount(record) : '—'}</span><span>{rollupValue(record)}</span><span>{formulaValue(record)}</span></>}
              <span className={`stage-pill ${record.stage}`}>{stages.find((stage) => stage.key === record.stage)?.label ?? record.stage}</span>
              <span>{channelName(record.channel)}</span><span>{record.value}</span>
            </button>
          ))}
        </div>
        </>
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
                  <small>{channelName(record.channel)}</small><strong>{record.title}</strong><span>{record.contactName}</span>
                  <footer><span>{record.value}</span><span>{record.scheduledAt ? <><CalendarClock size={16} strokeWidth={1.75} /> موعد</> : 'متابعة'}</span></footer>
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

      {mode === 'gallery' && <div className="p3-crm-gallery">
        {visible.map((record) => <article className="p3-crm-gallery-card" key={record.id}>
          <span className={`stage-pill ${record.stage}`}>{stages.find((stage) => stage.key === record.stage)?.label ?? record.stage}</span>
          <small>{channelName(record.channel)}</small><h3>{record.title}</h3><strong>{record.contactName}</strong>
          <p>{record.phone} · {record.value}</p>
          <div>{fields.slice(0, 3).map((field) => <span key={field.key}>{field.labelAr}: {String(record.data?.[field.key] ?? '—')}</span>)}</div>
          <button className="secondary-button" onClick={() => onOpen(record)}>فتح السجل</button>
        </article>)}
      </div>}

      {mode === 'map' && <div className="p3-map-wrap">
        <svg className="p3-offline-map" viewBox="0 0 700 320" role="img" aria-label="خريطة مواقع العملاء والفروع دون اتصال خارجي">
          <path d="M75 205 146 115 214 148 260 65 325 92 382 38 439 101 513 85 585 154 552 239 459 264 365 227 277 272 177 239Z" className="p3-map-land" />
          {visible.map((record, index) => {
            const point = getMapPosition(record, index)
            return <g key={record.id} role="button" tabIndex={0} aria-label={`${record.contactName} · ${point.city}`} onClick={() => onOpen(record)} onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ' ') onOpen(record) }}>
              <circle cx={point.x} cy={point.y} r="12" className="p3-map-pin" /><text x={point.x} y={point.y + 3} textAnchor="middle">{index + 1}</text>
            </g>
          })}
        </svg>
        <div className="p3-map-list">{visible.map((record, index) => <button key={record.id} onClick={() => onOpen(record)}>
          <i>{index + 1}</i><span><strong>{record.contactName}</strong><small>{getMapPosition(record, index).city} · {record.title}</small></span>
        </button>)}</div>
      </div>}

      {mode === 'timeline' && <div className="p3-gantt">
        <div className="p3-gantt-axis"><span>اليوم</span><span>+2 يوم</span><span>+4 أيام</span><span>+6 أيام</span></div>
        {visible.map((record) => {
          const scheduled = record.scheduledAt ? new Date(record.scheduledAt) : date
          const offset = Math.max(0, Math.min(6, Math.floor((scheduled.getTime() - date.getTime()) / 86_400_000)))
          const start = `${(offset / 7) * 100}%`
          const width = `${Math.max(14, (1 / 7) * 100)}%`
          return <button className="p3-gantt-row" key={record.id} onClick={() => onOpen(record)}>
            <span>{record.contactName}<small>{stages.find((stage) => stage.key === record.stage)?.label ?? record.stage}</small></span>
            <div><i className={`stage-${record.stage}`} style={{ insetInlineStart: start, width }}><b>{record.title}</b></i></div>
          </button>
        })}
      </div>}

      <div className="timeline-preview">
        <div className="p1-card-heading"><div>{!simple && <span className="eyebrow">TIMELINE 360°</span>}<h3>آخر التفاعلات</h3></div><span>{activities.length} أحداث</span></div>
        {activities.slice(-3).reverse().map((activity) => (
          <button className="timeline-item" key={activity.id} onClick={() => {
            const record = records.find((item) => item.id === activity.recordId)
            if (record) onOpen(record)
          }}>
            <i className={`timeline-dot ${activity.actor}`} /><strong>{activity.content}</strong><span>{channelName(activity.channel)} · {activity.time}</span>
          </button>
        ))}
      </div>
      {duplicateGroup && mergePreview && <div className="drawer-backdrop" onClick={() => setDuplicateGroup(null)}>
        <section className="card p3-duplicate-modal" role="dialog" aria-modal="true" aria-label="معاينة دمج السجلات" onClick={(event) => event.stopPropagation()}>
          <button className="drawer-close" onClick={() => setDuplicateGroup(null)}>×</button>
          <span className="eyebrow">SAFE DUPLICATE MERGE · {Math.round(duplicateGroup.confidence * 100)}%</span>
          <h2>معاينة الدمج</h2>
          <p>الأسباب: {duplicateGroup.matchReasons.join(' · ')}</p>
          <label>السجل الثانوي<select value={duplicateId} onChange={(event) => setDuplicateId(event.target.value)}>
            {duplicateGroup.duplicates.map((record) => <option key={record.id} value={record.id}>{record.contactName} · {record.phone}</option>)}
          </select></label>
          <div className="p3-merge-columns"><strong>السجل الأساسي<br />{duplicateGroup.primary.contactName}</strong><strong>السجل المكرر<br />{selectedDuplicate?.contactName}</strong><strong>القيمة المختارة</strong></div>
          {mergePreview.fields.map((field) => <div className="p3-merge-row" key={field.field}>
            <span>{field.field}</span><span>{String(field.primaryValue ?? '—')}</span><span>{String(field.duplicateValue ?? '—')}</span><b>{String(field.chosenValue ?? '—')}</b>
          </div>)}
          <p className="p3-muted">تُحفظ نسخة المكرر في سجل الأرشيف، وتُنقل الأنشطة والمحادثات والعلاقات عبر RPC.</p>
          <button className="primary" onClick={() => void mergeSelectedDuplicate()}>دمج آمن</button>
          {duplicateNotice && <p className="p3-notice" role="status">{duplicateNotice}</p>}
        </section>
      </div>}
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
  simple = false,
}: {
  records: CRMRecord[]
  stages: Array<{ key: CRMStage; label: string }>
  fields: Array<{ key: string; labelAr: string }>
  onSend: (channel: Channel, text: string, response: string) => void
  respond: (text: string) => GuardrailReply
  simple?: boolean
}) {
  const [channel, setChannel] = useState<Channel>('whatsapp')
  const [text, setText] = useState('')
  const [messages, setMessages] = useState<Record<Channel, Array<{ sender: string; text: string }>>>({
    whatsapp: [],
    instagram: [],
    web: [],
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
  const channelLabel: Record<Channel, string> = simple
    ? { whatsapp: 'واتساب', instagram: 'إنستغرام', web: 'محادثة الموقع' }
    : { whatsapp: 'WhatsApp', instagram: 'Instagram DM', web: 'Web Chat' }
  const snapshotFields = fields.slice(0, 2)
  return (
    <div className="simulator-layout">
      <section className="card simulator-chat">
        <div className="p1-card-heading">{simple
          ? <div><h2>جرّب كأنك عميل</h2></div>
          : <div><span className="eyebrow">OMNICHANNEL LIVE SIMULATOR</span><h2>المحاكي الشامل</h2></div>}<span className="sim-mode"><i /> {simple ? 'تجربة آمنة' : 'محاكاة محلية'}</span></div>
        <div className="channel-tabs">
          {(['whatsapp', 'instagram', 'web'] as const).map((item) => <button className={channel === item ? `active ${item}` : ''} key={item} onClick={() => setChannel(item)}>{channelLabel[item]}</button>)}
        </div>
        <div className={`phone-frame ${channel}`}>
          <header><span className="channel-avatar">{channel === 'whatsapp' ? 'W' : channel === 'instagram' ? 'I' : 'W'}</span><div><strong>{channelLabel[channel]}</strong><small>محاكاة محادثة مباشرة</small></div><span className="live-tag"><i /> مباشر</span></header>
          <div className="sim-messages">{messages[channel].map((item, index) => <div className={`sim-message ${item.sender}`} key={`${channel}-${index}`}>{item.text}<small>{item.sender === 'agent' ? (simple ? 'ردّ النظام · الآن' : 'Command System · الآن') : 'العميل · الآن'}</small></div>)}</div>
          <form onSubmit={send}><input value={text} onChange={(event) => setText(event.target.value)} placeholder={simple ? 'اكتب كأنك عميل يسأل عن خدمتك...' : 'اكتب رسالة تجريبية...'} /><button className="primary">إرسال</button></form>
        </div>
        <div className="guardrail-notice">{simple ? 'هذه تجربة آمنة: لن تُرسل أي رسالة حقيقية إلى عملائك.' : 'الرد محاكاة محلية: تطبق قواعد الخصم والاسترجاع ولا تتصل بقنوات خارجية.'}</div>
      </section>
      <section className="card live-crm-snapshot">
        <div className="p1-card-heading">{simple
          ? <div><h2>عملاؤك الآن</h2></div>
          : <div><span className="eyebrow">CRM LIVE SNAPSHOT</span><h2>لقطة CRM حية</h2></div>}<span className="record-count">{records.length} {simple ? 'عملاء' : 'سجلات'}</span></div>
        {records.slice(0, 4).map((record) => <div className="snapshot-row" key={record.id}><i>{record.contactName.slice(0, 1)}</i><div><strong>{record.contactName}</strong><span>{record.title} · {simple ? SIMPLE_CHANNEL_LABELS[record.channel] : record.channel}{snapshotFields.map((field) => record.data?.[field.key] ? ` · ${field.labelAr}: ${String(record.data[field.key])}` : '').join('')}</span></div><small>{stages.find((stage) => stage.key === record.stage)?.label ?? record.stage}</small></div>)}
        <div className="timeline-sync"><RotateCw size={16} strokeWidth={1.75} aria-hidden="true" /><span>{simple ? 'تظهر المحادثة تلقائيًا في ملف العميل' : 'تتزامن الرسائل والأنشطة في ملف العميل 360°'}</span></div>
      </section>
    </div>
  )
}
