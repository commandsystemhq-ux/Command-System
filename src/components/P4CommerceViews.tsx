import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { z } from 'zod'
import { callP2Api, type P2Workspace } from '../lib/p2/live'
import {
  calculateTotals,
  convertMinorAmount,
  CURRENCY_DECIMALS,
  formatMoney,
  getVatRateBps,
  majorToMinor,
  type CalculatedTotals,
} from '../lib/commerce/moneyAndVat'
import { generateMinimalPdf, renderInvoiceHtml, type InvoiceData } from '../lib/commerce/invoicePdf'
import {
  buildBroadcastPlan,
  isInQuietHours,
  parseSegmentFilter,
  renderBroadcastTemplate,
  segmentAudience,
  type AudienceContact,
  type LeadTemperature,
  type SegmentFilter,
} from '../lib/commerce/smartBroadcasts'
import { effectiveSplitPct, evaluateExperiment, type ExperimentGoal, type Variant, type VariantStats } from '../lib/commerce/abTesting'
import './P4CommerceViews.css'

/* ------------------------------------------------------------------ */
/* Shared helpers                                                      */
/* ------------------------------------------------------------------ */

const DEMO_TAG = 'معاينة محلية — لا تُحفظ البيانات'
const CURRENCIES = Object.keys(CURRENCY_DECIMALS)
const TIMEZONES = ['Asia/Riyadh', 'Asia/Dubai', 'Africa/Cairo', 'Europe/Madrid', 'Asia/Kuwait']
const COUNTRIES: ReadonlyArray<{ code: string; label: string }> = [
  { code: 'SA', label: 'السعودية (SA)' },
  { code: 'AE', label: 'الإمارات (AE)' },
  { code: 'EG', label: 'مصر (EG)' },
  { code: 'ES', label: 'إسبانيا (ES)' },
  { code: 'KW', label: 'الكويت (KW)' },
]

const ERROR_LABELS: Record<string, string> = {
  FORBIDDEN: 'لا تملك صلاحية تنفيذ هذا الإجراء',
  API_REQUEST_FAILED: 'فشل الاتصال بالخادم',
  UNSUPPORTED_CURRENCY: 'عملة غير مدعومة',
  INVALID_BRANCH: 'بيانات الفرع غير صالحة',
  INVALID_TAX_PROFILE: 'بيانات الضريبة غير صالحة',
  INVALID_CURRENCY_RATE: 'سعر الصرف غير صالح',
  AB_VARIANTS_ALREADY_ASSIGNED: 'لا يمكن تعديل النصوص أو التوزيع بعد بدء توزيع العملاء',
  INVALID_API_RESPONSE: 'استجابة غير متوقعة من الخادم',
}

function errorText(prefix: string, error: unknown): string {
  const code = error instanceof Error ? error.message : 'UNKNOWN_ERROR'
  return `${prefix}: ${ERROR_LABELS[code] ?? code}`
}

interface LiveContext {
  client: NonNullable<P2Workspace['client']>
  orgId: string
  token: string | null
  orgName: string
}

function liveContext(workspace: P2Workspace): LiveContext | null {
  if (workspace.status !== 'ready' || !workspace.client || !workspace.organizationId) return null
  return {
    client: workspace.client,
    orgId: workspace.organizationId,
    token: workspace.accessToken,
    orgName: workspace.organizationName ?? 'Command System',
  }
}

function canManageRole(workspace: P2Workspace): boolean {
  if (!liveContext(workspace)) return true
  return workspace.role === 'owner' || workspace.role === 'manager'
}

function canCreateRole(workspace: P2Workspace): boolean {
  if (!liveContext(workspace)) return true
  return workspace.role === 'owner' || workspace.role === 'manager' || workspace.role === 'agent'
}

async function runRpc(ctx: LiveContext, name: string, args: Record<string, unknown>): Promise<unknown> {
  const { data, error } = await ctx.client.rpc(name, args)
  if (error) throw new Error(error.message)
  return data
}

function newId(): string {
  return crypto.randomUUID()
}

function money(minor: number, currency: string): string {
  try {
    return formatMoney(minor, currency, 'ar')
  } catch {
    return `${minor} ${currency}`
  }
}

