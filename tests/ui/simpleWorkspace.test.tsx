import { createElement } from 'react'
import { renderToReadableStream, renderToString } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import App from '../../src/App'
import {
  classifyEngineerMessage,
  describeBlueprintChange,
  inferIndustry,
  normalizeEditCommand,
  parseInvoiceRequest,
  toLatinDigits,
} from '../../src/lib/app/engineer'
import { parseAppRoute } from '../../src/lib/app/route'
import { applyChatEdit } from '../../src/lib/brain/chatEditor'
import { createDeterministicBlueprint } from '../../src/lib/brain/systemBlueprint'

const FORBIDDEN_JARGON = [
  /\bP[0-4]\b/,
  /sandbox/i,
  /\bRLS\b/,
  /\bE2B\b/i,
  /\bRPC\b/,
  /\bAPI\b/,
  /\bTrigger\b/,
  /\bTokens?\b/i,
  /Airtable/i,
  /Rollup/i,
  /Watchdog/i,
]

function expectNoJargon(html: string) {
  const visibleText = html.replace(/<[^>]*>/g, ' ')
  for (const pattern of FORBIDDEN_JARGON) expect(visibleText, String(pattern)).not.toMatch(pattern)
}

async function renderAfterSuspense(element: ReturnType<typeof createElement>): Promise<string> {
  const stream = await renderToReadableStream(element)
  await stream.allReady
  return new Response(stream).text()
}

describe('customer shell at /', () => {
  it('opens on a chat-first welcome screen with no sidebar, no badges, and no jargon', () => {
    const html = renderToString(createElement(App, { route: 'home' }))
    expect(html).toContain('أهلاً بيك 👋 إيه النظام اللي حابب نبنيه لشغلك النهاردة؟')
    for (const pill of ['عيادة أسنان', 'متجر إلكتروني', 'شركة عقارات']) expect(html).toContain(pill)
    expect(html).toContain('aria-label="إرفاق ملف"')
    expect(html).toContain('aria-label="رسالة صوتية"')
    expect(html).not.toContain('class="sidebar"')
    expect(html).not.toContain('<aside')
    expect(html).not.toContain('<nav')
    expect(html).not.toContain('admin')
    expectNoJargon(html)
  })

  it('shows only the chat + CRM split workspace with three minimal pills once the system is ready', async () => {
    const html = await renderAfterSuspense(createElement(App, { route: 'home', initialPhase: 'ready' }))
    expect(html).toContain('sw-split')
    expect(html).toContain('aria-label="مهندسك الشخصي"')
    for (const tab of ['العملاء', 'الرسائل', 'تجربة']) expect(html).toContain(`>${tab}</button>`)
    expect(html).toContain('aria-label="الإعدادات"')
    expect(html).toContain('aria-current="page"')
    expect(html).toContain('عملاؤك')
    expect(html).not.toContain('class="sidebar"')
    expect(html).not.toContain('مختبر الساندبوكس')
    expect(html).not.toContain('فريق الوكلاء')
    expectNoJargon(html)
  })

  it('keeps the advanced CRM views behind a single optional dropdown', async () => {
    const html = await renderAfterSuspense(createElement(App, { route: 'home', initialPhase: 'ready' }))
    for (const primary of ['جدول', 'كانبان', 'التقويم']) expect(html).toContain(primary)
    expect(html).toContain('عرض إضافي')
    expect(html).not.toMatch(/>\s*(?:Gantt|Formula|Rollup)\s*</i)
  })

  it('building phase shows only the calm progress line, never the workspace', () => {
    const html = renderToString(createElement(App, { route: 'home', initialPhase: 'building' }))
    expect(html).not.toContain('sw-split')
    expect(html).not.toContain('<nav')
  })
})

describe('operator console at #/admin', () => {
  it('still renders the full internal console with every screen reachable', async () => {
    const html = await renderAfterSuspense(createElement(App, { route: 'admin', initialPhase: 'ready' }))
    expect(html).toContain('العودة للتطبيق')
    for (const label of [
      'المهندس الذكي', 'مختبر الساندبوكس', 'CRM الديناميكي', 'خزنة المفاتيح', 'سجل التدقيق',
      'موجّه النماذج والتكلفة', 'فريق الوكلاء والأتمتة', 'الاشتراك والفوترة', 'آلة الزمن والفروع',
      'استوديو الأتمتة المرئي', 'التكاملات وحارس الإصلاح', 'الفروع والعملات والفواتير',
    ]) expect(html, label).toContain(label)
    expect(html).toContain('class="sidebar"')
    expect(html).toContain('P4')
    expect(html).not.toContain('sw-split')
  })

  it('does not repeat the screen title as a second heading on the legacy agents screen', async () => {
    const html = await renderAfterSuspense(createElement(App, { route: 'admin' }))
    expect(html.split('<h1>').length - 1).toBe(1)
  })
})

describe('route parsing', () => {
  it.each([
    [{ hash: '#/admin' }, 'admin'],
    [{ hash: '#admin' }, 'admin'],
    [{ hash: '#/admin/vault' }, 'admin'],
    [{ pathname: '/admin' }, 'admin'],
    [{ pathname: '/admin/' }, 'admin'],
    [{ hash: '', pathname: '/' }, 'home'],
    [{ hash: '#/customers', pathname: '/' }, 'home'],
    [{ hash: '#/administrator', pathname: '/administrator' }, 'home'],
    [{}, 'home'],
  ] as const)('%j -> %s', (location, expected) => {
    expect(parseAppRoute(location)).toBe(expected)
  })
})

