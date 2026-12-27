import { useState, type FormEvent } from 'react'
import { SUBSCRIPTION_PLANS } from '../../lib/billing/plans'
import type { CommandSystem } from '../../lib/app/useCommandSystem'
import { callP2Api } from '../../lib/p2/live'

export type SheetPanel = 'menu' | 'whatsapp' | 'billing' | null

const PLAN_LABELS: Record<string, string> = { starter: 'الأساسية', growth: 'النمو', pro: 'الاحترافية' }

export function SettingsSheet({ system, panel, onPanel, onNewChat }: {
  system: CommandSystem
  panel: SheetPanel
  onPanel: (panel: SheetPanel) => void
  onNewChat: () => void
}) {
  const workspace = system.workspace
  const live = workspace.status === 'ready' && Boolean(workspace.client && workspace.organizationId)
  const [phone, setPhone] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)

  const close = () => {
    setNotice('')
    onPanel(null)
  }

  const saveWhatsapp = async (event: FormEvent) => {
    event.preventDefault()
    const number = phone.trim()
    if (!number) return
    setBusy(true)
    setNotice('')
    try {
      if (live && workspace.client && workspace.organizationId) {
        const { error } = await workspace.client.rpc('upsert_whatsapp_channel', {
          p_org_id: workspace.organizationId,
          p_name: 'واتساب النشاط',
          p_phone_number: number,
        })
        if (error) throw new Error('SAVE_FAILED')
        setNotice('اتسجّل رقمك ✅ هنكمل ربطه بواتساب الرسمي ونبلغك أول ما يبقى جاهز.')
      } else {
        setNotice('ده وضع تجريبي، الرقم ما اتحفظش. بعد تسجيل الدخول هتقدر تربط رقمك فعلًا.')
      }
    } catch {
      setNotice('معرفتش أحفظ الرقم دلوقتي. جرّب تاني بعد لحظة.')
    } finally {
      setBusy(false)
    }
  }

  const subscribe = async (planId: string) => {
    setBusy(true)
    setNotice('')
    try {
      if (live && workspace.accessToken && workspace.organizationId) {
        const result = await callP2Api<{ checkoutUrl: string }>('/api/billing/checkout', workspace.accessToken, {
          organizationId: workspace.organizationId,
          provider: 'creem',
          productType: 'subscription',
          productId: planId,
        })
        window.location.assign(result.checkoutUrl)
      } else {
        setNotice('ده وضع تجريبي. بعد تسجيل الدخول هتقدر تشترك من هنا.')
      }
    } catch {
      setNotice('معرفتش أفتح صفحة الاشتراك دلوقتي. جرّب تاني بعد لحظة.')
    } finally {
      setBusy(false)
    }
  }

  const signOut = async () => {
    try {
      await workspace.client?.auth.signOut()
    } finally {
      close()
    }
  }

  if (!panel) return null
  return (
    <div className="sw-backdrop" onClick={close} role="presentation">
      <div className={panel === 'menu' ? 'sw-popover' : 'sw-sheet'} onClick={(event) => event.stopPropagation()} role="dialog" aria-label="الإعدادات">
        {panel === 'menu' && (
          <ul className="sw-menu">
            <li><button type="button" onClick={() => onPanel('whatsapp')}>ربط واتساب</button></li>
            <li><button type="button" onClick={() => onPanel('billing')}>الاشتراك</button></li>
            <li><button type="button" onClick={() => { onNewChat(); close() }}>محادثة جديدة</button></li>
            <li><button type="button" onClick={() => void signOut()}>تسجيل الخروج</button></li>
          </ul>
        )}
        {panel === 'whatsapp' && (
          <form onSubmit={(event) => void saveWhatsapp(event)}>
            <h2>ربط واتساب</h2>
            <p>اكتب رقم واتساب نشاطك وأنا أكمّل الباقي.</p>
            <input
              dir="ltr"
              inputMode="tel"
              value={phone}
              onChange={(event) => setPhone(event.target.value)}
              placeholder="+966 5x xxx xxxx"
              aria-label="رقم واتساب"
              maxLength={24}
            />
            <div className="sw-sheet-actions">
              <button type="submit" className="primary" disabled={busy || !phone.trim()}>حفظ الرقم</button>
              <button type="button" onClick={close}>إغلاق</button>
            </div>
            {notice && <p className="sw-notice" role="status">{notice}</p>}
          </form>
        )}
        {panel === 'billing' && (
          <div>
            <h2>الاشتراك</h2>
            <ul className="sw-plans">
              {SUBSCRIPTION_PLANS.map((plan) => (
                <li key={plan.id}>
                  <div><strong>{PLAN_LABELS[plan.id] ?? plan.name}</strong><span>${plan.monthlyUsd} / شهريًا</span></div>
                  <button type="button" className="primary" disabled={busy} onClick={() => void subscribe(plan.id)}>اشترك</button>
                </li>
              ))}
            </ul>
            <div className="sw-sheet-actions"><button type="button" onClick={close}>إغلاق</button></div>
            {notice && <p className="sw-notice" role="status">{notice}</p>}
          </div>
        )}
      </div>
    </div>
  )
}
