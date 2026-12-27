import { z } from 'zod'

export const FLOW_NODE_TYPES = [
  'trigger',
  'condition',
  'delay',
  'ai_agent',
  'whatsapp_send',
  'webhook_api',
  'invoice_payment',
  'stage_update',
  'ab_split',
] as const

export type FlowNodeType = typeof FLOW_NODE_TYPES[number]

export interface FlowNode {
  id: string
  type: FlowNodeType
  label: string
  config: Record<string, unknown>
  position: { x: number; y: number }
}

export interface FlowEdge {
  id: string
  source: string
  target: string
  label?: string
}

export interface FlowGraph {
  nodes: FlowNode[]
  edges: FlowEdge[]
}

export interface AutomationRuleLike {
  id?: string
  name: string
  trigger_type: string
  action_type: string
  config: Record<string, unknown>
  enabled?: boolean
}

const MAX_NODES = 60
const LAYER_GAP = 220
const ROW_GAP = 110
const MAX_DELAY_SECONDS = 30 * 86_400
const YES_LABEL = 'نعم'
const NO_LABEL = 'لا'

export const flowGraphSchema = z.object({
  nodes: z.array(
    z.object({
      id: z.string().min(1),
      type: z.enum(FLOW_NODE_TYPES),
      label: z.string(),
      config: z.record(z.string(), z.unknown()).default({}),
      position: z.object({ x: z.number(), y: z.number() }).default({ x: 0, y: 0 }),
    }),
  ),
  edges: z.array(
    z.object({
      id: z.string().min(1),
      source: z.string(),
      target: z.string(),
      label: z.string().optional(),
    }),
  ),
})

const NODE_LABELS_AR: Record<FlowNodeType, string> = {
  trigger: 'المحفز',
  condition: 'شرط',
  delay: 'تأخير',
  ai_agent: 'رد الذكاء الاصطناعي',
  whatsapp_send: 'رسالة واتساب',
  webhook_api: 'استدعاء Webhook',
  invoice_payment: 'فاتورة / دفع',
  stage_update: 'تحديث المرحلة',
  ab_split: 'اختبار A/B',
}

const TRIGGER_LABELS_AR: Record<string, string> = {
  comment: 'تعليق جديد',
  direct_message: 'رسالة مباشرة',
  lead_form: 'نموذج عميل محتمل',
  order_created: 'طلب جديد',
  order_updated: 'تحديث طلب',
  abandoned_cart: 'سلة متروكة',
  payment_completed: 'اكتمال الدفع',
}

const ACTION_NODE_TYPES = ['whatsapp_send', 'ai_agent', 'webhook_api', 'invoice_payment', 'stage_update'] as const

const NODE_TYPE_TO_ACTION: Record<string, string> = {
  whatsapp_send: 'send_whatsapp',
  ai_agent: 'ai_reply',
  webhook_api: 'call_webhook',
  invoice_payment: 'create_invoice',
  stage_update: 'update_stage',
}

