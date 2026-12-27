import { describe, expect, it } from 'vitest'
import {
  applyChatCommandToFlowchart,
  flowchartToRule,
  flowGraphSchema,
  layoutFlowGraph,
  ruleToFlowchart,
  validateFlowGraph,
  type AutomationRuleLike,
  type FlowEdge,
  type FlowGraph,
  type FlowNode,
  type FlowNodeType,
} from '../../src/lib/automation/flowchartSync'

const rule: AutomationRuleLike = {
  id: 'rule-1',
  name: 'رد على الأسعار',
  trigger_type: 'comment',
  action_type: 'send_message',
  config: { delay_seconds: 600, condition: 'contains(text, "سعر")', message: 'أهلاً بك' },
  enabled: true,
}

function node(id: string, type: FlowNodeType, config: Record<string, unknown> = {}): FlowNode {
  return { id, type, label: id, config, position: { x: 0, y: 0 } }
}

function edge(source: string, target: string, label?: string): FlowEdge {
  return label === undefined ? { id: `${source}>${target}`, source, target } : { id: `${source}>${target}`, source, target, label }
}

function chain(...types: FlowNodeType[]): FlowGraph {
  const nodes = types.map((type, index) => node(index === 0 ? 'trigger' : `${type}-${index}`, type))
  const edges = nodes.slice(1).map((current, index) => edge(nodes[index].id, current.id))
  return { nodes, edges }
}

function typesOf(graph: FlowGraph): FlowNodeType[] {
  return graph.nodes.map((current) => current.type)
}

function run(graph: FlowGraph, command: string) {
  const before = JSON.stringify(graph)
  const result = applyChatCommandToFlowchart(graph, command)
  expect(JSON.stringify(graph)).toBe(before)
  return result
}

function mainOrder(graph: FlowGraph): FlowNodeType[] {
  const order: FlowNodeType[] = []
  let current: string | undefined = graph.nodes.find((candidate) => candidate.type === 'trigger')?.id
  while (current) {
    const found: FlowNode = graph.nodes.find((candidate) => candidate.id === current) as FlowNode
    order.push(found.type)
    current = graph.edges.find((candidate) => candidate.source === current)?.target
  }
  return order
}