function str(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function safeHref(value: string | null): string | null {
  if (!value) return null
  try {
    const url = new URL(value)
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.toString() : null
  } catch {
    return null
  }
}

function percentToBps(text: string): number | null {
  const match = /^(\d{1,3})(?:\.(\d{1,2}))?$/.exec(text.trim())
  if (!match) return null
  const bps = Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0') || '0')
  return bps <= 10_000 ? bps : null
}

function bpsToPercent(bps: number): string {
  const fraction = bps % 100
  const whole = Math.floor(bps / 100)
  return fraction === 0 ? String(whole) : `${whole}.${String(fraction).padStart(2, '0').replace(/0$/, '')}`
}

function Field({ label, children, wide }: { label: string; children: ReactNode; wide?: boolean }) {
  return <label className={wide ? 'p4-field p4-wide' : 'p4-field'}><span>{label}</span>{children}</label>
}

function Notice({ text }: { text: string }) {
  return text ? <p className="p4-notice" role="status">{text}</p> : null
}

function Heading({ eyebrow, title, local }: { eyebrow: string; title: string; local: boolean }) {
  return (
    <div className="p4-heading">
      <div><span className="eyebrow">{eyebrow}</span><h2>{title}</h2></div>
      {local && <span className="p4-local-tag">{DEMO_TAG}</span>}
    </div>
  )
}

interface EntityConfig<T> {
  table: string
  columns: string
  schema: z.ZodType<T>
  demo: readonly T[]
  orderBy?: string
  ascending?: boolean
  limit?: number
  notNull?: string
}

interface EntityRows<T> {
  rows: T[]
  loading: boolean
  error: string
  live: boolean
  setLocal: (updater: (previous: T[]) => T[]) => void
  reload: () => void
}

function useEntityRows<T>(workspace: P2Workspace, config: EntityConfig<T>): EntityRows<T> {
  const { table, columns, schema, orderBy, ascending, limit, notNull } = config
  const client = workspace.status === 'ready' ? workspace.client : null
  const orgId = client ? workspace.organizationId : null
  const live = Boolean(client && orgId)
  const [reloadKey, setReloadKey] = useState(0)
  const [local, setLocal] = useState<T[]>(() => (live ? [] : [...config.demo]))
  const [remote, setRemote] = useState<{ key: string; rows: T[]; error: string }>({ key: '', rows: [], error: '' })
  const key = `${orgId ?? ''}|${table}|${reloadKey}`

  useEffect(() => {
    if (!client || !orgId) return
    let active = true
    const pageSize = limit ?? 1_000
    const load = async (): Promise<unknown[]> => {
      const collected: unknown[] = []
      for (let page = 0; page < (limit ? 1 : 20); page += 1) {
        let query = client.from(table).select(columns).eq('organization_id', orgId)
        if (notNull) query = query.not(notNull, 'is', null)
        if (orderBy) query = query.order(orderBy, { ascending: ascending ?? false })
        const result = await query.range(page * pageSize, page * pageSize + pageSize - 1)
        if (result.error) throw new Error('ROWS_LOAD_FAILED')
        const batch: unknown[] = Array.isArray(result.data) ? result.data : []
        collected.push(...batch)
        if (batch.length < pageSize) break
      }
      return collected
    }
    void load().then(
      (raw) => {
        if (!active) return
        const rows = raw.flatMap((item) => {
          const parsed = schema.safeParse(item)
          return parsed.success ? [parsed.data] : []
        })
        setRemote({ key, rows, error: '' })
      },
      () => {
        if (active) setRemote((previous) => ({ key, rows: previous.rows, error: 'تعذر تحميل البيانات' }))
      },
    )
    return () => { active = false }
  }, [client, orgId, table, columns, schema, orderBy, ascending, limit, notNull, key])

  const reload = useCallback(() => setReloadKey((value) => value + 1), [])
  return {
    rows: live ? remote.rows : local,
    loading: live && remote.key !== key,
    error: live && remote.key === key ? remote.error : '',
    live,
    setLocal,
    reload,
  }
}

/* ------------------------------------------------------------------ */
/* Row schemas + demo data                                             */
/* ------------------------------------------------------------------ */

const jsonRecord = z.record(z.string(), z.unknown())

const branchSchema = z.object({
  id: z.string(),
  name: z.string(),
  code: z.string(),
  country_code: z.string(),
  city: z.string(),
  timezone: z.string(),
  default_currency: z.string(),
  tax_number: z.string().nullable(),
  address: jsonRecord.nullable().transform((value) => value ?? {}),
  is_active: z.boolean(),
})
type Branch = z.infer<typeof branchSchema>

const rateSchema = z.object({
  id: z.string(),
  base_currency: z.string(),
  quote_currency: z.string(),
  rate: z.union([z.string(), z.number()]).transform((value) => (typeof value === 'number' ? value.toFixed(8) : value)),
  effective_at: z.string(),
})
type CurrencyRate = z.infer<typeof rateSchema>

const taxSchema = z.object({
  id: z.string(),
  name: z.string(),
  country_code: z.string(),
  rate_bps: z.number(),
  tax_inclusive: z.boolean(),
  is_default: z.boolean(),
  is_active: z.boolean(),
})
type TaxProfile = z.infer<typeof taxSchema>

const documentSchema = z.object({
  id: z.string(),
  doc_type: z.enum(['quote', 'invoice']),
  doc_number: z.string(),
  currency: z.string(),
  total_minor: z.coerce.number(),
  status: z.string(),
  paid_at: z.string().nullable(),
})
type CommerceDocument = z.infer<typeof documentSchema>

const paymentLinkSchema = z.object({
  id: z.string(),
  document_id: z.string(),
  provider: z.string(),
  checkout_url: z.string().nullable(),
  status: z.string(),
  paid_at: z.string().nullable(),
})
type PaymentLink = z.infer<typeof paymentLinkSchema>

const crmRowSchema = z.object({
  id: z.string(),
  stage: z.string(),
  data: jsonRecord.nullable().transform((value) => value ?? {}),
})
type CrmRow = z.infer<typeof crmRowSchema>

const DEMO_NOW = '2026-12-27T09:00:00.000Z'

const DEMO_BRANCHES: Branch[] = [
  { id: 'demo-branch-ruh', name: 'فرع الرياض', code: 'RUH-01', country_code: 'SA', city: 'الرياض', timezone: 'Asia/Riyadh', default_currency: 'SAR', tax_number: '300000000000003', address: { line1: 'طريق الملك فهد', city: 'الرياض' }, is_active: true },
  { id: 'demo-branch-dxb', name: 'فرع دبي', code: 'DXB-01', country_code: 'AE', city: 'دبي', timezone: 'Asia/Dubai', default_currency: 'AED', tax_number: null, address: { line1: 'شارع الشيخ زايد', city: 'دبي' }, is_active: true },
  { id: 'demo-branch-cai', name: 'فرع القاهرة', code: 'CAI-01', country_code: 'EG', city: 'القاهرة', timezone: 'Africa/Cairo', default_currency: 'EGP', tax_number: null, address: { line1: 'التجمع الخامس', city: 'القاهرة' }, is_active: false },
]
const DEMO_RATES: CurrencyRate[] = [
  { id: 'demo-rate-1', base_currency: 'SAR', quote_currency: 'AED', rate: '0.97920000', effective_at: DEMO_NOW },
  { id: 'demo-rate-2', base_currency: 'SAR', quote_currency: 'EGP', rate: '13.10000000', effective_at: DEMO_NOW },
  { id: 'demo-rate-3', base_currency: 'EUR', quote_currency: 'SAR', rate: '4.05000000', effective_at: DEMO_NOW },
]
const DEMO_TAXES: TaxProfile[] = [
  { id: 'demo-tax-sa', name: 'VAT السعودية 15%', country_code: 'SA', rate_bps: 1500, tax_inclusive: false, is_default: true, is_active: true },
  { id: 'demo-tax-ae', name: 'VAT الإمارات 5%', country_code: 'AE', rate_bps: 500, tax_inclusive: true, is_default: true, is_active: true },
]
const DEMO_DOCUMENTS: CommerceDocument[] = [
  { id: 'demo-doc-1', doc_type: 'invoice', doc_number: 'INV-2026-0001', currency: 'SAR', total_minor: 115_000, status: 'paid', paid_at: DEMO_NOW },
  { id: 'demo-doc-2', doc_type: 'invoice', doc_number: 'INV-2026-0002', currency: 'AED', total_minor: 52_500, status: 'sent', paid_at: null },
  { id: 'demo-doc-3', doc_type: 'quote', doc_number: 'QUO-2026-0003', currency: 'EGP', total_minor: 1_425_000, status: 'draft', paid_at: null },
]
const DEMO_LINKS: PaymentLink[] = [
  { id: 'demo-link-1', document_id: 'demo-doc-1', provider: 'moyasar', checkout_url: 'https://pay.example.invalid/demo/inv-0001', status: 'paid', paid_at: DEMO_NOW },
  { id: 'demo-link-2', document_id: 'demo-doc-2', provider: 'tap', checkout_url: 'https://pay.example.invalid/demo/inv-0002', status: 'pending', paid_at: null },
]
const DEMO_CRM: CrmRow[] = [
  { id: 'demo-crm-1', stage: 'qualified', data: { name: 'شركة الأفق للتجارة' } },
  { id: 'demo-crm-2', stage: 'proposal', data: { name: 'مؤسسة النخبة' } },
  { id: 'demo-crm-3', stage: 'lead', data: { title: 'عميل جديد — دبي' } },
]

const BRANCH_CONFIG: EntityConfig<Branch> = {
  table: 'branches',
  columns: 'id,name,code,country_code,city,timezone,default_currency,tax_number,address,is_active',
  schema: branchSchema,
  demo: DEMO_BRANCHES,
  orderBy: 'created_at',
  ascending: true,
}
const RATE_CONFIG: EntityConfig<CurrencyRate> = {
  table: 'currency_rates',
  columns: 'id,base_currency,quote_currency,rate,effective_at',
  schema: rateSchema,
  demo: DEMO_RATES,
  orderBy: 'base_currency',
  ascending: true,
}
const TAX_CONFIG: EntityConfig<TaxProfile> = {
  table: 'tax_profiles',
  columns: 'id,name,country_code,rate_bps,tax_inclusive,is_default,is_active',
  schema: taxSchema,
  demo: DEMO_TAXES,
  orderBy: 'country_code',
  ascending: true,
}
const DOCUMENT_CONFIG: EntityConfig<CommerceDocument> = {
  table: 'commerce_documents',
  columns: 'id,doc_type,doc_number,currency,total_minor,status,paid_at',
  schema: documentSchema,
  demo: DEMO_DOCUMENTS,
  orderBy: 'created_at',
  limit: 30,
}
const LINK_CONFIG: EntityConfig<PaymentLink> = {
  table: 'payment_links',
  columns: 'id,document_id,provider,checkout_url,status,paid_at',
  schema: paymentLinkSchema,
  demo: DEMO_LINKS,
  orderBy: 'created_at',
  limit: 100,
}
const CRM_CONFIG: EntityConfig<CrmRow> = {
  table: 'crm_records',
  columns: 'id,stage,data',
  schema: crmRowSchema,
  demo: DEMO_CRM,
  orderBy: 'created_at',
  limit: 100,
}

function contactTitle(row: CrmRow): string {
  return str(row.data.name) || str(row.data.title) || row.id.slice(0, 8)
}

/* ------------------------------------------------------------------ */
/* Branches                                                            */
/* ------------------------------------------------------------------ */

interface BranchForm {
  id: string | null
  name: string
  code: string
  country_code: string
  city: string
  timezone: string
  default_currency: string
  tax_number: string
  line1: string
  address: Record<string, unknown>
  is_active: boolean
}

const EMPTY_BRANCH: BranchForm = {
  id: null, name: '', code: '', country_code: 'SA', city: '', timezone: 'Asia/Riyadh',
  default_currency: 'SAR', tax_number: '', line1: '', address: {}, is_active: true,
}

function BranchesSection({ workspace, branches }: { workspace: P2Workspace; branches: EntityRows<Branch> }) {
  const ctx = liveContext(workspace)
  const canManage = canManageRole(workspace)
  const [form, setForm] = useState<BranchForm>(EMPTY_BRANCH)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')

  const patch = (changes: Partial<BranchForm>) => setForm((previous) => ({ ...previous, ...changes }))

  const edit = (branch: Branch) => setForm({
    id: branch.id,
    name: branch.name,
    code: branch.code,
    country_code: branch.country_code,
    city: branch.city,
    timezone: branch.timezone,
    default_currency: branch.default_currency,
    tax_number: branch.tax_number ?? '',
    line1: str(branch.address.line1),
    address: branch.address,
    is_active: branch.is_active,
  })

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    const name = form.name.trim()
    const code = form.code.trim()
    const city = form.city.trim()
    const country = form.country_code.trim().toUpperCase()
    if (!name || !code || !city || !/^[A-Z]{2}$/.test(country)) {
      setNotice('أكمل الاسم والرمز والمدينة والدولة (حرفان).')
      return
    }
    const address = { ...form.address, line1: form.line1.trim(), city }
    const taxNumber = form.tax_number.trim()
    setBusy(true)
    setNotice('')
    try {
      if (ctx) {
        await runRpc(ctx, 'upsert_branch', {
          p_org_id: ctx.orgId,
          p_id: form.id,
          p_name: name,
          p_code: code,
          p_country_code: country,
          p_city: city,
          p_timezone: form.timezone,
          p_default_currency: form.default_currency,
          p_tax_number: taxNumber || null,
          p_address: address,
          p_is_active: form.is_active,
        })
        branches.reload()
        setNotice('تم حفظ الفرع.')
      } else {
        const row: Branch = {
          id: form.id ?? newId(), name, code, country_code: country, city, timezone: form.timezone,
          default_currency: form.default_currency, tax_number: taxNumber || null, address, is_active: form.is_active,
        }
        branches.setLocal((previous) => (previous.some((item) => item.id === row.id)
          ? previous.map((item) => (item.id === row.id ? row : item))
          : [...previous, row]))
        setNotice('تم الحفظ محليًا فقط.')
      }
      setForm(EMPTY_BRANCH)
    } catch (error) {
      setNotice(errorText('تعذر حفظ الفرع', error))
    } finally {
      setBusy(false)
    }
  }

  const remove = async (branch: Branch) => {
    if (!window.confirm(`حذف الفرع «${branch.name}»؟`)) return
    setBusy(true)
    setNotice('')
    try {
      if (ctx) {
        await runRpc(ctx, 'delete_branch', { p_org_id: ctx.orgId, p_id: branch.id })
        branches.reload()
      } else {
        branches.setLocal((previous) => previous.filter((item) => item.id !== branch.id))
      }
      if (form.id === branch.id) setForm(EMPTY_BRANCH)
      setNotice('تم حذف الفرع.')
    } catch (error) {
      setNotice(errorText('تعذر حذف الفرع', error))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="p4-grid">
      <section className="card p4-card">
        <Heading eyebrow="BRANCHES" title="الفروع" local={!ctx} />
        {branches.loading && <p className="p4-muted">جارٍ التحميل…</p>}
        {branches.error && <p className="p4-notice" role="alert">{branches.error}</p>}
        <div className="p4-list">
          {branches.rows.map((branch) => (
            <div className="p4-row" key={branch.id}>
              <div>
                <strong>{branch.name} <small>{branch.code}</small></strong>
                <span>{branch.city} · {branch.country_code} · {branch.default_currency} · {branch.timezone}</span>
                {branch.tax_number && <span>الرقم الضريبي: <bdi>{branch.tax_number}</bdi></span>}
              </div>
              <span className={branch.is_active ? 'p4-pill ok' : 'p4-pill off'}>{branch.is_active ? 'نشط' : 'متوقف'}</span>
              {canManage && (
                <div className="p4-row-actions">
                  <button type="button" className="p4-mini" onClick={() => edit(branch)}>تعديل</button>
                  <button type="button" className="p4-mini danger" disabled={busy} onClick={() => void remove(branch)}>حذف</button>
                </div>
              )}
            </div>
          ))}
          {!branches.loading && branches.rows.length === 0 && <p className="p4-muted">لا توجد فروع بعد.</p>}
        </div>
      </section>

      <form className="card p4-card" onSubmit={(event) => void submit(event)}>
        <Heading eyebrow="BRANCH" title={form.id ? 'تعديل فرع' : 'فرع جديد'} local={!ctx} />
        <div className="p4-form">
          <Field label="الاسم"><input value={form.name} maxLength={160} onChange={(event) => patch({ name: event.target.value })} /></Field>
          <Field label="الرمز"><input dir="ltr" value={form.code} maxLength={40} onChange={(event) => patch({ code: event.target.value })} /></Field>
          <Field label="الدولة">
            <select value={form.country_code} onChange={(event) => patch({ country_code: event.target.value })}>
              {COUNTRIES.map((country) => <option key={country.code} value={country.code}>{country.label}</option>)}
            </select>
          </Field>
          <Field label="المدينة"><input value={form.city} maxLength={120} onChange={(event) => patch({ city: event.target.value })} /></Field>
          <Field label="المنطقة الزمنية">
            <select value={form.timezone} onChange={(event) => patch({ timezone: event.target.value })}>
              {TIMEZONES.map((zone) => <option key={zone} value={zone}>{zone}</option>)}
            </select>
          </Field>
          <Field label="العملة الافتراضية">
            <select value={form.default_currency} onChange={(event) => patch({ default_currency: event.target.value })}>
              {CURRENCIES.map((currency) => <option key={currency} value={currency}>{currency}</option>)}
            </select>
          </Field>
          <Field label="الرقم الضريبي"><input dir="ltr" value={form.tax_number} maxLength={40} onChange={(event) => patch({ tax_number: event.target.value })} /></Field>
          <Field label="العنوان"><input value={form.line1} maxLength={200} onChange={(event) => patch({ line1: event.target.value })} /></Field>
          <label className="p4-check p4-wide">
            <input type="checkbox" checked={form.is_active} onChange={(event) => patch({ is_active: event.target.checked })} /> فرع نشط
          </label>
        </div>
        <div className="p4-actions">
          <button className="primary" disabled={busy || !canManage}>{busy ? 'جارٍ الحفظ…' : 'حفظ الفرع'}</button>
          {form.id && <button type="button" className="p4-mini" onClick={() => setForm(EMPTY_BRANCH)}>إلغاء التعديل</button>}
        </div>
        {!canManage && <p className="p4-muted">التعديل متاح للمالك والمدير فقط.</p>}
        <Notice text={notice} />
      </form>
    </div>
  )
}

/* ------------------------------------------------------------------ */
/* Currencies & VAT                                                    */
/* ------------------------------------------------------------------ */

interface TaxValues {
  id: string | null
  name: string
  country_code: string
  rate_bps: number
  tax_inclusive: boolean
  is_default: boolean
  is_active: boolean
}

interface TaxForm {
  id: string | null
  name: string
  country_code: string
  percent: string
  tax_inclusive: boolean
  is_default: boolean
  is_active: boolean
}

const EMPTY_TAX: TaxForm = {
  id: null, name: '', country_code: 'SA', percent: '15', tax_inclusive: false, is_default: false, is_active: true,
}

const TAX_PRESETS: ReadonlyArray<{ label: string; name: string; country: string }> = [
  { label: 'SAR 15%', name: 'VAT السعودية 15%', country: 'SA' },
  { label: 'AED 5%', name: 'VAT الإمارات 5%', country: 'AE' },
  { label: 'EGP 14%', name: 'VAT مصر 14%', country: 'EG' },
  { label: 'EUR / ES 21%', name: 'IVA إسبانيا 21%', country: 'ES' },
]

function RatesCard({ workspace, rates }: { workspace: P2Workspace; rates: EntityRows<CurrencyRate> }) {
  const ctx = liveContext(workspace)
  const canManage = canManageRole(workspace)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [base, setBase] = useState('SAR')
  const [quote, setQuote] = useState('AED')
  const [rate, setRate] = useState('')
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const [convAmount, setConvAmount] = useState('100')
  const [convFrom, setConvFrom] = useState('SAR')
  const [convTo, setConvTo] = useState('AED')

  const conversion = useMemo(() => {
    if (convFrom === convTo) return { text: 'اختر عملتين مختلفتين.', ok: false }
    const direct = rates.rows.find((item) => item.base_currency === convFrom && item.quote_currency === convTo)
    if (!direct) return { text: 'لا يوجد سعر صرف محفوظ لهذا الزوج.', ok: false }
    try {
      const minor = majorToMinor(convAmount, convFrom)
      const converted = convertMinorAmount(minor, convFrom, convTo, direct.rate)
      return { text: `${money(minor, convFrom)} ← ${money(converted, convTo)}`, ok: true }
    } catch {
      return { text: 'أدخل مبلغًا صالحًا.', ok: false }
    }
  }, [rates.rows, convAmount, convFrom, convTo])

  const reset = () => { setEditingId(null); setRate('') }

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (base === quote || !/^\d+(\.\d{1,8})?$/.test(rate.trim()) || Number(rate) <= 0) {
      setNotice('اختر عملتين مختلفتين وأدخل سعرًا موجبًا (حتى 8 خانات عشرية).')
      return
    }
    setBusy(true)
    setNotice('')
    try {
      const effectiveAt = new Date().toISOString()
      if (ctx) {
        await runRpc(ctx, 'upsert_currency_rate', {
          p_org_id: ctx.orgId,
          p_id: editingId,
          p_base_currency: base,
          p_quote_currency: quote,
          p_rate: rate.trim(),
          p_effective_at: effectiveAt,
        })
        rates.reload()
        setNotice('تم حفظ سعر الصرف.')
      } else {
        const row: CurrencyRate = {
          id: editingId ?? newId(), base_currency: base, quote_currency: quote,
          rate: rate.trim(), effective_at: effectiveAt,
        }
        rates.setLocal((previous) => {
          const others = previous.filter((item) => item.id !== row.id
            && !(item.base_currency === base && item.quote_currency === quote))
          return [...others, row]
        })
        setNotice('تم الحفظ محليًا فقط.')
      }
      reset()
    } catch (error) {
      setNotice(errorText('تعذر حفظ سعر الصرف', error))
    } finally {
      setBusy(false)
    }
  }

  const remove = async (item: CurrencyRate) => {
    if (!window.confirm(`حذف سعر ${item.base_currency}/${item.quote_currency}؟`)) return
    setBusy(true)
    try {
      if (ctx) {
        await runRpc(ctx, 'delete_currency_rate', { p_org_id: ctx.orgId, p_id: item.id })
        rates.reload()
      } else {
        rates.setLocal((previous) => previous.filter((row) => row.id !== item.id))
      }
      setNotice('تم حذف سعر الصرف.')
    } catch (error) {
      setNotice(errorText('تعذر حذف سعر الصرف', error))
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="card p4-card">
      <Heading eyebrow="CURRENCY RATES" title="أسعار الصرف" local={!ctx} />
      {rates.loading && <p className="p4-muted">جارٍ التحميل…</p>}
      {rates.error && <p className="p4-notice" role="alert">{rates.error}</p>}
      <div className="p4-list">
        {rates.rows.map((item) => (
          <div className="p4-row" key={item.id}>
            <div>
              <strong dir="ltr">1 {item.base_currency} = {item.rate} {item.quote_currency}</strong>
              <span>ساري منذ {item.effective_at.slice(0, 10)}</span>
            </div>
            {canManage && (
              <div className="p4-row-actions">
                <button type="button" className="p4-mini" onClick={() => {
                  setEditingId(item.id); setBase(item.base_currency); setQuote(item.quote_currency); setRate(item.rate)
                }}>تعديل</button>
                <button type="button" className="p4-mini danger" disabled={busy} onClick={() => void remove(item)}>حذف</button>
              </div>
            )}
          </div>
        ))}
        {!rates.loading && rates.rows.length === 0 && <p className="p4-muted">لا توجد أسعار صرف.</p>}
      </div>
      <form className="p4-form p4-inline" onSubmit={(event) => void submit(event)}>
        <Field label="من"><select value={base} onChange={(event) => setBase(event.target.value)}>
          {CURRENCIES.map((currency) => <option key={currency}>{currency}</option>)}</select></Field>
        <Field label="إلى"><select value={quote} onChange={(event) => setQuote(event.target.value)}>
          {CURRENCIES.map((currency) => <option key={currency}>{currency}</option>)}</select></Field>
        <Field label="السعر"><input dir="ltr" inputMode="decimal" value={rate} onChange={(event) => setRate(event.target.value)} placeholder="3.75" /></Field>
        <button className="primary" disabled={busy || !canManage}>{editingId ? 'تحديث' : 'إضافة'}</button>
        {editingId && <button type="button" className="p4-mini" onClick={reset}>إلغاء</button>}
      </form>
      <Notice text={notice} />
      <div className="p4-converter">
        <strong>معاينة المحوّل</strong>
        <div className="p4-form p4-inline">
          <Field label="المبلغ"><input dir="ltr" inputMode="decimal" value={convAmount} onChange={(event) => setConvAmount(event.target.value)} /></Field>
          <Field label="من"><select value={convFrom} onChange={(event) => setConvFrom(event.target.value)}>
            {CURRENCIES.map((currency) => <option key={currency}>{currency}</option>)}</select></Field>
          <Field label="إلى"><select value={convTo} onChange={(event) => setConvTo(event.target.value)}>
            {CURRENCIES.map((currency) => <option key={currency}>{currency}</option>)}</select></Field>
        </div>
        <p className={conversion.ok ? 'p4-result' : 'p4-muted'}>{conversion.text}</p>
      </div>
    </section>
  )
}

function TaxCard({ workspace, taxes }: { workspace: P2Workspace; taxes: EntityRows<TaxProfile> }) {
  const ctx = liveContext(workspace)
  const canManage = canManageRole(workspace)
  const [form, setForm] = useState<TaxForm>(EMPTY_TAX)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')

  const patch = (changes: Partial<TaxForm>) => setForm((previous) => ({ ...previous, ...changes }))

  const save = async (values: TaxValues) => {
    setBusy(true)
    setNotice('')
    try {
      if (ctx) {
        await runRpc(ctx, 'upsert_tax_profile', {
          p_org_id: ctx.orgId,
          p_id: values.id,
          p_name: values.name,
          p_country_code: values.country_code,
          p_rate_bps: values.rate_bps,
          p_tax_inclusive: values.tax_inclusive,
          p_is_default: values.is_default,
          p_is_active: values.is_active,
        })
        taxes.reload()
        setNotice('تم حفظ الملف الضريبي.')
      } else {
        const row: TaxProfile = {
          id: values.id ?? newId(), name: values.name, country_code: values.country_code,
          rate_bps: values.rate_bps, tax_inclusive: values.tax_inclusive,
          is_default: values.is_default, is_active: values.is_active,
        }
        taxes.setLocal((previous) => {
          const cleared = values.is_default
            ? previous.map((item) => (item.country_code === row.country_code ? { ...item, is_default: false } : item))
            : previous
          return cleared.some((item) => item.id === row.id)
            ? cleared.map((item) => (item.id === row.id ? row : item))
            : [...cleared, row]
        })
        setNotice('تم الحفظ محليًا فقط.')
      }
      setForm(EMPTY_TAX)
    } catch (error) {
      setNotice(errorText('تعذر حفظ الملف الضريبي', error))
    } finally {
      setBusy(false)
    }
  }

  const submit = (event: FormEvent) => {
    event.preventDefault()
    const bps = percentToBps(form.percent)
    const name = form.name.trim()
    if (!name || bps === null) {
      setNotice('أدخل اسمًا ونسبة صالحة بين 0 و100%.')
      return
    }
    void save({ ...form, name, rate_bps: bps })
  }

  const applyPreset = (preset: (typeof TAX_PRESETS)[number]) => {
    const existing = taxes.rows.find((item) => item.name === preset.name && item.country_code === preset.country)
    void save({
      id: existing?.id ?? null,
      name: preset.name,
      country_code: preset.country,
      rate_bps: getVatRateBps(preset.country),
      tax_inclusive: existing?.tax_inclusive ?? false,
      is_default: true,
      is_active: true,
    })
  }

  const remove = async (item: TaxProfile) => {
    if (!window.confirm(`حذف «${item.name}»؟`)) return
    setBusy(true)
    try {
      if (ctx) {
        await runRpc(ctx, 'delete_tax_profile', { p_org_id: ctx.orgId, p_id: item.id })
        taxes.reload()
      } else {
        taxes.setLocal((previous) => previous.filter((row) => row.id !== item.id))
      }
      setNotice('تم حذف الملف الضريبي.')
    } catch (error) {
      setNotice(errorText('تعذر حذف الملف الضريبي', error))
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="card p4-card">
      <Heading eyebrow="TAX PROFILES" title="الملفات الضريبية (VAT)" local={!ctx} />
      <div className="p4-chips" aria-label="قوالب جاهزة">
        {TAX_PRESETS.map((preset) => (
          <button key={preset.label} type="button" className="p4-chip" disabled={busy || !canManage} onClick={() => applyPreset(preset)}>
            {preset.label}
          </button>
        ))}
      </div>
      {taxes.loading && <p className="p4-muted">جارٍ التحميل…</p>}
      {taxes.error && <p className="p4-notice" role="alert">{taxes.error}</p>}
      <div className="p4-list">
        {taxes.rows.map((item) => (
          <div className="p4-row" key={item.id}>
            <div>
              <strong>{item.name}</strong>
              <span>{item.country_code} · {bpsToPercent(item.rate_bps)}% · {item.tax_inclusive ? 'شامل للضريبة' : 'غير شامل'}</span>
            </div>
            <span className="p4-pills">
              {item.is_default && <span className="p4-pill ok">افتراضي</span>}
              {!item.is_active && <span className="p4-pill off">متوقف</span>}
            </span>
            {canManage && (
              <div className="p4-row-actions">
                <button type="button" className="p4-mini" onClick={() => setForm({
                  id: item.id, name: item.name, country_code: item.country_code, percent: bpsToPercent(item.rate_bps),
                  tax_inclusive: item.tax_inclusive, is_default: item.is_default, is_active: item.is_active,
                })}>تعديل</button>
                <button type="button" className="p4-mini danger" disabled={busy} onClick={() => void remove(item)}>حذف</button>
              </div>
            )}
          </div>
        ))}
        {!taxes.loading && taxes.rows.length === 0 && <p className="p4-muted">لا توجد ملفات ضريبية.</p>}
      </div>
      <form className="p4-form" onSubmit={submit}>
        <Field label="الاسم"><input value={form.name} maxLength={120} onChange={(event) => patch({ name: event.target.value })} /></Field>
        <Field label="الدولة">
          <select value={form.country_code} onChange={(event) => patch({ country_code: event.target.value })}>
            {COUNTRIES.map((country) => <option key={country.code} value={country.code}>{country.label}</option>)}
          </select>
        </Field>
        <Field label="النسبة %"><input dir="ltr" inputMode="decimal" value={form.percent} onChange={(event) => patch({ percent: event.target.value })} /></Field>
        <div className="p4-checks p4-wide">
          <label className="p4-check"><input type="checkbox" checked={form.tax_inclusive} onChange={(event) => patch({ tax_inclusive: event.target.checked })} /> الأسعار شاملة الضريبة</label>
          <label className="p4-check"><input type="checkbox" checked={form.is_default} onChange={(event) => patch({ is_default: event.target.checked })} /> افتراضي للدولة</label>
          <label className="p4-check"><input type="checkbox" checked={form.is_active} onChange={(event) => patch({ is_active: event.target.checked })} /> نشط</label>
        </div>
        <div className="p4-actions p4-wide">
          <button className="primary" disabled={busy || !canManage}>{form.id ? 'تحديث الملف' : 'إضافة ملف'}</button>
          {form.id && <button type="button" className="p4-mini" onClick={() => setForm(EMPTY_TAX)}>إلغاء</button>}
        </div>
      </form>
      <Notice text={notice} />
    </section>
  )
}

/* ------------------------------------------------------------------ */
/* Quote / invoice builder                                             */
/* ------------------------------------------------------------------ */

interface LineDraft { key: number; name: string; quantity: string; price: string }

const createDocumentResponseSchema = z.object({
  documentId: z.string(),
  docNumber: z.string(),
  totals: z.object({
    subtotalMinor: z.number(),
    taxMinor: z.number(),
    totalMinor: z.number(),
    netMinor: z.number(),
  }),
  invoiceHtml: z.string().optional(),
})

interface CreatedDocument {
  documentId: string
  docNumber: string
  signature: string
  invoiceHtml: string | null
}

interface PendingKey { key: string; signature: string }

function BuilderSection({
  workspace, branches, taxes, contacts, documents, links, onCreated, onOpenPayments,
}: {
  workspace: P2Workspace
  branches: EntityRows<Branch>
  taxes: EntityRows<TaxProfile>
  contacts: EntityRows<CrmRow>
  documents: EntityRows<CommerceDocument>
  links: EntityRows<PaymentLink>
  onCreated: (documentId: string) => void
  onOpenPayments: () => void
}) {
  const ctx = liveContext(workspace)
  const canCreate = canCreateRole(workspace)
  const iframeRef = useRef<HTMLIFrameElement>(null)
  const [docType, setDocType] = useState<'quote' | 'invoice'>('invoice')
  const [branchId, setBranchId] = useState('')
  const [currency, setCurrency] = useState('SAR')
  const [taxProfileId, setTaxProfileId] = useState('')
  const [ratePercent, setRatePercent] = useState('15')
  const [taxInclusive, setTaxInclusive] = useState(false)
  const [recordId, setRecordId] = useState('')
  const [dueDate, setDueDate] = useState('')
  const [lines, setLines] = useState<LineDraft[]>([{ key: 1, name: '', quantity: '1', price: '' }])
  const [nextKey, setNextKey] = useState(2)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const [created, setCreated] = useState<CreatedDocument | null>(null)
  const [pending, setPending] = useState<PendingKey | null>(null)

  const branch = branches.rows.find((item) => item.id === branchId) ?? null
  const activeTaxes = taxes.rows.filter((item) => item.is_active)

  const draft = useMemo(() => {
    const errors: string[] = []
    const items: Array<{ name: string; quantity: number; unitPriceMinor: number }> = []
    lines.forEach((line, index) => {
      const name = line.name.trim()
      if (!name && !line.price.trim()) return
      const quantityText = line.quantity.trim()
      const quantity = Number(quantityText)
      if (!name) { errors.push(`البند ${index + 1}: الاسم مطلوب`); return }
      if (!/^\d{1,6}(\.\d{1,3})?$/.test(quantityText) || quantity <= 0) {
        errors.push(`البند ${index + 1}: كمية غير صالحة`)
        return
      }
      try {
        items.push({ name, quantity, unitPriceMinor: majorToMinor(line.price.trim(), currency) })
      } catch {
        errors.push(`البند ${index + 1}: سعر غير صالح لعملة ${currency}`)
      }
    })
    const bps = percentToBps(ratePercent)
    if (bps === null) errors.push('نسبة الضريبة غير صالحة')
    let totals: CalculatedTotals | null = null
    if (errors.length === 0 && items.length > 0 && bps !== null) {
      try {
        totals = calculateTotals({ lineItems: items, taxRateBps: bps, taxInclusive, currency })
      } catch {
        errors.push('تعذر حساب الإجماليات')
      }
    }
    return { items, errors, bps, totals }
  }, [lines, ratePercent, taxInclusive, currency])

  const signature = JSON.stringify({
    docType, branchId, recordId, currency, bps: draft.bps, taxInclusive, items: draft.items, dueDate,
  })
  const createdMatches = created !== null && created.signature === signature
  const paymentUrl = createdMatches
    ? links.rows.find((item) => item.document_id === created.documentId && safeHref(item.checkout_url))?.checkout_url ?? undefined
    : undefined
  const docNumber = createdMatches ? created.docNumber : null

  const invoiceInput = useMemo<InvoiceData | null>(() => {
    if (!draft.totals) return null
    return {
      invoiceNumber: docNumber ?? 'DRAFT',
      docType,
      brandingName: ctx?.orgName ?? workspace.organizationName ?? 'Command System',
      branchName: branch?.name,
      taxNumber: branch?.tax_number ?? undefined,
      taxRateBps: draft.totals.taxRateBps,
      taxInclusive: draft.totals.taxInclusive,
      lineItems: draft.totals.lines.map((line) => ({
        name: line.name ?? '', quantity: line.quantity, unitMinor: line.unitPriceMinor,
      })),
      subtotalMinor: draft.totals.subtotalMinor,
      taxMinor: draft.totals.taxMinor,
      totalMinor: draft.totals.totalMinor,
      paymentUrl,
      locale: 'ar',
      currency,
    }
  }, [draft.totals, docNumber, docType, ctx?.orgName, workspace.organizationName, branch, paymentUrl, currency])

  const previewHtml = useMemo(() => {
    if (createdMatches && created.invoiceHtml && !paymentUrl) return created.invoiceHtml
    return invoiceInput ? renderInvoiceHtml(invoiceInput) : null
  }, [createdMatches, created, paymentUrl, invoiceInput])

  const updateLine = (key: number, changes: Partial<LineDraft>) =>
    setLines((previous) => previous.map((line) => (line.key === key ? { ...line, ...changes } : line)))

  const addLine = () => {
    setLines((previous) => [...previous, { key: nextKey, name: '', quantity: '1', price: '' }])
    setNextKey((value) => value + 1)
  }

  const applyTaxProfile = (profile: TaxProfile) => {
    setTaxProfileId(profile.id)
    setRatePercent(bpsToPercent(profile.rate_bps))
    setTaxInclusive(profile.tax_inclusive)
  }

  const chooseBranch = (id: string) => {
    setBranchId(id)
    const selected = branches.rows.find((item) => item.id === id)
    if (!selected) return
    if (CURRENCIES.includes(selected.default_currency)) setCurrency(selected.default_currency)
    const profile = activeTaxes.find((item) => item.country_code === selected.country_code && item.is_default)
    if (profile) applyTaxProfile(profile)
  }

  const chooseTaxProfile = (id: string) => {
    const profile = activeTaxes.find((item) => item.id === id)
    if (profile) applyTaxProfile(profile)
    else setTaxProfileId('')
  }

  const create = async () => {
    const totals = draft.totals
    if (!totals || draft.errors.length > 0) {
      setNotice(draft.errors[0] ?? 'أضف بندًا واحدًا على الأقل.')
      return
    }
    setNotice('')
    if (!ctx) {
      const id = newId()
      const number = `DEMO-${String(documents.rows.length + 1).padStart(4, '0')}`
      documents.setLocal((previous) => [{
        id, doc_type: docType, doc_number: number, currency, total_minor: totals.totalMinor, status: 'draft', paid_at: null,
      }, ...previous])
      setCreated({ documentId: id, docNumber: number, signature, invoiceHtml: null })
      onCreated(id)
      setNotice('أُنشئ المستند محليًا فقط.')
      return
    }
    if (!ctx.token) {
      setNotice('انتهت الجلسة، سجّل الدخول مرة أخرى.')
      return
    }
    const key = pending && pending.signature === signature ? pending.key : newId()
    setPending({ key, signature })
    setBusy(true)
    try {
      const raw = await callP2Api<unknown>('/api/commerce/documents', ctx.token, {
        organizationId: ctx.orgId,
        docType,
        branchId: branchId || undefined,
        recordId: recordId || undefined,
        currency,
        taxRateBps: totals.taxRateBps,
        taxInclusive: totals.taxInclusive,
        lineItems: draft.items,
        dueAt: dueDate ? new Date(`${dueDate}T23:59:59`).toISOString() : undefined,
        idempotencyKey: key,
      })
      const parsed = createDocumentResponseSchema.safeParse(raw)
      if (!parsed.success) throw new Error('INVALID_API_RESPONSE')
      setCreated({
        documentId: parsed.data.documentId,
        docNumber: parsed.data.docNumber,
        signature,
        invoiceHtml: parsed.data.invoiceHtml ?? null,
      })
      setPending(null)
      documents.reload()
      onCreated(parsed.data.documentId)
      setNotice(`تم إنشاء ${docType === 'quote' ? 'عرض السعر' : 'الفاتورة'} ${parsed.data.docNumber}.`)
    } catch (error) {
      setNotice(errorText('تعذر إنشاء المستند', error))
    } finally {
      setBusy(false)
    }
  }

  const print = () => {
    try {
      iframeRef.current?.contentWindow?.print()
    } catch {
      setNotice('تعذرت الطباعة من هذا المتصفح.')
    }
  }

  const downloadPdf = () => {
    if (!invoiceInput) return
    try {
      const bytes = generateMinimalPdf(invoiceInput)
      const blob = new Blob([bytes as BlobPart], { type: 'application/pdf' })
      const url = URL.createObjectURL(blob)
      const anchor = document.createElement('a')
      anchor.href = url
      anchor.download = `${(docNumber ?? 'INV-DRAFT').replace(/[^A-Za-z0-9_-]/g, '-')}.pdf`
      anchor.click()
      URL.revokeObjectURL(url)
    } catch {
      setNotice('تعذر إنشاء ملف PDF.')
    }
  }

  return (
    <div className="p4-grid">
      <section className="card p4-card">
        <Heading eyebrow="QUOTE / INVOICE" title="منشئ عروض الأسعار والفواتير" local={!ctx} />
        <div className="p4-form">
          <Field label="نوع المستند">
            <select value={docType} onChange={(event) => setDocType(event.target.value === 'quote' ? 'quote' : 'invoice')}>
              <option value="invoice">فاتورة</option><option value="quote">عرض سعر</option>
            </select>
          </Field>
          <Field label="الفرع">
            <select value={branchId} onChange={(event) => chooseBranch(event.target.value)}>
              <option value="">— بدون فرع —</option>
              {branches.rows.filter((item) => item.is_active).map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select>
          </Field>
          <Field label="العملة">
            <select value={currency} onChange={(event) => setCurrency(event.target.value)}>
              {CURRENCIES.map((item) => <option key={item}>{item}</option>)}
            </select>
          </Field>
          <Field label="الملف الضريبي">
            <select value={taxProfileId} onChange={(event) => chooseTaxProfile(event.target.value)}>
              <option value="">— مخصص —</option>
              {activeTaxes.map((item) => <option key={item.id} value={item.id}>{item.name} ({bpsToPercent(item.rate_bps)}%)</option>)}
            </select>
          </Field>
          <Field label="نسبة الضريبة %">
            <input dir="ltr" inputMode="decimal" value={ratePercent} onChange={(event) => { setRatePercent(event.target.value); setTaxProfileId('') }} />
          </Field>
          <label className="p4-check">
            <input type="checkbox" checked={taxInclusive} onChange={(event) => { setTaxInclusive(event.target.checked); setTaxProfileId('') }} /> الأسعار شاملة الضريبة
          </label>
          <Field label="العميل (CRM)">
            <select value={recordId} onChange={(event) => setRecordId(event.target.value)}>
              <option value="">— بدون عميل —</option>
              {contacts.rows.map((item) => <option key={item.id} value={item.id}>{contactTitle(item)}</option>)}
            </select>
          </Field>
          <Field label="تاريخ الاستحقاق (اختياري)">
            <input type="date" value={dueDate} onChange={(event) => setDueDate(event.target.value)} />
          </Field>
        </div>

        <div className="p4-lines">
          <div className="p4-line p4-line-head"><span>البند</span><span>الكمية</span><span>سعر الوحدة ({currency})</span><span /></div>
          {lines.map((line) => (
            <div className="p4-line" key={line.key}>
              <input aria-label="اسم البند" value={line.name} maxLength={200} onChange={(event) => updateLine(line.key, { name: event.target.value })} />
              <input aria-label="الكمية" dir="ltr" inputMode="decimal" value={line.quantity} onChange={(event) => updateLine(line.key, { quantity: event.target.value })} />
              <input aria-label="سعر الوحدة" dir="ltr" inputMode="decimal" value={line.price} placeholder="0.00" onChange={(event) => updateLine(line.key, { price: event.target.value })} />
              <button type="button" className="p4-mini danger" disabled={lines.length === 1}
                onClick={() => setLines((previous) => previous.filter((item) => item.key !== line.key))}>حذف</button>
            </div>
          ))}
          <button type="button" className="p4-mini" onClick={addLine}>+ إضافة بند</button>
        </div>

        {draft.totals ? (
          <div className="p4-totals">
            <div><span>المجموع الفرعي</span><b>{money(draft.totals.subtotalMinor, currency)}</b></div>
            <div><span>ضريبة القيمة المضافة ({bpsToPercent(draft.totals.taxRateBps)}%)</span><b>{money(draft.totals.taxMinor, currency)}</b></div>
            <div><span>الصافي قبل الضريبة</span><b>{money(draft.totals.netMinor, currency)}</b></div>
            <div className="p4-grand"><span>الإجمالي</span><b>{money(draft.totals.totalMinor, currency)}</b></div>
          </div>
        ) : (
          <p className="p4-muted">{draft.errors[0] ?? 'أضف بندًا باسم وسعر لعرض الإجماليات.'}</p>
        )}

        <div className="p4-actions">
          <button type="button" className="primary" disabled={busy || !canCreate || !draft.totals || createdMatches} onClick={() => void create()}>
            {busy ? 'جارٍ الإنشاء…' : `إنشاء ${docType === 'quote' ? 'عرض السعر' : 'الفاتورة'}`}
          </button>
          {createdMatches && <button type="button" className="p4-mini" onClick={onOpenPayments}>الانتقال إلى روابط الدفع</button>}
        </div>
        {!canCreate && <p className="p4-muted">إنشاء المستندات متاح للمالك والمدير والوكيل.</p>}
        <Notice text={notice} />
      </section>

      <section className="card p4-card">
        <Heading eyebrow="PREVIEW" title={docNumber ? `معاينة ${docNumber}` : 'معاينة قابلة للطباعة'} local={!ctx} />
        <div className="p4-actions">
          <button type="button" className="p4-mini" disabled={!previewHtml} onClick={print}>طباعة</button>
          <button type="button" className="p4-mini" disabled={!invoiceInput} onClick={downloadPdf}>تنزيل PDF</button>
        </div>
        <p className="p4-muted">نسخة PDF مبسطة — للطباعة العربية استخدم المعاينة.</p>
        {previewHtml
          ? <iframe ref={iframeRef} className="p4-preview" title="معاينة المستند" sandbox="allow-same-origin allow-modals" srcDoc={previewHtml} />
          : <div className="p4-preview p4-preview-empty">ستظهر المعاينة بعد إدخال بند صالح.</div>}
      </section>
    </div>
  )
}

/* ------------------------------------------------------------------ */
/* Payment links                                                       */
/* ------------------------------------------------------------------ */

type Provider = 'moyasar' | 'tap' | 'stripe' | 'paymob'

const PROVIDERS: ReadonlyArray<{ id: Provider; label: string }> = [
  { id: 'moyasar', label: 'Moyasar' },
  { id: 'tap', label: 'Tap' },
  { id: 'stripe', label: 'Stripe' },
  { id: 'paymob', label: 'Paymob' },
]

function suggestProvider(currency: string): Provider {
  if (currency === 'SAR') return 'moyasar'
  if (currency === 'AED' || currency === 'KWD') return 'tap'
  if (currency === 'EGP') return 'paymob'
  return 'stripe'
}

const paymentLinkResponseSchema = z.object({
  paymentLinkId: z.string(),
  checkoutUrl: z.string(),
  mode: z.enum(['live', 'dry-run']),
})

const STATUS_LABELS: Record<string, string> = {
  draft: 'مسودة', sent: 'مُرسلة', paid: 'مدفوعة', void: 'ملغاة', expired: 'منتهية',
}

const FLOW_STEPS = ['مسودة', 'مُرسلة', 'رابط دفع', 'مدفوعة', 'الصفقة Won']

function DocumentStepper({ document: doc, hasLink }: { document: CommerceDocument; hasLink: boolean }) {
  const reached = doc.status === 'paid' ? 4 : hasLink ? 2 : doc.status === 'sent' ? 1 : 0
  return (
    <ol className="p4-stepper" aria-label="مسار المستند">
      {FLOW_STEPS.map((label, index) => (
        <li key={label} className={index <= reached ? 'done' : ''}><i>{index <= reached ? '✓' : index + 1}</i><span>{label}</span></li>
      ))}
    </ol>
  )
}

function PaymentsSection({
  workspace, documents, links, selectedId, onSelect,
}: {
  workspace: P2Workspace
  documents: EntityRows<CommerceDocument>
  links: EntityRows<PaymentLink>
  selectedId: string | null
  onSelect: (id: string) => void
}) {
  const ctx = liveContext(workspace)
  const canCreate = canCreateRole(workspace)
  const [providerOverride, setProviderOverride] = useState<Provider | null>(null)
  const [email, setEmail] = useState('')
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const [lastResult, setLastResult] = useState<{ documentId: string; checkoutUrl: string; mode: 'live' | 'dry-run' } | null>(null)
  const [copied, setCopied] = useState('')

  const selected = documents.rows.find((item) => item.id === selectedId) ?? documents.rows[0] ?? null
  const provider = providerOverride ?? (selected ? suggestProvider(selected.currency) : 'stripe')

  const createLink = async () => {
    if (!selected) return
    const customerEmail = email.trim()
    if (customerEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(customerEmail)) {
      setNotice('بريد العميل غير صالح.')
      return
    }
    setBusy(true)
    setNotice('')
    try {
      if (!ctx) {
        const id = newId()
        const url = `https://pay.example.invalid/demo/${id.slice(0, 8)}`
        links.setLocal((previous) => [{
          id, document_id: selected.id, provider, checkout_url: url, status: 'pending', paid_at: null,
        }, ...previous])
        setLastResult({ documentId: selected.id, checkoutUrl: url, mode: 'dry-run' })
        return
      }
      if (!ctx.token) throw new Error('API_REQUEST_FAILED')
      const raw = await callP2Api<unknown>('/api/commerce/payment-links', ctx.token, {
        organizationId: ctx.orgId,
        documentId: selected.id,
        provider,
        successUrl: window.location.origin,
        customerEmail: customerEmail || undefined,
      })
      const parsed = paymentLinkResponseSchema.safeParse(raw)
      if (!parsed.success) throw new Error('INVALID_API_RESPONSE')
      setLastResult({ documentId: selected.id, checkoutUrl: parsed.data.checkoutUrl, mode: parsed.data.mode })
      links.reload()
      documents.reload()
      setNotice('تم إنشاء رابط الدفع.')
    } catch (error) {
      setNotice(errorText('تعذر إنشاء رابط الدفع', error))
    } finally {
      setBusy(false)
    }
  }

  const copy = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url)
      setCopied(url)
    } catch {
      setNotice('تعذر النسخ، انسخ الرابط يدويًا.')
    }
  }

  const selectedLinks = selected ? links.rows.filter((item) => item.document_id === selected.id) : []
  const result = lastResult && selected && lastResult.documentId === selected.id ? lastResult : null

  return (
    <div className="p4-grid">
      <section className="card p4-card">
        <Heading eyebrow="DOCUMENTS" title="المستندات ومسار الدفع" local={!ctx} />
        <p className="p4-muted">عند وصول إشعار الدفع الموثّق تتحول الصفقة تلقائيًا إلى Won وتُسجَّل الإيرادات.</p>
        {documents.loading && <p className="p4-muted">جارٍ التحميل…</p>}
        {documents.error && <p className="p4-notice" role="alert">{documents.error}</p>}
        <div className="p4-list">
          {documents.rows.map((doc) => (
            <button type="button" key={doc.id} className={selected?.id === doc.id ? 'p4-doc selected' : 'p4-doc'} onClick={() => onSelect(doc.id)}>
              <span className="p4-doc-head">
                <strong dir="ltr">{doc.doc_number}</strong>
                <span>{doc.doc_type === 'quote' ? 'عرض سعر' : 'فاتورة'} · {money(doc.total_minor, doc.currency)}</span>
                <span className={doc.status === 'paid' ? 'p4-pill ok' : 'p4-pill'}>{STATUS_LABELS[doc.status] ?? doc.status}</span>
              </span>
              <DocumentStepper document={doc} hasLink={links.rows.some((item) => item.document_id === doc.id)} />
            </button>
          ))}
          {!documents.loading && documents.rows.length === 0 && <p className="p4-muted">لا توجد مستندات بعد — أنشئ أول مستند من تبويب المنشئ.</p>}
        </div>
      </section>

      <section className="card p4-card">
        <Heading eyebrow="PAYMENT LINK" title="رابط الدفع" local={!ctx} />
        {selected ? (
          <>
            <p className="p4-muted">المستند المحدد: <bdi>{selected.doc_number}</bdi> · {money(selected.total_minor, selected.currency)}</p>
            <div className="p4-form">
              <Field label={`مزوّد الدفع (المقترح: ${PROVIDERS.find((item) => item.id === suggestProvider(selected.currency))?.label ?? ''})`}>
                <select value={provider} onChange={(event) => setProviderOverride(PROVIDERS.find((item) => item.id === event.target.value)?.id ?? null)}>
                  {PROVIDERS.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
                </select>
              </Field>
              <Field label="بريد العميل (اختياري)">
                <input type="email" dir="ltr" value={email} onChange={(event) => setEmail(event.target.value)} />
              </Field>
            </div>
            <div className="p4-actions">
              <button type="button" className="primary" disabled={busy || !canCreate || selected.status === 'paid'} onClick={() => void createLink()}>
                {busy ? 'جارٍ الإنشاء…' : 'إنشاء رابط دفع'}
              </button>
            </div>
            {result && (
              <div className="p4-link-result">
                {result.mode === 'dry-run' && <p className="p4-warn">وضع تجريبي — لا توجد مفاتيح مزوّد</p>}
                <code dir="ltr">{result.checkoutUrl}</code>
                <button type="button" className="p4-mini" onClick={() => void copy(result.checkoutUrl)}>{copied === result.checkoutUrl ? 'تم النسخ ✓' : 'نسخ الرابط'}</button>
              </div>
            )}
            <Notice text={notice} />
            <h3 className="p4-sub">روابط هذا المستند</h3>
            <div className="p4-list">
              {selectedLinks.map((item) => {
                const href = safeHref(item.checkout_url)
                return (
                  <div className="p4-row" key={item.id}>
                    <div>
                      <strong>{PROVIDERS.find((entry) => entry.id === item.provider)?.label ?? item.provider}</strong>
                      {href ? <code dir="ltr">{href}</code> : <span>بدون رابط</span>}
                    </div>
                    <span className={item.status === 'paid' ? 'p4-pill ok' : 'p4-pill'}>{item.status === 'paid' ? 'مدفوع' : item.status === 'pending' ? 'بانتظار الدفع' : item.status}</span>
                    {href && <button type="button" className="p4-mini" onClick={() => void copy(href)}>{copied === href ? 'تم النسخ ✓' : 'نسخ'}</button>}
                  </div>
                )
              })}
              {selectedLinks.length === 0 && <p className="p4-muted">لا توجد روابط لهذا المستند.</p>}
            </div>
          </>
        ) : <p className="p4-muted">اختر مستندًا لإنشاء رابط دفع.</p>}
      </section>
    </div>
  )
}

/* ------------------------------------------------------------------ */
/* CommerceView                                                        */
/* ------------------------------------------------------------------ */

type CommerceTab = 'branches' | 'currencies' | 'builder' | 'payments'

const COMMERCE_TABS: ReadonlyArray<{ id: CommerceTab; label: string }> = [
  { id: 'branches', label: 'الفروع' },
  { id: 'currencies', label: 'العملات والضريبة' },
  { id: 'builder', label: 'عروض الأسعار والفواتير' },
  { id: 'payments', label: 'روابط الدفع' },
]

export function CommerceView({ workspace }: { workspace: P2Workspace }) {
  const [tab, setTab] = useState<CommerceTab>('branches')
  const [selectedDocId, setSelectedDocId] = useState<string | null>(null)
  const branches = useEntityRows(workspace, BRANCH_CONFIG)
  const rates = useEntityRows(workspace, RATE_CONFIG)
  const taxes = useEntityRows(workspace, TAX_CONFIG)
  const documents = useEntityRows(workspace, DOCUMENT_CONFIG)
  const links = useEntityRows(workspace, LINK_CONFIG)
  const contacts = useEntityRows(workspace, CRM_CONFIG)
  const local = !branches.live

  return (
    <div className="p4-page" dir="rtl">
      <header className="card p4-hero">
        <div>
          <span className="eyebrow">COMMERCE</span>
          <h1>الفروع والعملات والفواتير</h1>
          <p className="p4-muted">إدارة الفروع متعددة الدول، أسعار الصرف وضريبة القيمة المضافة، وإصدار عروض الأسعار والفواتير مع روابط الدفع.</p>
        </div>
        {local && <span className="p4-local-tag">{DEMO_TAG}</span>}
      </header>
      <nav className="p4-tabs" role="tablist" aria-label="أقسام التجارة">
        {COMMERCE_TABS.map((item) => (
          <button key={item.id} type="button" role="tab" aria-selected={tab === item.id}
            className={tab === item.id ? 'p4-tab active' : 'p4-tab'} onClick={() => setTab(item.id)}>{item.label}</button>
        ))}
      </nav>
      <div role="tabpanel" hidden={tab !== 'branches'}>
        <BranchesSection workspace={workspace} branches={branches} />
      </div>
      <div role="tabpanel" hidden={tab !== 'currencies'} className="p4-grid">
        <RatesCard workspace={workspace} rates={rates} />
        <TaxCard workspace={workspace} taxes={taxes} />
      </div>
      <div role="tabpanel" hidden={tab !== 'builder'}>
        <BuilderSection
          workspace={workspace}
          branches={branches}
          taxes={taxes}
          contacts={contacts}
          documents={documents}
          links={links}
          onCreated={setSelectedDocId}
          onOpenPayments={() => setTab('payments')}
        />
      </div>
      <div role="tabpanel" hidden={tab !== 'payments'}>
        <PaymentsSection workspace={workspace} documents={documents} links={links} selectedId={selectedDocId} onSelect={setSelectedDocId} />
      </div>
    </div>
  )
}

/* ------------------------------------------------------------------ */
/* Smart broadcasts                                                    */
/* ------------------------------------------------------------------ */

type SegmentDraft = Required<SegmentFilter>

const EMPTY_SEGMENT: SegmentDraft = { stages: [], leadTemperatures: [], dialects: [], branchCodes: [], tags: [] }
const DEFAULT_STAGES = ['lead', 'qualified', 'proposal', 'negotiation', 'won', 'lost']
const TEMPERATURES: ReadonlyArray<{ id: LeadTemperature; label: string }> = [
  { id: 'hot', label: 'ساخن' },
  { id: 'warm', label: 'دافئ' },
  { id: 'cold', label: 'بارد' },
]
const PLACEHOLDERS = ['{{name}}', '{{product}}', '{{branch}}', '{{price}}']
const RECIPIENT_STATUSES: ReadonlyArray<{ id: string; label: string }> = [
  { id: 'pending', label: 'قيد الانتظار' },
  { id: 'sent', label: 'أُرسلت' },
  { id: 'failed', label: 'فشلت' },
  { id: 'skipped_opt_out', label: 'تخطّي (إلغاء اشتراك)' },
  { id: 'deferred_quiet_hours', label: 'مؤجلة (ساعات الهدوء)' },
]
const CAMPAIGN_STATUS_LABELS: Record<string, string> = {
  draft: 'مسودة', scheduled: 'مجدولة', running: 'قيد التنفيذ', paused: 'متوقفة', completed: 'مكتملة',
}

const campaignSchema = z.object({
  id: z.string(),
  name: z.string(),
  segment_filter: jsonRecord.nullable().transform((value) => value ?? {}),
  template_body: z.string(),
  quiet_hours_start: z.string().nullable(),
  quiet_hours_end: z.string().nullable(),
  timezone: z.string(),
  max_per_minute: z.number(),
  status: z.string(),
  scheduled_for: z.string().nullable(),
  stats: jsonRecord.nullable().transform((value) => value ?? {}),
})
type Campaign = z.infer<typeof campaignSchema>

const conversationTemperatureSchema = z.object({
  id: z.string(),
  crm_record_id: z.string(),
  lead_temperature: z.enum(['hot', 'warm', 'cold']),
})
type ConversationTemperature = z.infer<typeof conversationTemperatureSchema>

const scheduleResponseSchema = z.object({
  campaignId: z.string(),
  scheduled: z.number(),
  stats: z.object({
    audience: z.number(),
    eligible: z.number(),
    optedOut: z.number(),
    deferredQuietHours: z.number(),
    estimatedMinutes: z.number(),
  }),
  dispatched: z.enum(['trigger', 'local']),
})
type ScheduleResult = z.infer<typeof scheduleResponseSchema>

const DEMO_CAMPAIGNS: Campaign[] = [{
  id: 'demo-campaign-1',
  name: 'عرض نهاية العام',
  segment_filter: { stages: ['qualified', 'proposal'], leadTemperatures: ['hot', 'warm'] },
  template_body: 'مرحبًا {{name}} 👋 لدينا عرض خاص على {{product}} في فرع {{branch}} بسعر {{price}}. للحجز ردّ على هذه الرسالة.',
  quiet_hours_start: '22:00',
  quiet_hours_end: '09:00',
  timezone: 'Asia/Riyadh',
  max_per_minute: 20,
  status: 'running',
  scheduled_for: DEMO_NOW,
  stats: { pending: 3, sent: 5, failed: 1, skipped_opt_out: 2, deferred_quiet_hours: 1 },
}]

const CAMPAIGN_CONFIG: EntityConfig<Campaign> = {
  table: 'broadcast_campaigns',
  columns: 'id,name,segment_filter,template_body,quiet_hours_start,quiet_hours_end,timezone,max_per_minute,status,scheduled_for,stats',
  schema: campaignSchema,
  demo: DEMO_CAMPAIGNS,
  orderBy: 'created_at',
  limit: 50,
}
const AUDIENCE_CRM_CONFIG: EntityConfig<CrmRow> = {
  table: 'crm_records',
  columns: 'id,stage,data',
  schema: crmRowSchema,
  demo: [],
  orderBy: 'created_at',
  limit: 500,
}
const CONVERSATION_CONFIG: EntityConfig<ConversationTemperature> = {
  table: 'conversations',
  columns: 'id,crm_record_id,lead_temperature',
  schema: conversationTemperatureSchema,
  demo: [],
  orderBy: 'updated_at',
  limit: 1_000,
  notNull: 'crm_record_id',
}

const DEMO_AUDIENCE: AudienceContact[] = ([
  ['أحمد العتيبي', 'lead', 'hot', 'saudi_najdi', 'RUH-01', ['vip'], false, 'باقة الذهب', '1,200 ر.س'],
  ['سارة القحطاني', 'qualified', 'warm', 'saudi_najdi', 'RUH-01', [], false, 'باقة الفضة', '800 ر.س'],
  ['محمد الشريف', 'qualified', 'hot', 'gulf', 'DXB-01', ['vip'], false, 'باقة الذهب', '1,300 د.إ'],
  ['نورة الدوسري', 'proposal', 'warm', 'saudi_najdi', 'RUH-01', ['newsletter'], false, 'باقة البلاتين', '2,000 ر.س'],
  ['خالد المنصوري', 'proposal', 'cold', 'gulf', 'DXB-01', [], false, 'باقة الفضة', '900 د.إ'],
  ['منى عبد الله', 'negotiation', 'hot', 'egyptian', 'CAI-01', ['vip'], false, 'باقة الذهب', '15,000 ج.م'],
  ['يوسف حسن', 'won', 'warm', 'egyptian', 'CAI-01', [], false, 'باقة الفضة', '9,000 ج.م'],
  ['ريم الحربي', 'qualified', 'hot', 'saudi_hejazi', 'RUH-01', ['newsletter'], false, 'باقة البلاتين', '2,000 ر.س'],
  ['فهد السبيعي', 'lead', 'cold', 'saudi_najdi', 'RUH-01', [], false, 'باقة الفضة', '800 ر.س'],
  ['ليلى الكعبي', 'proposal', 'hot', 'gulf', 'DXB-01', ['vip'], false, 'باقة الذهب', '1,300 د.إ'],
  ['عمر الزهراني', 'qualified', 'warm', 'saudi_hejazi', 'RUH-01', [], true, 'باقة الذهب', '1,200 ر.س'],
  ['هدى فرج', 'lead', 'warm', 'egyptian', 'CAI-01', [], true, 'باقة الفضة', '9,000 ج.م'],
] as const).map(([name, stage, temperature, dialect, branch, tags, optedOut, product, price], index) => ({
  recordId: `demo-contact-${String(index + 1).padStart(2, '0')}`,
  name,
  phone: `+96650000${String(1000 + index)}`,
  stage,
  leadTemperature: temperature,
  dialect,
  branchCode: branch,
  tags: [...tags],
  optedOut,
  fields: { product, price },
}))

const TEMPERATURE_RANK: Record<LeadTemperature, number> = { hot: 3, warm: 2, cold: 1 }

function toAudience(rows: readonly CrmRow[], conversations: readonly ConversationTemperature[]): AudienceContact[] {
  const temperatures = new Map<string, LeadTemperature>()
  for (const item of conversations) {
    const current = temperatures.get(item.crm_record_id)
    if (!current || TEMPERATURE_RANK[item.lead_temperature] > TEMPERATURE_RANK[current]) {
      temperatures.set(item.crm_record_id, item.lead_temperature)
    }
  }
  return rows.map((row): AudienceContact => {
    const data = row.data
    const rawTags = data.tags
    const tags = Array.isArray(rawTags)
      ? rawTags.filter((tag): tag is string => typeof tag === 'string').map((tag) => tag.trim()).filter(Boolean)
      : typeof rawTags === 'string' ? rawTags.split(/[,،]/).map((tag) => tag.trim()).filter(Boolean) : []
    const fields: Record<string, string> = {}
    for (const [key, value] of Object.entries(data)) {
      if (typeof value === 'string' || typeof value === 'number') fields[key] = String(value)
    }
    return {
      recordId: row.id,
      name: str(data.name) || str(data.title) || null,
      phone: str(data.phone) || null,
      stage: row.stage,
      leadTemperature: temperatures.get(row.id) ?? null,
      dialect: str(data.dialect) || null,
      branchCode: str(data.branch) || null,
      tags,
      optedOut: data.opted_out === true || data.marketing_opt_in === false,
      fields,
    }
  })
}

function toggle<T>(list: readonly T[], item: T): T[] {
  return list.includes(item) ? list.filter((entry) => entry !== item) : [...list, item]
}

function uniqueSorted(values: ReadonlyArray<string | null>): string[] {
  return [...new Set(values.filter((value): value is string => Boolean(value)))].sort()
}

function formatInZone(date: Date | null, timezone: string): string {
  if (!date) return '—'
  try {
    return new Intl.DateTimeFormat('ar', { timeZone: timezone, dateStyle: 'medium', timeStyle: 'short' }).format(date)
  } catch {
    return date.toISOString()
  }
}

function ChipGroup<T extends string>({ title, options, selected, onToggle, labelFor }: {
  title: string
  options: readonly T[]
  selected: readonly T[]
  onToggle: (item: T) => void
  labelFor?: (item: T) => string
}) {
  return (
    <div className="p4-wide p4-chipgroup">
      <span>{title}</span>
      <div className="p4-chips">
        {options.length === 0 && <small className="p4-muted">لا توجد قيم في البيانات الحالية</small>}
        {options.map((option) => (
          <button key={option} type="button" aria-pressed={selected.includes(option)}
            className={selected.includes(option) ? 'p4-chip active' : 'p4-chip'} onClick={() => onToggle(option)}>
            {labelFor ? labelFor(option) : option}
          </button>
        ))}
      </div>
    </div>
  )
}

function RecipientStats({ ctx, campaign }: { ctx: LiveContext | null; campaign: Campaign }) {
  const [reloadKey, setReloadKey] = useState(0)
  const [state, setState] = useState<{ key: number; counts: Record<string, number>; error: boolean }>({ key: -1, counts: {}, error: false })
  const campaignId = campaign.id
  const client = ctx?.client ?? null
  const orgId = ctx?.orgId ?? null

  useEffect(() => {
    if (!client || !orgId) return
    let active = true
    void Promise.all(RECIPIENT_STATUSES.map((item) =>
      client.from('broadcast_recipients').select('id', { count: 'exact', head: true })
        .eq('organization_id', orgId).eq('campaign_id', campaignId).eq('status', item.id)
        .then((result) => ({ id: item.id, count: result.error ? null : (result.count ?? 0) }))))
      .then((results) => {
        if (!active) return
        const counts: Record<string, number> = {}
        let failed = false
        for (const item of results) {
          if (item.count === null) failed = true
          else counts[item.id] = item.count
        }
        setState({ key: reloadKey, counts, error: failed })
      }, () => {
        if (active) setState({ key: reloadKey, counts: {}, error: true })
      })
    return () => { active = false }
  }, [client, orgId, campaignId, reloadKey])

  const loading = ctx !== null && state.key !== reloadKey
  const counts: Record<string, number> = {}
  for (const item of RECIPIENT_STATUSES) {
    const demoValue = campaign.stats[item.id]
    counts[item.id] = ctx ? (state.counts[item.id] ?? 0) : (typeof demoValue === 'number' ? demoValue : 0)
  }
  const total = RECIPIENT_STATUSES.reduce((sum, item) => sum + (counts[item.id] ?? 0), 0)
  const done = (counts.sent ?? 0) + (counts.failed ?? 0) + (counts.skipped_opt_out ?? 0)
  const pct = total > 0 ? Math.round((100 * done) / total) : 0

  return (
    <div className="p4-recipient-stats">
      <div className="p4-heading">
        <strong>حالة المستلمين — {campaign.name}</strong>
        {ctx && <button type="button" className="p4-mini" onClick={() => setReloadKey((value) => value + 1)}>تحديث</button>}
      </div>
      {loading && <p className="p4-muted">جارٍ التحميل…</p>}
      {state.error && ctx && <p className="p4-notice" role="alert">تعذر تحميل بعض الأعداد.</p>}
      <div className="p4-stat-cards">
        {RECIPIENT_STATUSES.map((item) => (
          <div key={item.id} className="p4-stat"><b>{counts[item.id] ?? 0}</b><span>{item.label}</span></div>
        ))}
      </div>
      <div className="p4-progress" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}><i style={{ width: `${pct}%` }} /></div>
      <small className="p4-muted">تمت معالجة {done} من {total} ({pct}%)</small>
    </div>
  )
}

