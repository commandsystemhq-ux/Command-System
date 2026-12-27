import { useEffect, useState, type FormEvent } from 'react'
import { SUBSCRIPTION_PLANS, TOKEN_TOPUP_PACKS } from '../lib/billing/plans'
import './P2Views.css'

type UiMode = 'shadow' | 'autopilot' | 'human_takeover'
type PaymentMethod = 'instapay' | 'payoneer' | 'bank_transfer'

const INBOX_CONTACTS = [
  { id: 'reem', name: 'ريم العتيبي', phone: '+966 55 210 3010', score: 88, temperature: 'hot', dialect: 'نجدي', agent: 'Sales', unread: 2 },
  { id: 'khaled', name: 'خالد منصور', phone: '+966 54 733 4210', score: 58, temperature: 'warm', dialect: 'حجازي', agent: 'Booking', unread: 1 },
  { id: 'noura', name: 'نورة سالم', phone: '+966 50 612 8472', score: 24, temperature: 'cold', dialect: 'إنجليزي', agent: 'Support', unread: 0 },
] as const

const MODE_LABELS: Record<UiMode, string> = {
  shadow: 'Shadow · مراجعة قبل الإرسال',
  autopilot: 'Auto-Pilot · إرسال تلقائي',
  human_takeover: 'Human Takeover · بيد الفريق',
}

