import { useEffect, useMemo, useState, type FormEvent } from 'react'
import { BarChart3, ExternalLink, Plus, Search, Table2 } from 'lucide-react'
import {
  executeAirtableOperation,
  loadAirtableInterfaces,
  type AirtableInterface,
  type AirtableSnapshot,
  type AirtableStoreContext,
} from '../../lib/airtable/store'
import { EmptyState } from '../ui'

const LAYOUTS = [
  ['list', 'قائمة'],
  ['gallery', 'معرض'],
  ['kanban', 'كانبان'],
  ['calendar', 'تقويم'],
  ['timeline', 'خط زمني'],
  ['record_review', 'مراجعة السجلات'],
  ['dashboard', 'لوحة مؤشرات'],
  ['form', 'نموذج'],
  ['overview', 'نظرة عامة'],
  ['blank', 'صفحة فارغة'],
] as const

const ROLES = [
  ['owner', 'مالك'],
  ['creator', 'منشئ'],
  ['editor', 'محرر'],
  ['commenter', 'معلّق'],
  ['read_only', 'قراءة فقط'],
] as const

type Props = {
  baseId: string
  snapshot: AirtableSnapshot | null
  storeContext: AirtableStoreContext
  onSnapshotChange: (snapshot: AirtableSnapshot) => void
}

function text(value: unknown): string {
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  if (Array.isArray(value)) return value.map(text).filter(Boolean).join(', ')
  return ''
}

function getConfigText(config: Record<string, unknown>, key: string, fallback: string): string {
  const value = config[key]
  return typeof value === 'string' ? value : fallback
}

function RecordList({ rows, fields }: {
  rows: Array<Record<string, unknown>>
  fields: Array<Record<string, unknown>>
}) {
  if (!rows.length) return <EmptyState title="لا توجد سجلات بعد" description="ستظهر السجلات هنا بعد إضافتها إلى الجدول." />
  return <div className="airtable-interface-records">
    {rows.map((row) => {
      const cells = row.cells && typeof row.cells === 'object' && !Array.isArray(row.cells)
        ? row.cells as Record<string, unknown>
        : {}
      return <article key={String(row.id)} className="airtable-interface-record">
        {fields.map((field) => {
          const fieldId = String(field.id)
          const value = text(cells[fieldId])
          return value ? <div key={fieldId}><small>{text(field.name)}</small><span>{value}</span></div> : null
        })}
      </article>
    })}
  </div>
}

function Gallery({ rows, fields }: {
  rows: Array<Record<string, unknown>>
  fields: Array<Record<string, unknown>>
}) {
  if (!rows.length) return <EmptyState title="لا توجد سجلات في المعرض" description="أضف سجلاً إلى الجدول لعرضه هنا." />
  return <div className="airtable-interface-gallery">
    {rows.map((row) => {
      const cells = row.cells && typeof row.cells === 'object' && !Array.isArray(row.cells)
        ? row.cells as Record<string, unknown>
        : {}
      return <article key={String(row.id)} className="airtable-interface-record">
        {fields.map((field) => {
          const value = text(cells[String(field.id)])
          return value ? <div key={String(field.id)}><small>{text(field.name)}</small><span>{value}</span></div> : null
        })}
      </article>
    })}
  </div>
}