function BroadcastSection({ workspace }: { workspace: P2Workspace }) {
  const ctx = liveContext(workspace)
  const canManage = canManageRole(workspace)
  const campaigns = useEntityRows(workspace, CAMPAIGN_CONFIG)
  const crm = useEntityRows(workspace, AUDIENCE_CRM_CONFIG)
  const conversations = useEntityRows(workspace, CONVERSATION_CONFIG)

  const contacts = useMemo(
    () => (campaigns.live ? toAudience(crm.rows, conversations.rows) : DEMO_AUDIENCE),
    [campaigns.live, crm.rows, conversations.rows],
  )

  const [editingId, setEditingId] = useState<string | null>(null)
  const [name, setName] = useState('')
  const [segment, setSegment] = useState<SegmentDraft>(EMPTY_SEGMENT)
  const [template, setTemplate] = useState('مرحبًا {{name}} 👋 لدينا عرض خاص على {{product}} في فرع {{branch}} بسعر {{price}}.')
  const [timezone, setTimezone] = useState('Asia/Riyadh')
  const [quietEnabled, setQuietEnabled] = useState(true)
  const [quietStart, setQuietStart] = useState('22:00')
  const [quietEnd, setQuietEnd] = useState('09:00')
  const [maxPerMinute, setMaxPerMinute] = useState(20)
  const [startAt, setStartAt] = useState(() => new Date())
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const [result, setResult] = useState<ScheduleResult | null>(null)
  const [statsCampaignId, setStatsCampaignId] = useState<string | null>(null)

  const stageOptions = useMemo(() => uniqueSorted([...DEFAULT_STAGES, ...contacts.map((item) => item.stage)]), [contacts])
  const dialectOptions = useMemo(() => uniqueSorted(contacts.map((item) => item.dialect)), [contacts])
  const branchOptions = useMemo(() => uniqueSorted(contacts.map((item) => item.branchCode)), [contacts])
  const tagOptions = useMemo(() => uniqueSorted(contacts.flatMap((item) => item.tags)), [contacts])

  const filter = useMemo<SegmentFilter>(() => {
    const next: SegmentFilter = {}
    if (segment.stages.length) next.stages = segment.stages
    if (segment.leadTemperatures.length) next.leadTemperatures = segment.leadTemperatures
    if (segment.dialects.length) next.dialects = segment.dialects
    if (segment.branchCodes.length) next.branchCodes = segment.branchCodes
    if (segment.tags.length) next.tags = segment.tags
    return next
  }, [segment])

  const planState = useMemo(() => {
    const rate = Number.isInteger(maxPerMinute) && maxPerMinute >= 1 ? maxPerMinute : 1
    const quietStartValue = quietEnabled ? quietStart : null
    const quietEndValue = quietEnabled ? quietEnd : null
    try {
      const plan = buildBroadcastPlan({
        contacts,
        filter,
        templateBody: template,
        quietHoursStart: quietStartValue,
        quietHoursEnd: quietEndValue,
        timezone,
        maxPerMinute: rate,
        startAt,
        seed: editingId ?? 'preview',
      })
      const previews = segmentAudience(contacts, filter).eligible.slice(0, 3).map((contact) => ({
        id: contact.recordId,
        name: contact.name ?? '—',
        text: renderBroadcastTemplate(template, {
          ...contact.fields,
          name: contact.name ?? contact.fields.name,
          branch: contact.branchCode ?? contact.fields.branch,
        }),
      }))
      let quietNow = false
      try {
        quietNow = isInQuietHours(startAt, timezone, quietStartValue, quietEndValue)
      } catch {
        quietNow = false
      }
      return { plan, previews, quietNow, error: '' }
    } catch {
      return { plan: null, previews: [], quietNow: false, error: 'تعذر حساب الخطة، راجع الإعدادات.' }
    }
  }, [contacts, filter, template, quietEnabled, quietStart, quietEnd, timezone, maxPerMinute, startAt, editingId])

  const selectedCampaign = campaigns.rows.find((item) => item.id === (statsCampaignId ?? editingId))
    ?? campaigns.rows[0] ?? null
  const editingCampaign = campaigns.rows.find((item) => item.id === editingId) ?? null

  const reset = () => {
    setEditingId(null)
    setName('')
    setSegment(EMPTY_SEGMENT)
    setResult(null)
    setNotice('')
  }

  const loadCampaign = (campaign: Campaign) => {
    const parsed = parseSegmentFilter(campaign.segment_filter)
    setEditingId(campaign.id)
    setStatsCampaignId(campaign.id)
    setName(campaign.name)
    setSegment({
      stages: parsed.stages ?? [],
      leadTemperatures: parsed.leadTemperatures ?? [],
      dialects: parsed.dialects ?? [],
      branchCodes: parsed.branchCodes ?? [],
      tags: parsed.tags ?? [],
    })
    setTemplate(campaign.template_body)
    setTimezone(campaign.timezone)
    setQuietEnabled(Boolean(campaign.quiet_hours_start && campaign.quiet_hours_end))
    setQuietStart(campaign.quiet_hours_start ?? '22:00')
    setQuietEnd(campaign.quiet_hours_end ?? '09:00')
    setMaxPerMinute(campaign.max_per_minute)
    setResult(null)
    setNotice('')
  }

  const validate = (): string | null => {
    if (!name.trim() || name.trim().length > 160) return 'أدخل اسم الحملة (حتى 160 حرفًا).'
    if (!template.trim() || template.length > 10_000) return 'أدخل نص الرسالة.'
    if (!Number.isInteger(maxPerMinute) || maxPerMinute < 1 || maxPerMinute > 120) return 'المعدل يجب أن يكون بين 1 و120 رسالة في الدقيقة.'
    if (quietEnabled && (!/^\d{2}:\d{2}$/.test(quietStart) || !/^\d{2}:\d{2}$/.test(quietEnd))) return 'حدّد وقتي بداية ونهاية ساعات الهدوء.'
    return null
  }

  const saveCampaign = async (): Promise<string> => {
    const status = editingCampaign?.status ?? 'draft'
    if (!ctx) {
      const row: Campaign = {
        id: editingId ?? newId(),
        name: name.trim(),
        segment_filter: { ...filter },
        template_body: template.trim(),
        quiet_hours_start: quietEnabled ? quietStart : null,
        quiet_hours_end: quietEnabled ? quietEnd : null,
        timezone,
        max_per_minute: maxPerMinute,
        status,
        scheduled_for: editingCampaign?.scheduled_for ?? null,
        stats: editingCampaign?.stats ?? {},
      }
      campaigns.setLocal((previous) => (previous.some((item) => item.id === row.id)
        ? previous.map((item) => (item.id === row.id ? row : item))
        : [row, ...previous]))
      return row.id
    }
    const data = await runRpc(ctx, 'upsert_broadcast_campaign', {
      p_org_id: ctx.orgId,
      p_id: editingId,
      p_name: name.trim(),
      p_segment_filter: filter,
      p_template_body: template.trim(),
      p_quiet_hours_start: quietEnabled ? quietStart : null,
      p_quiet_hours_end: quietEnabled ? quietEnd : null,
      p_timezone: timezone,
      p_max_per_minute: maxPerMinute,
      p_status: status,
      p_scheduled_for: editingCampaign?.scheduled_for ?? null,
      p_stats: editingCampaign?.stats ?? {},
    })
    if (typeof data !== 'string') throw new Error('INVALID_API_RESPONSE')
    return data
  }

  const save = async () => {
    const problem = validate()
    if (problem) { setNotice(problem); return }
    setBusy(true)
    setNotice('')
    try {
      const id = await saveCampaign()
      setEditingId(id)
      setStatsCampaignId(id)
      campaigns.reload()
      setNotice(ctx ? 'تم حفظ الحملة.' : 'تم الحفظ محليًا فقط.')
    } catch (error) {
      setNotice(errorText('تعذر حفظ الحملة', error))
    } finally {
      setBusy(false)
    }
  }

  const schedule = async () => {
    const problem = validate()
    if (problem) { setNotice(problem); return }
    setBusy(true)
    setNotice('')
    setResult(null)
    try {
      const id = await saveCampaign()
      setEditingId(id)
      setStatsCampaignId(id)
      if (!ctx) {
        const stats = planState.plan?.stats
        campaigns.setLocal((previous) => previous.map((item) => (item.id === id
          ? { ...item, status: 'scheduled', scheduled_for: stats?.firstSendAt?.toISOString() ?? null }
          : item)))
        setNotice('معاينة محلية: لم يُجدول أي إرسال فعلي — الخطة أعلاه للعرض فقط.')
        return
      }
      if (!ctx.token) throw new Error('API_REQUEST_FAILED')
      const raw = await callP2Api<unknown>(`/api/broadcasts/${encodeURIComponent(id)}/schedule`, ctx.token, { organizationId: ctx.orgId })
      const parsed = scheduleResponseSchema.safeParse(raw)
      if (!parsed.success) throw new Error('INVALID_API_RESPONSE')
      setResult(parsed.data)
      campaigns.reload()
      setNotice('تمت جدولة الحملة.')
    } catch (error) {
      setNotice(errorText('تعذرت جدولة الحملة', error))
    } finally {
      setBusy(false)
    }
  }

  const plan = planState.plan
  const canSchedule = canManage && !busy && (!editingCampaign || editingCampaign.status === 'draft')

  return (
    <div className="p4-grid">
      <section className="card p4-card p4-full">
        <Heading eyebrow="SMART BROADCAST" title="مؤلف الحملة الذكية" local={!ctx} />
        <div className="p4-form">
          <Field label="اسم الحملة" wide><input value={name} maxLength={160} onChange={(event) => setName(event.target.value)} /></Field>
          <ChipGroup title="المرحلة" options={stageOptions} selected={segment.stages}
            onToggle={(item) => setSegment((previous) => ({ ...previous, stages: toggle(previous.stages, item) }))} />
          <ChipGroup title="حرارة العميل" options={TEMPERATURES.map((item) => item.id)} selected={segment.leadTemperatures}
            labelFor={(item) => TEMPERATURES.find((entry) => entry.id === item)?.label ?? item}
            onToggle={(item) => setSegment((previous) => ({ ...previous, leadTemperatures: toggle(previous.leadTemperatures, item) }))} />
          <ChipGroup title="اللهجة" options={dialectOptions} selected={segment.dialects}
            onToggle={(item) => setSegment((previous) => ({ ...previous, dialects: toggle(previous.dialects, item) }))} />
          <ChipGroup title="الفرع" options={branchOptions} selected={segment.branchCodes}
            onToggle={(item) => setSegment((previous) => ({ ...previous, branchCodes: toggle(previous.branchCodes, item) }))} />
          <ChipGroup title="الوسوم" options={tagOptions} selected={segment.tags}
            onToggle={(item) => setSegment((previous) => ({ ...previous, tags: toggle(previous.tags, item) }))} />

          <Field label="المنطقة الزمنية">
            <select value={timezone} onChange={(event) => setTimezone(event.target.value)}>
              {TIMEZONES.slice(0, 4).map((zone) => <option key={zone} value={zone}>{zone}</option>)}
            </select>
          </Field>
          <label className="p4-check"><input type="checkbox" checked={quietEnabled} onChange={(event) => setQuietEnabled(event.target.checked)} /> تفعيل ساعات الهدوء</label>
          <Field label="بداية الهدوء"><input type="time" value={quietStart} disabled={!quietEnabled} onChange={(event) => setQuietStart(event.target.value)} /></Field>
          <Field label="نهاية الهدوء"><input type="time" value={quietEnd} disabled={!quietEnabled} onChange={(event) => setQuietEnd(event.target.value)} /></Field>
          <Field label={`الحد الأقصى للإرسال: ${maxPerMinute} رسالة/دقيقة`} wide>
            <div className="p4-slider">
              <input type="range" min={1} max={120} value={maxPerMinute} onChange={(event) => setMaxPerMinute(Number(event.target.value))} />
              <input type="number" dir="ltr" min={1} max={120} value={maxPerMinute} onChange={(event) => setMaxPerMinute(Math.trunc(Number(event.target.value)))} />
            </div>
            <small className="p4-muted">لتفادي حظر واتساب: ابدأ بمعدل 10–20 رسالة/دقيقة وزِده تدريجيًا؛ يُضاف تأخير عشوائي حتى 50 ثانية لكل رسالة.</small>
          </Field>
          <Field label="نص الرسالة" wide>
            <textarea rows={4} value={template} maxLength={10_000} onChange={(event) => setTemplate(event.target.value)} />
            <div className="p4-chips">
              {PLACEHOLDERS.map((item) => (
                <button key={item} type="button" className="p4-chip" dir="ltr" onClick={() => setTemplate((previous) => `${previous}${previous && !previous.endsWith(' ') ? ' ' : ''}${item}`)}>{item}</button>
              ))}
            </div>
          </Field>
        </div>

        <div className="p4-preview-list">
          <strong>معاينة التخصيص (أول 3 مستلمين مؤهلين)</strong>
          {planState.previews.map((item) => (
            <div key={item.id} className="p4-bubble"><small>{item.name}</small><p>{item.text}</p></div>
          ))}
          {planState.previews.length === 0 && <p className="p4-muted">لا يوجد مستلمون مؤهلون وفق الشريحة الحالية.</p>}
        </div>

        <div className="p4-plan">
          <strong>ملخص الخطة المباشر</strong>
          {plan ? (
            <>
              <div className="p4-stat-cards">
                <div className="p4-stat"><b>{plan.stats.audience}</b><span>الجمهور</span></div>
                <div className="p4-stat"><b>{plan.stats.eligible}</b><span>مؤهل للإرسال</span></div>
                <div className="p4-stat"><b>{plan.stats.optedOut}</b><span>تخطّي إلغاء الاشتراك (skipped_opt_out)</span></div>
                <div className="p4-stat"><b>{plan.stats.deferredQuietHours}</b><span>مؤجل بسبب الهدوء (deferred_quiet_hours)</span></div>
                <div className="p4-stat"><b>{plan.stats.withoutPhone}</b><span>بدون هاتف</span></div>
                <div className="p4-stat"><b>{plan.stats.estimatedMinutes}</b><span>دقيقة تقديرية</span></div>
              </div>
              <p className="p4-muted">
                أول إرسال: {formatInZone(plan.stats.firstSendAt, timezone)} · آخر إرسال: {formatInZone(plan.stats.lastSendAt, timezone)} ({timezone})
              </p>
              {planState.quietNow && quietEnabled && <p className="p4-warn">وقت البدء الحالي ضمن ساعات الهدوء؛ سيُؤجَّل الإرسال تلقائيًا.</p>}
              <button type="button" className="p4-mini" onClick={() => setStartAt(new Date())}>تحديث وقت البدء</button>
            </>
          ) : <p className="p4-warn">{planState.error}</p>}
        </div>

        <div className="p4-actions">
          <button type="button" className="p4-mini" disabled={busy || !canManage} onClick={() => void save()}>{editingId ? 'حفظ التعديلات' : 'حفظ كمسودة'}</button>
          <button type="button" className="primary" disabled={!canSchedule} onClick={() => void schedule()}>{busy ? 'جارٍ التنفيذ…' : 'جدولة الحملة'}</button>
          {editingId && <button type="button" className="p4-mini" onClick={reset}>حملة جديدة</button>}
        </div>
        {!canManage && <p className="p4-muted">الحفظ والجدولة متاحان للمالك والمدير فقط.</p>}
        {editingCampaign && editingCampaign.status !== 'draft' && <p className="p4-muted">الحملة {CAMPAIGN_STATUS_LABELS[editingCampaign.status] ?? editingCampaign.status} — الجدولة متاحة للمسودات فقط.</p>}
        <Notice text={notice} />
        {result && (
          <div className="p4-link-result">
            <strong>نتيجة الجدولة</strong>
            <div className="p4-stat-cards">
              <div className="p4-stat"><b>{result.scheduled}</b><span>رسائل مجدولة</span></div>
              <div className="p4-stat"><b>{result.stats.audience}</b><span>الجمهور</span></div>
              <div className="p4-stat"><b>{result.stats.eligible}</b><span>مؤهل</span></div>
              <div className="p4-stat"><b>{result.stats.optedOut}</b><span>إلغاء اشتراك</span></div>
              <div className="p4-stat"><b>{result.stats.deferredQuietHours}</b><span>مؤجل</span></div>
              <div className="p4-stat"><b>{result.stats.estimatedMinutes}</b><span>دقيقة</span></div>
            </div>
            <small className="p4-muted">وضع الإرسال: {result.dispatched === 'trigger' ? 'Trigger.dev' : 'محلي'}</small>
          </div>
        )}
      </section>

      <section className="card p4-card p4-full">
        <Heading eyebrow="CAMPAIGNS" title="الحملات" local={!ctx} />
        {campaigns.loading && <p className="p4-muted">جارٍ التحميل…</p>}
        {campaigns.error && <p className="p4-notice" role="alert">{campaigns.error}</p>}
        <div className="p4-list">
          {campaigns.rows.map((campaign) => (
            <div className={selectedCampaign?.id === campaign.id ? 'p4-row selected' : 'p4-row'} key={campaign.id}>
              <div>
                <strong>{campaign.name}</strong>
                <span>{campaign.template_body.slice(0, 90)}</span>
                <span>{campaign.timezone} · {campaign.max_per_minute}/دقيقة · {formatInZone(campaign.scheduled_for ? new Date(campaign.scheduled_for) : null, campaign.timezone)}</span>
              </div>
              <span className="p4-pill">{CAMPAIGN_STATUS_LABELS[campaign.status] ?? campaign.status}</span>
              <div className="p4-row-actions">
                <button type="button" className="p4-mini" onClick={() => setStatsCampaignId(campaign.id)}>الإحصاءات</button>
                {canManage && <button type="button" className="p4-mini" onClick={() => loadCampaign(campaign)}>تعديل</button>}
              </div>
            </div>
          ))}
          {!campaigns.loading && campaigns.rows.length === 0 && <p className="p4-muted">لا توجد حملات بعد.</p>}
        </div>
        {selectedCampaign && <RecipientStats key={selectedCampaign.id} ctx={ctx} campaign={selectedCampaign} />}
      </section>
    </div>
  )
}

