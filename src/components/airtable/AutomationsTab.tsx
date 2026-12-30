import { useState } from 'react'

const AUTOMATIONS = [
  ['رسالة واتساب', 'ترسل ردًا عند استقبال رسالة'],
  ['متابعة عدم الرد', 'تتبع العميل بعد ساعتين'],
  ['تغيير حالة', 'تنقل الفرصة تلقائيًا'],
  ['مجدول', 'تشغيل مهام في وقت محدد'],
  ['حملة تذكير', 'تذكير العملاء بالمواعيد'],
] as const

export function AutomationsTab() {
  const [enabled, setEnabled] = useState<Record<string, boolean>>({ 'رسالة واتساب': true })
  return (
    <section className="airtable-simple-tab" aria-label="الأتمتة">
      <div className="airtable-page-heading">
        <div><span>الأتمتة</span><h1>مهام تعمل بهدوء</h1></div>
        <button type="button" className="airtable-primary">+ أتمتة جديدة</button>
      </div>
      <div className="airtable-two-column">
        <div className="airtable-panel">
          <h2>الأتمتة</h2>
          {AUTOMATIONS.map(([name, detail]) => (
            <button type="button" className="airtable-automation-row" key={name} onClick={() => setEnabled((current) => ({ ...current, [name]: !current[name] }))}>
              <span><strong>{name}</strong><small>{detail}</small></span>
              <i className={enabled[name] ? 'switch on' : 'switch'} aria-label={enabled[name] ? 'مفعلة' : 'متوقفة'} />
            </button>
          ))}
        </div>
        <div className="airtable-panel">
          <h2>التكاملات والربط</h2>
          <div className="airtable-integration-grid">
            {['WhatsApp', 'Instagram', 'Salla / Zid / Shopify', 'TikTok / Snap / Meta', 'Webhooks'].map((name) => (
              <div className="airtable-integration" key={name}>
                <span><i className="status-dot" />{name}</span>
                <button type="button">ربط</button>
              </div>
            ))}
          </div>
        </div>
      </div>
    </section>
  )
}