function Dashboard({ rows, fields }: {
  rows: Array<Record<string, unknown>>
  fields: Array<Record<string, unknown>>
}) {
  if (!rows.length) return <EmptyState title="لا توجد بيانات للمؤشرات" description="أضف سجلات فعلية إلى الجدول لعرض المؤشرات والرسوم." icon={BarChart3} />
  const field = fields[0]
  const fieldId = field ? String(field.id) : ''
  const buckets = new Map<string, number>()
  for (const row of rows) {
    const cells = row.cells && typeof row.cells === 'object' && !Array.isArray(row.cells)
      ? row.cells as Record<string, unknown>
      : {}
    const label = (fieldId ? text(cells[fieldId]) : '') || 'بدون قيمة'
    buckets.set(label, (buckets.get(label) ?? 0) + 1)
  }
  const slices = [...buckets.entries()].slice(0, 6)
  const total = slices.reduce((sum, [, count]) => sum + count, 0)
  const trendBuckets = new Map<string, number>()
  for (const row of rows) {
    const timestamp = typeof row.created_at === 'string' ? Date.parse(row.created_at) : Number.NaN
    if (Number.isNaN(timestamp)) continue
    const day = new Date(timestamp).toISOString().slice(0, 10)
    trendBuckets.set(day, (trendBuckets.get(day) ?? 0) + 1)
  }
  const trend = [...trendBuckets.entries()].sort(([first], [second]) => first.localeCompare(second)).slice(-8)
  const maxTrendCount = Math.max(1, ...trend.map(([, count]) => count))
  let offset = 0
  return <div className="airtable-interface-dashboard">
    <article className="airtable-interface-kpi"><small>السجلات المطابقة</small><strong>{rows.length}</strong></article>
    <article className="airtable-interface-chart">
      <h3>التوزيع حسب {text(field?.name) || 'السجلات'}</h3>
      <svg viewBox="0 0 220 140" role="img" aria-label="رسم توزيع السجلات">
        {slices.map(([label, count], index) => {
          const width = Math.max(4, count / Math.max(...slices.map(([, value]) => value)) * 150)
          const y = 12 + index * 21
          return <g key={label}>
            <rect x="0" y={y} width={width} height="12" rx="4" fill="var(--at-accent)" opacity={1 - index * 0.1} />
            <text x="158" y={y + 10} fill="currentColor" fontSize="10">{label.slice(0, 12)} · {count}</text>
          </g>
        })}
      </svg>
    </article>
    <article className="airtable-interface-chart">
      <h3>نسبة السجلات</h3>
      <svg viewBox="0 0 160 160" role="img" aria-label="رسم دائري لتوزيع السجلات">
        <circle cx="80" cy="80" r="52" fill="none" stroke="var(--at-line)" strokeWidth="18" />
        {slices.map(([label, count], index) => {
          const circumference = 2 * Math.PI * 52
          const length = count / total * circumference
          const circle = <circle key={label} cx="80" cy="80" r="52" fill="none"
            stroke="var(--at-accent)" strokeOpacity={1 - index * 0.1} strokeWidth="18" strokeDasharray={`${length} ${circumference - length}`}
            strokeDashoffset={-offset} transform="rotate(-90 80 80)" />
          offset += length
          return circle
        })}
        <text x="80" y="84" textAnchor="middle" fill="currentColor" fontSize="16">{rows.length}</text>
      </svg>
      <ul>{slices.map(([label, count], index) =>
        <li key={label}><i style={{ backgroundColor: 'var(--at-accent)', opacity: 1 - index * 0.1 }} />{label}: {count}</li>,
      )}</ul>
    </article>
    <article className="airtable-interface-chart">
      <h3>السجلات حسب وقت الإنشاء</h3>
      <svg viewBox="0 0 220 120" role="img" aria-label="اتجاه إنشاء السجلات">
        <polyline fill="none" stroke="var(--at-accent)" strokeWidth="3" strokeLinejoin="round"
          points={trend.map(([, count], index) => {
            const x = trend.length < 2 ? 10 : 10 + index * (200 / (trend.length - 1))
            const y = 102 - count / maxTrendCount * 82
            return `${x},${y}`
          }).join(' ')} />
      </svg>
    </article>
  </div>
}

function Kanban({ rows, fields }: {
  rows: Array<Record<string, unknown>>
  fields: Array<Record<string, unknown>>
}) {
  if (!rows.length) return <EmptyState title="لا توجد سجلات في اللوحة" description="أضف سجلاً إلى الجدول لبدء استخدام العرض." />
  const groupField = fields.find((field) => field.field_type === 'single_select' || field.field_type === 'multi_select')
  if (!groupField) return <EmptyState title="لا يوجد حقل اختيار" description="أضف حقل اختيار لاستخدام تخطيط كانبان." />
  const fieldId = String(groupField.id)
  const groups = new Map<string, Array<Record<string, unknown>>>()
  for (const row of rows) {
    const cells = row.cells && typeof row.cells === 'object' && !Array.isArray(row.cells)
      ? row.cells as Record<string, unknown>
      : {}
    const label = text(cells[fieldId]).split(',')[0]?.trim() || 'بدون قيمة'
    groups.set(label, [...(groups.get(label) ?? []), row])
  }
  return <div className="airtable-interface-kanban">
    {[...groups.entries()].map(([label, groupRows]) => <section key={label}>
      <h3>{label}<small>{groupRows.length}</small></h3><RecordList rows={groupRows} fields={fields} />
    </section>)}
  </div>
}