const ACTION_TO_NODE_TYPE: Record<string, FlowNodeType> = {
  whatsapp_send: 'whatsapp_send',
  send_whatsapp: 'whatsapp_send',
  send_message: 'whatsapp_send',
  ai_reply: 'ai_agent',
  ai_agent: 'ai_agent',
  webhook: 'webhook_api',
  call_webhook: 'webhook_api',
  create_invoice: 'invoice_payment',
  payment_link: 'invoice_payment',
  update_stage: 'stage_update',
  move_stage: 'stage_update',
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function nodeTitle(node: FlowNode): string {
  return node.label && node.label.trim() ? node.label : node.id
}

function uniqueId(prefix: string, used: ReadonlySet<string>): string {
  let n = 1
  while (used.has(`${prefix}-${n}`)) n += 1
  return `${prefix}-${n}`
}

function isBranching(type: FlowNodeType): boolean {
  return type === 'condition' || type === 'ab_split'
}

function isPrimaryLabel(label: string | undefined): boolean {
  if (label === undefined) return false
  const normalized = label.trim().toLowerCase()
  return normalized === YES_LABEL || normalized === 'yes' || normalized === 'a'
}

/** Follows the primary (yes / A / first) edge from the trigger; guards against cycles. */
function pickMainEdge(graph: FlowGraph, nodeId: string): FlowEdge | undefined {
  const outgoing = graph.edges.filter((edge) => edge.source === nodeId)
  if (outgoing.length <= 1) return outgoing[0]
  return outgoing.find((edge) => isPrimaryLabel(edge.label)) ?? outgoing[0]
}

function mainPath(graph: FlowGraph): string[] {
  const trigger = graph.nodes.find((node) => node.type === 'trigger')
  if (!trigger) return []
  const path = [trigger.id]
  const seen = new Set(path)
  let current = trigger.id
  for (;;) {
    const edge = pickMainEdge(graph, current)
    if (!edge || seen.has(edge.target) || !graph.nodes.some((node) => node.id === edge.target)) break
    path.push(edge.target)
    seen.add(edge.target)
    current = edge.target
  }
  return path
}

export function layoutFlowGraph(graph: FlowGraph): FlowGraph {
  const next = clone(graph)
  const { nodes, edges } = next
  const indexById = new Map<string, number>()
  nodes.forEach((node, index) => {
    if (!indexById.has(node.id)) indexById.set(node.id, index)
  })

  const outgoing: number[][] = nodes.map(() => [])
  const incoming: number[][] = nodes.map(() => [])
  const inDegree = nodes.map(() => 0)
  for (const edge of edges) {
    const s = indexById.get(edge.source)
    const t = indexById.get(edge.target)
    if (s === undefined || t === undefined || s === t) continue
    outgoing[s].push(t)
    incoming[t].push(s)
    inDegree[t] += 1
  }

  const layer = nodes.map(() => 0)
  const processed = new Set<number>()
  const queue: number[] = []
  inDegree.forEach((degree, index) => {
    if (degree === 0) queue.push(index)
  })
  for (let head = 0; head < queue.length; head += 1) {
    const s = queue[head]
    processed.add(s)
    for (const t of outgoing[s]) {
      layer[t] = Math.max(layer[t], layer[s] + 1)
      inDegree[t] -= 1
      if (inDegree[t] === 0) queue.push(t)
    }
  }
  let maxLayer = 0
  for (const index of processed) maxLayer = Math.max(maxLayer, layer[index])
  if (processed.size < nodes.length) {
    maxLayer += 1
    nodes.forEach((_node, index) => {
      if (!processed.has(index)) layer[index] = maxLayer
    })
  }

  const row = nodes.map(() => Number.POSITIVE_INFINITY)
  for (let current = 0; current <= maxLayer; current += 1) {
    const members: { index: number; key: number }[] = []
    nodes.forEach((_node, index) => {
      if (layer[index] !== current) return
      let key = Number.POSITIVE_INFINITY
      for (const parent of incoming[index]) {
        if (layer[parent] < current && Number.isFinite(row[parent])) {
          key = Math.min(key, row[parent] * 100 + outgoing[parent].indexOf(index))
        }
      }
      members.push({ index, key })
    })
    members.sort((a, b) => (a.key === b.key ? a.index - b.index : a.key < b.key ? -1 : 1))
    members.forEach((member, rank) => {
      row[member.index] = rank
    })
  }

  nodes.forEach((node, index) => {
    node.position = { x: (maxLayer - layer[index]) * LAYER_GAP, y: row[index] * ROW_GAP }
  })
  return next
}

export function validateFlowGraph(graph: FlowGraph): { ok: true } | { ok: false; errors: string[] } {
  try {
    if (!isRecord(graph) || !Array.isArray(graph.nodes) || !Array.isArray(graph.edges)) {
      return { ok: false, errors: ['المخطط غير صالح'] }
    }
    const errors: string[] = []
    const { nodes, edges } = graph

    if (nodes.length > MAX_NODES) errors.push(`عدد الخطوات يتجاوز الحد الأقصى (${MAX_NODES})`)

    const triggers = nodes.filter((node) => node.type === 'trigger')
    if (triggers.length === 0) errors.push('لا يوجد محفز في المخطط')
    else if (triggers.length > 1) errors.push('يوجد أكثر من محفز واحد، والمسموح محفز واحد فقط')

    const byId = new Map<string, FlowNode>()
    for (const node of nodes) {
      if (!(FLOW_NODE_TYPES as readonly string[]).includes(node.type)) {
        errors.push(`نوع خطوة غير معروف: ${String(node.type)}`)
      }
      if (byId.has(node.id)) errors.push(`معرّف مكرر للخطوة: ${node.id}`)
      else byId.set(node.id, node)
    }

    const outgoing = new Map<string, string[]>()
    const inDegree = new Map<string, number>()
    for (const id of byId.keys()) {
      outgoing.set(id, [])
      inDegree.set(id, 0)
    }
    for (const edge of edges) {
      const source = byId.get(edge.source)
      const target = byId.get(edge.target)
      if (!source || !target) {
        errors.push(`الرابط «${edge.id}» يشير إلى خطوة غير موجودة`)
        continue
      }
      if (edge.source === edge.target) {
        errors.push(`الخطوة «${nodeTitle(source)}» مرتبطة بنفسها`)
        continue
      }
      outgoing.get(edge.source)?.push(edge.target)
      inDegree.set(edge.target, (inDegree.get(edge.target) ?? 0) + 1)
    }

    for (const [id, targets] of outgoing) {
      const node = byId.get(id)
      if (!node) continue
      const limit = isBranching(node.type) ? 2 : 1
      if (targets.length > limit) {
        errors.push(`الخطوة «${nodeTitle(node)}» لها روابط خارجة أكثر من المسموح (${limit})`)
      }
    }

    const degree = new Map(inDegree)
    const queue = [...degree.entries()].filter(([, value]) => value === 0).map(([id]) => id)
    let visited = 0
    for (let head = 0; head < queue.length; head += 1) {
      visited += 1
      for (const target of outgoing.get(queue[head]) ?? []) {
        const left = (degree.get(target) ?? 0) - 1
        degree.set(target, left)
        if (left === 0) queue.push(target)
      }
    }
    if (visited < byId.size) errors.push('المخطط يحتوي على حلقة مغلقة، ويجب أن يكون بلا دورات')

    if (triggers.length === 1) {
      const reachable = new Set<string>([triggers[0].id])
      const pending = [triggers[0].id]
      for (let head = 0; head < pending.length; head += 1) {
        for (const target of outgoing.get(pending[head]) ?? []) {
          if (!reachable.has(target)) {
            reachable.add(target)
            pending.push(target)
          }
        }
      }
      for (const [id, node] of byId) {
        if (!reachable.has(id)) errors.push(`الخطوة «${nodeTitle(node)}» غير متصلة بالمحفز`)
      }
    }

    return errors.length === 0 ? { ok: true } : { ok: false, errors }
  } catch {
    return { ok: false, errors: ['المخطط غير صالح'] }
  }
}

function positionsMissing(graph: FlowGraph): boolean {
  return graph.nodes.every((node) => node.position.x === 0 && node.position.y === 0)
}

function triggerLabel(triggerType: string): string {
  return TRIGGER_LABELS_AR[triggerType] ?? (triggerType.trim() || NODE_LABELS_AR.trigger)
}

function synthesizeFlow(rule: AutomationRuleLike, config: Record<string, unknown>): FlowGraph {
  const nodes: FlowNode[] = []
  const edges: FlowEdge[] = []
  const zero = { x: 0, y: 0 }
  const link = (source: string, target: string, label?: string) => {
    const edge: FlowEdge = { id: `edge-${edges.length + 1}`, source, target }
    if (label !== undefined) edge.label = label
    edges.push(edge)
  }

  nodes.push({
    id: 'trigger',
    type: 'trigger',
    label: triggerLabel(rule.trigger_type),
    config: { trigger_type: rule.trigger_type },
    position: { ...zero },
  })
  let previous = 'trigger'
  let pendingLabel: string | undefined

  const delaySeconds = config.delay_seconds
  if (typeof delaySeconds === 'number' && Number.isFinite(delaySeconds) && delaySeconds > 0) {
    nodes.push({
      id: 'delay-1',
      type: 'delay',
      label: `${NODE_LABELS_AR.delay} ${formatDurationAr(delaySeconds)}`,
      config: { seconds: delaySeconds },
      position: { ...zero },
    })
    link(previous, 'delay-1')
    previous = 'delay-1'
  }

  if (typeof config.condition === 'string') {
    nodes.push({
      id: 'condition-1',
      type: 'condition',
      label: NODE_LABELS_AR.condition,
      config: { expression: config.condition },
      position: { ...zero },
    })
    link(previous, 'condition-1')
    previous = 'condition-1'
    pendingLabel = YES_LABEL
  }

  const actionType = ACTION_TO_NODE_TYPE[rule.action_type] ?? 'whatsapp_send'
  const actionConfig: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(config)) {
    if (key !== 'delay_seconds' && key !== 'condition' && key !== 'flow') actionConfig[key] = clone(value)
  }
  const actionId = `${actionType}-1`
  nodes.push({
    id: actionId,
    type: actionType,
    label: NODE_LABELS_AR[actionType],
    config: actionConfig,
    position: { ...zero },
  })
  link(previous, actionId, pendingLabel)

  return { nodes, edges }
}

