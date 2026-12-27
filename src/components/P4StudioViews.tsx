import { useEffect, useId, useMemo, useRef, useState, type FormEvent, type PointerEvent as ReactPointerEvent } from 'react'
import { z } from 'zod'
import {
  applyChatCommandToFlowchart,
  flowchartToRule,
  FLOW_NODE_TYPES,
  layoutFlowGraph,
  ruleToFlowchart,
  validateFlowGraph,
  type FlowEdge,
  type FlowGraph,
  type FlowNode,
  type FlowNodeType,
} from '../lib/automation/flowchartSync'
import { DEFAULT_TRIGGER_KEYWORDS, matchTriggerKeywords } from '../lib/automation/triggerParsers'
import { callP2Api, type P2Workspace } from '../lib/p2/live'
import './P4StudioViews.css'

type JsonRecord = Record<string, unknown>
type Notice = { text: string; tone: 'info' | 'error' } | null

const ERROR_TEXT: Record<string, string> = {
  FORBIDDEN: 'ليست لديك صلاحية لتنفيذ هذا الإجراء (يتطلب دور مدير أو مالك).',
  UNAUTHENTICATED: 'انتهت الجلسة، سجّل الدخول من جديد.',
  AUTOMATION_RULE_NOT_FOUND: 'القاعدة غير موجودة أو حُذفت.',
  WORKFLOW_GRAPH_NOT_FOUND: 'مخطط الأتمتة غير موجود، أعد تحميل القواعد.',
  WORKFLOW_VERSION_CONFLICT: 'تعارض في نسخة المخطط: عدّله مستخدم آخر. أعد تحميل الصفحة ثم حاول مجددًا.',
  INVALID_WORKFLOW_GRAPH: 'المخطط غير صالح ولا يمكن حفظه.',
  INVALID_CONFIG: 'إعدادات القاعدة غير صالحة.',
  INVALID_INTEGRATION_CONNECTION: 'بيانات الربط غير صالحة، راجع الاسم والإعدادات.',
  INTEGRATION_CONNECTION_NOT_FOUND: 'الربط غير موجود أو حُذف.',
  INTEGRATION_NOT_FOUND: 'الربط غير موجود.',
  INTEGRATION_KIND_MISMATCH: 'نوع الربط لا يطابق النوع المختار (REST / GraphQL).',
  INTEGRATION_BASE_URL_REQUIRED: 'أضف عنوان الخدمة الأساسي (Base URL) إلى إعدادات الربط أولًا.',
  RATE_LIMITED: 'طلبات كثيرة، حاول بعد قليل.',
  INCIDENT_NOT_FOUND: 'الحادثة غير موجودة.',
  INCIDENT_ALREADY_RESOLVED: 'الحادثة معالجة مسبقًا.',
}

function describeError(error: unknown, fallback: string): string {
  let raw = ''
  if (error instanceof Error) raw = error.message
  else if (error !== null && typeof error === 'object' && 'message' in error && typeof error.message === 'string') {
    raw = error.message
  }
  const code = /[A-Z][A-Z0-9_]{3,}/.exec(raw)?.[0]
  if (code && ERROR_TEXT[code]) return ERROR_TEXT[code]
  return code ? `${fallback} (${code})` : fallback
}

const isManager = (workspace: P2Workspace) => workspace.role === 'owner' || workspace.role === 'manager'

const isLiveWorkspace = (workspace: P2Workspace) =>
  workspace.status === 'ready' && Boolean(workspace.client && workspace.organizationId)

const API_BASE = (import.meta.env.VITE_API_BASE_URL ?? '').replace(/\/+$/, '')

function formatDateTime(value: string | null): string {
  if (!value) return '—'
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleString('ar')
}

// ---------------------------------------------------------------------------
// Flowchart studio
// ---------------------------------------------------------------------------

const NODE_W = 172
const NODE_H = 78
const PAD = 30

const NODE_META: Record<FlowNodeType, { icon: string; name: string; color: string }> = {
  trigger: { icon: '⚡', name: 'المحفز', color: '#00d4ff' },
  condition: { icon: '❓', name: 'شرط', color: '#ffc766' },
  delay: { icon: '⏱', name: 'تأخير', color: '#8c82ff' },
  ai_agent: { icon: '🤖', name: 'وكيل ذكاء اصطناعي', color: '#67dfa5' },
  whatsapp_send: { icon: '💬', name: 'رسالة واتساب', color: '#3ddc84' },
  webhook_api: { icon: '🔗', name: 'Webhook / API', color: '#ff9aa6' },
  invoice_payment: { icon: '🧾', name: 'فاتورة / دفع', color: '#ffb36b' },
  stage_update: { icon: '🏷', name: 'تحديث المرحلة', color: '#74ddff' },
  ab_split: { icon: '🔀', name: 'اختبار A/B', color: '#e58cff' },
}

const TRIGGER_OPTIONS: Array<{ value: string; label: string }> = [
  { value: 'comment', label: 'تعليق جديد' },
  { value: 'direct_message', label: 'رسالة مباشرة' },
  { value: 'lead_form', label: 'نموذج عميل محتمل' },
  { value: 'order_created', label: 'طلب جديد' },
  { value: 'order_updated', label: 'تحديث طلب' },
  { value: 'abandoned_cart', label: 'سلة متروكة' },
  { value: 'payment_completed', label: 'اكتمال الدفع' },
]
const STAGE_OPTIONS = ['new', 'qualified', 'booked', 'negotiation', 'follow_up', 'won', 'lost']
const AGENT_OPTIONS: Array<{ value: string; label: string }> = [
  { value: 'sales', label: 'المبيعات' },
  { value: 'support', label: 'الدعم' },
  { value: 'booking', label: 'الحجوزات' },
  { value: 'followup', label: 'المتابعة' },
]
const PROVIDER_OPTIONS = ['moyasar', 'tap', 'stripe', 'paymob']
const DELAY_UNITS: Array<{ value: string; label: string; seconds: number }> = [
  { value: 'seconds', label: 'ثوانٍ', seconds: 1 },
  { value: 'minutes', label: 'دقائق', seconds: 60 },
  { value: 'hours', label: 'ساعات', seconds: 3600 },
  { value: 'days', label: 'أيام', seconds: 86_400 },
]
const CHAT_SUGGESTIONS = [
  'أضف تأخير 10 دقائق',
  'أضف رد واتساب: أهلاً بك',
  'أضف فاتورة',
  'انقل إلى مرحلة won',
  'احذف التأخير',
]

const ruleRowSchema = z.object({
  id: z.string().uuid(),
  name: z.string(),
  trigger_type: z.string(),
  action_type: z.string(),
  config: z.record(z.string(), z.unknown()).nullable().transform((value) => value ?? {}),
  enabled: z.boolean(),
})
const graphRowSchema = z.object({
  id: z.string().uuid(),
  rule_id: z.string().uuid().nullable(),
  version: z.number().int().min(1),
})
type RuleRow = z.infer<typeof ruleRowSchema>
type GraphRow = z.infer<typeof graphRowSchema>

interface ChatEntry {
  id: number
  role: 'user' | 'assistant' | 'system'
  text: string
}

function blankGraph(): FlowGraph {
  return layoutFlowGraph({
    nodes: [
      { id: 'trigger', type: 'trigger', label: 'تعليق جديد', config: { trigger_type: 'comment' }, position: { x: 0, y: 0 } },
      { id: 'whatsapp_send-1', type: 'whatsapp_send', label: 'رسالة واتساب', config: { message: 'أهلاً بك! كيف نخدمك؟' }, position: { x: 0, y: 0 } },
    ],
    edges: [{ id: 'edge-1', source: 'trigger', target: 'whatsapp_send-1' }],
  })
}

function sampleGraph(): FlowGraph {
  return layoutFlowGraph({
    nodes: [
      { id: 'trigger', type: 'trigger', label: 'تعليق إنستغرام فيه كلمة «مهتم»', config: { trigger_type: 'comment', keyword: 'مهتم' }, position: { x: 0, y: 0 } },
      { id: 'delay-1', type: 'delay', label: 'تأخير دقيقتين', config: { seconds: 120, amount: 2, unit: 'minutes' }, position: { x: 0, y: 0 } },
      { id: 'whatsapp_send-1', type: 'whatsapp_send', label: 'رسالة واتساب', config: { message: 'أهلاً بك! شكرًا لاهتمامك، سنرسل لك التفاصيل والسعر الآن.' }, position: { x: 0, y: 0 } },
      { id: 'stage_update-1', type: 'stage_update', label: 'تحديث المرحلة: qualified', config: { stage: 'qualified' }, position: { x: 0, y: 0 } },
    ],
    edges: [
      { id: 'edge-1', source: 'trigger', target: 'delay-1' },
      { id: 'edge-2', source: 'delay-1', target: 'whatsapp_send-1' },
      { id: 'edge-3', source: 'whatsapp_send-1', target: 'stage_update-1' },
    ],
  })
}