describe('ruleToFlowchart / flowchartToRule', () => {
  it('synthesizes a valid laid-out chain with delay, condition and action', () => {
    const graph = ruleToFlowchart(rule)
    expect(graph.nodes.map((current) => current.id)).toEqual(['trigger', 'delay-1', 'condition-1', 'whatsapp_send-1'])
    expect(typesOf(graph)).toEqual(['trigger', 'delay', 'condition', 'whatsapp_send'])
    expect(graph.nodes[1].config).toEqual({ seconds: 600 })
    expect(graph.nodes[2].config).toEqual({ expression: 'contains(text, "سعر")' })
    expect(graph.nodes[3].config).toEqual({ message: 'أهلاً بك' })
    expect(graph.edges.at(-1)?.label).toBe('نعم')
    expect(validateFlowGraph(graph)).toEqual({ ok: true })
    expect(flowGraphSchema.safeParse(graph).success).toBe(true)
  })

  it('lays out RTL: layer 0 on the right, 220px between layers', () => {
    const graph = ruleToFlowchart(rule)
    const xs = graph.nodes.map((current) => current.position.x)
    expect(xs).toEqual([660, 440, 220, 0])
    expect(new Set(graph.nodes.map((current) => current.position.y))).toEqual(new Set([0]))
  })

  it('maps action types and falls back to whatsapp_send', () => {
    const mapped: [string, FlowNodeType][] = [
      ['ai_reply', 'ai_agent'],
      ['call_webhook', 'webhook_api'],
      ['payment_link', 'invoice_payment'],
      ['move_stage', 'stage_update'],
      ['something_else', 'whatsapp_send'],
    ]
    for (const [action, expected] of mapped) {
      const graph = ruleToFlowchart({ name: 'x', trigger_type: 'lead_form', action_type: action, config: {} })
      expect(typesOf(graph)).toEqual(['trigger', expected])
    }
  })

  it('round-trips rule -> graph -> rule -> graph without loss', () => {
    const graph = ruleToFlowchart(rule)
    const converted = flowchartToRule(graph, { id: 'rule-1', name: rule.name, enabled: true })
    expect(converted.ok).toBe(true)
    if (!converted.ok) return
    expect(converted.rule).toMatchObject({
      id: 'rule-1',
      name: 'رد على الأسعار',
      trigger_type: 'comment',
      action_type: 'send_whatsapp',
      enabled: true,
    })
    expect(converted.rule.config).toMatchObject({
      delay_seconds: 600,
      condition: 'contains(text, "سعر")',
      message: 'أهلاً بك',
    })
    expect(ruleToFlowchart(converted.rule)).toEqual(graph)
  })

  it('maps canonical action types for every action node', () => {
    const cases: [FlowNodeType, string][] = [
      ['whatsapp_send', 'send_whatsapp'],
      ['ai_agent', 'ai_reply'],
      ['webhook_api', 'call_webhook'],
      ['invoice_payment', 'create_invoice'],
      ['stage_update', 'update_stage'],
    ]
    for (const [type, action] of cases) {
      const converted = flowchartToRule(chain('trigger', type))
      expect(converted.ok && converted.rule.action_type).toBe(action)
    }
  })

  it('falls back to a slug / custom trigger_type and rejects graphs without actions', () => {
    const custom = chain('trigger', 'delay', 'whatsapp_send')
    custom.nodes[0].label = 'Abandoned Cart'
    const slug = flowchartToRule(custom)
    expect(slug.ok && slug.rule.trigger_type).toBe('abandoned_cart')
    custom.nodes[0].label = 'محفز'
    const fallback = flowchartToRule(custom)
    expect(fallback.ok && fallback.rule.trigger_type).toBe('custom')

    const noAction = flowchartToRule(chain('trigger', 'delay'))
    expect(noAction.ok).toBe(false)
  })

  it('flows canvas edits (node config changes) into the rule config', () => {
    const graph = ruleToFlowchart(rule)
    const edited: FlowGraph = JSON.parse(JSON.stringify(graph))
    edited.nodes.find((current) => current.type === 'whatsapp_send')!.config.message = 'مرحباً من اللوحة'
    edited.nodes.find((current) => current.type === 'delay')!.config.seconds = 3600
    edited.nodes.find((current) => current.type === 'condition')!.config.expression = 'vip'
    const converted = flowchartToRule(edited)
    expect(converted.ok).toBe(true)
    if (!converted.ok) return
    expect(converted.rule.config).toMatchObject({ message: 'مرحباً من اللوحة', delay_seconds: 3600, condition: 'vip' })
    expect(ruleToFlowchart(converted.rule).nodes.find((current) => current.type === 'whatsapp_send')?.config.message).toBe(
      'مرحباً من اللوحة',
    )
  })

  it('re-lays out an embedded flow only when positions are all zero', () => {
    const flat = chain('trigger', 'delay', 'whatsapp_send')
    const laidOut = ruleToFlowchart({ name: 'x', trigger_type: 'a', action_type: 'a', config: { flow: flat } })
    expect(laidOut.nodes.map((current) => current.position.x)).toEqual([440, 220, 0])

    const positioned = layoutFlowGraph(flat)
    positioned.nodes[1].position = { x: 5, y: 7 }
    const kept = ruleToFlowchart({ name: 'x', trigger_type: 'a', action_type: 'a', config: { flow: positioned } })
    expect(kept.nodes[1].position).toEqual({ x: 5, y: 7 })
  })

  it('ignores an invalid embedded flow and synthesizes instead', () => {
    const graph = ruleToFlowchart({ name: 'x', trigger_type: 'comment', action_type: 'webhook', config: { flow: { nodes: [], edges: [] } } })
    expect(typesOf(graph)).toEqual(['trigger', 'webhook_api'])
  })
})

