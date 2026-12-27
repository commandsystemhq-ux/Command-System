import { useState } from 'react'

type ViewId = 'overview' | 'members' | 'vault' | 'audit' | 'router'

const previewMode = !import.meta.env.VITE_SUPABASE_URL
  || !import.meta.env.VITE_SUPABASE_ANON_KEY

const navItems: Array<{ id: ViewId; label: string; icon: string }> = [
  { id: 'overview', label: 'نظرة عامة', icon: '▦' },
  { id: 'members', label: 'الفريق والصلاحيات', icon: '◎' },
  { id: 'vault', label: 'خزنة المفاتيح', icon: '◇' },
  { id: 'audit', label: 'سجل التدقيق', icon: '≡' },
  { id: 'router', label: 'موجّه النماذج والتكلفة', icon: '⌁' },
]

function App() {
  const [view, setView] = useState<ViewId>('overview')
  const [dark, setDark] = useState(true)
  const [logoFailed, setLogoFailed] = useState(false)

  return (
    <div className={dark ? 'app dark' : 'app'}>
      <aside className="sidebar">
        <div className="brand">
          {logoFailed ? (
            <svg className="brand-fallback" viewBox="0 0 48 48" role="img" aria-label="Command System">
              <path d="M37 8H19L8 18v12l11 10h8l8-7H20l-5-5v-8l6-5h11l5-7Zm-3 10H22l-5 5 9 9h8l-7-7h8l5-5H28l6-2Z" />
            </svg>
          ) : (
            <img
              className="brand-logo"
              src="/logo.png"
              alt="Command System"
              onError={() => setLogoFailed(true)}
            />
          )}
        </div>
        <nav aria-label="القائمة الرئيسية">
          {navItems.map((item) => (
            <button
              key={item.id}
              className={view === item.id ? 'nav-item active' : 'nav-item'}
              onClick={() => setView(item.id)}
            >
              <span className="nav-icon">{item.icon}</span>
              {item.label}
            </button>
          ))}
          <div className="nav-divider" />
          <button className="nav-item disabled" disabled>
            سير العمل <span className="soon">قريباً</span>
          </button>
          <button className="nav-item disabled" disabled>
            CRM الديناميكي <span className="soon">قريباً</span>
          </button>
        </nav>
        <button className="theme-toggle" onClick={() => setDark((value) => !value)}>
          <span>{dark ? '☀' : '☾'}</span>
          {dark ? 'الوضع الفاتح' : 'الوضع الداكن'}
        </button>
      </aside>

      <main className="main">
        <header className="topbar">
          <div>
            <span className="eyebrow">بيئة P0</span>
            <h1>{navItems.find((item) => item.id === view)?.label}</h1>
          </div>
          {previewMode && <span className="preview-badge">معاينة تجريبية — Supabase غير مضبوط</span>}
        </header>
        {view === 'overview' && <Overview />}
        {view === 'members' && <Members />}
        {view === 'vault' && <Vault />}
        {view === 'audit' && <Audit />}
        {view === 'router' && <RouterView />}
      </main>
    </div>
  )
}

function Overview() {
  const gates = [
    ['مخططات قاعدة البيانات', true],
    ['عزل المستأجرين وRLS', true],
    ['عمليات RPC المحمية', true],
    ['خزنة مفاتيح مشفرة', true],
    ['سجل تدقيق غير قابل للتعديل', true],
  ] as const
  return (
    <div className="content-grid">
      <section className="card readiness">
        <div>
          <span className="status-dot" />
          <span>حالة الجاهزية P0</span>
        </div>
        <strong>قيد التنفيذ</strong>
        <p>Foundation وSecurity وMulti-tenancy وCost Guardrails</p>
      </section>
      <section className="card stat">
        <span>المستأجرون</span><strong>02</strong><small>معزولون بالكامل</small>
      </section>
      <section className="card stat">
        <span>الحماية</span><strong>100%</strong><small>RLS مفعل</small>
      </section>
      <section className="card gate-list">
        <h2>قائمة بوابة الخروج</h2>
        {gates.map(([label, ready]) => (
          <div className="gate-row" key={label}>
            <span className={ready ? 'check ready' : 'check'}>{ready ? '✓' : '○'}</span>
            <span>{label}</span>
          </div>
        ))}
      </section>
      <section className="card scope-card">
        <h2>نطاق الأولوية الحالي</h2>
        <p>مسموح: Foundation، الأمان، التجزئة متعددة المستأجرين، توجيه النماذج وحماية التكلفة.</p>
        <span>لا يتضمن P1 وما بعده</span>
      </section>
    </div>
  )
}

