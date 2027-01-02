import { useState } from 'react'
import { Play } from 'lucide-react'
import { executeAirtableOperation, type AirtableStoreContext } from '../../lib/airtable/store'
import { EmptyState, Tabs } from '../ui'

const TRIGGERS = [
  'record_created','record_updated','record_matches_conditions','record_enters_view',
  'form_submitted','scheduled_time','webhook_received','button_clicked',
] as const

const ACTIONS = [
  'create_record','update_record','find_records','send_email','send_whatsapp',
  'http_request','slack_message','run_script',
] as const

export function AutomationsTab({
  baseId,
  storeContext,
}: {
  baseId: string
  storeContext: AirtableStoreContext
}) {
  const [automations, setAutomations] = useState<Array<{ id: string; name: string; trigger: typeof TRIGGERS[number]; action: typeof ACTIONS[number] }>>([])
  const [subTab, setSubTab] = useState<'editor' | 'integrations' | 'runs'>('editor')
  const [selected, setSelected] = useState('')
  const [creating, setCreating] = useState(false)
  const [newName, setNewName] = useState('')
  const [automationError, setAutomationError] = useState('')
  const addAutomation = async () => {
    const name = newName.trim()
    if (!name) return
    setAutomationError('')
    const temporaryId = crypto.randomUUID()
    setAutomations((current) => [...current, { id: temporaryId, name, trigger: 'record_created', action: 'update_record' }])
    setSelected(temporaryId)
    setNewName('')
    setCreating(false)
    try {
      const id = await executeAirtableOperation(storeContext, 'create_at_automation', {
        p_base_id: baseId,
        p_table_id: null,
        p_name: name,
        p_description: null,
        p_trigger_type: 'record_created',
        p_trigger_config: {},
        p_steps: [{ id: 'step1', action: 'update_record', config: {} }],
      }, baseId)
      setAutomations((current) => current.map((item) => item.id === temporaryId ? { ...item, id } : item))
      setSelected(id)
    } catch {
      setAutomations((current) => current.filter((item) => item.id !== temporaryId))
      setSelected('')
      setAutomationError('تعذّر حفظ الأتمتة. تحقّق من الاتصال والصلاحيات ثم أعد المحاولة.')
    }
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
      {automationError && <p className="airtable-error" role="alert">{automationError}</p>}
      <div className="airtable-automation-layout">
        <aside className="airtable-panel automation-list">
          <h2>الأتمتة</h2>
          {automations.map((automation) => (
            <button type="button" className={selected === automation.id ? 'airtable-automation-row active' : 'airtable-automation-row'} key={automation.id} onClick={() => setSelected(automation.id)}>
              <span><strong>{automation.name}</strong><small>{automation.trigger}</small></span>
              <small className="airtable-not-configured">غير مهيأة</small>
            </button>
          ))}
          {!automations.length && <EmptyState title="لا توجد أتمتة بعد" description="أنشئ أتمتة جديدة لتبدأ." icon={Play} />}
        </aside>
        <div className="airtable-panel automation-builder">
          <div className="airtable-automation-tabs">
            <Tabs
              listOnly
              value={subTab}
              onValueChange={(value) => setSubTab(value as typeof subTab)}
              ariaLabel="أقسام الأتمتة"
              items={[
                { value: 'editor', label: 'المحرّر البسيط', content: null },
                { value: 'integrations', label: 'التكاملات', content: null },
                { value: 'runs', label: 'سجل التشغيل', content: null },
              ]}
            />
          </div>
          {subTab === 'editor' && (
            <>
              <div className="airtable-flow-step"><span>عندما يحدث</span>
                <select aria-label="مشغل الأتمتة" value={automations.find((item) => item.id === selected)?.trigger ?? 'record_created'} onChange={(event) => {
                  const trigger = event.target.value as typeof TRIGGERS[number]
                  setAutomations((current) => current.map((item) => item.id === selected ? { ...item, trigger } : item))
                }}>{TRIGGERS.map((trigger) => <option key={trigger}>{trigger}</option>)}</select>
              </div>
              <i className="airtable-flow-line" />
              <div className="airtable-flow-step"><span>الخطوة</span><strong>حد 100 تكرار كحد أقصى</strong></div>
              <i className="airtable-flow-line" />
              <div className="airtable-flow-step"><span>نفّذ</span>
                <select aria-label="إجراء الأتمتة" value={automations.find((item) => item.id === selected)?.action ?? 'update_record'} onChange={(event) => {
                  const action = event.target.value as typeof ACTIONS[number]
                  setAutomations((current) => current.map((item) => item.id === selected ? { ...item, action } : item))
                }}>{ACTIONS.map((action) => <option key={action}>{action}</option>)}</select>
              </div>
              <p className="airtable-not-configured" role="status">الإعدادات هنا غير محفوظة، وتشغيل خطوات الأتمتة غير متاح بعد.</p>
              <div className="airtable-flow-actions"><button type="button" className="airtable-secondary" disabled><Play size={14} aria-hidden="true" /> الاختبار غير متاح</button></div>
            </>
          )}
          {subTab === 'integrations' && <div className="airtable-integration-grid">
            {['WhatsApp Cloud API', 'Instagram', 'Salla / Zid / Shopify', 'TikTok / Snap / Meta', 'Webhooks'].map((name) => (
              <div className="airtable-integration" key={name}><span><i className="status-dot" aria-hidden="true" />{name}</span><small className="airtable-not-configured">غير متصل / غير مهيأ</small></div>
            ))}
          </div>}
          {subTab === 'runs' && <EmptyState title="لا توجد سجلات تشغيل" description="ستظهر نتائج التشغيل هنا عند توفر سجل فعلي." icon={Play} />}
        </div>
      </div>
    </section>
  )
}