function defaultConfigFor(type: FlowNodeType): JsonRecord {
  switch (type) {
    case 'delay': return { seconds: 600, amount: 10, unit: 'minutes' }
    case 'condition': return { expression: '' }
    case 'whatsapp_send': return { message: '' }
    case 'webhook_api': return { url: '', method: 'POST' }
    case 'invoice_payment': return { provider: 'moyasar', docType: 'invoice' }
    case 'stage_update': return { stage: 'qualified' }
    case 'ai_agent': return { agentId: 'sales' }
    case 'ab_split': return { split_pct: 50 }
    default: return {}
  }
}

function uniqueId(prefix: string, used: ReadonlySet<string>): string {
  let n = 1
  while (used.has(`${prefix}-${n}`)) n += 1
  return `${prefix}-${n}`
}

function str(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback
}

function delayParts(config: JsonRecord): { amount: number; unit: string } {
  const unit = DELAY_UNITS.find((item) => item.value === config.unit)
  if (unit && typeof config.amount === 'number' && Number.isFinite(config.amount)) {
    return { amount: config.amount, unit: unit.value }
  }
  const seconds = typeof config.seconds === 'number' && config.seconds > 0 ? config.seconds : 0
  const fit = [...DELAY_UNITS].reverse().find((item) => seconds > 0 && seconds % item.seconds === 0) ?? DELAY_UNITS[1]
  return { amount: seconds / fit.seconds, unit: fit.value }
}

function edgeGeometry(source: FlowNode, target: FlowNode) {
  const sy = source.position.y + NODE_H / 2
  const ty = target.position.y + NODE_H / 2
  const goingLeft = target.position.x + NODE_W / 2 < source.position.x + NODE_W / 2
  const sx = goingLeft ? source.position.x : source.position.x + NODE_W
  const tx = goingLeft ? target.position.x + NODE_W : target.position.x
  const bend = Math.max(40, Math.abs(tx - sx) / 2) * (goingLeft ? -1 : 1)
  return {
    d: `M ${sx} ${sy} C ${sx + bend} ${sy}, ${tx - bend} ${ty}, ${tx} ${ty}`,
    mx: (sx + tx) / 2,
    my: (sy + ty) / 2 - 6,
  }
}

interface DragState {
  id: string
  offX: number
  offY: number
  startX: number
  startY: number
  maxX: number
  maxY: number
  moved: boolean
}

function FlowCanvas({ graph, selectedId, onSelect, onMove, onMoveEnd }: {
  graph: FlowGraph
  selectedId: string | null
  onSelect: (id: string | null) => void
  onMove: (id: string, x: number, y: number) => void
  onMoveEnd: (id: string) => void
}) {
  const canvasRef = useRef<HTMLDivElement | null>(null)
  const dragRef = useRef<DragState | null>(null)
  const [draggingId, setDraggingId] = useState<string | null>(null)
  const [floor, setFloor] = useState({ w: 0, h: 0 })
  const markerId = `p4s-arrow-${useId().replace(/[^a-zA-Z0-9]/g, '')}`

  const width = Math.max(
    680,
    floor.w,
    ...graph.nodes.map((node) => node.position.x + NODE_W + PAD * 2),
  )
  const height = Math.max(
    300,
    floor.h,
    ...graph.nodes.map((node) => node.position.y + NODE_H + PAD * 2),
  )
  const byId = useMemo(() => new Map(graph.nodes.map((node) => [node.id, node])), [graph.nodes])

  const pointerDown = (event: ReactPointerEvent<HTMLDivElement>, node: FlowNode) => {
    const canvas = canvasRef.current
    if (!canvas || event.button !== 0) return
    event.stopPropagation()
    event.currentTarget.setPointerCapture(event.pointerId)
    const rect = canvas.getBoundingClientRect()
    dragRef.current = {
      id: node.id,
      offX: event.clientX - rect.left - (node.position.x + PAD),
      offY: event.clientY - rect.top - (node.position.y + PAD),
      startX: event.clientX,
      startY: event.clientY,
      maxX: Math.max(0, rect.width - NODE_W - PAD * 2),
      maxY: Math.max(0, rect.height - NODE_H - PAD * 2),
      moved: false,
    }
    setFloor({ w: rect.width, h: rect.height })
    setDraggingId(node.id)
    onSelect(node.id)
  }

  const pointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current
    const canvas = canvasRef.current
    if (!drag || !canvas) return
    const rect = canvas.getBoundingClientRect()
    if (!drag.moved && Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) < 4) return
    drag.moved = true
    const x = Math.min(drag.maxX, Math.max(0, event.clientX - rect.left - drag.offX - PAD))
    const y = Math.min(drag.maxY, Math.max(0, event.clientY - rect.top - drag.offY - PAD))
    onMove(drag.id, Math.round(x), Math.round(y))
  }

  const pointerEnd = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current
    if (!drag) return
    dragRef.current = null
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
    setDraggingId(null)
    setFloor({ w: 0, h: 0 })
    if (drag.moved) onMoveEnd(drag.id)
  }

  return (
    <div className="p4s-canvas-scroll">
      <div
        ref={canvasRef}
        className="p4s-canvas"
        role="group"
        aria-label="لوحة الأتمتة المرئية"
        style={{ width, height }}
        onPointerDown={(event) => { if (event.target === event.currentTarget) onSelect(null) }}
      >
        <svg className="p4s-edges" width={width} height={height} aria-hidden="true">
          <defs>
            <marker id={markerId} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" markerHeight="8" orient="auto-start-reverse">
              <path d="M 0 0 L 10 5 L 0 10 z" fill="#00d4ff" />
            </marker>
          </defs>
          <g transform={`translate(${PAD} ${PAD})`}>
            {graph.edges.map((edge) => {
              const source = byId.get(edge.source)
              const target = byId.get(edge.target)
              if (!source || !target) return null
              const geometry = edgeGeometry(source, target)
              return (
                <g key={edge.id}>
                  <path className="p4s-edge" d={geometry.d} markerEnd={`url(#${markerId})`} />
                  {edge.label && <text className="p4s-edge-label" x={geometry.mx} y={geometry.my}>{edge.label}</text>}
                </g>
              )
            })}
          </g>
        </svg>
        {graph.nodes.map((node) => {
          const meta = NODE_META[node.type] ?? NODE_META.condition
          return (
            <div
              key={node.id}
              role="button"
              tabIndex={0}
              aria-pressed={selectedId === node.id}
              className={`p4s-node${selectedId === node.id ? ' selected' : ''}${draggingId === node.id ? ' dragging' : ''}`}
              style={{
                left: node.position.x + PAD,
                top: node.position.y + PAD,
                width: NODE_W,
                height: NODE_H,
                ['--node-color' as string]: meta.color,
              }}
              onPointerDown={(event) => pointerDown(event, node)}
              onPointerMove={pointerMove}
              onPointerUp={pointerEnd}
              onPointerCancel={pointerEnd}
              onKeyDown={(event) => {
                if (event.key === 'Enter' || event.key === ' ') {
                  event.preventDefault()
                  onSelect(node.id)
                }
              }}
            >
              <div className="p4s-node-head">
                <span className="p4s-node-icon" aria-hidden="true">{meta.icon}</span>
                <span className="p4s-node-type">{meta.name}</span>
              </div>
              <span className="p4s-node-label">{node.label}</span>
            </div>
          )
        })}
      </div>
    </div>
  )
}

