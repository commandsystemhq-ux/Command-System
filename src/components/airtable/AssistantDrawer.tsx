import { ArrowUp, Sparkles, X } from 'lucide-react'
import { useState } from 'react'

export function AssistantDrawer({ onClose }: { onClose: () => void }) {
  const [input, setInput] = useState('')
  const [result, setResult] = useState('')

  const send = () => {
    const text = input.trim()
    if (!text) return
    setInput('')
    setResult('المساعد الذكي غير متاح حالياً؛ استخدم أدوات البيانات لتنفيذ التغييرات.')
  }

  return (
    <aside className="airtable-assistant-drawer" aria-label="المساعد الشخصي">
      <header><strong><Sparkles size={15} /> المساعد</strong><button type="button" onClick={onClose} aria-label="إغلاق المساعد"><X size={15} /></button></header>
      <div className="airtable-assistant-thread">
        <p className="airtable-assistant-message">قلّي إيه اللي محتاج تعمله؟</p>
        {result && <p className="airtable-assistant-result">{result}</p>}
      </div>
      <div className="airtable-assistant-composer">
        <input value={input} onChange={(event) => setInput(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter') send() }} placeholder="اكتب طلبك بالعربي…" aria-label="طلب للمساعد" />
        <button type="button" onClick={send} disabled={!input.trim()} aria-label="إرسال"><ArrowUp size={15} /></button>
      </div>
    </aside>
  )
}