/* ------------------------------------------------------------------ */
/* A/B experiments                                                     */
/* ------------------------------------------------------------------ */

const experimentSchema = z.object({
  id: z.string(),
  name: z.string(),
  goal: z.enum(['reply', 'booking', 'won_deal']),
  variant_a_body: z.string(),
  variant_b_body: z.string(),
  traffic_split_pct: z.number(),
  min_sample_size: z.number(),
  winner: z.enum(['a', 'b']).nullable(),
  auto_promote: z.boolean(),
  status: z.enum(['draft', 'running', 'concluded']),
  concluded_at: z.string().nullable(),
})
type Experiment = z.infer<typeof experimentSchema>

const assignmentSchema = z.object({
  experiment_id: z.string(),
  variant: z.enum(['a', 'b']),
  replied: z.boolean(),
  converted: z.boolean(),
})
type Assignment = z.infer<typeof assignmentSchema>

const GOAL_LABELS: Record<ExperimentGoal, string> = { reply: 'الرد', booking: 'الحجز', won_deal: 'صفقة رابحة' }
const AB_STATUS_LABELS: Record<Experiment['status'], string> = { draft: 'مسودة', running: 'قيد التشغيل', concluded: 'منتهي' }
const EMPTY_STATS: VariantStats = { assigned: 0, replied: 0, converted: 0 }

