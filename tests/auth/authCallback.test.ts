import { describe, expect, it, vi } from 'vitest'
import {
  describeAuthError,
  parseAuthCallback,
  stripAuthParamsFromUrl,
  UNPROCESSED_CALLBACK_NOTICE,
} from '../../src/lib/p2/authCallback'
import { needsAuthGate } from '../../src/lib/p2/authGate'
import { isDatabaseSetupError, normalizeSupabaseUrl } from '../../src/lib/p2/live'
import { parseAppRoute } from '../../src/lib/app/route'

describe('parseAuthCallback', () => {
  it('detects an implicit-flow result in the hash as pending until Supabase processes it', () => {
    expect(parseAuthCallback({ hash: '#access_token=abc&refresh_token=def&expires_in=3600&token_type=bearer' }))
      .toEqual({ pending: true, kind: 'tokens', error: null })
  })

  it('detects a PKCE code in the query string', () => {
    expect(parseAuthCallback({ search: '?code=1234-abcd' })).toEqual({ pending: true, kind: 'code', error: null })
  })

  it('reads errors from the hash and from the query string', () => {
    expect(parseAuthCallback({
      hash: '#error=access_denied&error_code=bad_oauth_callback&error_description=Unable+to+exchange+external+code',
    })).toEqual({
      pending: false,
      kind: 'error',
      error: { error: 'access_denied', code: 'bad_oauth_callback', description: 'Unable to exchange external code' },
    })
    expect(parseAuthCallback({ search: '?error=server_error&error_description=Database+error' }).error)
      .toEqual({ error: 'server_error', code: null, description: 'Database error' })
  })

  it('ignores normal app routes and unrelated parameters', () => {
    for (const location of [{}, { hash: '#/admin' }, { hash: '#/' }, { search: '?utm_source=ad' }, { hash: '#admin' }]) {
      expect(parseAuthCallback(location)).toEqual({ pending: false, kind: 'none', error: null })
    }
  })

  it('keeps the app router away from auth results so they are never mistaken for /admin', () => {
    expect(parseAppRoute({ hash: '#access_token=abc&token_type=bearer' })).toBe('home')
    expect(parseAppRoute({ hash: '#error=access_denied' })).toBe('home')
    expect(parseAppRoute({ pathname: '/' })).toBe('home')
    expect(parseAppRoute({ hash: '#/ui-preview' })).toBe('ui-preview')
  })
})

describe('describeAuthError', () => {
  it('explains the common failures in plain Arabic and keeps the raw reason as small details', () => {
    expect(describeAuthError({ error: 'access_denied' }).message).toContain('لغيت تسجيل الدخول')
    expect(describeAuthError({ code: 'bad_oauth_callback', description: 'Unable to exchange external code' })).toEqual({
      message: 'محاولة الدخول انتهت أو اتفتحت من متصفح مختلف. ابدأ من جديد من نفس المتصفح.',
      details: 'Unable to exchange external code',
    })
    expect(describeAuthError({ code: 'otp_expired' }).message).toContain('انتهت صلاحيته')
    expect(describeAuthError({ description: 'Unsupported provider: provider is not enabled' }).message).toContain('غير مفعّل')
    expect(describeAuthError({ error: 'server_error', description: 'Database error saving new user' }).message)
      .toContain('مشكلة مؤقتة')
    expect(describeAuthError({ description: 'redirect_uri_mismatch' }).message).toContain('رابط العودة')
  })

  it('never leaves the owner without an explanation', () => {
    expect(describeAuthError({})).toEqual({ message: 'ما قدرناش نكمّل تسجيل الدخول. جرّب تاني.' })
    expect(describeAuthError({ description: 'x'.repeat(500) }).details).toHaveLength(160)
    expect(UNPROCESSED_CALLBACK_NOTICE.message).toContain('نفس المتصفح')
  })
})

