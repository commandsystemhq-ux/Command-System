import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { AuthGate } from '../../src/components/simple/AuthGate'
import type { P2Workspace } from '../../src/lib/p2/live'

function signedOutWorkspace(signInWithOAuth = vi.fn()): P2Workspace {
  return {
    status: 'signed_out',
    client: { auth: { signInWithOAuth, signInWithOtp: vi.fn() } } as unknown as P2Workspace['client'],
    organizationId: null,
    organizationName: null,
    role: null,
    accessToken: null,
  }
}

describe('login form', () => {
  it('shows the Google button above the email input', () => {
    const html = renderToString(createElement(AuthGate, { workspace: signedOutWorkspace() }))
    const google = html.indexOf('المتابعة باستخدام Google')
    const email = html.indexOf('type="email"')
    expect(google).toBeGreaterThan(-1)
    expect(email).toBeGreaterThan(google)
    expect(html).toContain('class="sw-google"')
  })

  it('does not show the Google button once the owner is signed in', () => {
    const html = renderToString(createElement(AuthGate, {
      workspace: { ...signedOutWorkspace(), status: 'no_org' },
    }))
    expect(html).not.toContain('المتابعة باستخدام Google')
  })
})
