import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ChangeEvent, type ClipboardEvent as ReactClipboardEvent, type Dispatch, type KeyboardEvent, type ReactNode, type SetStateAction } from 'react'
import * as DropdownMenuPrimitive from '@radix-ui/react-dropdown-menu'
import {
  ArrowRight,
  ArrowLeftRight,
  BarChart3,
  CalendarDays,
  Check,
  ChevronDown,
  ChevronRight,
  Columns3,
  Copy,
  ExternalLink,
  Fingerprint,
  FileText,
  Flag,
  Hash,
  Heart,
  Image,
  EyeOff,
  ListFilter,
  Layers,
  Link2,
  ListPlus,
  Maximize2,
  MessageSquare,
  ArrowUpDown,
  PaintBucket,
  PanelLeft,
  Rows3,
  List,
  MapPin,
  Trash2,
  RotateCcw,
  Camera,
  Plus,
  Search,
  Star,
  Table2,
  UserRound,
  UsersRound,
  X,
  type LucideIcon,
} from 'lucide-react'
import type { CommandSystem } from '../../lib/app/useCommandSystem'
import { extractKnowledge } from '../../lib/brain/knowledgeIngestor'
import { timezoneForDialect } from '../../lib/app/engineer'
import { fieldRegistry, type FieldEditorOptions } from '../../lib/airtable/fieldRegistry'
import { RecordPicker } from './RecordPicker'
import {
  evaluateAirtableFormula,
  formulaErrorMessage,
  formatAirtableFormula,
  FORMULA_SIGNATURES,
  parseAirtableFormula,
  readFormulaAst,
} from '../../lib/airtable/formulaEngine'
import { buildDependencyGraph, dependentFieldIds, findDependencyCycle } from '../../lib/airtable/dependencyGraph'
import {
  AIRTABLE_FIELD_TYPES,
  COMPUTED_FIELD_TYPES,
  PRIMARY_FIELD_TYPES,
  formatCurrency,
  isAirtableFieldType,
  nextAutoNumber,
  type AirtableFieldDefinition,
  type AirtableFieldType,
} from '../../lib/airtable/fieldTypes'
import {
  executeAirtableOperation,
  loadAirtableSnapshot,
  redoAirtableOperation,
  undoAirtableOperation,
  type AirtableSnapshot,
  type AirtableStoreContext,
} from '../../lib/airtable/store'
import { fractionalIndexBetween, rebalanceFractionalIndexes } from '../../lib/airtable/fractionalIndex'
import { crmTemplateResultSchema } from '../../lib/airtable/schemas'
import { detectFieldType, parseCsvText, serializeCsv } from '../../lib/airtable/csvAndSpreadsheet'
import {
  buildTodaySummary,
  calendarDays as getCalendarDays,
  businessDateKey,
  missingRequiredViewFields,
  parseLocationCoordinates,
} from '../../lib/airtable/viewHelpers'
import { Button, Dialog, EmptyState, IconButton, Menu, Popover, SearchInput, ToolbarButton } from '../ui'

type Field = AirtableFieldDefinition
type FieldType = AirtableFieldType
type Row = Record<string, unknown> & { id: string }
type ViewType = 'grid' | 'form' | 'calendar' | 'gallery' | 'kanban' | 'timeline' | 'gantt' | 'list' | 'map' | 'today'
type FilterRule = { fieldId: string; operator: string; value: string }
type FilterGroup = { id: string; logic: 'و' | 'أو'; rules: FilterRule[]; groups: FilterGroup[] }
type SortRule = { fieldId: string; direction: 'asc' | 'desc' }
type ViewSnapshot = {
  hiddenFields: string[]
  filterRules: FilterRule[]
  filterLogic: 'و' | 'أو'
  groupField: string
  sortRules: SortRule[]
  rowColor: string
  density: 'مضغوط' | 'متوسط' | 'واسع' | 'كبير جداً'
  pinnedFields: string[]
  filterGroups: FilterGroup[]
  groupFields: string[]
  fieldOrder: string[]
  fieldWidths: Record<string, number>
  summaryByField: Record<string, string>
  viewSettings: Record<string, string>
}
type GridRenderItem =
  | { kind: 'group'; key: string; fieldId: string; value: string; depth: number; count: number }
  | { kind: 'row'; row: Row }
type RowContextMenuState = { row: Row; x: number; y: number } | null
const EMPTY_ROWS: Row[] = []

const VIEW_TYPES: ReadonlyArray<{ id: ViewType; label: string; icon: LucideIcon }> = [
  { id: 'grid', label: 'جدول', icon: Table2 },
  { id: 'today', label: 'اليوم', icon: CalendarDays },
  { id: 'form', label: 'نموذج', icon: FileText },
  { id: 'calendar', label: 'تقويم', icon: CalendarDays },
  { id: 'gallery', label: 'معرض', icon: Image },
  { id: 'kanban', label: 'كانبان', icon: Columns3 },
  { id: 'timeline', label: 'الجدول الزمني', icon: ArrowLeftRight },
  { id: 'gantt', label: 'مخطط جانت', icon: BarChart3 },
  { id: 'list', label: 'قائمة هرمية', icon: List },
  { id: 'map', label: 'خريطة', icon: MapPin },
]

const FIELD_TYPE_GROUPS: ReadonlyArray<{ label: string; types: readonly FieldType[] }> = [
  { label: 'النص', types: ['single_line_text', 'long_text'] },
  { label: 'الأرقام', types: ['number', 'currency', 'percent', 'rating', 'duration', 'autonumber'] },
  { label: 'الاختيارات', types: ['single_select', 'multi_select', 'checkbox'] },
  { label: 'التواريخ', types: ['date_time', 'created_time', 'last_modified_time'] },
  { label: 'التواصل', types: ['phone', 'email', 'url', 'user'] },
  { label: 'متقدم', types: ['attachment', 'linked_record', 'lookup', 'count', 'rollup', 'formula', 'barcode', 'button', 'created_by', 'last_modified_by'] },
]