const DEMO_EXPERIMENTS: Experiment[] = [
  {
    id: 'demo-exp-1', name: 'صيغة الترحيب', goal: 'reply',
    variant_a_body: 'أهلًا {{name}}، كيف نقدر نخدمك اليوم؟',
    variant_b_body: 'هلا {{name}} 👋 وش تحتاج بالضبط؟',
    traffic_split_pct: 50, min_sample_size: 200, winner: null, auto_promote: true, status: 'running', concluded_at: null,
  },
  {
    id: 'demo-exp-2', name: 'عرض الدفع المقدم', goal: 'won_deal',
    variant_a_body: 'ادفع 20% مقدمًا لتأكيد الحجز.',
    variant_b_body: 'احجز الآن بدون دفعة مقدمة لمدة 48 ساعة.',
    traffic_split_pct: 50, min_sample_size: 100, winner: 'b', auto_promote: true, status: 'concluded', concluded_at: DEMO_NOW,
  },
]
const DEMO_AB_STATS: Record<string, { a: VariantStats; b: VariantStats }> = {
  'demo-exp-1': { a: { assigned: 40, replied: 12, converted: 3 }, b: { assigned: 38, replied: 15, converted: 4 } },
  'demo-exp-2': { a: { assigned: 300, replied: 120, converted: 60 }, b: { assigned: 300, replied: 140, converted: 96 } },
}