function NodeInspector({ node, canDelete, onLabel, onConfig, onAddAfter, onDelete }: {
  node: FlowNode
  canDelete: boolean
  onLabel: (label: string) => void
  onConfig: (patch: JsonRecord, label?: string) => void
  onAddAfter: (type: FlowNodeType) => void
  onDelete: () => void
}) {
  const meta = NODE_META[node.type]
  const { config } = node
  const fields = (() => {
    switch (node.type) {
      case 'delay': {
        const { amount, unit } = delayParts(config)
        const update = (nextAmount: number, nextUnit: string) => {
          const factor = DELAY_UNITS.find((item) => item.value === nextUnit)?.seconds ?? 60
          const safe = Number.isFinite(nextAmount) && nextAmount > 0 ? nextAmount : 0
          const unitLabel = DELAY_UNITS.find((item) => item.value === nextUnit)?.label ?? ''
          onConfig(
            { seconds: Math.round(safe * factor), amount: safe, unit: nextUnit },
            node.label.startsWith('تأخير') ? `تأخير ${safe} ${unitLabel}` : undefined,
          )
        }
        return (
          <div className="p4s-field-row">
            <label className="p4s-field">المدة
              <input type="number" min={0} step="any" value={amount} onChange={(event) => update(Number(event.target.value), unit)} />
            </label>
            <label className="p4s-field">الوحدة
              <select value={unit} onChange={(event) => update(amount, event.target.value)}>
                {DELAY_UNITS.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}
              </select>
            </label>
          </div>
        )
      }
      case 'condition':
        return (
          <label className="p4s-field">التعبير الشرطي
            <input type="text" dir="ltr" value={str(config.expression)} placeholder="stage == 'qualified'" onChange={(event) => onConfig({ expression: event.target.value })} />
          </label>
        )
      case 'whatsapp_send':
        return (
          <label className="p4s-field">نص الرسالة
            <textarea rows={4} maxLength={1000} value={str(config.message)} onChange={(event) => onConfig({ message: event.target.value })} />
          </label>
        )
      case 'webhook_api':
        return (
          <>
            <label className="p4s-field">الرابط (URL)
              <input type="url" dir="ltr" value={str(config.url)} placeholder="https://example.com/hook" onChange={(event) => onConfig({ url: event.target.value })} />
            </label>
            <label className="p4s-field">الطريقة
              <select value={str(config.method, 'POST')} onChange={(event) => onConfig({ method: event.target.value })}>
                {['GET', 'POST', 'PUT', 'PATCH'].map((method) => <option key={method} value={method}>{method}</option>)}
              </select>
            </label>
          </>
        )
      case 'invoice_payment':
        return (
          <div className="p4s-field-row">
            <label className="p4s-field">مزوّد الدفع
              <select value={str(config.provider, 'moyasar')} onChange={(event) => onConfig({ provider: event.target.value })}>
                {PROVIDER_OPTIONS.map((provider) => <option key={provider} value={provider}>{provider}</option>)}
              </select>
            </label>
            <label className="p4s-field">نوع المستند
              <select value={str(config.docType, 'invoice')} onChange={(event) => onConfig({ docType: event.target.value })}>
                <option value="invoice">فاتورة</option>
                <option value="quote">عرض سعر</option>
              </select>
            </label>
          </div>
        )
      case 'stage_update': {
        const stage = str(config.stage, 'qualified')
        const options = STAGE_OPTIONS.includes(stage) ? STAGE_OPTIONS : [stage, ...STAGE_OPTIONS]
        return (
          <label className="p4s-field">المرحلة
            <select value={stage} onChange={(event) => onConfig(
              { stage: event.target.value },
              node.label.startsWith('تحديث المرحلة') ? `تحديث المرحلة: ${event.target.value}` : undefined,
            )}>
              {options.map((option) => <option key={option} value={option}>{option}</option>)}
            </select>
          </label>
        )
      }
      case 'ai_agent':
        return (
          <label className="p4s-field">الوكيل
            <select value={str(config.agentId, 'sales')} onChange={(event) => onConfig({ agentId: event.target.value })}>
              {AGENT_OPTIONS.map((agent) => <option key={agent.value} value={agent.value}>{agent.label}</option>)}
            </select>
          </label>
        )
      case 'ab_split': {
        const pct = typeof config.split_pct === 'number' ? config.split_pct : 50
        return (
          <label className="p4s-field">نسبة المسار A (%)
            <input type="number" min={1} max={99} value={pct} onChange={(event) => {
              const next = Number(event.target.value)
              onConfig({ split_pct: Number.isFinite(next) ? Math.min(99, Math.max(1, Math.round(next))) : 50 })
            }} />
          </label>
        )
      }
      case 'trigger': {
        const current = str(config.trigger_type, 'comment')
        const options = TRIGGER_OPTIONS.some((option) => option.value === current)
          ? TRIGGER_OPTIONS
          : [{ value: current, label: current }, ...TRIGGER_OPTIONS]
        return (
          <label className="p4s-field">نوع المحفز
            <select value={current} onChange={(event) => {
              const chosen = options.find((option) => option.value === event.target.value)
              const isDefaultLabel = options.some((option) => option.label === node.label)
              onConfig({ trigger_type: event.target.value }, isDefaultLabel && chosen ? chosen.label : undefined)
            }}>
              {options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
            </select>
          </label>
        )
      }
      default:
        return null
    }
  })()

  return (
    <div className="p4s-inspector">
      <h3>{meta.icon} {meta.name}</h3>
      <div className="p4s-inspector-fields">
        <label className="p4s-field">عنوان الخطوة
          <input type="text" maxLength={120} value={node.label} onChange={(event) => onLabel(event.target.value)} />
        </label>
        {fields}
      </div>
      <p className="p4s-muted">إضافة خطوة بعد هذه الخطوة:</p>
      <div className="p4s-add-row">
        {FLOW_NODE_TYPES.filter((type) => type !== 'trigger').map((type) => (
          <button key={type} type="button" className="p4s-btn small" onClick={() => onAddAfter(type)}>
            {NODE_META[type].icon} {NODE_META[type].name}
          </button>
        ))}
      </div>
      {canDelete && (
        <div className="p4s-add-row">
          <button type="button" className="p4s-btn danger" onClick={onDelete}>حذف الخطوة</button>
        </div>
      )}
    </div>
  )
}

export function FlowchartStudioView({ workspace }: { workspace: P2Workspace }) {
  const liveReady = isLiveWorkspace(workspace)
  const canEdit = isManager(workspace)
  const [graph, setGraph] = useState<FlowGraph>(() => (liveReady ? blankGraph() : sampleGraph()))
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [ruleName, setRuleName] = useState(() => (liveReady ? 'قاعدة جديدة' : 'ردّ تلقائي على المهتمين'))
  const [enabled, setEnabled] = useState(true)
  const [activeRuleId, setActiveRuleId] = useState<string | null>(null)
  const [rules, setRules] = useState<RuleRow[]>([])
  const [graphRows, setGraphRows] = useState<GraphRow[]>([])
  const [loadedOrgId, setLoadedOrgId] = useState<string | null>(null)
  const [lastSource, setLastSource] = useState<'chat' | 'canvas'>('canvas')
  const [chatInput, setChatInput] = useState('')
  const [log, setLog] = useState<ChatEntry[]>([
    { id: 0, role: 'assistant', text: 'اكتب أمرًا بالعربية لتعديل المخطط، أو اسحب الخطوات وعدّلها من اللوحة؛ كلا الطريقتين تتزامنان فورًا.' },
  ])
  const [notice, setNotice] = useState<Notice>(null)
  const [saving, setSaving] = useState(false)
  const nextLogId = useRef(1)
  const logRef = useRef<HTMLDivElement | null>(null)
  const focusSnapshot = useRef('')
  const loading = liveReady && loadedOrgId !== workspace.organizationId

  useEffect(() => {
    const client = workspace.client
    const orgId = workspace.organizationId
    if (!liveReady || !client || !orgId) return
    let active = true
    void Promise.all([
      client.from('automation_rules').select('id, name, trigger_type, action_type, config, enabled')
        .eq('organization_id', orgId).neq('trigger_type', 'agent_config').order('name', { ascending: true }),
      client.from('workflow_graphs').select('id, rule_id, nodes, edges, version, last_sync_source')
        .eq('organization_id', orgId),
    ]).then(([ruleResult, graphResult]) => {
      if (!active) return
      if (ruleResult.error || graphResult.error) throw new Error('FLOW_DATA_LOAD_FAILED')
      setRules(ruleRowSchema.array().parse(ruleResult.data))
      setGraphRows(graphRowSchema.array().parse(graphResult.data))
    }).catch((error: unknown) => {
      if (active) setNotice({ text: describeError(error, 'تعذر تحميل قواعد الأتمتة.'), tone: 'error' })
    }).finally(() => { if (active) setLoadedOrgId(orgId) })
    return () => { active = false }
  }, [liveReady, workspace.client, workspace.organizationId])

  useEffect(() => {
    const element = logRef.current
    if (element) element.scrollTop = element.scrollHeight
  }, [log.length])

  const appendLog = (role: ChatEntry['role'], text: string) => {
    const id = nextLogId.current
    nextLogId.current += 1
    setLog((current) => [...current.slice(-59), { id, role, text }])
  }

  const validation = useMemo(() => validateFlowGraph(graph), [graph])
  const ruleResult = useMemo(() => flowchartToRule(graph, {
    ...(activeRuleId ? { id: activeRuleId } : {}),
    name: ruleName.trim() || 'قاعدة جديدة',
    enabled,
  }), [graph, activeRuleId, ruleName, enabled])
  const selectedNode = graph.nodes.find((node) => node.id === selectedId) ?? null
  const activeGraphRow = activeRuleId ? graphRows.find((row) => row.rule_id === activeRuleId) ?? null : null

  const validityNote = (next: FlowGraph) => (validateFlowGraph(next).ok ? 'المخطط صالح.' : 'المخطط يحتاج مراجعة.')

  const commitCanvasEdit = (next: FlowGraph, text: string) => {
    setGraph(next)
    setLastSource('canvas')
    appendLog('system', `${text} ${validityNote(next)}`)
  }

  const patchNode = (id: string, patch: { label?: string; config?: JsonRecord }) => {
    setGraph((current) => ({
      ...current,
      nodes: current.nodes.map((node) => (node.id === id
        ? { ...node, ...(patch.label !== undefined ? { label: patch.label } : {}), config: { ...node.config, ...patch.config } }
        : node)),
    }))
    setLastSource('canvas')
  }

  const moveNode = (id: string, x: number, y: number) => {
    setGraph((current) => ({
      ...current,
      nodes: current.nodes.map((node) => (node.id === id ? { ...node, position: { x, y } } : node)),
    }))
    setLastSource('canvas')
  }

  const addNodeAfter = (type: FlowNodeType) => {
    if (!selectedNode) return
    const used = new Set(graph.nodes.map((node) => node.id))
    const id = uniqueId(type, used)
    const usedEdges = new Set(graph.edges.map((edge) => edge.id))
    const newEdgeId = uniqueId('edge', usedEdges)
    const node: FlowNode = {
      id,
      type,
      label: type === 'delay' ? 'تأخير 10 دقائق' : NODE_META[type].name,
      config: defaultConfigFor(type),
      position: { x: 0, y: 0 },
    }
    const outgoing = graph.edges.find((edge) => edge.source === selectedNode.id)
    let edges: FlowEdge[]
    if (outgoing) {
      edges = graph.edges.map((edge) => (edge.id === outgoing.id ? { ...edge, target: id } : edge))
      edges.push({ id: newEdgeId, source: id, target: outgoing.target })
    } else {
      edges = [...graph.edges, { id: newEdgeId, source: selectedNode.id, target: id }]
    }
    commitCanvasEdit(
      layoutFlowGraph({ nodes: [...graph.nodes, node], edges }),
      `تمت إضافة الخطوة «${node.label}» بعد «${selectedNode.label}».`,
    )
    setSelectedId(id)
  }

  const deleteSelected = () => {
    if (!selectedNode || selectedNode.type === 'trigger') return
    const incoming = graph.edges.filter((edge) => edge.target === selectedNode.id)
    const outgoing = graph.edges.filter((edge) => edge.source === selectedNode.id)
    const kept = graph.edges.filter((edge) => edge.source !== selectedNode.id && edge.target !== selectedNode.id)
    const usedEdges = new Set(kept.map((edge) => edge.id))
    const bridge = outgoing[0]
    if (bridge) {
      for (const edge of incoming) {
        if (edge.source === bridge.target || kept.some((item) => item.source === edge.source && item.target === bridge.target)) continue
        const id = uniqueId('edge', usedEdges)
        usedEdges.add(id)
        kept.push({ id, source: edge.source, target: bridge.target, ...(edge.label ? { label: edge.label } : {}) })
      }
    }
    commitCanvasEdit(
      layoutFlowGraph({ nodes: graph.nodes.filter((node) => node.id !== selectedNode.id), edges: kept }),
      `تم حذف الخطوة «${selectedNode.label}».`,
    )
    setSelectedId(null)
  }

  const logNodeEdit = () => {
    if (!selectedNode) return
    const snapshot = JSON.stringify([selectedNode.label, selectedNode.config])
    if (snapshot === focusSnapshot.current) return
    focusSnapshot.current = snapshot
    appendLog('system', `تم تعديل الخطوة «${selectedNode.label}». ${validityNote(graph)}`)
  }

  const submitChat = (text: string) => {
    const command = text.trim()
    if (!command) return
    appendLog('user', command)
    const result = applyChatCommandToFlowchart(graph, command)
    appendLog('assistant', result.diffSummaryAr)
    if (result.changed) {
      setGraph(result.nextGraph)
      setLastSource('chat')
      if (selectedId && !result.nextGraph.nodes.some((node) => node.id === selectedId)) setSelectedId(null)
    }
    setChatInput('')
  }

  const onChatSubmit = (event: FormEvent) => {
    event.preventDefault()
    submitChat(chatInput)
  }

  const chooseRule = (ruleId: string) => {
    setSelectedId(null)
    setNotice(null)
    const rule = rules.find((item) => item.id === ruleId)
    if (!rule) {
      setActiveRuleId(null)
      setGraph(blankGraph())
      setRuleName('قاعدة جديدة')
      setEnabled(true)
      appendLog('system', 'بدأت قاعدة جديدة.')
      return
    }
    setActiveRuleId(rule.id)
    setGraph(ruleToFlowchart({
      id: rule.id,
      name: rule.name,
      trigger_type: rule.trigger_type,
      action_type: rule.action_type,
      config: rule.config,
      enabled: rule.enabled,
    }))
    setRuleName(rule.name)
    setEnabled(rule.enabled)
    appendLog('system', `تم تحميل القاعدة «${rule.name}».`)
  }

  const canSave = liveReady && canEdit && ruleResult.ok && !saving && !loading

  const save = async () => {
    const client = workspace.client
    const orgId = workspace.organizationId
    if (!liveReady || !canEdit || !client || !orgId || !ruleResult.ok) return
    const { rule } = ruleResult
    setSaving(true)
    setNotice(null)
    let ruleId = activeRuleId
    try {
      const { data: savedRuleId, error: ruleError } = await client.rpc('upsert_automation_rule', {
        p_org_id: orgId,
        p_name: rule.name,
        p_trigger_type: rule.trigger_type,
        p_action_type: rule.action_type,
        p_config: rule.config,
        p_rule_id: activeRuleId,
        p_enabled: enabled,
      })
      if (ruleError || typeof savedRuleId !== 'string') throw ruleError ?? new Error('AUTOMATION_RULE_SAVE_FAILED')
      ruleId = savedRuleId
      setActiveRuleId(savedRuleId)
      setRules((current) => {
        const row: RuleRow = {
          id: savedRuleId,
          name: rule.name,
          trigger_type: rule.trigger_type,
          action_type: rule.action_type,
          config: rule.config,
          enabled,
        }
        return current.some((item) => item.id === savedRuleId)
          ? current.map((item) => (item.id === savedRuleId ? row : item))
          : [...current, row]
      })
      const existing = graphRows.find((row) => row.rule_id === savedRuleId) ?? null
      const version = existing ? existing.version + 1 : 1
      const { data: savedGraphId, error: graphError } = await client.rpc('save_workflow_graph', {
        p_org_id: orgId,
        p_id: existing?.id ?? null,
        p_rule_id: savedRuleId,
        p_nodes: graph.nodes,
        p_edges: graph.edges,
        p_last_sync_source: lastSource,
        p_version: version,
      })
      if (graphError || typeof savedGraphId !== 'string') throw graphError ?? new Error('WORKFLOW_GRAPH_SAVE_FAILED')
      setGraphRows((current) => [
        ...current.filter((row) => row.rule_id !== savedRuleId),
        { id: savedGraphId, rule_id: savedRuleId, version },
      ])
      setNotice({ text: 'تم حفظ القاعدة والمخطط بنجاح.', tone: 'info' })
      appendLog('system', `تم حفظ القاعدة «${rule.name}» (نسخة ${version}).`)
    } catch (error) {
      const partial = ruleId && ruleId !== activeRuleId ? ' تم حفظ القاعدة لكن تعذر حفظ المخطط؛ أعد المحاولة.' : ''
      setNotice({ text: `${describeError(error, 'تعذر الحفظ.')}${partial}`, tone: 'error' })
    } finally {
      setSaving(false)
    }
  }

  const configPreview = ruleResult.ok
    ? JSON.stringify({ ...ruleResult.rule.config, flow: `[${graph.nodes.length} خطوات، ${graph.edges.length} روابط]` }, null, 2)
    : ''
  const delaySeconds = ruleResult.ok && typeof ruleResult.rule.config.delay_seconds === 'number'
    ? ruleResult.rule.config.delay_seconds
    : 0
  const errors = !validation.ok ? validation.errors : !ruleResult.ok ? ruleResult.errors : []

  return (
    <div className="p4s-page">
      <section className="card p4s-card">
        <div className="p4s-heading">
          <div><span className="eyebrow">VISUAL AUTOMATION STUDIO</span><h2>استوديو الأتمتة المرئي</h2></div>
          {liveReady
            ? <span className="p4s-tag">{workspace.organizationName ?? 'مباشر'}</span>
            : <span className="p4s-tag warn">معاينة محلية — لا تُحفظ البيانات</span>}
        </div>
        <div className="p4s-toolbar">
          {liveReady && (
            <label className="p4s-field">القاعدة
              <select value={activeRuleId ?? ''} disabled={loading} onChange={(event) => chooseRule(event.target.value)}>
                <option value="">+ قاعدة جديدة</option>
                {rules.map((rule) => <option key={rule.id} value={rule.id}>{rule.name}</option>)}
              </select>
            </label>
          )}
          <label className="p4s-field">اسم القاعدة
            <input type="text" maxLength={120} value={ruleName} onChange={(event) => setRuleName(event.target.value)} />
          </label>
          <label className="p4s-field">
            <span>مفعّلة</span>
            <input type="checkbox" checked={enabled} onChange={(event) => setEnabled(event.target.checked)} />
          </label>
          <button type="button" className="primary" disabled={!canSave} onClick={() => void save()}>
            {saving ? 'جارٍ الحفظ…' : activeRuleId ? 'حفظ التعديلات' : 'حفظ القاعدة'}
          </button>
        </div>
        {!liveReady && <p className="p4s-muted">وضع المعاينة: يمكنك تجربة التحرير والأوامر النصية، لكن الحفظ معطّل لأن مساحة العمل غير متصلة.</p>}
        {liveReady && !canEdit && <p className="p4s-muted">الحفظ يتطلب دور مالك أو مدير؛ حسابك يستطيع المعاينة فقط.</p>}
        {loading && <p className="p4s-muted">جارٍ تحميل القواعد…</p>}
        {liveReady && activeGraphRow && <p className="p4s-muted">نسخة المخطط المحفوظة: {activeGraphRow.version}</p>}
        {notice && <p className={`p4s-notice${notice.tone === 'error' ? ' error' : ''}`} role="status" style={{ marginTop: 10 }}>{notice.text}</p>}
      </section>

      <div className="p4s-studio">
        <div className="p4s-studio-main">
          <section className="card p4s-card">
            <div className="p4s-heading"><h2>لوحة المخطط</h2><span className="p4s-muted">اسحب الخطوات لتحريكها • اضغط على خطوة لتعديلها</span></div>
            <FlowCanvas
              graph={graph}
              selectedId={selectedId}
              onSelect={setSelectedId}
              onMove={moveNode}
              onMoveEnd={(id) => {
                const node = graph.nodes.find((item) => item.id === id)
                if (node) appendLog('system', `تم تحريك الخطوة «${node.label}».`)
              }}
            />
          </section>

          <section className="card p4s-card">
            <div className="p4s-heading"><div><span className="eyebrow">CHAT COMMAND BAR</span><h2>شريط الأوامر</h2></div></div>
            <div className="p4s-chat-log" ref={logRef} aria-live="polite">
              {log.map((entry) => <div key={entry.id} className={`p4s-chat-msg ${entry.role}`}>{entry.text}</div>)}
            </div>
            <form className="p4s-chat-form" onSubmit={onChatSubmit}>
              <input type="text" value={chatInput} maxLength={500} placeholder="مثال: أضف تأخير 10 دقائق" onChange={(event) => setChatInput(event.target.value)} />
              <button type="submit" className="primary" disabled={!chatInput.trim()}>إرسال</button>
            </form>
            <div className="p4s-chips">
              {CHAT_SUGGESTIONS.map((suggestion) => (
                <button key={suggestion} type="button" className="p4s-chip" onClick={() => submitChat(suggestion)}>{suggestion}</button>
              ))}
            </div>
          </section>
        </div>

        <div className="p4s-studio-side">
          <section
            className="card p4s-card"
            onFocus={() => {
              focusSnapshot.current = selectedNode ? JSON.stringify([selectedNode.label, selectedNode.config]) : ''
            }}
            onBlur={logNodeEdit}
          >
            {selectedNode
              ? (
                <NodeInspector
                  key={selectedNode.id}
                  node={selectedNode}
                  canDelete={selectedNode.type !== 'trigger'}
                  onLabel={(label) => patchNode(selectedNode.id, { label })}
                  onConfig={(patch, label) => patchNode(selectedNode.id, { config: patch, ...(label !== undefined ? { label } : {}) })}
                  onAddAfter={addNodeAfter}
                  onDelete={deleteSelected}
                />
              )
              : <p className="p4s-muted">اختر خطوة من اللوحة لتعديل عنوانها وإعداداتها.</p>}
          </section>

          <section className="card p4s-card p4s-preview">
            <div className="p4s-heading"><div><span className="eyebrow">LIVE RULE PREVIEW</span><h2>القاعدة الناتجة</h2></div></div>
            {errors.length > 0
              ? <ul className="p4s-errors">{errors.map((error) => <li key={error}>{error}</li>)}</ul>
              : <p className="p4s-valid">المخطط صالح ويمكن تحويله إلى قاعدة.</p>}
            {ruleResult.ok && (
              <>
                <dl>
                  <dt>الاسم</dt><dd dir="auto">{ruleResult.rule.name}</dd>
                  <dt>trigger_type</dt><dd>{ruleResult.rule.trigger_type}</dd>
                  <dt>action_type</dt><dd>{ruleResult.rule.action_type}</dd>
                  <dt>delay_seconds</dt><dd>{delaySeconds}</dd>
                </dl>
                <pre className="p4s-code">{configPreview}</pre>
              </>
            )}
          </section>
        </div>
      </div>
    </div>
  )
}

// ---------------------------------------------------------------------------
// Integrations & self-healing watchdog
// ---------------------------------------------------------------------------

const CONNECTION_STATUSES = ['active', 'paused', 'error'] as const
type ConnectionStatus = typeof CONNECTION_STATUSES[number]

const connectionSchema = z.object({
  id: z.string().uuid(),
  provider: z.string(),
  name: z.string(),
  config: z.record(z.string(), z.unknown()).nullable().transform((value) => value ?? {}),
  webhook_key: z.string().nullable(),
  last_schema_snapshot: z.record(z.string(), z.unknown()).nullable().transform((value) => value ?? {}),
  status: z.enum(CONNECTION_STATUSES),
  secret_id: z.string().uuid().nullable(),
})
type Connection = z.infer<typeof connectionSchema>

const INCIDENT_STATUSES = ['open', 'retrying', 'auto_fixed', 'dismissed'] as const
const incidentSchema = z.object({
  id: z.string(),
  connection_id: z.string().nullable(),
  event_key: z.string(),
  incident_type: z.string(),
  status_code: z.number().nullable(),
  diagnosis_ar: z.string(),
  original_payload_sample: z.unknown(),
  proposed_patch: z.record(z.string(), z.unknown()).nullable().transform((value) => value ?? {}),
  retry_count: z.number(),
  status: z.enum(INCIDENT_STATUSES),
  created_at: z.string(),
  resolved_at: z.string().nullable(),
})
type Incident = z.infer<typeof incidentSchema>

const PROVIDERS: Array<{ id: string; name: string; icon: string; desc: string; webhook: boolean }> = [
  { id: 'instagram', name: 'Instagram', icon: '📸', desc: 'التعليقات والرسائل المباشرة', webhook: true },
  { id: 'tiktok_leads', name: 'TikTok Lead Ads', icon: '🎵', desc: 'عملاء محتملون من إعلانات تيك توك', webhook: true },
  { id: 'snap_leads', name: 'Snapchat Lead Ads', icon: '👻', desc: 'عملاء محتملون من إعلانات سناب', webhook: true },
  { id: 'meta_leads', name: 'Meta Lead Ads', icon: '📘', desc: 'نماذج العملاء المحتملين في فيسبوك وإنستغرام', webhook: true },
  { id: 'salla', name: 'سلة Salla', icon: '🛍', desc: 'الطلبات والسلات المتروكة والمدفوعات', webhook: true },
  { id: 'zid', name: 'زد Zid', icon: '🛒', desc: 'الطلبات والسلات المتروكة والمدفوعات', webhook: true },
  { id: 'shopify', name: 'Shopify', icon: '🏪', desc: 'الطلبات والدفع والسلات المتروكة', webhook: true },
  { id: 'custom_rest', name: 'Custom REST', icon: '🧩', desc: 'واجهة REST خاصة بك', webhook: false },
  { id: 'custom_graphql', name: 'Custom GraphQL', icon: '🕸', desc: 'واجهة GraphQL خاصة بك', webhook: false },
]
const CONNECTION_STATUS_AR: Record<ConnectionStatus, string> = { active: 'نشط', paused: 'متوقف', error: 'خطأ' }
const INCIDENT_STATUS_AR: Record<Incident['status'], string> = {
  open: 'مفتوح',
  retrying: 'إعادة محاولة',
  auto_fixed: 'أُصلح تلقائيًا',
  dismissed: 'متجاهَل',
}
const INCIDENT_TYPE_AR: Record<string, string> = {
  api_down: 'الخدمة متوقفة',
  rate_limit: 'تجاوز حد الطلبات',
  http_5xx: 'خطأ في خادم المزوّد',
  schema_drift: 'تغيّر شكل البيانات',
  timeout: 'انتهاء المهلة',
}

const DEMO_INCIDENTS: Incident[] = [
  {
    id: 'demo-incident-1',
    connection_id: null,
    event_key: 'salla:order.created:1042',
    incident_type: 'rate_limit',
    status_code: 429,
    diagnosis_ar: 'الخدمة الخارجية طلبت إبطاء الطلبات. سنعيد المحاولة بعد 12 ثانية بشكل تلقائي.',
    original_payload_sample: { event: 'order.created', data: { id: 1042, total: 250 } },
    proposed_patch: { kind: 'retry_policy', maxAttempts: 4, nextDelayMs: 12_000, strategy: 'exponential_jitter' },
    retry_count: 1,
    status: 'retrying',
    created_at: '2026-12-27T08:15:00.000Z',
    resolved_at: null,
  },
  {
    id: 'demo-incident-2',
    connection_id: null,
    event_key: 'shopify:orders/paid:7781',
    incident_type: 'schema_drift',
    status_code: null,
    diagnosis_ar: 'غيّر المزوّد شكل البيانات المرسلة. تغيّر اسم حقل: «customer.phone_number» أصبح «customer.mobile». يمكنك تطبيق الإصلاح المقترح بضغطة واحدة لربط الحقول الجديدة تلقائيًا.',
    original_payload_sample: { topic: 'orders/paid', customer: { mobile: '[PII]' } },
    proposed_patch: { kind: 'field_remap', remaps: [{ from: 'customer.phone_number', to: 'customer.mobile' }], requiresReview: false },
    retry_count: 0,
    status: 'open',
    created_at: '2026-12-27T09:02:00.000Z',
    resolved_at: null,
  },
  {
    id: 'demo-incident-3',
    connection_id: null,
    event_key: 'custom_rest:crm-sync:55',
    incident_type: 'api_down',
    status_code: 503,
    diagnosis_ar: 'الخدمة الخارجية لا تستجيب منذ عدة محاولات. أوقفنا هذه الخطوة مؤقتًا حتى لا تضيع الرسائل، ويمكنك استئنافها بضغطة واحدة عند عودة الخدمة.',
    original_payload_sample: { action: 'sync_contact', attempt: 4 },
    proposed_patch: { kind: 'pause_node', reason: 'repeated_outage', details: ['المحاولات: 4'] },
    retry_count: 3,
    status: 'open',
    created_at: '2026-12-27T09:40:00.000Z',
    resolved_at: null,
  },
]

const SECRET_KEY = /secret|token|password|authorization|api[_-]?key|signature|cvv|card/i

function redactSecrets(value: unknown, depth = 0): unknown {
  if (depth > 6) return '…'
  if (Array.isArray(value)) return value.slice(0, 20).map((item) => redactSecrets(item, depth + 1))
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value as JsonRecord).slice(0, 50).map(([key, nested]) => [
      key,
      SECRET_KEY.test(key) ? '[REDACTED]' : redactSecrets(nested, depth + 1),
    ]))
  }
  return value
}