export function UnifiedInboxView({ demo }: { demo: boolean }) {
  const [contactId, setContactId] = useState<string>(INBOX_CONTACTS[0].id)
  const [mode, setMode] = useState<UiMode>('shadow')
  const [draft, setDraft] = useState('أهلًا ريم، المنتج متوفر ويسعدنا مساعدتك في اختيار المقاس المناسب. هل تفضلين الاستلام أم التوصيل؟')
  const [draftStatus, setDraftStatus] = useState<'waiting' | 'approved' | 'dismissed'>('waiting')
  const [takeoverRemainingSeconds, setTakeoverRemainingSeconds] = useState<number | null>(null)
  const takeoverActive = takeoverRemainingSeconds !== null && takeoverRemainingSeconds > 0
  const displayedMode = mode === 'human_takeover' && takeoverRemainingSeconds === 0 ? 'shadow' : mode
  const contact = INBOX_CONTACTS.find((item) => item.id === contactId) ?? INBOX_CONTACTS[0]

  useEffect(() => {
    if (!takeoverActive) return
    const timer = window.setInterval(() => {
      setTakeoverRemainingSeconds((remaining) =>
        remaining === null ? null : Math.max(0, remaining - 1))
    }, 1_000)
    return () => window.clearInterval(timer)
  }, [takeoverActive])

  const changeMode = (nextMode: UiMode) => {
    setMode(nextMode)
    setTakeoverRemainingSeconds(nextMode === 'human_takeover' ? 30 * 60 : null)
  }

  return (
    <div className="p2-screen inbox-screen">
      <div className="p2-screen-heading">
        <div><span className="eyebrow">WHATSAPP CLOUD API</span><h2>صندوق الوارد الموحد</h2></div>
        <span className={demo ? 'p2-demo-badge' : 'p2-connected-badge'}>{demo ? 'معاينة تجريبية · بيانات محلية' : 'جاهز لإعداد الربط الخادمي'}</span>
      </div>
      <div className="inbox-layout">
        <section className="card inbox-contact-list" aria-label="المحادثات">
          <div className="p2-section-heading"><h3>المحادثات</h3><span>3 نشطة</span></div>
          {INBOX_CONTACTS.map((item) => (
            <button
              className={`inbox-contact ${contactId === item.id ? 'selected' : ''}`}
              key={item.id}
              onClick={() => {
                setContactId(item.id)
                setDraftStatus('waiting')
                setDraft(`أهلًا ${item.name}، شكرًا لتواصلك معنا. يسعدنا تقديم المساعدة لك.`)
              }}
            >
              <span className="contact-avatar">{item.name.slice(0, 1)}</span>
              <span className="contact-copy"><strong>{item.name}</strong><small>{item.phone}</small><small>آخر رسالة · قبل {item.id === 'reem' ? 'دقيقتين' : '١٢ دقيقة'}</small></span>
              <span className={`lead-score ${item.temperature}`}><strong>{item.score}</strong><small>{item.temperature === 'hot' ? '🔥 ساخن' : item.temperature === 'warm' ? 'دافئ' : 'بارد'}</small></span>
              {item.unread > 0 && <span className="unread-count">{item.unread}</span>}
            </button>
          ))}
        </section>

        <section className="card inbox-thread">
          <header className="thread-header">
            <span className="contact-avatar">{contact.name.slice(0, 1)}</span>
            <div><strong>{contact.name}</strong><small dir="ltr">{contact.phone}</small></div>
            <span className="dialect-pill">{contact.dialect}</span>
            <span className="agent-pill">{contact.agent}</span>
          </header>
          {displayedMode === 'human_takeover' && <div className="escalation-banner"><strong>تحتاج هذه المحادثة إلى تدخل بشري</strong><span>تم إيقاف الإرسال الآلي لحماية تجربة العميل.</span></div>}
          <div className="thread-messages">
            <div className="thread-message incoming">هل المنتج متوفر؟ وأحتاج أعرف السعر والتوصيل. <small>10:24</small></div>
            <div className="thread-message outgoing">أكيد، يسعدنا مساعدتك. <small>10:25 · ✓✓</small></div>
            <div className="voice-note-card">
              <div className="p2-section-heading"><strong>رسالة صوتية · 0:08</strong><span>لهجة {contact.dialect}</span></div>
              <audio controls preload="none" src="data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YQAAAAA=" aria-label="تشغيل رسالة صوتية تجريبية" />
              <p>التفريغ التجريبي: «أبغى أعرف إذا فيه توصيل للرياض»</p>
            </div>
            <div className="thread-message incoming">وبرضه هل فيه توصيل للرياض؟ <small>10:31</small></div>
          </div>
          <div className="thread-controls">
            <label>وضع التحكم
              <select value={displayedMode} onChange={(event) => changeMode(event.target.value as UiMode)}>
                <option value="shadow">Shadow</option>
                <option value="autopilot">Auto-Pilot</option>
                <option value="human_takeover">Human Takeover</option>
              </select>
            </label>
            <span className={`mode-description mode-${displayedMode}`}>{MODE_LABELS[displayedMode]}</span>
            {displayedMode === 'human_takeover' && takeoverRemainingSeconds !== null && <span className="handback-timer">عودة تلقائية خلال {Math.ceil(takeoverRemainingSeconds / 60)} دقيقة</span>}
          </div>
          {displayedMode === 'shadow' && draftStatus === 'waiting' && (
            <div className="draft-box">
              <div className="p2-section-heading"><strong>اقتراح Co-Pilot</strong><span>مراجعة قبل الإرسال</span></div>
              <textarea value={draft} onChange={(event) => setDraft(event.target.value)} aria-label="تعديل الرد المقترح" />
              <div className="draft-actions">
                <button className="primary" onClick={() => setDraftStatus('approved')}>اعتماد وإرسال</button>
                <button className="secondary-button" onClick={() => setDraft('تم تعديل الرد. يسعدنا تقديم المساعدة.')}>تعديل سريع</button>
                <button className="dismiss-button" onClick={() => setDraftStatus('dismissed')}>تجاهل</button>
              </div>
            </div>
          )}
          {draftStatus !== 'waiting' && <p className="inbox-notice">{draftStatus === 'approved' ? 'تم اعتماد الرد وإرساله في المعاينة.' : 'تم تجاهل الرد المقترح.'}</p>}
          {displayedMode === 'autopilot' && <p className="inbox-notice">الإرسال التلقائي مفعّل لهذه المحادثة التجريبية.</p>}
          <div className="message-composer"><input placeholder="اكتب رسالة..." aria-label="اكتب رسالة" /><button className="primary">إرسال</button></div>
        </section>
      </div>
    </div>
  )
}

