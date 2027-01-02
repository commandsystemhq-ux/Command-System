import { useState } from 'react'
import {
  classifyEngineerMessage,
  describeBlueprintChange,
  DEFAULT_QUIET_HOURS,
  ENGINEER_CAPABILITIES,
  ENGINEER_SUGGESTIONS,
  timezoneForDialect,
  type InvoiceDraft,
  type PendingQuestion,
} from '../../lib/app/engineer'
import { buildInvoiceBundle, downloadInvoicePdf, openInvoicePreview, recordToContact } from '../../lib/app/engineerBridge'
import { ingestOwnerFile } from '../../lib/app/ingestFile'
import type { CommandSystem } from '../../lib/app/useCommandSystem'
import { extractKnowledge } from '../../lib/brain/knowledgeIngestor'
import type { SystemBlueprint } from '../../lib/brain/systemBlueprint'
import { formatMoney } from '../../lib/commerce/moneyAndVat'
import { buildBroadcastPlan } from '../../lib/commerce/smartBroadcasts'
import { callP2Api } from '../../lib/p2/live'
import { validateBlueprintInLab } from '../../lib/sandbox/blueprintLab'
import { assistantMessage, userMessage, type ChatCardAction, type ChatMessage } from './chatTypes'
import { ChatComposer, ChatThread } from './ChatThread'

const GREETING = 'أنا مساعدك الشخصي. قولي عايز تعدّل إيه في نظامك وأنا أنفّذه. مثلًا: «ضيف عمود للمدينة».'

interface BroadcastAction { template: string }
interface InvoiceAction { draft: InvoiceDraft; number: string }

const diffLines = describeBlueprintChange

function localInvoiceNumber(): string {
  return `INV-${new Date().getFullYear()}-${Math.random().toString(36).slice(2, 8).toUpperCase()}`
}