const EXPERIMENT_CONFIG: EntityConfig<Experiment> = {
  table: 'ab_experiments',
  columns: 'id,name,goal,variant_a_body,variant_b_body,traffic_split_pct,min_sample_size,winner,auto_promote,status,concluded_at',
  schema: experimentSchema,
  demo: DEMO_EXPERIMENTS,
  orderBy: 'created_at',
  limit: 50,
}
const ASSIGNMENT_CONFIG: EntityConfig<Assignment> = {
  table: 'ab_assignments',
  columns: 'experiment_id,variant,replied,converted',
  schema: assignmentSchema,
  demo: [],
  orderBy: 'created_at',
  ascending: true,
}

interface ExperimentForm {
  id: string | null
  name: string
  goal: ExperimentGoal
  a: string
  b: string
  split: number
  minSample: number
  autoPromote: boolean
  status: Experiment['status']
  winner: Experiment['winner']
}

const EMPTY_EXPERIMENT: ExperimentForm = {
  id: null, name: '', goal: 'reply', a: '', b: '', split: 50, minSample: 100, autoPromote: true, status: 'draft', winner: null,
}

function successOf(goal: ExperimentGoal, stats: VariantStats): number {
  return goal === 'reply' ? stats.replied : stats.converted
}

function ExperimentCard({ experiment, stats, canManage, busy, onEdit, onConclude }: {
  experiment: Experiment
  stats: { a: VariantStats; b: VariantStats }
  canManage: boolean
  busy: boolean
  onEdit: () => void
  onConclude: (winner: Variant) => void
}) {
  const evaluation = evaluateExperiment({
    goal: experiment.goal, a: stats.a, b: stats.b, minSampleSize: experiment.min_sample_size,
  })
  const split = effectiveSplitPct({
    trafficSplitPct: experiment.traffic_split_pct, winner: experiment.winner, autoPromote: experiment.auto_promote,
  })
  const suggested = experiment.status === 'running' && !experiment.winner ? evaluation.winner : null
  const lift = evaluation.liftPct
  const sample = Math.min(evaluation.sampleA, evaluation.sampleB)

  return (
    <article className="p4-experiment">
      <header>
        <div>
          <strong>{experiment.name}</strong>
          <span>الهدف: {GOAL_LABELS[experiment.goal]} · {AB_STATUS_LABELS[experiment.status]}</span>
        </div>
        <div className="p4-pills">
          {experiment.winner && <span className="p4-pill ok">الفائز: {experiment.winner.toUpperCase()}</span>}
          {experiment.auto_promote && experiment.winner && <span className="p4-pill ok">ترقية تلقائية ✓ 100%</span>}
        </div>
      </header>
      <div className="p4-variants">
        <div className={experiment.winner === 'a' ? 'p4-variant win' : 'p4-variant'}>
          <b>A</b>
          <strong>{(evaluation.rateA * 100).toFixed(1)}%</strong>
          <small dir="ltr">{successOf(experiment.goal, stats.a)}/{stats.a.assigned}</small>
          <p>{experiment.variant_a_body}</p>
        </div>
        <div className={experiment.winner === 'b' ? 'p4-variant win' : 'p4-variant'}>
          <b>B</b>
          <strong>{(evaluation.rateB * 100).toFixed(1)}%</strong>
          <small dir="ltr">{successOf(experiment.goal, stats.b)}/{stats.b.assigned}</small>
          <p>{experiment.variant_b_body}</p>
        </div>
      </div>
      <div className="p4-metrics">
        <span>الفرق (Lift): <b className={lift === null ? '' : lift >= 0 ? 'pos' : 'neg'} dir="ltr">{lift === null ? '—' : `${lift >= 0 ? '+' : ''}${lift.toFixed(1)}%`}</b></span>
        <span>الثقة: <b dir="ltr">{(evaluation.confidence * 100).toFixed(1)}%</b></span>
        <span>توزيع الحركة: <b dir="ltr">A {split}% / B {100 - split}%</b></span>
      </div>
      <div className="p4-progress" role="progressbar" aria-valuenow={evaluation.sampleProgressPct} aria-valuemin={0} aria-valuemax={100}>
        <i style={{ width: `${evaluation.sampleProgressPct}%` }} />
      </div>
      <small className="p4-muted">النموذج {sample}/{evaluation.minSampleSize} ({evaluation.sampleProgressPct}%)
        {evaluation.reason === 'insufficient_sample' ? ' — العينة غير كافية بعد' : evaluation.reason === 'no_clear_winner' ? ' — لا يوجد فائز واضح بعد' : ''}
      </small>
      <div className="p4-actions">
        {suggested && canManage && (
          <button type="button" className="primary" disabled={busy} onClick={() => onConclude(suggested)}>اعتماد الفائز ({suggested.toUpperCase()})</button>
        )}
        {canManage && <button type="button" className="p4-mini" onClick={onEdit}>تعديل</button>}
      </div>
    </article>
  )
}