describe('stripAuthParamsFromUrl', () => {
  function run(location: { search?: string; hash?: string; pathname?: string }, options: { afterFailure?: boolean } = {}) {
    const replaceState = vi.fn()
    const changed = stripAuthParamsFromUrl({ pathname: '/', ...location }, { state: { keep: true }, replaceState }, options)
    return { changed, url: replaceState.mock.calls[0]?.[2] as string | undefined, calls: replaceState.mock.calls.length }
  }

  it('removes only the error parameters and keeps everything else', () => {
    expect(run({ search: '?error=access_denied&error_description=x&utm=1' })).toMatchObject({ changed: true, url: '/?utm=1' })
    expect(run({ hash: '#error=access_denied&error_code=x' })).toMatchObject({ changed: true, url: '/' })
  })

  it('never touches a pending code or token before the exchange has finished', () => {
    expect(run({ search: '?code=abc' })).toMatchObject({ changed: false, calls: 0 })
    expect(run({ hash: '#access_token=abc&refresh_token=def' })).toMatchObject({ changed: false, calls: 0 })
    expect(run({ search: '?code=abc&error=x' }).url).toBe('/?code=abc')
  })

  it('also clears a code or token once the exchange is known to have failed', () => {
    expect(run({ search: '?code=abc&keep=1' }, { afterFailure: true }).url).toBe('/?keep=1')
    expect(run({ hash: '#access_token=abc&refresh_token=def' }, { afterFailure: true }).url).toBe('/')
  })

  it('leaves app routes alone', () => {
    expect(run({ hash: '#/admin' })).toMatchObject({ changed: false })
  })
})

describe('Supabase URL handling', () => {
  it.each([
    ['https://ref.supabase.co', 'https://ref.supabase.co'],
    ['https://ref.supabase.co/', 'https://ref.supabase.co'],
    ['  https://ref.supabase.co/rest/v1/  ', 'https://ref.supabase.co'],
    ['https://ref.supabase.co/auth/v1', 'https://ref.supabase.co'],
    ['https://api.example.com/supabase/', 'https://api.example.com/supabase'],
    ['http://localhost:54321', 'http://localhost:54321'],
  ])('normalizes %s', (input, expected) => {
    expect(normalizeSupabaseUrl(input)).toBe(expected)
  })

  it.each(['', '   ', 'ref.supabase.co', 'ftp://ref.supabase.co', 'not a url'])('rejects %j', (input) => {
    expect(normalizeSupabaseUrl(input)).toBeNull()
  })

  it('recognizes missing-table and missing-function errors, not ordinary failures', () => {
    expect(isDatabaseSetupError({ code: 'PGRST205', message: 'x' })).toBe(true)
    expect(isDatabaseSetupError({ code: '42P01', message: 'x' })).toBe(true)
    expect(isDatabaseSetupError({ code: '42883', message: 'function create_organization does not exist' })).toBe(true)
    expect(isDatabaseSetupError({ code: '', message: 'Could not find the table in the schema cache' })).toBe(true)
    expect(isDatabaseSetupError({ code: '42501', message: 'permission denied' })).toBe(false)
    expect(isDatabaseSetupError(null)).toBe(false)
  })
})

describe('login gate', () => {
  const gate = (status: string, hasSession: boolean | undefined, trial = false, previewMode = false) =>
    needsAuthGate({ previewMode, workspace: { status: status as 'ready', hasSession }, trial })

  it('never shows the gate in preview or once the workspace is ready', () => {
    expect(gate('signed_out', false, false, true)).toBe(false)
    expect(gate('ready', true)).toBe(false)
  })

  it('shows it for every unfinished state', () => {
    for (const status of ['loading', 'signed_out', 'no_org', 'error']) expect(gate(status, status !== 'signed_out')).toBe(true)
  })

  it('lets a signed-in owner continue with a trial, but never someone without a session', () => {
    expect(gate('error', true, true)).toBe(false)
    expect(gate('no_org', true, true)).toBe(false)
    expect(gate('signed_out', false, true)).toBe(true)
    expect(gate('error', undefined, true)).toBe(true)
  })
})