describe('personal engineer intents', () => {
  const blueprint = createDeterministicBlueprint({ businessName: 'عيادة الأمل', industry: 'عيادة' })

  it('turns colloquial requests into chat-editor commands the existing engine accepts', () => {
    expect(normalizeEditCommand('ضيف عمود للمدينة')).toBe('أضف حقل المدينة')
    const intent = classifyEngineerMessage('ضيف عمود للمدينة')
    expect(intent).toEqual({ kind: 'edit', command: 'أضف حقل المدينة' })
    const edited = applyChatEdit(blueprint, 'أضف حقل المدينة')
    expect(edited.blueprint.crm.fields.some((field) => field.labelAr === 'المدينة')).toBe(true)
    const removed = applyChatEdit(edited.blueprint, 'احذف حقل المدينة')
    expect(removed.blueprint.crm.fields.some((field) => field.labelAr === 'المدينة')).toBe(false)
  })

  it('describes changes in plain Arabic without field paths or keys', () => {
    const added = applyChatEdit(blueprint, 'أضف حقل المدينة').blueprint
    expect(describeBlueprintChange(blueprint, added)).toEqual(['أضفت عمود «المدينة»'])
    const staged = applyChatEdit(added, 'أضف مرحلة متابعة').blueprint
    expect(describeBlueprintChange(added, staged)).toEqual(['أضفت مرحلة «متابعة»'])
    const discounted = applyChatEdit(staged, 'حد الخصم 12%').blueprint
    expect(describeBlueprintChange(staged, discounted)).toEqual(['أقصى خصم بقى 12٪'])
    for (const line of describeBlueprintChange(blueprint, discounted)) expect(line).not.toMatch(/crm\.|custom_|\.key|labelAr/)
  })

  it('routes policy replies to the chat editor and other replies to saved knowledge', () => {
    expect(classifyEngineerMessage('أضف رد عن سياسة الاسترجاع: خلال 7 أيام من الاستلام'))
      .toEqual({ kind: 'edit', command: 'سياسة الاسترجاع: خلال 7 أيام من الاستلام' })
    expect(classifyEngineerMessage('أضف رد عن التوصيل: التوصيل خلال يومين'))
      .toEqual({ kind: 'faq', topic: 'التوصيل', answer: 'التوصيل خلال يومين' })
    const refund = applyChatEdit(blueprint, 'سياسة الاسترجاع: خلال 7 أيام من الاستلام')
    expect(refund.blueprint.policy.refundRules.join(' ')).toContain('7 أيام')
  })

  it('asks for the new stages when none are given, then accepts a plain list', () => {
    expect(classifyEngineerMessage('غيّر مراحل المبيعات')).toEqual({ kind: 'stages', labels: null })
    expect(classifyEngineerMessage('غيّر مراحل المبيعات إلى: جديد، مهتم، حجز'))
      .toEqual({ kind: 'stages', labels: ['جديد', 'مهتم', 'حجز'] })
    expect(classifyEngineerMessage('جديد، مهتم، حجز', 'stages'))
      .toEqual({ kind: 'stages', labels: ['جديد', 'مهتم', 'حجز'] })
  })

  it('recognizes WhatsApp linking, rollback, broadcast, and help requests', () => {
    expect(classifyEngineerMessage('اربط واتساب')).toEqual({ kind: 'whatsapp' })
    expect(classifyEngineerMessage('رجّعني لآخر تعديل')).toEqual({ kind: 'rollback' })
    expect(classifyEngineerMessage('رجعني لآخر تعديل')).toEqual({ kind: 'rollback' })
    const broadcast = classifyEngineerMessage('ابعت حملة تذكير')
    expect(broadcast.kind).toBe('broadcast')
    if (broadcast.kind === 'broadcast') expect(broadcast.template).toContain('{{name}}')
    expect(classifyEngineerMessage('تقدر تعمل إيه؟')).toEqual({ kind: 'help' })
    expect(classifyEngineerMessage('كلام عشوائي')).toEqual({ kind: 'unknown' })
  })

  it('parses invoice requests with Arabic digits using exact minor units and the right VAT', () => {
    expect(toLatinDigits('٣ × ١٥٠')).toBe('3 × 150')
    expect(parseInvoiceRequest('اعملي فاتورة لأحمد ٣ × ١٥٠ ريال')).toEqual({
      customer: 'أحمد',
      currency: 'SAR',
      taxRateBps: 1500,
      items: [{ name: 'خدمة', quantity: 3, unitPriceMinor: 15_000 }],
    })
    expect(parseInvoiceRequest('فاتورة لسارة 99.5 درهم')).toMatchObject({
      customer: 'سارة', currency: 'AED', taxRateBps: 500, items: [{ quantity: 1, unitPriceMinor: 9_950 }],
    })
    expect(parseInvoiceRequest('اعملي فاتورة')).toBeNull()
    expect(classifyEngineerMessage('اعملي فاتورة')).toEqual({ kind: 'invoice', draft: null })
    expect(classifyEngineerMessage('لأحمد ٢٠٠ ريال', 'invoice')).toMatchObject({ kind: 'invoice', draft: { items: [{ unitPriceMinor: 20_000 }] } })
  })

  it('infers the business type from the quick-start phrases', () => {
    expect(inferIndustry('عيادة أسنان')).toBe('عيادة')
    expect(inferIndustry('شركة عقارات')).toBe('عقارات')
    expect(inferIndustry('متجر إلكتروني')).toBe('متجر إلكتروني')
  })
})