const FIELD_TYPE_LABELS: Partial<Record<FieldType, string>> = {
  single_line_text: 'نص قصير',
  phone: 'هاتف',
  url: 'رابط',
  linked_record: 'ربط بسجل',
  formula: 'معادلة Formula',
  button: 'زر Button',
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function containsFieldReference(value: unknown, fieldId: string): boolean {
  if (value === fieldId) return true
  if (Array.isArray(value)) return value.some((item) => containsFieldReference(item, fieldId))
  return isRecord(value) && Object.values(value).some((item) => containsFieldReference(item, fieldId))
}

function activityValue(value: unknown): string {
  if (value == null || value === '') return 'فارغ'
  return typeof value === 'string' ? value : JSON.stringify(value)
}

function formatActivityTime(value: unknown): string {
  if (typeof value !== 'string') return ''
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleString('ar')
}

function recordChangeDescription(operation: Record<string, unknown>, fields: Field[]): string {
  const before = isRecord(operation.before_json) ? operation.before_json : {}
  const after = isRecord(operation.after_json) ? operation.after_json : {}
  const beforeCells = isRecord(before.cells) ? before.cells : {}
  const afterCells = isRecord(after.cells) ? after.cells : {}
  const changedIds = [...new Set([...Object.keys(beforeCells), ...Object.keys(afterCells)])]
    .filter((fieldId) => JSON.stringify(beforeCells[fieldId]) !== JSON.stringify(afterCells[fieldId]))
  if (!changedIds.length) return operation.op_type === 'create' ? 'إنشاء السجل' : 'تغيير حالة السجل'
  return changedIds.slice(0, 3).map((fieldId) => {
    const fieldName = fields.find((field) => field.id === fieldId)?.name ?? fieldId
    return `${fieldName}: من ${activityValue(beforeCells[fieldId])} إلى ${activityValue(afterCells[fieldId])}`
  }).join(' · ')
}

function stringValue(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback
}

function readFilterRule(value: unknown): FilterRule | null {
  if (!isRecord(value) || typeof value.fieldId !== 'string' || typeof value.operator !== 'string') return null
  return { fieldId: value.fieldId, operator: value.operator, value: typeof value.value === 'string' ? value.value : '' }
}

function readFilterGroups(value: unknown, depth = 1): FilterGroup[] {
  if (!Array.isArray(value) || depth > 3) return []
  return value.flatMap((candidate): FilterGroup[] => {
    if (!isRecord(candidate) || typeof candidate.id !== 'string') return []
    const logic = candidate.logic === 'OR' || candidate.logic === 'أو' ? 'أو' : 'و'
    const rules = Array.isArray(candidate.rules)
      ? candidate.rules.map(readFilterRule).filter((rule): rule is FilterRule => rule !== null)
      : []
    return [{
      id: candidate.id,
      logic,
      rules,
      groups: readFilterGroups(candidate.groups, depth + 1),
    }]
  })
}

function updateFilterGroupTree(
  groups: FilterGroup[],
  groupId: string,
  update: (group: FilterGroup) => FilterGroup,
): FilterGroup[] {
  return groups.map((group) => group.id === groupId
    ? update(group)
    : { ...group, groups: updateFilterGroupTree(group.groups, groupId, update) })
}

function serializeFilterGroups(groups: FilterGroup[]): Array<Record<string, unknown>> {
  return groups.map((group) => ({
    id: group.id,
    logic: group.logic === 'و' ? 'AND' : 'OR',
    rules: group.rules,
    groups: serializeFilterGroups(group.groups),
  }))
}

function readViewSnapshot(value: unknown, fields: Field[]): ViewSnapshot | null {
  if (!isRecord(value)) return null
  const filters = isRecord(value.filters) ? value.filters : {}
  const filterRulesSource = Array.isArray(filters.rules) ? filters.rules : value.filterRules
  const filterRules = Array.isArray(filterRulesSource)
    ? filterRulesSource.map(readFilterRule).filter((rule): rule is FilterRule => rule !== null)
    : []
  const filterLogic = filters.logic === 'OR' || filters.logic === 'أو' || value.filterLogic === 'أو' ? 'أو' : 'و'
  const groupFields = Array.isArray(value.groups)
    ? value.groups.filter((item): item is string => typeof item === 'string')
    : typeof value.groupField === 'string' && value.groupField ? [value.groupField] : []
  const fieldWidths = isRecord(value.fieldWidths)
    ? Object.fromEntries(Object.entries(value.fieldWidths).filter((entry): entry is [string, number] => typeof entry[1] === 'number' && Number.isFinite(entry[1])))
    : {}
  const summaryByField = isRecord(value.summaryByField)
    ? Object.fromEntries(Object.entries(value.summaryByField).filter((entry): entry is [string, string] => typeof entry[1] === 'string'))
    : {}
  const viewSettings = isRecord(value.viewSettings)
    ? Object.fromEntries(Object.entries(value.viewSettings).filter((entry): entry is [string, string] => typeof entry[1] === 'string'))
    : {}
  const hiddenFieldIds = Array.isArray(value.hiddenFieldIds)
    ? value.hiddenFieldIds.filter((item): item is string => typeof item === 'string')
    : Array.isArray(value.hiddenFields) ? value.hiddenFields.filter((item): item is string => typeof item === 'string') : []
  const frozenFieldIds = Array.isArray(value.frozenFieldIds)
    ? value.frozenFieldIds.filter((item): item is string => typeof item === 'string')
    : Array.isArray(value.pinnedFields) ? value.pinnedFields.filter((item): item is string => typeof item === 'string') : []
  const fieldOrder = Array.isArray(value.fieldOrder)
    ? value.fieldOrder.filter((item): item is string => typeof item === 'string')
    : fields.map((field) => field.id)
  const colorConfig = isRecord(value.colorConfig) ? stringValue(value.colorConfig.fieldId) : stringValue(value.rowColor)
  const rowHeight = value.rowHeight === 'مضغوط' || value.rowHeight === 'واسع' || value.rowHeight === 'كبير جداً'
    ? value.rowHeight : 'متوسط'
  const sortValues = Array.isArray(value.sorts) ? value.sorts : value.sortRules
  return {
    hiddenFields: hiddenFieldIds,
    filterRules,
    filterLogic,
    groupField: groupFields[0] ?? '',
    sortRules: Array.isArray(sortValues)
      ? sortValues.flatMap((item): SortRule[] => isRecord(item) && typeof item.fieldId === 'string'
        ? [{ fieldId: item.fieldId, direction: item.direction === 'desc' ? 'desc' : 'asc' }]
        : [])
      : [],
    rowColor: colorConfig,
    density: rowHeight,
    pinnedFields: frozenFieldIds,
    filterGroups: readFilterGroups(filters.groups),
    groupFields: groupFields.slice(0, 3),
    fieldOrder,
    fieldWidths,
    summaryByField,
    viewSettings,
  }
}

function remoteField(field: Record<string, unknown>): Field | null {
  const id = stringValue(field.id)
  const name = stringValue(field.name)
  const type = stringValue(field.field_type)
  if (!id || !name || !isAirtableFieldType(type)) return null
  const options = isRecord(field.options) ? field.options : {}
  const width = typeof options.width === 'number' && Number.isFinite(options.width) ? options.width : 160
  return {
    id,
    name,
    type,
    width,
    isPrimary: field.is_primary === true,
    ...(field.default_value !== undefined ? { defaultValue: field.default_value } : {}),
    ...(typeof field.description === 'string' ? { description: field.description } : {}),
    ...(typeof options.formula === 'string' ? { formula: options.formula } : {}),
    options,
  }
}

function registryOptions(field: Field, ariaLabel?: string): FieldEditorOptions {
  return {
    choices: typeof field.options?.choices === 'string'
      ? field.options.choices.split(',').map((choice) => choice.trim()).filter(Boolean)
      : [],
    currency: typeof field.options?.currency === 'string' ? field.options.currency : 'SAR',
    precision: typeof field.options?.precision === 'number' ? field.options.precision : 2,
    includeTime: field.options?.includeTime === true,
    ariaLabel,
  }
}

function remoteRows(snapshot: AirtableSnapshot | null, baseId: string): Record<string, Row[]> {
  if (!snapshot) return {}
  const rows: Record<string, Row[]> = {}
  for (const table of snapshot.tables) {
    if (table.base_id !== baseId || typeof table.id !== 'string' || typeof table.name !== 'string' || table.deleted_at != null) continue
    rows[table.name] = snapshot.records
      .filter((record) => record.table_id === table.id && record.deleted_at == null)
      .map((record) => ({
        ...(isRecord(record.cells) ? record.cells : {}),
        id: stringValue(record.id),
        createdAt: stringValue(record.created_at),
        updatedAt: stringValue(record.updated_at),
        ...(typeof record.autonumber === 'number' ? { autonumber: record.autonumber } : {}),
      }))
  }
  return rows
}

function remoteFields(snapshot: AirtableSnapshot | null, baseId: string, tableName: string): Field[] | null {
  if (!snapshot) return null
  const table = snapshot.tables.find((candidate) => candidate.base_id === baseId && candidate.name === tableName)
  if (!table || typeof table.id !== 'string') return []
  return snapshot.fields
    .filter((field) => field.table_id === table.id)
    .map(remoteField)
    .filter((field): field is Field => field !== null)
}

function safeWebUrl(value: unknown): string | null {
  if (typeof value !== 'string' || !value.trim()) return null
  try {
    const url = new URL(value, typeof window === 'undefined' ? 'https://command-system.invalid' : window.location.origin)
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : null
  } catch {
    return null
  }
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

function matchesFilterRule(rule: FilterRule, row: Row, field: Field | undefined): boolean {
  const rawValue = row[rule.fieldId]
  const value = rawValue === null || rawValue === undefined ? '' : String(rawValue)
  const target = rule.value.toLocaleLowerCase('ar')
  const candidate = value.toLocaleLowerCase('ar')
  if (rule.operator === 'يحتوي') return candidate.includes(target)
  if (rule.operator === 'لا يحتوي') return !candidate.includes(target)
  if (rule.operator === 'يساوي') return candidate === target
  if (rule.operator === 'لا يساوي') return candidate !== target
  if (rule.operator === 'فارغ') return !value
  if (rule.operator === 'غير فارغ') return Boolean(value)
  if (rule.operator === 'اليوم') {
    const date = new Date(value)
    const today = new Date()
    return Number.isFinite(date.getTime()) && date.toDateString() === today.toDateString()
  }
  if (rule.operator === 'آخر 7 أيام') {
    const timestamp = Date.parse(value)
    return Number.isFinite(timestamp) && timestamp >= Date.now() - 7 * 24 * 60 * 60 * 1000
  }
  if (rule.operator === 'هذا الشهر') {
    const date = new Date(value)
    const today = new Date()
    return Number.isFinite(date.getTime()) && date.getFullYear() === today.getFullYear() && date.getMonth() === today.getMonth()
  }
  if (field && ['number', 'currency', 'percent', 'rating', 'autonumber'].includes(field.type)) {
    const number = Number(rawValue)
    const targetNumber = Number(rule.value)
    if (rule.operator === 'أكبر من') return number > targetNumber
    if (rule.operator === 'أكبر من أو يساوي') return number >= targetNumber
    if (rule.operator === 'أصغر من') return number < targetNumber
    if (rule.operator === 'أصغر من أو يساوي') return number <= targetNumber
  }
  if (rule.operator === 'قبل') return value < rule.value
  if (rule.operator === 'بعد') return value > rule.value
  return false
}

function makeGroupedGridItems(
  rows: Row[],
  groupFieldIds: string[],
  collapsed: Set<string>,
  depth = 0,
  parentKey = '',
): GridRenderItem[] {
  const fieldId = groupFieldIds[depth]
  if (!fieldId) return rows.map((row) => ({ kind: 'row', row }))
  const groups = new Map<string, Row[]>()
  for (const row of rows) {
    const value = String(row[fieldId] ?? '') || 'بدون قيمة'
    groups.set(value, [...(groups.get(value) ?? []), row])
  }
  const items: GridRenderItem[] = []
  for (const [value, groupRows] of groups) {
    const key = `${parentKey}${fieldId}:${value}`
    items.push({ kind: 'group', key, fieldId, value, depth, count: groupRows.length })
    if (collapsed.has(key)) continue
    if (depth + 1 < groupFieldIds.length) {
      items.push(...makeGroupedGridItems(groupRows, groupFieldIds, collapsed, depth + 1, `${key}/`))
    } else {
      items.push(...groupRows.map((row) => ({ kind: 'row' as const, row })))
    }
  }
  return items
}

const statusStyles: Record<string, string> = {
  جديد: 'blue', qualified: 'cyan', مؤهل: 'cyan', booked: 'violet', محجوز: 'violet',
  won: 'green', مكتمل: 'green', متأخر: 'amber', active: 'green', نشط: 'green',
}

export function DataGridView({ system, tables, setTables, baseId = 'base-default', snapshot = null, workspaceLoadFailed = false, storeContext, onSnapshotChange }: {
  system: CommandSystem
  tables: string[]
  setTables: Dispatch<SetStateAction<string[]>>
  baseId?: string
  snapshot?: AirtableSnapshot | null
  workspaceLoadFailed?: boolean
  storeContext: AirtableStoreContext
  onSnapshotChange: Dispatch<SetStateAction<AirtableSnapshot | null>>
}) {
  const activeTableStorageKey = `command-system:airtable:active-table:v1:${encodeURIComponent(baseId)}`
  const storedActiveTable = typeof window === 'undefined' ? null : window.localStorage.getItem(activeTableStorageKey)
  const initialTable = storedActiveTable && tables.includes(storedActiveTable) ? storedActiveTable : tables[0] ?? ''
  const viewTypeStorageKey = `command-system:airtable:active-view:v1:${encodeURIComponent(baseId)}:${encodeURIComponent(initialTable)}`
  const storedViewType = typeof window === 'undefined' ? null : window.localStorage.getItem(viewTypeStorageKey)
  const initialViewType = VIEW_TYPES.some(({ id }) => id === storedViewType) ? storedViewType as ViewType : 'grid'
  const [activeTableSelection, setActiveTableSelection] = useState(initialTable)
  const activeTable = tables.includes(activeTableSelection)
    ? activeTableSelection
    : storedActiveTable && tables.includes(storedActiveTable) ? storedActiveTable : tables[0] ?? ''
  const storageKey = `command-system:airtable:grid:v2:${encodeURIComponent(baseId)}:${encodeURIComponent(activeTable)}`
  const fieldStorageKey = `command-system:airtable:fields:v1:${encodeURIComponent(baseId)}:${encodeURIComponent(activeTable)}`
  const [fields, setFields] = useState<Field[]>(() => {
    const storedRemoteFields = remoteFields(snapshot, baseId, initialTable)
    if (storedRemoteFields !== null) return storedRemoteFields
    if (system.previewMode) {
      try {
        const stored = window.localStorage.getItem(fieldStorageKey)
          ?? (baseId === 'base-default' ? window.localStorage.getItem(`command-system:airtable:fields:v1:${encodeURIComponent('العملاء')}`) : null)
        if (stored) {
          const parsed: unknown = JSON.parse(stored)
          if (Array.isArray(parsed) && parsed.every((field) => isRecord(field) && typeof field.id === 'string' && typeof field.name === 'string' && typeof field.type === 'string' && isAirtableFieldType(field.type))) return parsed as Field[]
        }
      } catch {
        // Ignore an incompatible local field snapshot and use the current field schema.
      }
    }
    return []
  })
  const [rowsByTable, setRowsByTable] = useState<Record<string, Row[]>>(() => {
    const savedRemoteRows = remoteRows(snapshot, baseId)
    if (snapshot) return savedRemoteRows
    if (system.previewMode) {
      try {
        const loaded: Record<string, Row[]> = {}
        for (const table of tables) {
          const key = `command-system:airtable:grid:v2:${encodeURIComponent(baseId)}:${encodeURIComponent(table)}`
          const saved = window.localStorage.getItem(key)
          if (saved) {
            const parsed = JSON.parse(saved) as { rowsByTable?: Record<string, Row[]> }
            if (Array.isArray(parsed.rowsByTable?.[table])) loaded[table] = parsed.rowsByTable[table]
          }
        }
        if (Object.keys(loaded).length) {
          for (const [table, tableRows] of Object.entries(loaded)) {
            loaded[table] = tableRows.filter((row) => !/^(?:demo-|company-|task-|booking-|order-)/.test(row.id))
          }
          return { ...Object.fromEntries(tables.map((table) => [table, []])), ...loaded }
        }
      } catch {
        // A malformed or unavailable local snapshot is ignored; the in-memory workspace still starts.
      }
    }
    return Object.fromEntries(tables.map((table) => [table, []]))
  })
  const storedRows = rowsByTable[activeTable] ?? EMPTY_ROWS
  const rows = storedRows
  const activeTableId = snapshot?.tables.find(
    (table) => table.base_id === baseId && table.name === activeTable && table.deleted_at == null,
  )?.id
  const setRows: Dispatch<SetStateAction<Row[]>> = (action) => setRowsByTable((current) => {
    const currentRows = current[activeTable] ?? []
    const nextRows = typeof action === 'function' ? action(currentRows) : action
    return { ...current, [activeTable]: nextRows }
  })
  const [viewsOpen, setViewsOpen] = useState(true)
  const [viewType, setViewType] = useState<ViewType>(initialViewType)
  const [calendarMonthOffset, setCalendarMonthOffset] = useState(0)
  const [calendarMode, setCalendarMode] = useState<'month' | 'week'>('month')
  const [calendarToday] = useState(() => new Date())
  const [todayNow, setTodayNow] = useState(() => new Date())
  const [viewSettings, setViewSettings] = useState<Record<string, string>>({})
  const [trashOpen, setTrashOpen] = useState(false)
  const [draggedKanbanRow, setDraggedKanbanRow] = useState<string | null>(null)
  const [search, setSearch] = useState('')
  const [searchExpanded, setSearchExpanded] = useState(false)
  const [density, setDensity] = useState<'مضغوط' | 'متوسط' | 'واسع' | 'كبير جداً'>('متوسط')
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [selectedCell, setSelectedCell] = useState<{ rowId: string; fieldId: string } | null>(null)
  const [expandedRow, setExpandedRow] = useState<Row | null>(null)
  const [rowContextMenu, setRowContextMenu] = useState<RowContextMenuState>(null)
  const [recordActivityType, setRecordActivityType] = useState<'note' | 'call' | 'comment'>('note')
  const [activitySaving, setActivitySaving] = useState(false)
  const activityInputRef = useRef<HTMLInputElement>(null)
  const focusActivityOnOpenRef = useRef(false)
  const openedRecordHashRef = useRef('')
  const [fieldModal, setFieldModal] = useState(false)
  const [fieldStep, setFieldStep] = useState<'picker' | 'configure'>('picker')
  const [fieldAdvancedOpen, setFieldAdvancedOpen] = useState(false)
  const [fieldSearch, setFieldSearch] = useState('')
  const [newFieldDefaultValue, setNewFieldDefaultValue] = useState('')
  const [editingFieldId, setEditingFieldId] = useState<string | null>(null)
  const [newFieldName, setNewFieldName] = useState('')
  const [newFieldType, setNewFieldType] = useState<FieldType>('single_line_text')
  const [newFormula, setNewFormula] = useState('')
  const [newFieldDescription, setNewFieldDescription] = useState('')
  const [newFieldOptions, setNewFieldOptions] = useState<Record<string, unknown>>({})
  const [fieldError, setFieldError] = useState('')
  const [toolbarMenu, setToolbarMenu] = useState<string | null>(null)
  const setToolbarPopoverOpen = (menu: string, open: boolean) => {
    if (open) {
      window.setTimeout(() => setToolbarMenu(menu), 0)
      return
    }
    setToolbarMenu((current) => current === menu ? null : current)
  }
  const [hiddenFields, setHiddenFields] = useState<Set<string>>(new Set())
  const [tableMenu, setTableMenu] = useState<string | null>(null)
  const [hiddenTables, setHiddenTables] = useState<Set<string>>(() => {
    if (!system.previewMode) return new Set()
    try {
      return new Set(JSON.parse(window.localStorage.getItem(`command-system:airtable:hidden-tables:v1:${encodeURIComponent(baseId)}`) ?? '[]') as string[])
    } catch {
      return new Set()
    }
  })
  const [draggedField, setDraggedField] = useState<string | null>(null)
  const [addMenu, setAddMenu] = useState(false)
  const [importError, setImportError] = useState('')
  const [filterRules, setFilterRules] = useState<FilterRule[]>([])
  const [filterLogic, setFilterLogic] = useState<'و' | 'أو'>('و')
  const [filterGroups, setFilterGroups] = useState<FilterGroup[]>([])
  const [groupField, setGroupField] = useState('')
  const [groupFields, setGroupFields] = useState<string[]>([])
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(new Set())
  const [collapsedHierarchy, setCollapsedHierarchy] = useState<Set<string>>(new Set())
  const [sortRules, setSortRules] = useState<SortRule[]>([])
  const [rowColor, setRowColor] = useState('')
  const [summary, setSummary] = useState<Record<string, string>>({})
  const [pinnedFields, setPinnedFields] = useState<Set<string>>(new Set(['name']))
  const [tableDescription, setTableDescription] = useState('')
  const [tableColor, setTableColor] = useState('#00d4ff')
  const [recordNote, setRecordNote] = useState('')
  const [formValues, setFormValues] = useState<Record<string, unknown>>({})
  const viewStorageKey = `command-system:airtable:views:v1:${encodeURIComponent(baseId)}:${encodeURIComponent(activeTable)}`
  const viewSnapshotsRef = useRef<Partial<Record<ViewType, ViewSnapshot>>>((() => {
    if (!system.previewMode) return {}
    try {
      const saved = window.localStorage.getItem(viewStorageKey)
      const parsed: unknown = saved ? JSON.parse(saved) : null
      if (!isRecord(parsed)) return {}
      return Object.fromEntries(VIEW_TYPES.flatMap(({ id }) => {
        const view = readViewSnapshot(parsed[id], fields)
        return view ? [[id, view]] : []
      })) as Partial<Record<ViewType, ViewSnapshot>>
    } catch {
      return {}
    }
  })())
  const fileRef = useRef<HTMLInputElement>(null)
  const addFieldAnchorRef = useRef<HTMLButtonElement>(null)
  const hydratedViewTableRef = useRef<string | null>(null)
  const skipViewPersistRef = useRef<string | null>(null)
  const lastViewConfigRef = useRef<Map<string, string>>(new Map())
  const searchRef = useRef<HTMLInputElement>(null)
  const gridWrapRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const timer = window.setInterval(() => setTodayNow(new Date()), 60_000)
    return () => window.clearInterval(timer)
  }, [])
  useEffect(() => {
    if (activeTable && tables.includes(activeTable)) {
      window.localStorage.setItem(activeTableStorageKey, activeTable)
    }
  }, [activeTable, activeTableStorageKey, tables])
  useEffect(() => {
    if (activeTable && tables.includes(activeTable)) {
      window.localStorage.setItem(
        `command-system:airtable:active-view:v1:${encodeURIComponent(baseId)}:${encodeURIComponent(activeTable)}`,
        viewType,
      )
    }
  }, [activeTable, baseId, tables, viewType])

  useEffect(() => {
    if (!system.previewMode) return
    try {
      window.localStorage.setItem(storageKey, JSON.stringify({ rowsByTable: { [activeTable]: rowsByTable[activeTable] ?? [] } }))
      window.localStorage.setItem(fieldStorageKey, JSON.stringify(fields))
      window.localStorage.setItem(`command-system:airtable:hidden-tables:v1:${encodeURIComponent(baseId)}`, JSON.stringify(Array.from(hiddenTables)))
    } catch {
      // Storage can be unavailable in private browsing; edits remain in memory.
    }
  }, [activeTable, baseId, fieldStorageKey, fields, hiddenTables, rowsByTable, system.previewMode, storageKey])

  useEffect(() => {
    const refreshRows = (event: Event) => {
      const detail = (event as CustomEvent<{ baseId?: string; table?: string; row?: Row }>).detail
      if (detail?.baseId !== baseId || detail.table !== activeTable) return
      const { row } = detail
      if (row) {
        setRowsByTable((current) => ({
          ...current,
          [activeTable]: [...(current[activeTable] ?? []).filter((existing) => existing.id !== row.id), row],
        }))
        return
      }
      try {
        const stored = window.localStorage.getItem(storageKey)
        const parsed = stored ? JSON.parse(stored) as { rowsByTable?: Record<string, Row[]> } : null
        if (parsed?.rowsByTable?.[activeTable]) setRowsByTable((current) => ({ ...current, [activeTable]: parsed.rowsByTable?.[activeTable] ?? [] }))
      } catch {
        setImportError('تعذّر تحديث الجدول بعد إرسال النموذج.')
      }
    }
    window.addEventListener('airtable:rows-updated', refreshRows)
    return () => window.removeEventListener('airtable:rows-updated', refreshRows)
  }, [activeTable, baseId, storageKey])

  useLayoutEffect(() => {
    const grid = gridWrapRef.current
    if (grid) grid.scrollLeft = grid.scrollWidth
  }, [activeTable])

  useEffect(() => {
    const refreshAfterHistory = async () => {
      const next = await loadAirtableSnapshot(storeContext)
      onSnapshotChange(next)
      setRowsByTable(remoteRows(next, baseId))
      const nextTables = next.tables
        .filter((table) => table.base_id === baseId && table.deleted_at == null)
        .map((table) => stringValue(table.name))
      setTables(nextTables)
      const nextActiveTable = nextTables.includes(activeTable) ? activeTable : nextTables[0] ?? ''
      setActiveTableSelection(nextActiveTable)
      const nextFields = remoteFields(next, baseId, nextActiveTable)
      if (nextFields) setFields(nextFields)
    }
    const runHistoryAction = async (direction: 'undo' | 'redo') => {
      try {
        if (direction === 'undo') await undoAirtableOperation(storeContext, baseId)
        else await redoAirtableOperation(storeContext, baseId)
        await refreshAfterHistory()
      } catch {
        setImportError(direction === 'undo'
          ? 'تعذّر التراجع عن آخر تغيير. حدّث البيانات ثم حاول مجدداً.'
          : 'تعذّرت إعادة التغيير. حدّث البيانات ثم حاول مجدداً.')
      }
    }
    const undoGrid = () => { void runHistoryAction('undo') }
    const redoGrid = () => { void runHistoryAction('redo') }
    const shortcut = (event: globalThis.KeyboardEvent) => {
      const target = event.target
      const editingText = target instanceof HTMLInputElement
        || target instanceof HTMLTextAreaElement
        || target instanceof HTMLSelectElement
        || (target instanceof HTMLElement && target.isContentEditable)
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'f') {
        event.preventDefault()
        setSearchExpanded(true)
        searchRef.current?.focus()
      }
      if (!editingText && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') {
        event.preventDefault()
        if (event.shiftKey) redoGrid()
        else undoGrid()
      }
    }
    window.addEventListener('airtable:undo', undoGrid)
    window.addEventListener('airtable:redo', redoGrid)
    window.addEventListener('keydown', shortcut)
    return () => {
      window.removeEventListener('airtable:undo', undoGrid)
      window.removeEventListener('airtable:redo', redoGrid)
      window.removeEventListener('keydown', shortcut)
    }
  }, [activeTable, baseId, onSnapshotChange, setTables, storeContext])

  useEffect(() => {
    if (searchExpanded) searchRef.current?.focus()
  }, [searchExpanded])

  useEffect(() => {
    if (!expandedRow || !focusActivityOnOpenRef.current) return
    focusActivityOnOpenRef.current = false
    window.requestAnimationFrame(() => activityInputRef.current?.focus())
  }, [expandedRow])

  useEffect(() => {
    let frame = 0
    const openLinkedRow = () => {
      const hash = window.location.hash
      if (!hash || hash === openedRecordHashRef.current) return
      const match = hash.match(/^#record=([0-9a-f-]+)$/i)
      const linkedRow = match ? rows.find((row) => row.id === match[1]) : undefined
      if (!linkedRow) return
      frame = window.requestAnimationFrame(() => {
        openedRecordHashRef.current = hash
        setExpandedRow(linkedRow)
      })
    }
    openLinkedRow()
    window.addEventListener('hashchange', openLinkedRow)
    return () => {
      window.removeEventListener('hashchange', openLinkedRow)
      if (frame) window.cancelAnimationFrame(frame)
    }
  }, [rows])

  const commit = (updater: (current: Row[]) => Row[]) => {
    setRows(updater)
  }
  const openRowContextMenu = (row: Row, x: number, y: number) => {
    setRowContextMenu({ row, x, y })
  }
  const primaryFieldId = fields.find((field) => field.isPrimary)?.id ?? fields[0]?.id
  const visibleFields = fields.filter((field) => field.id === primaryFieldId || !hiddenFields.has(field.id))
  const pinnedOffset = (fieldId: string) => {
    const index = visibleFields.findIndex((field) => field.id === fieldId)
    return 64 + visibleFields.slice(0, index).filter((field) => field.id === primaryFieldId || pinnedFields.has(field.id))
      .reduce((total, field) => total + field.width, 0)
  }
  const visibleRows = useMemo(() => {
    let next = rows.filter((row) => !search || Object.values(row).some((value) =>
      String(value).toLocaleLowerCase('ar').includes(search.toLocaleLowerCase('ar'))))
    const activeRules = filterRules.filter((rule) => rule.value || ['فارغ', 'غير فارغ', 'اليوم', 'آخر 7 أيام', 'هذا الشهر'].includes(rule.operator))
    const matchesGroup = (group: FilterGroup, row: Row): boolean => {
      const matches = [
        ...group.rules.map((rule) => matchesFilterRule(rule, row, fields.find((field) => field.id === rule.fieldId))),
        ...group.groups.map((nested) => matchesGroup(nested, row)),
      ]
      if (!matches.length) return true
      return group.logic === 'و' ? matches.every(Boolean) : matches.some(Boolean)
    }
    if (activeRules.length || filterGroups.length) next = next.filter((row) => {
      const matches = [
        ...activeRules.map((rule) => matchesFilterRule(rule, row, fields.find((field) => field.id === rule.fieldId))),
        ...filterGroups.map((group) => matchesGroup(group, row)),
      ]
      return filterLogic === 'و' ? matches.every(Boolean) : matches.some(Boolean)
    })
    if (sortRules.length) next = [...next].sort((left, right) => {
      for (const rule of sortRules) {
        const field = fields.find((item) => item.id === rule.fieldId)
        const compare = field
          ? fieldRegistry[field.type].sort(left[rule.fieldId], right[rule.fieldId])
          : String(left[rule.fieldId] ?? '').localeCompare(String(right[rule.fieldId] ?? ''), 'ar', { numeric: true })
        if (compare !== 0) return rule.direction === 'asc' ? compare : -compare
      }
      return 0
    })
    return next
  }, [fields, rows, search, filterGroups, filterRules, filterLogic, sortRules])
  const groupedRows = useMemo(() => makeGroupedGridItems(
    visibleRows,
    (groupFields.length ? groupFields : groupField ? [groupField] : []).slice(0, 3),
    collapsedGroups,
  ), [visibleRows, groupFields, groupField, collapsedGroups])
  const countActiveGroups = (groups: FilterGroup[]): number => groups.reduce((count, group) =>
    count + group.rules.filter((rule) => rule.value || ['فارغ', 'غير فارغ', 'اليوم', 'آخر 7 أيام', 'هذا الشهر'].includes(rule.operator)).length
    + countActiveGroups(group.groups), 0)
  const activeFilterCount = filterRules.filter((rule) =>
    rule.value || ['فارغ', 'غير فارغ', 'اليوم', 'آخر 7 أيام', 'هذا الشهر'].includes(rule.operator)).length
    + countActiveGroups(filterGroups)

  const updateRow = (rowId: string, fieldId: string, value: unknown) => {
    const field = fields.find((item) => item.id === fieldId)
    if (field) {
      const validation = fieldRegistry[field.type].validate(value, registryOptions(field))
      if (!validation.valid) {
        setImportError(validation.message ?? 'القيمة غير صالحة لهذا الحقل.')
        return
      }
    }
    const previousValue = rows.find((row) => row.id === rowId)?.[fieldId]
    setImportError('')
    commit((current) => current.map((row) => row.id === rowId ? { ...row, [fieldId]: value, updatedAt: new Date().toISOString() } : row))
    if (activeTableId) {
      void executeAirtableOperation(storeContext, 'patch_at_record_cells', {
        p_record_id: rowId,
        p_patch: { [fieldId]: value },
      }, baseId).catch(() => {
        setRows((current) => current.map((row) => row.id === rowId && Object.is(row[fieldId], value)
          ? { ...row, [fieldId]: previousValue }
          : row))
        setExpandedRow((current) => current?.id === rowId && Object.is(current[fieldId], value)
          ? { ...current, [fieldId]: previousValue }
          : current)
        onSnapshotChange((current) => current ? {
          ...current,
          records: current.records.map((record) => record.id === rowId && isRecord(record.cells) && Object.is(record.cells[fieldId], value)
            ? { ...record, cells: { ...record.cells, [fieldId]: previousValue } }
            : record),
        } : current)
        setImportError('تعذّر حفظ تعديل الخلية. لم يُحفظ التغيير؛ حاول مرة أخرى.')
      })
      onSnapshotChange((current) => current ? {
        ...current,
        records: current.records.map((record) => record.id === rowId
          ? { ...record, cells: { ...(isRecord(record.cells) ? record.cells : {}), [fieldId]: value }, updated_at: new Date().toISOString() }
          : record),
      } : current)
    }
  }
  const refreshSnapshot = async () => {
    const next = await loadAirtableSnapshot(storeContext)
    onSnapshotChange(next)
    setRowsByTable(remoteRows(next, baseId))
    const nextTables = next.tables
      .filter((table) => table.base_id === baseId && table.deleted_at == null)
      .map((table) => stringValue(table.name))
    setTables(nextTables)
    const nextActiveTable = nextTables.includes(activeTable) ? activeTable : nextTables[0] ?? ''
    setActiveTableSelection(nextActiveTable)
    const nextFields = remoteFields(next, baseId, nextActiveTable)
    if (nextFields) setFields(nextFields)
  }
  const updateLinkedRecords = async (rowId: string, field: Field, linkedRecordIds: string[]) => {
    try {
      await executeAirtableOperation(storeContext, 'set_at_record_links', {
        p_record_id: rowId,
        p_field_id: field.id,
        p_linked_record_ids: linkedRecordIds,
      }, baseId)
      setExpandedRow((current) => current?.id === rowId
        ? { ...current, [field.id]: field.options?.allowMany === false || field.options?.cardinality === 'one'
          ? linkedRecordIds[0] ?? null : linkedRecordIds }
        : current)
      await refreshSnapshot()
      setImportError('')
    } catch {
      setImportError('تعذّر تحديث السجلات المرتبطة. تحقّق من الاتصال والحقول المحددة.')
    }
  }
  const createLinkedRecord = async (tableId: string): Promise<{ id: string; label: string } | null> => {
    try {
      const recordId = await executeAirtableOperation(storeContext, 'create_at_record', {
        p_table_id: tableId,
        p_cells: {},
        p_position: 'a0',
      }, baseId)
      await refreshSnapshot()
      return { id: recordId, label: 'سجل جديد' }
    } catch {
      setImportError('تعذّر إنشاء السجل المرتبط.')
      return null
    }
  }
  const deleteField = async (field: Field) => {
    if (field.id === primaryFieldId) {
      setFieldError('لا يمكن حذف الحقل الأساسي.')
      return
    }
    const graph = buildDependencyGraph(fields)
    const dependents = dependentFieldIds(graph, [field.id])
    const dependentNames = fields.filter((item) => dependents.has(item.id)).map((item) => item.name)
    const viewNames = (snapshot?.views ?? [])
      .filter((view) => view.table_id === activeTableId && containsFieldReference(view.config, field.id))
      .map((view) => stringValue(view.name, 'عرض محفوظ'))
    const affected = [...dependentNames, ...viewNames]
    const confirmation = affected.length
      ? `يعتمد على هذا الحقل: ${[...new Set(affected)].join('، ')}. قد تتوقف هذه العناصر. هل تريد حذف الحقل؟`
      : `حذف الحقل «${field.name}»؟ تبقى بيانات الصفوف محفوظة لكن لن يظهر هذا الحقل.`
    if (!window.confirm(confirmation)) return
    try {
      await executeAirtableOperation(storeContext, 'delete_at_field', { p_field_id: field.id }, baseId)
      setFields((current) => current.filter((item) => item.id !== field.id))
      onSnapshotChange((current) => current ? {
        ...current,
        fields: current.fields.filter((item) => item.id !== field.id),
      } : current)
      setToolbarMenu(null)
    } catch {
      setFieldError('تعذّر حذف الحقل. تحقّق من الاتصال ثم أعد المحاولة.')
    }
  }
  const allocateAutoNumber = (fieldId: string) => {
    const counterKey = `command-system:airtable:autonumber:v1:${encodeURIComponent(baseId)}:${encodeURIComponent(activeTable)}:${encodeURIComponent(fieldId)}`
    let lastValue = 0
    try {
      lastValue = Number(window.localStorage.getItem(counterKey)) || 0
    } catch {
      lastValue = 0
    }
    const next = Math.max(lastValue, nextAutoNumber(rows, fieldId) - 1) + 1
    try {
      window.localStorage.setItem(counterKey, String(next))
    } catch {
      // The in-memory records still retain their assigned number.
    }
    return next
  }
  const addRow = async (date = '') => {
    const now = new Date().toISOString()
    const numbers = storeContext.offline
      ? Object.fromEntries(fields.filter((field) => field.type === 'autonumber').map((field) => [field.id, allocateAutoNumber(field.id)]))
      : {}
    const automatic = Object.fromEntries(fields.filter((field) => ['created_time', 'last_modified_time'].includes(field.type)).map((field) => [field.id, now]))
    const defaults = Object.fromEntries(fields
      .filter((field) => field.defaultValue !== undefined && !COMPUTED_FIELD_TYPES.has(field.type))
      .map((field) => [field.id, field.defaultValue]))
    const dateFieldId = viewSettings.dateFieldId
      ? viewSettings.dateFieldId
      : fields.find((field) => field.type === 'date_time')?.id
    const cells = { ...defaults, ...numbers, ...automatic, ...(date && dateFieldId ? { [dateFieldId]: date } : {}) }
    try {
      const recordId = activeTableId
        ? await executeAirtableOperation(storeContext, 'create_at_record', {
          p_table_id: activeTableId,
          p_cells: cells,
          p_position: rebalanceFractionalIndexes(rows.length + 1).at(-1),
        })
        : crypto.randomUUID()
      const newRow = { id: recordId, createdAt: now, updatedAt: now, ...cells }
      commit((current) => [...current, newRow])
      onSnapshotChange((current) => current && activeTableId ? {
        ...current,
        records: [...current.records, {
          id: recordId, organization_id: storeContext.organizationId ?? 'offline', table_id: activeTableId,
          cells, position: rebalanceFractionalIndexes(rows.length + 1).at(-1) ?? 'a0',
          autonumber: rows.length + 1, created_at: now, updated_at: now, deleted_at: null,
        }],
      } : current)
    } catch {
      setImportError('تعذّر إضافة السجل. تحقّق من الاتصال ثم أعد المحاولة.')
    }
  }
  const createRowAt = async (index: number, sourceRow?: Row) => {
    if (!activeTableId) {
      setImportError('تعذّر تحديد الجدول الحالي لإضافة السجل.')
      return
    }
    const positionFor = (row: Row | undefined) => {
      if (!row) return null
      const position = snapshot?.records.find((record) => record.id === row.id)?.position
      return typeof position === 'string' ? position : null
    }
    let position: string
    try {
      position = fractionalIndexBetween(positionFor(rows[index - 1]), positionFor(rows[index]))
    } catch {
      setImportError('تعذّر تحديد موضع السجل. حدّث الجدول ثم أعد المحاولة.')
      return
    }
    const now = new Date().toISOString()
    const cells = sourceRow
      ? Object.fromEntries(fields
        .filter((field) => !COMPUTED_FIELD_TYPES.has(field.type) && sourceRow[field.id] !== undefined)
        .map((field) => [field.id, sourceRow[field.id]]))
      : {
        ...Object.fromEntries(fields
          .filter((field) => field.defaultValue !== undefined && !COMPUTED_FIELD_TYPES.has(field.type))
          .map((field) => [field.id, field.defaultValue])),
        ...Object.fromEntries(fields
          .filter((field) => storeContext.offline && field.type === 'autonumber')
          .map((field) => [field.id, allocateAutoNumber(field.id)])),
        ...Object.fromEntries(fields
          .filter((field) => ['created_time', 'last_modified_time'].includes(field.type))
          .map((field) => [field.id, now])),
      }
    try {
      const recordId = await executeAirtableOperation(storeContext, 'create_at_record', {
        p_table_id: activeTableId,
        p_cells: cells,
        p_position: position,
      }, baseId)
      const newRow = { id: recordId, createdAt: now, updatedAt: now, ...cells }
      commit((current) => {
        const next = [...current]
        next.splice(index, 0, newRow)
        return next
      })
      onSnapshotChange((current) => current ? {
        ...current,
        records: [...current.records, {
          id: recordId,
          organization_id: storeContext.organizationId ?? 'offline',
          table_id: activeTableId,
          cells,
          position,
          autonumber: rows.length + 1,
          created_at: now,
          updated_at: now,
          deleted_at: null,
        }],
      } : current)
      setImportError('')
    } catch {
      setImportError('تعذّر إضافة السجل. تحقّق من الاتصال ثم أعد المحاولة.')
    }
  }
  const deleteContextRow = async (row: Row) => {
    if (!window.confirm('حذف هذا السجل؟ يمكن استعادته من سلة المحذوفات.')) return
    try {
      await executeAirtableOperation(storeContext, 'delete_at_record', { p_record_id: row.id }, baseId)
      commit((current) => current.filter((item) => item.id !== row.id))
      const deletedAt = new Date().toISOString()
      onSnapshotChange((current) => current ? {
        ...current,
        records: current.records.map((record) => record.id === row.id
          ? { ...record, deleted_at: deletedAt, updated_at: deletedAt }
          : record),
      } : current)
      setImportError('')
    } catch {
      setImportError('تعذّر حذف السجل. تحقّق من صلاحياتك والاتصال ثم أعد المحاولة.')
    }
  }
  const addRecordActivity = async () => {
    const body = recordNote.trim()
    if (!expandedRow || !body || activitySaving) return
    setActivitySaving(true)
    let saved = false
    try {
      if (recordActivityType === 'comment') {
        await executeAirtableOperation(storeContext, 'create_at_record_comment', {
          p_base_id: baseId,
          p_record_id: expandedRow.id,
          p_body: body,
        }, baseId)
      } else {
        await executeAirtableOperation(storeContext, 'create_at_record_activity', {
          p_base_id: baseId,
          p_record_id: expandedRow.id,
          p_activity_type: recordActivityType,
          p_body: body,
        }, baseId)
      }
      saved = true
      const next = await loadAirtableSnapshot(storeContext)
      onSnapshotChange(() => next)
      setRowsByTable(remoteRows(next, baseId))
      setRecordNote('')
      setImportError('')
    } catch {
      setImportError(saved
        ? 'تم حفظ النشاط، لكن تعذّر تحديث العرض. أعد تحميل الصفحة للتحقق منه.'
        : 'تعذّر حفظ النشاط. لم يظهر في السجل حتى تأكيد الحفظ.')
    } finally {
      setActivitySaving(false)
    }
  }
  const addRecordFromForm = () => {
    const now = new Date().toISOString()
    const id = crypto.randomUUID()
    const numbers = storeContext.offline
      ? Object.fromEntries(fields.filter((field) => field.type === 'autonumber').map((field) => [field.id, allocateAutoNumber(field.id)]))
      : {}
    const automatic = Object.fromEntries(fields.filter((field) => ['created_time', 'last_modified_time'].includes(field.type)).map((field) => [field.id, now]))
    const defaults = Object.fromEntries(fields.filter((field) => field.defaultValue !== undefined).map((field) => [field.id, field.defaultValue]))
    commit((current) => [...current, {
      ...defaults,
      ...formValues,
      id,
      createdAt: now,
      updatedAt: now,
      ...numbers,
      ...automatic,
    }])
  }
  const openNewFieldEditor = () => {
    setEditingFieldId(null)
    setFieldStep('picker')
    setFieldAdvancedOpen(false)
    setNewFieldName('')
    setNewFieldType('single_line_text')
    setNewFormula('')
    setNewFieldDescription('')
    setNewFieldOptions({})
    setNewFieldDefaultValue('')
    setFieldSearch('')
    setFieldError('')
    setFieldModal(true)
  }
  const openFieldEditor = (field: Field) => {
    setEditingFieldId(field.id)
    setFieldStep('configure')
    setFieldAdvancedOpen(false)
    setNewFieldName(field.name)
    setNewFieldType(field.type)
    const formulaAst = readFormulaAst(field.options?.formulaAst)
    setNewFormula(formulaAst
      ? formatAirtableFormula(formulaAst, fields.map(({ id, name }) => ({ id, name })))
      : field.formula ?? '')
    setNewFieldDescription(field.description ?? '')
    setNewFieldOptions(field.options ?? {})
    setNewFieldDefaultValue(field.defaultValue === null || field.defaultValue === undefined ? '' : String(field.defaultValue))
    setFieldSearch('')
    setFieldError('')
    setFieldModal(true)
  }
  const searchedFieldGroups = FIELD_TYPE_GROUPS.map((group) => ({
    ...group,
    types: group.types.flatMap((type) => {
      const definition = AIRTABLE_FIELD_TYPES.find((item) => item.id === type)
      if (!definition) return []
      const label = FIELD_TYPE_LABELS[type] ?? definition.label
      const query = `${group.label} ${type} ${definition.label} ${label}`.toLocaleLowerCase('ar')
      return query.includes(fieldSearch.trim().toLocaleLowerCase('ar'))
        ? [{ ...definition, label }]
        : []
    }),
  })).filter((group) => group.types.length > 0)
  const currentEditingField = fields.find((field) => field.id === editingFieldId)
  const conversionPreview = currentEditingField && currentEditingField.type !== newFieldType
    ? rows.reduce((result, row) => {
      const original = row[currentEditingField.id]
      if (original === null || original === undefined || original === '') return result
      const conversion = fieldRegistry[currentEditingField.type].convert(original, newFieldType, registryOptions({
        id: currentEditingField.id,
        name: currentEditingField.name,
        type: newFieldType,
        width: currentEditingField.width,
        options: newFieldOptions,
      }))
      const valid = fieldRegistry[newFieldType].validate(conversion.value, registryOptions({
        id: currentEditingField.id,
        name: currentEditingField.name,
        type: newFieldType,
        width: currentEditingField.width,
        options: newFieldOptions,
      })).valid
      return { total: result.total + 1, lossy: result.lossy + (conversion.dataLoss || !valid ? 1 : 0) }
    }, { total: 0, lossy: 0 })
    : null
  const addField = async () => {
    const name = newFieldName.trim()
    if (!name) return
    const id = crypto.randomUUID()
    const choices = String(newFieldOptions.choices ?? '').split(',').map((choice) => choice.trim()).filter(Boolean)
    const behaviorOptions = {
      choices,
      currency: String(newFieldOptions.currency ?? 'SAR'),
      precision: Number(newFieldOptions.precision ?? 2),
    }
    const optionsToSave = { ...newFieldOptions }
    if (newFieldType === 'linked_record') {
      optionsToSave.linkedTableId = typeof newFieldOptions.linkedTableId === 'string'
        ? newFieldOptions.linkedTableId
        : typeof activeTableId === 'string' ? activeTableId : ''
      optionsToSave.allowMany = newFieldOptions.cardinality !== 'one'
    }
    const defaultValue = newFieldDefaultValue.trim()
      ? fieldRegistry[newFieldType].parse(newFieldDefaultValue, behaviorOptions)
      : null
    const defaultValidation = fieldRegistry[newFieldType].validate(defaultValue, behaviorOptions)
    if (!defaultValidation.valid) {
      setFieldError(defaultValidation.message ?? 'القيمة الافتراضية غير صالحة.')
      return
    }
    let formulaAst: ReturnType<typeof parseAirtableFormula> | undefined
    if (newFieldType === 'formula') {
      try {
        formulaAst = parseAirtableFormula(newFormula, fields.map(({ id: fieldId, name: fieldName }) => ({ id: fieldId, name: fieldName })))
        const candidateId = editingFieldId ?? id
        const candidate: Field = {
          id: candidateId,
          name: editingFieldId ? fields.find((field) => field.id === editingFieldId)?.name ?? name : name,
          type: 'formula',
          width: 150,
          options: { ...optionsToSave, formulaAst },
        }
        const graph = buildDependencyGraph([
          ...fields.filter((field) => field.id !== candidateId),
          candidate,
        ])
        const cycle = findDependencyCycle(graph)
        if (cycle) {
          setFieldError(`توجد حلقة اعتماد بين الحقول: ${cycle.map((fieldId) => fields.find((field) => field.id === fieldId)?.name ?? name).join(' ← ')}`)
          return
        }
      } catch (error) {
        setFieldError(formulaErrorMessage(error))
        return
      }
    }
    const editingPrimary = editingFieldId === primaryFieldId
    if ((fields.length === 0 || editingPrimary) && !PRIMARY_FIELD_TYPES.has(newFieldType)) {
      setFieldError('يجب أن يكون الحقل الأول من الأنواع الأساسية المسموح بها.')
      return
    }
    if (['lookup', 'count', 'rollup'].includes(newFieldType) && !newFieldOptions.linkedFieldId) {
      setFieldError('اختر أولاً حقل ربط من نوع «ربط سجل».')
      return
    }
    if (newFieldType === 'linked_record' && !optionsToSave.linkedTableId) {
      setFieldError('اختر الجدول المرتبط قبل إنشاء الحقل.')
      return
    }
    if (editingFieldId) {
      const currentField = fields.find((field) => field.id === editingFieldId)
      const batchId = crypto.randomUUID()
      const convertedCells: Array<{ recordId: string; value: unknown; lossy: boolean }> = []
      if (currentField && currentField.type !== newFieldType) {
        for (const row of rows) {
          const originalValue = row[currentField.id]
          if (originalValue === null || originalValue === undefined || originalValue === '') continue
          const conversion = fieldRegistry[currentField.type].convert(originalValue, newFieldType, behaviorOptions)
          const convertedValid = fieldRegistry[newFieldType].validate(conversion.value, behaviorOptions).valid
          const convertedValue = convertedValid
            ? conversion.value
            : null
          convertedCells.push({ recordId: row.id, value: convertedValue, lossy: conversion.dataLoss || !convertedValid })
        }
        const lostValues = convertedCells.filter(({ lossy }) => lossy).length
        if (lostValues > 0 && !window.confirm(`قد يفقد ${lostValues} من القيم بيانات عند التحويل. هل تريد المتابعة؟`)) return
      }
      try {
        await executeAirtableOperation(storeContext, 'update_at_field', {
          p_field_id: editingFieldId,
          p_name: name,
          p_description: newFieldDescription.trim() || null,
          p_field_type: newFieldType,
          p_options: { ...optionsToSave, width: currentField?.width ?? 150, ...(newFormula ? { formula: newFormula, formulaAst } : {}) },
          p_default_value: defaultValue,
          p_is_primary: primaryFieldId === editingFieldId,
          p_position: rebalanceFractionalIndexes(fields.length + 1)[fields.findIndex((field) => field.id === editingFieldId)] ?? 'a0',
          p_batch_id: batchId,
        }, baseId)
        for (const { recordId, value } of convertedCells) {
          await executeAirtableOperation(storeContext, 'patch_at_record_cells', {
            p_record_id: recordId,
            p_patch: { [editingFieldId]: value },
            p_batch_id: batchId,
          }, baseId)
        }
        if (convertedCells.length) {
          setRows((current) => current.map((row) => {
            const converted = convertedCells.find((item) => item.recordId === row.id)
            return converted ? { ...row, [editingFieldId]: converted.value } : row
          }))
          onSnapshotChange((current) => current ? {
            ...current,
            records: current.records.map((record) => {
              const converted = convertedCells.find((item) => item.recordId === record.id)
              const cells = isRecord(record.cells) ? record.cells : {}
              return converted ? { ...record, cells: { ...cells, [editingFieldId]: converted.value } } : record
            }),
          } : current)
        }
        setFields((current) => current.map((field) => field.id === editingFieldId ? {
          ...field,
          name,
          type: newFieldType,
          ...(newFormula ? { formula: newFormula } : { formula: undefined }),
          ...(newFieldDescription.trim() ? { description: newFieldDescription.trim() } : { description: undefined }),
          options: { ...optionsToSave, ...(newFormula ? { formula: newFormula, formulaAst } : {}) },
          defaultValue,
        } : field))
        onSnapshotChange((current) => current ? {
          ...current,
          fields: current.fields.map((field) => field.id === editingFieldId ? {
            ...field, name, description: newFieldDescription.trim() || null, field_type: newFieldType,
            options: { ...optionsToSave, width: currentField?.width ?? 150, ...(newFormula ? { formula: newFormula, formulaAst } : {}) },
            default_value: defaultValue,
          } : field),
        } : current)
        setEditingFieldId(null)
        setFieldModal(false)
        setFieldError('')
      } catch {
        setFieldError('تعذّر حفظ الحقل. تحقّق من الاتصال ثم أعد المحاولة.')
      }
      return
    }
    const position = rebalanceFractionalIndexes(fields.length + 1).at(-1) ?? 'a0'
    const batchId = newFieldType === 'linked_record' && Boolean(newFieldOptions.mirror) ? crypto.randomUUID() : undefined
    let fieldId: string = id
    let inverseField: Field | null = null
    try {
      if (activeTableId) {
        fieldId = await executeAirtableOperation(storeContext, 'create_at_field', {
          p_table_id: activeTableId,
          p_name: name,
          p_field_type: newFieldType,
          p_options: { ...optionsToSave, width: 150, ...(newFormula ? { formula: newFormula, formulaAst } : {}) },
          p_default_value: defaultValue,
          p_is_primary: primaryFieldId === undefined,
          p_position: position,
          p_description: newFieldDescription.trim() || null,
          ...(batchId ? { p_batch_id: batchId } : {}),
        }, baseId)
        const targetTableId = stringValue(optionsToSave.linkedTableId)
        if (batchId && targetTableId) {
          const inverseFieldId = await executeAirtableOperation(storeContext, 'create_at_field', {
            p_table_id: targetTableId,
            p_name: `${activeTable} المرتبط`,
            p_field_type: 'linked_record',
            p_options: { linkedTableId: activeTableId, inverseFieldId: fieldId, allowMany: true, width: 150 },
            p_default_value: null,
            p_is_primary: false,
            p_position: 'a0',
            p_description: null,
            p_batch_id: batchId,
          }, baseId)
          const linkedOptions = { ...optionsToSave, inverseFieldId, width: 150 }
          await executeAirtableOperation(storeContext, 'update_at_field', {
            p_field_id: fieldId,
            p_name: name,
            p_description: newFieldDescription.trim() || null,
            p_field_type: 'linked_record',
            p_options: linkedOptions,
            p_default_value: null,
            p_is_primary: false,
            p_position: position,
            p_batch_id: batchId,
          }, baseId)
          optionsToSave.inverseFieldId = inverseFieldId
          inverseField = {
            id: inverseFieldId,
            name: `${activeTable} المرتبط`,
            type: 'linked_record',
            width: 150,
            options: { linkedTableId: activeTableId, inverseFieldId: fieldId, allowMany: true },
          }
        }
      }
    } catch (error) {
      const reason = error instanceof Error && /^[A-Z0-9_:-]{1,80}$/.test(error.message)
        ? ` (${error.message})`
        : ''
      setFieldError(`تعذّر إنشاء الحقل. تحقّق من الاتصال ثم أعد المحاولة.${reason}`)
      return
    }
    const addedField: Field = {
      id: fieldId, name, type: newFieldType, width: 150,
      isPrimary: primaryFieldId === undefined,
      ...(newFormula ? { formula: newFormula } : {}),
      ...(newFieldDescription.trim() ? { description: newFieldDescription.trim() } : {}),
      ...(Object.keys(optionsToSave).length || formulaAst ? { options: { ...optionsToSave, ...(newFormula ? { formula: newFormula, formulaAst } : {}) } } : {}),
      ...(defaultValue !== null ? { defaultValue } : {}),
    }
    setFields((current) => [...current, addedField, ...(inverseField ? [inverseField] : [])])
    onSnapshotChange((current) => current && activeTableId ? {
      ...current,
      fields: [...current.fields, {
        id: fieldId, organization_id: storeContext.organizationId ?? 'offline', table_id: activeTableId,
        name, field_type: newFieldType, description: newFieldDescription.trim() || null,
        options: { ...optionsToSave, width: 150, ...(newFormula ? { formula: newFormula, formulaAst } : {}) },
        default_value: defaultValue, is_primary: primaryFieldId === undefined, position, created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      }, ...(inverseField ? [{
        id: inverseField.id,
        organization_id: storeContext.organizationId ?? 'offline',
        table_id: stringValue(optionsToSave.linkedTableId),
        name: inverseField.name,
        field_type: 'linked_record',
        description: null,
        options: inverseField.options ?? {},
        default_value: null,
        is_primary: false,
        position: 'a0',
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      }] : [])],
    } : current)
    if (newFieldType === 'autonumber') {
      try {
        window.localStorage.setItem(`command-system:airtable:autonumber:v1:${encodeURIComponent(baseId)}:${encodeURIComponent(activeTable)}:${encodeURIComponent(id)}`, String(rows.length))
      } catch {
        setImportError('تعذّر حفظ عدّاد الترقيم التلقائي.')
      }
    }
    setNewFieldName('')
    setNewFormula('')
    setNewFieldDescription('')
    setNewFieldOptions({})
    setNewFieldDefaultValue('')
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
        commit((current) => [...current, ...imported.filter(isRecord).map((item) => ({
          ...Object.fromEntries(fields.map((field) => [field.id, item[field.id] ?? item[field.name] ?? null])),
          id: crypto.randomUUID(),
        }))])
        return
      }
      if (filename.endsWith('.xlsx')) {
        const { Workbook } = await import('exceljs')
        const workbook = new Workbook()
        await workbook.xlsx.load(await file.arrayBuffer())
        const worksheet = workbook.worksheets[0]
        if (!worksheet) throw new Error('XLSX_SHEET_REQUIRED')
        const matrix = worksheet.getSheetValues().slice(1).filter(Array.isArray) as unknown[][]
        const headers = (matrix[0] ?? []).slice(1).map((value) => String(value ?? '').trim()).filter(Boolean)
        const parsedRows = matrix.slice(1).map((row) => Object.fromEntries(headers.map((header, index) => [header, row[index + 1] ?? ''])))
        commit((current) => [...current, ...parsedRows.map((item) => ({
          ...Object.fromEntries(fields.map((field) => [field.id, item[field.name] ?? null])),
          id: crypto.randomUUID(),
        }))])
        return
      }
      if (filename.endsWith('.csv') || filename.endsWith('.tsv') || filename.endsWith('.txt')) {
        const csv = await file.text()
        const parsed = parseCsvText(filename.endsWith('.tsv') ? csv.replace(/\t/g, ',') : csv)
        const previewTypes = Object.fromEntries(parsed.headers.map((header) => [
          header,
          detectFieldType(parsed.rows.map((row) => row[header])),
        ]))
        const detected = Object.entries(previewTypes).map(([name, type]) => `${name}:${type}`).join('، ')
        if (!fields.length) setImportError(`تم اكتشاف الأعمدة — ${detected}`)
        commit((current) => [...current, ...parsed.rows.map((item) => ({
          ...Object.fromEntries(fields.map((field) => [field.id, item[field.name] ?? null])),
          id: crypto.randomUUID(),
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
      if (!fields.length) throw new Error('TABLE_FIELDS_REQUIRED')
      commit((current) => [...current, ...extracted.items.map((item) => ({
        ...Object.fromEntries(fields.map((field) => [
          field.id,
          field.name === 'الاسم' || field.name.toLowerCase() === 'name' ? item.name
            : field.name === 'القيمة' || field.name.toLowerCase() === 'price' ? item.price
              : field.name === 'التصنيف' || field.name.toLowerCase() === 'category' ? item.category
                : null,
        ])),
        id: crypto.randomUUID(),
      }))])
    } catch {
      setImportError('تعذّر استيراد الملف. تحقق من تنسيقه وحاول مرة أخرى.')
    } finally {
      event.target.value = ''
    }
  }
  const addTable = async () => {
    const number = tables.length + 1
    const name = `جدول ${number}`
    const position = rebalanceFractionalIndexes(tables.length + 1).at(-1) ?? 'a0'
    try {
      const newId = await executeAirtableOperation(storeContext, 'create_at_table', {
        p_base_id: baseId,
        p_name: name,
        p_position: position,
      }, baseId)
      const nextSnapshot = await loadAirtableSnapshot(storeContext)
      if (!nextSnapshot.tables.some((table) => table.id === newId && table.base_id === baseId)) {
        throw new Error('CREATED_TABLE_NOT_FOUND')
      }
      const initialFields = remoteFields(nextSnapshot, baseId, name) ?? []
      if (!initialFields.some((field) => field.isPrimary)) throw new Error('PRIMARY_FIELD_MISSING')
      setTables((current) => [...current, name])
      setRowsByTable((current) => ({ ...current, [name]: [] }))
      setFields(initialFields)
      setActiveTableSelection(name)
      setHiddenFields(new Set())
      viewSnapshotsRef.current = {}
      onSnapshotChange(nextSnapshot)
    } catch {
      setImportError('تعذّر إنشاء الجدول. تحقّق من الاتصال ثم أعد المحاولة.')
    }
  }
  const selectTable = (table: string) => {
    setActiveTableSelection(table)
    const fieldsFromStore = remoteFields(snapshot, baseId, table)
    if (fieldsFromStore !== null) {
      setFields(fieldsFromStore)
      viewSnapshotsRef.current = {}
    } else if (system.previewMode) {
      try {
        const storedFields = window.localStorage.getItem(`command-system:airtable:fields:v1:${encodeURIComponent(baseId)}:${encodeURIComponent(table)}`)
        const parsed: unknown = storedFields ? JSON.parse(storedFields) : null
        setFields(Array.isArray(parsed) && parsed.every((field) => isRecord(field) && typeof field.id === 'string' && typeof field.name === 'string' && typeof field.type === 'string' && isAirtableFieldType(field.type)) ? parsed as Field[] : [])
        const storedViews = window.localStorage.getItem(`command-system:airtable:views:v1:${encodeURIComponent(baseId)}:${encodeURIComponent(table)}`)
        const parsedViews: unknown = storedViews ? JSON.parse(storedViews) : null
        viewSnapshotsRef.current = isRecord(parsedViews) ? Object.fromEntries(VIEW_TYPES.flatMap(({ id }) => {
          const view = readViewSnapshot(parsedViews[id], fields)
          return view ? [[id, view]] : []
        })) as Partial<Record<ViewType, ViewSnapshot>> : {}
      } catch {
        setFields([])
        viewSnapshotsRef.current = {}
      }
    }
    setViewType('grid')
    setHiddenFields(new Set())
    setFilterRules([])
    setFilterLogic('و')
    setFilterGroups([])
    setGroupField('')
    setGroupFields([])
    setSortRules([])
    setRowColor('')
    setDensity('متوسط')
    setPinnedFields(new Set())
    setSummary({})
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
    if (activeTable === table) setActiveTableSelection(name)
    setTableMenu(null)
  }
  const duplicateTable = (table: string) => {
    const name = `${table} نسخة`
    setTables((current) => current.includes(name) ? current : [...current, name])
    setRowsByTable((current) => current[name] ? current : { ...current, [name]: (current[table] ?? []).map((row) => ({ ...row, id: `${row.id}-copy-${Date.now()}` })) })
    try {
      window.localStorage.setItem(`command-system:airtable:fields:v1:${encodeURIComponent(baseId)}:${encodeURIComponent(name)}`, JSON.stringify(fields))
    } catch {
      setImportError('تعذّر حفظ بنية الجدول المنسوخ في هذا المتصفح.')
    }
    setTableMenu(null)
  }
  const exportTable = (table: string) => {
    const exportFields = visibleFields.length ? visibleFields : fields
    const exportRows = visibleRows.map((row) => Object.fromEntries(exportFields.map((field) => [field.name, row[field.id] ?? ''])))
    const content = serializeCsv(exportFields.map((field) => field.name), exportRows)
    const url = URL.createObjectURL(new Blob(['\uFEFF', content], { type: 'text/csv;charset=utf-8' }))
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = `${table}.csv`
    anchor.click()
    URL.revokeObjectURL(url)
    setTableMenu(null)
  }
  const deleteTable = (table: string) => {
    if (!window.confirm(`هل تريد حذف جدول «${table}»؟ لا يمكن التراجع عن حذف بياناته.`)) return
    const nextTables = tables.filter((item) => item !== table)
    setTables(nextTables)
    setRowsByTable((current) => {
      const next = { ...current }
      delete next[table]
      return next
    })
    if (activeTable === table) setActiveTableSelection(nextTables[0] ?? '')
    setTableMenu(null)
  }
  const hideTable = (table: string) => {
    const visibleTables = tables.filter((item) => item !== table && !hiddenTables.has(item))
    if (activeTable === table && visibleTables.length) selectTable(visibleTables[0])
    setHiddenTables((current) => new Set(current).add(table))
    setTableMenu(null)
  }

  const applyViewSnapshot = useCallback((target: ViewSnapshot) => {
    setHiddenFields(new Set(target.hiddenFields.filter((id) => id !== primaryFieldId)))
    setFilterRules(target.filterRules)
    setFilterLogic(target.filterLogic)
    setFilterGroups(target.filterGroups)
    setGroupField(target.groupFields[0] ?? target.groupField)
    setGroupFields(target.groupFields.length ? target.groupFields.slice(0, 3) : target.groupField ? [target.groupField] : [])
    setSortRules(target.sortRules)
    setRowColor(target.rowColor)
    setDensity(target.density)
    setPinnedFields(new Set(target.pinnedFields))
    setSummary(target.summaryByField)
    setViewSettings(target.viewSettings)
    setCalendarMode(target.viewSettings.calendarMode === 'week' ? 'week' : 'month')
    setFields((current) => {
      const order = new Map(target.fieldOrder.map((id, index) => [id, index]))
      const primaryId = current.find((field) => field.isPrimary)?.id ?? current[0]?.id
      return current
        .map((field) => ({ ...field, width: target.fieldWidths[field.id] ?? field.width }))
        .sort((left, right) => left.id === primaryId ? -1 : right.id === primaryId ? 1
          : (order.get(left.id) ?? Number.MAX_SAFE_INTEGER) - (order.get(right.id) ?? Number.MAX_SAFE_INTEGER))
    })
  }, [primaryFieldId])

  const captureViewSnapshot = useCallback((): ViewSnapshot => ({
    hiddenFields: Array.from(hiddenFields),
    filterRules,
    filterLogic,
    groupField: groupFields[0] ?? groupField,
    sortRules,
    rowColor,
    density,
    pinnedFields: Array.from(pinnedFields),
    filterGroups,
    groupFields: (groupFields.length ? groupFields : groupField ? [groupField] : []).slice(0, 3),
    fieldOrder: fields.map((field) => field.id),
    fieldWidths: Object.fromEntries(fields.map((field) => [field.id, field.width])),
    summaryByField: summary,
    viewSettings,
  }), [density, fields, filterGroups, filterLogic, filterRules, groupField, groupFields, hiddenFields, pinnedFields, rowColor, sortRules, summary, viewSettings])

  const viewConfigFor = useCallback((value: ViewSnapshot) => ({
    filters: {
      logic: value.filterLogic === 'و' ? 'AND' : 'OR',
      rules: value.filterRules,
      groups: serializeFilterGroups(value.filterGroups),
    },
    sorts: value.sortRules,
    groups: value.groupFields,
    colorConfig: { fieldId: value.rowColor, mode: 'select' },
    hiddenFieldIds: value.hiddenFields,
    fieldOrder: value.fieldOrder,
    fieldWidths: value.fieldWidths,
    rowHeight: value.density,
    frozenFieldIds: value.pinnedFields,
    summaryByField: value.summaryByField,
    viewSettings: value.viewSettings,
  }), [])

  useEffect(() => {
    if (!activeTableId) return
    const tableKey = `${baseId}:${activeTableId}`
    if (hydratedViewTableRef.current === tableKey) return
    const nextViews = { ...viewSnapshotsRef.current }
    if (snapshot) {
      for (const candidate of snapshot.views) {
        if (candidate.table_id !== activeTableId || typeof candidate.view_type !== 'string') continue
        if (!VIEW_TYPES.some((item) => item.id === candidate.view_type)) continue
        const parsed = readViewSnapshot(candidate.config, fields)
        if (parsed) {
          nextViews[candidate.view_type as ViewType] = parsed
          lastViewConfigRef.current.set(`${activeTableId}:${candidate.view_type}`, JSON.stringify(viewConfigFor(parsed)))
        }
      }
    }
    hydratedViewTableRef.current = tableKey
    skipViewPersistRef.current = tableKey
    viewSnapshotsRef.current = nextViews
    const target = nextViews[viewType]
    if (target) applyViewSnapshot(target)
    else {
      setHiddenFields(new Set())
      setFilterRules([])
      setFilterLogic('و')
      setFilterGroups([])
      setGroupField('')
      setGroupFields([])
      setSortRules([])
      setRowColor('')
      setDensity('متوسط')
      setPinnedFields(new Set([primaryFieldId ?? 'name']))
      setSummary({})
      setViewSettings({})
    }
  }, [activeTableId, applyViewSnapshot, baseId, fields, primaryFieldId, snapshot, viewConfigFor, viewType])

  const changeView = (next: ViewType) => {
    const saved = { ...viewSnapshotsRef.current, [viewType]: captureViewSnapshot() }
    viewSnapshotsRef.current = saved
    const target = saved[next]
    if (target) {
      applyViewSnapshot(target)
    } else {
      setHiddenFields(new Set())
      setFilterRules([])
      setFilterLogic('و')
      setFilterGroups([])
      setGroupField('')
      setGroupFields([])
      setSortRules([])
      setRowColor('')
      setDensity('متوسط')
      setPinnedFields(new Set([primaryFieldId ?? 'name']))
      setSummary({})
      setViewSettings({})
    }
    setViewType(next)
  }

  useEffect(() => {
    if (!activeTableId) return
    if (hydratedViewTableRef.current !== `${baseId}:${activeTableId}`) return
    if (skipViewPersistRef.current === `${baseId}:${activeTableId}`) {
      skipViewPersistRef.current = null
      return
    }
    const captured = captureViewSnapshot()
    const config = viewConfigFor(captured)
    const configJson = JSON.stringify(config)
    const configKey = `${activeTableId ?? activeTable}:${viewType}`
    if (lastViewConfigRef.current.get(configKey) === configJson) return
    lastViewConfigRef.current.set(configKey, configJson)
    viewSnapshotsRef.current = { ...viewSnapshotsRef.current, [viewType]: captured }
    try {
      window.localStorage.setItem(viewStorageKey, JSON.stringify({
        ...viewSnapshotsRef.current,
        [viewType]: { ...captured, ...config },
      }))
    } catch {
      queueMicrotask(() => setImportError('تعذّر حفظ إعدادات العرض على هذا الجهاز.'))
    }
    const timer = window.setTimeout(() => {
      void (async () => {
        try {
          const existing = snapshot?.views.find((view) => view.table_id === activeTableId && view.view_type === viewType)
          if (existing && typeof existing.id === 'string') {
            await executeAirtableOperation(storeContext, 'update_at_view', {
              p_view_id: existing.id,
              p_name: stringValue(existing.name, VIEW_TYPES.find((item) => item.id === viewType)?.label ?? 'عرض'),
              p_view_type: viewType,
              p_config: config,
              p_position: stringValue(existing.position, 'a0'),
              p_is_personal: existing.is_personal === true,
              p_is_locked: existing.is_locked === true,
            }, baseId)
            onSnapshotChange((current) => current ? {
              ...current,
              views: current.views.map((view) => view.id === existing.id ? { ...view, config, updated_at: new Date().toISOString() } : view),
            } : current)
          } else {
            const viewId = await executeAirtableOperation(storeContext, 'create_at_view', {
              p_table_id: activeTableId,
              p_name: VIEW_TYPES.find((item) => item.id === viewType)?.label ?? 'عرض',
              p_view_type: viewType,
              p_config: config,
              p_position: 'a0',
              p_is_personal: false,
              p_is_locked: false,
            }, baseId)
            onSnapshotChange((current) => current ? {
              ...current,
              views: [...current.views, {
                id: viewId,
                organization_id: storeContext.organizationId ?? 'offline',
                table_id: activeTableId,
                name: VIEW_TYPES.find((item) => item.id === viewType)?.label ?? 'عرض',
                view_type: viewType,
                position: 'a0',
                config,
                is_personal: false,
                is_locked: false,
                updated_at: new Date().toISOString(),
              }],
            } : current)
          }
        } catch {
          setImportError('تعذّر حفظ إعدادات العرض. تحقّق من الاتصال ثم أعد المحاولة.')
        }
      })()
    }, 350)
    return () => window.clearTimeout(timer)
  }, [
    activeTable, activeTableId, baseId, captureViewSnapshot, onSnapshotChange, storeContext,
    viewConfigFor, viewStorageKey, viewType, snapshot,
  ])

  const toggleRow = (rowId: string) => setSelected((current) => {
    const next = new Set(current)
    if (next.has(rowId)) next.delete(rowId)
    else next.add(rowId)
    return next
  })
  const handleGridKey = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!selectedCell) return
    const target = event.target
    const editing = target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement
    if (event.key === 'Escape') {
      if (editing) target.blur()
      setSelectedCell(null)
      return
    }
    if (event.key === 'Enter') {
      event.preventDefault()
      if (editing) target.blur()
      const nextIndex = Math.min(visibleRows.length - 1, visibleRows.findIndex((row) => row.id === selectedCell.rowId) + 1)
      if (nextIndex >= 0 && visibleRows[nextIndex]) setSelectedCell({ ...selectedCell, rowId: visibleRows[nextIndex].id })
      return
    }
    if (editing && ['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight', 'Delete', 'Backspace', ' '].includes(event.key)) return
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
      if (event.shiftKey && fieldIndex === 0 && rowIndex > 0) {
        nextRow = rowIndex - 1
        nextField = visibleFields.length - 1
      } else if (!event.shiftKey && fieldIndex === visibleFields.length - 1 && rowIndex < visibleRows.length - 1) {
        nextRow = rowIndex + 1
        nextField = 0
      } else nextField = event.shiftKey ? Math.max(0, fieldIndex - 1) : Math.min(visibleFields.length - 1, fieldIndex + 1)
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
        if (field) next[field.id] = ['number', 'percent'].includes(field.type) ? Number(value) : value
      })
      return next
    }))
  }

  const renderCell = (row: Row, field: Field) => {
    const value = row[field.id]
    const options = field.options ?? {}
    const linkedFieldId = typeof options.linkedFieldId === 'string' ? options.linkedFieldId : ''
    const linkedTableRef = stringValue(options.linkedTableId, stringValue(options.linkedTable))
    const linkedTableEntity = snapshot?.tables.find((table) => table.base_id === baseId
      && (table.id === linkedTableRef || table.name === linkedTableRef))
    const linkedTable = stringValue(linkedTableEntity?.name, activeTable)
    const linkedTableId = stringValue(linkedTableEntity?.id)
    const linkedTargetFields = snapshot?.fields.filter((item) => item.table_id === linkedTableId) ?? []
    const linkedPrimaryFieldId = stringValue(linkedTargetFields.find((item) => item.is_primary)?.id, stringValue(linkedTargetFields[0]?.id))
    const linkedRecordItems = (rowsByTable[linkedTable] ?? []).map((item) => ({
      id: item.id,
      label: String(item[linkedPrimaryFieldId] ?? item.name ?? 'سجل بدون اسم'),
      detail: item.id,
    }))
    const relationFieldId = field.type === 'linked_record' ? field.id : linkedFieldId
    const linkedIds = Array.isArray(row[relationFieldId])
      ? (row[relationFieldId] as unknown[]).map(String)
      : relationFieldId && row[relationFieldId] ? [String(row[relationFieldId])] : []
    const linkedRows = (rowsByTable[linkedTable] ?? []).filter((item) => linkedIds.includes(item.id))
    if (field.type === 'checkbox') return (
      <button type="button" className={value ? 'airtable-checkbox checked' : 'airtable-checkbox'} onClick={() => updateRow(row.id, field.id, !value)} aria-label={`تبديل ${field.name}`} onKeyDown={(event) => { if (event.key === ' ') { event.preventDefault(); updateRow(row.id, field.id, !value) } }}>
        {value ? <Check size={12} aria-hidden="true" /> : null}
      </button>
    )
    if (field.type === 'single_select') return (
      value == null || value === '' ? null : <span className={`airtable-status-pill ${statusStyles[String(value)] ?? 'blue'}`}>{String(value)}</span>
    )
    if (field.type === 'rating') return (
      <div className="airtable-rating" aria-label={`تقييم ${String(value ?? 0)}`}>
        {Array.from({ length: Math.min(10, Math.max(1, Number(options.maxRating) || 5)) }, (_, index) => index + 1).map((star) => {
          const RatingIcon = options.ratingIcon === 'heart' ? Heart : options.ratingIcon === 'flag' ? Flag : Star
          return <button type="button" key={star} className={Number(value) >= star ? 'on' : ''} onClick={() => updateRow(row.id, field.id, star)} aria-label={`${star}`}>
            <RatingIcon size={13} aria-hidden="true" />
          </button>
        })}
      </div>
    )
    if (field.type === 'phone') return <span className="airtable-ltr" dir="ltr"><a href={`tel:${String(value ?? '')}`}>{String(value ?? '')}</a></span>
    if (field.type === 'email') return <span className="airtable-ltr" dir="ltr"><a href={`mailto:${String(value ?? '')}`}>{String(value ?? '')}</a></span>
    if (field.type === 'url') {
      const url = safeWebUrl(value)
      return <span className="airtable-ltr" dir="ltr">{url ? <a href={url} target="_blank" rel="noreferrer"><ExternalLink size={12} aria-hidden="true" /> {String(value)}</a> : String(value ?? '')}</span>
    }
    if (['number', 'currency', 'percent', 'date_time', 'duration', 'autonumber', 'created_time', 'last_modified_time'].includes(field.type)) {
      return fieldRegistry[field.type].cellRenderer(value, registryOptions(field))
    }
    if (field.type === 'currency') return <span className="airtable-ltr" dir="ltr">{value == null || value === '' ? '' : formatCurrency(value, typeof options.currency === 'string' ? options.currency : 'SAR')}</span>
    if (field.type === 'percent') return value == null || value === '' ? null : <span className="airtable-percent" dir="ltr"><i style={{ width: `${Math.max(0, Math.min(100, Number(value) || 0))}%` }} />{Number(value).toLocaleString('en-US')}%</span>
    if (field.type === 'number') return <span className="airtable-ltr" dir="ltr">{value == null || value === '' ? '' : Number(value).toLocaleString('en-US', { maximumFractionDigits: Number(options.precision ?? 2) })}</span>
    if (field.type === 'date_time' || field.type === 'created_time' || field.type === 'last_modified_time') return <span className="airtable-ltr" dir="ltr">{String(value ?? (field.type === 'created_time' ? row.createdAt : field.type === 'last_modified_time' ? row.updatedAt : '') ?? '')}</span>
    if (field.type === 'duration') return <span className="airtable-ltr" dir="ltr">{String(value ?? '')}</span>
    if (field.type === 'multi_select') return <span className="airtable-tag-list">{(Array.isArray(value) ? value : String(value ?? '').split(',').filter(Boolean)).map((tag) => <i key={String(tag)}>{String(tag).trim()}</i>)}</span>
    if (field.type === 'attachment') return <button type="button" className="airtable-attachment" onClick={() => {
      const url = window.prompt('أدخل رابط الملف')
      if (url) updateRow(row.id, field.id, url)
    }}>{value ? <a href={String(value)} target="_blank" rel="noreferrer"><ExternalLink size={12} aria-hidden="true" /> مرفق</a> : 'إضافة مرفق'}</button>
    if (field.type === 'barcode') return <span className="airtable-ltr" dir="ltr">{String(value ?? '')}</span>
    if (field.type === 'user' || field.type === 'created_by' || field.type === 'last_modified_by') return <span className="airtable-user-pill"><UserRound size={13} aria-hidden="true" /> {String(value ?? '')}</span>
    if (field.type === 'button') return <button type="button" className="airtable-field-button" onClick={() => {
      const action = typeof options.action === 'string' ? options.action : 'expand'
      if (action === 'url' && safeWebUrl(options.url)) window.open(safeWebUrl(options.url) ?? '', '_blank', 'noopener,noreferrer')
      else setExpandedRow(row)
    }}>{typeof options.label === 'string' ? options.label : 'فتح'}</button>
    if (field.type === 'linked_record') return <RecordPicker
      label={field.name}
      selectedIds={linkedIds}
      items={linkedRecordItems}
      allowMany={options.allowMany !== false && options.cardinality !== 'one'}
      onChange={(ids) => void updateLinkedRecords(row.id, field, ids)}
      onCreate={linkedTableId ? () => createLinkedRecord(linkedTableId) : null}
    />
    if (field.type === 'lookup') {
      const lookupFieldId = typeof options.lookupFieldId === 'string' ? options.lookupFieldId : ''
      const values = linkedRows.map((item) => item[lookupFieldId]).filter((item) => item !== null && item !== undefined && item !== '')
      const separator = typeof options.separator === 'string' ? options.separator : '، '
      return <span>{values.map(String).join(separator) || '—'}</span>
    }
    if (field.type === 'count') return <span>{linkedRows.length}</span>
    if (field.type === 'rollup') {
      const rollupFieldId = typeof options.rollupFieldId === 'string' ? options.rollupFieldId : ''
      const values = linkedRows.map((item) => Number(item[rollupFieldId])).filter(Number.isFinite)
      const operation = typeof options.operation === 'string' ? options.operation : 'SUM'
      const result = operation === 'COUNT' ? linkedRows.length
        : operation === 'AVG' ? values.reduce((sum, number) => sum + number, 0) / (values.length || 1)
          : operation === 'MIN' ? Math.min(...values)
            : operation === 'MAX' ? Math.max(...values)
              : operation === 'ARRAYJOIN' ? linkedRows.map((item) => String(item[rollupFieldId] ?? '')).filter(Boolean).join(stringValue(options.separator, ', '))
                : values.reduce((sum, number) => sum + number, 0)
      return <span className="airtable-ltr" dir="ltr">{values.length || operation === 'COUNT' ? String(result) : '—'}</span>
    }
    if (field.type === 'autonumber') return <span className="airtable-ltr" dir="ltr">{String(value ?? row.autonumber ?? '')}</span>
    if (field.type === 'long_text') return <span>{String(value ?? '')}</span>
    if (field.type === 'formula') {
      try {
        const ast = readFormulaAst(field.options?.formulaAst)
          ?? parseAirtableFormula(field.formula ?? '', fields.map(({ id, name }) => ({ id, name })))
        const result = evaluateAirtableFormula(ast, { fields: row, recordId: row.id })
        return <span className="airtable-ltr" dir={typeof result === 'number' ? 'ltr' : undefined}>{String(result ?? '—')}</span>
      } catch (error) {
        return <span className="airtable-formula-error" title={formulaErrorMessage(error)}>{formulaErrorMessage(error)}</span>
      }
    }
    return <span>{String(value ?? '')}</span>
  }

  const calendarMonth = new Date(calendarToday.getFullYear(), calendarToday.getMonth() + calendarMonthOffset, 1)
  const calendarDays = getCalendarDays(
    calendarMonth.getFullYear(),
    calendarMonth.getMonth(),
    calendarMode,
    calendarToday,
  )
  const missingViewFields = viewType === 'grid' || viewType === 'form' || viewType === 'today'
    ? []
    : missingRequiredViewFields(viewType, fields)
  const createMissingViewField = async (missing: typeof missingViewFields[number]) => {
    if (!activeTableId) return
    try {
      const fieldId = await executeAirtableOperation(storeContext, 'create_at_field', {
        p_table_id: activeTableId,
        p_name: missing.label,
        p_field_type: missing.type,
        p_options: {},
        p_default_value: null,
        p_is_primary: false,
        p_position: 'a0',
      }, baseId)
      setFields((current) => [...current, {
        id: fieldId,
        name: missing.label,
        type: missing.type,
        width: 160,
        options: {},
      }])
      setViewSettings((current) => ({
        ...current,
        [missing.key]: fieldId,
        calendarMode: viewType === 'calendar' ? calendarMode : current.calendarMode ?? 'month',
      }))
      await refreshSnapshot()
    } catch {
      setImportError('تعذّر إنشاء الحقل المطلوب للعرض.')
    }
  }
  const createCrmTemplate = async () => {
    try {
      const result = await executeAirtableOperation(storeContext, 'create_at_crm_template', {
        p_base_id: baseId,
      }, baseId)
      const parsedResult = crmTemplateResultSchema.safeParse(JSON.parse(result))
      if (!parsedResult.success) throw new Error('CRM_TEMPLATE_RESULT_INVALID')
      const nextSnapshot = await loadAirtableSnapshot(storeContext)
      const dealsTable = nextSnapshot.tables.find((table) => table.id === parsedResult.data.dealsTableId)
      if (typeof dealsTable?.name !== 'string') throw new Error('CRM_TEMPLATE_TABLE_MISSING')
      const nextTables = nextSnapshot.tables
        .filter((table) => table.base_id === baseId && table.deleted_at == null)
        .map((table) => stringValue(table.name))
      const nextFields = remoteFields(nextSnapshot, baseId, dealsTable.name) ?? []
      onSnapshotChange(() => nextSnapshot)
      setRowsByTable(remoteRows(nextSnapshot, baseId))
      setTables(nextTables)
      setActiveTableSelection(dealsTable.name)
      setFields(nextFields)
      setViewType('kanban')
      setHiddenFields(new Set())
      setFilterRules([])
      setFilterLogic('و')
      setFilterGroups([])
      setGroupField('')
      setGroupFields([])
      setSortRules([])
      setPinnedFields(new Set([parsedResult.data.dealNameFieldId]))
      setSummary({})
      setImportError('')
    } catch (error) {
      const message = error instanceof Error ? error.message : ''
      setImportError(message.includes('CRM_TEMPLATE_ALREADY_EXISTS')
        ? 'يوجد بالفعل جدول من قالب العملاء في هذه القاعدة.'
        : message === 'FORBIDDEN'
          ? 'تحتاج إلى صلاحية محرر لإنشاء قالب CRM.'
          : 'تعذّر إنشاء قالب CRM. تحقّق من الاتصال والصلاحيات ثم أعد المحاولة.')
    }
  }
  const kanbanStatusField = fields.find((field) => field.type === 'single_select')?.id ?? 'status'
  const kanbanStatuses = String(fields.find((field) => field.id === kanbanStatusField)?.options?.choices ?? '').split(',').map((status) => status.trim()).filter(Boolean)
  const kanbanValueField = fields.find((field) => field.name === 'القيمة' && field.type === 'currency')
  const kanbanOwnerField = fields.find((field) => field.name === 'المسؤول')
  const kanbanNextActivityField = fields.find((field) => field.name === 'النشاط التالي' && field.type === 'date_time')
  const businessTimeZone = timezoneForDialect(system.blueprint.dialect)
  const businessToday = businessDateKey(todayNow, businessTimeZone) ?? ''
  const crmTables = (snapshot?.tables ?? []).filter((table) => table.base_id === baseId && table.deleted_at == null)
  const contactsTable = crmTables.find((table) => table.name === 'جهات الاتصال')
  const dealsTable = crmTables.find((table) => table.name === 'الصفقات')
  const contactsFields = contactsTable
    ? snapshot?.fields.filter((field) => field.table_id === contactsTable.id) ?? []
    : []
  const dealsFields = dealsTable
    ? snapshot?.fields.filter((field) => field.table_id === dealsTable.id) ?? []
    : []
  const contactsPrimary = contactsFields.find((field) => field.is_primary === true) ?? contactsFields[0]
  const dealsPrimary = dealsFields.find((field) => field.is_primary === true) ?? dealsFields[0]
  const dealsStage = dealsFields.find((field) => field.name === 'المرحلة' && field.field_type === 'single_select')
  const dealsNextActivity = dealsFields.find((field) => field.name === 'النشاط التالي')
  const liveContacts = contactsTable
    ? (snapshot?.records ?? []).filter((record) => record.table_id === contactsTable.id && record.deleted_at == null)
    : []
  const liveDeals = dealsTable
    ? (snapshot?.records ?? []).filter((record) => record.table_id === dealsTable.id && record.deleted_at == null)
    : []
  const dealStageNames = dealsStage && isRecord(dealsStage.options) && typeof dealsStage.options.choices === 'string'
    ? dealsStage.options.choices.split(',').map((stage) => stage.trim()).filter(Boolean)
    : []
  const todaySummary = buildTodaySummary({
    contacts: liveContacts,
    deals: liveDeals,
    today: businessToday,
    timeZone: businessTimeZone,
    stageFieldId: dealsStage ? String(dealsStage.id) : undefined,
    dueDateFieldId: dealsNextActivity ? String(dealsNextActivity.id) : undefined,
    stages: dealStageNames,
    closedStages: ['فائزة', 'خاسرة'],
  })
  const hierarchyField = fields.find((field) => field.type === 'linked_record' && field.options?.linkedTable === activeTable)
  const parentIds = (row: Row) => {
    if (!hierarchyField) return []
    const linked = row[hierarchyField.id]
    return Array.isArray(linked) ? linked.map(String) : linked ? [String(linked)] : []
  }
  const renderHierarchyRow = (row: Row, depth: number, ancestors: Set<string>): ReactNode => {
    const children = hierarchyField ? visibleRows.filter((item) => parentIds(item).includes(row.id) && !ancestors.has(item.id)) : []
    const nextAncestors = new Set(ancestors).add(row.id)
    return <Fragment key={row.id}>
      <button type="button" style={{ paddingInlineStart: `${12 + depth * 22}px` }} onClick={() => {
        if (children.length) setCollapsedHierarchy((current) => {
          const next = new Set(current)
          if (next.has(row.id)) next.delete(row.id); else next.add(row.id)
          return next
        })
        else setExpandedRow(row)
      }}><span>{children.length ? collapsedHierarchy.has(row.id) ? <ChevronRight size={14} /> : <ChevronDown size={14} /> : null}</span><strong>{String(row.name ?? 'سجل')}</strong><small>{String(row.city ?? '')}</small></button>
      {children.length > 0 && !collapsedHierarchy.has(row.id) && children.map((child) => renderHierarchyRow(child, depth + 1, nextAncestors))}
    </Fragment>
  }
  const renderNestedFilterGroup = (group: FilterGroup, depth: number): ReactNode => (
    <div className="airtable-filter-group" key={group.id} style={{ marginInlineStart: `${depth * 8}px` }}>
      <div className="airtable-filter-group-heading">
        <select aria-label={`منطق مجموعة الفلتر ${depth}`} value={group.logic} onChange={(event) => setFilterGroups((current) => updateFilterGroupTree(current, group.id, (item) => ({ ...item, logic: event.target.value === 'أو' ? 'أو' : 'و' })))}>
          <option>و</option><option>أو</option>
        </select>
        <button type="button" aria-label="حذف مجموعة الفلتر" onClick={() => {
          const removeGroup = (groups: FilterGroup[]): FilterGroup[] => groups
            .filter((item) => item.id !== group.id)
            .map((item) => ({ ...item, groups: removeGroup(item.groups) }))
          setFilterGroups(removeGroup)
        }}><X size={12} /></button>
      </div>
      {group.rules.map((rule, index) => {
        const field = fields.find((item) => item.id === rule.fieldId)
        const operators = field ? fieldRegistry[field.type].filterOperators : fieldRegistry.single_line_text.filterOperators
        return <div className="airtable-rule" key={`${group.id}-${index}`}>
          <select aria-label="حقل المجموعة" value={rule.fieldId} onChange={(event) => setFilterGroups((current) => updateFilterGroupTree(current, group.id, (item) => ({ ...item, rules: item.rules.map((condition, i) => i === index ? { ...condition, fieldId: event.target.value } : condition) })))}>
            {fields.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select>
          <select aria-label="شرط المجموعة" value={rule.operator} onChange={(event) => setFilterGroups((current) => updateFilterGroupTree(current, group.id, (item) => ({ ...item, rules: item.rules.map((condition, i) => i === index ? { ...condition, operator: event.target.value } : condition) })))}>
            {operators.map((operator) => <option key={operator}>{operator}</option>)}
          </select>
          {!['فارغ', 'غير فارغ', 'اليوم', 'آخر 7 أيام', 'هذا الشهر'].includes(rule.operator) && <input value={rule.value} aria-label="قيمة المجموعة" onChange={(event) => setFilterGroups((current) => updateFilterGroupTree(current, group.id, (item) => ({ ...item, rules: item.rules.map((condition, i) => i === index ? { ...condition, value: event.target.value } : condition) })))} />}
          <button type="button" aria-label="حذف شرط المجموعة" onClick={() => setFilterGroups((current) => updateFilterGroupTree(current, group.id, (item) => ({ ...item, rules: item.rules.filter((_, i) => i !== index) })))}><X size={12} /></button>
        </div>
      })}
      <button type="button" onClick={() => setFilterGroups((current) => updateFilterGroupTree(current, group.id, (item) => ({ ...item, rules: [...item.rules, { fieldId: primaryFieldId ?? 'name', operator: 'يحتوي', value: '' }] })))}><Plus size={12} /> إضافة شرط</button>
      {depth < 3 && <button type="button" onClick={() => setFilterGroups((current) => updateFilterGroupTree(current, group.id, (item) => ({ ...item, groups: [...item.groups, { id: crypto.randomUUID(), logic: 'و', rules: [], groups: [] }] })))}><Plus size={12} /> إضافة مجموعة فرعية</button>}
      {group.groups.map((nested) => renderNestedFilterGroup(nested, depth + 1))}
    </div>
  )

  if (!tables.length) {
    const activeBaseAvailable = snapshot?.bases.some((base) => base.id === baseId) === true
    return (
      <section className="airtable-empty-table" aria-label="الجداول">
        <EmptyState
          title="ابدأ بجدول فارغ"
          description="أنشئ جدولك الأول. ستبقى البيانات فارغة حتى تضيفها بنفسك."
          icon={Table2}
          action={<Button variant="primary" className="airtable-primary" disabled={!activeBaseAvailable} onClick={() => void addTable()}>إنشاء جدول</Button>}
        />
        {!activeBaseAvailable && <p role="status">
          {workspaceLoadFailed
            ? 'تعذّر الاتصال بمساحة العمل. أعد المحاولة من التنبيه أعلى الصفحة.'
            : snapshot ? 'تعذّر التحقق من القاعدة الحالية. أعد تحميل مساحة العمل قبل إنشاء جدول.' : 'جارٍ تحميل بيانات القاعدة...'}
        </p>}
        {importError && <p className="airtable-import-error" role="alert">{importError}</p>}
      </section>
    )
  }

  return (
    <section className="airtable-data" aria-label="البيانات" onKeyDown={handleGridKey} onCopy={copySelected} onPaste={pasteSelected}>
      <div className="airtable-table-tabs">
        <div className="airtable-table-list">
          {tables.filter((table) => !hiddenTables.has(table)).map((table) => (
            <div className="airtable-table-tab" key={table} style={activeTable === table ? { borderBottomColor: tableColor } : undefined}>
              <button type="button" className={activeTable === table ? 'active' : undefined} title={activeTable === table ? tableDescription : undefined} onClick={() => selectTable(table)}>{table}</button>
              <button type="button" className="airtable-table-menu" aria-label={`خيارات ${table}`} onClick={() => setTableMenu((current) => current === table ? null : table)}><ChevronDown size={14} /></button>
              {tableMenu === table && (
                <div className="airtable-table-popover">
                  <button type="button" onClick={() => renameTable(table)}>إعادة تسمية</button>
                  <button type="button" onClick={() => {
                    const description = window.prompt('وصف الجدول', tableDescription)
                    if (description !== null) setTableDescription(description)
                    setTableMenu(null)
                  }}>تعديل الوصف</button>
                  <label className="airtable-color-picker">لون الجدول<input type="color" value={tableColor} onChange={(event) => setTableColor(event.target.value)} /></label>
                  <button type="button" onClick={() => duplicateTable(table)}>تكرار الجدول</button>
                  <button type="button" onClick={() => exportTable(table)}>تصدير CSV</button>
                  <button type="button" onClick={() => hideTable(table)}>إخفاء الجدول</button>
                  <button type="button" onClick={() => deleteTable(table)}>حذف الجدول</button>
                </div>
              )}
            </div>
          ))}
          <div className="airtable-add-table-wrap">
            <IconButton
              icon={Plus}
              label="إضافة جدول"
              className="airtable-add-table"
              aria-expanded={addMenu}
              onClick={() => setAddMenu((value) => !value)}
            />
            {addMenu && (
              <div className="airtable-table-popover add-table-popover">
                <button type="button" onClick={() => { addTable(); setAddMenu(false) }}>جدول جديد فارغ</button>
                <button type="button" onClick={() => { setAddMenu(false); void createCrmTemplate() }}>
                  <UsersRound size={14} strokeWidth={1.75} aria-hidden="true" /> قالب جهات الاتصال والشركات والصفقات
                </button>
                <button type="button" onClick={() => { fileRef.current?.click(); setAddMenu(false) }}>استيراد CSV / TSV / JSON</button>
                <button type="button" onClick={() => { fileRef.current?.click(); setAddMenu(false) }}>استيراد PDF أو كتالوج</button>
                {hiddenTables.size > 0 && <button type="button" onClick={() => setHiddenTables(new Set())}>إظهار الجداول المخفية ({hiddenTables.size})</button>}
                <button type="button" onClick={() => setTrashOpen(true)}><Trash2 size={14} /> سلة المحذوفات</button>
              </div>
            )}
          </div>
          <input ref={fileRef} className="airtable-file-input" type="file" accept=".csv,.tsv,.xlsx,.json,.txt,.pdf" onChange={importFile} />
        </div>
      </div>
      {importError && <div className="airtable-import-error" role="alert">{importError}<button type="button" aria-label="إغلاق" onClick={() => setImportError('')}><X size={14} /></button></div>}

      <div className="airtable-view-toolbar">
        <div className="airtable-view-left">
          <IconButton
            icon={PanelLeft}
            label={viewsOpen ? 'إخفاء العروض' : 'إظهار العروض'}
            active={viewsOpen}
            onClick={() => setViewsOpen((value) => !value)}
          />
          <Popover
            open={toolbarMenu === 'view'}
            onOpenChange={(open) => setToolbarPopoverOpen('view', open)}
            className="airtable-toolbar-popover"
            trigger={<ToolbarButton
              icon={VIEW_TYPES.find(({ id }) => id === viewType)?.icon ?? Table2}
              label={`عرض ${VIEW_TYPES.find(({ id }) => id === viewType)?.label ?? 'جدول'}`}
              trailing={<ChevronDown className="airtable-view-selector-chevron" size={16} strokeWidth={1.75} aria-hidden="true" />}
            />}
          >
            {VIEW_TYPES.map(({ id, label }) => (
              <button type="button" key={id} onClick={() => { changeView(id); setToolbarMenu(null) }}>{label}</button>
            ))}
          </Popover>
        </div>
        <div className="airtable-view-actions">
          <Popover
            open={toolbarMenu === 'hide'}
            onOpenChange={(open) => setToolbarPopoverOpen('hide', open)}
            className="airtable-toolbar-popover fields-popover"
            trigger={<ToolbarButton
              icon={EyeOff}
              label="إخفاء حقول"
              count={hiddenFields.size || undefined}
              active={hiddenFields.size > 0}
            />}
          >
              {fields.map((field) => <label key={field.id} title={field.id === primaryFieldId ? 'لا يمكن إخفاء الحقل الأساسي' : undefined}><input type="checkbox" disabled={field.id === primaryFieldId} checked={!hiddenFields.has(field.id)} onChange={(event) => setHiddenFields((current) => {
                const next = new Set(current)
                if (event.target.checked) next.delete(field.id); else next.add(field.id)
                return next
              })} /> {field.name}</label>)}
              <button type="button" onClick={() => setHiddenFields(new Set())}>إظهار الكل</button>
          </Popover>
          <Popover
            open={toolbarMenu === 'filter'}
            onOpenChange={(open) => setToolbarPopoverOpen('filter', open)}
            className="airtable-toolbar-popover filter-popover"
            trigger={<ToolbarButton icon={ListFilter} label="فلتر" count={activeFilterCount || undefined} active={activeFilterCount > 0} />}
          >
              <label>تطابق <select value={filterLogic} onChange={(event) => setFilterLogic(event.target.value as 'و' | 'أو')}><option>و</option><option>أو</option></select></label>
              {filterRules.map((rule, index) => {
                const field = fields.find((item) => item.id === rule.fieldId)
                const operators = field ? fieldRegistry[field.type].filterOperators : fieldRegistry.single_line_text.filterOperators
                return <div className="airtable-rule" key={index}>
                <select aria-label="حقل الفلتر" value={rule.fieldId} onChange={(event) => setFilterRules((current) => current.map((item, itemIndex) => itemIndex === index ? { ...item, fieldId: event.target.value } : item))}>
                  {fields.map((field) => <option key={field.id} value={field.id}>{field.name}</option>)}
                </select>
                <select aria-label="شرط الفلتر" value={rule.operator} onChange={(event) => setFilterRules((current) => current.map((item, itemIndex) => itemIndex === index ? { ...item, operator: event.target.value } : item))}>
                  {operators.map((operator) => <option key={operator}>{operator}</option>)}
                </select>
                {!['فارغ', 'غير فارغ', 'اليوم', 'آخر 7 أيام', 'هذا الشهر'].includes(rule.operator) && <input value={rule.value} onChange={(event) => setFilterRules((current) => current.map((item, itemIndex) => itemIndex === index ? { ...item, value: event.target.value } : item))} placeholder="القيمة" aria-label="قيمة الفلتر" />}
                <button type="button" aria-label="حذف الشرط" onClick={() => setFilterRules((current) => current.filter((_, itemIndex) => itemIndex !== index))}><X size={13} /></button>
              </div>
              })}
              <button type="button" onClick={() => setFilterRules((current) => [...current, { fieldId: primaryFieldId ?? 'name', operator: 'يحتوي', value: '' }])}><Plus size={13} /> إضافة شرط</button>
              {filterGroups.map((group) => renderNestedFilterGroup(group, 1))}
              <button type="button" onClick={() => setFilterGroups((current) => [...current, { id: crypto.randomUUID(), logic: 'و', rules: [], groups: [] }])}><Plus size={13} /> إضافة مجموعة</button>
              <button type="button" onClick={() => { setFilterRules([]); setFilterGroups([]) }}>مسح الفلاتر</button>
          </Popover>
          <Popover
            open={toolbarMenu === 'group'}
            onOpenChange={(open) => setToolbarPopoverOpen('group', open)}
            className="airtable-toolbar-popover"
            trigger={<ToolbarButton icon={Layers} label="تجميع" count={groupFields.length || (groupField ? 1 : 0) || undefined} active={Boolean(groupFields.length || groupField)} />}
          >
              <strong>تجميع حسب (حتى 3 مستويات)</strong>
              {[0, 1, 2].map((level) => <label key={level}>المستوى {level + 1}<select value={groupFields[level] ?? (level === 0 ? groupField : '')} onChange={(event) => {
                const next = groupFields.length ? [...groupFields] : groupField ? [groupField] : []
                if (event.target.value) next[level] = event.target.value
                else next.splice(level)
                setGroupFields(next.slice(0, 3))
                setGroupField(next[0] ?? '')
                setCollapsedGroups(new Set())
              }}><option value="">بدون تجميع</option>{fields.map((field) => <option key={field.id} value={field.id}>{field.name}</option>)}</select></label>)}
              {(groupFields.length || groupField) && <button type="button" onClick={() => { setGroupField(''); setGroupFields([]); setCollapsedGroups(new Set()) }}>إزالة التجميع</button>}
          </Popover>
          <Popover
            open={toolbarMenu === 'sort'}
            onOpenChange={(open) => setToolbarPopoverOpen('sort', open)}
            className="airtable-toolbar-popover filter-popover"
            trigger={<ToolbarButton icon={ArrowUpDown} label="ترتيب" count={sortRules.length || undefined} active={sortRules.length > 0} />}
          >
              {sortRules.map((rule, index) => <div className="airtable-rule" key={index}>
                <select aria-label="حقل الترتيب" value={rule.fieldId} onChange={(event) => setSortRules((current) => current.map((item, itemIndex) => itemIndex === index ? { ...item, fieldId: event.target.value } : item))}>{fields.map((field) => <option key={field.id} value={field.id}>{field.name}</option>)}</select>
                <select aria-label="اتجاه الترتيب" value={rule.direction} onChange={(event) => setSortRules((current) => current.map((item, itemIndex) => itemIndex === index ? { ...item, direction: event.target.value as SortRule['direction'] } : item))}><option value="asc">تصاعدي</option><option value="desc">تنازلي</option></select>
                <button type="button" aria-label="حذف الترتيب" onClick={() => setSortRules((current) => current.filter((_, itemIndex) => itemIndex !== index))}><X size={13} /></button>
              </div>)}
              <button type="button" onClick={() => setSortRules((current) => [...current, { fieldId: primaryFieldId ?? 'name', direction: 'asc' }])}><Plus size={13} /> إضافة ترتيب</button>
              <button type="button" onClick={() => setSortRules([])}>مسح الترتيب</button>
          </Popover>
          <Popover
            open={toolbarMenu === 'color'}
            onOpenChange={(open) => setToolbarPopoverOpen('color', open)}
            className="airtable-toolbar-popover"
            trigger={<ToolbarButton icon={PaintBucket} label="تلوين" active={Boolean(rowColor)} />}
          >
              <strong>تلوين حسب الحالة</strong>
              <select value={rowColor} onChange={(event) => setRowColor(event.target.value)} aria-label="حقل تلوين الصف"><option value="">بدون تلوين</option>{fields.filter((field) => field.type === 'single_select').map((field) => <option key={field.id} value={field.id}>{field.name}</option>)}</select>
          </Popover>
          <Menu
            trigger={<IconButton icon={Rows3} label="ارتفاع الصف" />}
            items={(['مضغوط', 'متوسط', 'واسع', 'كبير جداً'] as const).map((value) => ({
              label: value === density ? `${value} (الحالي)` : value,
              onSelect: () => setDensity(value),
            }))}
          />
          <div className={searchExpanded ? 'airtable-search-control expanded' : 'airtable-search-control'}>
            {searchExpanded ? <>
              <SearchInput
                ref={searchRef}
                className="airtable-search"
                label="بحث"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="ابحث..."
              />
              {search && <IconButton icon={X} label="مسح البحث" onClick={() => { setSearch(''); searchRef.current?.focus() }} />}
              {search && <small aria-live="polite">{visibleRows.length}</small>}
              <IconButton icon={X} label="إغلاق البحث" onClick={() => { setSearch(''); setSearchExpanded(false) }} />
            </> : <IconButton icon={Search} label="بحث" onClick={() => setSearchExpanded(true)} />}
          </div>
        </div>
      </div>

      <div className={viewsOpen ? 'airtable-grid-layout' : 'airtable-grid-layout collapsed'}>
        {viewsOpen && (
          <aside className="airtable-views-panel">
            <Popover
              className="airtable-view-create-menu"
              trigger={<ToolbarButton icon={Plus} label="إنشاء عرض" className="airtable-new-view" />}
            >
              {VIEW_TYPES.map(({ id, label, icon: Icon }) => (
                <button type="button" key={id} onClick={() => changeView(id)}><Icon size={16} strokeWidth={1.75} aria-hidden="true" />{label}</button>
              ))}
            </Popover>
            {VIEW_TYPES.map(({ id, label, icon: Icon }) => (
              <button type="button" key={id} className={viewType === id ? 'active' : undefined} onClick={() => changeView(id)}><Icon size={15} aria-hidden="true" />{label}</button>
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
          {missingViewFields.length > 0 && viewType !== 'grid' && viewType !== 'form' && (
            <div className="airtable-view-empty" role="status">
              <strong>أكمل إعداد هذا العرض</strong>
              <p>{missingViewFields.map((missing) => missing.label).join('، ')}</p>
              <button type="button" className="airtable-primary" onClick={() => void createMissingViewField(missingViewFields[0]!)}>
                إنشاء الحقل المطلوب
              </button>
            </div>
          )}

          {viewType === 'today' && (
            <div className="airtable-today-dashboard">
              <header>
                <div><h2>اليوم</h2><p>{new Intl.DateTimeFormat('ar', { dateStyle: 'full', timeZone: businessTimeZone }).format(todayNow)}</p></div>
                {(!contactsTable || !dealsTable) && <Button variant="secondary" onClick={() => void createCrmTemplate()}>
                  <UsersRound size={15} strokeWidth={1.75} aria-hidden="true" /> إنشاء قالب CRM فارغ
                </Button>}
              </header>
              <div className="airtable-today-cards">
                <section className="airtable-today-card">
                  <header><h3>متابعات متأخرة</h3><output dir="ltr">{todaySummary.overdueDeals.length}</output></header>
                  {!dealsTable
                    ? <EmptyState title="لا يوجد جدول للصفقات" description="أنشئ قالب CRM لبدء متابعة الصفقات." icon={CalendarDays} />
                    : todaySummary.overdueDeals.length
                      ? <ul>{todaySummary.overdueDeals.slice(0, 8).map((record) => {
                        const cells = isRecord(record.cells) ? record.cells : {}
                        return <li key={String(record.id)}>
                          <strong>{String(cells[String(dealsPrimary?.id ?? '')] ?? 'صفقة بلا اسم')}</strong>
                          <time dir="ltr">{formatActivityTime(cells[String(dealsNextActivity?.id ?? '')])}</time>
                        </li>
                      })}</ul>
                      : <EmptyState title="لا توجد متابعات متأخرة" description="تُحسب المتابعات من مواعيد الصفقات المحفوظة." icon={CalendarDays} />}
                </section>
                <section className="airtable-today-card">
                  <header><h3>الصفقات حسب المرحلة</h3><output dir="ltr">{liveDeals.length}</output></header>
                  {todaySummary.dealsByStage.length
                    ? <ul>{todaySummary.dealsByStage.map(({ name, count }) => <li key={name}><span>{name}</span><output dir="ltr">{count}</output></li>)}</ul>
                    : <EmptyState title="لا توجد مراحل للصفقات" description="أضف خيارات إلى حقل المرحلة لعرض التوزيع." icon={Columns3} />}
                  {todaySummary.unassignedDeals > 0 && <p className="airtable-today-unassigned">غير مصنفة <output dir="ltr">{todaySummary.unassignedDeals}</output></p>}
                  {liveDeals.length === 0 && <EmptyState title="لا توجد صفقات بعد" description="تظهر الأعداد بعد إضافة صفقات فعلية إلى الجدول." icon={Rows3} />}
                </section>
                <section className="airtable-today-card">
                  <header><h3>جهات اتصال جديدة اليوم</h3><output dir="ltr">{todaySummary.newContacts.length}</output></header>
                  {!contactsTable
                    ? <EmptyState title="لا يوجد جدول لجهات الاتصال" description="أنشئ قالب CRM لبدء تسجيل جهات الاتصال." icon={UserRound} />
                    : todaySummary.newContacts.length
                      ? <ul>{todaySummary.newContacts.slice(0, 8).map((record) => {
                        const cells = isRecord(record.cells) ? record.cells : {}
                        return <li key={String(record.id)}>
                          <strong>{String(cells[String(contactsPrimary?.id ?? '')] ?? 'سجل بلا اسم')}</strong>
                          <time dir="ltr">{formatActivityTime(record.created_at)}</time>
                        </li>
                      })}</ul>
                      : <EmptyState title="لا توجد جهات اتصال جديدة اليوم" description="يعتمد العدد على سجلات جهات الاتصال المنشأة اليوم حسب توقيت النشاط." icon={UserRound} />}
                </section>
              </div>
            </div>
          )}

          {viewType === 'grid' && (
            <>
              <div className="airtable-grid" role="table" aria-label={`جدول ${activeTable}`} style={{ minWidth: 104 + visibleFields.reduce((sum, field) => sum + field.width, 0) }}>
              <div className="airtable-grid-row airtable-grid-header" role="row" style={{ gridTemplateColumns: `64px ${visibleFields.map((field) => `${field.width}px`).join(' ')} 40px` }}>
                  <div role="columnheader" aria-label="رقم الصف"><Hash size={16} strokeWidth={1.75} aria-hidden="true" /></div>
                  {visibleFields.map((field) => {
                    const FieldIcon = AIRTABLE_FIELD_TYPES.find((item) => item.id === field.type)?.icon ?? Table2
                    return <div role="columnheader" key={field.id} draggable={field.id !== primaryFieldId} onDragStart={() => setDraggedField(field.id)} onDragOver={(event) => event.preventDefault()} onDrop={() => {
                      if (!draggedField || draggedField === field.id || draggedField === primaryFieldId || field.id === primaryFieldId) return
                      setFields((current) => {
                        const from = current.findIndex((item) => item.id === draggedField)
                        const to = current.findIndex((item) => item.id === field.id)
                        const primaryId = current.find((item) => item.isPrimary)?.id ?? current[0]?.id
                        if (from < 0 || to < 0 || current[from]?.id === primaryId || current[to]?.id === primaryId) return current
                        const next = [...current]
                        const [moved] = next.splice(from, 1)
                        next.splice(to, 0, moved)
                        return next
                      })
                      setDraggedField(null)
                    }} style={{ width: field.width, position: 'relative', ...((pinnedFields.has(field.id) || field.id === primaryFieldId) ? { position: 'sticky', insetInlineStart: pinnedOffset(field.id), zIndex: 2 } : {}) }}>
                      <span title={field.description || (field.id === primaryFieldId ? 'الحقل الأساسي لا يمكن إخفاؤه أو حذفه أو نقله.' : undefined)}><FieldIcon size={16} strokeWidth={1.75} aria-hidden="true" /> {field.name}{field.id === primaryFieldId && <small aria-label="حقل أساسي"><Star size={10} /></small>}</span>
                      <Menu
                        trigger={<IconButton icon={ChevronDown} label={`قائمة الحقل ${field.name}`} />}
                        items={[
                          { label: 'تعديل الحقل', onSelect: () => window.setTimeout(() => openFieldEditor(field), 0) },
                          {
                            label: 'إخفاء الحقل',
                            disabled: field.id === primaryFieldId,
                            onSelect: () => setHiddenFields((current) => new Set(current).add(field.id)),
                          },
                          { label: 'إعادة تسمية', onSelect: () => {
                            const name = window.prompt('اسم الحقل', field.name)?.trim()
                            if (name) setFields((current) => current.map((item) => item.id === field.id ? { ...item, name } : item))
                          } },
                          { label: pinnedFields.has(field.id) ? 'إلغاء تثبيت العمود' : 'تثبيت العمود', onSelect: () => setPinnedFields((current) => {
                            const next = new Set(current)
                            if (next.has(field.id)) next.delete(field.id); else next.add(field.id)
                            return next
                          }) },
                          {
                            label: 'نقل العمود لليسار',
                            disabled: field.id === primaryFieldId,
                            onSelect: () => setFields((current) => {
                              const index = current.findIndex((item) => item.id === field.id)
                              if (index < 2) return current
                              const next = [...current]
                              ;[next[index - 1], next[index]] = [next[index], next[index - 1]]
                              return next
                            }),
                          },
                          { label: 'تكرار الحقل', onSelect: () => {
                            const duplicate = { ...field, id: `field-${Date.now()}`, name: `${field.name} نسخة` }
                            const index = fields.findIndex((item) => item.id === field.id)
                            setFields((current) => [...current.slice(0, index + 1), duplicate, ...current.slice(index + 1)])
                            setRows((current) => current.map((row) => ({ ...row, [duplicate.id]: row[field.id] ?? '' })))
                          } },
                          {
                            label: 'حذف الحقل',
                            disabled: field.id === primaryFieldId,
                            onSelect: () => void deleteField(field),
                          },
                        ]}
                      />
                      <button type="button" className="airtable-column-resize" aria-label={`تغيير عرض ${field.name}`} onPointerDown={(event) => {
                        event.preventDefault()
                        const startX = event.clientX
                        const startWidth = field.width
                        const onMove = (moveEvent: PointerEvent) => setFields((current) => current.map((item) => item.id === field.id ? { ...item, width: Math.max(90, Math.min(600, startWidth + startX - moveEvent.clientX)) } : item))
                        const onEnd = () => {
                          window.removeEventListener('pointermove', onMove)
                          window.removeEventListener('pointerup', onEnd)
                        }
                        window.addEventListener('pointermove', onMove)
                        window.addEventListener('pointerup', onEnd, { once: true })
                      }} />
                    </div>
                  })}
                  <Popover
                    open={fieldModal}
                    onOpenChange={(open) => {
                      if (!open) {
                        setFieldModal(false)
                        setEditingFieldId(null)
                      }
                    }}
                    className="airtable-field-popover"
                    ariaLabel={editingFieldId ? 'تعديل حقل' : 'إضافة حقل'}
                    side="bottom"
                    align="start"
                    sideOffset={4}
                    trigger={<button ref={addFieldAnchorRef} type="button" className="airtable-add-column" onClick={openNewFieldEditor} aria-label="إضافة عمود"><Plus size={16} strokeWidth={1.75} /></button>}
                  >
                    <div className="airtable-field-editor" aria-label={editingFieldId ? 'تعديل الحقل' : 'إضافة حقل'}>
                      <header className="airtable-field-editor-header">
                        {fieldStep === 'configure' && !editingFieldId
                          ? <IconButton icon={ArrowRight} label="العودة لاختيار النوع" onClick={() => { setFieldStep('picker'); setFieldError('') }} />
                          : <span />}
                        <strong>{editingFieldId ? 'تعديل الحقل' : fieldStep === 'picker' ? 'حقل جديد' : 'إعداد الحقل'}</strong>
                        <IconButton icon={X} label="إغلاق" onClick={() => { setFieldModal(false); setEditingFieldId(null) }} />
                      </header>
                      {fieldStep === 'picker' && !editingFieldId ? (
                        <div className="airtable-field-picker">
                          <SearchInput
                            label="البحث عن نوع الحقل"
                            value={fieldSearch}
                            onChange={(event) => setFieldSearch(event.target.value)}
                            placeholder="ابحث عن نوع الحقل"
                          />
                          <div className="airtable-field-groups" aria-label="أنواع الحقول">
                            {searchedFieldGroups.length ? searchedFieldGroups.map((group) => (
                              <section key={group.label} aria-label={group.label}>
                                <h3>{group.label}</h3>
                                {group.types.map(({ id, label, icon: Icon, computed }) => (
                                  <button
                                    type="button"
                                    className="airtable-field-type-option"
                                    key={id}
                                    disabled={(fields.length === 0 || editingFieldId === primaryFieldId) && !PRIMARY_FIELD_TYPES.has(id)}
                                    aria-pressed={newFieldType === id}
                                    title={computed ? 'قيمة محسوبة تلقائيًا، للقراءة فقط' : undefined}
                                    onClick={() => {
                                      setNewFieldType(id)
                                      setNewFieldOptions({})
                                      setNewFieldDefaultValue('')
                                      setFieldStep('configure')
                                      setFieldError('')
                                    }}
                                  >
                                    <Icon size={16} strokeWidth={1.75} aria-hidden="true" />
                                    <span>{label}</span>
                                  </button>
                                ))}
                              </section>
                            )) : <EmptyState title="لا توجد أنواع مطابقة" description="جرّب كلمة بحث أخرى." icon={Search} />}
                          </div>
                          {fieldError && <p className="airtable-form-error" role="alert">{fieldError}</p>}
                        </div>
                      ) : (
                        <>
                          <div className="airtable-field-config">
                            <label className="airtable-field-name">اسم الحقل
                              <input autoFocus value={newFieldName} onChange={(event) => setNewFieldName(event.target.value)} placeholder="اكتب اسم الحقل" />
                            </label>
                            <div className="airtable-field-selected-type">
                              {(() => {
                                const definition = AIRTABLE_FIELD_TYPES.find((item) => item.id === newFieldType)
                                const Icon = definition?.icon ?? Table2
                                return <><Icon size={16} strokeWidth={1.75} aria-hidden="true" /><span>{FIELD_TYPE_LABELS[newFieldType] ?? definition?.label}</span></>
                              })()}
                              {!editingFieldId && <Button variant="ghost" type="button" onClick={() => { setFieldStep('picker'); setFieldError('') }}>تغيير النوع</Button>}
                            </div>
                            {conversionPreview && <p className={conversionPreview.lossy ? 'airtable-form-error' : 'airtable-computed-note'} role="status">
                              معاينة التحويل: {conversionPreview.total} قيمة · {conversionPreview.lossy ? `قد تفقد ${conversionPreview.lossy} قيمة بيانات` : 'لا يُتوقع فقد بيانات'}
                            </p>}
                            {newFieldType === 'formula' && <label>المعادلة
                              <input list="airtable-formula-suggestions" value={newFormula} onChange={(event) => setNewFormula(event.target.value)} placeholder="اكتب معادلة" dir="ltr" />
                              <datalist id="airtable-formula-suggestions">
                                {fields.map((field) => <option key={field.id} value={`{${field.name}}`} />)}
                                {Object.values(FORMULA_SIGNATURES).map((signature) => <option key={signature} value={signature} />)}
                              </datalist>
                            </label>}
                            {newFieldType === 'currency' && <label>العملة<select value={String(newFieldOptions.currency ?? 'SAR')} onChange={(event) => setNewFieldOptions((options) => ({ ...options, currency: event.target.value }))}>{['SAR', 'AED', 'KWD', 'EGP', 'USD', 'EUR'].map((currency) => <option key={currency}>{currency}</option>)}</select></label>}
                            {newFieldType === 'number' && <label>الدقة العشرية<select value={String(newFieldOptions.precision ?? 2)} onChange={(event) => setNewFieldOptions((options) => ({ ...options, precision: Number(event.target.value) }))}>{[0, 1, 2, 3, 4, 5, 6].map((precision) => <option key={precision} value={precision}>{precision}</option>)}</select></label>}
                            {newFieldType === 'percent' && <label>طريقة العرض<select value={String(newFieldOptions.display ?? 'bar')} onChange={(event) => setNewFieldOptions((options) => ({ ...options, display: event.target.value }))}><option value="bar">شريط ونسبة</option><option value="number">رقم ونسبة</option></select></label>}
                            {newFieldType === 'long_text' && <>
                              <label className="airtable-field-checkbox"><input type="checkbox" checked={Boolean(newFieldOptions.richText)} onChange={(event) => setNewFieldOptions((options) => ({ ...options, richText: event.target.checked }))} /> تفعيل تنسيق النص</label>
                              <label className="airtable-field-checkbox"><input type="checkbox" checked={Boolean(newFieldOptions.aiReady)} onChange={(event) => setNewFieldOptions((options) => ({ ...options, aiReady: event.target.checked }))} /> السماح باستخدام الحقل مع المساعد</label>
                            </>}
                            {newFieldType === 'duration' && <label>تنسيق المدة<select value={String(newFieldOptions.durationFormat ?? 'h:mm')} onChange={(event) => setNewFieldOptions((options) => ({ ...options, durationFormat: event.target.value }))}><option>h:mm</option><option>h:mm:ss</option><option>h:mm:ss.s</option></select></label>}
                            {newFieldType === 'date_time' && <label className="airtable-field-checkbox"><input type="checkbox" checked={Boolean(newFieldOptions.includeTime)} onChange={(event) => setNewFieldOptions((options) => ({ ...options, includeTime: event.target.checked }))} /> تضمين الوقت</label>}
                            {(newFieldType === 'single_select' || newFieldType === 'multi_select') && <>
                              <label>الخيارات (افصل بينها بفاصلة)<input value={String(newFieldOptions.choices ?? '')} onChange={(event) => setNewFieldOptions((options) => ({ ...options, choices: event.target.value }))} /></label>
                              <label>لون الشارات<input type="color" value={String(newFieldOptions.color ?? '#14D3FF')} onChange={(event) => setNewFieldOptions((options) => ({ ...options, color: event.target.value }))} /></label>
                            </>}
                            {newFieldType === 'rating' && <>
                              <label>أقصى تقييم<select value={String(newFieldOptions.maxRating ?? 5)} onChange={(event) => setNewFieldOptions((options) => ({ ...options, maxRating: Number(event.target.value) }))}><option value="5">1–5</option><option value="10">1–10</option></select></label>
                              <label>الرمز<select value={String(newFieldOptions.ratingIcon ?? 'star')} onChange={(event) => setNewFieldOptions((options) => ({ ...options, ratingIcon: event.target.value }))}><option value="star">نجوم</option><option value="heart">قلوب</option><option value="flag">أعلام</option></select></label>
                            </>}
                            {newFieldType === 'attachment' && <label>مصدر المرفق<select value={String(newFieldOptions.source ?? 'url')} onChange={(event) => setNewFieldOptions((options) => ({ ...options, source: event.target.value }))}><option value="url">رابط ملف</option><option value="upload">رفع ملف من الجهاز</option></select></label>}
                            {COMPUTED_FIELD_TYPES.has(newFieldType) && <p className="airtable-computed-note">يُحسب هذا الحقل تلقائيًا ولا يمكن تعديل قيمه يدويًا.</p>}
                            {newFieldType === 'barcode' && <p className="airtable-computed-note">يحفظ القيمة المكتوبة أو الممسوحة فقط؛ لا ينشئ صورة باركود.</p>}
                            {newFieldType === 'user' && <label className="airtable-field-checkbox"><input type="checkbox" checked={Boolean(newFieldOptions.multiple)} onChange={(event) => setNewFieldOptions((options) => ({ ...options, multiple: event.target.checked }))} /> تعيين عدة مستخدمين</label>}
                            {newFieldType === 'button' && <>
                              <label>نص الزر<input value={String(newFieldOptions.label ?? 'فتح')} onChange={(event) => setNewFieldOptions((options) => ({ ...options, label: event.target.value }))} /></label>
                              <label>الإجراء<select value={String(newFieldOptions.action ?? 'expand')} onChange={(event) => setNewFieldOptions((options) => ({ ...options, action: event.target.value }))}><option value="expand">فتح السجل</option><option value="url">فتح رابط</option><option value="automation">تشغيل أتمتة</option></select></label>
                              {newFieldOptions.action === 'url' && <label>الرابط<input value={String(newFieldOptions.url ?? '')} dir="ltr" onChange={(event) => setNewFieldOptions((options) => ({ ...options, url: event.target.value }))} /></label>}
                            </>}
                            {['linked_record', 'lookup', 'count', 'rollup'].includes(newFieldType) && <>
                              <label>الجدول المرتبط<select value={String(newFieldOptions.linkedTableId ?? activeTableId ?? '')} onChange={(event) => setNewFieldOptions((options) => ({ ...options, linkedTableId: event.target.value }))}>{snapshot?.tables.filter((table) => table.base_id === baseId && table.deleted_at == null).map((table) => <option key={String(table.id)} value={String(table.id)}>{String(table.name)}</option>)}</select></label>
                              {newFieldType === 'linked_record' && <>
                                <label>عدد السجلات<select value={String(newFieldOptions.cardinality ?? 'many')} onChange={(event) => setNewFieldOptions((options) => ({ ...options, cardinality: event.target.value }))}><option value="one">سجل واحد</option><option value="many">عدة سجلات</option></select></label>
                                <label className="airtable-field-checkbox"><input type="checkbox" checked={Boolean(newFieldOptions.mirror)} onChange={(event) => setNewFieldOptions((options) => ({ ...options, mirror: event.target.checked }))} /> إنشاء حقل ربط عكسي</label>
                              </>}
                              {['lookup', 'count', 'rollup'].includes(newFieldType) && <label>حقل الربط<select value={String(newFieldOptions.linkedFieldId ?? '')} onChange={(event) => setNewFieldOptions((options) => ({ ...options, linkedFieldId: event.target.value }))}>{fields.filter((field) => field.type === 'linked_record').map((field) => <option key={field.id} value={field.id}>{field.name}</option>)}</select></label>}
                              {newFieldType === 'lookup' && <label>الحقل المطلوب<select value={String(newFieldOptions.lookupFieldId ?? '')} onChange={(event) => setNewFieldOptions((options) => ({ ...options, lookupFieldId: event.target.value }))}>{fields.map((field) => <option key={field.id} value={field.id}>{field.name}</option>)}</select></label>}
                              {newFieldType === 'rollup' && <>
                                <label>الحقل المطلوب<select value={String(newFieldOptions.rollupFieldId ?? '')} onChange={(event) => setNewFieldOptions((options) => ({ ...options, rollupFieldId: event.target.value }))}>{fields.map((field) => <option key={field.id} value={field.id}>{field.name}</option>)}</select></label>
                                <label>الحساب<select value={String(newFieldOptions.operation ?? 'SUM')} onChange={(event) => setNewFieldOptions((options) => ({ ...options, operation: event.target.value }))}>{['SUM', 'AVG', 'MIN', 'MAX', 'COUNT', 'ARRAYJOIN'].map((operation) => <option key={operation}>{operation}</option>)}</select></label>
                              </>}
                            </>}
                            <button type="button" className="airtable-field-advanced-toggle" aria-expanded={fieldAdvancedOpen} onClick={() => setFieldAdvancedOpen((open) => !open)}>
                              <ChevronDown size={16} strokeWidth={1.75} aria-hidden="true" />
                              وصف وقيمة افتراضية
                            </button>
                            {fieldAdvancedOpen && <div className="airtable-field-advanced">
                              <label>الوصف<input value={newFieldDescription} onChange={(event) => setNewFieldDescription(event.target.value)} placeholder="وصف اختياري" /></label>
                              {!COMPUTED_FIELD_TYPES.has(newFieldType) && <label>القيمة الافتراضية
                                {newFieldType === 'checkbox' ? <select value={newFieldDefaultValue} onChange={(event) => setNewFieldDefaultValue(event.target.value)}><option value="">بدون قيمة افتراضية</option><option value="true">محدد</option><option value="false">غير محدد</option></select>
                                  : <input type={['number', 'currency', 'percent'].includes(newFieldType) ? 'number' : newFieldType === 'date_time' ? 'date' : 'text'} dir={['phone', 'email', 'url', 'number', 'currency', 'percent', 'date_time'].includes(newFieldType) ? 'ltr' : undefined} value={newFieldDefaultValue} onChange={(event) => setNewFieldDefaultValue(event.target.value)} />}</label>}
                            </div>}
                            {fieldError && <p className="airtable-form-error" role="alert">{fieldError}</p>}
                          </div>
                          <footer className="airtable-field-editor-footer">
                            <Button variant="secondary" type="button" onClick={() => { setFieldModal(false); setEditingFieldId(null) }}>إلغاء</Button>
                            <Button variant="primary" type="button" className="airtable-primary" onClick={addField} disabled={!newFieldName.trim() || (newFieldType === 'formula' && !newFormula.trim())}>{editingFieldId ? 'حفظ الحقل' : 'إنشاء'}</Button>
                          </footer>
                        </>
                      )}
                    </div>
                  </Popover>
                </div>
                {groupedRows.map((item) => item.kind === 'group'
                  ? <div className="airtable-group-heading" key={item.key} style={{ gridColumn: '1 / -1', paddingInlineStart: `${item.depth * 18}px` }}>
                    <button type="button" onClick={() => setCollapsedGroups((current) => {
                      const next = new Set(current)
                      if (next.has(item.key)) next.delete(item.key); else next.add(item.key)
                      return next
                    })}>{collapsedGroups.has(item.key) ? <ChevronRight size={13} /> : <ChevronDown size={13} />} {fields.find((field) => field.id === item.fieldId)?.name}: {item.value} <span>{item.count}</span></button>
                  </div>
                  : (() => {
                    const row = item.row
                    const rowIndex = visibleRows.findIndex((item) => item.id === row.id)
                    return <div className={selected.has(row.id) ? 'airtable-grid-row selected-row' : 'airtable-grid-row'} role="row" tabIndex={0} key={row.id} style={{
                      gridTemplateColumns: `64px ${visibleFields.map((field) => `${field.width}px`).join(' ')}`,
                      borderInlineStartColor: rowColor ? (statusStyles[String(row[rowColor])] ? `var(--status-${statusStyles[String(row[rowColor])]})` : 'var(--at-line)') : undefined,
                    }}
                      onContextMenu={(event) => {
                        event.preventDefault()
                        openRowContextMenu(row, event.clientX, event.clientY)
                      }}
                      onKeyDown={(event) => {
                        if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return
                        event.preventDefault()
                        const bounds = event.currentTarget.getBoundingClientRect()
                        openRowContextMenu(row, bounds.left, bounds.top + bounds.height / 2)
                      }}>
                      <div role="cell" className="airtable-row-controls">
                        <span className="airtable-row-number">{rowIndex + 1}</span>
                        <input className="airtable-row-checkbox" type="checkbox" checked={selected.has(row.id)} onChange={() => toggleRow(row.id)} aria-label={`تحديد الصف ${rowIndex + 1}`} />
                        <button type="button" className="airtable-expand" onClick={() => setExpandedRow(row)} aria-label={`فتح السجل ${rowIndex + 1}`} title="فتح السجل"><ExternalLink size={16} strokeWidth={1.75} /></button>
                      </div>
                      {visibleFields.map((field) => (
                        <div
                          role="cell"
                          key={field.id}
                          className={selectedCell?.rowId === row.id && selectedCell.fieldId === field.id ? 'airtable-cell selected-cell' : 'airtable-cell'}
                          style={{ width: field.width, ...((pinnedFields.has(field.id) || field.id === primaryFieldId) ? { position: 'sticky', insetInlineStart: pinnedOffset(field.id), zIndex: 1, background: 'inherit' } : {}) }}
                          onClick={() => setSelectedCell({ rowId: row.id, fieldId: field.id })}
                        >
                          {['single_line_text', 'number', 'phone', 'currency', 'percent', 'date_time', 'email', 'url', 'duration', 'barcode'].includes(field.type) ? (
                            <div className="airtable-cell-editor">{fieldRegistry[field.type].editor(
                              row[field.id],
                              (value) => updateRow(row.id, field.id, value),
                              registryOptions(field, `${field.name} ${rowIndex + 1}`),
                            )}
                              {field.type === 'percent' && <i className="airtable-cell-percent" aria-hidden="true" style={{ width: `${Math.max(0, Math.min(100, Number(row[field.id]) || 0))}%` }} />}
                              {field.type === 'phone' && Boolean(row[field.id]) && <a href={`https://wa.me/${String(row[field.id]).replace(/\D/g, '')}`} target="_blank" rel="noreferrer" aria-label={`فتح واتساب ${field.name}`}>WA</a>}
                              {field.type === 'email' && Boolean(row[field.id]) && <a href={`mailto:${String(row[field.id])}`} aria-label={`إرسال بريد ${field.name}`}><ExternalLink size={12} /></a>}
                              {field.type === 'url' && safeWebUrl(row[field.id]) && <a href={safeWebUrl(row[field.id]) ?? undefined} target="_blank" rel="noreferrer" aria-label={`فتح ${field.name}`}><ExternalLink size={12} /></a>}
                            </div>
                          ) : field.type === 'long_text' ? (
                            <div className="airtable-cell-editor">{fieldRegistry[field.type].editor(row[field.id], (value) => updateRow(row.id, field.id, value), registryOptions(field, `${field.name} ${rowIndex + 1}`))}</div>
                          ) : field.type === 'single_select' ? (
                            <select className="airtable-inline-select" style={{ color: String(field.options?.color ?? ''), backgroundColor: field.options?.color ? `color-mix(in srgb, ${String(field.options.color)} 16%, transparent)` : undefined }} aria-label={`${field.name} ${rowIndex + 1}`} value={String(row[field.id] ?? '')} onChange={(event) => updateRow(row.id, field.id, event.target.value)}>
                              <option value="">اختر قيمة</option>
                              {String(field.options?.choices ?? '').split(',').map((option) => option.trim()).filter(Boolean).map((option) => <option key={option}>{option}</option>)}
                            </select>
                          ) : field.type === 'multi_select' ? (
                            <select className="airtable-inline-select" aria-label={`${field.name} ${rowIndex + 1}`} multiple value={Array.isArray(row[field.id]) ? (row[field.id] as unknown[]).map(String) : []} onChange={(event) => updateRow(row.id, field.id, Array.from(event.target.selectedOptions, (option) => option.value))}>
                              {String(field.options?.choices ?? '').split(',').map((option) => option.trim()).filter(Boolean).map((option) => <option key={option}>{option}</option>)}
                            </select>
                          ) : field.type === 'user' ? (
                            <span className="airtable-empty-value" aria-label={`${field.name}: لا يوجد مستخدمون متاحون`}>لا يوجد مستخدمون متاحون</span>
                          ) : field.type === 'linked_record' ? (
                            renderCell(row, field)
                          ) : renderCell(row, field)}
                        </div>
                      ))}
                    </div>
                  })())}
                {rows.length === 0 && <div className="airtable-grid-empty">
                  <EmptyState
                    title="لا توجد سجلات بعد"
                    description="أضف أول سجل للبدء في استخدام هذا الجدول."
                    icon={Rows3}
                    action={<Button variant="primary" className="airtable-primary" onClick={() => void addRow()}>إضافة أول سجل</Button>}
                  />
                </div>}
                <div className="airtable-grid-row airtable-add-row">
                  <button type="button" onClick={() => void addRow()}><Plus size={14} /> إضافة صف</button>
                </div>
                <div className="airtable-summary-row" style={{ gridTemplateColumns: `64px ${visibleFields.map((field) => `${field.width}px`).join(' ')} 40px` }}>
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

          {viewType === 'kanban' && missingViewFields.length === 0 && (
            <div className="airtable-kanban">
              {!visibleRows.length
                ? <EmptyState title="لا توجد سجلات في اللوحة" description="أضف سجلاً إلى الجدول لبدء استخدام عرض كانبان." icon={Columns3} />
                : !kanbanStatuses.length
                  ? <EmptyState title="لا توجد خيارات للأعمدة" description="أضف خيارات إلى حقل الاختيار لإعداد أعمدة اللوحة." icon={Columns3} />
                  : kanbanStatuses.map((status) => {
                const statusRows = visibleRows.filter((row) => String(row[kanbanStatusField] ?? '') === status)
                  const total = kanbanValueField
                    ? statusRows.reduce((sum, row) => sum + (Number(row[kanbanValueField.id]) || 0), 0)
                    : null
                return <section key={status} onDragOver={(event) => event.preventDefault()} onDrop={() => {
                  if (draggedKanbanRow) updateRow(draggedKanbanRow, kanbanStatusField, status)
                  setDraggedKanbanRow(null)
                }}>
                    <header><strong>{status}</strong><span>{statusRows.length}{total === null ? '' : ` · ${formatCurrency(total)}`}</span></header>
                  {statusRows.map((row) => (
                    <button type="button" className="airtable-kanban-card" draggable key={row.id} onDragStart={() => setDraggedKanbanRow(row.id)} onClick={() => setExpandedRow(row)}>
                        <strong>{String(row[primaryFieldId ?? ''] ?? 'بدون اسم')}</strong>
                        {kanbanValueField && row[kanbanValueField.id] != null && <span dir="ltr">{formatCurrency(row[kanbanValueField.id])}</span>}
                        {kanbanOwnerField && row[kanbanOwnerField.id] != null && <span>{String(row[kanbanOwnerField.id])}</span>}
                        {kanbanNextActivityField && row[kanbanNextActivityField.id] != null
                          && <span dir="ltr">{formatActivityTime(row[kanbanNextActivityField.id])}</span>}
                        <span className={`airtable-status-pill ${statusStyles[status] ?? 'blue'}`}>{status}</span>
                    </button>
                  ))}
                  <button type="button" className="airtable-kanban-add" onClick={() => void addRow()}><Plus size={14} /> إضافة بطاقة</button>
                </section>
              })}
            </div>
          )}
          {viewType === 'calendar' && missingViewFields.length === 0 && (
            <div className="airtable-calendar">
              {!visibleRows.length ? <EmptyState title="لا توجد سجلات في التقويم" description="أضف سجلاً بتاريخ لعرضه هنا." icon={CalendarDays} /> : <>
              <header>
                <button type="button" aria-label="الفترة السابقة" onClick={() => setCalendarMonthOffset((offset) => offset + (calendarMode === 'week' ? 0 : -1))}><ChevronRight size={14} /></button>
                <strong>{new Intl.DateTimeFormat('ar', { month: 'long', year: 'numeric' }).format(calendarMonth)}</strong>
                <button type="button" onClick={() => setCalendarMonthOffset(0)}>اليوم</button>
                <button type="button" aria-label="الفترة التالية" onClick={() => setCalendarMonthOffset((offset) => offset + (calendarMode === 'week' ? 0 : 1))}><ChevronRight size={14} /></button>
                <button type="button" className={calendarMode === 'month' ? 'active' : ''} onClick={() => { setCalendarMode('month'); setViewSettings((current) => ({ ...current, calendarMode: 'month' })) }}>شهر</button>
                <button type="button" className={calendarMode === 'week' ? 'active' : ''} onClick={() => { setCalendarMode('week'); setViewSettings((current) => ({ ...current, calendarMode: 'week' })) }}>أسبوع</button>
              </header>
              <div className="airtable-calendar-grid">
                {calendarDays.map((date) => {
                  const dateKey = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
                  const dateFieldId = viewSettings.dateFieldId ?? fields.find((field) => field.type === 'date_time')?.id
                  const events = visibleRows.filter((row) => dateFieldId ? String(row[dateFieldId] ?? '').slice(0, 10) === dateKey : false)
                  return <div key={dateKey} className={date.getMonth() === calendarMonth.getMonth() ? undefined : 'outside-month'}>
                    <button type="button" className="airtable-calendar-day" onClick={() => addRow(dateKey)}>{date.getDate()}</button>
                    {events.map((row) => <button type="button" key={row.id} onClick={() => setExpandedRow(row)}>{String(row.name)}</button>)}
                  </div>
                })}
              </div>
              </>}
            </div>
          )}
          {viewType === 'gallery' && missingViewFields.length === 0 && <div className="airtable-gallery">{!visibleRows.length
            ? <EmptyState title="لا توجد سجلات في المعرض" description="أضف سجلاً لعرضه كبطاقة." icon={Image} />
            : visibleRows.map((row) => (
            (() => {
              const coverField = fields.find((field) => field.type === 'attachment')
              const cover = coverField ? String(row[coverField.id] ?? '') : ''
              return <button type="button" key={row.id} onClick={() => setExpandedRow(row)}>
                {cover && safeWebUrl(cover)
                  ? <img className="airtable-gallery-cover" src={safeWebUrl(cover) ?? undefined} alt="" />
                  : <div className="airtable-gallery-cover"><Image size={16} strokeWidth={1.75} aria-hidden="true" /></div>}
                <strong>{String(row.name ?? 'سجل')}</strong>
                {visibleFields.filter((field) => !['attachment'].includes(field.type)).slice(0, 3).map((field) =>
                  <span key={field.id}>{String(row[field.id] ?? '')}</span>)}
              </button>
            })()
          ))}</div>}
          {viewType === 'timeline' && missingViewFields.length === 0 && <div className="airtable-timeline">{visibleRows.length
            ? visibleRows.map((row) => <div key={row.id}><span>{String(row.date)}</span><button type="button" onClick={() => setExpandedRow(row)}>{String(row.name)}<i /></button></div>)
            : <EmptyState title="لا توجد سجلات في الخط الزمني" description="أضف سجلاً وحدد تاريخاً لعرضه هنا." icon={ArrowLeftRight} />}</div>}
          {viewType === 'gantt' && missingViewFields.length === 0 && <div className="airtable-gantt">
            {!visibleRows.length ? <EmptyState title="لا توجد سجلات في مخطط جانت" description="أضف سجلاً إلى الجدول لبدء التخطيط." icon={BarChart3} /> : <>
            <header><strong>السجل</strong><span>الجدول الزمني للمراحل</span></header>
            {visibleRows.map((row, index) => <button type="button" key={row.id} onClick={() => setExpandedRow(row)}>
              <span>{String(row.name ?? `سجل ${index + 1}`)}</span><i style={{ insetInlineStart: `${index * 8}%`, width: `${Math.max(12, 42 - index * 3)}%` }} /><small>{String(row.date ?? '')}</small>
            </button>)}
            </>}
          </div>}
          {viewType === 'list' && missingViewFields.length === 0 && <div className="airtable-hierarchy-list">
            <header><strong>القائمة الهرمية</strong><button type="button" onClick={() => void addRow()}><Plus size={14} /> إضافة سجل رئيسي</button></header>
            {!visibleRows.length
              ? <EmptyState title="لا توجد سجلات في القائمة" description="أضف سجلاً رئيسياً للبدء." icon={List} />
              : (visibleRows.filter((row) => parentIds(row).length === 0).length
              ? visibleRows.filter((row) => parentIds(row).length === 0)
              : visibleRows).map((row) => renderHierarchyRow(row, 0, new Set()))}
          </div>}
          {viewType === 'map' && missingViewFields.length === 0 && (
            <div className="airtable-map">
              {(() => {
                const locationField = fields.find((field) => field.type === 'single_line_text' && /موقع|مدينة|location|city/i.test(field.name))
                  ?? fields.find((field) => field.type === 'single_line_text')
                const located = visibleRows.flatMap((row) => {
                  if (!locationField) return []
                  const coordinates = parseLocationCoordinates(row[locationField.id])
                  return coordinates ? [{ row, coordinates }] : []
                })
                return located.length ? <>
                  <div className="airtable-map-canvas" aria-label="خريطة السجلات">
                    {located.map(({ row, coordinates }, index) => (
                      <button type="button" key={row.id} onClick={() => setExpandedRow(row)}
                        style={{ insetInlineEnd: `${50 + ((coordinates.longitude + 180) / 360 - 0.5) * 70}%`, top: `${50 - ((coordinates.latitude + 90) / 180 - 0.5) * 70}%` }}>
                        {String(row.name ?? `سجل ${index + 1}`)}
                      </button>
                    ))}
                  </div>
                  <aside>
                    {located.map(({ row }) => <button type="button" key={row.id} onClick={() => setExpandedRow(row)}>
                      <strong>{String(row.name ?? 'سجل')}</strong>
                      <small>{String(row[locationField?.id ?? ''] ?? '')}</small>
                    </button>)}
                  </aside>
                </> : <div className="airtable-view-empty" role="status">
                  <MapPin size={22} aria-hidden="true" />
                  <strong>لا توجد مواقع على الخريطة</strong>
                  <p>أضف إحداثيات بصيغة «خط عرض، خط طول» في حقل الموقع.</p>
                </div>
              })()}
            </div>
          )}
          {viewType === 'form' && <div className="airtable-view-form">
            <h2>نموذج {activeTable}</h2><p>أدخل البيانات لإضافة سجل جديد إلى هذا الجدول.</p>
            {fields.filter((field) => !COMPUTED_FIELD_TYPES.has(field.type)).map((field) => <label key={field.id}>{field.name}<input aria-label={field.name} dir={['phone', 'email', 'url', 'currency', 'number'].includes(field.type) ? 'ltr' : undefined} onChange={(event) => setFormValues((current) => ({ ...current, [field.id]: event.target.value }))} /></label>)}
            <button type="button" className="airtable-primary" onClick={() => { addRecordFromForm(); setFormValues({}) }}>إضافة سجل</button>
          </div>}

        </div>
      </div>

      {trashOpen && (
        <aside className="airtable-trash-drawer" aria-label="سلة المحذوفات">
          <header><strong><Trash2 size={15} /> السلة واللقطات</strong><button type="button" aria-label="إغلاق" onClick={() => setTrashOpen(false)}><X size={15} /></button></header>
          <h3>السجلات والجداول المحذوفة</h3>
          {(snapshot?.records ?? []).filter((record) => record.deleted_at != null).map((record) => (
            <button type="button" key={String(record.id)} onClick={() => void executeAirtableOperation(storeContext, 'restore_at_record', {
              p_record_id: String(record.id),
            }, baseId).then(() => void refreshSnapshot())}>
              <RotateCcw size={13} /> استعادة سجل
            </button>
          ))}
          {(snapshot?.tables ?? []).filter((table) => table.deleted_at != null).map((table) => (
            <button type="button" key={String(table.id)} onClick={() => void executeAirtableOperation(storeContext, 'restore_at_table', {
              p_table_id: String(table.id),
            }, baseId).then(() => void refreshSnapshot())}>
              <RotateCcw size={13} /> استعادة جدول
            </button>
          ))}
          <h3>لقطات القاعدة</h3>
          <button type="button" onClick={() => {
            const name = window.prompt('اسم اللقطة')
            if (name) void executeAirtableOperation(storeContext, 'create_at_snapshot', { p_base_id: baseId, p_name: name }, baseId)
          }}><Camera size={13} /> إنشاء لقطة</button>
        </aside>
      )}

      <Dialog
        open={Boolean(expandedRow)}
        onOpenChange={(open) => { if (!open) setExpandedRow(null) }}
        title="تفاصيل السجل"
        className="airtable-record-dialog"
        showCloseButton={false}
      >
        {expandedRow && (
          <div className="airtable-record-modal">
            <header><strong>{String((primaryFieldId && expandedRow[primaryFieldId]) || 'سجل جديد')}</strong><button type="button" aria-label="إغلاق" onClick={() => setExpandedRow(null)}><X size={15} /></button></header>
            <div className="airtable-record-layout">
              <div className="airtable-record-fields">{fields.map((field) => {
                const commitRecordValue = (value: unknown) => {
                  updateRow(expandedRow.id, field.id, value)
                  setExpandedRow((current) => current ? { ...current, [field.id]: value, updatedAt: new Date().toISOString() } : current)
                }
                return <label key={field.id}><span>{field.name}</span>
                  {field.type === 'linked_record' ? renderCell(expandedRow, field)
                    : COMPUTED_FIELD_TYPES.has(field.type) ? <output dir={['number', 'currency', 'percent', 'duration', 'date_time', 'created_time', 'last_modified_time'].includes(field.type) ? 'ltr' : undefined}>{String(expandedRow[field.id] ?? (field.type === 'created_time' ? expandedRow.createdAt : field.type === 'last_modified_time' ? expandedRow.updatedAt : 'يُحسب تلقائياً'))}</output>
                    : field.type === 'checkbox' ? <input type="checkbox" checked={Boolean(expandedRow[field.id])} onChange={(event) => commitRecordValue(event.target.checked)} />
                      : field.type === 'single_select' ? <select value={String(expandedRow[field.id] ?? '')} onChange={(event) => commitRecordValue(event.target.value)}>
                        <option value="">اختر قيمة</option>{String(field.options?.choices ?? '').split(',').map((item) => item.trim()).filter(Boolean).map((item) => <option key={item}>{item}</option>)}</select>
                        : field.type === 'user' ? <span className="airtable-empty-value">لا يوجد مستخدمون متاحون</span>
                        : field.type === 'long_text' ? <textarea value={String(expandedRow[field.id] ?? '')} onChange={(event) => commitRecordValue(event.target.value)} />
                          : <input type={field.type === 'number' || field.type === 'currency' || field.type === 'percent' ? 'number' : field.type === 'date_time' ? (field.options?.includeTime ? 'datetime-local' : 'date') : field.type === 'email' ? 'email' : field.type === 'url' ? 'url' : 'text'} value={String(expandedRow[field.id] ?? '')} dir={['phone', 'email', 'url', 'number', 'currency', 'percent', 'date_time', 'duration'].includes(field.type) ? 'ltr' : undefined} onChange={(event) => commitRecordValue(['number', 'percent'].includes(field.type) ? Number(event.target.value) : event.target.value)} />}
                </label>
              })}</div>
              <aside className="airtable-record-activity">
                <h3>النشاط وسجل التعديلات</h3>
                <div className="airtable-record-activity-list" aria-live="polite">
                  {[
                    ...(snapshot?.comments ?? [])
                      .filter((comment) => comment.record_id === expandedRow.id && comment.deleted_at == null)
                      .map((comment) => ({
                        id: String(comment.id),
                        kind: String(comment.activity_type ?? 'comment'),
                        body: String(comment.body ?? ''),
                        createdAt: comment.created_at,
                      })),
                    ...(snapshot?.operations ?? [])
                      .filter((operation) => operation.entity_type === 'at_records' && operation.entity_id === expandedRow.id)
                      .map((operation) => ({
                        id: String(operation.id),
                        kind: 'change',
                        body: recordChangeDescription(operation, fields),
                        createdAt: operation.created_at,
                      })),
                  ]
                    .sort((left, right) => String(right.createdAt ?? '').localeCompare(String(left.createdAt ?? '')))
                    .slice(0, 20)
                    .map((activity) => (
                      <article className="airtable-record-activity-item" key={activity.id}>
                        <strong>{activity.kind === 'note' ? 'ملاحظة' : activity.kind === 'call' ? 'مكالمة' : activity.kind === 'comment' ? 'تعليق' : 'تغيير'}</strong>
                        <p>{activity.body}</p>
                        <time dir="ltr">{formatActivityTime(activity.createdAt)}</time>
                      </article>
                    ))}
                  {!(snapshot?.comments ?? []).some((comment) => comment.record_id === expandedRow.id && comment.deleted_at == null)
                    && !(snapshot?.operations ?? []).some((operation) => operation.entity_type === 'at_records' && operation.entity_id === expandedRow.id)
                    && <EmptyState title="لا يوجد نشاط بعد" description="ستظهر هنا الملاحظات والتعليقات وتغييرات السجل المحفوظة." icon={MessageSquare} />}
                </div>
                <label className="airtable-record-activity-type">نوع النشاط
                  <select value={recordActivityType} onChange={(event) => {
                    const value = event.target.value
                    if (value === 'note' || value === 'call' || value === 'comment') setRecordActivityType(value)
                  }}>
                    <option value="note">ملاحظة</option>
                    <option value="call">مكالمة</option>
                    <option value="comment">تعليق</option>
                  </select>
                </label>
                <input
                  ref={activityInputRef}
                  aria-label="ملاحظة جديدة"
                  placeholder="اكتب ملاحظة أو تفاصيل المكالمة"
                  value={recordNote}
                  onChange={(event) => setRecordNote(event.target.value)}
                />
                <button type="button" disabled={!recordNote.trim() || activitySaving} onClick={() => void addRecordActivity()}>
                  {activitySaving ? 'جارٍ الحفظ…' : recordActivityType === 'call' ? 'تسجيل المكالمة' : recordActivityType === 'comment' ? 'إضافة تعليق' : 'إضافة ملاحظة'}
                </button>
              </aside>
            </div>
          </div>
        )}
      </Dialog>

      <DropdownMenuPrimitive.Root
        open={rowContextMenu !== null}
        onOpenChange={(open) => { if (!open) setRowContextMenu(null) }}
        dir="ltr"
      >
        <DropdownMenuPrimitive.Trigger asChild>
          <button
            type="button"
            aria-hidden="true"
            tabIndex={-1}
            className="airtable-row-context-anchor"
            style={{
              left: rowContextMenu?.x ?? -2,
              top: rowContextMenu?.y ?? -2,
            }}
          />
        </DropdownMenuPrimitive.Trigger>
        <DropdownMenuPrimitive.Portal>
          <DropdownMenuPrimitive.Content
            className="ui-menu-content airtable-row-context-menu"
            side="bottom"
            align="start"
            sideOffset={0}
            collisionPadding={8}
            avoidCollisions
            style={{ direction: 'rtl' }}
          >
            {rowContextMenu && <>
              <DropdownMenuPrimitive.Item className="ui-menu-item" onSelect={() => setExpandedRow(rowContextMenu.row)}>
                <Maximize2 size={16} strokeWidth={1.75} aria-hidden="true" /><span>توسيع السجل</span>
              </DropdownMenuPrimitive.Item>
              <DropdownMenuPrimitive.Separator className="ui-menu-separator" />
              <DropdownMenuPrimitive.Item className="ui-menu-item" onSelect={() => {
                const index = rows.findIndex((row) => row.id === rowContextMenu.row.id)
                void createRowAt(Math.max(0, index))
              }}>
                <ListPlus size={16} strokeWidth={1.75} aria-hidden="true" /><span>إدراج سجل قبله</span>
              </DropdownMenuPrimitive.Item>
              <DropdownMenuPrimitive.Item className="ui-menu-item" onSelect={() => {
                const index = rows.findIndex((row) => row.id === rowContextMenu.row.id)
                void createRowAt(Math.max(0, index) + 1)
              }}>
                <ListPlus size={16} strokeWidth={1.75} aria-hidden="true" /><span>إدراج سجل بعده</span>
              </DropdownMenuPrimitive.Item>
              <DropdownMenuPrimitive.Item className="ui-menu-item" onSelect={() => {
                const index = rows.findIndex((row) => row.id === rowContextMenu.row.id)
                void createRowAt(Math.max(0, index) + 1, rowContextMenu.row)
              }}>
                <Copy size={16} strokeWidth={1.75} aria-hidden="true" /><span>تكرار السجل</span>
              </DropdownMenuPrimitive.Item>
              <DropdownMenuPrimitive.Separator className="ui-menu-separator" />
              <DropdownMenuPrimitive.Item className="ui-menu-item" onSelect={() => {
                setRecordActivityType('comment')
                setExpandedRow(rowContextMenu.row)
                focusActivityOnOpenRef.current = true
              }}>
                <MessageSquare size={16} strokeWidth={1.75} aria-hidden="true" /><span>إضافة تعليق</span>
              </DropdownMenuPrimitive.Item>
              <DropdownMenuPrimitive.Item className="ui-menu-item" onSelect={() => {
                const url = new URL(window.location.href)
                url.hash = `record=${rowContextMenu.row.id}`
                void navigator.clipboard.writeText(url.toString()).then(() => setImportError('تم نسخ رابط السجل.'))
                  .catch(() => setImportError('تعذّر نسخ الرابط إلى الحافظة.'))
              }}>
                <Link2 size={16} strokeWidth={1.75} aria-hidden="true" /><span>نسخ رابط السجل</span>
              </DropdownMenuPrimitive.Item>
              <DropdownMenuPrimitive.Item className="ui-menu-item" onSelect={() => {
                void navigator.clipboard.writeText(rowContextMenu.row.id).then(() => setImportError('تم نسخ معرّف السجل.'))
                  .catch(() => setImportError('تعذّر نسخ المعرّف إلى الحافظة.'))
              }}>
                <Fingerprint size={16} strokeWidth={1.75} aria-hidden="true" /><span>نسخ معرّف السجل</span>
              </DropdownMenuPrimitive.Item>
              <DropdownMenuPrimitive.Separator className="ui-menu-separator" />
              <DropdownMenuPrimitive.Item
                className="ui-menu-item ui-menu-item-danger"
                onSelect={() => void deleteContextRow(rowContextMenu.row)}
              >
                <Trash2 size={16} strokeWidth={1.75} aria-hidden="true" /><span>حذف السجل</span>
              </DropdownMenuPrimitive.Item>
            </>}
          </DropdownMenuPrimitive.Content>
        </DropdownMenuPrimitive.Portal>
      </DropdownMenuPrimitive.Root>
    </section>
  )
}