describe('validateFlowGraph', () => {
  it('accepts a branching condition with two labelled edges', () => {
    const graph: FlowGraph = {
      nodes: [node('trigger', 'trigger'), node('c', 'condition'), node('y', 'whatsapp_send'), node('n', 'stage_update')],
      edges: [edge('trigger', 'c'), edge('c', 'y', 'نعم'), edge('c', 'n', 'لا')],
    }
    expect(validateFlowGraph(graph)).toEqual({ ok: true })
  })

  it('rejects cycles', () => {
    const graph = chain('trigger', 'delay', 'whatsapp_send')
    graph.edges.push(edge('whatsapp_send-2', 'delay-1'))
    const result = validateFlowGraph(graph)
    expect(result.ok).toBe(false)
  })

  it('rejects orphan nodes', () => {
    const graph = chain('trigger', 'whatsapp_send')
    graph.nodes.push(node('lonely', 'delay'))
    const result = validateFlowGraph(graph)
    expect(result.ok).toBe(false)
    expect(!result.ok && result.errors.some((message) => message.includes('lonely'))).toBe(true)
  })

  it('rejects two triggers, a missing trigger, dangling edges, duplicates, self loops and too many outputs', () => {
    const twoTriggers = chain('trigger', 'whatsapp_send')
    twoTriggers.nodes.push(node('t2', 'trigger'))
    twoTriggers.edges.push(edge('t2', 'whatsapp_send-1'))
    expect(validateFlowGraph(twoTriggers).ok).toBe(false)

    expect(validateFlowGraph({ nodes: [node('d', 'delay')], edges: [] }).ok).toBe(false)

    const dangling = chain('trigger', 'whatsapp_send')
    dangling.edges.push(edge('whatsapp_send-1', 'ghost'))
    expect(validateFlowGraph(dangling).ok).toBe(false)

    const duplicate = chain('trigger', 'whatsapp_send')
    duplicate.nodes.push(node('whatsapp_send-1', 'delay'))
    expect(validateFlowGraph(duplicate).ok).toBe(false)

    const selfLoop = chain('trigger', 'whatsapp_send')
    selfLoop.edges.push(edge('whatsapp_send-1', 'whatsapp_send-1'))
    expect(validateFlowGraph(selfLoop).ok).toBe(false)

    const fanOut = chain('trigger', 'delay', 'whatsapp_send')
    fanOut.nodes.push(node('x', 'stage_update'))
    fanOut.edges.push(edge('delay-1', 'x'))
    expect(validateFlowGraph(fanOut).ok).toBe(false)

    const tooMany = chain('trigger')
    for (let i = 0; i < 60; i += 1) {
      tooMany.nodes.push(node(`n${i}`, 'delay'))
      tooMany.edges.push(edge(i === 0 ? 'trigger' : `n${i - 1}`, `n${i}`))
    }
    const result = validateFlowGraph(tooMany)
    expect(result.ok).toBe(false)
  })

  it('never throws on garbage input and reports Arabic errors', () => {
    const result = validateFlowGraph(null as unknown as FlowGraph)
    expect(result.ok).toBe(false)
    expect(!result.ok && /[\u0600-\u06FF]/.test(result.errors[0])).toBe(true)
  })

  it('flowchartToRule returns the validation errors for invalid graphs', () => {
    const graph = chain('trigger', 'whatsapp_send')
    graph.nodes.push(node('lonely', 'delay'))
    const converted = flowchartToRule(graph)
    expect(converted.ok).toBe(false)
  })
})

