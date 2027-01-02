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
  it('keeps the full Airtable workspace behind the quiet trial toggle', async () => {
    const html = await renderApp('home')
    expect(html).toContain('تجربة المحادثة')
    expect(html).toContain('العملاء')
    expect(html).toContain('ربط واتساب')
    expect(html).not.toContain('airtable-tabs')
    expect(html).not.toContain('airtable-grid-row')
  })

  it('renders a clean trial workspace without sample tables or records', async () => {
    const html = await renderApp('home')
    expect(html).toContain('تجربة المحادثة')
    expect(html).toContain('العملاء')
    expect(html).toContain('ربط واتساب')
    expect(html).toContain('فتح لوحة البيانات الكاملة')
    expect(html).toContain('اشترك وفعّل نظامك')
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
