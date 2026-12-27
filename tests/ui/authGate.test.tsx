import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { AuthGate } from '../../src/components/simple/AuthGate'
import { emptyWorkspace, type P2Workspace } from '../../src/lib/p2/live'

const client = { auth: { signInWithOAuth: vi.fn(), signInWithOtp: vi.fn(), signOut: vi.fn() } } as unknown as P2Workspace['client']

function render(workspace: P2Workspace, onTrial?: () => void) {
  return renderToString(createElement(AuthGate, onTrial ? { workspace, onTrial } : { workspace }))
}

const signedOut = emptyWorkspace('signed_out', { client })
const signedIn = { client, hasSession: true, userEmail: 'owner@example.com', accessToken: 'token' }

describe('login screen', () => {
  it('shows the Google button above the email input', () => {
    const html = render(signedOut)
    const google = html.indexOf('المتابعة باستخدام Google')
    const email = html.indexOf('type="email"')
    expect(google).toBeGreaterThan(-1)
    expect(email).toBeGreaterThan(google)
    expect(html).toContain('class="sw-google"')
  })

  it('shows a brief spinner (not the login form) while a sign-in result is being exchanged', () => {
    const html = render(emptyWorkspace('loading'))
    expect(html).toContain('sw-spinner')
    expect(html).toContain('بنكمّل تسجيل دخولك')
    expect(html).not.toContain('type="email"')
    expect(html).not.toContain('المتابعة باستخدام Google')
  })

  it('explains in Arabic why sign-in did not complete instead of silently showing the form again', () => {
    const html = render(emptyWorkspace('signed_out', {
      client,
      authNotice: { message: 'لغيت تسجيل الدخول قبل ما يكتمل. جرّب تاني.', details: 'Unable to exchange external code' },
    }))
    expect(html).toContain('role="alert"')
    expect(html).toContain('لغيت تسجيل الدخول قبل ما يكتمل')
    expect(html).toContain('Unable to exchange external code')
    expect(html).toContain('المتابعة باستخدام Google')
  })
})

describe('signed-in owner', () => {
  it('a new Google user without an organization sees onboarding, never the login form', () => {
    const html = render(emptyWorkspace('no_org', signedIn))
    expect(html).toContain('تم تسجيل دخولك')
    expect(html).toContain('owner@example.com')
    expect(html).toContain('خلّينا نبدأ')
    expect(html).toContain('تسجيل الخروج')
    expect(html).not.toContain('المتابعة باستخدام Google')
    expect(html).not.toContain('type="email"')
  })

  it('stays signed in with a clear fallback when the database is not ready', () => {
    const html = render(emptyWorkspace('error', {
      ...signedIn,
      setupIssue: true,
      error: 'حسابك شغال ✅ لكن مساحة العمل لسه ما اتجهّزتش على الخادم. ممكن تكمّل بنسخة تجريبية دلوقتي.',
    }), () => undefined)
    expect(html).toContain('تم تسجيل دخولك')
    expect(html).toContain('مساحة العمل لسه ما اتجهّزتش')
    expect(html).toContain('حاول تاني')
    expect(html).toContain('كمّل بنسخة تجريبية')
    expect(html).toContain('تسجيل الخروج')
    expect(html).not.toContain('type="email"')
    expect(html).not.toContain('المتابعة باستخدام Google')
  })

  it('does not offer retry or trial when there is no session (for example a broken connection setting)', () => {
    const html = render(emptyWorkspace('error', { client, error: 'إعدادات الاتصال بالخادم مش مظبوطة.' }), () => undefined)
    expect(html).toContain('إعدادات الاتصال بالخادم')
    expect(html).not.toContain('كمّل بنسخة تجريبية')
    expect(html).not.toContain('حاول تاني')
  })
})
