import { useState, type FormEvent } from 'react'
import { isDatabaseSetupError, SETUP_NOT_READY_MESSAGE, type P2Workspace } from '../../lib/p2/live'
import { BrandMark } from './BrandMark'

/**
 * Shown until the workspace is ready. A signed-in owner never sees the login form again: if the
 * workspace cannot be loaded they get a clear Arabic state with retry, trial, and sign-out.
 */
export function AuthGate({ workspace, onTrial }: { workspace: P2Workspace; onTrial?: () => void }) {
  const [email, setEmail] = useState('')
  const [name, setName] = useState('')
  const [notice, setNotice] = useState('')
  const [canTrial, setCanTrial] = useState(false)
  const [busy, setBusy] = useState(false)
  const signedIn = workspace.hasSession === true

  const signInWithGoogle = async () => {
    if (!workspace.client) return
    setBusy(true)
    setNotice('')
    const { error } = await workspace.client.auth.signInWithOAuth({
      provider: 'google',
      options: { redirectTo: window.location.origin },
    })
    // On success the browser is redirected to Google, so only failures return here.
    if (error) {
      setNotice('معرفتش أفتح تسجيل الدخول بجوجل. جرّب تاني أو استخدم الإيميل.')
      setBusy(false)
    }
  }

  const sendLink = async (event: FormEvent) => {
    event.preventDefault()
    if (!workspace.client || !email.trim()) return
    setBusy(true)
    setNotice('')
    const { error } = await workspace.client.auth.signInWithOtp({
      email: email.trim(),
      options: { emailRedirectTo: window.location.origin },
    })
    setNotice(error ? 'معرفتش أبعت الرابط. اتأكد من الإيميل وجرّب تاني.' : 'بعتلك رابط الدخول على إيميلك ✉️')
    setBusy(false)
  }

  const createBusiness = async (event: FormEvent) => {
    event.preventDefault()
    if (!workspace.client || !name.trim()) return
    setBusy(true)
    setNotice('')
    const slug = `biz-${Math.random().toString(36).slice(2, 10)}`
    const { error } = await workspace.client.rpc('create_organization', { p_name: name.trim(), p_slug: slug })
    if (error) {
      const setup = isDatabaseSetupError(error)
      setNotice(setup ? SETUP_NOT_READY_MESSAGE : 'معرفتش أجهّز مساحة شغلك. جرّب تاني بعد لحظة.')
      setCanTrial(setup)
      setBusy(false)
      return
    }
    window.location.reload()
  }

  const signOut = async () => {
    setBusy(true)
    try {
      await workspace.client?.auth.signOut()
    } finally {
      setBusy(false)
    }
  }

  const signedInBar = signedIn
    ? (
      <p className="sw-signed-in" role="status">
        تم تسجيل دخولك{workspace.userEmail ? <> بـ <bdi dir="ltr">{workspace.userEmail}</bdi></> : null} ✅{' '}
        <button type="button" className="sw-link" disabled={busy} onClick={() => void signOut()}>تسجيل الخروج</button>
      </p>
    )
    : null

  return (
    <main className="sw-auth">
      <BrandMark size="lg" />
      {workspace.status === 'loading' && (
        <p className="sw-loading" role="status">
          <span className="sw-spinner" aria-hidden="true" />
          بنكمّل تسجيل دخولك…
        </p>
      )}
      {workspace.status === 'signed_out' && (
        <form onSubmit={(event) => void sendLink(event)}>
          <h1>أهلاً بيك 👋</h1>
          {workspace.authNotice && (
            <div className="sw-error" role="alert">
              <strong>{workspace.authNotice.message}</strong>
              {workspace.authNotice.details && <small dir="ltr">{workspace.authNotice.details}</small>}
            </div>
          )}
          <button type="button" className="sw-google" disabled={busy} onClick={() => void signInWithGoogle()}>
            <svg viewBox="0 0 48 48" aria-hidden="true" width="18" height="18">
              <path fill="#EA4335" d="M24 9.5c3.5 0 6.6 1.2 9.1 3.6l6.8-6.8C35.8 2.4 30.3 0 24 0 14.6 0 6.5 5.4 2.6 13.2l7.9 6.1C12.4 13.6 17.7 9.5 24 9.5z" />
              <path fill="#4285F4" d="M46.5 24.5c0-1.6-.1-3.1-.4-4.5H24v9h12.7c-.6 3-2.3 5.5-4.8 7.2l7.6 5.9c4.4-4.1 7-10.1 7-17.6z" />
              <path fill="#FBBC05" d="M10.5 28.7a14.5 14.5 0 0 1 0-9.4l-7.9-6.1a24 24 0 0 0 0 21.6l7.9-6.1z" />
              <path fill="#34A853" d="M24 48c6.5 0 11.9-2.1 15.9-5.8l-7.6-5.9c-2.1 1.4-4.9 2.3-8.3 2.3-6.3 0-11.6-4.1-13.5-9.8l-7.9 6.1C6.5 42.6 14.6 48 24 48z" />
            </svg>
            المتابعة باستخدام Google
          </button>
          <div className="sw-or" role="separator"><span>أو</span></div>
          <p>اكتب إيميلك وهنبعتلك رابط دخول سريع.</p>
          <input type="email" dir="ltr" required value={email} onChange={(event) => setEmail(event.target.value)} placeholder="name@example.com" aria-label="الإيميل" />
          <button type="submit" className="primary" disabled={busy || !email.trim()}>ابعتلي الرابط</button>
        </form>
      )}
      {workspace.status === 'no_org' && (
        <form onSubmit={(event) => void createBusiness(event)}>
          {signedInBar}
          <h1>خلّينا نبدأ 🚀</h1>
          <p>إيه اسم نشاطك؟</p>
          <input required value={name} onChange={(event) => setName(event.target.value)} placeholder="اسم النشاط" aria-label="اسم النشاط" maxLength={80} />
          <button type="submit" className="primary" disabled={busy || !name.trim()}>ابدأ</button>
          {canTrial && onTrial && (
            <button type="button" className="sw-secondary" onClick={onTrial}>كمّل بنسخة تجريبية</button>
          )}
        </form>
      )}
      {workspace.status === 'error' && (
        <div className="sw-fallback">
          {signedInBar}
          <p role="alert">{workspace.error ?? 'في مشكلة في الاتصال دلوقتي. جرّب تحدّث الصفحة بعد لحظة.'}</p>
          {signedIn && (
            <div className="sw-fallback-actions">
              <button type="button" className="primary" onClick={() => window.location.reload()}>حاول تاني</button>
              {onTrial && <button type="button" className="sw-secondary" onClick={onTrial}>كمّل بنسخة تجريبية</button>}
            </div>
          )}
        </div>
      )}
      {notice && <p className="sw-notice" role="status">{notice}</p>}
    </main>
  )
}