function ExperimentsSection({ workspace }: { workspace: P2Workspace }) {
  const ctx = liveContext(workspace)
  const canManage = canManageRole(workspace)
  const experiments = useEntityRows(workspace, EXPERIMENT_CONFIG)
  const assignments = useEntityRows(workspace, ASSIGNMENT_CONFIG)
  const [form, setForm] = useState<ExperimentForm>(EMPTY_EXPERIMENT)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')

  const liveStats = useMemo(() => {
    const map = new Map<string, { a: VariantStats; b: VariantStats }>()
    for (const row of assignments.rows) {
      const entry = map.get(row.experiment_id) ?? { a: { ...EMPTY_STATS }, b: { ...EMPTY_STATS } }
      const target = entry[row.variant]
      target.assigned += 1
      if (row.replied) target.replied += 1
      if (row.converted) target.converted += 1
      map.set(row.experiment_id, entry)
    }
    return map
  }, [assignments.rows])

  const statsFor = (id: string): { a: VariantStats; b: VariantStats } => {
    if (ctx) return liveStats.get(id) ?? { a: EMPTY_STATS, b: EMPTY_STATS }
    return DEMO_AB_STATS[id] ?? { a: EMPTY_STATS, b: EMPTY_STATS }
  }

  const patch = (changes: Partial<ExperimentForm>) => setForm((previous) => ({ ...previous, ...changes }))

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    const name = form.name.trim()
    const a = form.a.trim()
    const b = form.b.trim()
    if (!name || !a || !b) { setNotice('أدخل الاسم ونص النسختين A وB.'); return }
    if (!Number.isInteger(form.minSample) || form.minSample < 1) { setNotice('حجم العينة يجب أن يكون عددًا موجبًا.'); return }
    setBusy(true)
    setNotice('')
    try {
      if (ctx) {
        await runRpc(ctx, 'save_ab_experiment', {
          p_org_id: ctx.orgId,
          p_id: form.id,
          p_name: name,
          p_goal: form.goal,
          p_variant_a_body: a,
          p_variant_b_body: b,
          p_traffic_split_pct: form.split,
          p_min_sample_size: form.minSample,
          p_winner: form.winner,
          p_auto_promote: form.autoPromote,
          p_status: form.status,
        })
        experiments.reload()
        setNotice('تم حفظ التجربة.')
      } else {
        const row: Experiment = {
          id: form.id ?? newId(), name, goal: form.goal, variant_a_body: a, variant_b_body: b,
          traffic_split_pct: form.split, min_sample_size: form.minSample, winner: form.winner,
          auto_promote: form.autoPromote, status: form.status, concluded_at: form.status === 'concluded' ? DEMO_NOW : null,
        }
        experiments.setLocal((previous) => (previous.some((item) => item.id === row.id)
          ? previous.map((item) => (item.id === row.id ? row : item))
          : [row, ...previous]))
        setNotice('تم الحفظ محليًا فقط.')
      }
      setForm(EMPTY_EXPERIMENT)
    } catch (error) {
      setNotice(errorText('تعذر حفظ التجربة', error))
    } finally {
      setBusy(false)
    }
  }

  const conclude = async (experiment: Experiment, winner: Variant) => {
    setBusy(true)
    setNotice('')
    try {
      if (ctx) {
        await runRpc(ctx, 'conclude_ab_experiment', {
          p_org_id: ctx.orgId, p_experiment_id: experiment.id, p_winner: winner,
        })
        experiments.reload()
      } else {
        experiments.setLocal((previous) => previous.map((item) => (item.id === experiment.id
          ? { ...item, winner, status: 'concluded', concluded_at: DEMO_NOW }
          : item)))
      }
      setNotice(`تم اعتماد النسخة ${winner.toUpperCase()} كفائز.`)
    } catch (error) {
      setNotice(errorText('تعذر اعتماد الفائز', error))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="p4-grid">
      <section className="card p4-card p4-full">
        <Heading eyebrow="A/B EXPERIMENTS" title="تجارب A/B" local={!ctx} />
        {(experiments.loading || assignments.loading) && <p className="p4-muted">جارٍ التحميل…</p>}
        {experiments.error && <p className="p4-notice" role="alert">{experiments.error}</p>}
        {assignments.error && <p className="p4-notice" role="alert">{assignments.error}</p>}
        <div className="p4-experiments">
          {experiments.rows.map((experiment) => (
            <ExperimentCard
              key={experiment.id}
              experiment={experiment}
              stats={statsFor(experiment.id)}
              canManage={canManage}
              busy={busy}
              onEdit={() => setForm({
                id: experiment.id, name: experiment.name, goal: experiment.goal, a: experiment.variant_a_body,
                b: experiment.variant_b_body, split: experiment.traffic_split_pct, minSample: experiment.min_sample_size,
                autoPromote: experiment.auto_promote, status: experiment.status, winner: experiment.winner,
              })}
              onConclude={(winner) => void conclude(experiment, winner)}
            />
          ))}
          {!experiments.loading && experiments.rows.length === 0 && <p className="p4-muted">لا توجد تجارب بعد.</p>}
        </div>
        <Notice text={notice} />
      </section>

      <form className="card p4-card p4-full" onSubmit={(event) => void submit(event)}>
        <Heading eyebrow="EXPERIMENT" title={form.id ? 'تعديل تجربة' : 'تجربة جديدة'} local={!ctx} />
        <div className="p4-form">
          <Field label="الاسم"><input value={form.name} maxLength={160} onChange={(event) => patch({ name: event.target.value })} /></Field>
          <Field label="الهدف">
            <select value={form.goal} onChange={(event) => patch({ goal: event.target.value === 'booking' ? 'booking' : event.target.value === 'won_deal' ? 'won_deal' : 'reply' })}>
              <option value="reply">الرد</option><option value="booking">الحجز</option><option value="won_deal">صفقة رابحة</option>
            </select>
          </Field>
          <Field label="نص النسخة A" wide><textarea rows={3} value={form.a} onChange={(event) => patch({ a: event.target.value })} /></Field>
          <Field label="نص النسخة B" wide><textarea rows={3} value={form.b} onChange={(event) => patch({ b: event.target.value })} /></Field>
          <Field label={`حركة النسخة A: ${form.split}%`}>
            <input type="range" min={0} max={100} value={form.split} onChange={(event) => patch({ split: Math.trunc(Number(event.target.value)) })} />
          </Field>
          <Field label="الحد الأدنى للعينة (لكل نسخة)">
            <input type="number" dir="ltr" min={1} value={form.minSample} onChange={(event) => patch({ minSample: Math.trunc(Number(event.target.value)) })} />
          </Field>
          <Field label="الحالة">
            <select value={form.status} onChange={(event) => patch({ status: event.target.value === 'running' ? 'running' : event.target.value === 'concluded' ? 'concluded' : 'draft' })}>
              <option value="draft">مسودة</option><option value="running">قيد التشغيل</option><option value="concluded">منتهي</option>
            </select>
          </Field>
          <label className="p4-check"><input type="checkbox" checked={form.autoPromote} onChange={(event) => patch({ autoPromote: event.target.checked })} /> ترقية الفائز تلقائيًا</label>
        </div>
        <div className="p4-actions">
          <button className="primary" disabled={busy || !canManage}>{busy ? 'جارٍ الحفظ…' : 'حفظ التجربة'}</button>
          {form.id && <button type="button" className="p4-mini" onClick={() => setForm(EMPTY_EXPERIMENT)}>إلغاء التعديل</button>}
        </div>
        {!canManage && <p className="p4-muted">الحفظ واعتماد الفائز متاحان للمالك والمدير فقط.</p>}
      </form>
    </div>
  )
}

