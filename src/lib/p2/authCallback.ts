export interface AuthUrlError {
  error: string | null
  code: string | null
  description: string | null
}

export interface AuthCallbackInfo {
  /** True while the URL still carries a sign-in result that Supabase has to exchange for a session. */
  pending: boolean
  kind: 'none' | 'tokens' | 'code' | 'error'
  error: AuthUrlError | null
}

export interface AuthNotice {
  message: string
  /** Raw provider text for support; shown small and never as the main message. */
  details?: string
}

interface LocationLike {
  search?: string
  hash?: string
}

interface HistoryLike {
  state?: unknown
  replaceState(state: unknown, unused: string, url: string): void
}

const NONE: AuthCallbackInfo = { pending: false, kind: 'none', error: null }

function hashParams(hash: string): URLSearchParams {
  // App routes look like `#/admin`; auth results look like `#access_token=...`.
  return new URLSearchParams(hash.replace(/^#\/?/, ''))
}

export function parseAuthCallback(location: LocationLike): AuthCallbackInfo {
  const query = new URLSearchParams(location.search ?? '')
  const fragment = hashParams(location.hash ?? '')
  const read = (key: string) => fragment.get(key) ?? query.get(key)
  const error = read('error')
  const code = read('error_code')
  const description = read('error_description')
  if (error || code || description) {
    return { pending: false, kind: 'error', error: { error, code, description } }
  }
  if (fragment.get('access_token')) return { pending: true, kind: 'tokens', error: null }
  if (query.get('code')) return { pending: true, kind: 'code', error: null }
  return NONE
}

const MESSAGES: Array<[RegExp, string]> = [
  // Specific codes first: Supabase often sends `error=access_denied` together with a precise `error_code`.
  [
    /bad_oauth_callback|bad_oauth_state|flow_state_not_found|flow_state_expired|code verifier|pkce/i,
    'محاولة الدخول انتهت أو اتفتحت من متصفح مختلف. ابدأ من جديد من نفس المتصفح.',
  ],
  [/provider_disabled|provider is not enabled|unsupported provider/i, 'الدخول بجوجل غير مفعّل حاليًا. استخدم الإيميل أو تواصل مع الدعم.'],
  [/redirect_uri_mismatch|redirect url|redirect_to/i, 'إعدادات الدخول بجوجل غير مكتملة (رابط العودة غير مسموح). تواصل مع الدعم.'],
  [/otp_expired|expired/i, 'رابط الدخول انتهت صلاحيته. اطلب رابطًا جديدًا.'],
  [/signup_disabled/i, 'إنشاء حسابات جديدة متوقف حاليًا.'],
  [/email_not_confirmed|provider_email_needs_verification/i, 'لازم تأكّد إيميلك الأول قبل الدخول.'],
  [/server_error|unexpected_failure|temporarily_unavailable/i, 'حصلت مشكلة مؤقتة عند جوجل أو عند الخادم. جرّب تاني بعد لحظة.'],
  [/access_denied|user_cancel/i, 'لغيت تسجيل الدخول قبل ما يكتمل. جرّب تاني.'],
]

const DEFAULT_MESSAGE = 'ما قدرناش نكمّل تسجيل الدخول. جرّب تاني.'

export function describeAuthError(input: {
  error?: string | null
  code?: string | null
  description?: string | null
  message?: string | null
}): AuthNotice {
  const haystack = [input.code, input.error, input.description, input.message].filter(Boolean).join(' ')
  const message = MESSAGES.find(([pattern]) => pattern.test(haystack))?.[1] ?? DEFAULT_MESSAGE
  const raw = (input.description ?? input.message ?? input.code ?? input.error ?? '').replace(/\+/g, ' ').trim()
  return raw ? { message, details: raw.slice(0, 160) } : { message }
}

export const UNPROCESSED_CALLBACK_NOTICE: AuthNotice = {
  message: 'ما قدرناش نكمّل تسجيل الدخول. افتح الرابط من نفس المتصفح اللي بدأت منه وجرّب تاني.',
}

const ERROR_KEYS = ['error', 'error_code', 'error_description']

/**
 * Removes only the parts of the URL that are no longer needed. Tokens and `?code=` are never
 * touched unless the caller says the exchange already failed (`afterFailure`), because Supabase
 * reads them when the client initializes.
 */
export function stripAuthParamsFromUrl(
  location: LocationLike & { pathname?: string },
  history: HistoryLike,
  options: { afterFailure?: boolean } = {},
): boolean {
  const query = new URLSearchParams(location.search ?? '')
  let changed = false
  for (const key of options.afterFailure ? [...ERROR_KEYS, 'code'] : ERROR_KEYS) {
    if (query.has(key)) {
      query.delete(key)
      changed = true
    }
  }
  let hash = location.hash ?? ''
  const fragment = hashParams(hash)
  const hasTokens = Boolean(fragment.get('access_token'))
  if ((ERROR_KEYS.some((key) => fragment.has(key)) && !hasTokens) || (options.afterFailure && hasTokens)) {
    hash = ''
    changed = true
  }
  if (!changed) return false
  const search = query.toString()
  history.replaceState(history.state ?? null, '', `${location.pathname ?? '/'}${search ? `?${search}` : ''}${hash}`)
  return true
}
