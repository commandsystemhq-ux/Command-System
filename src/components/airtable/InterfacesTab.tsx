import { useState } from 'react'
import type { CommandSystem } from '../../lib/app/useCommandSystem'

type InterfaceView = 'messages' | 'simulator' | 'performance'

export function InterfacesTab({ system }: { system: CommandSystem }) {
  const [view, setView] = useState<InterfaceView>('messages')
  const [shadow, setShadow] = useState(false)
  const [customerText, setCustomerText] = useState('')
  const [note, setNote] = useState('')
  const [sentNote, setSentNote] = useState('')
  const [activeRecord, setActiveRecord] = useState(system.records[0]?.id)
  const sendCustomer = () => {
    if (!customerText.trim()) return
    system.sendSimulatorMessage('web', customerText.trim(), 'تمت المتابعة من النظام.')
    setCustomerText('')
  }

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
              <button type="button" className={activeRecord === record.id ? 'active' : undefined} key={record.id} onClick={() => setActiveRecord(record.id)}><strong>{record.contactName}</strong><small>{record.title}</small></button>
            ))}
          </aside>
          <div className="airtable-thread">
            <header><strong>المحادثة</strong><label>الظل <input type="checkbox" checked={shadow} onChange={(event) => setShadow(event.target.checked)} /></label></header>
            {activeRecord ? <p className="airtable-empty-state">لا توجد رسائل لهذا السجل بعد.</p> : <p className="airtable-empty-state">لا توجد محادثات بعد.</p>}
            <div className="airtable-note"><input value={note} onChange={(event) => setNote(event.target.value)} placeholder="ملاحظة داخلية" aria-label="ملاحظة داخلية" /><button type="button" onClick={() => { if (note.trim()) { setSentNote(note.trim()); setNote('') } }}>إرسال</button></div>
            {sentNote && <p className="airtable-internal-note">ملاحظة داخلية: {sentNote}</p>}
          </div>
        </div>
      )}
      {view === 'simulator' && (
        <div className="airtable-simulator">
          <div className="airtable-phone">
            <h2>محاكاة العميل</h2>
            <p className="airtable-empty-state">ابدأ محادثة تجريبية بكتابة رسالة أدناه.</p>
            <div className="airtable-note">
              <input value={customerText} onChange={(event) => setCustomerText(event.target.value)} placeholder="اكتب كعميل…" aria-label="رسالة العميل" />
              <button type="button" onClick={sendCustomer}>إرسال</button>
            </div>
          </div>
          <div className="airtable-panel"><h2>السجل المتصل</h2><p>تظهر التحديثات الجديدة هنا فور بدء المحادثة.</p></div>
        </div>
      )}
      {view === 'performance' && (
        <p className="airtable-empty-state">أضف بيانات فعلية إلى جداولك لعرض ملخص الأداء.</p>
      )}
    </section>
  )
}
