import { ArrowDown, ArrowUp, X } from 'lucide-react'
import { useMemo, useState, type Dispatch, type SetStateAction } from 'react'
import { COMPUTED_FIELD_TYPES, isAirtableFieldType } from '../../lib/airtable/fieldTypes'
import { executeAirtableOperation, type AirtableSnapshot, type AirtableStoreContext } from '../../lib/airtable/store'
import { EmptyState } from '../ui'

type FormField = { id: string; name: string; type: string; defaultValue?: unknown }

function readFormFields(baseId: string, table: string): FormField[] {
  try {
    const stored = window.localStorage.getItem(`command-system:airtable:fields:v1:${encodeURIComponent(baseId)}:${encodeURIComponent(table)}`)
    const parsed: unknown = stored ? JSON.parse(stored) : null
    if (Array.isArray(parsed)) {
      return parsed.filter((field): field is { id: string; name: string; type: string; defaultValue?: unknown } =>
        typeof field === 'object' && field !== null && 'id' in field && typeof field.id === 'string'
        && 'name' in field && typeof field.name === 'string'
        && 'type' in field && typeof field.type === 'string' && isAirtableFieldType(field.type)
        && !COMPUTED_FIELD_TYPES.has(field.type),
      ).map((field) => ({ id: field.id, name: field.name, type: field.type, defaultValue: field.defaultValue }))
    }
  } catch {
    return []
  }
  return []
}

