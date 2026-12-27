import { useState } from 'react'
import type { Channel } from './P1Views'

export function NewRecordDialog({ fields, onClose, onSave }: {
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
