import { createElement } from 'react'
import { renderToReadableStream } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import App from '../../src/App'

describe('UI design preview', () => {
  it('renders the shared component showcase without loading the workspace', async () => {
    const stream = await renderToReadableStream(createElement(App, { route: 'ui-preview' }))
    await stream.allReady
    const html = await new Response(stream).text()

    for (const text of [
      'مكتبة مكونات الواجهة',
      'الأزرار',
      'أزرار الأيقونات',
      'أزرار شريط الأدوات',
      'حقل البحث',
      'Popover',
      'Menu',
      'Dialog',
      'Tabs',
      'EmptyState',
      'افتراضي',
      'تمرير',
      'نشط',
      'تركيز',
      'معطّل',
      'جارٍ التحميل',
    ]) {
      expect(html).toContain(text)
    }
    expect(html).toContain('data-theme="dark"')
    expect(html).not.toContain('اسم الشركة')
    expect(html).not.toContain('18,400 ر.س')
  })
})