function generateWebhookKey(): string {
  const bytes = new Uint8Array(12)
  crypto.getRandomValues(bytes)
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

function webhookUrl(provider: string, key: string | null): string {
  return `${API_BASE}/api/webhooks/triggers/${provider}?key=${key ?? '<مفتاح-الربط>'}`
}

function patchSummary(patch: JsonRecord): string | null {
  switch (patch.kind) {
    case 'field_remap': {
      const remaps = Array.isArray(patch.remaps) ? patch.remaps : []
      const pairs = remaps
        .filter((item): item is { from: string; to: string } =>
          item !== null && typeof item === 'object' && typeof (item as JsonRecord).from === 'string' && typeof (item as JsonRecord).to === 'string')
        .slice(0, 4)
        .map((item) => `«${item.from}» ← «${item.to}»`)
      return `إعادة ربط الحقول تلقائيًا${pairs.length ? `: ${pairs.join('، ')}` : ''}${patch.requiresReview === true ? ' (تحتاج مراجعتك)' : ''}`
    }
    case 'retry_policy': {
      const attempts = typeof patch.maxAttempts === 'number' ? ` حتى ${patch.maxAttempts} محاولات` : ''
      return `سياسة إعادة محاولة بتأخير متزايد${attempts}`
    }
    case 'pause_node': {
      const reasons: Record<string, string> = {
        missing_fields: 'حقول مفقودة',
        type_changed: 'تغيّر نوع الحقول',
        repeated_outage: 'تعطل متكرر في الخدمة',
      }
      const reason = typeof patch.reason === 'string' ? reasons[patch.reason] : undefined
      return `إيقاف الخطوة المتأثرة مؤقتًا${reason ? ` بسبب: ${reason}` : ''}`
    }
    default:
      return null
  }
}

function nextRetryHint(patch: JsonRecord): string | null {
  const delay = patch.nextDelayMs
  if (typeof delay !== 'number' || !Number.isFinite(delay) || delay <= 0) return null
  return `بعد ${Math.max(1, Math.round(delay / 1000))} ث`
}

interface SaveConnectionInput {
  existing: Connection | null
  provider: string
  name: string
  config: JsonRecord
  status: ConnectionStatus
}

function ProviderCard({ provider, connections, canManage, onSave, onDelete, busy }: {
  provider: typeof PROVIDERS[number]
  connections: Connection[]
  canManage: boolean
  onSave: (input: SaveConnectionInput) => Promise<boolean>
  onDelete: (connection: Connection) => Promise<void>
  busy: boolean
}) {
  const saved = connections.find((item) => item.provider === 'instagram')
  const savedKeywords = Array.isArray(saved?.config.keywords)
    ? saved.config.keywords.filter((item): item is string => typeof item === 'string')
    : null
  const [keywordDraft, setKeywordDraft] = useState<string[] | null>(null)
  const [keywordInput, setKeywordInput] = useState('')
  const [sampleComment, setSampleComment] = useState('السلام عليكم، مهتم وأبغى أعرف السعر')
  const [editingId, setEditingId] = useState<string | null>(null)
  const [name, setName] = useState(provider.name)
  const [baseUrl, setBaseUrl] = useState('')
  const [formOpen, setFormOpen] = useState(false)

  const keywords = keywordDraft ?? savedKeywords ?? [...DEFAULT_TRIGGER_KEYWORDS]
  const matches = matchTriggerKeywords(sampleComment, keywords)
  const isCustom = provider.id === 'custom_rest' || provider.id === 'custom_graphql'
  const badge: ConnectionStatus | 'none' = connections.length === 0
    ? 'none'
    : connections.some((item) => item.status === 'error')
      ? 'error'
      : connections.some((item) => item.status === 'active') ? 'active' : 'paused'

  const addKeyword = () => {
    const value = keywordInput.trim()
    if (!value || keywords.includes(value) || keywords.length >= 20) return
    setKeywordDraft([...keywords, value.slice(0, 40)])
    setKeywordInput('')
  }

  const openForm = (connection: Connection | null) => {
    setEditingId(connection?.id ?? null)
    setName(connection?.name ?? provider.name)
    setBaseUrl(typeof connection?.config.baseUrl === 'string' ? connection.config.baseUrl : '')
    setFormOpen(true)
  }

  const buildConfig = (existing: Connection | null): JsonRecord => {
    const config: JsonRecord = { ...(existing?.config ?? {}) }
    if (provider.id === 'instagram') config.keywords = keywords
    if (isCustom) config.baseUrl = baseUrl.trim()
    return config
  }

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    const existing = editingId ? connections.find((item) => item.id === editingId) ?? null : null
    const ok = await onSave({
      existing,
      provider: provider.id,
      name: name.trim(),
      config: buildConfig(existing),
      status: existing?.status ?? 'active',
    })
    if (ok) {
      setFormOpen(false)
      setEditingId(null)
    }
  }

  return (
    <article className="p4s-provider">
      <header>
        <h3>{provider.icon} {provider.name}</h3>
        <span className={`p4s-badge ${badge}`}>{badge === 'none' ? 'غير متصل' : CONNECTION_STATUS_AR[badge]}</span>
      </header>
      <small>{provider.desc}</small>

      {provider.id === 'instagram' && (
        <>
          <span className="p4s-muted">كلمات المحفز (مثل «مهتم» / «السعر»):</span>
          <div className="p4s-keywords">
            {keywords.map((keyword) => (
              <span className="p4s-keyword" key={keyword}>
                {keyword}
                <button type="button" aria-label={`حذف ${keyword}`} onClick={() => setKeywordDraft(keywords.filter((item) => item !== keyword))}>×</button>
              </span>
            ))}
          </div>
          <div className="p4s-inline-form">
            <input
              type="text"
              value={keywordInput}
              maxLength={40}
              placeholder="اكتب مهتم"
              onChange={(event) => setKeywordInput(event.target.value)}
              onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); addKeyword() } }}
            />
            <button type="button" className="p4s-btn" onClick={addKeyword}>إضافة</button>
          </div>
          <label className="p4s-field">تعليق تجريبي لاختبار المطابقة
            <input type="text" value={sampleComment} maxLength={300} onChange={(event) => setSampleComment(event.target.value)} />
          </label>
          <span className="p4s-match">
            {matches.length > 0
              ? <>سيُطلق المحفز — الكلمات المطابقة: <strong>{matches.join('، ')}</strong></>
              : 'لن يُطلق المحفز: لا توجد كلمة مطابقة.'}
          </span>
        </>
      )}

      {connections.map((connection) => (
        <div key={connection.id} className="p4s-provider">
          <header>
            <strong>{connection.name}</strong>
            <span className={`p4s-badge ${connection.status}`}>{CONNECTION_STATUS_AR[connection.status]}</span>
          </header>
          {provider.webhook
            ? (
              <>
                <small>الصق هذا الرابط في إعدادات {provider.name}:</small>
                <code className="p4s-url">{webhookUrl(provider.id, connection.webhook_key)}</code>
              </>
            )
            : <small>العنوان الأساسي: {typeof connection.config.baseUrl === 'string' && connection.config.baseUrl ? connection.config.baseUrl : 'غير محدد'}</small>}
          {canManage && (
            <div className="p4s-provider-actions">
              <button type="button" className="p4s-btn small" disabled={busy} onClick={() => openForm(connection)}>تعديل</button>
              {provider.id === 'instagram' && (
                <button
                  type="button"
                  className="p4s-btn small"
                  disabled={busy || keywordDraft === null}
                  onClick={() => void onSave({ existing: connection, provider: provider.id, name: connection.name, config: buildConfig(connection), status: connection.status })
                    .then((ok) => { if (ok) setKeywordDraft(null) })}
                >حفظ الكلمات</button>
              )}
              <button
                type="button"
                className="p4s-btn small"
                disabled={busy}
                onClick={() => void onSave({
                  existing: connection,
                  provider: provider.id,
                  name: connection.name,
                  config: connection.config,
                  status: connection.status === 'active' ? 'paused' : 'active',
                })}
              >{connection.status === 'active' ? 'إيقاف مؤقت' : 'تفعيل'}</button>
              <button type="button" className="p4s-btn small danger" disabled={busy} onClick={() => void onDelete(connection)}>حذف</button>
            </div>
          )}
        </div>
      ))}

      {connections.length === 0 && provider.webhook && (
        <small>سيظهر رابط الـ Webhook هنا بعد الربط:
          <code className="p4s-url">{webhookUrl(provider.id, null)}</code>
        </small>
      )}

      {canManage
        ? formOpen
          ? (
            <form className="p4s-inspector-fields" onSubmit={(event) => void submit(event)}>
              <label className="p4s-field">اسم الربط
                <input type="text" required maxLength={120} value={name} onChange={(event) => setName(event.target.value)} />
              </label>
              {isCustom && (
                <label className="p4s-field">العنوان الأساسي (Base URL — https فقط)
                  <input type="url" dir="ltr" required pattern="https://.*" value={baseUrl} placeholder="https://api.example.com" onChange={(event) => setBaseUrl(event.target.value)} />
                </label>
              )}
              <div className="p4s-provider-actions">
                <button type="submit" className="primary" disabled={busy || !name.trim()}>{editingId ? 'حفظ التعديلات' : 'ربط'}</button>
                <button type="button" className="p4s-btn" onClick={() => { setFormOpen(false); setEditingId(null) }}>إلغاء</button>
              </div>
            </form>
          )
          : (
            <div className="p4s-provider-actions">
              <button type="button" className="p4s-btn" disabled={busy} onClick={() => openForm(null)}>
                {connections.length === 0 ? 'ربط الآن' : 'إضافة ربط آخر'}
              </button>
            </div>
          )
        : <small>إدارة الربط تتطلب دور مالك أو مدير.</small>}
    </article>
  )
}

