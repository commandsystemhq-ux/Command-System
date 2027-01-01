import { createElement } from 'react'
import { renderToReadableStream } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import App from '../../src/App'

async function renderApp(route: 'home' | 'admin'): Promise<string> {
  const stream = await renderToReadableStream(createElement(App, { route, initialPhase: 'ready' }))
  await stream.allReady
  return new Response(stream).text()
}

describe('Airtable customer shell', () => {
  it('renders only the four requested top tabs and quiet customer controls', async () => {
    const html = await renderApp('home')
    for (const label of ['البيانات', 'الأتمتة', 'الواجهات', 'النماذج', 'aria-label="المساعد"', 'مشاركة']) {
      expect(html).toContain(label)
    }
    const navigation = html.match(/<nav class="airtable-tabs"[\s\S]*?<\/nav>/)?.[0] ?? ''
    expect(navigation.match(/<button\b/g)).toHaveLength(4)
    for (const jargon of ['P0', 'P1', 'P2', 'P3', 'P4', 'Sandbox', 'RLS', 'E2B']) {
      expect(html).not.toContain(jargon)
    }
    expect(html).toContain('airtable-assistant whitespace-nowrap inline-flex items-center gap-1.5 flex-shrink-0')
    expect(html).toContain('airtable-share whitespace-nowrap inline-flex items-center gap-1.5 flex-shrink-0')
    expect(html).toContain('airtable-base-name-label')
  })

  it('renders a clean empty state without sample tables or records', async () => {
    const html = await renderApp('home')
    expect(html).toContain('ابدأ بجدول فارغ')
    expect(html).toContain('إنشاء جدول')
    expect(html).not.toContain('airtable-grid-row')
    expect(html).not.toContain('airtable-table-list')
    expect(html).not.toContain('class="airtable-kpis"')
    expect(html).not.toContain('18,400 ر.س')
    expect(html).not.toContain('مرحبًا، محتاج تفاصيل الحجز')
  })

  it('keeps the operator console on the admin route', async () => {
    const html = await renderApp('admin')
    expect(html).toContain('العودة للتطبيق')
  })
})