/* ------------------------------------------------------------------ */
/* BroadcastsAbView                                                    */
/* ------------------------------------------------------------------ */

type BroadcastTab = 'broadcasts' | 'experiments'

export function BroadcastsAbView({ workspace }: { workspace: P2Workspace }) {
  const [tab, setTab] = useState<BroadcastTab>('broadcasts')
  const local = !liveContext(workspace)
  return (
    <div className="p4-page" dir="rtl">
      <header className="card p4-hero">
        <div>
          <span className="eyebrow">SMART BROADCASTS</span>
          <h1>الحملات الذكية واختبارات A/B</h1>
          <p className="p4-muted">حملات واتساب مقسّمة بالشرائح مع ساعات هدوء وحدّ إرسال آمن، وتجارب A/B بترقية تلقائية للفائز.</p>
        </div>
        {local && <span className="p4-local-tag">{DEMO_TAG}</span>}
      </header>
      <nav className="p4-tabs" role="tablist" aria-label="أقسام الحملات">
        <button type="button" role="tab" aria-selected={tab === 'broadcasts'} className={tab === 'broadcasts' ? 'p4-tab active' : 'p4-tab'} onClick={() => setTab('broadcasts')}>الحملات الذكية</button>
        <button type="button" role="tab" aria-selected={tab === 'experiments'} className={tab === 'experiments' ? 'p4-tab active' : 'p4-tab'} onClick={() => setTab('experiments')}>تجارب A/B</button>
      </nav>
      <div role="tabpanel" hidden={tab !== 'broadcasts'}><BroadcastSection workspace={workspace} /></div>
      <div role="tabpanel" hidden={tab !== 'experiments'}><ExperimentsSection workspace={workspace} /></div>
    </div>
  )
}