interface TesterResult {
  status: number
  ok: boolean
  bodyPreview: string
  truncated: boolean
  preview: boolean
}

function CustomTester({ workspace, connections, live }: { workspace: P2Workspace; connections: Connection[]; live: boolean }) {
  const [kind, setKind] = useState<'rest' | 'graphql'>('rest')
  const [choice, setChoice] = useState('')
  const [method, setMethod] = useState<'GET' | 'POST' | 'PUT' | 'PATCH'>('GET')
  const [path, setPath] = useState('/health')
  const [bodyText, setBodyText] = useState('')
  const [query, setQuery] = useState('{ shop { name } }')
  const [variablesText, setVariablesText] = useState('{}')
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<Notice>(null)
  const [result, setResult] = useState<TesterResult | null>(null)
  const canManage = live ? isManager(workspace) : true

  const options = live
    ? connections.filter((item) => item.provider === (kind === 'rest' ? 'custom_rest' : 'custom_graphql'))
    : [{ id: 'demo-connection', name: kind === 'rest' ? 'Custom REST تجريبي' : 'Custom GraphQL تجريبي' }]
  const connectionId = options.some((item) => item.id === choice) ? choice : options[0]?.id ?? ''

  const run = async (event: FormEvent) => {
    event.preventDefault()
    setNotice(null)
    let body: unknown
    let variables: JsonRecord | undefined
    try {
      if (kind === 'rest' && method !== 'GET' && bodyText.trim()) body = JSON.parse(bodyText)
      if (kind === 'graphql' && variablesText.trim()) {
        const parsed: unknown = JSON.parse(variablesText)
        if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('variables')
        variables = parsed as JsonRecord
      }
    } catch {
      setNotice({ text: 'JSON غير صالح، راجع الجسم أو المتغيرات.', tone: 'error' })
      return
    }
    if (!live) {
      setResult({ status: 200, ok: true, bodyPreview: JSON.stringify({ ok: true, message: 'استجابة تجريبية' }, null, 2), truncated: false, preview: true })
      return
    }
    if (!workspace.accessToken || !workspace.organizationId || !connectionId) return
    setBusy(true)
    try {
      const response = await callP2Api<Omit<TesterResult, 'preview'>>('/api/integrations/custom/test', workspace.accessToken, {
        organizationId: workspace.organizationId,
        connectionId,
        kind,
        ...(kind === 'rest' ? { method, path: path.trim(), ...(body !== undefined ? { body } : {}) } : { query, ...(variables ? { variables } : {}) }),
      })
      setResult({ ...response, preview: false })
    } catch (error) {
      setResult(null)
      setNotice({ text: describeError(error, 'تعذر تنفيذ الاختبار.'), tone: 'error' })
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="card p4s-card">
      <div className="p4s-heading">
        <div><span className="eyebrow">CUSTOM API TESTER</span><h2>اختبار REST / GraphQL مخصص</h2></div>
        {!live && <span className="p4s-tag warn">معاينة</span>}
      </div>
      <p className="p4s-muted">يُنفَّذ من الخادم فقط مع حماية SSRF؛ لا تُرسل أي أسرار من المتصفح.</p>
      {!canManage
        ? <p className="p4s-notice error">هذه الأداة تتطلب دور مالك أو مدير.</p>
        : (
          <form className="p4s-tester-grid" onSubmit={(event) => void run(event)}>
            <label className="p4s-field">النوع
              <select value={kind} onChange={(event) => setKind(event.target.value === 'graphql' ? 'graphql' : 'rest')}>
                <option value="rest">REST</option>
                <option value="graphql">GraphQL</option>
              </select>
            </label>
            <label className="p4s-field">الربط
              <select value={connectionId} onChange={(event) => setChoice(event.target.value)}>
                {options.length === 0 && <option value="">لا يوجد ربط من هذا النوع</option>}
                {options.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
              </select>
            </label>
            {kind === 'rest'
              ? (
                <>
                  <label className="p4s-field">الطريقة
                    <select value={method} onChange={(event) => setMethod(event.target.value as typeof method)}>
                      {['GET', 'POST', 'PUT', 'PATCH'].map((item) => <option key={item} value={item}>{item}</option>)}
                    </select>
                  </label>
                  <label className="p4s-field">المسار
                    <input type="text" dir="ltr" maxLength={500} value={path} onChange={(event) => setPath(event.target.value)} />
                  </label>
                  {method !== 'GET' && (
                    <label className="p4s-field full">الجسم (JSON)
                      <textarea dir="ltr" rows={4} value={bodyText} placeholder='{"name":"test"}' onChange={(event) => setBodyText(event.target.value)} />
                    </label>
                  )}
                </>
              )
              : (
                <>
                  <label className="p4s-field full">الاستعلام (Query)
                    <textarea dir="ltr" rows={4} maxLength={20_000} value={query} onChange={(event) => setQuery(event.target.value)} />
                  </label>
                  <label className="p4s-field full">المتغيرات (JSON)
                    <textarea dir="ltr" rows={3} value={variablesText} onChange={(event) => setVariablesText(event.target.value)} />
                  </label>
                </>
              )}
            <div className="full">
              <button type="submit" className="primary" disabled={busy || !connectionId}>{busy ? 'جارٍ التنفيذ…' : 'تنفيذ الاختبار'}</button>
            </div>
          </form>
        )}
      {notice && <p className={`p4s-notice${notice.tone === 'error' ? ' error' : ''}`} role="status" style={{ marginTop: 10 }}>{notice.text}</p>}
      {result && (
        <div className="p4s-result">
          <strong className={result.ok ? 'ok' : 'bad'}>
            الحالة: {result.status} — {result.ok ? 'نجاح' : 'فشل'}{result.preview ? ' (معاينة)' : ''}
          </strong>
          {result.truncated && <span className="p4s-muted"> • تم اقتطاع الاستجابة</span>}
          <pre className="p4s-code">{result.bodyPreview}</pre>
        </div>
      )}
    </section>
  )
}

function IncidentsPanel({ workspace, live }: { workspace: P2Workspace; live: boolean }) {
  const [incidents, setIncidents] = useState<Incident[]>(() => (live ? [] : DEMO_INCIDENTS))
  const [loadedOrgId, setLoadedOrgId] = useState<string | null>(null)
  const [fixingId, setFixingId] = useState<string | null>(null)
  const [notice, setNotice] = useState<Notice>(null)
  const canManage = live ? isManager(workspace) : true
  const loading = live && loadedOrgId !== workspace.organizationId

  useEffect(() => {
    const client = workspace.client
    const orgId = workspace.organizationId
    if (!live || !client || !orgId) return
    let active = true
    void Promise.resolve(client.from('webhook_drift_incidents')
      .select('id, connection_id, event_key, incident_type, status_code, diagnosis_ar, original_payload_sample, proposed_patch, retry_count, status, created_at, resolved_at')
      .eq('organization_id', orgId)
      .order('created_at', { ascending: false })
      .limit(30))
      .then(({ data, error }) => {
        if (!active) return
        if (error) throw new Error('WATCHDOG_LOAD_FAILED')
        setIncidents(incidentSchema.array().parse(data))
      })
      .catch((error: unknown) => {
        if (active) setNotice({ text: describeError(error, 'تعذر تحميل حوادث الحارس.'), tone: 'error' })
      })
      .finally(() => { if (active) setLoadedOrgId(orgId) })
    return () => { active = false }
  }, [live, workspace.client, workspace.organizationId])

  const markFixed = (id: string) => {
    setIncidents((current) => current.map((item) => (item.id === id
      ? { ...item, status: 'auto_fixed', resolved_at: new Date().toISOString() }
      : item)))
  }

  const autoFix = async (incident: Incident) => {
    setNotice(null)
    if (!live) {
      markFixed(incident.id)
      setNotice({ text: 'معاينة: تم تطبيق الإصلاح محليًا فقط ولا تُحفظ البيانات.', tone: 'info' })
      return
    }
    if (!workspace.accessToken || !workspace.organizationId) return
    setFixingId(incident.id)
    try {
      await callP2Api<{ incidentId: string; status: 'auto_fixed'; patchKind: string }>(
        `/api/watchdog/incidents/${encodeURIComponent(incident.id)}/auto-fix`,
        workspace.accessToken,
        { organizationId: workspace.organizationId },
      )
      markFixed(incident.id)
      setNotice({ text: 'تم تطبيق الإصلاح التلقائي بنجاح.', tone: 'info' })
    } catch (error) {
      setNotice({ text: describeError(error, 'تعذر تطبيق الإصلاح التلقائي.'), tone: 'error' })
    } finally {
      setFixingId(null)
    }
  }

  return (
    <section className="card p4s-card">
      <div className="p4s-heading">
        <div><span className="eyebrow">SELF-HEALING WATCHDOG</span><h2>حوادث الحارس الذاتي</h2></div>
        {live ? <span className="p4s-tag">{incidents.length} حادثة</span> : <span className="p4s-tag warn">معاينة</span>}
      </div>
      {notice && <p className={`p4s-notice${notice.tone === 'error' ? ' error' : ''}`} role="status" style={{ marginTop: 10 }}>{notice.text}</p>}
      {loading && <p className="p4s-muted">جارٍ تحميل الحوادث…</p>}
      {!loading && incidents.length === 0 && <p className="p4s-muted">لا توجد حوادث؛ كل التكاملات تعمل بسلاسة.</p>}
      <div className="p4s-incidents">
        {incidents.map((incident) => {
          const hint = nextRetryHint(incident.proposed_patch)
          const summary = patchSummary(incident.proposed_patch)
          const fixable = canManage && (incident.status === 'open' || incident.status === 'retrying')
          return (
            <article className="p4s-incident" key={incident.id}>
              <header>
                <span className={`p4s-badge ${incident.status}`}>{INCIDENT_STATUS_AR[incident.status]}</span>
                <span className="p4s-type-chip">{INCIDENT_TYPE_AR[incident.incident_type] ?? incident.incident_type}</span>
                {incident.status_code !== null && <span className="p4s-type-chip">HTTP {incident.status_code}</span>}
              </header>
              <p>{incident.diagnosis_ar}</p>
              <div className="p4s-incident-meta">
                <span>المحاولات: {incident.retry_count}</span>
                {hint && incident.status !== 'auto_fixed' && <span>المحاولة التالية: {hint}</span>}
                <span>الإنشاء: {formatDateTime(incident.created_at)}</span>
                {incident.resolved_at && <span>الحل: {formatDateTime(incident.resolved_at)}</span>}
              </div>
              {summary && <div className="p4s-patch">الإصلاح المقترح: {summary}</div>}
              {fixable && (
                <button
                  type="button"
                  className="primary p4s-autofix"
                  disabled={fixingId !== null}
                  onClick={() => void autoFix(incident)}
                >
                  {fixingId === incident.id ? 'جارٍ الإصلاح…' : live ? 'إصلاح تلقائي' : 'إصلاح تلقائي (معاينة)'}
                </button>
              )}
              <details>
                <summary>عينة البيانات الأصلية</summary>
                <pre className="p4s-code">{JSON.stringify(redactSecrets(incident.original_payload_sample ?? {}), null, 2)}</pre>
              </details>
            </article>
          )
        })}
      </div>
      {!canManage && <p className="p4s-muted">الإصلاح التلقائي يتطلب دور مالك أو مدير.</p>}
    </section>
  )
}

export function IntegrationsWatchdogView({ workspace }: { workspace: P2Workspace }) {
  const live = isLiveWorkspace(workspace)
  const canManage = isManager(workspace)
  const [connections, setConnections] = useState<Connection[]>([])
  const [loadedOrgId, setLoadedOrgId] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<Notice>(null)
  const loading = live && loadedOrgId !== workspace.organizationId

  useEffect(() => {
    const client = workspace.client
    const orgId = workspace.organizationId
    if (!live || !client || !orgId) return
    let active = true
    void Promise.resolve(client.from('integration_connections')
      .select('id, provider, name, config, webhook_key, last_schema_snapshot, status, secret_id')
      .eq('organization_id', orgId)
      .order('created_at', { ascending: true }))
      .then(({ data, error }) => {
        if (!active) return
        if (error) throw new Error('INTEGRATIONS_LOAD_FAILED')
        setConnections(connectionSchema.array().parse(data))
      })
      .catch((error: unknown) => {
        if (active) setNotice({ text: describeError(error, 'تعذر تحميل التكاملات.'), tone: 'error' })
      })
      .finally(() => { if (active) setLoadedOrgId(orgId) })
    return () => { active = false }
  }, [live, workspace.client, workspace.organizationId])

  const saveConnection = async (input: SaveConnectionInput): Promise<boolean> => {
    setNotice(null)
    if (!canManage && live) return false
    const webhookKey = input.existing?.webhook_key ?? generateWebhookKey()
    const build = (id: string): Connection => ({
      id,
      provider: input.provider,
      name: input.name,
      config: input.config,
      webhook_key: webhookKey,
      last_schema_snapshot: input.existing?.last_schema_snapshot ?? {},
      status: input.status,
      secret_id: input.existing?.secret_id ?? null,
    })
    const upsertLocal = (row: Connection) => setConnections((current) => (
      current.some((item) => item.id === row.id)
        ? current.map((item) => (item.id === row.id ? row : item))
        : [...current, row]
    ))
    const client = workspace.client
    if (!live || !client || !workspace.organizationId) {
      upsertLocal(build(input.existing?.id ?? `demo-${webhookKey.slice(0, 8)}`))
      setNotice({ text: 'معاينة: تم الحفظ محليًا فقط ولا تُحفظ البيانات.', tone: 'info' })
      return true
    }
    setBusy(true)
    try {
      const { data, error } = await client.rpc('upsert_integration_connection', {
        p_org_id: workspace.organizationId,
        p_id: input.existing?.id ?? null,
        p_provider: input.provider,
        p_name: input.name,
        p_config: input.config,
        p_secret_id: input.existing?.secret_id ?? null,
        p_webhook_key: webhookKey,
        p_last_schema_snapshot: input.existing?.last_schema_snapshot ?? {},
        p_status: input.status,
      })
      if (error || typeof data !== 'string') throw error ?? new Error('INVALID_INTEGRATION_CONNECTION')
      upsertLocal(build(data))
      setNotice({ text: 'تم حفظ الربط. أضف مفاتيح المزوّد من شاشة الخزنة (Vault) وليس من هنا.', tone: 'info' })
      return true
    } catch (error) {
      setNotice({ text: describeError(error, 'تعذر حفظ الربط.'), tone: 'error' })
      return false
    } finally {
      setBusy(false)
    }
  }

  const deleteConnection = async (connection: Connection) => {
    setNotice(null)
    const client = workspace.client
    if (!live || !client || !workspace.organizationId) {
      setConnections((current) => current.filter((item) => item.id !== connection.id))
      setNotice({ text: 'معاينة: تم الحذف محليًا فقط.', tone: 'info' })
      return
    }
    setBusy(true)
    try {
      const { error } = await client.rpc('delete_integration_connection', {
        p_org_id: workspace.organizationId,
        p_id: connection.id,
      })
      if (error) throw error
      setConnections((current) => current.filter((item) => item.id !== connection.id))
      setNotice({ text: 'تم حذف الربط.', tone: 'info' })
    } catch (error) {
      setNotice({ text: describeError(error, 'تعذر حذف الربط.'), tone: 'error' })
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="p4s-page">
      <section className="card p4s-card">
        <div className="p4s-heading">
          <div><span className="eyebrow">INTEGRATIONS & WATCHDOG</span><h2>التكاملات وحارس الإصلاح الذاتي</h2></div>
          {live
            ? <span className="p4s-tag">{workspace.organizationName ?? 'مباشر'}</span>
            : <span className="p4s-tag warn">معاينة محلية — لا تُحفظ البيانات</span>}
        </div>
        <p className="p4s-muted">
          مفاتيح المزوّدين وأسرار الـ Webhook تُدار من شاشة الخزنة (Vault) الموجودة؛ لا تُدخل أي أسرار هنا.
          الروابط أدناه آمنة للصق في لوحة المزوّد.
        </p>
        {loading && <p className="p4s-muted">جارٍ تحميل التكاملات…</p>}
        {notice && <p className={`p4s-notice${notice.tone === 'error' ? ' error' : ''}`} role="status" style={{ marginTop: 10 }}>{notice.text}</p>}
        <div className="p4s-provider-grid" style={{ marginTop: 14 }}>
          {PROVIDERS.map((provider) => (
            <ProviderCard
              key={provider.id}
              provider={provider}
              connections={connections.filter((item) => item.provider === provider.id)}
              canManage={live ? canManage : true}
              busy={busy || loading}
              onSave={saveConnection}
              onDelete={deleteConnection}
            />
          ))}
        </div>
      </section>
      <CustomTester workspace={workspace} connections={connections} live={live} />
      <IncidentsPanel workspace={workspace} live={live} />
    </div>
  )
}