export function FormsTab({ tables, baseId = 'base-default', snapshot, storeContext, onSnapshotChange }: {
  tables: string[]
  baseId?: string
  snapshot: AirtableSnapshot | null
  storeContext: AirtableStoreContext
  onSnapshotChange: Dispatch<SetStateAction<AirtableSnapshot | null>>
}) {
  const [table, setTable] = useState(tables[0] ?? '')
  const activeTable = tables.includes(table) ? table : tables[0] ?? ''
  const [title, setTitle] = useState('نموذج بيانات')
  const [description, setDescription] = useState('')
  const [thankYou, setThankYou] = useState('شكرًا لك، وصلنا طلبك.')
  const [coverUrl, setCoverUrl] = useState('')
  const [logoUrl, setLogoUrl] = useState('')
  const [conditionalField, setConditionalField] = useState('')
  const [conditionalValue, setConditionalValue] = useState('')
  const [submitted, setSubmitted] = useState(false)
  const [preview, setPreview] = useState(true)
  const selectedTable = snapshot?.tables.find((item) => item.base_id === baseId && item.name === activeTable && item.deleted_at == null)
  const selectedTableId = typeof selectedTable?.id === 'string' ? selectedTable.id : undefined
  const availableFields = useMemo(() => {
    if (snapshot && selectedTableId) {
      return snapshot.fields
        .filter((field) => field.table_id === selectedTableId && typeof field.id === 'string'
          && typeof field.name === 'string' && typeof field.field_type === 'string'
          && isAirtableFieldType(field.field_type) && !COMPUTED_FIELD_TYPES.has(field.field_type))
        .map((field) => ({
          id: String(field.id),
          name: String(field.name),
          type: String(field.field_type),
          defaultValue: field.default_value,
        }))
    }
    return readFormFields(baseId, activeTable)
  }, [activeTable, baseId, selectedTableId, snapshot])
  const [selectedFields, setSelectedFields] = useState<string[] | null>(null)
  const fields = (selectedFields ?? availableFields.map((field) => field.name))
    .filter((name) => availableFields.some((field) => field.name === name))
  const setFields = (action: string[] | ((current: string[]) => string[])) => {
    setSelectedFields((current) => {
      const currentFields = current ?? availableFields.map((field) => field.name)
      return typeof action === 'function' ? action(currentFields) : action
    })
  }
  const [required, setRequired] = useState<Record<string, boolean>>({})
  const [values, setValues] = useState<Record<string, string>>({})
  const [formError, setFormError] = useState('')
  const [copied, setCopied] = useState(false)
  const [draggedField, setDraggedField] = useState<string | null>(null)
  const submit = async () => {
    if (!selectedTableId) {
      setFormError('أنشئ جدولاً واختره قبل نشر النموذج.')
      return
    }
    if (!fields.length) {
      setFormError('أضف حقلاً واحداً على الأقل إلى الجدول قبل إرسال النموذج.')
      return
    }
    const submittedValues = { ...values }
    const missing = fields.find((field) => required[field] && !submittedValues[field]?.trim())
    if (missing) {
      setFormError(`يرجى تعبئة حقل ${missing}.`)
      return
    }
    const cells: Record<string, unknown> = {}
    for (const name of fields) {
      const field = availableFields.find((item) => item.name === name)
      const value = submittedValues[name]?.trim()
      if (field) cells[field.id] = value || field.defaultValue || null
    }
    try {
      const recordId = await executeAirtableOperation(storeContext, 'create_at_record', {
        p_table_id: selectedTableId,
        p_cells: cells,
      })
      const now = new Date().toISOString()
      const newRow = { ...cells, id: recordId, createdAt: now, updatedAt: now }
      onSnapshotChange((current) => current ? {
        ...current,
        records: [...current.records, {
          id: recordId, organization_id: storeContext.organizationId ?? 'offline',
          table_id: selectedTableId, cells, position: 'a0',
          autonumber: current.records.filter((record) => record.table_id === selectedTableId).length + 1,
          created_at: now, updated_at: now, deleted_at: null,
        }],
      } : current)
      window.dispatchEvent(new CustomEvent('airtable:rows-updated', {
        detail: { baseId, table: activeTable, row: newRow },
      }))
      setFormError('')
      setSubmitted(true)
    } catch {
      setFormError('تعذّر إرسال النموذج. تحقّق من الاتصال ثم أعد المحاولة.')
    }
  }
  const shareForm = async () => {
    if (!selectedTableId) {
      setFormError('أنشئ جدولاً واختره قبل إنشاء الرابط.')
      return
    }
    try {
      const token = crypto.randomUUID().replaceAll('-', '') + crypto.randomUUID().replaceAll('-', '')
      const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token))
      const hash = Array.from(new Uint8Array(digest)).map((byte) => byte.toString(16).padStart(2, '0')).join('')
      await executeAirtableOperation(storeContext, 'create_at_form', {
        p_base_id: baseId,
        p_table_id: selectedTableId,
        p_title: title,
        p_description: description || null,
        p_thank_you: thankYou || null,
        p_cover_url: coverUrl || null,
        p_logo_url: logoUrl || null,
        p_config: {
          fields,
          required,
          conditionalField,
          conditionalValue,
        },
        p_share_token_hash: hash,
      }, baseId)
      await navigator.clipboard.writeText(`${window.location.origin}/api/public/forms/${encodeURIComponent(token)}/submit`)
      setCopied(true)
    } catch {
      setFormError('تعذّر نسخ الرابط. انسخه من شريط العنوان.')
    }
  }

  return (
    <section className="airtable-simple-tab" aria-label="النماذج">
      <div className="airtable-form-builder">
        <aside className="airtable-panel">
          <h2>النموذج</h2>
          <label>الجدول<select value={activeTable} onChange={(event) => {
            const selectedTable = event.target.value
            setTable(selectedTable)
            setSelectedFields(null)
            setValues({})
          }}>{tables.map((name) => <option key={name}>{name}</option>)}</select></label>
          <label>العنوان<input value={title} onChange={(event) => setTitle(event.target.value)} /></label>
          <label>الوصف<textarea value={description} onChange={(event) => setDescription(event.target.value)} /></label>
          <label>رسالة الشكر<input value={thankYou} onChange={(event) => setThankYou(event.target.value)} /></label>
          <label>رابط غلاف اختياري<input dir="ltr" value={coverUrl} onChange={(event) => setCoverUrl(event.target.value)} /></label>
          <label>رابط الشعار اختياري<input dir="ltr" value={logoUrl} onChange={(event) => setLogoUrl(event.target.value)} /></label>
          <label>الظهور الشرطي — حقل<select value={conditionalField} onChange={(event) => setConditionalField(event.target.value)}><option value="">بدون شرط</option>{fields.map((field) => <option key={field}>{field}</option>)}</select></label>
          {conditionalField && <label>يظهر عند القيمة<input value={conditionalValue} onChange={(event) => setConditionalValue(event.target.value)} /></label>}
          <div className="airtable-form-fields">{fields.map((field, index) => <label
            key={field}
            draggable
            onDragStart={() => setDraggedField(field)}
            onDragOver={(event) => event.preventDefault()}
            onDrop={() => {
              if (!draggedField || draggedField === field) return
              setFields((current) => {
                const next = [...current]
                const from = next.indexOf(draggedField)
                const to = next.indexOf(field)
                next.splice(to, 0, ...next.splice(from, 1))
                return next
              })
              setDraggedField(null)
            }}
          >
            <input type="checkbox" checked={fields.includes(field)} onChange={(event) => {
              if (!event.target.checked) setFields((current) => current.filter((item) => item !== field))
            }} /> {field}
            <button type="button" onClick={() => setRequired((current) => ({ ...current, [field]: !current[field] }))}>{required[field] ? 'مطلوب' : 'اختياري'}</button>
            {index > 0 && <button type="button" aria-label={`تحريك ${field} لأعلى`} onClick={() => setFields((current) => {
              const next = [...current]
              ;[next[index - 1], next[index]] = [next[index], next[index - 1]]
              return next
            })}><ArrowUp size={14} /></button>}
            {index < fields.length - 1 && <button type="button" aria-label={`تحريك ${field} لأسفل`} onClick={() => setFields((current) => {
              const next = [...current]
              ;[next[index], next[index + 1]] = [next[index + 1], next[index]]
              return next
            })}><ArrowDown size={14} /></button>}
            <button type="button" aria-label={`إخفاء ${field}`} onClick={() => setFields((current) => current.filter((item) => item !== field))}><X size={14} /></button>
          </label>)}</div>
          <button type="button" className="airtable-secondary" onClick={() => setPreview((value) => !value)}>{preview ? 'إخفاء المعاينة' : 'معاينة وتجربة النموذج'}</button>
          <button type="button" className="airtable-primary" onClick={() => void shareForm()}>{copied ? 'تم نسخ الرابط' : 'نسخ رابط المشاركة'}</button>
          {formError && <p className="airtable-form-error" role="alert">{formError}</p>}
        </aside>
        <div className="airtable-form-preview">
          {!preview ? <div className="airtable-thank-you"><button type="button" className="airtable-secondary" onClick={() => setPreview(true)}>عرض المعاينة</button></div> : submitted ? (
            <div className="airtable-thank-you"><div><strong>{thankYou}</strong><button type="button" className="airtable-secondary" onClick={() => {
              setSubmitted(false)
              setValues({})
              setFormError('')
            }}>إرسال رد آخر</button></div></div>
          ) : (
            <>
              <h1>{title}</h1>
              {description && <p>{description}</p>}
              {fields.filter((field) => !conditionalField || field === conditionalField || String(values[conditionalField] ?? '') === conditionalValue).map((field) => <label key={field}>{field}<input
                value={values[field] ?? ''}
                required={Boolean(required[field])}
                dir={availableFields.find((item) => item.name === field)?.type === 'phone' ? 'ltr' : undefined}
                onChange={(event) => {
                  setValues((current) => ({ ...current, [field]: event.target.value }))
                }}
                aria-label={field}
              /></label>)}
              {tables.length === 0 && <EmptyState title="لا يوجد جدول للنموذج" description="أنشئ جدولاً من تبويب البيانات أولاً." />}
              <button type="button" className="airtable-primary" onClick={() => void submit()} disabled={!tables.length}>إرسال</button>
            </>
          )}
        </div>
      </div>
    </section>
  )
}
