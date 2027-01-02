import { useEffect, useState, type FormEvent } from 'react'
import type { CommandSystem } from '../../lib/app/useCommandSystem'
import { Sun, Moon, Settings, Database } from 'lucide-react'
import { respondWithGuardrails } from '../../lib/sandbox/stressTester'
import { CRMWorkspace, OmnichannelSimulator, RecordDrawer } from '../P1Views'
import { NewRecordDialog } from '../NewRecordDialog'
import { BrandMark } from './BrandMark'
import { EngineerChat } from './EngineerChat'
import { SettingsSheet, type SheetPanel } from './SettingsSheet'

type WorkTab = 'try' | 'customers' | 'whatsapp'
type MobilePane = 'assistant' | 'system'

const TABS: ReadonlyArray<{ id: WorkTab; label: string }> = [
  { id: 'try', label: 'تجربة المحادثة' },
  { id: 'customers', label: 'العملاء' },
  { id: 'whatsapp', label: 'ربط واتساب' },
]

export function ReadyWorkspace({ system, onOpenFullWorkspace }: {
  system: CommandSystem
  onOpenFullWorkspace: () => void
}) {
  const [tab, setTab] = useState<WorkTab>('try')
  const [mobilePane, setMobilePane] = useState<MobilePane>('system')
  const [panel, setPanel] = useState<SheetPanel>(null)
  const [chatKey, setChatKey] = useState(0)
  const [dark, setDark] = useState(true)
  const [whatsappPhone, setWhatsappPhone] = useState('')
  const [whatsappNotice, setWhatsappNotice] = useState('')
  const [whatsappBusy, setWhatsappBusy] = useState(false)
  const workspaceKey = `${system.workspace.status}-${system.workspace.organizationId ?? 'no-org'}`
  useEffect(() => {
    document.documentElement.dataset.uiTheme = dark ? 'dark' : 'light'
  }, [dark])

  const saveWhatsapp = async (event: FormEvent) => {
    event.preventDefault()
    const number = whatsappPhone.trim()
    if (!number) return
    setWhatsappBusy(true)
    setWhatsappNotice('')
    try {
      if (system.workspace.status === 'ready'
        && system.workspace.client
        && system.workspace.organizationId) {
        const { error } = await system.workspace.client.rpc('upsert_whatsapp_channel', {
          p_org_id: system.workspace.organizationId,
          p_name: 'واتساب النشاط',
          p_phone_number: number,
        })
        if (error) throw new Error('WHATSAPP_SAVE_FAILED')
        setWhatsappNotice('حُفظ رقم واتساب نشاطك. ربط مزوّد الخدمة يحتاج مفاتيح الخادم النشطة.')
      } else {
        setWhatsappNotice('أُدخل الرقم للتجربة فقط ولم يُرسل إلى خدمة خارجية.')
      }
    } catch {
      setWhatsappNotice('تعذر حفظ الرقم الآن.')
    } finally {
      setWhatsappBusy(false)
    }
  }

  return (
    <div className={dark ? 'sw-app dark' : 'sw-app'}>
      <header className="sw-topbar">
        <BrandMark size="sm" />
        <nav className="sw-tabs" aria-label="الأقسام">
          {TABS.map((item) => (
            <button
              type="button"
              key={item.id}
              className={tab === item.id ? 'active' : ''}
              aria-current={tab === item.id ? 'page' : undefined}
              onClick={() => { setTab(item.id); setMobilePane('system') }}
            >
              {item.label}
            </button>
          ))}
        </nav>
        <div className="sw-top-actions">
          <button
            type="button"
            className="sw-icon-button"
            onClick={() => setDark((value) => !value)}
            aria-label={dark ? 'الوضع الفاتح' : 'الوضع الداكن'}
          >
            {dark ? <Sun size={16} strokeWidth={1.75} /> : <Moon size={16} strokeWidth={1.75} />}
          </button>
          <button type="button" className="sw-icon-button" onClick={() => setPanel('menu')} aria-label="الإعدادات" aria-haspopup="dialog">
            <Settings size={16} strokeWidth={1.75} />
          </button>
        </div>
      </header>

      <div className="sw-mobile-switch" role="tablist" aria-label="تبديل العرض">
        <button type="button" role="tab" aria-selected={mobilePane === 'assistant'} className={mobilePane === 'assistant' ? 'active' : ''} onClick={() => setMobilePane('assistant')}>المساعد</button>
        <button type="button" role="tab" aria-selected={mobilePane === 'system'} className={mobilePane === 'system' ? 'active' : ''} onClick={() => setMobilePane('system')}>النظام</button>
      </div>
      <div className="sw-trial-bar">
        <button type="button" className="sw-full-workspace" onClick={onOpenFullWorkspace}>
          <Database size={16} strokeWidth={1.75} />
          فتح لوحة البيانات الكاملة
        </button>
        <button type="button" className="sw-subscribe" onClick={() => setPanel('billing')}>
          اشترك وفعّل نظامك
        </button>
      </div>

      <div className="sw-split">
        <aside className={mobilePane === 'assistant' ? 'sw-pane sw-chat-pane active' : 'sw-pane sw-chat-pane'}>
          <EngineerChat key={chatKey} system={system} onOpenPanel={setPanel} />
        </aside>
        <section className={mobilePane === 'system' ? 'sw-pane sw-work-pane active' : 'sw-pane sw-work-pane'}>
          {tab === 'customers' && (
            <CRMWorkspace
              simple
              key={workspaceKey}
              records={system.records}
              activities={system.events}
              stages={system.stageLabels}
              fields={system.blueprint.crm.fields}
              onMove={system.moveRecord}
              onOpen={system.setActiveRecord}
              onAdd={() => system.setAddingRecord(true)}
              workspace={system.workspace}
              loadNotice={system.crmNotice}
              onMerged={system.reloadPersistedRecords}
            />
          )}
          {tab === 'whatsapp' && (
            <section className="sw-whatsapp-connect" aria-label="ربط واتساب">
              <header>
                <h2>ربط واتساب الرسمي</h2>
                <p>أدخل رقم النشاط فقط. لن تُرسل رسائل حقيقية من هذه التجربة.</p>
              </header>
              <form onSubmit={(event) => void saveWhatsapp(event)}>
                <label>رقم واتساب
                  <input dir="ltr" inputMode="tel" value={whatsappPhone} onChange={(event) => setWhatsappPhone(event.target.value)} placeholder="+966 5x xxx xxxx" aria-label="رقم واتساب" />
                </label>
                <button type="submit" className="sw-subscribe" disabled={whatsappBusy || !whatsappPhone.trim()}>
                  حفظ رقم النشاط
                </button>
              </form>
              {whatsappNotice && <p className="sw-notice" role="status">{whatsappNotice}</p>}
            </section>
          )}
          {tab === 'try' && (
            <OmnichannelSimulator
              simple
              records={system.records}
              stages={system.stageLabels}
              fields={system.blueprint.crm.fields}
              onSend={system.sendSimulatorMessage}
              respond={(text) => respondWithGuardrails(system.blueprint, text)}
            />
          )}
        </section>
      </div>

      <SettingsSheet system={system} panel={panel} onPanel={setPanel} onNewChat={() => setChatKey((value) => value + 1)} />
      <RecordDrawer
        key={system.activeRecord?.id ?? 'record-drawer'}
        record={system.activeRecord}
        events={system.events}
        stages={system.stageLabels}
        fields={system.blueprint.crm.fields}
        onClose={() => system.setActiveRecord(null)}
        onAddNote={system.addNote}
        onSave={(recordId, title, data) => {
          system.setRecords((current) => current.map((record) => record.id === recordId ? { ...record, title, data } : record))
          system.addEvent({ recordId, actor: 'system', type: 'تحديث سجل', content: 'تم تحديث بيانات السجل.', channel: system.activeRecord?.channel ?? 'manual' })
        }}
        onSaveBooking={system.saveBooking}
      />
      {system.addingRecord && (
        <NewRecordDialog fields={system.blueprint.crm.fields} onClose={() => system.setAddingRecord(false)} onSave={system.addRecord} />
      )}
    </div>
  )
}
