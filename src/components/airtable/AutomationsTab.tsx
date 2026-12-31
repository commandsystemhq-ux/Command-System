import { useState } from 'react'

const AUTOMATIONS = [
  ['رسالة واتساب', 'ترسل ردًا عند استقبال رسالة'],
  ['متابعة عدم الرد', 'تتبع العميل بعد ساعتين'],
  ['تغيير حالة', 'تنقل الفرصة تلقائيًا'],
  ['مجدول', 'تشغيل مهام في وقت محدد'],
  ['حملة تذكير', 'تذكير العملاء بالمواعيد'],
] as const

export function AutomationsTab() {
  const [automations, setAutomations] = useState<Array<readonly [string, string]>>([...AUTOMATIONS])
  const [enabled, setEnabled] = useState<Record<string, boolean>>({ 'رسالة واتساب': true })
  const [subTab, setSubTab] = useState<'editor' | 'integrations' | 'runs'>('editor')
  const [selected, setSelected] = useState('رسالة واتساب')
  const [testing, setTesting] = useState(false)
  const [testDone, setTestDone] = useState(false)
  const [creating, setCreating] = useState(false)
  const [newName, setNewName] = useState('')
  const [connected, setConnected] = useState<Set<string>>(new Set())
  const addAutomation = () => {
    const name = newName.trim()
    if (!name) return
    setAutomations((current) => [...current, [name, 'أتمتة جديدة'] as const])
    setEnabled((current) => ({ ...current, [name]: false }))
    setSelected(name)
    setNewName('')
    setCreating(false)
  }
  const runTest = () => {
    setTesting(true)
    setTestDone(false)
    window.setTimeout(() => { setTesting(false); setTestDone(true) }, 650)
  }
  return (
    <section className="airtable-simple-tab" aria-label="الأتمتة">
      <div className="airtable-page-heading">
        <div><span>الأتمتة</span><h1>مهام تعمل بهدوء</h1></div>
        <button type="button" className="airtable-primary" onClick={() => setCreating((value) => !value)}>+ أتمتة جديدة</button>
      </div>
      {creating && <form className="airtable-new-automation" onSubmit={(event) => { event.preventDefault(); addAutomation() }}>
        <input autoFocus value={newName} onChange={(event) => setNewName(event.target.value)} aria-label="اسم الأتمتة الجديدة" placeholder="اسم الأتمتة" />
        <button type="submit" className="airtable-primary" disabled={!newName.trim()}>إنشاء</button>
        <button type="button" className="airtable-secondary" onClick={() => setCreating(false)}>إلغاء</button>
      </form>}
      <div className="airtable-automation-layout">
        <aside className="airtable-panel automation-list">
          <h2>الأتمتة</h2>
          {automations.map(([name, detail]) => (
            <button type="button" className={selected === name ? 'airtable-automation-row active' : 'airtable-automation-row'} key={name} onClick={() => setSelected(name)}>
              <span><strong>{name}</strong><small>{detail}</small></span>
              <i className={enabled[name] ? 'switch on' : 'switch'} onClick={(event) => { event.stopPropagation(); setEnabled((current) => ({ ...current, [name]: !current[name] })) }} aria-label={enabled[name] ? 'مفعلة' : 'متوقفة'} />
            </button>
          ))}
        </aside>
        <div className="airtable-panel automation-builder">
          <div className="airtable-interface-switcher">
            <button type="button" className={subTab === 'editor' ? 'active' : undefined} onClick={() => setSubTab('editor')}>المحرّر البسيط</button>
            <button type="button" className={subTab === 'integrations' ? 'active' : undefined} onClick={() => setSubTab('integrations')}>التكاملات</button>
            <button type="button" className={subTab === 'runs' ? 'active' : undefined} onClick={() => setSubTab('runs')}>سجل التشغيل</button>
          </div>
          {subTab === 'editor' && (
            <>
              <div className="airtable-flow-step"><span>عندما يحدث</span><strong>وصول رسالة واردة</strong><button type="button">تغيير</button></div>
              <i className="airtable-flow-line" />
              <div className="airtable-flow-step"><span>إذا</span><strong>لم تُرد خلال ساعتين</strong><button type="button">تغيير</button></div>
              <i className="airtable-flow-line" />
              <div className="airtable-flow-step"><span>نفّذ</span><strong>إرسال رسالة واتساب</strong><button type="button">تغيير</button></div>
              <div className="airtable-flow-actions"><button type="button" className="airtable-secondary" onClick={runTest}>{testing ? 'جارٍ الاختبار…' : 'اختبار الأتمتة'}</button>{testDone && <span>✓ اجتازت الخطوات الثلاثة</span>}</div>
            </>
          )}
          {subTab === 'integrations' && <div className="airtable-integration-grid">
            {['WhatsApp Cloud API', 'Instagram', 'Salla / Zid / Shopify', 'TikTok / Snap / Meta', 'Webhooks'].map((name) => (
              <div className="airtable-integration" key={name}><span><i className={connected.has(name) ? 'status-dot connected' : 'status-dot'} />{name}</span><button type="button" aria-pressed={connected.has(name)} onClick={() => setConnected((current) => {
                const next = new Set(current)
                if (next.has(name)) next.delete(name); else next.add(name)
                return next
              })}>{connected.has(name) ? 'مرتبط' : 'ربط'}</button></div>
            ))}
          </div>}
          {subTab === 'runs' && <div className="airtable-run-log"><strong>آخر تشغيل</strong><span>نجح قبل 4 دقائق · 3 خطوات مكتملة</span></div>}
        </div>
      </div>
    </section>
  )
}
