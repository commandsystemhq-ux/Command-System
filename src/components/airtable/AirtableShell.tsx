import { useState } from 'react'
import type { CommandSystem } from '../../lib/app/useCommandSystem'
import { DataGridView } from './DataGridView'
import { AutomationsTab } from './AutomationsTab'
import { InterfacesTab } from './InterfacesTab'
import { FormsTab } from './FormsTab'
import { AssistantDrawer } from './AssistantDrawer'
import './airtable.css'

type TopTab = 'data' | 'automations' | 'interfaces' | 'forms'

const TOP_TABS: ReadonlyArray<{ id: TopTab; label: string }> = [
  { id: 'data', label: 'البيانات' },
  { id: 'automations', label: 'الأتمتة' },
  { id: 'interfaces', label: 'الواجهات' },
  { id: 'forms', label: 'النماذج' },
]

export function AirtableShell({ system }: { system: CommandSystem }) {
  const [tab, setTab] = useState<TopTab>('data')
  const [dark, setDark] = useState(true)
  const [assistantOpen, setAssistantOpen] = useState(false)
  const [entered, setEntered] = useState(system.phase === 'ready')
  const [message, setMessage] = useState('')

  const openBlank = () => setEntered(true)
  const sendWelcome = async () => {
    const text = message.trim()
    if (!text) return
    setMessage('')
    await system.buildSystem('متجر إلكتروني', { businessName: 'نشاطي' })
    setEntered(true)
  }

  if (!entered) {
    return (
      <main className={dark ? 'airtable-app dark' : 'airtable-app'}>
        <section className="airtable-welcome" aria-label="بداية جديدة">
          <div className="airtable-welcome-mark">CS</div>
          <h1>إيه النظام اللي عايز تبنيه؟</h1>
          <p>اكتبلي بإختصار، أو ابدأ بجدول فارغ الآن.</p>
          <div className="airtable-welcome-composer">
            <input
              value={message}
              onChange={(event) => setMessage(event.target.value)}
              onKeyDown={(event) => { if (event.key === 'Enter') void sendWelcome() }}
              placeholder="مثال: ضيف جدول للحجوزات"
              aria-label="رسالة للمساعد"
            />
            <button type="button" onClick={() => void sendWelcome()} disabled={!message.trim()}>إرسال</button>
          </div>
          <button type="button" className="airtable-blank-choice" onClick={openBlank}>
            أو افتح جدول فاضي
          </button>
          <button type="button" className="airtable-welcome-theme" onClick={() => setDark((value) => !value)}>
            {dark ? '☀' : '☾'}
          </button>
        </section>
      </main>
    )
  }

  return (
    <main className={dark ? 'airtable-app dark' : 'airtable-app'}>
      <header className="airtable-topbar">
        <div className="airtable-brand">
          <button type="button" className="airtable-logo" aria-label="Command System">CS</button>
          <button type="button" className="airtable-base-name">اسم الشركة <span>▾</span></button>
        </div>

        <nav className="airtable-tabs" aria-label="التطبيقات">
          {TOP_TABS.map((item) => (
            <button
              type="button"
              key={item.id}
              className={tab === item.id ? 'active' : undefined}
              aria-current={tab === item.id ? 'page' : undefined}
              onClick={() => setTab(item.id)}
            >
              {item.label}
            </button>
          ))}
        </nav>

        <div className="airtable-top-actions">
          <span className="airtable-save">تم الحفظ</span>
          <button type="button" className="airtable-icon" title="تراجع" onClick={() => system.undoLastEdit()} disabled={!system.canUndo}>↩</button>
          <button type="button" className="airtable-icon" title={dark ? 'الوضع الفاتح' : 'الوضع الداكن'} onClick={() => setDark((value) => !value)}>
            {dark ? '☀' : '☾'}
          </button>
          <button type="button" className={assistantOpen ? 'airtable-assistant active' : 'airtable-assistant'} onClick={() => setAssistantOpen((value) => !value)}>
            ✨ المساعد
          </button>
          <button type="button" className="airtable-icon" title="الحساب والخطة">⚙️</button>
          <button type="button" className="airtable-share">مشاركة</button>
        </div>
      </header>

      <div className="airtable-body">
        {tab === 'data' && <DataGridView system={system} />}
        {tab === 'automations' && <AutomationsTab />}
        {tab === 'interfaces' && <InterfacesTab system={system} />}
        {tab === 'forms' && <FormsTab system={system} />}
      </div>

      {assistantOpen && <AssistantDrawer system={system} onClose={() => setAssistantOpen(false)} />}
    </main>
  )
}