function Calendar({ rows, fields }: {
  rows: Array<Record<string, unknown>>
  fields: Array<Record<string, unknown>>
}) {
  if (!rows.length) return <EmptyState title="لا توجد سجلات في التقويم" description="أضف سجلاً بتاريخ لعرضه هنا." />
  const dateField = fields.find((field) => field.field_type === 'date_time')
  const dateFieldId = dateField ? String(dateField.id) : ''
  const groups = new Map<string, Array<Record<string, unknown>>>()
  for (const row of rows) {
    const cells = row.cells && typeof row.cells === 'object' && !Array.isArray(row.cells)
      ? row.cells as Record<string, unknown>
      : {}
    const value = dateFieldId ? cells[dateFieldId] : row.created_at
    const date = typeof value === 'string' && !Number.isNaN(Date.parse(value))
      ? new Date(value).toLocaleDateString('ar')
      : 'بدون تاريخ'
    groups.set(date, [...(groups.get(date) ?? []), row])
  }
  return <div className="airtable-interface-calendar">
    {[...groups.entries()].map(([date, groupRows]) => <section key={date}>
      <h3>{date}</h3><RecordList rows={groupRows} fields={fields} />
    </section>)}
  </div>
}

export function InterfacesTab({ baseId, snapshot, storeContext, onSnapshotChange }: Props) {
  const [interfaces, setInterfaces] = useState<AirtableInterface[]>([])
  const [selectedId, setSelectedId] = useState('')
  const [name, setName] = useState('')
  const [layout, setLayout] = useState<AirtableInterface['layout']>('list')
  const [tableId, setTableId] = useState('')
  const [allowedRoles, setAllowedRoles] = useState<AirtableInterface['allowed_roles']>(['owner','creator','editor'])
  const [actionType, setActionType] = useState('create_record')
  const [buttonLabel, setButtonLabel] = useState('تنفيذ الإجراء')
  const [actionUrl, setActionUrl] = useState('')
  const [targetInterfaceId, setTargetInterfaceId] = useState('')
  const [automationId, setAutomationId] = useState('')
  const [search, setSearch] = useState('')
  const [filterField, setFilterField] = useState('')
  const [filterValue, setFilterValue] = useState('')
  const [formValues, setFormValues] = useState<Record<string, string>>({})
  const [reviewIndex, setReviewIndex] = useState(0)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  const tables = useMemo(() => snapshot?.tables.filter((table) => table.base_id === baseId) ?? [], [baseId, snapshot])
  const selected = interfaces.find((item) => item.id === selectedId)
  const selectedTableId = selected?.table_id ?? ''
  const fields = useMemo(
    () => snapshot?.fields.filter((field) => field.table_id === selectedTableId) ?? [],
    [selectedTableId, snapshot],
  )
  const allRows = useMemo(() => (snapshot?.records ?? []).filter((row) =>
    row.table_id === selectedTableId && row.deleted_at == null,
  ), [selectedTableId, snapshot])
  const rows = useMemo(() => allRows.filter((row) => {
    const cells = row.cells && typeof row.cells === 'object' && !Array.isArray(row.cells)
      ? row.cells as Record<string, unknown>
      : {}
    if (filterField && filterValue && text(cells[filterField]).toLocaleLowerCase() !== filterValue.toLocaleLowerCase()) return false
    const query = search.trim().toLocaleLowerCase()
    return !query || fields.some((field) => text(cells[String(field.id)]).toLocaleLowerCase().includes(query))
  }), [allRows, fields, filterField, filterValue, search])

  const reload = async () => {
    try {
      setInterfaces(await loadAirtableInterfaces(storeContext, baseId))
      setError('')
    } catch {
      setError('تعذّر تحميل الواجهات. تحقّق من الاتصال والصلاحيات.')
    }
  }

  useEffect(() => {
    let active = true
    void loadAirtableInterfaces(storeContext, baseId).then((rows) => {
      if (!active) return
      setInterfaces(rows)
      setError('')
    }).catch(() => {
      if (active) setError('تعذّر تحميل الواجهات. تحقّق من الاتصال والصلاحيات.')
    })
    return () => { active = false }
  }, [baseId, storeContext])

  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!name.trim()) return
    setBusy(true)
    try {
      await executeAirtableOperation(storeContext, 'create_at_interface', {
        p_base_id: baseId,
        p_table_id: tableId || null,
        p_name: name.trim(),
        p_description: null,
        p_layout: layout,
        p_config: {
          actionType,
          buttonLabel: buttonLabel.trim() || 'تنفيذ الإجراء',
          actionUrl,
          targetInterfaceId,
          automationId,
        },
        p_allowed_roles: allowedRoles,
      }, baseId)
      setName('')
      await reload()
    } catch {
      setError('تعذّر إنشاء الواجهة. يلزم دور منشئ أو مالك.')
    } finally {
      setBusy(false)
    }
  }

  const togglePublish = async () => {
    if (!selected) return
    setBusy(true)
    try {
      await executeAirtableOperation(storeContext, 'publish_at_interface', {
        p_interface_id: selected.id,
        p_publish: selected.status !== 'published',
      }, baseId)
      await reload()
    } catch {
      setError('تعذّر تغيير حالة النشر. تحقّق من صلاحياتك.')
    } finally {
      setBusy(false)
    }
  }

  const createRecord = async (cells: Record<string, unknown>) => {
    if (!selectedTableId) {
      setError('اختر جدولاً لربط الواجهة به.')
      return
    }
    setBusy(true)
    try {
      await executeAirtableOperation(storeContext, 'create_at_record', {
        p_table_id: selectedTableId,
        p_cells: cells,
      }, baseId)
      const refreshed = await import('../../lib/airtable/store').then((module) => module.loadAirtableSnapshot(storeContext))
      onSnapshotChange(refreshed)
      setFormValues({})
      setError('')
    } catch {
      setError('تعذّر إنشاء السجل. تحقّق من صلاحية إضافة السجلات.')
    } finally {
      setBusy(false)
    }
  }

  const activateAction = async () => {
    if (!selected) return
    const action = getConfigText(selected.config, 'actionType', 'create_record')
    if (action === 'create_record') {
      await createRecord({})
    } else if (action === 'open_url') {
      const target = getConfigText(selected.config, 'actionUrl', '')
      try {
        const url = new URL(target)
        if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error('INVALID_URL')
        window.open(url.toString(), '_blank', 'noopener,noreferrer')
      } catch {
        setError('رابط الإجراء غير صالح.')
      }
    } else if (action === 'navigate_interface') {
      setSelectedId(getConfigText(selected.config, 'targetInterfaceId', ''))
    } else {
      const automationId = getConfigText(selected.config, 'automationId', '')
      if (!automationId) {
        setError('لم يتم ربط إجراء الأتمتة بعد.')
        return
      }
      try {
        await executeAirtableOperation(storeContext, 'run_at_automation', {
          p_automation_id: automationId,
          p_payload: { interfaceId: selected.id },
        }, baseId)
      } catch {
        setError('تعذّر تشغيل الأتمتة المرتبطة.')
      }
    }
  }

  const submitForm = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    void createRecord(formValues)
  }

  return <section className="airtable-simple-tab airtable-interfaces-builder" aria-label="منشئ الواجهات">
    <header className="airtable-interfaces-heading">
      <div><h1>منشئ الواجهات</h1><p>أنشئ صفحات مرتبطة بسجلات جداولك، وعاينها قبل النشر.</p></div>
      <span>{interfaces.length} واجهة</span>
    </header>
    <div className="airtable-interface-workspace">
      <aside className="airtable-interface-sidebar">
        <form className="airtable-interface-create" onSubmit={(event) => void save(event)}>
          <label>اسم الواجهة<input value={name} onChange={(event) => setName(event.target.value)} maxLength={120} required /></label>
          <label>التخطيط<select value={layout} onChange={(event) => setLayout(event.target.value as AirtableInterface['layout'])}>
            {LAYOUTS.map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </select></label>
          <label>الجدول المرتبط<select value={tableId} onChange={(event) => setTableId(event.target.value)}>
            <option value="">بدون جدول</option>{tables.map((table) => <option key={String(table.id)} value={String(table.id)}>{text(table.name)}</option>)}
          </select></label>
          <fieldset><legend>الأدوار المسموح لها بعد النشر</legend>
            {ROLES.map(([role, label]) => <label key={role}><input type="checkbox" checked={allowedRoles.includes(role)}
              onChange={(event) => setAllowedRoles((current) => event.target.checked
                ? [...new Set([...current, role])]
                : current.filter((value) => value !== role))} />{label}</label>)}
          </fieldset>
          <label>نوع الزر<select value={actionType} onChange={(event) => setActionType(event.target.value)}>
            <option value="create_record">إنشاء سجل</option>
            <option value="open_url">فتح رابط</option>
            <option value="navigate_interface">الانتقال إلى واجهة</option>
            <option value="run_automation">تشغيل أتمتة</option>
          </select></label>
          <label>نص الزر<input value={buttonLabel} onChange={(event) => setButtonLabel(event.target.value)} maxLength={60} /></label>
          {actionType === 'open_url' && <label>الرابط<input type="url" dir="ltr" value={actionUrl} onChange={(event) => setActionUrl(event.target.value)} /></label>}
          {actionType === 'navigate_interface' && <label>الواجهة المستهدفة<select value={targetInterfaceId} onChange={(event) => setTargetInterfaceId(event.target.value)}>
            <option value="">اختر واجهة</option>{interfaces.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select></label>}
          {actionType === 'run_automation' && <label>معرّف الأتمتة<input value={automationId} onChange={(event) => setAutomationId(event.target.value)} dir="ltr" /></label>}
          <button type="submit" disabled={busy || !name.trim()}><Plus size={15} /> إنشاء مسودة</button>
        </form>
        <nav aria-label="واجهات هذه القاعدة">
          {interfaces.map((item) => <button key={item.id} type="button"
            className={selectedId === item.id ? 'active' : undefined}
            onClick={() => setSelectedId(item.id)}>
            <span>{item.name}</span><small>{LAYOUTS.find(([key]) => key === item.layout)?.[1]} · {item.status === 'published' ? 'منشورة' : 'مسودة'}</small>
          </button>)}
          {!interfaces.length && <EmptyState title="لا توجد واجهات بعد" description="أنشئ مسودة جديدة للبدء." icon={Table2} />}
        </nav>
      </aside>
      <div className="airtable-interface-canvas">
        {!selected ? <EmptyState title="ابدأ بواجهة فارغة" description="اختر تخطيطاً واربطه بجدول لعرض بياناتك الفعلية." icon={Table2} /> : <>
          <header className="airtable-interface-toolbar">
            <div><strong>{selected.name}</strong><span>{selected.status === 'published' ? 'منشورة' : 'مسودة'}</span></div>
            <button type="button" disabled={busy} onClick={() => void togglePublish()}>{selected.status === 'published' ? 'إلغاء النشر' : 'نشر الواجهة'}</button>
          </header>
          <div className="airtable-interface-page">
            <div className="airtable-interface-page-title">
              <span>{LAYOUTS.find(([key]) => key === selected.layout)?.[1]}</span>
              <h2>{selected.name}</h2>
            </div>
            {selected.table_id && <>
              <div className="airtable-interface-filters">
                <label><Search size={15} /><input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="ابحث في السجلات" aria-label="بحث في سجلات الواجهة" /></label>
                <label><span>تصفية الحقل</span><select value={filterField} onChange={(event) => setFilterField(event.target.value)}>
                  <option value="">بدون تصفية</option>{fields.map((field) => <option key={String(field.id)} value={String(field.id)}>{text(field.name)}</option>)}
                </select></label>
                {filterField && <input value={filterValue} onChange={(event) => setFilterValue(event.target.value)} placeholder="قيمة التصفية" aria-label="قيمة التصفية" />}
              </div>
              {selected.layout === 'dashboard' ? <Dashboard rows={rows} fields={fields} /> :
                selected.layout === 'form' ? fields.length ? <form className="airtable-interface-form" onSubmit={submitForm}>
                  {fields.map((field) => <label key={String(field.id)}>{text(field.name)}
                    <input value={formValues[String(field.id)] ?? ''} onChange={(event) => setFormValues((values) => ({
                      ...values, [String(field.id)]: event.target.value,
                    }))} /></label>)}
                  <button type="submit" disabled={busy}>إرسال السجل</button>
                </form> : <EmptyState title="لا توجد حقول للنموذج" description="أضف حقولاً إلى الجدول لإعداد النموذج." /> :
                selected.layout === 'overview' ? rows.length
                  ? <div className="airtable-interface-overview"><strong>{rows.length} سجل</strong><RecordList rows={rows.slice(0, 5)} fields={fields} /></div>
                  : <EmptyState title="لا توجد سجلات للنظرة العامة" description="ستظهر هنا نظرة عامة عند إضافة سجلات فعلية." /> :
                selected.layout === 'blank' ? <EmptyState title="صفحة فارغة" description="هذه الصفحة فارغة وجاهزة لإضافة عناصر مرتبطة ببياناتك." icon={Table2} /> :
                selected.layout === 'kanban' ? <Kanban rows={rows} fields={fields} /> :
                selected.layout === 'calendar' ? <Calendar rows={rows} fields={fields} /> :
                  selected.layout === 'gallery' ? <Gallery rows={rows} fields={fields} /> :
                selected.layout === 'timeline' ? rows.length
                  ? <div className="airtable-interface-sequence timeline">
                    {[...rows].sort((first, second) => text(first.created_at).localeCompare(text(second.created_at)))
                      .map((row) => <article key={String(row.id)}><time>{text(row.created_at)}</time><RecordList rows={[row]} fields={fields} /></article>)}
                  </div> : <EmptyState title="لا توجد سجلات في الخط الزمني" description="أضف سجلات فعلية لعرضها هنا." /> :
                selected.layout === 'record_review' ? rows.length
                  ? <div className="airtable-interface-review">
                    <nav aria-label="اختيار سجل للمراجعة">
                      <button type="button" disabled={reviewIndex <= 0} onClick={() => setReviewIndex((index) => Math.max(0, index - 1))}>السابق</button>
                      <span>{Math.min(reviewIndex + 1, rows.length)} من {rows.length}</span>
                      <button type="button" disabled={reviewIndex >= rows.length - 1} onClick={() => setReviewIndex((index) => Math.min(rows.length - 1, index + 1))}>التالي</button>
                    </nav>
                    <RecordList rows={[rows[reviewIndex] ?? rows[0]!]} fields={fields} />
                  </div> : <EmptyState title="لا توجد سجلات للمراجعة" description="أضف سجلات فعلية لمراجعتها هنا." /> :
                <RecordList rows={rows} fields={fields} />}
              <div className="airtable-interface-actions">
                <button type="button" disabled={busy} onClick={() => void createRecord({})}><Plus size={15} />
                  {getConfigText(selected.config, 'actionType', 'create_record') === 'create_record'
                    ? getConfigText(selected.config, 'buttonLabel', 'إنشاء سجل')
                    : 'إنشاء سجل'}
                </button>
                {getConfigText(selected.config, 'actionType', 'create_record') !== 'create_record'
                  && <button type="button" disabled={busy} onClick={() => void activateAction()}><ExternalLink size={15} />
                    {getConfigText(selected.config, 'buttonLabel', 'تنفيذ الإجراء')}
                  </button>}
              </div>
              {selected.layout === 'dashboard' && rows.length > 0 && <span className="airtable-interface-chart-caption"><BarChart3 size={14} /> محسوبة من السجلات المطابقة فقط</span>}
            </>}
            {!selected.table_id && <EmptyState title="لا يوجد جدول مرتبط" description="اربط هذه الواجهة بجدول لعرض البيانات أو إنشاء السجلات." icon={Table2} />}
          </div>
        </>}
      </div>
    </div>
    {error && <p className="airtable-storage-error" role="alert">{error}</p>}
  </section>
}
