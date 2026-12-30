import { useState } from 'react'
import type { CommandSystem } from '../../lib/app/useCommandSystem'

export function FormsTab({ system }: { system: CommandSystem }) {
  const [table, setTable] = useState('العملاء')
  const [title, setTitle] = useState('نموذج بيانات')
  const [description, setDescription] = useState('')
  const [thankYou, setThankYou] = useState('شكرًا لك، وصلنا طلبك.')
  const [submitted, setSubmitted] = useState(false)
  const [name, setName] = useState('')
  const [phone, setPhone] = useState('')

  const submit = () => {
    if (!name.trim()) return
    system.addRecord(name.trim(), title, 'manual', { phone, table })
    setSubmitted(true)
  }

  return (
    <section className="airtable-simple-tab" aria-label="النماذج">
      <div className="airtable-form-builder">
        <aside className="airtable-panel">
          <h2>النموذج</h2>
          <label>الجدول<select value={table} onChange={(event) => setTable(event.target.value)}><option>العملاء</option><option>الحجوزات</option><option>الطلبات</option></select></label>
          <label>العنوان<input value={title} onChange={(event) => setTitle(event.target.value)} /></label>
          <label>الوصف<textarea value={description} onChange={(event) => setDescription(event.target.value)} /></label>
          <label>رسالة الشكر<input value={thankYou} onChange={(event) => setThankYou(event.target.value)} /></label>
          <label><input type="checkbox" defaultChecked /> الاسم</label>
          <label><input type="checkbox" defaultChecked /> الهاتف</label>
          <button type="button" className="airtable-primary" onClick={() => navigator.clipboard?.writeText(window.location.href)}>نسخ رابط المشاركة</button>
        </aside>
        <div className="airtable-form-preview">
          {submitted ? (
            <div className="airtable-thank-you"><strong>{thankYou}</strong></div>
          ) : (
            <>
              <h1>{title}</h1>
              {description && <p>{description}</p>}
              <label>الاسم<input value={name} onChange={(event) => setName(event.target.value)} aria-label="الاسم" /></label>
              <label>الهاتف<input value={phone} onChange={(event) => setPhone(event.target.value)} aria-label="الهاتف" /></label>
              <button type="button" className="airtable-primary" onClick={submit}>إرسال</button>
            </>
          )}
        </div>
      </div>
    </section>
  )
}
