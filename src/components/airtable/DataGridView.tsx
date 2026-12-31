import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState, type ChangeEvent, type ClipboardEvent as ReactClipboardEvent, type Dispatch, type KeyboardEvent, type SetStateAction } from 'react'
import type { CommandSystem } from '../../lib/app/useCommandSystem'
import { evaluateRecordFormula } from '../../lib/crm/relationsAndRollups'
import { extractKnowledge } from '../../lib/brain/knowledgeIngestor'

type FieldType = 'single_line_text' | 'long_text' | 'single_select' | 'multi_select' | 'number' | 'currency'
  | 'percent' | 'rating' | 'checkbox' | 'date' | 'datetime' | 'phone' | 'email' | 'url'
  | 'attachment' | 'relation' | 'rollup' | 'formula' | 'created_time' | 'updated_time'

type Field = { id: string; name: string; type: FieldType; width: number; formula?: string }
type Row = Record<string, unknown> & { id: string }
type ViewType = 'grid' | 'kanban' | 'calendar' | 'gallery' | 'timeline' | 'map'
type FilterRule = { fieldId: string; operator: string; value: string }
type SortRule = { fieldId: string; direction: 'asc' | 'desc' }
const EMPTY_ROWS: Row[] = []

const FILTER_OPERATORS = ['يحتوي', 'لا يحتوي', 'يساوي', 'لا يساوي', 'فارغ', 'غير فارغ', 'أكبر من', 'أصغر من', 'قبل', 'بعد']

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function summarizeRows(rows: Row[], fieldId: string, operation: string): string {
  const allValues = rows.map((row) => row[fieldId])
  const filled = allValues.filter((value) => value !== null && value !== undefined && value !== '')
  const numbers = filled.map(Number).filter(Number.isFinite)
  if (operation === 'العدد الكلي') return String(rows.length)
  if (operation === 'الفارغ') return String(allValues.length - filled.length)
  if (operation === 'الممتلئ') return String(filled.length)
  if (operation === 'نسبة الممتلئ %') return `${allValues.length ? Math.round(filled.length / allValues.length * 100) : 0}%`
  if (operation === 'القيم الفريدة') return String(new Set(filled.map(String)).size)
  if (!numbers.length) return ''
  if (operation === 'المجموع') return numbers.reduce((sum, value) => sum + value, 0).toLocaleString('ar')
  if (operation === 'المتوسط') return (numbers.reduce((sum, value) => sum + value, 0) / numbers.length).toLocaleString('ar', { maximumFractionDigits: 2 })
  if (operation === 'الأقل') return Math.min(...numbers).toLocaleString('ar')
  if (operation === 'الأعلى') return Math.max(...numbers).toLocaleString('ar')
  return ''
}

const fieldTypes: ReadonlyArray<{ id: FieldType; label: string; icon: string }> = [
  { id: 'single_line_text', label: 'نص قصير', icon: 'Aa' },
  { id: 'long_text', label: 'نص طويل', icon: '≡' },
  { id: 'single_select', label: 'اختيار واحد', icon: '●' },
  { id: 'multi_select', label: 'اختيار متعدد', icon: '◆' },
  { id: 'number', label: 'رقم', icon: '#' },
  { id: 'currency', label: 'عملة', icon: 'ر.س' },
  { id: 'percent', label: 'نسبة', icon: '%' },
  { id: 'rating', label: 'تقييم', icon: '★' },
  { id: 'checkbox', label: 'مربع اختيار', icon: '☑' },
  { id: 'date', label: 'تاريخ', icon: '▣' },
  { id: 'datetime', label: 'تاريخ ووقت', icon: '◷' },
  { id: 'phone', label: 'هاتف', icon: '☎' },
  { id: 'email', label: 'بريد إلكتروني', icon: '@' },
  { id: 'url', label: 'رابط', icon: '↗' },
  { id: 'attachment', label: 'مرفقات', icon: '⌇' },
  { id: 'relation', label: 'ربط', icon: '↔' },
  { id: 'rollup', label: 'تجميع مرتبط', icon: 'Σ' },
  { id: 'formula', label: 'معادلة', icon: 'ƒx' },
  { id: 'created_time', label: 'وقت الإنشاء', icon: '◷' },
  { id: 'updated_time', label: 'وقت التحديث', icon: '◷' },
]

const defaultFields: Field[] = [
  { id: 'name', name: 'الاسم', type: 'single_line_text', width: 190 },
  { id: 'phone', name: 'الهاتف', type: 'phone', width: 170 },
  { id: 'status', name: 'الحالة', type: 'single_select', width: 140 },
  { id: 'date', name: 'التاريخ', type: 'date', width: 150 },
  { id: 'city', name: 'المدينة', type: 'single_line_text', width: 130 },
  { id: 'amount', name: 'القيمة', type: 'currency', width: 130 },
  { id: 'rating', name: 'التقييم', type: 'rating', width: 120 },
  { id: 'active', name: 'نشط', type: 'checkbox', width: 90 },
]

const statusStyles: Record<string, string> = {
  جديد: 'blue', qualified: 'cyan', مؤهل: 'cyan', booked: 'violet', محجوز: 'violet',
  won: 'green', مكتمل: 'green', متأخر: 'amber', active: 'green', نشط: 'green',
}

function toGridRecord(record: CommandSystem['records'][number], index: number): Row {
  return {
    id: record.id,
    name: record.contactName,
    phone: typeof record.data?.phone === 'string' ? record.data.phone : record.phone,
    status: record.stage === 'qualified' ? 'مؤهل' : record.stage === 'booked' ? 'محجوز' : record.stage === 'won' ? 'مكتمل' : 'جديد',
    date: record.scheduledAt?.slice(0, 10) ?? ['2026-12-30', '2027-01-03', '2027-01-08'][index % 3],
    city: typeof record.data?.city === 'string' ? record.data.city : ['الرياض', 'القاهرة', 'دبي'][index % 3],
    amount: Number(record.data?.amount ?? [420, 890, 250, 1200][index % 4]),
    rating: 0,
    active: true,
  }
}

