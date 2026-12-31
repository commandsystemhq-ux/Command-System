import { createElement } from 'react'
import { renderToString, renderToReadableStream } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import App from '../../src/App'

describe('Airtable customer shell', () => {
  it('renders only the four requested top tabs and quiet customer controls', () => {
    const html = renderToString(createElement(App, { route: 'home', initialPhase: 'ready' }))
    for (const label of ['البيانات', 'الأتمتة', 'الواجهات', 'النماذج', '✨ المساعد', 'مشاركة']) {
      expect(html).toContain(label)
    }
    for (const jargon of ['P0', 'P1', 'P2', 'P3', 'P4', 'Sandbox', 'RLS', 'E2B']) {
      expect(html).not.toContain(jargon)
    }
  })

  it('renders grid controls, inline inputs, and form table options', () => {
    const html = renderToString(createElement(App, { route: 'home', initialPhase: 'ready' }))
    expect(html).toContain('إخفاء حقول')
    expect(html).toContain('aria-label="الاسم 1"')
    expect(html).toContain('dir="ltr"')
    expect(html).toContain('الإجماليات')
    expect(html).toContain('placeholder="ابحث..."')
    expect(html).toContain('+ إضافة جدول')
    expect(html).toContain('مؤهل')
    expect(html).toContain('محجوز')
    expect(html).toContain('+ إضافة صف')
  })

  it('keeps the operator console on the admin route', async () => {
    const stream = await renderToReadableStream(createElement(App, { route: 'admin', initialPhase: 'ready' }))
    await stream.allReady
    const html = await new Response(stream).text()
    expect(html).toContain('العودة للتطبيق')
  })
})
