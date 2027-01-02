import { ArrowUp, Check, LoaderCircle, Sparkles, Undo2, X } from 'lucide-react'
import { useMemo, useState, type FormEvent } from 'react'
import { z } from 'zod'
import { callP2Api } from '../../lib/p2/live'
import {
  loadAirtableSnapshot,
  rememberAirtableUndoBatch,
  undoAirtableOperation,
  type AirtableSnapshot,
  type AirtableStoreContext,
} from '../../lib/airtable/store'
import { omniOperationSchema, type OmniOperation } from '../../lib/airtable/schemas'
import type { CommandSystem } from '../../lib/app/useCommandSystem'

const planSchema = z.object({
  operations: z.array(omniOperationSchema),
  explanation: z.string(),
  mode: z.literal('live'),
  citations: z.array(z.object({
    title: z.string().max(300),
    url: z.string().url(),
    snippet: z.string().max(1200),
  }).strict()).max(8),
}).strict()
const applyResultSchema = z.object({ batchId: z.string().uuid() }).passthrough()

type Props = {
  onClose: () => void
  system: CommandSystem
  baseId: string
  snapshot: AirtableSnapshot | null
  storeContext: AirtableStoreContext
  onSnapshotChange: (snapshot: AirtableSnapshot) => void
}

function operationLabel(operation: OmniOperation): string {
  if (operation.type === 'table') return `إنشاء جدول «${operation.name}»${operation.fields.length ? ` و${operation.fields.length} حقل` : ''}`
  if (operation.type === 'field') return `إضافة حقل «${operation.name}» إلى ${operation.tableId}`
  if (operation.type === 'view') return `إنشاء عرض «${operation.name}» (${operation.viewType})`
  return `إنشاء سجل صريح في الجدول ${operation.tableId}: ${JSON.stringify(operation.cells)}`
}