function makeDemoRows(system: CommandSystem, table = 'العملاء'): Row[] {
  if (table === 'الحجوزات') return [
    { id: 'booking-1', name: 'موعد ريم', phone: '+966 55 210 3010', status: 'مؤكد', date: '2026-12-30', city: 'الرياض', amount: 250, rating: 5, active: true },
    { id: 'booking-2', name: 'استشارة نورة', phone: '+971 50 612 8472', status: 'جديد', date: '2027-01-03', city: 'دبي', amount: 400, rating: 4, active: true },
    { id: 'booking-3', name: 'متابعة عمر', phone: '+20 100 432 9821', status: 'مؤكد', date: '2027-01-08', city: 'القاهرة', amount: 180, rating: 5, active: true },
    { id: 'booking-4', name: 'موعد سارة', phone: '+966 54 733 4210', status: 'ملغي', date: '2027-01-11', city: 'جدة', amount: 0, rating: 0, active: false },
    { id: 'booking-5', name: 'جلسة ليان', phone: '+971 55 491 2073', status: 'جديد', date: '2027-01-15', city: 'أبوظبي', amount: 350, rating: 5, active: true },
    { id: 'booking-6', name: 'حجز خالد', phone: '+966 56 220 1190', status: 'مؤكد', date: '2027-01-18', city: 'الدمام', amount: 220, rating: 4, active: true },
  ]
  if (table === 'الطلبات') return [
    { id: 'order-1', name: 'طلب عناية', phone: '+966 55 210 3010', status: 'قيد التنفيذ', date: '2026-12-30', city: 'الرياض', amount: 420, rating: 5, active: true },
    { id: 'order-2', name: 'طلب منتجات', phone: '+20 100 432 9821', status: 'جديد', date: '2027-01-03', city: 'القاهرة', amount: 890, rating: 4, active: true },
    { id: 'order-3', name: 'باقة شهرية', phone: '+971 50 612 8472', status: 'تم التسليم', date: '2027-01-08', city: 'دبي', amount: 1200, rating: 5, active: true },
    { id: 'order-4', name: 'طلب خاص', phone: '+966 54 733 4210', status: 'قيد التنفيذ', date: '2027-01-11', city: 'جدة', amount: 650, rating: 3, active: true },
    { id: 'order-5', name: 'اشتراك جديد', phone: '+971 55 491 2073', status: 'جديد', date: '2027-01-15', city: 'أبوظبي', amount: 980, rating: 5, active: true },
    { id: 'order-6', name: 'تجديد خدمة', phone: '+966 56 220 1190', status: 'تم التسليم', date: '2027-01-18', city: 'الدمام', amount: 540, rating: 4, active: true },
  ]
  if (system.records.length > 0) {
    const tableRecords = system.records.filter((record) => !record.data?.table || record.data.table === table)
    const records = tableRecords.map(toGridRecord)
    if (system.previewMode) records.push(
      { id: 'demo-5', name: 'سارة أحمد', phone: '+20 100 432 9821', status: 'جديد', date: '2027-01-15', city: 'القاهرة', amount: 650, rating: 3, active: false },
      { id: 'demo-6', name: 'ليان محمد', phone: '+971 55 491 2073', status: 'مؤهل', date: '2027-01-18', city: 'أبوظبي', amount: 980, rating: 5, active: true },
    )
    return records
  }
  if (!system.previewMode) return []
  return [
    { id: 'demo-1', name: 'ريم العتيبي', phone: '+966 55 210 3010', status: 'مؤهل', date: '2026-12-30', city: 'الرياض', amount: 420, rating: 5, active: true },
    { id: 'demo-2', name: 'خالد منصور', phone: '+966 54 733 4210', status: 'جديد', date: '2027-01-03', city: 'جدة', amount: 890, rating: 4, active: true },
    { id: 'demo-3', name: 'نورة سالم', phone: '+971 50 612 8472', status: 'محجوز', date: '2027-01-08', city: 'دبي', amount: 250, rating: 4, active: true },
    { id: 'demo-4', name: 'عمر فهد', phone: '+966 56 220 1190', status: 'مكتمل', date: '2027-01-11', city: 'الدمام', amount: 1200, rating: 5, active: true },
    { id: 'demo-5', name: 'سارة أحمد', phone: '+20 100 432 9821', status: 'جديد', date: '2027-01-15', city: 'القاهرة', amount: 650, rating: 3, active: false },
    { id: 'demo-6', name: 'ليان محمد', phone: '+971 55 491 2073', status: 'مؤهل', date: '2027-01-18', city: 'أبوظبي', amount: 980, rating: 5, active: true },
  ]
}