export function ruleToFlowchart(rule: AutomationRuleLike): FlowGraph {
  const config = isRecord(rule.config) ? rule.config : {}
  const parsed = flowGraphSchema.safeParse(config.flow)
  if (parsed.success) {
    const graph = clone(parsed.data) as FlowGraph
    if (validateFlowGraph(graph).ok) return positionsMissing(graph) ? layoutFlowGraph(graph) : graph
  }
  return layoutFlowGraph(synthesizeFlow(rule, config))
}

function slugify(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '')
}

function orderedNodes(graph: FlowGraph): FlowNode[] {
  const trigger = graph.nodes.find((node) => node.type === 'trigger')
  if (!trigger) return []
  const byId = new Map(graph.nodes.map((node) => [node.id, node]))
  const seen = new Set([trigger.id])
  const order = [trigger]
  for (let head = 0; head < order.length; head += 1) {
    for (const edge of graph.edges) {
      if (edge.source !== order[head].id || seen.has(edge.target)) continue
      const target = byId.get(edge.target)
      if (!target) continue
      seen.add(target.id)
      order.push(target)
    }
  }
  return order
}

export function flowchartToRule(
  graph: FlowGraph,
  base?: { id?: string; name?: string; enabled?: boolean },
): { ok: true; rule: AutomationRuleLike } | { ok: false; errors: string[] } {
  const validation = validateFlowGraph(graph)
  if (!validation.ok) return validation

  const trigger = graph.nodes.find((node) => node.type === 'trigger') as FlowNode
  const action = orderedNodes(graph).find((node) => (ACTION_NODE_TYPES as readonly string[]).includes(node.type))
  if (!action) return { ok: false, errors: ['يجب أن يحتوي المخطط على خطوة إجراء واحدة على الأقل'] }

  const byId = new Map(graph.nodes.map((node) => [node.id, node]))
  const path = mainPath(graph).map((id) => byId.get(id) as FlowNode)
  let delaySeconds = 0
  for (const node of path) {
    const seconds = node.type === 'delay' ? node.config.seconds : undefined
    if (typeof seconds === 'number' && Number.isFinite(seconds) && seconds > 0) delaySeconds += seconds
  }
  const condition = path.find((node) => node.type === 'condition')
  const expression = condition?.config.expression

  const config: Record<string, unknown> = { ...clone(action.config) }
  if (delaySeconds > 0) config.delay_seconds = delaySeconds
  if (typeof expression === 'string' && expression.trim()) config.condition = expression
  config.flow = clone({ nodes: graph.nodes, edges: graph.edges })

  const configuredTrigger = trigger.config.trigger_type
  const triggerType =
    typeof configuredTrigger === 'string' && configuredTrigger.trim()
      ? configuredTrigger
      : slugify(trigger.label) || 'custom'

  const rule: AutomationRuleLike = {
    name: base?.name ?? trigger.label,
    trigger_type: triggerType,
    action_type: NODE_TYPE_TO_ACTION[action.type],
    config,
  }
  if (base?.id !== undefined) rule.id = base.id
  if (base?.enabled !== undefined) rule.enabled = base.enabled
  return { ok: true, rule }
}

/* ------------------------------------------------------------------ */
/* Chat commands (Arabic / English)                                    */
/* ------------------------------------------------------------------ */

const UNKNOWN_COMMAND_HINT =
  'لم أفهم الأمر. جرّب مثلاً: «أضف تأخير 10 دقائق»، «أضف شرط ...»، «أضف رد واتساب: ...»، «أضف فاتورة»، «انقل إلى مرحلة won»، «أضف اختبار A/B»، «غيّر رسالة الواتساب إلى: ...»، أو «احذف التأخير».'

type Outcome = { ok: true; graph: FlowGraph; summary: string } | { ok: false; reason: string }

interface Token {
  text: string
  start: number
}

interface NormalizedText {
  text: string
  /** map[i] is the index in the original string of normalized char i. */
  map: number[]
}

function normalizeCommand(raw: string): NormalizedText {
  let text = ''
  const map: number[] = []
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i)
    let out: string
    if (code >= 0x0660 && code <= 0x0669) out = String(code - 0x0660)
    else if (code >= 0x06f0 && code <= 0x06f9) out = String(code - 0x06f0)
    else if (code === 0x066b) out = '.'
    else if ((code >= 0x064b && code <= 0x065f) || code === 0x0670 || code === 0x0640) continue
    else if (code === 0x0623 || code === 0x0625 || code === 0x0622 || code === 0x0671) out = 'ا'
    else if (code === 0x0649) out = 'ي'
    else if (code === 0x0629) out = 'ه'
    else out = raw[i].toLowerCase()
    for (const char of out) {
      text += char
      map.push(i)
    }
  }
  return { text, map }
}

