import { useState } from 'react'
import type { CommandSystem } from '../../lib/app/useCommandSystem'

type InterfaceView = 'messages' | 'simulator' | 'performance'

export function InterfacesTab({ system }: { system: CommandSystem }) {
  const [view, setView] = useState<InterfaceView>('messages')
  const [shadow, setShadow] = useState(false)
  const [customerText, setCustomerText] = useState('')

  return (
    <section className="airtable-simple-tab" aria-label="الواجهات">
      <div className="airtable-interface-switcher">
        <button type="button" className={view === 'messages' ? 'active' : undefined} onClick={() => setView('messages')}>الرسائل</button>
        <button type="button" className={view === 'simulator' ? 'active' : undefined} onClick={() => setView('simulator')}>تجربة النظام</button>
        <button type="button" className={view === 'performance' ? 'active' : undefined} onClick={() => setView('performance')}>ملخص الأداء</button>
      </div>
      {view === 'messages' && (
        <div className="airtable-inbox">
          <aside>
            {system.records.slice(0, 5).map((record) => (
              <button type="button" key={record.id}><strong>{record.contactName}</strong><small>{record.title}</small></button>
            ))}
          </aside>
          <div className="airtable-thread">
            <header><strong>رسالة العميل</strong><label>الظل <input type="checkbox" checked={shadow} onChange={(event) => setShadow(event.target.checked)} /></label></header>
            <div className="airtable-chat"><p>مرحبًا، محتاج تفاصيل الحجز</p><p className="reply">أهلًا بك، أرسل لك التفاصيل الآن.</p></div>
            <div className="airtable-note"><input placeholder="ملاحظة داخلية" aria-label="ملاحظة داخلية" /><button type="button">إرسال</button></div>
          </div>
        </div>
      )}
      {view === 'simulator' && (
        <div className="airtable-simulator">
          <div className="airtable-phone">
            <h2>محاكاة العميل</h2>
            <div className="airtable-chat"><p>أقدر أحجز اليوم؟</p><p className="reply">نعم، أي وقت يناسبك؟</p></div>
            <div className="airtable-note">
              <input value={customerText} onChange={(event) => setCustomerText(event.target.value)} placeholder="اكتب كعميل…" aria-label="رسالة العميل" />
              <button type="button" onClick={() => setCustomerText('')}>إرسال</button>
            </div>
          </div>
          <div className="airtable-panel"><h2>السجل المتصل</h2><p>تظهر التحديثات الجديدة هنا فور بدء المحادثة.</p></div>
        </div>
      )}
      {view === 'performance' && (
        <div className="airtable-kpis">
          {[['الصفقات', '12'], ['الإيراد', '18,400 ر.س'], ['وقت موفّر', '26 ساعة'], ['المواعيد', '8']].map(([label, value]) => (
            <div className="airtable-panel" key={label}><span>{label}</span><strong>{value}</strong></div>
          ))}
        </div>
      )}
    </section>
  )
}