describe('applyChatCommandToFlowchart', () => {
  const base = chain('trigger', 'whatsapp_send')

  it('adds a delay in Arabic with Arabic-Indic digits before the terminal node', () => {
    const result = run(base, 'أضف تأخير ١٠ دقائق')
    expect(result.changed).toBe(true)
    expect(mainOrder(result.nextGraph)).toEqual(['trigger', 'delay', 'whatsapp_send'])
    const delay = result.nextGraph.nodes.find((current) => current.type === 'delay')
    expect(delay?.config.seconds).toBe(600)
    expect(delay?.id).toBe('delay-1')
    expect(result.diffSummaryAr).toContain('10 دقائق')
    expect(validateFlowGraph(result.nextGraph)).toEqual({ ok: true })
  })

  it('understands wait / hour / day phrasing', () => {
    expect(run(base, 'انتظر ساعة').nextGraph.nodes.find((c) => c.type === 'delay')?.config.seconds).toBe(3600)
    expect(run(base, 'add a 2 hour delay').nextGraph.nodes.find((c) => c.type === 'delay')?.config.seconds).toBe(7200)
    expect(run(base, 'أضف تأخير يومين').nextGraph.nodes.find((c) => c.type === 'delay')?.config.seconds).toBe(172_800)
    expect(run(base, 'أضف تأخير ٣٠ ثانية').nextGraph.nodes.find((c) => c.type === 'delay')?.config.seconds).toBe(30)
    expect(run(base, 'wait 5 minutes').nextGraph.nodes.find((c) => c.type === 'delay')?.config.seconds).toBe(300)
  })

  it('asks for a duration when none is given', () => {
    const result = run(base, 'أضف تأخير')
    expect(result.changed).toBe(false)
    expect(result.nextGraph).toBe(base)
    expect(result.diffSummaryAr).toContain('مدة')
  })

  it('adds a condition in Arabic and English', () => {
    const arabic = run(base, 'أضف شرط: العميل VIP')
    expect(arabic.changed).toBe(true)
    const condition = arabic.nextGraph.nodes.find((current) => current.type === 'condition')
    expect(condition?.config.expression).toBe('العميل VIP')
    expect(arabic.nextGraph.edges.some((current) => current.label === 'نعم')).toBe(true)

    const english = run(base, 'add condition if the customer is VIP')
    expect(english.nextGraph.nodes.find((current) => current.type === 'condition')?.config.expression).toBe('the customer is VIP')
  })

  it('adds a whatsapp message with colon, quoted and trailing text', () => {
    const colon = run(base, 'أضف رد واتساب: أهلاً بك')
    expect(colon.nextGraph.nodes.filter((current) => current.type === 'whatsapp_send').map((c) => c.config.message)).toContain('أهلاً بك')

    const english = run(base, 'add whatsapp message: Hello there')
    expect(english.nextGraph.nodes.some((current) => current.config.message === 'Hello there')).toBe(true)

    const quoted = run(base, 'add a whatsapp reply "See you soon"')
    expect(quoted.nextGraph.nodes.some((current) => current.config.message === 'See you soon')).toBe(true)

    const trailing = run(base, 'أضف رد واتساب أهلاً بك')
    expect(trailing.nextGraph.nodes.some((current) => current.config.message === 'أهلاً بك')).toBe(true)
  })

  it('adds an invoice step in Arabic and English', () => {
    expect(typesOf(run(base, 'أضف فاتورة').nextGraph)).toContain('invoice_payment')
    expect(typesOf(run(base, 'add invoice').nextGraph)).toContain('invoice_payment')
    expect(typesOf(run(base, 'add payment link').nextGraph)).toContain('invoice_payment')
  })

  it('moves the stage', () => {
    for (const command of ['انقل إلى مرحلة won', 'move to stage won', 'حرّك الصفقة إلى مكسوب']) {
      const result = run(base, command)
      expect(result.changed).toBe(true)
      expect(result.nextGraph.nodes.find((current) => current.type === 'stage_update')?.config.stage).toBe('won')
    }
  })

  it('adds an A/B split with two labelled branches and stays valid', () => {
    const result = run(base, 'أضف اختبار A/B')
    expect(result.changed).toBe(true)
    const split = result.nextGraph.nodes.find((current) => current.type === 'ab_split')
    expect(split).toBeDefined()
    const branches = result.nextGraph.edges.filter((current) => current.source === split?.id)
    expect(branches.map((current) => current.label).sort()).toEqual(['A', 'B'])
    expect(validateFlowGraph(result.nextGraph)).toEqual({ ok: true })
    expect(result.diffSummaryAr).toContain('B')
  })

  it('inserts after a named node', () => {
    const graph = chain('trigger', 'delay', 'whatsapp_send')
    const result = run(graph, 'أضف فاتورة بعد المحفز')
    expect(mainOrder(result.nextGraph)).toEqual(['trigger', 'invoice_payment', 'delay', 'whatsapp_send'])
    const english = run(graph, 'add invoice after the delay')
    expect(mainOrder(english.nextGraph)).toEqual(['trigger', 'delay', 'invoice_payment', 'whatsapp_send'])
    const before = run(graph, 'add invoice before the delay')
    expect(mainOrder(before.nextGraph)).toEqual(['trigger', 'invoice_payment', 'delay', 'whatsapp_send'])
  })

  it('generates unique ids deterministically', () => {
    const once = run(base, 'add delay 5 minutes').nextGraph
    const twice = run(once, 'add delay 10 minutes').nextGraph
    const ids = twice.nodes.map((current) => current.id)
    expect(new Set(ids).size).toBe(ids.length)
    expect(ids).toContain('delay-1')
    expect(ids).toContain('delay-2')
    expect(run(once, 'add delay 10 minutes').nextGraph).toEqual(twice)
  })

  it('changes a node message or label', () => {
    const graph = chain('trigger', 'delay', 'whatsapp_send')
    const message = run(graph, 'غيّر رسالة الواتساب إلى: أهلاً وسهلاً')
    expect(message.changed).toBe(true)
    expect(message.nextGraph.nodes.find((current) => current.type === 'whatsapp_send')?.config.message).toBe('أهلاً وسهلاً')

    const english = run(graph, 'change the whatsapp message to Hello again')
    expect(english.nextGraph.nodes.find((current) => current.type === 'whatsapp_send')?.config.message).toBe('Hello again')

    const rename = run(graph, 'rename delay to Cool down')
    expect(rename.nextGraph.nodes.find((current) => current.type === 'delay')?.label).toBe('Cool down')

    const duration = run(graph, 'change the delay to 5 minutes')
    expect(duration.nextGraph.nodes.find((current) => current.type === 'delay')?.config.seconds).toBe(300)
  })

  it('deletes a step and reconnects its neighbours', () => {
    const graph = chain('trigger', 'delay', 'whatsapp_send')
    for (const command of ['احذف التأخير', 'delete the delay']) {
      const result = run(graph, command)
      expect(result.changed).toBe(true)
      expect(mainOrder(result.nextGraph)).toEqual(['trigger', 'whatsapp_send'])
      expect(result.nextGraph.edges).toHaveLength(1)
      expect(validateFlowGraph(result.nextGraph)).toEqual({ ok: true })
    }
    const invoice = chain('trigger', 'invoice_payment', 'whatsapp_send')
    expect(mainOrder(run(invoice, 'remove the invoice step').nextGraph)).toEqual(['trigger', 'whatsapp_send'])
  })

  it('deleting the last step leaves the predecessor as the terminal node', () => {
    const result = run(chain('trigger', 'delay', 'whatsapp_send'), 'delete the whatsapp message')
    expect(mainOrder(result.nextGraph)).toEqual(['trigger', 'delay'])
  })

  it('refuses to delete the trigger', () => {
    for (const command of ['احذف المحفز', 'delete the trigger']) {
      const result = run(base, command)
      expect(result.changed).toBe(false)
      expect(result.nextGraph).toBe(base)
      expect(result.diffSummaryAr).toContain('المحفز')
    }
  })

  it('returns an Arabic hint for unknown commands and for missing targets', () => {
    for (const command of ['', 'ما هو الطقس اليوم', 'hello world', 'احذف الفاتورة']) {
      const result = run(base, command)
      expect(result.changed).toBe(false)
      expect(result.nextGraph).toBe(base)
      expect(/[\u0600-\u06FF]/.test(result.diffSummaryAr)).toBe(true)
    }
    expect(run(base, 'ما هو الطقس اليوم').diffSummaryAr).toContain('لم أفهم')
  })

  it('refuses commands that would exceed the node limit', () => {
    const big = chain('trigger')
    for (let i = 0; i < 59; i += 1) {
      big.nodes.push(node(`n${i}`, 'delay'))
      big.edges.push(edge(i === 0 ? 'trigger' : `n${i - 1}`, `n${i}`))
    }
    expect(validateFlowGraph(big)).toEqual({ ok: true })
    const result = run(big, 'add delay 5 minutes')
    expect(result.changed).toBe(false)
    expect(result.nextGraph).toBe(big)
  })

  it('keeps a branching graph valid when deleting a condition', () => {
    const graph: FlowGraph = {
      nodes: [node('trigger', 'trigger'), node('condition-1', 'condition'), node('whatsapp_send-1', 'whatsapp_send'), node('stage_update-1', 'stage_update')],
      edges: [edge('trigger', 'condition-1'), edge('condition-1', 'whatsapp_send-1', 'نعم'), edge('condition-1', 'stage_update-1', 'لا')],
    }
    const result = run(graph, 'delete the condition')
    expect(result.changed).toBe(true)
    expect(typesOf(result.nextGraph)).toEqual(['trigger', 'whatsapp_send'])
    expect(result.diffSummaryAr).toContain('1')
    expect(validateFlowGraph(result.nextGraph)).toEqual({ ok: true })
  })
})