function tokenize(text: string): Token[] {
  const tokens: Token[] = []
  for (const match of text.matchAll(/[^\s,،؛;!?؟()]+/g)) {
    const cleaned = match[0].replace(/^[.'"]+|[.'"]+$/g, '')
    if (cleaned) tokens.push({ text: cleaned, start: match.index })
  }
  return tokens
}

function variantsOf(token: string): string[] {
  const out = [token]
  for (const prefix of ['وال', 'بال', 'فال', 'كال', 'لل', 'ال', 'و', 'ب', 'ل']) {
    if (token.startsWith(prefix) && token.length > prefix.length + 1) out.push(token.slice(prefix.length))
  }
  return out
}

function tokenIn(token: string, words: ReadonlySet<string>): boolean {
  return variantsOf(token).some((variant) => words.has(variant))
}

const wordSet = (...words: string[]): ReadonlySet<string> => new Set(words)

const VERBS = {
  delete: wordSet('احذف', 'احذفي', 'حذف', 'ازل', 'ازاله', 'امسح', 'الغ', 'الغي', 'الغاء', 'شيل', 'delete', 'remove', 'drop', 'erase'),
  move: wordSet('انقل', 'نقل', 'حرك', 'حركي', 'move', 'advance'),
  update: wordSet('غير', 'غيري', 'تغيير', 'عدل', 'تعديل', 'بدل', 'حدث', 'تحديث', 'change', 'update', 'edit', 'rename', 'modify', 'replace', 'set', 'سمي', 'تسميه'),
  add: wordSet('اضف', 'اضافه', 'ضيف', 'ادخل', 'انشئ', 'اضيف', 'add', 'insert', 'create', 'append'),
  wait: wordSet('انتظر', 'استنى', 'wait', 'pause'),
}
const RENAME_WORDS = wordSet('rename', 'سمي', 'تسميه', 'label', 'عنوان', 'اسم')

const TYPE_KEYWORDS: Record<FlowNodeType, ReadonlySet<string>> = {
  trigger: wordSet('محفز', 'trigger', 'مشغل', 'بدايه'),
  delay: wordSet('تاخير', 'تاخيرات', 'انتظار', 'انتظر', 'مهله', 'delay', 'wait', 'pause', 'تاجيل'),
  condition: wordSet('شرط', 'شروط', 'condition', 'if', 'conditional'),
  whatsapp_send: wordSet('واتساب', 'واتس', 'واتسب', 'whatsapp', 'رد', 'ردود', 'رساله', 'رسائل', 'message', 'msg', 'reply'),
  webhook_api: wordSet('webhook', 'ويبهوك', 'api', 'هوك'),
  invoice_payment: wordSet('فاتوره', 'فواتير', 'دفع', 'دفعه', 'payment', 'payments', 'invoice', 'pay', 'checkout'),
  stage_update: wordSet('مرحله', 'مراحل', 'stage', 'stages'),
  ai_agent: wordSet('ai', 'ذكاء', 'ذكي', 'agent', 'وكيل', 'bot', 'بوت', 'ai_agent', 'gpt'),
  ab_split: wordSet('a/b', 'ab', 'a-b', 'a_b', 'ab_split', 'split', 'اختبار', 'تقسيم'),
}

const REPLY_WORDS = wordSet('رد', 'ردود', 'reply', 'response')
const FILLER_WORDS = wordSet('جديد', 'جديده', 'new', 'a', 'an', 'step', 'خطوه', 'الي', 'to', 'with', 'saying', 'says', 'say', 'that', 'text', 'نص', 'بنص', 'content')
const AFTER_WORDS = wordSet('بعد', 'after')
const BEFORE_WORDS = wordSet('قبل', 'before')
const SEPARATOR_WORDS = wordSet('الي', 'to', 'as')

const STAGE_ALIASES: Record<string, string> = {
  مكسوب: 'won',
  مكسوبه: 'won',
  فوز: 'won',
  فاز: 'won',
  خسران: 'lost',
  خاسر: 'lost',
  خساره: 'lost',
  مفقود: 'lost',
  جديد: 'new',
  جديده: 'new',
  مؤهل: 'qualified',
  تفاوض: 'negotiation',
  متابعه: 'follow_up',
}

function typeFromTokens(tokens: readonly Token[]): FlowNodeType | null {
  for (let i = 0; i < tokens.length; i += 1) {
    const current = tokens[i].text
    const following = tokens[i + 1]?.text
    if (following !== undefined && tokenIn(current, REPLY_WORDS) && tokenIn(following, TYPE_KEYWORDS.ai_agent)) {
      return 'ai_agent'
    }
    for (const type of FLOW_NODE_TYPES) {
      if (tokenIn(current, TYPE_KEYWORDS[type])) return type
    }
  }
  return null
}

function snippet(value: string, length = 80): string {
  return value.length > length ? `${value.slice(0, length)}…` : value
}

function formatDurationAr(seconds: number): string {
  const units: [number, string[]][] = [
    [86_400, ['يوم', 'يومين', 'أيام', 'يومًا']],
    [3600, ['ساعة', 'ساعتين', 'ساعات', 'ساعة']],
    [60, ['دقيقة', 'دقيقتين', 'دقائق', 'دقيقة']],
    [1, ['ثانية', 'ثانيتين', 'ثوانٍ', 'ثانية']],
  ]
  const [size, forms] = units.find(([unitSeconds]) => seconds % unitSeconds === 0) ?? units[3]
  const amount = seconds / size
  if (amount === 1) return forms[0]
  if (amount === 2) return forms[1]
  return `${amount} ${amount <= 10 ? forms[2] : forms[3]}`
}

function durationUnit(seconds: number): { amount: number; unit: string } {
  const units: [number, string][] = [[86_400, 'days'], [3600, 'hours'], [60, 'minutes'], [1, 'seconds']]
  const [size, unit] = units.find(([unitSeconds]) => seconds % unitSeconds === 0) ?? units[3]
  return { amount: seconds / size, unit }
}

const UNIT_PATTERNS: [number, string][] = [
  [1, 'ثانيه|ثواني|ثوان|seconds?|secs?'],
  [60, 'دقيقه|دقائق|دقايق|minutes?|mins?'],
  [3600, 'ساعه|ساعات|hours?|hrs?'],
  [86_400, 'ايام|يوم|days?'],
]
const SHORT_UNITS: Record<string, number> = { s: 1, m: 60, h: 3600, d: 86_400 }
const DUAL_UNITS: Record<string, number> = { ثانيتين: 1, دقيقتين: 60, ساعتين: 3600, يومين: 86_400 }
const NUMBER_WORDS: Record<string, number> = {
  واحد: 1, اثنين: 2, اثنان: 2, ثلاث: 3, ثلاثه: 3, اربع: 4, اربعه: 4, خمس: 5, خمسه: 5, ست: 6, سته: 6,
  سبع: 7, سبعه: 7, ثمان: 8, ثمانيه: 8, تسع: 9, تسعه: 9, عشر: 10, عشره: 10,
  a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
}
const NOT_LETTER_BEFORE = '(?<![\\p{L}\\p{N}])'
const NOT_LETTER_AFTER = '(?![\\p{L}\\p{N}])'

function unitSeconds(word: string): number | null {
  const lower = word.toLowerCase()
  if (SHORT_UNITS[lower] !== undefined) return SHORT_UNITS[lower]
  for (const [seconds, pattern] of UNIT_PATTERNS) {
    if (new RegExp(`^(?:${pattern})$`, 'u').test(lower)) return seconds
  }
  return null
}

/** Parses a duration such as "10 دقائق", "an hour", "ساعتين" or "نصف ساعة" into seconds. */
function parseDurationSeconds(text: string): number | null {
  const allUnits = [...UNIT_PATTERNS.map(([, pattern]) => pattern), 's|m|h|d'].join('|')
  const numeric = new RegExp(`${NOT_LETTER_BEFORE}(\\d+(?:\\.\\d+)?)\\s*(${allUnits})${NOT_LETTER_AFTER}`, 'iu').exec(text)
  if (numeric) {
    const seconds = unitSeconds(numeric[2])
    if (seconds !== null) return Number(numeric[1]) * seconds
  }

  const dual = new RegExp(`${NOT_LETTER_BEFORE}(ثانيتين|دقيقتين|ساعتين|يومين)${NOT_LETTER_AFTER}`, 'u').exec(text)
  if (dual) return 2 * DUAL_UNITS[dual[1]]

  const longUnits = UNIT_PATTERNS.map(([, pattern]) => pattern).join('|')
  const half = new RegExp(`${NOT_LETTER_BEFORE}(?:نصف|half(?:\\s+an?)?)\\s+(${longUnits})${NOT_LETTER_AFTER}`, 'iu').exec(text)
  if (half) {
    const seconds = unitSeconds(half[1])
    if (seconds !== null) return seconds / 2
  }

  const words = Object.keys(NUMBER_WORDS).join('|')
  const worded = new RegExp(`${NOT_LETTER_BEFORE}(${words})\\s+(${longUnits})${NOT_LETTER_AFTER}`, 'iu').exec(text)
  if (worded) {
    const seconds = unitSeconds(worded[2])
    if (seconds !== null) return NUMBER_WORDS[worded[1].toLowerCase()] * seconds
  }

  const bare = new RegExp(`${NOT_LETTER_BEFORE}(${longUnits})${NOT_LETTER_AFTER}`, 'iu').exec(text)
  if (bare) return unitSeconds(bare[1])
  return null
}

interface ParsedCommand {
  raw: string
  norm: NormalizedText
  /** Normalized text before the quoted / colon payload. */
  headNorm: string
  /** Index in `raw` where the head ends. */
  headRawEnd: number
  payload: string | null
  tokens: Token[]
}

function parseCommand(rawInput: string): ParsedCommand {
  const raw = rawInput.trim()
  const norm = normalizeCommand(raw)
  let headRawEnd = raw.length
  let payload: string | null = null

  const quoted = /["“”«»„]([^"“”«»„]+)["“”«»„]/.exec(raw)
  const colon = /[:：](?!\/\/)/.exec(raw)
  if (quoted && (!colon || quoted.index < colon.index)) {
    payload = quoted[1].trim()
    headRawEnd = quoted.index
  } else if (colon) {
    payload = raw.slice(colon.index + 1).trim()
    headRawEnd = colon.index
  }
  if (payload !== null && payload.length === 0) payload = null

  const firstTail = norm.map.findIndex((rawIndex) => rawIndex >= headRawEnd)
  const headNorm = firstTail === -1 ? norm.text : norm.text.slice(0, firstTail)
  return { raw, norm, headNorm, headRawEnd, payload, tokens: tokenize(headNorm) }
}

function rawIndexOf(parsed: ParsedCommand, normIndex: number): number {
  return parsed.norm.map[normIndex] ?? parsed.raw.length
}

function cleanValue(value: string): string {
  return value.trim().replace(/^["“«„']+|["”»']+$/g, '').trim()
}

/** Text that follows the leading verb / keyword tokens, e.g. "add whatsapp message Hello". */
function trailingText(parsed: ParsedCommand, tokens: readonly Token[], type: FlowNodeType, endRaw: number): string {
  for (const token of tokens) {
    const noise =
      tokenIn(token.text, TYPE_KEYWORDS[type]) ||
      tokenIn(token.text, FILLER_WORDS) ||
      Object.values(VERBS).some((set) => tokenIn(token.text, set))
    if (noise) continue
    return cleanValue(parsed.raw.slice(rawIndexOf(parsed, token.start), endRaw))
  }
  return ''
}

function canonicalStage(value: string): string {
  const cleaned = cleanValue(value).slice(0, 60)
  if (/^[\x20-\x7e]*$/.test(cleaned)) return cleaned.toLowerCase().replace(/\s+/g, '_')
  const normalized = normalizeCommand(cleaned).text
  for (const variant of variantsOf(normalized)) {
    if (STAGE_ALIASES[variant]) return STAGE_ALIASES[variant]
  }
  return cleaned
}

function stageValue(parsed: ParsedCommand, placeStart: number | null): string | null {
  if (parsed.payload) return canonicalStage(parsed.payload)
  const head = placeStart === null ? parsed.headNorm : parsed.headNorm.slice(0, placeStart)
  const headEnd = placeStart === null ? parsed.headRawEnd : rawIndexOf(parsed, placeStart)
  const patterns = [
    /(?:^|\s)(?:الي|to)\s+(?:(?:المرحله|مرحله|stage)\s+)?(\S.*)$/,
    /(?:^|\s)(?:المرحله|مرحله|stage)\s+(\S.*)$/,
  ]
  for (const pattern of patterns) {
    const match = pattern.exec(head)
    if (match) {
      const start = rawIndexOf(parsed, match.index + match[0].length - match[1].length)
      const value = cleanValue(parsed.raw.slice(start, headEnd))
      if (value) return canonicalStage(value)
    }
  }
  return null
}

function orderedByMainPath(graph: FlowGraph): FlowNode[] {
  const byId = new Map(graph.nodes.map((node) => [node.id, node]))
  const path = mainPath(graph).map((id) => byId.get(id) as FlowNode)
  const onPath = new Set(path.map((node) => node.id))
  return [...path, ...graph.nodes.filter((node) => !onPath.has(node.id))]
}

function findNode(graph: FlowGraph, tokens: readonly Token[]): FlowNode | null {
  for (const token of tokens) {
    const byId = graph.nodes.find((node) => node.id.toLowerCase() === token.text)
    if (byId) return byId
  }
  const type = typeFromTokens(tokens)
  if (type) {
    const found = orderedByMainPath(graph).find((node) => node.type === type)
    if (found) return found
  }
  const joined = tokens.map((token) => token.text).join(' ')
  let best: FlowNode | null = null
  let bestLength = 0
  for (const node of graph.nodes) {
    const label = normalizeCommand(node.label).text.trim()
    if (label.length >= 3 && joined.includes(label) && label.length > bestLength) {
      best = node
      bestLength = label.length
    }
  }
  return best
}

function newNodeFor(type: FlowNodeType, config: Record<string, unknown>, label: string, graph: FlowGraph): FlowNode {
  const used = new Set(graph.nodes.map((node) => node.id))
  return { id: uniqueId(type, used), type, label, config, position: { x: 0, y: 0 } }
}

function splitPlacement(tokens: readonly Token[]): { lead: Token[]; mode: 'after' | 'before' | null; ref: Token[]; placeStart: number | null } {
  for (let i = 0; i < tokens.length - 1; i += 1) {
    const word = tokens[i].text
    const mode = AFTER_WORDS.has(word) ? 'after' : BEFORE_WORDS.has(word) ? 'before' : null
    if (mode && !/^\d/.test(tokens[i + 1].text)) {
      return { lead: tokens.slice(0, i), mode, ref: tokens.slice(i + 1), placeStart: tokens[i].start }
    }
  }
  return { lead: [...tokens], mode: null, ref: [], placeStart: null }
}

function insertNode(
  graph: FlowGraph,
  node: FlowNode,
  anchor: { mode: 'after' | 'before'; node: FlowNode } | null,
): { ok: true; graph: FlowGraph; phrase: string; variantOf: string | null } | { ok: false; reason: string } {
  const next = clone(graph)
  const path = mainPath(next)
  if (path.length === 0) return { ok: false, reason: 'لا يوجد محفز في المخطط، لذلك لا يمكن إضافة خطوات.' }
  const titleOf = (id: string) => nodeTitle(next.nodes.find((candidate) => candidate.id === id) as FlowNode)

  let pred: string
  let edge: FlowEdge | undefined
  let phrase: string
  if (anchor?.mode === 'before') {
    if (anchor.node.type === 'trigger') return { ok: false, reason: 'لا يمكن إضافة خطوة قبل المحفز لأنه نقطة البداية.' }
    const incoming = next.edges.filter((candidate) => candidate.target === anchor.node.id)
    edge = incoming.find((candidate) => path.includes(candidate.source)) ?? incoming[0]
    if (!edge) return { ok: false, reason: `الخطوة «${nodeTitle(anchor.node)}» غير متصلة بالمخطط.` }
    pred = edge.source
    phrase = `قبل «${nodeTitle(anchor.node)}»`
  } else if (anchor) {
    pred = anchor.node.id
    edge = pickMainEdge(next, pred)
    phrase = `بعد «${nodeTitle(anchor.node)}»`
  } else if (path.length === 1) {
    pred = path[0]
    phrase = `بعد «${titleOf(pred)}»`
  } else {
    pred = path[path.length - 2]
    edge = pickMainEdge(next, pred)
    phrase = `قبل «${titleOf(path[path.length - 1])}»`
  }

  const usedEdges = new Set(next.edges.map((candidate) => candidate.id))
  const addEdge = (source: string, target: string, label?: string) => {
    const created: FlowEdge = { id: uniqueId('edge', usedEdges), source, target }
    if (label !== undefined) created.label = label
    usedEdges.add(created.id)
    next.edges.push(created)
  }

  next.nodes.push(node)
  let variantOf: string | null = null
  if (edge) {
    const target = edge.target
    edge.target = node.id
    if (node.type === 'condition') {
      addEdge(node.id, target, YES_LABEL)
    } else if (node.type === 'ab_split') {
      addEdge(node.id, target, 'A')
      const targetNode = next.nodes.find((candidate) => candidate.id === target) as FlowNode
      const isLeaf = !next.edges.some((candidate) => candidate.source === target)
      if (isLeaf && targetNode.type !== 'trigger') {
        const copy = clone(targetNode)
        copy.id = uniqueId(copy.type, new Set(next.nodes.map((candidate) => candidate.id)))
        next.nodes.push(copy)
        addEdge(node.id, copy.id, 'B')
        variantOf = nodeTitle(targetNode)
      } else {
        addEdge(node.id, target, 'B')
      }
    } else {
      addEdge(node.id, target)
    }
  } else {
    const predNode = next.nodes.find((candidate) => candidate.id === pred) as FlowNode
    const existing = next.edges.filter((candidate) => candidate.source === pred).length
    let label: string | undefined
    if (predNode.type === 'condition') label = existing === 0 ? YES_LABEL : NO_LABEL
    else if (predNode.type === 'ab_split') label = existing === 0 ? 'A' : 'B'
    addEdge(pred, node.id, label)
  }
  return { ok: true, graph: next, phrase, variantOf }
}

function resolveAnchor(
  graph: FlowGraph,
  placement: ReturnType<typeof splitPlacement>,
): { ok: true; anchor: { mode: 'after' | 'before'; node: FlowNode } | null } | { ok: false; reason: string } {
  if (!placement.mode) return { ok: true, anchor: null }
  const found = findNode(graph, placement.ref)
  if (!found) {
    return { ok: false, reason: `لم أجد في المخطط الخطوة المذكورة بعد «${placement.mode === 'after' ? 'بعد' : 'قبل'}».` }
  }
  return { ok: true, anchor: { mode: placement.mode, node: found } }
}

function handleAdd(graph: FlowGraph, parsed: ParsedCommand, forcedType: FlowNodeType | null): Outcome {
  const placement = splitPlacement(parsed.tokens)
  const type = forcedType ?? typeFromTokens(placement.lead)
  if (!type) return { ok: false, reason: UNKNOWN_COMMAND_HINT }
  if (type === 'trigger') return { ok: false, reason: 'لا يمكن إضافة محفز آخر، فالمخطط يقبل محفزًا واحدًا فقط.' }

  const placeEndRaw = placement.placeStart === null ? parsed.headRawEnd : rawIndexOf(parsed, placement.placeStart)
  const text = () => parsed.payload ?? trailingText(parsed, placement.lead, type, placeEndRaw)

  let node: FlowNode
  switch (type) {
    case 'delay': {
      const seconds = parseDurationSeconds(parsed.norm.text)
      if (seconds === null || !Number.isFinite(seconds) || Math.round(seconds) < 1) {
        return { ok: false, reason: 'حدّد مدة التأخير، مثال: «أضف تأخير 10 دقائق».' }
      }
      const rounded = Math.round(seconds)
      if (rounded > MAX_DELAY_SECONDS) return { ok: false, reason: 'أقصى مدة تأخير مسموحة هي 30 يومًا.' }
      node = newNodeFor('delay', { seconds: rounded, ...durationUnit(rounded) }, `${NODE_LABELS_AR.delay} ${formatDurationAr(rounded)}`, graph)
      break
    }
    case 'condition':
      node = newNodeFor('condition', { expression: text() }, NODE_LABELS_AR.condition, graph)
      break
    case 'whatsapp_send':
      node = newNodeFor('whatsapp_send', { message: text() }, NODE_LABELS_AR.whatsapp_send, graph)
      break
    case 'stage_update': {
      const stage = stageValue(parsed, placement.placeStart)
      if (!stage) return { ok: false, reason: 'حدّد المرحلة المطلوبة، مثال: «انقل إلى مرحلة won».' }
      node = newNodeFor('stage_update', { stage }, `${NODE_LABELS_AR.stage_update}: ${stage}`, graph)
      break
    }
    case 'webhook_api': {
      const url = /https?:\/\/\S+/i.exec(parsed.raw)
      node = newNodeFor('webhook_api', url ? { url: url[0] } : {}, NODE_LABELS_AR.webhook_api, graph)
      break
    }
    case 'ab_split':
      node = newNodeFor('ab_split', { split_pct: 50 }, NODE_LABELS_AR.ab_split, graph)
      break
    default:
      node = newNodeFor(type, {}, NODE_LABELS_AR[type], graph)
  }

  const anchor = resolveAnchor(graph, placement)
  if (!anchor.ok) return anchor
  const inserted = insertNode(graph, node, anchor.anchor)
  if (!inserted.ok) return inserted
  const extra = inserted.variantOf ? ` مع نسخة ثانية من «${inserted.variantOf}» كبديل B` : ''
  return {
    ok: true,
    graph: inserted.graph,
    summary: `تمت إضافة خطوة «${node.label}» ${inserted.phrase}${extra}.`,
  }
}

function pruneUnreachable(graph: FlowGraph): number {
  const trigger = graph.nodes.find((node) => node.type === 'trigger')
  if (!trigger) return 0
  const reachable = new Set([trigger.id])
  const pending = [trigger.id]
  for (let head = 0; head < pending.length; head += 1) {
    for (const edge of graph.edges) {
      if (edge.source === pending[head] && !reachable.has(edge.target)) {
        reachable.add(edge.target)
        pending.push(edge.target)
      }
    }
  }
  const before = graph.nodes.length
  graph.nodes = graph.nodes.filter((node) => reachable.has(node.id))
  graph.edges = graph.edges.filter((edge) => reachable.has(edge.source) && reachable.has(edge.target))
  return before - graph.nodes.length
}

function handleDelete(graph: FlowGraph, parsed: ParsedCommand): Outcome {
  const target = findNode(graph, parsed.tokens) ?? (parsed.payload ? findNode(graph, tokenize(normalizeCommand(parsed.payload).text)) : null)
  if (!target) return { ok: false, reason: 'لم أجد الخطوة المطلوب حذفها في المخطط.' }
  if (target.type === 'trigger') return { ok: false, reason: 'لا يمكن حذف المحفز لأنه نقطة بداية الأتمتة، يمكنك تغييره بدلًا من حذفه.' }

  const next = clone(graph)
  const outgoing = pickMainEdge(next, target.id)
  const successor = outgoing?.target
  const reconnect = successor !== undefined && next.edges.some((edge) => edge.target === target.id)
  const kept: FlowEdge[] = []
  for (const edge of next.edges) {
    if (edge.source === target.id) continue
    if (edge.target === target.id) {
      if (successor === undefined) continue
      kept.push({ ...edge, target: successor })
    } else {
      kept.push(edge)
    }
  }
  next.edges = kept
  next.nodes = next.nodes.filter((node) => node.id !== target.id)
  const pruned = pruneUnreachable(next)

  let summary = `تم حذف خطوة «${nodeTitle(target)}»`
  if (reconnect) summary += ' وربط الخطوة السابقة بالخطوة التالية'
  if (pruned > 0) summary += `، مع حذف ${pruned} خطوة فرعية لم تعد متصلة`
  return { ok: true, graph: next, summary: `${summary}.` }
}

function updateValue(parsed: ParsedCommand): { value: string; targetTokens: Token[] } {
  if (parsed.payload !== null) return { value: cleanValue(parsed.payload), targetTokens: parsed.tokens }
  const separator = parsed.tokens.findIndex((token) => SEPARATOR_WORDS.has(token.text))
  if (separator === -1) return { value: '', targetTokens: parsed.tokens }
  const after = parsed.tokens[separator + 1]
  const value = after ? cleanValue(parsed.raw.slice(rawIndexOf(parsed, after.start), parsed.headRawEnd)) : ''
  return { value, targetTokens: parsed.tokens.slice(0, separator) }
}

function handleUpdate(graph: FlowGraph, parsed: ParsedCommand): Outcome {
  const { value, targetTokens } = updateValue(parsed)
  const target = findNode(graph, targetTokens)
  if (!target) {
    if (typeFromTokens(targetTokens) === 'stage_update') return handleAdd(graph, parsed, 'stage_update')
    return { ok: false, reason: 'لم أجد الخطوة المطلوب تعديلها في المخطط.' }
  }
  if (!value) return { ok: false, reason: 'حدّد القيمة الجديدة، مثال: «غيّر رسالة الواتساب إلى: أهلاً بك».' }

  const next = clone(graph)
  const node = next.nodes.find((candidate) => candidate.id === target.id) as FlowNode
  const rename = parsed.tokens.some((token) => tokenIn(token.text, RENAME_WORDS))
  const before = JSON.stringify([node.label, node.config])
  let summary: string

  const duration = node.type === 'delay' && !rename ? parseDurationSeconds(normalizeCommand(value).text) : null
  if (rename || node.type === 'ab_split' || node.type === 'ai_agent' || node.type === 'invoice_payment' || node.type === 'trigger') {
    node.label = snippet(value)
    summary = `تم تغيير اسم خطوة «${nodeTitle(target)}» إلى «${node.label}»`
  } else if (node.type === 'delay') {
    const seconds = duration === null ? 0 : Math.round(duration)
    if (seconds < 1 || seconds > MAX_DELAY_SECONDS) {
      return { ok: false, reason: 'حدّد مدة صحيحة للتأخير، مثال: «غيّر التأخير إلى 5 دقائق».' }
    }
    node.config = { ...node.config, seconds, ...durationUnit(seconds) }
    node.label = `${NODE_LABELS_AR.delay} ${formatDurationAr(seconds)}`
    summary = `تم تغيير مدة التأخير إلى ${formatDurationAr(seconds)}`
  } else if (node.type === 'whatsapp_send') {
    node.config = { ...node.config, message: value }
    summary = `تم تغيير نص رسالة الواتساب إلى «${snippet(value)}»`
  } else if (node.type === 'condition') {
    node.config = { ...node.config, expression: value }
    summary = `تم تغيير الشرط إلى «${snippet(value)}»`
  } else if (node.type === 'stage_update') {
    const stage = canonicalStage(value)
    node.config = { ...node.config, stage }
    node.label = `${NODE_LABELS_AR.stage_update}: ${stage}`
    summary = `تم تغيير المرحلة إلى «${stage}»`
  } else if (/^https?:\/\//i.test(value)) {
    node.config = { ...node.config, url: value }
    summary = `تم تغيير عنوان الـ Webhook إلى «${snippet(value)}»`
  } else {
    node.label = snippet(value)
    summary = `تم تغيير اسم خطوة «${nodeTitle(target)}» إلى «${node.label}»`
  }

  if (JSON.stringify([node.label, node.config]) === before) {
    return { ok: false, reason: 'الخطوة تحمل هذه القيمة بالفعل، لذلك لم يتغير شيء.' }
  }
  return { ok: true, graph: next, summary: `${summary}.` }
}

function detectIntent(parsed: ParsedCommand): 'delete' | 'move' | 'update' | 'add' | 'wait' | null {
  for (const token of parsed.tokens) {
    for (const intent of ['delete', 'move', 'update', 'add', 'wait'] as const) {
      if (tokenIn(token.text, VERBS[intent])) return intent
    }
  }
  return null
}

function runCommand(graph: FlowGraph, commandText: string): Outcome {
  if (typeof commandText !== 'string' || commandText.trim().length === 0 || commandText.length > 2000) {
    return { ok: false, reason: UNKNOWN_COMMAND_HINT }
  }
  const parsed = parseCommand(commandText)
  switch (detectIntent(parsed)) {
    case 'delete':
      return handleDelete(graph, parsed)
    case 'move':
      return handleAdd(graph, parsed, 'stage_update')
    case 'update':
      return handleUpdate(graph, parsed)
    case 'add':
      return handleAdd(graph, parsed, null)
    case 'wait':
      return handleAdd(graph, parsed, 'delay')
    default:
      return { ok: false, reason: UNKNOWN_COMMAND_HINT }
  }
}

export function applyChatCommandToFlowchart(
  graph: FlowGraph,
  commandText: string,
): { nextGraph: FlowGraph; diffSummaryAr: string; changed: boolean } {
  try {
    const outcome = runCommand(graph, commandText)
    if (!outcome.ok) return { nextGraph: graph, diffSummaryAr: outcome.reason, changed: false }
    const laidOut = layoutFlowGraph(outcome.graph)
    const validation = validateFlowGraph(laidOut)
    if (!validation.ok) {
      return {
        nextGraph: graph,
        diffSummaryAr: `تعذّر تطبيق الأمر لأن المخطط الناتج غير صالح: ${validation.errors[0]}`,
        changed: false,
      }
    }
    return { nextGraph: laidOut, diffSummaryAr: outcome.summary, changed: true }
  } catch {
    return { nextGraph: graph, diffSummaryAr: UNKNOWN_COMMAND_HINT, changed: false }
  }
}