export function AssistantDrawer({ onClose, system, baseId, snapshot, storeContext, onSnapshotChange }: Props) {
  const [input, setInput] = useState('')
  const [plan, setPlan] = useState<z.infer<typeof planSchema> | null>(null)
  const [result, setResult] = useState('')
  const [citations, setCitations] = useState<z.infer<typeof planSchema>['citations']>([])
  const [undoBatch, setUndoBatch] = useState('')
  const [busy, setBusy] = useState(false)

  const tables = useMemo(() => (snapshot?.tables ?? []).filter((table) => table.base_id === baseId).map((table) => ({
    id: String(table.id),
    name: typeof table.name === 'string' ? table.name : '',
    fields: (snapshot?.fields ?? []).filter((field) => field.table_id === table.id).map((field) => ({
      id: String(field.id),
      name: typeof field.name === 'string' ? field.name : '',
    })),
  })), [baseId, snapshot])

  const send = async (event?: FormEvent<HTMLFormElement>) => {
    event?.preventDefault()
    const text = input.trim()
    if (!text || busy) return
    if (!storeContext.accessToken || !storeContext.organizationId) {
      setResult('المساعد يعمل عند تسجيل الدخول واتصال مساحة العمل فقط.')
      return
    }
    setBusy(true)
    setPlan(null)
    setUndoBatch('')
    setCitations([])
    try {
      const response = await callP2Api<unknown>('/api/v1/ai/omni', storeContext.accessToken, {
        organizationId: storeContext.organizationId,
        baseId,
        request: text,
        tables,
      })
      const parsed = planSchema.safeParse(response)
      if (!parsed.success) throw new Error('OMNI_PLAN_INVALID')
      setCitations(parsed.data.citations)
      if (system.workspace.role === 'viewer' && parsed.data.operations.length > 0) {
        setResult('عذراً، لا تملك صلاحية تعديل هذه القاعدة. يمكنني المساعدة في الأسئلة التي لا تتطلب تغييرات.')
        setInput('')
        return
      }
      if (!parsed.data.operations.length) {
        setResult(parsed.data.explanation)
      } else {
        setPlan(parsed.data)
        setResult(parsed.data.explanation)
      }
      setInput('')
    } catch (error) {
      const message = error instanceof Error ? error.message : ''
      if (message.includes('OMNI_AI_NOT_CONFIGURED') || message.includes('OMNI_SEARCH_NOT_CONFIGURED')) {
        setResult('المساعد الذكي / البحث غير مهيأ على الخادم بعد')
      } else if (message.includes('OMNI_SEARCH_TOOL_UNAVAILABLE')) {
        setResult('تعذّر تنفيذ البحث عبر الأداة المهيأة. أعد صياغة طلب البحث أو حاول لاحقاً.')
      } else if (message.includes('QUOTA_EXCEEDED')) {
        setResult('عذراً، تجاوز الطلب حد الاستخدام المتاح حالياً.')
      } else {
        setResult('تعذّر إعداد المعاينة. تحقّق من الاتصال والصلاحيات ثم أعد المحاولة.')
      }
    } finally {
      setBusy(false)
    }
  }

  const apply = async () => {
    if (!plan || !storeContext.accessToken || !storeContext.organizationId || busy) return
    if (system.workspace.role === 'viewer') {
      setResult('عذراً، لا تملك صلاحية تطبيق التغييرات.')
      setPlan(null)
      return
    }
    setBusy(true)
    try {
      const response = await callP2Api<unknown>('/api/v1/ai/omni/apply', storeContext.accessToken, {
        organizationId: storeContext.organizationId,
        baseId,
        operations: plan.operations,
      })
      const parsed = applyResultSchema.safeParse(response)
      if (!parsed.success) throw new Error('OMNI_APPLY_RESPONSE_INVALID')
      rememberAirtableUndoBatch(baseId, parsed.data.batchId)
      setUndoBatch(parsed.data.batchId)
      onSnapshotChange(await loadAirtableSnapshot(storeContext))
      setPlan(null)
      setResult('تم تطبيق التغييرات في دفعة واحدة. يمكنك التراجع عنها الآن.')
    } catch (error) {
      setResult(error instanceof Error && error.message === 'FORBIDDEN'
        ? 'عذراً، لا تملك صلاحية تعديل هذه القاعدة أو بعض حقولها.'
        : 'تعذّر تطبيق التغييرات؛ لم تُعتمد المعاينة. راجع الصلاحيات ثم أعد المحاولة.')
    } finally {
      setBusy(false)
    }
  }

  const undo = async () => {
    if (!undoBatch || busy) return
    setBusy(true)
    try {
      await undoAirtableOperation(storeContext, baseId)
      onSnapshotChange(await loadAirtableSnapshot(storeContext))
      setUndoBatch('')
      setResult('تم التراجع عن دفعة Omni بالكامل.')
    } catch {
      setResult('تعذّر التراجع؛ قد تكون هناك تغييرات أحدث في القاعدة.')
    } finally {
      setBusy(false)
    }
  }

  return <aside className="airtable-assistant-drawer" aria-label="المساعد الشخصي">
    <header><strong><Sparkles size={16} strokeWidth={1.75} aria-hidden="true" /> Omni</strong><button className="ui-icon-button" type="button" onClick={onClose} aria-label="إغلاق المساعد"><X size={16} strokeWidth={1.75} aria-hidden="true" /></button></header>
    <div className="airtable-assistant-thread" aria-live="polite">
      {!result && !plan && <p className="airtable-assistant-empty">اكتب طلباً أو سؤالاً للبدء.</p>}
      {result && <p className="airtable-assistant-result">{result}</p>}
      {citations.length > 0 && <ul className="airtable-assistant-citations" aria-label="مصادر البحث">
        {citations.map((citation) => <li key={citation.url}>
          <a href={citation.url} target="_blank" rel="noreferrer">{citation.title}</a>
          {citation.snippet && <p>{citation.snippet}</p>}
        </li>)}
      </ul>}
      {plan && <section className="airtable-omni-preview" aria-label="معاينة التغييرات">
        <h3>معاينة قبل التطبيق</h3>
        <ol>{plan.operations.map((operation, index) => <li key={`${operation.type}-${index}`}>{operationLabel(operation)}</li>)}</ol>
        <div><button className="ui-button ui-button-primary" type="button" disabled={busy} onClick={() => void apply()}><Check size={14} strokeWidth={1.75} aria-hidden="true" /> تطبيق</button>
          <button type="button" disabled={busy} onClick={() => setPlan(null)}>إلغاء</button></div>
      </section>}
      {undoBatch && <button className="airtable-omni-undo" type="button" disabled={busy} onClick={() => void undo()}>
        <Undo2 size={14} strokeWidth={1.75} aria-hidden="true" /> تراجع عن دفعة Omni
      </button>}
    </div>
    <form className="airtable-assistant-composer" onSubmit={(event) => void send(event)}>
      <input value={input} onChange={(event) => setInput(event.target.value)} placeholder="اكتب طلبك بالعربية أو الإنجليزية" aria-label="طلب إلى Omni" />
      <button className="ui-icon-button ui-button-primary airtable-assistant-send" type="submit" disabled={!input.trim() || busy} aria-label="إنشاء معاينة">
        {busy ? <LoaderCircle size={16} strokeWidth={1.75} className="airtable-spinner" aria-hidden="true" /> : <ArrowUp size={16} strokeWidth={1.75} aria-hidden="true" />}
      </button>
    </form>
  </aside>
}
