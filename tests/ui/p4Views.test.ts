import { renderToString } from 'react-dom/server'
import { createElement } from 'react'
import { describe, expect, it } from 'vitest'
import { BroadcastsAbView, CommerceView } from '../../src/components/P4CommerceViews'
import { FlowchartStudioView, IntegrationsWatchdogView } from '../../src/components/P4StudioViews'
import type { P2Workspace } from '../../src/lib/p2/live'

const demo: P2Workspace = {
  status: 'demo', client: null, organizationId: null, organizationName: null, role: null, accessToken: null,
}

describe('P4 screens render in demo mode without a backend', () => {
  it.each([
    ['استوديو الأتمتة المرئي', FlowchartStudioView, 'معاينة محلية'],
    ['التكاملات', IntegrationsWatchdogView, 'إصلاح تلقائي'],
    ['الفواتير', CommerceView, 'معاينة محلية'],
    ['الحملات', BroadcastsAbView, 'معاينة محلية'],
  ] as const)('%s', (_name, View, marker) => {
    const html = renderToString(createElement(View, { workspace: demo }))
    expect(html.length).toBeGreaterThan(500)
    expect(html).toContain(marker)
    expect(html).not.toContain('undefined')
    expect(html).not.toContain('NaN')
  })
})
