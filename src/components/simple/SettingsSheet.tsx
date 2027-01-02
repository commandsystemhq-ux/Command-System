import { useState, type FormEvent } from 'react'
import { SUBSCRIPTION_PLANS } from '../../lib/billing/plans'
import type { CommandSystem } from '../../lib/app/useCommandSystem'
import { callP2Api } from '../../lib/p2/live'
import { Dialog } from '../ui'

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
  const [billingProvider, setBillingProvider] = useState<'creem' | 'polar' | 'whop'>('creem')
  const [billingTab, setBillingTab] = useState<'subscription' | 'manual'>('subscription')
  const [selectedPlan, setSelectedPlan] = useState('starter')
  const [paymentMethod, setPaymentMethod] = useState<'instapay' | 'payoneer' | 'bank_transfer'>('instapay')
  const [paymentReference, setPaymentReference] = useState('')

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
        setNotice('اتسجل رقمك. ربط واتساب الرسمي يحتاج مفاتيح الخادم النشطة.')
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
          provider: billingProvider,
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

  const submitManual = async (event: FormEvent) => {
    event.preventDefault()
    const plan = SUBSCRIPTION_PLANS.find((item) => item.id === selectedPlan)
    if (!plan || !paymentReference.trim()) return
    setBusy(true)
    setNotice('')
    try {
      if (live && workspace.client && workspace.organizationId) {
        const { error } = await workspace.client.rpc('submit_manual_payment', {
          p_org_id: workspace.organizationId,
          p_amount_usd: plan.monthlyUsd,
          p_reference: `${paymentMethod}: ${paymentReference.trim()}`,
        })
        if (error) throw new Error('MANUAL_PAYMENT_FAILED')
        setNotice('تم إرسال طلب الاشتراك للمراجعة.')
      } else {
        setNotice('معاينة فقط: لم يُرسل طلب دفع أو يتغير اشتراك حقيقي.')
      }
    } catch {
      setNotice('تعذر إرسال طلب الدفع الآن.')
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
  if (panel === 'billing') {
    return (
      <Dialog open title="اشتراك وفعّل نظامك" description="اختر خطة ومزود الدفع المناسب." onOpenChange={(open) => { if (!open) close() }} className="sw-subscription-dialog">
        <div className="sw-billing-tabs" role="tablist" aria-label="طريقة الاشتراك">
          <button type="button" role="tab" aria-selected={billingTab === 'subscription'} onClick={() => setBillingTab('subscription')}>دفع إلكتروني</button>
          <button type="button" role="tab" aria-selected={billingTab === 'manual'} onClick={() => setBillingTab('manual')}>دفع يدوي</button>
        </div>
        {billingTab === 'subscription' ? <>
          <label className="sw-billing-provider">مزود الدفع
            <select value={billingProvider} onChange={(event) => setBillingProvider(event.target.value as typeof billingProvider)}>
              <option value="creem">Creem.io</option>
              <option value="polar">Polar.sh</option>
              <option value="whop">Whop</option>
            </select>
          </label>
          <ul className="sw-plans">
            {SUBSCRIPTION_PLANS.map((plan) => (
              <li key={plan.id}>
                <div><strong>{PLAN_LABELS[plan.id] ?? plan.name}</strong><span>${plan.monthlyUsd} / شهريًا</span></div>
                <button type="button" className="primary" disabled={busy} onClick={() => void subscribe(plan.id)}>اشترك</button>
              </li>
            ))}
          </ul>
        </> : (
          <form className="sw-manual-billing" onSubmit={(event) => void submitManual(event)}>
            <label>الخطة
              <select value={selectedPlan} onChange={(event) => setSelectedPlan(event.target.value)}>
                {SUBSCRIPTION_PLANS.map((plan) => <option key={plan.id} value={plan.id}>{PLAN_LABELS[plan.id]} — ${plan.monthlyUsd}</option>)}
              </select>
            </label>
            <label>طريقة الدفع
              <select value={paymentMethod} onChange={(event) => setPaymentMethod(event.target.value as typeof paymentMethod)}>
                <option value="instapay">InstaPay</option>
                <option value="payoneer">Payoneer</option>
                <option value="bank_transfer">تحويل بنكي</option>
              </select>
            </label>
            <label>مرجع التحويل
              <input dir="ltr" value={paymentReference} onChange={(event) => setPaymentReference(event.target.value)} placeholder="رقم العملية أو مرجع التحويل" />
            </label>
            <button type="submit" className="primary" disabled={busy || !paymentReference.trim()}>إرسال الطلب</button>
          </form>
        )}
        {notice && <p className="sw-notice" role="status">{notice}</p>}
      </Dialog>
    )
  }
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
      </div>
    </div>
  )
}
