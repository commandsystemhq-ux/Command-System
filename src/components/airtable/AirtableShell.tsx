import { lazy, Suspense, useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react'
import {
  ChevronDown,
  Command,
  Copy,
  Database,
  Download,
  Moon,
  Plus,
  Settings,
  Share2,
  Sparkles,
  Sun,
  Upload,
  Undo2,
  Redo2,
  RotateCw,
  X,
} from 'lucide-react'
import type { CommandSystem } from '../../lib/app/useCommandSystem'
import { Button, Dialog, IconButton, Menu, Tabs } from '../ui'
const DataGridView = lazy(() => import('./DataGridView').then((module) => ({ default: module.DataGridView })))
const AutomationsTab = lazy(() => import('./AutomationsTab').then((module) => ({ default: module.AutomationsTab })))
const InterfacesTab = lazy(() => import('./InterfacesTab').then((module) => ({ default: module.InterfacesTab })))
const FormsTab = lazy(() => import('./FormsTab').then((module) => ({ default: module.FormsTab })))
const AssistantDrawer = lazy(() => import('./AssistantDrawer').then((module) => ({ default: module.AssistantDrawer })))
const ApiDocsDialog = lazy(() => import('./ApiDocsDialog').then((module) => ({ default: module.ApiDocsDialog })))
import {
  executeAirtableOperation,
  loadAirtableSnapshot,
  readAirtableHistoryState,
  type AirtableSnapshot,
  type AirtableStoreContext,
} from '../../lib/airtable/store'
import './airtable.css'
import '../ui/tokens.css'

type TopTab = 'data' | 'automations' | 'interfaces' | 'forms'
type Workspace = { id: string; name: string }
type Base = { id: string; name: string; workspaceId: string; color: string; icon: string }
const DEFAULT_TABLES: string[] = []
const LEGACY_SAMPLE_TABLES = ['العملاء', 'الشركات', 'المهام', 'الحجوزات', 'الطلبات']
const baseTablesKey = (baseId: string) => `command-system:airtable:tables:v1:${baseId}`
const baseGridKey = (baseId: string, table: string) => `command-system:airtable:grid:v2:${encodeURIComponent(baseId)}:${encodeURIComponent(table)}`
const baseFieldsKey = (baseId: string, table: string) => `command-system:airtable:fields:v1:${encodeURIComponent(baseId)}:${encodeURIComponent(table)}`

function rowText(row: Record<string, unknown>, key: string, fallback: string): string {
  return typeof row[key] === 'string' ? row[key] as string : fallback
}

function safeWorkspaceErrorCode(error: unknown): string {
  if (error instanceof TypeError) return 'API_UNREACHABLE'
  if (!(error instanceof Error) || !/^[A-Z0-9_:-]{1,80}$/.test(error.message)) return 'UNKNOWN_ERROR'
  return error.message
}

function formatWorkspaceDiagnostic(code: string): string {
  const responseFailure = /^API_REQUEST_FAILED:HTTP_(\d{3})_([A-Z0-9_]+)$/.exec(code)
  if (responseFailure) {
    return `API_REQUEST_FAILED · HTTP ${responseFailure[1]} · ${responseFailure[2].replaceAll('_', ' ')}`
  }
  if (code === 'API_UNREACHABLE') return 'API_REQUEST_FAILED · API UNREACHABLE'
  return code
}

const TOP_TABS: ReadonlyArray<{ id: TopTab; label: string }> = [
  { id: 'data', label: 'البيانات' },
  { id: 'automations', label: 'الأتمتة' },
  { id: 'interfaces', label: 'الواجهات' },
  { id: 'forms', label: 'النماذج' },
]
const TOP_TAB_ITEMS = TOP_TABS.map(({ id, label }) => ({ value: id, label, content: null }))

export interface AirtableShellProps {
  system: CommandSystem
  onReturnToTrial?: () => void
}

export function AirtableShell({ system, onReturnToTrial }: AirtableShellProps) {
  const [tab, setTab] = useState<TopTab>('data')
  const [activeBaseId, setActiveBaseId] = useState(() => {
    if (typeof window === 'undefined') return 'base-default'
    return window.localStorage.getItem('command-system:airtable:active-base:v1') ?? 'base-default'
  })
  const [workspaces, setWorkspaces] = useState<Workspace[]>(() => {
    if (typeof window === 'undefined') return [{ id: 'workspace-default', name: 'مساحة العمل' }]
    try {
      const saved = window.localStorage.getItem('command-system:airtable:workspaces:v1')
      return saved ? JSON.parse(saved) as Workspace[] : [{ id: 'workspace-default', name: 'مساحة العمل' }]
    } catch {
      return [{ id: 'workspace-default', name: 'مساحة العمل' }]
    }
  })
  const [bases, setBases] = useState<Base[]>(() => {
    if (typeof window === 'undefined') return [{ id: 'base-default', name: 'اسم الشركة', workspaceId: 'workspace-default', color: '#14D3FF', icon: 'grid' }]
    try {
      const saved = window.localStorage.getItem('command-system:airtable:bases:v1')
      if (saved) return JSON.parse(saved) as Base[]
      const name = window.localStorage.getItem('command-system:airtable-base') ?? 'اسم الشركة'
      return [{ id: 'base-default', name, workspaceId: 'workspace-default', color: '#14D3FF', icon: 'grid' }]
    } catch {
      return [{ id: 'base-default', name: 'اسم الشركة', workspaceId: 'workspace-default', color: '#14D3FF', icon: 'grid' }]
    }
  })
  const [activeWorkspaceId, setActiveWorkspaceId] = useState(() => bases.find((base) => base.id === activeBaseId)?.workspaceId ?? 'workspace-default')
  const [tables, setTables] = useState<string[]>(() => {
    if (typeof window === 'undefined') return DEFAULT_TABLES
    try {
      const baseId = window.localStorage.getItem('command-system:airtable:active-base:v1') ?? 'base-default'
      const stored = window.localStorage.getItem(baseTablesKey(baseId)) ?? (baseId === 'base-default' ? window.localStorage.getItem('command-system:airtable:tables:v1') : null)
      const parsed: unknown = stored ? JSON.parse(stored) : null
      if (Array.isArray(parsed) && parsed.every((table) => typeof table === 'string')) {
        if (parsed.length === LEGACY_SAMPLE_TABLES.length && LEGACY_SAMPLE_TABLES.every((name, index) => parsed[index] === name)) {
          return DEFAULT_TABLES
        }
        return parsed
      }
    } catch {
      return DEFAULT_TABLES
    }
    return DEFAULT_TABLES
  })
  const [dark, setDark] = useState(() => {
    if (typeof window === 'undefined') return true
    return window.localStorage.getItem('command-system:airtable-theme') !== 'light'
  })
  const [assistantOpen, setAssistantOpen] = useState(false)
  const [entered, setEntered] = useState(system.phase === 'ready')
  const [message, setMessage] = useState('')
  const [baseName, setBaseName] = useState(() => {
    if (typeof window === 'undefined') return 'اسم الشركة'
    return bases.find((base) => base.id === activeBaseId)?.name ?? window.localStorage.getItem('command-system:airtable-base') ?? 'اسم الشركة'
  })
  const [apiDocsOpen, setApiDocsOpen] = useState(false)
  const [editingBase, setEditingBase] = useState(false)
  const [shareFeedback, setShareFeedback] = useState('')
  const [baseHomeOpen, setBaseHomeOpen] = useState(false)
  const [baseImportError, setBaseImportError] = useState('')
  const [airtableSnapshot, setAirtableSnapshot] = useState<AirtableSnapshot | null>(null)
  const [airtableLoadError, setAirtableLoadError] = useState('')
  useEffect(() => {
    const root = document.documentElement
    const previousTheme = root.dataset.uiTheme
    root.dataset.uiTheme = dark ? 'dark' : 'light'
    return () => {
      if (previousTheme) root.dataset.uiTheme = previousTheme
      else delete root.dataset.uiTheme
    }
  }, [dark])
  const [workspaceLoadErrorCode, setWorkspaceLoadErrorCode] = useState('')
  const [airtableLoading, setAirtableLoading] = useState(true)
  const [workspaceLoadAttempt, setWorkspaceLoadAttempt] = useState(0)
  const [historyState, setHistoryState] = useState({ canUndo: false, canRedo: false })
  const baseImportRef = useRef<HTMLInputElement>(null)
  const storeContext = useMemo<AirtableStoreContext>(() => ({
    organizationId: system.workspace.organizationId,
    accessToken: system.workspace.accessToken,
    offline: system.previewMode,
  }), [system.previewMode, system.workspace.accessToken, system.workspace.organizationId])
  const activeBase = bases.find((base) => base.id === activeBaseId) ?? bases[0] ?? {
    id: 'base-default', name: 'اسم الشركة', workspaceId: 'workspace-default', color: '#14D3FF', icon: 'grid',
  }

  useEffect(() => {
    if (!system.previewMode && system.workspace.status !== 'ready') return
    let active = true
    const initialize = async () => {
      try {
        let snapshot = await loadAirtableSnapshot(storeContext)
        if (!snapshot.bases.length && snapshot.workspaces.length && system.workspace.role !== 'viewer') {
          const workspaceId = String(snapshot.workspaces[0].id)
          await executeAirtableOperation(storeContext, 'create_at_base', {
            p_workspace_id: workspaceId,
            p_name: 'قاعدة جديدة',
          })
          snapshot = await loadAirtableSnapshot(storeContext)
        }
        if (!snapshot.workspaces.length && system.workspace.role !== 'viewer') {
          const workspaceId = await executeAirtableOperation(storeContext, 'create_at_workspace', { p_name: 'مساحة العمل' })
          await executeAirtableOperation(storeContext, 'create_at_base', {
            p_workspace_id: workspaceId,
            p_name: 'قاعدة جديدة',
          })
          snapshot = await loadAirtableSnapshot(storeContext)
        }
        if (!active) return
        const nextWorkspaces = snapshot.workspaces.map((row) => ({
          id: rowText(row, 'id', ''),
          name: rowText(row, 'name', 'مساحة العمل'),
        }))
        const nextBases = snapshot.bases.map((row) => ({
          id: rowText(row, 'id', ''),
          name: rowText(row, 'name', 'قاعدة جديدة'),
          workspaceId: rowText(row, 'workspace_id', ''),
          color: rowText(row, 'color', '#14D3FF'),
          icon: rowText(row, 'icon', 'grid'),
        }))
        const preferredBaseId = window.localStorage.getItem('command-system:airtable:active-base:v1')
        const selectedBase = nextBases.find((base) => base.id === preferredBaseId) ?? nextBases[0]
        setAirtableSnapshot(snapshot)
        setWorkspaces(nextWorkspaces)
        setBases(nextBases)
        if (selectedBase) {
          setActiveBaseId(selectedBase.id)
          setBaseName(selectedBase.name)
          setActiveWorkspaceId(selectedBase.workspaceId)
          setTables(snapshot.tables
            .filter((table) => table.base_id === selectedBase.id && table.deleted_at == null)
            .map((table) => rowText(table, 'name', '')))
          window.localStorage.setItem('command-system:airtable:active-base:v1', selectedBase.id)
        } else {
          setTables([])
        }
        setAirtableLoadError('')
        setWorkspaceLoadErrorCode('')
      } catch (error) {
        const code = safeWorkspaceErrorCode(error)
        console.error(JSON.stringify({ event: 'airtable_workspace_initialize_failed', code }))
        if (active) {
          setAirtableLoadError('تعذّر تحميل مساحة العمل. أعد المحاولة، وإذا استمرت المشكلة أرسل رمز التشخيص للدعم.')
          setWorkspaceLoadErrorCode(code)
        }
      } finally {
        if (active) setAirtableLoading(false)
      }
    }
    void initialize()
    return () => { active = false }
  }, [
    system.previewMode,
    system.workspace.accessToken,
    system.workspace.organizationId,
    system.workspace.role,
    system.workspace.status,
    storeContext,
    workspaceLoadAttempt,
  ])

  useEffect(() => {
    const refreshHistory = () => {
      try {
        setHistoryState(readAirtableHistoryState(activeBaseId))
      } catch {
        setAirtableLoadError('تعذّر تحميل سجل التراجع لهذا الأساس.')
      }
    }
    const updateHistory = (event: Event) => {
      const detail = (event as CustomEvent<{ baseId?: string; canUndo?: boolean; canRedo?: boolean }>).detail
      if (detail?.baseId !== activeBaseId || typeof detail.canUndo !== 'boolean' || typeof detail.canRedo !== 'boolean') return
      setHistoryState({ canUndo: detail.canUndo, canRedo: detail.canRedo })
    }
    refreshHistory()
    window.addEventListener('airtable:history-state', updateHistory)
    return () => window.removeEventListener('airtable:history-state', updateHistory)
  }, [activeBaseId])

  const toggleTheme = () => setDark((value) => {
    const next = !value
    if (typeof window !== 'undefined') window.localStorage.setItem('command-system:airtable-theme', next ? 'dark' : 'light')
    return next
  })
  const saveBaseName = async (value: string) => {
    const next = value.trim() || 'اسم الشركة'
    const storedBase = airtableSnapshot?.bases.find((base) => base.id === activeBaseId)
    try {
      await executeAirtableOperation(storeContext, 'update_at_base', {
        p_base_id: activeBaseId,
        p_name: next,
        p_icon: activeBase.icon,
        p_color: activeBase.color,
        p_default_currency: rowText(storedBase ?? {}, 'default_currency', 'SAR'),
      })
      setBaseName(next)
      setBases((current) => current.map((base) => base.id === activeBaseId ? { ...base, name: next } : base))
      setAirtableSnapshot((current) => current ? {
        ...current,
        bases: current.bases.map((base) => base.id === activeBaseId ? { ...base, name: next, updated_at: new Date().toISOString() } : base),
      } : current)
    } catch {
      setAirtableLoadError('تعذّر حفظ اسم القاعدة. تحقّق من الاتصال ثم أعد المحاولة.')
    }
  }
  const selectBase = (base: Base) => {
    setActiveBaseId(base.id)
    setBaseName(base.name)
    setTables(() => {
      if (airtableSnapshot) {
        return airtableSnapshot.tables
          .filter((table) => table.base_id === base.id && table.deleted_at == null)
          .map((table) => rowText(table, 'name', ''))
      }
      try {
        const stored = window.localStorage.getItem(baseTablesKey(base.id))
        const parsed: unknown = stored ? JSON.parse(stored) : null
        return Array.isArray(parsed) && parsed.every((table) => typeof table === 'string') ? parsed : DEFAULT_TABLES
      } catch {
        return DEFAULT_TABLES
      }
    })
    setActiveWorkspaceId(base.workspaceId)
    setBaseHomeOpen(false)
    if (typeof window !== 'undefined') window.localStorage.setItem('command-system:airtable:active-base:v1', base.id)
  }
  const createBase = async (name = 'قاعدة جديدة', workspaceId = activeWorkspaceId) => {
    try {
      const baseId = await executeAirtableOperation(storeContext, 'create_at_base', {
        p_workspace_id: workspaceId,
        p_name: name,
      })
      const base: Base = { id: baseId, name, workspaceId, color: '#14D3FF', icon: 'grid' }
      setBases((current) => [...current, base])
      setActiveBaseId(base.id)
      setBaseName(base.name)
      setTables([])
      setActiveWorkspaceId(workspaceId)
      setAirtableSnapshot((current) => current ? {
        ...current,
        bases: [...current.bases, {
          id: baseId, organization_id: storeContext.organizationId ?? 'offline',
          workspace_id: workspaceId, name, icon: 'grid', color: '#14D3FF',
          default_currency: 'SAR', created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
        }],
      } : current)
      if (typeof window !== 'undefined') window.localStorage.setItem('command-system:airtable:active-base:v1', base.id)
      setBaseHomeOpen(false)
    } catch {
      setAirtableLoadError('تعذّر إنشاء القاعدة. تحقّق من الاتصال ثم أعد المحاولة.')
    }
  }
  const exportBase = (base: Base) => {
    let baseTables = DEFAULT_TABLES
    try {
      const saved = window.localStorage.getItem(baseTablesKey(base.id))
      const parsed: unknown = saved ? JSON.parse(saved) : null
      if (Array.isArray(parsed) && parsed.every((table) => typeof table === 'string')) baseTables = parsed
    } catch {
      baseTables = DEFAULT_TABLES
    }
    const exportedTables = baseTables.map((table) => {
      try {
        const stored = window.localStorage.getItem(baseGridKey(base.id, table))
        const fieldSnapshot = window.localStorage.getItem(baseFieldsKey(base.id, table))
        const parsed = stored ? JSON.parse(stored) as { rowsByTable?: Record<string, unknown[]> } : {}
        return { name: table, fields: fieldSnapshot ? JSON.parse(fieldSnapshot) : null, rows: parsed.rowsByTable?.[table] ?? [] }
      } catch {
        return { name: table, fields: null, rows: [] }
      }
    })
    const blob = new Blob([JSON.stringify({ version: 1, base, tables: exportedTables }, null, 2)], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = `${base.name}.json`
    anchor.click()
    URL.revokeObjectURL(url)
  }
  const duplicateBase = (source: Base) => {
    const copy: Base = { ...source, id: `base-${Date.now()}`, name: `${source.name} نسخة` }
    let sourceTables = DEFAULT_TABLES
    try {
      const saved = window.localStorage.getItem(baseTablesKey(source.id))
      const parsed: unknown = saved ? JSON.parse(saved) : null
      if (Array.isArray(parsed) && parsed.every((table) => typeof table === 'string')) sourceTables = parsed
    } catch {
      sourceTables = DEFAULT_TABLES
    }
    for (const table of sourceTables) {
      const grid = window.localStorage.getItem(baseGridKey(source.id, table))
      const fields = window.localStorage.getItem(baseFieldsKey(source.id, table))
      if (grid) window.localStorage.setItem(baseGridKey(copy.id, table), grid)
      if (fields) window.localStorage.setItem(baseFieldsKey(copy.id, table), fields)
    }
    window.localStorage.setItem(baseTablesKey(copy.id), JSON.stringify(sourceTables))
    setBases((current) => [...current, copy])
    selectBase(copy)
  }
  const createWorkspace = async () => {
    const name = window.prompt('اسم مساحة العمل')?.trim()
    if (!name) return
    try {
      const id = await executeAirtableOperation(storeContext, 'create_at_workspace', { p_name: name })
      const workspace = { id, name }
      setWorkspaces((current) => [...current, workspace])
      setActiveWorkspaceId(workspace.id)
      setAirtableSnapshot((current) => current ? {
        ...current,
        workspaces: [...current.workspaces, {
          id, organization_id: storeContext.organizationId ?? 'offline', name, created_at: new Date().toISOString(),
        }],
      } : current)
    } catch {
      setAirtableLoadError('تعذّر إنشاء مساحة العمل. تحقّق من الاتصال ثم أعد المحاولة.')
    }
  }
  const importBase = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    if (!file) return
    try {
      const parsed: unknown = JSON.parse(await file.text())
      if (!parsed || typeof parsed !== 'object' || !('tables' in parsed) || !Array.isArray(parsed.tables)) throw new Error('Invalid base archive')
      const archive = parsed as { base?: { name?: string }; tables: Array<{ name?: string; fields?: unknown; rows?: unknown[] }> }
      if (!archive.tables.every((table) => typeof table.name === 'string' && Array.isArray(table.rows))) throw new Error('Invalid table data')
      const base: Base = { id: `base-${Date.now()}`, name: archive.base?.name ?? file.name.replace(/\.json$/i, ''), workspaceId: activeWorkspaceId, color: '#14D3FF', icon: 'grid' }
      const importedTables = archive.tables.map((table) => table.name as string)
      for (const table of archive.tables) {
        window.localStorage.setItem(baseGridKey(base.id, table.name as string), JSON.stringify({ rowsByTable: { [table.name as string]: table.rows } }))
        if (Array.isArray(table.fields)) window.localStorage.setItem(baseFieldsKey(base.id, table.name as string), JSON.stringify(table.fields))
      }
      window.localStorage.setItem(baseTablesKey(base.id), JSON.stringify(importedTables))
      setBases((current) => [...current, base])
      selectBase(base)
    } catch {
      setBaseImportError('تعذّر استيراد القاعدة. تأكد من اختيار ملف JSON صادر من مساحة العمل.')
    } finally {
      event.target.value = ''
    }
  }
  const copyShareLink = async () => {
    try {
      await navigator.clipboard.writeText(window.location.href)
      setShareFeedback('تم نسخ الرابط')
    } catch {
      setShareFeedback('تعذّر نسخ الرابط')
    }
  }
  useEffect(() => {
    if (!system.previewMode) return
    try {
      window.localStorage.setItem(baseTablesKey(activeBaseId), JSON.stringify(tables))
      if (activeBaseId === 'base-default') window.localStorage.setItem('command-system:airtable:tables:v1', JSON.stringify(tables))
      window.localStorage.setItem('command-system:airtable:bases:v1', JSON.stringify(bases))
      window.localStorage.setItem('command-system:airtable:workspaces:v1', JSON.stringify(workspaces))
    } catch {
      // Keep the current table list in memory if browser storage is unavailable.
    }
  }, [activeBaseId, bases, tables, system.previewMode, workspaces])

  const openBlank = () => setEntered(true)
  const sendWelcome = async () => {
    const text = message.trim()
    if (!text) return
    setMessage('')
    await system.buildSystem('متجر إلكتروني', { businessName: 'نشاطي' })
    setEntered(true)
  }

  if (!entered) {
    return (
      <main className={dark ? 'airtable-app dark' : 'airtable-app'}>
        <section className="airtable-welcome" aria-label="بداية جديدة">
          <div className="airtable-welcome-mark"><Command size={25} aria-label="Command System" /></div>
          <h1>إيه النظام اللي عايز تبنيه؟</h1>
          <p>اكتبلي بإختصار، أو ابدأ بجدول فارغ الآن.</p>
          <div className="airtable-welcome-composer">
            <input
              value={message}
              onChange={(event) => setMessage(event.target.value)}
              onKeyDown={(event) => { if (event.key === 'Enter') void sendWelcome() }}
              placeholder="مثال: ضيف جدول للحجوزات"
              aria-label="رسالة للمساعد"
            />
            <button type="button" onClick={() => void sendWelcome()} disabled={!message.trim()}>إرسال</button>
          </div>
          <button type="button" className="airtable-blank-choice" onClick={openBlank}>
            أو افتح جدول فاضي
          </button>
          <button type="button" className="airtable-welcome-theme" onClick={toggleTheme}>
            {dark ? <Sun size={16} /> : <Moon size={16} />}
          </button>
        </section>
      </main>
    )
  }

  return (
    <main className={dark ? 'airtable-app dark' : 'airtable-app'}>
      <header className="airtable-topbar">
        <div className="airtable-brand">
          <button type="button" className="airtable-logo" aria-label="فتح مساحات العمل والقواعد" onClick={() => setBaseHomeOpen(true)}><Database size={16} strokeWidth={1.75} aria-hidden="true" /></button>
          <span className="airtable-product-name">Command System</span>
          {editingBase ? (
            <input
              className="airtable-base-name-input"
              value={baseName}
              onChange={(event) => setBaseName(event.target.value)}
              onBlur={() => { setEditingBase(false); void saveBaseName(baseName) }}
              onKeyDown={(event) => { if (event.key === 'Enter') { setEditingBase(false); void saveBaseName(baseName) } }}
              aria-label="اسم قاعدة العمل"
            />
          ) : (
            <Menu
              trigger={<button type="button" className="airtable-base-name whitespace-nowrap inline-flex items-center gap-1.5 flex-shrink-0">
                <span className="airtable-base-name-label">{baseName}</span><ChevronDown size={16} strokeWidth={1.75} />
              </button>}
              items={[
                { label: 'مساحات العمل والقواعد', onSelect: () => setBaseHomeOpen(true) },
                { label: 'إعادة تسمية القاعدة', onSelect: () => setEditingBase(true) },
                { label: 'تكرار القاعدة', onSelect: () => duplicateBase(activeBase) },
                { label: 'تصدير JSON', onSelect: () => exportBase(activeBase) },
              ]}
            />
          )}
        </div>

        <nav className="airtable-tabs" aria-label="التطبيقات">
          <Tabs
            items={TOP_TAB_ITEMS}
            value={tab}
            onValueChange={(value) => {
              const nextTab = TOP_TABS.find((item) => item.id === value)
              if (nextTab) setTab(nextTab.id)
            }}
            listOnly
            ariaLabel="التطبيقات"
          />
        </nav>

        <div className="airtable-top-actions">
          {onReturnToTrial && <Button variant="ghost" onClick={onReturnToTrial}>عودة إلى التجربة</Button>}
          <span className="airtable-save">تم الحفظ</span>
          <IconButton icon={Undo2} label="تراجع Ctrl+Z" disabled={!historyState.canUndo} onClick={() => window.dispatchEvent(new Event('airtable:undo'))} />
          <IconButton icon={Redo2} label="إعادة Ctrl+Shift+Z" disabled={!historyState.canRedo} onClick={() => window.dispatchEvent(new Event('airtable:redo'))} />
          <IconButton icon={dark ? Sun : Moon} label={dark ? 'الوضع الفاتح' : 'الوضع الداكن'} onClick={toggleTheme} />
          <Button
            variant="ghost"
            className={`airtable-assistant whitespace-nowrap inline-flex items-center gap-1.5 flex-shrink-0${assistantOpen ? ' active' : ''}`}
            aria-label="المساعد"
            onClick={() => setAssistantOpen((value) => !value)}
          >
            <Sparkles size={16} strokeWidth={1.75} aria-hidden="true" /> المساعد
          </Button>
          <div className="airtable-account-wrap">
            <Menu
              trigger={<IconButton icon={Settings} label="الإعدادات" />}
              items={[
                { label: 'الحساب والخطة' },
                { label: 'API والمطوّرون', onSelect: () => setApiDocsOpen(true) },
                { label: 'واتساب' },
                { label: 'تسجيل الخروج' },
              ]}
            />
          </div>
          <Dialog
            trigger={<Button variant="primary" className="airtable-share whitespace-nowrap inline-flex items-center gap-1.5 flex-shrink-0"><Share2 size={16} strokeWidth={1.75} aria-hidden="true" /> مشاركة</Button>}
            title="مشاركة مساحة العمل"
            description="انسخ رابط الصفحة الحالية. لا يمنح الرابط صلاحيات إضافية."
          >
            <div className="airtable-share-dialog-body">
              <Button variant="secondary" onClick={() => void copyShareLink()}><Copy size={16} strokeWidth={1.75} aria-hidden="true" />{shareFeedback || 'نسخ الرابط'}</Button>
            </div>
          </Dialog>
        </div>
      </header>

      {airtableLoadError && <div className="airtable-storage-error" role="alert">
        <span>{airtableLoadError}</span>
        {workspaceLoadErrorCode && <code aria-label="سبب فشل تحميل مساحة العمل">{formatWorkspaceDiagnostic(workspaceLoadErrorCode)}</code>}
        <button type="button" disabled={airtableLoading} onClick={() => {
          setAirtableLoading(true)
          setWorkspaceLoadAttempt((attempt) => attempt + 1)
        }}>
          <RotateCw size={14} /> {airtableLoading ? 'جارٍ التحقق...' : 'إعادة المحاولة'}
        </button>
      </div>}

      <div className={assistantOpen ? 'airtable-workspace with-assistant' : 'airtable-workspace'}>
        <div className="airtable-body">
          <div className="airtable-tab-panel" hidden={tab !== 'data'}><Suspense fallback={<div className="airtable-loading" aria-busy="true">جارٍ التحميل...</div>}><DataGridView
            key={activeBaseId}
            system={system}
            tables={tables}
            setTables={setTables}
            baseId={activeBaseId}
            snapshot={airtableSnapshot}
            workspaceLoadFailed={Boolean(airtableLoadError)}
            storeContext={storeContext}
            onSnapshotChange={setAirtableSnapshot}
          /></Suspense></div>
          <div className="airtable-tab-panel" hidden={tab !== 'automations'}><Suspense fallback={<div className="airtable-loading" aria-busy="true">جارٍ التحميل...</div>}><AutomationsTab
            baseId={activeBaseId}
            storeContext={storeContext}
          /></Suspense></div>
          <div className="airtable-tab-panel" hidden={tab !== 'interfaces'}><Suspense fallback={<div className="airtable-loading" aria-busy="true">جارٍ التحميل...</div>}><InterfacesTab
            baseId={activeBaseId}
            snapshot={airtableSnapshot}
            storeContext={storeContext}
            onSnapshotChange={setAirtableSnapshot}
          /></Suspense></div>
          <div className="airtable-tab-panel" hidden={tab !== 'forms'}><Suspense fallback={<div className="airtable-loading" aria-busy="true">جارٍ التحميل...</div>}><FormsTab
            tables={tables}
            baseId={activeBaseId}
            snapshot={airtableSnapshot}
            storeContext={storeContext}
            onSnapshotChange={setAirtableSnapshot}
          /></Suspense></div>
        </div>
        {assistantOpen && <Suspense fallback={<div className="airtable-loading" aria-busy="true">جارٍ التحميل...</div>}><AssistantDrawer
          onClose={() => setAssistantOpen(false)}
          system={system}
          baseId={activeBaseId}
          snapshot={airtableSnapshot}
          storeContext={storeContext}
          onSnapshotChange={setAirtableSnapshot}
        /></Suspense>}
      </div>
      {baseHomeOpen && <div className="airtable-modal-backdrop" role="presentation" onMouseDown={() => setBaseHomeOpen(false)}>
        <div className="airtable-base-home" role="dialog" aria-modal="true" aria-label="مساحات العمل والقواعد" onMouseDown={(event) => event.stopPropagation()}>
          <header><div><strong>مساحات العمل والقواعد</strong><p>مساحة العمل / قاعدة / جدول / سجل / حقل / عرض</p></div><button type="button" aria-label="إغلاق" onClick={() => setBaseHomeOpen(false)}><X size={16} /></button></header>
          <label className="airtable-workspace-select">مساحة العمل
            <select value={activeWorkspaceId} onChange={(event) => setActiveWorkspaceId(event.target.value)}>{workspaces.map((workspace) => <option key={workspace.id} value={workspace.id}>{workspace.name}</option>)}</select>
          </label>
          <div className="airtable-base-list">{bases.filter((base) => base.workspaceId === activeWorkspaceId).map((base) => <article key={base.id} className={base.id === activeBaseId ? 'active' : ''}>
            <button type="button" className="airtable-base-select" onClick={() => selectBase(base)}><span style={{ background: base.color }}><Database size={16} /></span><strong>{base.name}</strong><small>{base.id === activeBaseId ? 'مفتوحة الآن' : 'فتح القاعدة'}</small></button>
            <label title="لون القاعدة"><input aria-label={`لون ${base.name}`} type="color" value={base.color} onChange={(event) => setBases((current) => current.map((item) => item.id === base.id ? { ...item, color: event.target.value } : item))} /></label>
            <select aria-label={`أيقونة ${base.name}`} value={base.icon} onChange={(event) => setBases((current) => current.map((item) => item.id === base.id ? { ...item, icon: event.target.value } : item))}><option value="grid">جدول</option><option value="database">قاعدة بيانات</option><option value="table">بيانات</option></select>
            <button type="button" aria-label={`تصدير ${base.name}`} onClick={() => exportBase(base)}><Download size={15} /></button>
            <button type="button" aria-label={`تكرار ${base.name}`} onClick={() => duplicateBase(base)}><Copy size={15} /></button>
          </article>)}</div>
          {baseImportError && <p className="airtable-form-error" role="alert">{baseImportError}</p>}
          <input ref={baseImportRef} type="file" accept=".json,application/json" className="airtable-file-input" onChange={(event) => void importBase(event)} />
          <footer>
            <button type="button" className="airtable-primary" onClick={() => createBase()}><Plus size={15} /> قاعدة جديدة</button>
            <button type="button" onClick={createWorkspace}><Plus size={15} /> مساحة عمل</button>
            <button type="button" onClick={() => baseImportRef.current?.click()}><Upload size={15} /> استيراد JSON</button>
          </footer>
        </div>
      </div>}
      {apiDocsOpen && <Suspense fallback={<div className="airtable-loading" aria-busy="true">جارٍ التحميل...</div>}>
        <ApiDocsDialog
          baseId={activeBaseId}
          snapshot={airtableSnapshot}
          storeContext={storeContext}
          onClose={() => setApiDocsOpen(false)}
        />
      </Suspense>}
    </main>
  )
}