const INITIAL_RULES = [
  { id: 'whatsapp_message', label: 'رسالة WhatsApp واردة', detail: 'تحليل النية وتوجيهها إلى الوكيل المناسب', enabled: true },
  { id: 'no_reply', label: 'متابعة عدم الرد', detail: 'انتظار قابل للضبط من 20 دقيقة إلى 180 يومًا', enabled: true },
  { id: 'stage_change', label: 'تغيير مرحلة CRM', detail: 'تشغيل الإجراء عند انتقال الصفقة', enabled: true },
  { id: 'cron', label: 'التذكيرات الدورية', detail: 'تجديد الاشتراك وإعادة التحكم بعد انتهاء المهلة', enabled: true },
  { id: 'webhook', label: 'Webhook موثّق', detail: 'التحقق من التوقيع قبل تشغيل الأتمتة', enabled: false },
] as const

type RuleToggle = { id: string; label: string; detail: string; enabled: boolean }

const AGENTS = [
  { id: 'sales', name: 'Sales', label: 'المبيعات', detail: 'تأهيل العملاء والإجابة عن أسئلة الشراء', model: 'Fast · Balanced' },
  { id: 'support', name: 'Support', label: 'الدعم', detail: 'حل المشكلات والإجابة عن أسئلة الخدمة', model: 'Balanced' },
  { id: 'booking', name: 'Booking', label: 'الحجوزات', detail: 'تنسيق المواعيد وتأكيد الحجوزات', model: 'Fast' },
  { id: 'followup', name: 'Follow-up', label: 'المتابعة', detail: 'متابعة العملاء وفق مهلة عدم الرد', model: 'Fast' },
] as const

export function AgentAutomationView({ demo }: { demo: boolean }) {
  const [rules, setRules] = useState<RuleToggle[]>(() =>
    INITIAL_RULES.map((rule) => ({ ...rule })))
  const [agents, setAgents] = useState<Record<string, boolean>>({
    sales: true, support: true, booking: true, followup: true,
  })
  const [waitMinutes, setWaitMinutes] = useState('20')
  const [notice, setNotice] = useState('')
  const webhookUrl = `${window.location.origin}/api/webhooks/whatsapp`

  return (
    <div className="p2-screen">
      <div className="p2-screen-heading">
        <div><span className="eyebrow">DURABLE WORKFLOWS</span><h2>فريق الوكلاء والأتمتة</h2></div>
        <span className={demo ? 'p2-demo-badge' : 'p2-connected-badge'}>{demo ? 'معاينة تجريبية · Trigger.dev محلي' : 'جاهز لإعداد الربط الخادمي'}</span>
      </div>
      <div className="content-grid p2-agent-grid">
        <section className="card p2-agent-card">
          <div className="p2-section-heading"><h3>فريق الوكلاء الأربعة</h3><span>توجيه النية تلقائيًا</span></div>
          {AGENTS.map((agent) => (
            <div className="agent-config-row" key={agent.id}>
              <span className={`agent-icon agent-${agent.id}`}>{agent.name.slice(0, 1)}</span>
              <div><strong>{agent.label} · {agent.name}</strong><small>{agent.detail}</small><small>التوجيه: {agent.model}</small></div>
              <button className={`toggle ${agents[agent.id] ? 'on' : ''}`} aria-pressed={agents[agent.id]} aria-label={`تفعيل ${agent.name}`} onClick={() => setAgents((current) => ({ ...current, [agent.id]: !current[agent.id] }))}><i /></button>
            </div>
          ))}
        </section>
        <section className="card p2-rules-card">
          <div className="p2-section-heading"><h3>قواعد التشغيل</h3><span>إيقاف آمن افتراضيًا عند الحاجة</span></div>
          {rules.map((rule) => (
            <div className="automation-rule-row" key={rule.id}>
              <div><strong>{rule.label}</strong><small>{rule.detail}</small>{rule.id === 'no_reply' && <label className="followup-delay">المهلة بالدقائق <input type="number" min="20" max="259200" value={waitMinutes} onChange={(event) => setWaitMinutes(event.target.value)} onBlur={() => {
                const value = Number(waitMinutes)
                if (!Number.isInteger(value) || value < 20 || value > 259_200) {
                  setWaitMinutes('20')
                  setNotice('المهلة المسموحة بين 20 دقيقة و180 يومًا.')
                } else setNotice('')
              }} /></label>}</div>
              <button className={`toggle ${rule.enabled ? 'on' : ''}`} aria-pressed={rule.enabled} aria-label={`تفعيل ${rule.label}`} onClick={() => setRules((current) => current.map((item) => item.id === rule.id ? { ...item, enabled: !item.enabled } : item))}><i /></button>
            </div>
          ))}
          {notice && <p className="inbox-notice">{notice}</p>}
        </section>
        <section className="card p2-runs-card">
          <div className="p2-section-heading"><h3>سجل التشغيل</h3><button className="text-button" onClick={() => setNotice('تم تحديث قائمة التشغيل التجريبية.')}>تحديث</button></div>
          {[
            ['قيد الانتظار', 'متابعة عدم الرد · 20 دقيقة', 'waiting'],
            ['مكتمل', 'توجيه رسالة واردة إلى Sales', 'done'],
            ['ملغى', 'إلغاء no_reply بعد رد العميل', 'cancelled'],
            ['مجدول', 'تذكير تجديد · غدًا 09:00', 'scheduled'],
          ].map(([status, detail, key]) => <div className="workflow-run-row" key={key}><i className={`run-status ${key}`} /><div><strong>{status}</strong><small>{detail}</small></div><code>{key === 'waiting' ? 'run_•••31' : 'run_•••08'}</code></div>)}
        </section>
        <section className="card p2-webhook-card">
          <div className="p2-section-heading"><h3>اتصال WhatsApp Cloud API</h3><span>{demo ? 'غير متصل' : 'متصل'}</span></div>
          <label>معرّف رقم الهاتف<input readOnly value={demo ? 'يُضاف في إعدادات الخادم' : '••••••••'} /></label>
          <label>عنوان Webhook<input readOnly dir="ltr" value={webhookUrl} /></label>
          <p className="warning">أسرار Meta محفوظة على الخادم فقط؛ لا تُعرض أو تُرسل إلى المتصفح.</p>
        </section>
      </div>
    </div>
  )
}

