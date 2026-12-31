import { useState } from 'react'
import type { CommandSystem } from '../../lib/app/useCommandSystem'

export function FormsTab({ system, tables }: { system: CommandSystem; tables: string[] }) {
  const [table, setTable] = useState(tables[0] ?? 'العملاء')
  const [title, setTitle] = useState('نموذج بيانات')
  const [description, setDescription] = useState('')
  const [thankYou, setThankYou] = useState('شكرًا لك، وصلنا طلبك.')
  const [submitted, setSubmitted] = useState(false)
  const [name, setName] = useState('')
  const [phone, setPhone] = useState('')
  const [preview, setPreview] = useState(true)
  const [fields, setFields] = useState(['الاسم', 'الهاتف'])
  const [required, setRequired] = useState<Record<string, boolean>>({ الاسم: true, الهاتف: false })
  const [values, setValues] = useState<Record<string, string>>({})
  const [formError, setFormError] = useState('')
  const [copied, setCopied] = useState(false)
  const [draggedField, setDraggedField] = useState<string | null>(null)

  const submit = () => {
    const submittedValues: Record<string, string> = { الاسم: name, الهاتف: phone, ...values }
    const missing = fields.find((field) => required[field] && !submittedValues[field]?.trim())
    if (missing) {
      setFormError(`يرجى تعبئة حقل ${missing}.`)
      return
    }
    const contactName = name.trim() || phone.trim() || 'طلب جديد'
    system.addRecord(contactName, title, 'manual', { phone, table, formFields: submittedValues })
    setFormError('')
    setSubmitted(true)
  }
  const shareForm = async () => {
    try {
      await navigator.clipboard.writeText(`${window.location.origin}${window.location.pathname}?form=${encodeURIComponent(table)}`)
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
          <label>الجدول<select value={table} onChange={(event) => setTable(event.target.value)}>{tables.map((name) => <option key={name}>{name}</option>)}</select></label>
          <label>العنوان<input value={title} onChange={(event) => setTitle(event.target.value)} /></label>
          <label>الوصف<textarea value={description} onChange={(event) => setDescription(event.target.value)} /></label>
          <label>رسالة الشكر<input value={thankYou} onChange={(event) => setThankYou(event.target.value)} /></label>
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
            })}>↑</button>}
            {index < fields.length - 1 && <button type="button" aria-label={`تحريك ${field} لأسفل`} onClick={() => setFields((current) => {
              const next = [...current]
              ;[next[index], next[index + 1]] = [next[index + 1], next[index]]
              return next
            })}>↓</button>}
            <button type="button" aria-label={`إخفاء ${field}`} onClick={() => setFields((current) => current.filter((item) => item !== field))}>×</button>
          </label>)}</div>
          <button type="button" className="airtable-secondary" onClick={() => setPreview((value) => !value)}>{preview ? 'إخفاء المعاينة' : 'معاينة وتجربة النموذج'}</button>
          <button type="button" className="airtable-primary" onClick={() => void shareForm()}>{copied ? 'تم نسخ الرابط' : 'نسخ رابط المشاركة'}</button>
          {formError && <p className="airtable-form-error" role="alert">{formError}</p>}
        </aside>
        <div className="airtable-form-preview">
          {!preview ? <div className="airtable-thank-you"><button type="button" className="airtable-secondary" onClick={() => setPreview(true)}>عرض المعاينة</button></div> : submitted ? (
            <div className="airtable-thank-you"><div><strong>{thankYou}</strong><button type="button" className="airtable-secondary" onClick={() => {
              setSubmitted(false)
              setName('')
              setPhone('')
              setValues({})
              setFormError('')
            }}>إرسال رد آخر</button></div></div>
          ) : (
            <>
              <h1>{title}</h1>
              {description && <p>{description}</p>}
              {fields.map((field) => <label key={field}>{field}<input
                value={field === 'الاسم' ? name : field === 'الهاتف' ? phone : values[field] ?? ''}
                required={Boolean(required[field])}
                dir={field === 'الهاتف' ? 'ltr' : undefined}
                onChange={(event) => {
                  if (field === 'الاسم') setName(event.target.value)
                  else if (field === 'الهاتف') setPhone(event.target.value)
                  else setValues((current) => ({ ...current, [field]: event.target.value }))
                }}
                aria-label={field}
              /></label>)}
              <button type="button" className="airtable-primary" onClick={submit}>إرسال</button>
            </>
          )}
        </div>
      </div>
    </section>
  )
}