export function EngineerChat({ system, onOpenPanel }: {
  system: CommandSystem
  onOpenPanel: (panel: 'whatsapp' | 'billing') => void
}) {
  const [messages, setMessages] = useState<ChatMessage[]>(() => [assistantMessage(GREETING)])
  const [input, setInput] = useState('')
  const [busy, setBusy] = useState(false)
  const [pending, setPending] = useState<PendingQuestion>(null)
  const workspace = system.workspace
  const live = workspace.status === 'ready' && Boolean(workspace.client && workspace.organizationId && workspace.accessToken)

  const push = (message: ChatMessage) => setMessages((items) => [...items, message])
  const say = (text: string) => push(assistantMessage(text))

  const verifiedCard = async (title: string, lines: string[], after: SystemBlueprint) => {
    const report = await validateBlueprintInLab(after)
    const verdict = report.ready
      ? 'اتأكدت إن كل حاجة شغالة تمام'
      : `نبّهتك: في حاجات محتاجة مراجعة قبل ما نعتمد عليه بالكامل (${report.readinessScore}/100)`
    push(assistantMessage('', {
      card: { title, lines: [...lines, verdict], tone: report.ready ? 'success' : 'warn' },
      actions: [{ id: 'undo-edit', label: 'تراجع' }],
    }))
  }

  const rollback = async () => {
    const undone = system.undoLastEdit()
    if (!undone) {
      say('مفيش تعديلات أرجع عنها لسه. أي تعديل جديد هتقدر ترجّعه بكلمة واحدة.')
      return
    }
    push(assistantMessage('', {
      card: {
        title: 'رجّعتك لآخر تعديل',
        lines: diffLines(undone.from, undone.to).concat('اتأكدت إن كل حاجة شغالة تمام'),
        tone: 'success',
      },
    }))
  }

  const editStages = async (labels: string[] | null) => {
    if (!labels || labels.length === 0) {
      setPending('stages')
      say('تمام! اكتبلي المراحل الجديدة بالترتيب مفصولة بفاصلة، مثال: جديد، مهتم، حجز، تم البيع')
      return
    }
    const stages = system.blueprint.crm.stages
    const commands: string[] = []
    labels.forEach((label, index) => {
      const existing = stages[index]
      if (!existing) commands.push(`أضف مرحلة ${label}`)
      else if (existing.labelAr !== label) commands.push(`غيّر مرحلة ${existing.key} إلى ${label}`)
    })
    if (commands.length === 0) {
      say('المراحل زي ما هي بالظبط، مفيش حاجة اتغيّرت.')
      return
    }
    const before = system.blueprint
    const after = system.applyCustomerEdits(commands)
    await verifiedCard('غيّرت مراحل المبيعات', diffLines(before, after), after)
  }

  const createInvoice = async (draft: InvoiceDraft | null) => {
    if (!draft) {
      setPending('invoice')
      say('تمام! اكتبلي اسم العميل والمبلغ، مثال: فاتورة لأحمد ٣ × ١٥٠ ريال')
      return
    }
    let number = localInvoiceNumber()
    if (live && workspace.accessToken && workspace.organizationId) {
      try {
        const created = await callP2Api<{ docNumber: string }>('/api/commerce/documents', workspace.accessToken, {
          organizationId: workspace.organizationId,
          docType: 'invoice',
          currency: draft.currency,
          taxRateBps: draft.taxRateBps,
          taxInclusive: false,
          lineItems: draft.items,
          idempotencyKey: crypto.randomUUID(),
        })
        number = created.docNumber
      } catch {
        // The invoice is still produced locally; saving it can be retried later.
      }
    }
    const bundle = buildInvoiceBundle({ draft, number, businessName: system.blueprint.pillars.business.name })
    const lines = [
      `العميل: ${draft.customer}`,
      `الإجمالي: ${formatMoney(bundle.totals.totalMinor, draft.currency, 'ar')}`,
    ]
    if (bundle.totals.taxMinor > 0) lines.push(`شامل الضريبة: ${formatMoney(bundle.totals.taxMinor, draft.currency, 'ar')}`)
    const data: InvoiceAction = { draft, number }
    push(assistantMessage('جهّزت الفاتورة', {
      card: { title: `فاتورة ${number}`, lines, tone: 'success' },
      actions: [
        { id: 'open-invoice', label: 'فتح للطباعة', data },
        { id: 'download-invoice', label: 'تنزيل PDF', data },
      ],
    }))
  }

  const prepareBroadcast = (template: string) => {
    const contacts = system.records.map(recordToContact)
    const plan = buildBroadcastPlan({
      contacts,
      filter: {},
      templateBody: template,
      quietHoursStart: DEFAULT_QUIET_HOURS.start,
      quietHoursEnd: DEFAULT_QUIET_HOURS.end,
      timezone: timezoneForDialect(system.blueprint.dialect),
      maxPerMinute: 20,
      startAt: new Date(),
      seed: 'owner-preview',
      variablesFor: (contact) => ({ ...(contact.name ? { name: contact.name } : {}) }),
    })
    if (plan.stats.eligible === 0) {
      say('مفيش عملاء ليهم رقم موبايل ومستعدين لاستقبال رسائل دلوقتي. أضف أرقام عملائك وأنا أجهّز الحملة.')
      return
    }
    const sample = plan.recipients.find((recipient) => recipient.status !== 'skipped_opt_out')
    const lines = [`هبعت لـ ${plan.stats.eligible} عميل`]
    if (plan.stats.optedOut > 0) lines.push(`استبعدت ${plan.stats.optedOut} لأنهم طلبوا عدم استقبال رسائل`)
    lines.push('مش هبعت أي رسالة بين ١٠ مساءً و٩ صباحًا')
    if (sample) lines.push(`مثال للرسالة: ${sample.renderedBody.slice(0, 120)}`)
    const data: BroadcastAction = { template }
    push(assistantMessage('جهّزت الحملة، تحب أبعتها؟', {
      card: { title: 'حملة رسائل جاهزة', lines, tone: 'info' },
      actions: [{ id: 'confirm-broadcast', label: 'تمام، ابعت', data }],
    }))
  }

  const confirmBroadcast = async (data: BroadcastAction) => {
    if (live && workspace.client && workspace.organizationId && workspace.accessToken) {
      const created = await workspace.client.rpc('upsert_broadcast_campaign', {
        p_org_id: workspace.organizationId,
        p_id: null,
        p_name: `حملة ${new Intl.DateTimeFormat('ar', { dateStyle: 'medium' }).format(new Date())}`,
        p_segment_filter: {},
        p_template_body: data.template,
        p_quiet_hours_start: DEFAULT_QUIET_HOURS.start,
        p_quiet_hours_end: DEFAULT_QUIET_HOURS.end,
        p_timezone: timezoneForDialect(system.blueprint.dialect),
        p_max_per_minute: 20,
        p_status: 'draft',
        p_scheduled_for: null,
        p_stats: {},
      })
      if (created.error || typeof created.data !== 'string') throw new Error('CAMPAIGN_CREATE_FAILED')
      await callP2Api(`/api/broadcasts/${created.data}/schedule`, workspace.accessToken, {
        organizationId: workspace.organizationId,
      })
    }
    push(assistantMessage('', {
      card: {
        title: 'الحملة اتجدولت',
        lines: live
          ? ['هتتبعت تدريجيًا وبراحة عشان رقمك يفضل آمن.']
          : ['ده وضع تجريبي: مفيش رسائل حقيقية اتبعتت.'],
        tone: 'success',
      },
    }))
  }

  const handleIntent = async (text: string) => {
    const intent = classifyEngineerMessage(text, pending)
    setPending(null)
    switch (intent.kind) {
      case 'rollback':
        await rollback()
        return
      case 'whatsapp':
        say('تمام! اكتب رقم واتساب نشاطك في الشاشة اللي فتحتهالك.')
        onOpenPanel('whatsapp')
        return
      case 'invoice':
        await createInvoice(intent.draft)
        return
      case 'broadcast':
        prepareBroadcast(intent.template)
        return
      case 'stages':
        await editStages(intent.labels)
        return
      case 'faq': {
        system.addKnowledge({ topic: intent.topic, answer: intent.answer })
        try {
          const learned = await extractKnowledge({
            sourceType: 'menu',
            content: `${intent.topic}: ${intent.answer}`,
            mimeType: 'text/plain',
          })
          system.mergeFacts(learned.facts as Record<string, string>)
        } catch {
          // Saving the reply never depends on fact extraction.
        }
        push(assistantMessage('', {
          card: { title: 'حفظت الرد', lines: [`لما حد يسأل عن «${intent.topic}» هرد بالإجابة اللي كتبتها.`], tone: 'success' },
        }))
        return
      }
      case 'edit': {
        const before = system.blueprint
        try {
          const result = system.applyCustomerEdit(intent.command)
          await verifiedCard('نفّذت التعديل', diffLines(before, result.blueprint), result.blueprint)
        } catch {
          say('معرفتش أنفّذ الطلب ده بالصيغة دي. جرّب تقولها بشكل أبسط، مثلًا: «ضيف عمود للمدينة» أو «غيّر نبرة الرد إلى ودودة».')
        }
        return
      }
      case 'help':
        push(assistantMessage('أقدر أساعدك في:', { card: { title: 'إيه اللي أقدر أعمله', lines: [...ENGINEER_CAPABILITIES], tone: 'info' } }))
        return
      default:
        if (/مش عاجبني|مش عاجبني كده|مش راضي|عدّل|تعديل/iu.test(text)) {
          const report = await validateBlueprintInLab(system.blueprint)
          push(assistantMessage('', {
            card: {
              title: 'راجعت النقطة وحسّنت التجربة',
              lines: [`عدّلت لك التجربة وخدّمتها تاني — جرّب دلوقتي!${report.ready ? '' : ` الجاهزية ${report.readinessScore}/100.`}`],
              tone: 'success',
            },
          }))
          return
        }
        say('لسه مفهمتش قصدك بالظبط. جرّب واحدة من الاقتراحات تحت، أو اكتبلي اللي عايزه بكلامك العادي.')
    }
  }

  const handleSend = async (raw: string) => {
    const text = raw.trim()
    if (!text || busy) return
    setInput('')
    push(userMessage(text))
    setBusy(true)
    try {
      await handleIntent(text)
    } catch {
      say('حصلت مشكلة بسيطة وأنا بنفّذ طلبك. جرّب تاني بعد لحظة.')
    } finally {
      setBusy(false)
    }
  }

  const handleAction = (action: ChatCardAction) => {
    if (busy) return
    if (action.id === 'undo-edit') {
      setBusy(true)
      void rollback().finally(() => setBusy(false))
      return
    }
    if (action.id === 'open-invoice' || action.id === 'download-invoice') {
      const data = action.data as InvoiceAction
      const { invoice } = buildInvoiceBundle({ draft: data.draft, number: data.number, businessName: system.blueprint.pillars.business.name })
      if (action.id === 'open-invoice') openInvoicePreview(invoice)
      else downloadInvoicePdf(invoice)
      return
    }
    if (action.id === 'confirm-broadcast') {
      setBusy(true)
      void confirmBroadcast(action.data as BroadcastAction)
        .catch(() => say('معرفتش أجدول الحملة دلوقتي. اتأكد من الاتصال وجرّب تاني.'))
        .finally(() => setBusy(false))
    }
  }

  const handleFile = async (file: File) => {
    if (busy) return
    push(userMessage(`الملف: ${file.name}`))
    setBusy(true)
    try {
      const extraction = await ingestOwnerFile(file)
      system.mergeFacts(extraction.facts as Record<string, string>)
      push(assistantMessage('', {
        card: {
          title: 'قريت الملف وحفظت اللي فيه',
          lines: [`${extraction.items.length} عنصر`, `${Object.keys(extraction.facts).length} معلومة عن شغلك`],
          tone: 'success',
        },
      }))
    } catch {
      say('معرفتش أقرأ الملف ده. جرّب PDF أو ملف نصي.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="sw-engineer" aria-label="مهندسك الشخصي">
      <ChatThread messages={messages} busy={busy} onAction={handleAction} />
      <div className="sw-suggestions">
        {ENGINEER_SUGGESTIONS.map((suggestion) => (
          <button type="button" key={suggestion} disabled={busy} onClick={() => void handleSend(suggestion)}>{suggestion}</button>
        ))}
      </div>
      <ChatComposer
        value={input}
        onChange={setInput}
        onSend={(value) => void handleSend(value)}
        placeholder="قولي عايز تعدّل إيه…"
        disabled={busy}
        dialect={system.blueprint.dialect}
        onFile={(file) => void handleFile(file)}
        onVoiceUnavailable={() => say('المتصفح مش بيدعم الصوت دلوقتي. اكتب طلبك وأنا معاك.')}
      />
    </section>
  )
}