interface PaymentRequest {
  id: number
  method: PaymentMethod
  amount: string
  reference: string
  status: 'pending' | 'approved'
}

export function BillingView({ demo }: { demo: boolean }) {
  const [provider, setProvider] = useState('creem')
  const [packId, setPackId] = useState<string>(TOKEN_TOPUP_PACKS[0].id)
  const [tab, setTab] = useState<'subscription' | 'manual'>('subscription')
  const [method, setMethod] = useState<PaymentMethod>('instapay')
  const [reference, setReference] = useState('')
  const [notice, setNotice] = useState('')
  const [requests, setRequests] = useState<PaymentRequest[]>([
    { id: 1, method: 'bank_transfer', amount: '299', reference: 'TRX-•••518', status: 'pending' },
  ])
  const selectedPack = TOKEN_TOPUP_PACKS.find((pack) => pack.id === packId) ?? TOKEN_TOPUP_PACKS[0]
  const submitRequest = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!reference.trim()) return
    setRequests((current) => [...current, {
      id: Date.now(),
      method,
      amount: selectedPack.priceUsd.toFixed(2),
      reference: reference.trim(),
      status: 'pending',
    }])
    setReference('')
    setNotice('تم إرسال طلب الدفع للمالك للمراجعة.')
  }

  return (
    <div className="p2-screen">
      <div className="p2-screen-heading">
        <div><span className="eyebrow">SUBSCRIPTIONS & USAGE</span><h2>الاشتراك والفوترة</h2></div>
        <span className={demo ? 'p2-demo-badge' : 'p2-connected-badge'}>{demo ? 'معاينة تجريبية · لا توجد دفعات حقيقية' : 'جاهز لإعداد الربط الخادمي'}</span>
      </div>
      <div className="billing-tabs" role="tablist" aria-label="خيارات الفوترة">
        <button className={tab === 'subscription' ? 'selected' : ''} role="tab" aria-selected={tab === 'subscription'} onClick={() => setTab('subscription')}>الاشتراك وشحن الرموز</button>
        <button className={tab === 'manual' ? 'selected' : ''} role="tab" aria-selected={tab === 'manual'} onClick={() => setTab('manual')}>الدفع اليدوي</button>
      </div>
      {tab === 'subscription' ? (
        <>
          <div className="billing-plan-grid">
            {SUBSCRIPTION_PLANS.map((plan) => <article className={`card billing-plan ${plan.id === 'growth' ? 'recommended' : ''}`} key={plan.id}>
              {plan.id === 'growth' && <span className="plan-recommended">الأكثر اختيارًا</span>}
              <span className="plan-name">{plan.name}</span><strong className="plan-price">${plan.monthlyUsd}<small> / شهريًا</small></strong>
              <p>{plan.monthlyTokens.toLocaleString('en-US')} رمز شهريًا</p><button className={plan.id === 'growth' ? 'primary' : 'secondary-button'} onClick={() => setNotice(`تم اختيار خطة ${plan.name} للمعاينة.`)}>اختيار الخطة</button>
            </article>)}
          </div>
          <section className="card billing-topup">
            <div className="p2-section-heading"><div><span className="eyebrow">TOKEN TOP-UP</span><h3>باقات شحن الرموز</h3></div><label>مزود الدفع<select value={provider} onChange={(event) => setProvider(event.target.value)}><option value="creem">Creem.io</option><option value="polar">Polar.sh</option><option value="whop">Whop</option></select></label></div>
            <div className="topup-pack-grid">{TOKEN_TOPUP_PACKS.map((pack) => <button className={`topup-pack ${packId === pack.id ? 'selected' : ''}`} key={pack.id} onClick={() => setPackId(pack.id)}><strong>+{pack.tokens >= 1_000_000 ? `${pack.tokens / 1_000_000}M` : `${pack.tokens / 1_000}K`}</strong><span>${pack.priceUsd} · رصيد ميزانية ${pack.budgetCreditUsd}$</span></button>)}</div>
            <button className="primary" onClick={() => setNotice(`معاينة شحن ${selectedPack.tokens.toLocaleString('en-US')} رمز عبر ${provider}.`)}>متابعة الدفع · ${selectedPack.priceUsd}</button>
          </section>
        </>
      ) : (
        <div className="manual-payment-layout">
          <section className="card manual-payment-form">
            <div className="p2-section-heading"><h3>إرسال إثبات دفع يدوي</h3><span>الدفع بانتظار موافقة المالك</span></div>
            <form onSubmit={submitRequest}>
              <label>طريقة الدفع<select value={method} onChange={(event) => setMethod(event.target.value as PaymentMethod)}><option value="instapay">InstaPay</option><option value="payoneer">Payoneer</option><option value="bank_transfer">تحويل بنكي</option></select></label>
              <label>باقة الرموز<select value={packId} onChange={(event) => setPackId(event.target.value)}>{TOKEN_TOPUP_PACKS.map((pack) => <option key={pack.id} value={pack.id}>+{pack.tokens.toLocaleString('en-US')} رمز · ${pack.priceUsd}</option>)}</select></label>
              <label>مرجع التحويل / رقم العملية<input required value={reference} onChange={(event) => setReference(event.target.value)} placeholder="أدخل مرجع التحويل" /></label>
              <div className="payment-total"><span>المبلغ المطلوب</span><strong>${selectedPack.priceUsd.toFixed(2)} USD</strong></div>
              <button className="primary" type="submit">إرسال للمراجعة</button>
            </form>
            {notice && <p className="inbox-notice">{notice}</p>}
          </section>
          <section className="card payment-queue">
            <div className="p2-section-heading"><h3>طلبات بانتظار موافقة المالك</h3><span>{requests.filter((request) => request.status === 'pending').length} معلّق</span></div>
            {requests.map((request) => <div className="payment-request" key={request.id}>
              <div><strong>{request.method === 'instapay' ? 'InstaPay' : request.method === 'payoneer' ? 'Payoneer' : 'تحويل بنكي'}</strong><small>{request.reference} · ${request.amount}</small></div>
              {request.status === 'pending'
                ? <button className="secondary-button" onClick={() => { setRequests((current) => current.map((item) => item.id === request.id ? { ...item, status: 'approved' } : item)); setNotice('تمت الموافقة التجريبية؛ تُطبّق الرموز عبر RPC ذري عند الربط.') }}>موافقة تجريبية</button>
                : <span className="approved-label">تمت الموافقة</span>}
            </div>)}
            <p className="warning">لا تُعتمد الدفعات ولا تُضاف الرموز إلا عبر RPC محمي وموافقة مالك المنظمة.</p>
          </section>
        </div>
      )}
    </div>
  )
}
