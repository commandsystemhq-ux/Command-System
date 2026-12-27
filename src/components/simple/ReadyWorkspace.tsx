import { useState } from 'react'
import type { CommandSystem } from '../../lib/app/useCommandSystem'
import { respondWithGuardrails } from '../../lib/sandbox/stressTester'
import { CRMWorkspace, OmnichannelSimulator, RecordDrawer } from '../P1Views'
import { UnifiedInboxView } from '../P2Views'
import { NewRecordDialog } from '../NewRecordDialog'
import { BrandMark } from './BrandMark'
import { EngineerChat } from './EngineerChat'
import { SettingsSheet, type SheetPanel } from './SettingsSheet'

type WorkTab = 'customers' | 'messages' | 'try'
type MobilePane = 'assistant' | 'system'

const TABS: ReadonlyArray<{ id: WorkTab; label: string }> = [
  { id: 'customers', label: 'العملاء' },
  { id: 'messages', label: 'الرسائل' },
  { id: 'try', label: 'تجربة' },
]

export function ReadyWorkspace({ system }: { system: CommandSystem }) {
  const [tab, setTab] = useState<WorkTab>('customers')
  const [mobilePane, setMobilePane] = useState<MobilePane>('system')
  const [panel, setPanel] = useState<SheetPanel>(null)
  const [chatKey, setChatKey] = useState(0)
  const [dark, setDark] = useState(true)
  const workspaceKey = `${system.workspace.status}-${system.workspace.organizationId ?? 'no-org'}`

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
            {dark ? '☀' : '☾'}
          </button>
          <button type="button" className="sw-icon-button" onClick={() => setPanel('menu')} aria-label="الإعدادات" aria-haspopup="dialog">
            ⚙️
          </button>
        </div>
      </header>

      <div className="sw-mobile-switch" role="tablist" aria-label="تبديل العرض">
        <button type="button" role="tab" aria-selected={mobilePane === 'assistant'} className={mobilePane === 'assistant' ? 'active' : ''} onClick={() => setMobilePane('assistant')}>المساعد</button>
        <button type="button" role="tab" aria-selected={mobilePane === 'system'} className={mobilePane === 'system' ? 'active' : ''} onClick={() => setMobilePane('system')}>النظام</button>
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
          {tab === 'messages' && <UnifiedInboxView simple demo={system.previewMode} workspace={system.workspace} />}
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
