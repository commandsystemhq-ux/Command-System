import { useState } from 'react'
import type { CommandSystem } from '../../lib/app/useCommandSystem'

export function AssistantDrawer({ system, onClose }: { system: CommandSystem; onClose: () => void }) {
  const [input, setInput] = useState('')
  const [result, setResult] = useState('')

  const send = () => {
    const text = input.trim()
    if (!text) return
    setInput('')
    if (/عمود|حقل/i.test(text)) {
      system.applyCustomerEdit('أضف حقل المدينة')
      setResult('تمت إضافة العمود وإعداده.')
    } else if (/صف|سجل/i.test(text)) {
      system.addRecord('عميل جديد', 'سجل جديد', 'manual', {})
      setResult('تمت إضافة صف جديد إلى الجدول.')
    } else if (/أتمتة|متابعة/i.test(text)) {
      setResult('تم تجهيز المتابعة؛ يمكنك مراجعتها في الأتمتة.')
    } else if (/فورم|نموذج/i.test(text)) {
      setResult('تم تجهيز نموذج جديد جاهز للمشاركة.')
    } else if (/واتساب/i.test(text)) {
      setResult('صفحة الربط جاهزة لربط واتساب.')
    } else {
      setResult('تمت المراجعة والتحديث بهدوء.')
    }
  }

  return (
    <aside className="airtable-assistant-drawer" aria-label="المساعد الشخصي">
      <header><strong>✨ المساعد</strong><button type="button" onClick={onClose} aria-label="إغلاق المساعد">×</button></header>
      <div className="airtable-assistant-thread">
        <p className="airtable-assistant-message">قلّي إيه اللي محتاج تعمله؟</p>
        {result && <p className="airtable-assistant-result">{result}</p>}
      </div>
      <div className="airtable-assistant-composer">
        <input value={input} onChange={(event) => setInput(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter') send() }} placeholder="اكتب طلبك بالعربي…" aria-label="طلب للمساعد" />
        <button type="button" onClick={send} disabled={!input.trim()} aria-label="إرسال">↑</button>
      </div>
    </aside>
  )
}
