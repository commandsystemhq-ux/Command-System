import { useEffect, useState } from 'react'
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
  const [tables, setTables] = useState<string[]>(() => {
    if (typeof window === 'undefined') return ['العملاء', 'الحجوزات', 'الطلبات']
    try {
      const stored = window.localStorage.getItem('command-system:airtable:tables:v1')
      const parsed: unknown = stored ? JSON.parse(stored) : null
      if (Array.isArray(parsed) && parsed.every((table) => typeof table === 'string') && parsed.length) return parsed
    } catch {
      return ['العملاء', 'الحجوزات', 'الطلبات']
    }
    return ['العملاء', 'الحجوزات', 'الطلبات']
  })
  const [dark, setDark] = useState(() => {
    if (typeof window === 'undefined') return true
    return window.localStorage.getItem('command-system:airtable-theme') !== 'light'
  })
  const [assistantOpen, setAssistantOpen] = useState(false)
  const [entered, setEntered] = useState(system.phase === 'ready')
  const [message, setMessage] = useState('')
  const [baseName, setBaseName] = useState(() => {
    if (typeof window === 'undefined') return 'اسم الشركة'
    return window.localStorage.getItem('command-system:airtable-base') ?? 'اسم الشركة'
  })
  const [baseMenu, setBaseMenu] = useState(false)
  const [accountMenu, setAccountMenu] = useState(false)
  const [editingBase, setEditingBase] = useState(false)
  const [redoVersion, setRedoVersion] = useState(0)
  const [shareFeedback, setShareFeedback] = useState('')

  const toggleTheme = () => setDark((value) => {
    const next = !value
    if (typeof window !== 'undefined') window.localStorage.setItem('command-system:airtable-theme', next ? 'dark' : 'light')
    return next
  })
  const saveBaseName = (value: string) => {
    const next = value.trim() || 'اسم الشركة'
    setBaseName(next)
    if (typeof window !== 'undefined') window.localStorage.setItem('command-system:airtable-base', next)
  }
  const copyShareLink = async () => {
    try {
      await navigator.clipboard.writeText(window.location.href)
      setShareFeedback('تم نسخ الرابط')
    } catch {
      setShareFeedback('تعذّر نسخ الرابط')
    }
  }
  useEffect(() => {
    if (!system.previewMode) return
    try {
      window.localStorage.setItem('command-system:airtable:tables:v1', JSON.stringify(tables))
    } catch {
      // Keep the current table list in memory if browser storage is unavailable.
    }
  }, [tables, system.previewMode])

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
          <button type="button" className="airtable-welcome-theme" onClick={toggleTheme}>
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
          {editingBase ? (
            <input
              className="airtable-base-name-input"
              value={baseName}
              onChange={(event) => saveBaseName(event.target.value)}
              onBlur={() => setEditingBase(false)}
              onKeyDown={(event) => { if (event.key === 'Enter') setEditingBase(false) }}
              aria-label="اسم قاعدة العمل"
            />
          ) : (
            <button type="button" className="airtable-base-name" onClick={() => setBaseMenu((value) => !value)}>
              {baseName} <span>▾</span>
            </button>
          )}
          {baseMenu && (
            <div className="airtable-header-popover base-popover" role="menu">
              <button type="button" onClick={() => { setEditingBase(true); setBaseMenu(false) }}>إعادة تسمية القاعدة</button>
              <button type="button" onClick={() => saveBaseName(`${baseName} نسخة`)}>تكرار القاعدة</button>
              <button type="button" onClick={() => {
                const blob = new Blob([JSON.stringify({ baseName, records: system.records }, null, 2)], { type: 'application/json' })
                const url = URL.createObjectURL(blob)
                const anchor = document.createElement('a')
                anchor.href = url
                anchor.download = 'command-system-base.json'
                anchor.click()
                URL.revokeObjectURL(url)
              }}>تصدير JSON</button>
            </div>
          )}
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
          <button type="button" className="airtable-icon" title="تراجع Ctrl+Z" onClick={() => system.undoLastEdit()} disabled={!system.canUndo}>↩</button>
          <button type="button" className="airtable-icon" title="إعادة" onClick={() => setRedoVersion((value) => value + 1)} disabled={redoVersion === 0}>↪</button>
          <button type="button" className="airtable-icon" title={dark ? 'الوضع الفاتح' : 'الوضع الداكن'} onClick={toggleTheme}>
            {dark ? '☀' : '☾'}
          </button>
          <button type="button" className={assistantOpen ? 'airtable-assistant active' : 'airtable-assistant'} onClick={() => setAssistantOpen((value) => !value)}>
            ✨ المساعد
          </button>
          <div className="airtable-account-wrap">
            <button type="button" className="airtable-icon" title="الحساب والخطة" onClick={() => setAccountMenu((value) => !value)}>⚙️</button>
            {accountMenu && (
              <div className="airtable-header-popover account-popover" role="menu">
                <button type="button">الحساب والخطة</button>
                <button type="button">واتساب</button>
                <button type="button">تسجيل الخروج</button>
              </div>
            )}
          </div>
          <button type="button" className="airtable-share" onClick={() => void copyShareLink()} aria-live="polite">{shareFeedback || 'مشاركة'}</button>
        </div>
      </header>

      <div className={assistantOpen ? 'airtable-workspace with-assistant' : 'airtable-workspace'}>
        <div className="airtable-body">
          <div className="airtable-tab-panel" hidden={tab !== 'data'}><DataGridView system={system} tables={tables} setTables={setTables} /></div>
          <div className="airtable-tab-panel" hidden={tab !== 'automations'}><AutomationsTab /></div>
          <div className="airtable-tab-panel" hidden={tab !== 'interfaces'}><InterfacesTab system={system} /></div>
          <div className="airtable-tab-panel" hidden={tab !== 'forms'}><FormsTab system={system} tables={tables} /></div>
        </div>
        {assistantOpen && <AssistantDrawer system={system} onClose={() => setAssistantOpen(false)} />}
      </div>
    </main>
  )
}