export function DataGridView({ system, tables, setTables }: {
  system: CommandSystem
  tables: string[]
  setTables: Dispatch<SetStateAction<string[]>>
}) {
  const [activeTable, setActiveTable] = useState('العملاء')
  const [fields, setFields] = useState<Field[]>(defaultFields)
  const storageKey = 'command-system:airtable:grid:v1'
  const [rowsByTable, setRowsByTable] = useState<Record<string, Row[]>>(() => {
    if (system.previewMode) {
      try {
        const stored = window.localStorage.getItem(storageKey)
        if (stored) {
          const parsed = JSON.parse(stored) as { rowsByTable?: Record<string, Row[]> }
          if (parsed.rowsByTable && typeof parsed.rowsByTable === 'object') return parsed.rowsByTable
        }
      } catch {
        // A malformed or unavailable local snapshot is ignored; the in-memory workspace still starts.
      }
    }
    return {
      العملاء: makeDemoRows(system),
      الحجوزات: makeDemoRows(system, 'الحجوزات'),
      الطلبات: makeDemoRows(system, 'الطلبات'),
    }
  })
  const storedRows = rowsByTable[activeTable] ?? EMPTY_ROWS
  const systemRows = useMemo(() => system.records
    .filter((record) => (typeof record.data?.table === 'string' ? record.data.table : 'العملاء') === activeTable)
    .map(toGridRecord), [system.records, activeTable])
  const rows = useMemo(() => [
    ...storedRows,
    ...systemRows.filter((systemRow) => !storedRows.some((storedRow) => storedRow.id === systemRow.id)),
  ], [storedRows, systemRows])
  const setRows: Dispatch<SetStateAction<Row[]>> = (action) => setRowsByTable((current) => {
    const savedRows = current[activeTable] ?? []
    const currentRows = [...savedRows, ...systemRows.filter((systemRow) => !savedRows.some((savedRow) => savedRow.id === systemRow.id))]
    const nextRows = typeof action === 'function' ? action(currentRows) : action
    return { ...current, [activeTable]: nextRows }
  })
  const [viewsOpen, setViewsOpen] = useState(true)
  const [viewType, setViewType] = useState<ViewType>('grid')
  const [search, setSearch] = useState('')
  const [density, setDensity] = useState<'مضغوط' | 'متوسط' | 'واسع' | 'كبير جداً'>('متوسط')
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [selectedCell, setSelectedCell] = useState<{ rowId: string; fieldId: string } | null>(null)
  const [expandedRow, setExpandedRow] = useState<Row | null>(null)
  const [fieldModal, setFieldModal] = useState(false)
  const [newFieldName, setNewFieldName] = useState('')
  const [newFieldType, setNewFieldType] = useState<FieldType>('single_line_text')
  const [newFormula, setNewFormula] = useState('')
  const [fieldError, setFieldError] = useState('')
  const [toolbarMenu, setToolbarMenu] = useState<string | null>(null)
  const [hiddenFields, setHiddenFields] = useState<Set<string>>(new Set())
  const [tableMenu, setTableMenu] = useState<string | null>(null)
  const [addMenu, setAddMenu] = useState(false)
  const [importError, setImportError] = useState('')
  const [filterRules, setFilterRules] = useState<FilterRule[]>([])
  const [filterLogic, setFilterLogic] = useState<'و' | 'أو'>('و')
  const [groupField, setGroupField] = useState('')
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(new Set())
  const [sortRules, setSortRules] = useState<SortRule[]>([])
  const [rowColor, setRowColor] = useState('')
  const [summary, setSummary] = useState<Record<string, string>>({})
  const fileRef = useRef<HTMLInputElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const gridWrapRef = useRef<HTMLDivElement>(null)
  const historyRef = useRef<Row[][]>([])
  const redoRef = useRef<Row[][]>([])

  useEffect(() => {
    if (!system.previewMode) return
    try {
      window.localStorage.setItem(storageKey, JSON.stringify({ rowsByTable }))
    } catch {
      // Storage can be unavailable in private browsing; edits remain in memory.
    }
  }, [rowsByTable, system.previewMode, storageKey])

  useLayoutEffect(() => {
    const grid = gridWrapRef.current
    if (grid) grid.scrollLeft = grid.scrollWidth
  }, [activeTable])

  useEffect(() => {
    const shortcut = (event: globalThis.KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'f') {
        event.preventDefault()
        searchRef.current?.focus()
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') {
        event.preventDefault()
        if (event.shiftKey) {
          const next = redoRef.current.shift()
          if (next) {
            historyRef.current.push(rows)
            setRows(next)
          }
        } else {
          const previous = historyRef.current.pop()
          if (previous) {
            redoRef.current.unshift(rows)
            setRows(previous)
          }
        }
      }
    }
    window.addEventListener('keydown', shortcut)
    return () => window.removeEventListener('keydown', shortcut)
  })

  const commit = (updater: (current: Row[]) => Row[]) => {
    setRows((current) => {
      const next = updater(current)
      historyRef.current = [...historyRef.current, current].slice(-50)
      redoRef.current = []
      return next
    })
  }
  const visibleFields = fields.filter((field) => !hiddenFields.has(field.id))
  const visibleRows = useMemo(() => {
    let next = rows.filter((row) => !search || Object.values(row).some((value) =>
      String(value).toLocaleLowerCase('ar').includes(search.toLocaleLowerCase('ar'))))
    const activeRules = filterRules.filter((rule) => rule.value || ['فارغ', 'غير فارغ'].includes(rule.operator))
    if (activeRules.length) next = next.filter((row) => {
      const matches = activeRules.map((rule) => {
        const value = String(row[rule.fieldId] ?? '')
        const target = rule.value.toLocaleLowerCase('ar')
        const candidate = value.toLocaleLowerCase('ar')
        if (rule.operator === 'يحتوي') return candidate.includes(target)
        if (rule.operator === 'لا يحتوي') return !candidate.includes(target)
        if (rule.operator === 'يساوي') return candidate === target
        if (rule.operator === 'لا يساوي') return candidate !== target
        if (rule.operator === 'فارغ') return !value
        if (rule.operator === 'غير فارغ') return Boolean(value)
        if (rule.operator === 'أكبر من') return Number(value) > Number(rule.value)
        if (rule.operator === 'أصغر من') return Number(value) < Number(rule.value)
        if (rule.operator === 'قبل') return value < rule.value
        return value > rule.value
      })
      return filterLogic === 'و' ? matches.every(Boolean) : matches.some(Boolean)
    })
    if (sortRules.length) next = [...next].sort((left, right) => {
      for (const rule of sortRules) {
        const a = left[rule.fieldId]
        const b = right[rule.fieldId]
        const compare = typeof a === 'number' && typeof b === 'number'
          ? a - b
          : String(a ?? '').localeCompare(String(b ?? ''), 'ar', { numeric: true })
        if (compare !== 0) return rule.direction === 'asc' ? compare : -compare
      }
      return 0
    })
    return next
  }, [rows, search, filterRules, filterLogic, sortRules])
  const groupedRows = useMemo(() => {
    if (!groupField) return [{ value: '', rows: visibleRows }]
    const groups = new Map<string, Row[]>()
    for (const row of visibleRows) {
      const value = String(row[groupField] ?? '') || 'بدون قيمة'
      groups.set(value, [...(groups.get(value) ?? []), row])
    }
    return Array.from(groups, ([value, groupRows]) => ({ value, rows: groupRows }))
  }, [visibleRows, groupField])
  const activeFilterCount = filterRules.filter((rule) => rule.value || ['فارغ', 'غير فارغ'].includes(rule.operator)).length

  const updateRow = (rowId: string, fieldId: string, value: unknown) => {
    commit((current) => current.map((row) => row.id === rowId ? { ...row, [fieldId]: value } : row))
  }
  const addRow = () => commit((current) => [...current, {
    id: `row-${Date.now()}`, name: '', phone: '', status: 'جديد', date: '', city: '', amount: 0, rating: 0, active: false,
  }])
  const addField = () => {
    const name = newFieldName.trim()
    if (!name) return
    if (newFieldType === 'formula') {
      try {
        evaluateRecordFormula({
          record: { id: rows[0]?.id ?? 'formula-preview', organizationId: 'demo', data: rows[0] ?? {} },
          formula: newFormula,
        })
      } catch {
        setFieldError('المعادلة غير صالحة. استخدم تعبيرًا مدعومًا مثل SUM(amount, 1).')
        return
      }
    }
    const id = `field-${Date.now()}`
    setFields((current) => [...current, { id, name, type: newFieldType, width: 150, ...(newFieldType === 'formula' ? { formula: newFormula } : {}) }])
    setRows((current) => current.map((row) => ({ ...row, [id]: newFieldType === 'checkbox' ? false : '' })))
    setNewFieldName('')
    setNewFormula('')
    setFieldError('')
    setFieldModal(false)
  }

  const importFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    if (!file) return
    try {
      const filename = file.name.toLowerCase()
      if (filename.endsWith('.json')) {
        const parsed: unknown = JSON.parse(await file.text())
        const imported = Array.isArray(parsed) ? parsed : isRecord(parsed) && Array.isArray(parsed.items) ? parsed.items : null
        if (!imported?.length) throw new Error('No importable rows')
        const timestamp = Date.now()
        commit((current) => [...current, ...imported.filter(isRecord).map((item, index) => ({
          id: `import-${timestamp}-${index}`,
          name: String(item.name ?? item.الاسم ?? item.contactName ?? `عنصر ${index + 1}`),
          phone: String(item.phone ?? item.الهاتف ?? ''),
          status: String(item.status ?? item.الحالة ?? 'جديد'),
          date: String(item.date ?? item.التاريخ ?? ''),
          city: String(item.city ?? item.المدينة ?? item.category ?? ''),
          amount: Number(item.amount ?? item.price ?? item.القيمة ?? 0),
          rating: Number(item.rating ?? item.التقييم ?? 0),
          active: Boolean(item.active ?? item.نشط ?? true),
        }))])
        return
      }
      const pdf = filename.endsWith('.pdf')
      if (!pdf && !filename.endsWith('.csv') && !filename.endsWith('.tsv') && !filename.endsWith('.txt')) {
        throw new Error('Unsupported import format')
      }
      const extracted = await extractKnowledge({
        sourceType: pdf ? 'pdf' : 'catalog',
        content: pdf ? new Uint8Array(await file.arrayBuffer()) : await file.text(),
        mimeType: pdf ? 'application/pdf' : 'text/csv',
      })
      if (!extracted.items.length) throw new Error('No importable rows')
      const timestamp = Date.now()
      commit((current) => [...current, ...extracted.items.map((item, index) => ({
        id: `import-${timestamp}-${index}`,
        name: item.name,
        phone: '',
        status: 'جديد',
        date: '',
        city: item.category ?? '',
        amount: item.price ?? 0,
        rating: 0,
        active: true,
      }))])
    } catch {
      setImportError('تعذّر استيراد الملف. تحقق من تنسيقه وحاول مرة أخرى.')
    } finally {
      event.target.value = ''
    }
  }
  const addTable = () => {
    const number = tables.length + 1
    const name = `جدول ${number}`
    setTables((current) => [...current, name])
    setRowsByTable((current) => ({ ...current, [name]: [] }))
    setActiveTable(name)
  }
  const renameTable = (table: string) => {
    const name = window.prompt('اسم الجدول الجديد', table)?.trim()
    if (!name || name === table || tables.includes(name)) return
    setTables((current) => current.map((item) => item === table ? name : item))
    setRowsByTable((current) => {
      const next = { ...current, [name]: current[table] ?? [] }
      delete next[table]
      return next
    })
    if (activeTable === table) setActiveTable(name)
    setTableMenu(null)
  }
  const duplicateTable = (table: string) => {
    const name = `${table} نسخة`
    setTables((current) => current.includes(name) ? current : [...current, name])
    setRowsByTable((current) => current[name] ? current : { ...current, [name]: (current[table] ?? []).map((row) => ({ ...row, id: `${row.id}-copy-${Date.now()}` })) })
    setTableMenu(null)
  }
  const exportTable = (table: string) => {
    const content = [fields.map((field) => field.name), ...(rowsByTable[table] ?? []).map((row) => fields.map((field) => String(row[field.id] ?? '')))]
      .map((line) => line.map((value) => `"${value.replaceAll('"', '""')}"`).join(','))
      .join('\r\n')
    const url = URL.createObjectURL(new Blob(['\uFEFF', content], { type: 'text/csv;charset=utf-8' }))
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = `${table}.csv`
    anchor.click()
    URL.revokeObjectURL(url)
    setTableMenu(null)
  }
  const deleteTable = (table: string) => {
    if (tables.length < 2) return
    const nextTables = tables.filter((item) => item !== table)
    setTables(nextTables)
    setRowsByTable((current) => {
      const next = { ...current }
      delete next[table]
      return next
    })
    if (activeTable === table) setActiveTable(nextTables[0])
    setTableMenu(null)
  }

  const toggleRow = (rowId: string) => setSelected((current) => {
    const next = new Set(current)
    if (next.has(rowId)) next.delete(rowId)
    else next.add(rowId)
    return next
  })
  const handleGridKey = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!selectedCell) return
    const rowIndex = visibleRows.findIndex((row) => row.id === selectedCell.rowId)
    const fieldIndex = visibleFields.findIndex((field) => field.id === selectedCell.fieldId)
    if (rowIndex < 0 || fieldIndex < 0) return
    let nextRow = rowIndex
    let nextField = fieldIndex
    if (event.key === 'ArrowDown') nextRow = Math.min(visibleRows.length - 1, rowIndex + 1)
    if (event.key === 'ArrowUp') nextRow = Math.max(0, rowIndex - 1)
    if (event.key === 'ArrowRight') nextField = Math.max(0, fieldIndex - 1)
    if (event.key === 'ArrowLeft') nextField = Math.min(visibleFields.length - 1, fieldIndex + 1)
    if (event.key === 'Delete' || event.key === 'Backspace') updateRow(selectedCell.rowId, selectedCell.fieldId, '')
    if (event.key === 'Tab') {
      event.preventDefault()
      nextField = event.shiftKey ? Math.max(0, fieldIndex - 1) : Math.min(visibleFields.length - 1, fieldIndex + 1)
    }
    if (nextRow !== rowIndex || nextField !== fieldIndex) {
      setSelectedCell({ rowId: visibleRows[nextRow]?.id ?? selectedCell.rowId, fieldId: visibleFields[nextField]?.id ?? selectedCell.fieldId })
    }
  }

  const copySelected = async (event: ReactClipboardEvent<HTMLElement>) => {
    if (selected.size) {
      event.preventDefault()
      const text = visibleRows.filter((row) => selected.has(row.id)).map((row) => visibleFields.map((field) => String(row[field.id] ?? '')).join('\t')).join('\n')
      await navigator.clipboard?.writeText(text)
      return
    }
    if (!selectedCell) return
    const row = rows.find((item) => item.id === selectedCell.rowId)
    if (row) {
      event.preventDefault()
      await navigator.clipboard?.writeText(String(row[selectedCell.fieldId] ?? ''))
    }
  }
  const pasteSelected = async () => {
    if (!selectedCell) return
    const text = await navigator.clipboard?.readText()
    if (!text) return
    const matrix = text.replace(/\r/g, '').split('\n').filter(Boolean).map((line) => line.split('\t'))
    const startRow = rows.findIndex((row) => row.id === selectedCell.rowId)
    const startField = visibleFields.findIndex((field) => field.id === selectedCell.fieldId)
    if (startRow < 0 || startField < 0) return
    commit((current) => current.map((row, rowOffset) => {
      const pastedLine = matrix[rowOffset - startRow]
      if (!pastedLine) return row
      const next = { ...row }
      pastedLine.forEach((value, fieldOffset) => {
        const field = visibleFields[startField + fieldOffset]
        if (field) next[field.id] = ['number', 'currency', 'percent'].includes(field.type) ? Number(value) : value
      })
      return next
    }))
  }

  const renderCell = (row: Row, field: Field) => {
    const value = row[field.id]
    if (field.type === 'checkbox') return (
      <button type="button" className={value ? 'airtable-checkbox checked' : 'airtable-checkbox'} onClick={() => updateRow(row.id, field.id, !value)} aria-label={`تبديل ${field.name}`}>
        {value ? '✓' : ''}
      </button>
    )
    if (field.type === 'single_select') return (
      <span className={`airtable-status-pill ${statusStyles[String(value)] ?? 'blue'}`}>{String(value ?? 'جديد')}</span>
    )
    if (field.type === 'rating') return (
      <div className="airtable-rating" aria-label={`تقييم ${String(value ?? 0)}`}>
        {[1, 2, 3, 4, 5].map((star) => (
          <button type="button" key={star} className={Number(value) >= star ? 'on' : ''} onClick={() => updateRow(row.id, field.id, star)}>★</button>
        ))}
      </div>
    )
    if (field.type === 'phone') return (
      <span className="airtable-ltr" dir="ltr">
        <a href={`tel:${String(value ?? '')}`}>{String(value ?? '')}</a>
      </span>
    )
    if (field.type === 'email') return <span className="airtable-ltr" dir="ltr"><a href={`mailto:${String(value ?? '')}`}>{String(value ?? '')}</a></span>
    if (field.type === 'url') return <span className="airtable-ltr" dir="ltr"><a href={String(value ?? '#')} target="_blank" rel="noreferrer">↗ {String(value ?? '')}</a></span>
    if (field.type === 'currency') return <span className="airtable-ltr" dir="ltr">{Number(value ?? 0).toLocaleString('ar-EG', { maximumFractionDigits: 2 })} ر.س</span>
    if (field.type === 'percent') return <span className="airtable-ltr" dir="ltr">{Number(value ?? 0).toLocaleString('ar-EG')}%</span>
    if (field.type === 'date' || field.type === 'datetime') return <span className="airtable-ltr" dir="ltr">{String(value ?? '')}</span>
    if (field.type === 'multi_select') return <span className="airtable-tag-list">{(Array.isArray(value) ? value : String(value ?? '').split(',').filter(Boolean)).map((tag) => <i key={String(tag)}>{String(tag).trim()}</i>)}</span>
    if (field.type === 'attachment') return <span className="airtable-attachment">{String(value ?? 'إضافة مرفق')}</span>
    if (field.type === 'relation') return <span className="airtable-relation-pill">{String(value ?? 'ربط سجل')}</span>
    if (field.type === 'rollup') return <span className="airtable-ltr" dir="ltr">{String(value ?? '—')}</span>
    if (field.type === 'created_time' || field.type === 'updated_time') return <span className="airtable-ltr" dir="ltr">{String(value ?? row.createdAt ?? row.updatedAt ?? '—')}</span>
    if (field.type === 'formula') {
      try {
        const result = evaluateRecordFormula({
          record: { id: row.id, organizationId: 'demo', data: row },
          formula: field.formula ?? '',
        })
        return <span className="airtable-ltr" dir={typeof result === 'number' ? 'ltr' : undefined}>{String(result ?? '—')}</span>
      } catch {
        return <span className="airtable-formula-error">معادلة غير صالحة</span>
      }
    }
    return <span>{String(value ?? '')}</span>
  }

  return (
    <section className="airtable-data" aria-label="البيانات" onKeyDown={handleGridKey} onCopy={copySelected} onPaste={pasteSelected}>
      <div className="airtable-table-tabs">
        <div className="airtable-table-list">
          {tables.map((table) => (
            <div className="airtable-table-tab" key={table}>
              <button type="button" className={activeTable === table ? 'active' : undefined} onClick={() => setActiveTable(table)}>{table}</button>
              <button type="button" className="airtable-table-menu" onClick={() => setTableMenu((current) => current === table ? null : table)}>▾</button>
              {tableMenu === table && (
                <div className="airtable-table-popover">
                  <button type="button" onClick={() => renameTable(table)}>إعادة تسمية</button>
                  <button type="button" onClick={() => duplicateTable(table)}>تكرار الجدول</button>
                  <button type="button" onClick={() => exportTable(table)}>تصدير CSV</button>
                  <button type="button" disabled={tables.length < 2} onClick={() => deleteTable(table)}>حذف الجدول</button>
                </div>
              )}
            </div>
          ))}
          <div className="airtable-add-table-wrap">
            <button type="button" className="airtable-add-table" onClick={() => setAddMenu((value) => !value)}>+ إضافة جدول</button>
            {addMenu && (
              <div className="airtable-table-popover add-table-popover">
                <button type="button" onClick={() => { addTable(); setAddMenu(false) }}>جدول جديد فارغ</button>
                <button type="button" onClick={() => { fileRef.current?.click(); setAddMenu(false) }}>استيراد CSV / TSV / JSON</button>
                <button type="button" onClick={() => { fileRef.current?.click(); setAddMenu(false) }}>استيراد PDF أو كتالوج</button>
              </div>
            )}
          </div>
          <input ref={fileRef} className="airtable-file-input" type="file" accept=".csv,.tsv,.json,.txt,.pdf" onChange={importFile} />
        </div>
      </div>
      {importError && <div className="airtable-import-error" role="alert">{importError}<button type="button" onClick={() => setImportError('')}>إغلاق</button></div>}

      <div className="airtable-view-toolbar">
        <div className="airtable-view-left">
          <button type="button" className="airtable-view-toggle" onClick={() => setViewsOpen((value) => !value)}>☰</button>
          <div className="airtable-toolbar-popover-wrap">
            <button type="button" className="airtable-view-toggle" onClick={() => setToolbarMenu((value) => value === 'view' ? null : 'view')}>عرض الجدول ▾</button>
            {toolbarMenu === 'view' && (
              <div className="airtable-toolbar-popover">
                {([
                  ['grid', 'جدول'], ['kanban', 'كانبان'], ['calendar', 'تقويم'], ['gallery', 'معرض'], ['timeline', 'الجدول الزمني'], ['map', 'خريطة'],
                ] as Array<[ViewType, string]>).map(([id, label]) => (
                  <button type="button" key={id} onClick={() => { setViewType(id); setToolbarMenu(null) }}>{label}</button>
                ))}
              </div>
            )}
          </div>
        </div>
        <div className="airtable-view-actions">
          <div className="airtable-toolbar-popover-wrap">
            <button type="button" onClick={() => setToolbarMenu((value) => value === 'hide' ? null : 'hide')}>إخفاء حقول{hiddenFields.size ? ` ${hiddenFields.size}` : ''}</button>
            {toolbarMenu === 'hide' && <div className="airtable-toolbar-popover fields-popover">
              {fields.map((field) => <label key={field.id}><input type="checkbox" checked={!hiddenFields.has(field.id)} onChange={(event) => setHiddenFields((current) => {
                const next = new Set(current)
                if (event.target.checked) next.delete(field.id); else next.add(field.id)
                return next
              })} /> {field.name}</label>)}
              <button type="button" onClick={() => setHiddenFields(new Set())}>إظهار الكل</button>
            </div>}
          </div>
          <div className="airtable-toolbar-popover-wrap">
            <button type="button" className={activeFilterCount ? 'active-rule' : undefined} onClick={() => setToolbarMenu((value) => value === 'filter' ? null : 'filter')}>فلتر{activeFilterCount ? ` ${activeFilterCount}` : ''}</button>
            {toolbarMenu === 'filter' && <div className="airtable-toolbar-popover filter-popover">
              <label>تطابق <select value={filterLogic} onChange={(event) => setFilterLogic(event.target.value as 'و' | 'أو')}><option>و</option><option>أو</option></select></label>
              {filterRules.map((rule, index) => <div className="airtable-rule" key={index}>
                <select aria-label="حقل الفلتر" value={rule.fieldId} onChange={(event) => setFilterRules((current) => current.map((item, itemIndex) => itemIndex === index ? { ...item, fieldId: event.target.value } : item))}>
                  {fields.map((field) => <option key={field.id} value={field.id}>{field.name}</option>)}
                </select>
                <select aria-label="شرط الفلتر" value={rule.operator} onChange={(event) => setFilterRules((current) => current.map((item, itemIndex) => itemIndex === index ? { ...item, operator: event.target.value } : item))}>
                  {FILTER_OPERATORS.map((operator) => <option key={operator}>{operator}</option>)}
                </select>
                {!['فارغ', 'غير فارغ'].includes(rule.operator) && <input value={rule.value} onChange={(event) => setFilterRules((current) => current.map((item, itemIndex) => itemIndex === index ? { ...item, value: event.target.value } : item))} placeholder="القيمة" aria-label="قيمة الفلتر" />}
                <button type="button" aria-label="حذف الشرط" onClick={() => setFilterRules((current) => current.filter((_, itemIndex) => itemIndex !== index))}>×</button>
              </div>)}
              <button type="button" onClick={() => setFilterRules((current) => [...current, { fieldId: fields[0]?.id ?? 'name', operator: 'يحتوي', value: '' }])}>+ إضافة شرط</button>
              <button type="button" onClick={() => setFilterRules([])}>مسح الفلاتر</button>
            </div>}
          </div>
          <div className="airtable-toolbar-popover-wrap">
            <button type="button" className={groupField ? 'active-rule' : undefined} onClick={() => setToolbarMenu((value) => value === 'group' ? null : 'group')}>تجميع{groupField ? ' 1' : ''}</button>
            {toolbarMenu === 'group' && <div className="airtable-toolbar-popover">
              <strong>تجميع حسب</strong>
              {fields.map((field) => <button type="button" key={field.id} onClick={() => { setGroupField(field.id); setToolbarMenu(null) }}>{field.name}</button>)}
              {groupField && <button type="button" onClick={() => { setGroupField(''); setCollapsedGroups(new Set()) }}>إزالة التجميع</button>}
            </div>}
          </div>
          <div className="airtable-toolbar-popover-wrap">
            <button type="button" className={sortRules.length ? 'active-rule' : undefined} onClick={() => setToolbarMenu((value) => value === 'sort' ? null : 'sort')}>ترتيب{sortRules.length ? ` ${sortRules.length}` : ''}</button>
            {toolbarMenu === 'sort' && <div className="airtable-toolbar-popover filter-popover">
              {sortRules.map((rule, index) => <div className="airtable-rule" key={index}>
                <select aria-label="حقل الترتيب" value={rule.fieldId} onChange={(event) => setSortRules((current) => current.map((item, itemIndex) => itemIndex === index ? { ...item, fieldId: event.target.value } : item))}>{fields.map((field) => <option key={field.id} value={field.id}>{field.name}</option>)}</select>
                <select aria-label="اتجاه الترتيب" value={rule.direction} onChange={(event) => setSortRules((current) => current.map((item, itemIndex) => itemIndex === index ? { ...item, direction: event.target.value as SortRule['direction'] } : item))}><option value="asc">تصاعدي</option><option value="desc">تنازلي</option></select>
                <button type="button" aria-label="حذف الترتيب" onClick={() => setSortRules((current) => current.filter((_, itemIndex) => itemIndex !== index))}>×</button>
              </div>)}
              <button type="button" onClick={() => setSortRules((current) => [...current, { fieldId: fields[0]?.id ?? 'name', direction: 'asc' }])}>+ إضافة ترتيب</button>
              <button type="button" onClick={() => setSortRules([])}>مسح الترتيب</button>
            </div>}
          </div>
          <div className="airtable-toolbar-popover-wrap">
            <button type="button" className={rowColor ? 'active-rule' : undefined} onClick={() => setToolbarMenu((value) => value === 'color' ? null : 'color')}>تلوين</button>
            {toolbarMenu === 'color' && <div className="airtable-toolbar-popover">
              <strong>تلوين حسب الحالة</strong>
              <select value={rowColor} onChange={(event) => setRowColor(event.target.value)} aria-label="حقل تلوين الصف"><option value="">بدون تلوين</option>{fields.filter((field) => field.type === 'single_select').map((field) => <option key={field.id} value={field.id}>{field.name}</option>)}</select>
            </div>}
          </div>
          <select className="airtable-density" value={density} onChange={(event) => setDensity(event.target.value as typeof density)} aria-label="ارتفاع الصف">
            <option>مضغوط</option><option>متوسط</option><option>واسع</option><option>كبير جداً</option>
          </select>
          <label className="airtable-search">
            <span aria-hidden="true">⌕</span>
            <input ref={searchRef} value={search} onChange={(event) => setSearch(event.target.value)} placeholder="ابحث..." aria-label="بحث" />
            {search && <button type="button" onClick={() => setSearch('')} aria-label="مسح البحث">×</button>}
            {search && <small>{visibleRows.length}</small>}
          </label>
        </div>
      </div>

      <div className={viewsOpen ? 'airtable-grid-layout' : 'airtable-grid-layout collapsed'}>
        {viewsOpen && (
          <aside className="airtable-views-panel">
            <button type="button" className="airtable-new-view" onClick={() => setViewType('grid')}>+ إنشاء عرض</button>
            {([
              ['grid', 'جدول', '▦'], ['kanban', 'كانبان', '◫'], ['calendar', 'تقويم', '◷'], ['gallery', 'معرض', '▧'], ['timeline', 'الجدول الزمني', '↔'], ['map', 'خريطة', '⌖'],
            ] as Array<[ViewType, string, string]>).map(([id, label, icon]) => (
              <button type="button" key={id} className={viewType === id ? 'active' : undefined} onClick={() => setViewType(id)}><span>{icon}</span>{label}</button>
            ))}
          </aside>
        )}

        <div ref={gridWrapRef} className={`airtable-grid-wrap density-${density === 'مضغوط' ? 'compact' : density === 'واسع' ? 'wide' : density === 'كبير جداً' ? 'xwide' : 'medium'}`}>
          {selected.size > 0 && (
            <div className="airtable-bulk-bar">
              <strong>{selected.size} محدد</strong>
              <button type="button" onClick={() => setRows((current) => current.map((row) => selected.has(row.id) ? { ...row, status: 'مؤهل' } : row))}>تغيير الحالة</button>
              <button type="button" onClick={() => commit((current) => current.filter((row) => !selected.has(row.id)))}>حذف المحدد</button>
              <button type="button" onClick={() => setSelected(new Set())}>إلغاء التحديد</button>
            </div>
          )}

          {viewType === 'grid' && (
            <>
              <div className="airtable-grid" role="table" aria-label={`جدول ${activeTable}`} style={{ minWidth: 160 + visibleFields.reduce((sum, field) => sum + field.width, 0) }}>
                <div className="airtable-grid-row airtable-grid-header" role="row" style={{ gridTemplateColumns: `42px 34px 42px ${visibleFields.map((field) => `${field.width}px`).join(' ')} 42px` }}>
                  <div role="columnheader">▦</div>
                  <div role="columnheader">☑</div>
                  <div role="columnheader">↗</div>
                  {visibleFields.map((field) => (
                    <div role="columnheader" key={field.id} style={{ width: field.width, position: 'relative' }}>
                      <span>{fieldTypes.find((item) => item.id === field.type)?.icon} {field.name}</span>
                      <button type="button" title="قائمة الحقل" onClick={() => setToolbarMenu((value) => value === `field:${field.id}` ? null : `field:${field.id}`)}>▾</button>
                      {toolbarMenu === `field:${field.id}` && <div className="airtable-toolbar-popover field-menu">
                        <button type="button" onClick={() => { setHiddenFields((current) => new Set(current).add(field.id)); setToolbarMenu(null) }}>إخفاء الحقل</button>
                        <button type="button" onClick={() => {
                          const name = window.prompt('اسم الحقل', field.name)?.trim()
                          if (name) setFields((current) => current.map((item) => item.id === field.id ? { ...item, name } : item))
                          setToolbarMenu(null)
                        }}>إعادة تسمية</button>
                        <button type="button" onClick={() => { setFields((current) => current.filter((item) => item.id !== field.id)); setToolbarMenu(null) }}>حذف الحقل</button>
                      </div>}
                    </div>
                  ))}
                  <button type="button" className="airtable-add-column" onClick={() => setFieldModal(true)} aria-label="إضافة عمود">+</button>
                </div>
                {groupedRows.map((group) => <Fragment key={group.value || 'ungrouped'}>
                  {groupField && <div className="airtable-group-heading" style={{ gridColumn: '1 / -1' }}>
                    <button type="button" onClick={() => setCollapsedGroups((current) => {
                      const next = new Set(current)
                      if (next.has(group.value)) next.delete(group.value); else next.add(group.value)
                      return next
                    })}>{collapsedGroups.has(group.value) ? '▸' : '▾'} {group.value} <span>                    {group.rows.length}</span></button>
                  </div>}
                  {!collapsedGroups.has(group.value) && group.rows.map((row) => {
                    const rowIndex = visibleRows.findIndex((item) => item.id === row.id)
                    return <div className={selected.has(row.id) ? 'airtable-grid-row selected-row' : 'airtable-grid-row'} role="row" key={row.id} style={{
                      gridTemplateColumns: `42px 34px 42px ${visibleFields.map((field) => `${field.width}px`).join(' ')} 42px`,
                      borderInlineStartColor: rowColor ? (statusStyles[String(row[rowColor])] ? `var(--status-${statusStyles[String(row[rowColor])]})` : 'var(--at-line)') : undefined,
                    }}>
                      <div role="cell" className="airtable-row-number">{rowIndex + 1}</div>
                      <div role="cell" className="airtable-row-checkbox"><input type="checkbox" checked={selected.has(row.id)} onChange={() => toggleRow(row.id)} aria-label={`تحديد الصف ${rowIndex + 1}`} /></div>
                      <button type="button" className="airtable-expand" onClick={() => setExpandedRow(row)} aria-label={`فتح السجل ${rowIndex + 1}`} title="فتح السجل">↗</button>
                      {visibleFields.map((field) => (
                        <div
                          role="cell"
                          key={field.id}
                          className={selectedCell?.rowId === row.id && selectedCell.fieldId === field.id ? 'airtable-cell selected-cell' : 'airtable-cell'}
                          style={{ width: field.width }}
                          onClick={() => setSelectedCell({ rowId: row.id, fieldId: field.id })}
                        >
                          {field.type === 'single_line_text' || field.type === 'number' || field.type === 'phone' || field.type === 'currency' || field.type === 'percent' || field.type === 'date' || field.type === 'datetime' || field.type === 'email' || field.type === 'url' ? (
                            <input
                              aria-label={`${field.name} ${rowIndex + 1}`}
                              value={String(row[field.id] ?? '')}
                              type={field.type === 'number' || field.type === 'currency' || field.type === 'percent' ? 'number' : field.type === 'date' ? 'date' : field.type === 'datetime' ? 'datetime-local' : field.type === 'email' ? 'email' : field.type === 'url' ? 'url' : 'text'}
                              dir={['number', 'phone', 'currency', 'percent', 'date', 'datetime', 'email', 'url'].includes(field.type) ? 'ltr' : undefined}
                              onChange={(event) => updateRow(row.id, field.id, ['number', 'currency', 'percent'].includes(field.type) ? Number(event.target.value) : event.target.value)}
                            />
                          ) : field.type === 'long_text' ? (
                            <textarea aria-label={`${field.name} ${rowIndex + 1}`} value={String(row[field.id] ?? '')} onChange={(event) => updateRow(row.id, field.id, event.target.value)} />
                          ) : field.type === 'single_select' ? (
                            <select className="airtable-inline-select" aria-label={`${field.name} ${rowIndex + 1}`} value={String(row[field.id] ?? '')} onChange={(event) => updateRow(row.id, field.id, event.target.value)}>
                              {['جديد', 'مؤهل', 'محجوز', 'مكتمل', 'قيد التنفيذ', 'تم التسليم', 'ملغي', 'مؤكد'].map((option) => <option key={option}>{option}</option>)}
                            </select>
                          ) : renderCell(row, field)}
                        </div>
                      ))}
                      <button type="button" className="airtable-row-options" aria-label="خيارات الصف">⋯</button>
                    </div>
                  })}
                </Fragment>)}
                <div className="airtable-grid-row airtable-add-row">
                  <button type="button" onClick={addRow}>+ إضافة صف</button>
                </div>
                <div className="airtable-summary-row" style={{ gridTemplateColumns: `118px ${visibleFields.map((field) => `${field.width}px`).join(' ')} 42px` }}>
                  <div>الإجماليات</div>
                  {visibleFields.map((field) => (
                    <div key={field.id} className="airtable-summary-cell">
                      <select value={summary[field.id] ?? ''} onChange={(event) => setSummary((current) => ({ ...current, [field.id]: event.target.value }))} aria-label={`تجميع ${field.name}`}>
                        <option value="">—</option><option>العدد الكلي</option><option>الفارغ</option><option>الممتلئ</option><option>نسبة الممتلئ %</option><option>القيم الفريدة</option><option>المجموع</option><option>المتوسط</option><option>الأقل</option><option>الأعلى</option>
                      </select>
                      <output>{summarizeRows(visibleRows, field.id, summary[field.id] ?? '')}</output>
                    </div>
                  ))}
                  <div />
                </div>
              </div>
            </>
          )}

          {viewType === 'kanban' && (
            <div className="airtable-kanban">
              {['جديد', 'مؤهل', 'محجوز', 'مكتمل'].map((status) => (
                <section key={status}>
                  <header><strong>{status}</strong><span>{visibleRows.filter((row) => row.status === status).length}</span></header>
                  {visibleRows.filter((row) => row.status === status).map((row) => (
                    <button type="button" className="airtable-kanban-card" key={row.id} onClick={() => setExpandedRow(row)}>
                      <strong>{String(row.name)}</strong><span>{String(row.city)}</span><span className={`airtable-status-pill ${statusStyles[status] ?? 'blue'}`}>{status}</span>
                    </button>
                  ))}
                  <button type="button" className="airtable-kanban-add" onClick={addRow}>+ إضافة بطاقة</button>
                </section>
              ))}
            </div>
          )}
          {viewType === 'calendar' && (
            <div className="airtable-calendar">
              <header><button type="button">‹</button><strong>ديسمبر 2026 / يناير 2027</strong><button type="button">اليوم</button><button type="button">›</button></header>
              <div className="airtable-calendar-grid">
                {Array.from({ length: 35 }, (_, index) => {
                  const day = index + 26
                  const events = visibleRows.filter((row) => String(row.date).endsWith(String(day).padStart(2, '0')))
                  return <div key={index}><span>{day > 31 ? day - 31 : day}</span>{events.map((row) => <button type="button" key={row.id} onClick={() => setExpandedRow(row)}>{String(row.name)}</button>)}</div>
                })}
              </div>
            </div>
          )}
          {viewType === 'gallery' && <div className="airtable-gallery">{visibleRows.map((row) => (
            <button type="button" key={row.id} onClick={() => setExpandedRow(row)}><div className="airtable-gallery-cover" /><strong>{String(row.name)}</strong><span>{String(row.city)} · {String(row.phone)}</span><span className={`airtable-status-pill ${statusStyles[String(row.status)] ?? 'blue'}`}>{String(row.status)}</span></button>
          ))}</div>}
          {viewType === 'timeline' && <div className="airtable-timeline">{visibleRows.map((row) => <div key={row.id}><span>{String(row.date)}</span><button type="button" onClick={() => setExpandedRow(row)}>{String(row.name)}<i /></button></div>)}</div>}
          {viewType === 'map' && <div className="airtable-map"><div className="airtable-map-canvas"><span>الرياض</span><span>دبي</span><span>القاهرة</span></div><aside>{visibleRows.map((row) => <button type="button" key={row.id} onClick={() => setExpandedRow(row)}><strong>{String(row.name)}</strong><small>{String(row.city)}</small></button>)}</aside></div>}

        </div>
        {viewType === 'grid' && <div className="airtable-bottom-actions"><button type="button" onClick={addRow}>+ صف</button><button type="button" onClick={() => setFieldModal(true)}>✨ توليد صفوف بالذكاء</button></div>}
      </div>

      {fieldModal && (
        <div className="airtable-modal-backdrop" role="presentation" onMouseDown={() => setFieldModal(false)}>
          <div className="airtable-field-modal" role="dialog" aria-modal="true" aria-label="إضافة حقل" onMouseDown={(event) => event.stopPropagation()}>
            <header><strong>حقل جديد</strong><button type="button" onClick={() => setFieldModal(false)}>×</button></header>
            <label>اسم الحقل<input value={newFieldName} onChange={(event) => setNewFieldName(event.target.value)} placeholder="مثال: رقم الطلب" /></label>
            {newFieldType === 'formula' && <label>المعادلة<input value={newFormula} onChange={(event) => setNewFormula(event.target.value)} placeholder="مثال: SUM(amount, 1)" dir="ltr" /></label>}
            {fieldError && <p className="airtable-form-error" role="alert">{fieldError}</p>}
            <div className="airtable-field-types">{fieldTypes.map((type) => (
              <button type="button" key={type.id} className={newFieldType === type.id ? 'active' : undefined} onClick={() => setNewFieldType(type.id)}><span>{type.icon}</span>{type.label}</button>
            ))}</div>
            <footer><button type="button" onClick={() => setFieldModal(false)}>إلغاء</button><button type="button" className="airtable-primary" onClick={addField} disabled={!newFieldName.trim() || (newFieldType === 'formula' && !newFormula.trim())}>إضافة الحقل</button></footer>
          </div>
        </div>
      )}

      {expandedRow && (
        <div className="airtable-modal-backdrop" role="presentation" onMouseDown={() => setExpandedRow(null)}>
          <div className="airtable-record-modal" role="dialog" aria-modal="true" aria-label="تفاصيل السجل" onMouseDown={(event) => event.stopPropagation()}>
            <header><strong>{String(expandedRow.name || 'سجل جديد')}</strong><button type="button" onClick={() => setExpandedRow(null)}>×</button></header>
            <div className="airtable-record-layout">
              <div className="airtable-record-fields">{fields.map((field) => (
                <label key={field.id}><span>{field.name}</span>
                  {field.type === 'checkbox' ? <input type="checkbox" checked={Boolean(expandedRow[field.id])} onChange={(event) => {
                    updateRow(expandedRow.id, field.id, event.target.checked)
                    setExpandedRow((current) => current ? { ...current, [field.id]: event.target.checked } : current)
                  }} /> : <input value={String(expandedRow[field.id] ?? '')} dir={['phone', 'email', 'url', 'number', 'currency', 'date', 'datetime'].includes(field.type) ? 'ltr' : undefined} onChange={(event) => {
                    updateRow(expandedRow.id, field.id, event.target.value)
                    setExpandedRow((current) => current ? { ...current, [field.id]: event.target.value } : current)
                  }} />}
                </label>
              ))}</div>
              <aside><h3>النشاط والملاحظات</h3><p>تم إنشاء السجل وتحديث بياناته.</p><input aria-label="ملاحظة جديدة" placeholder="اكتب ملاحظة داخلية…" /><button type="button">إضافة ملاحظة</button></aside>
            </div>
          </div>
        </div>
      )}
    </section>
  )
}