function Members() {
  const members = [
    ['أحمد المالكي', 'owner', 'مالك'],
    ['سارة عبدالله', 'manager', 'مديرة'],
    ['يوسف حسن', 'agent', 'وكيل'],
    ['منى علي', 'viewer', 'مشاهدة'],
  ]
  return (
    <section className="card table-card">
      <div className="card-heading"><h2>أعضاء المنظمة</h2><button className="primary">إضافة عضو</button></div>
      <div className="table">
        <div className="table-head"><span>الاسم</span><span>الدور</span><span>الحالة</span></div>
        {members.map(([name, role, label]) => (
          <div className="table-row" key={name}>
            <span className="member-name"><i>{name.slice(0, 1)}</i>{name}</span>
            <span className={`role ${role}`}>{role}</span>
            <span>{label}</span>
          </div>
        ))}
      </div>
    </section>
  )
}

function Vault() {
  const secrets = [
    ['OpenAI', 'production', 'sk-a••••9f2c'],
    ['Anthropic', 'automation', 'sk-a••••1a88'],
  ]
  return (
    <section className="card table-card">
      <div className="card-heading"><h2>المفاتيح المشفرة</h2><span className="encrypted">AES-256-GCM</span></div>
      {secrets.map(([provider, label, preview]) => (
        <div className="secret-row" key={provider}>
          <div className="secret-icon">◇</div>
          <div><strong>{provider}</strong><span>{label}</span></div>
          <code>{preview}</code>
          <span className="secure">محمية</span>
        </div>
      ))}
      <p className="warning">لا تظهر القيم الأصلية أو نصوص التشفير في هذه الواجهة.</p>
    </section>
  )
}

function Audit() {
  const logs = [
    ['user', 'member.upserted', 'منذ ٢ دقائق'],
    ['ai_agent', 'usage.warning', 'منذ ١٢ دقيقة'],
    ['system', 'organization.created', 'منذ ساعة'],
  ]
  return (
    <section className="card table-card">
      <div className="card-heading">
        <h2>الأحداث</h2>
        <select aria-label="تصفية نوع الفاعل" defaultValue="all">
          <option value="all">كل الفاعلين</option>
          <option value="user">مستخدم</option>
          <option value="ai_agent">وكيل ذكي</option>
          <option value="system">نظام</option>
        </select>
      </div>
      {logs.map(([actor, action, time]) => (
        <div className="audit-row" key={action}>
          <span className={`actor ${actor}`}>{actor}</span>
          <strong>{action}</strong>
          <span>{time}</span>
          <span className="immutable">غير قابل للتعديل</span>
        </div>
      ))}
    </section>
  )
}

function RouterView() {
  return (
    <div className="content-grid">
      <section className="card router-card">
        <h2>توزيع المستوى</h2>
        {[
          ['Fast', 'greeting · FAQ · intent', 'gpt-4o-mini'],
          ['Balanced', 'sales reply · support · summary', 'gpt-4o'],
          ['Reasoning', 'debug · architecture · security', 'o3-mini'],
        ].map(([tier, tasks, model]) => (
          <div className="tier-row" key={tier}>
            <div><strong>{tier}</strong><span>{tasks}</span></div>
            <code>{model}</code>
          </div>
        ))}
      </section>
      <section className="card meter-card">
        <h2>استهلاك الشهر</h2>
        <div className="meter"><span /></div>
        <div className="meter-meta"><strong>62,400</strong><span>من 100,000 رمز</span></div>
        <p>62% — الميزانية $31.20 من $50</p>
      </section>
    </div>
  )
}

export default App
