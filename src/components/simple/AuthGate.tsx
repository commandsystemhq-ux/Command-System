import { useState, type FormEvent } from 'react'
import type { P2Workspace } from '../../lib/p2/live'
import { BrandMark } from './BrandMark'

/** Shown only for real (non-preview) deployments until the owner is signed in and has a business. */
export function AuthGate({ workspace }: { workspace: P2Workspace }) {
  const [email, setEmail] = useState('')
  const [name, setName] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)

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
      setNotice('معرفتش أجهّز مساحة شغلك. جرّب تاني بعد لحظة.')
      setBusy(false)
      return
    }
    window.location.reload()
  }

  return (
    <main className="sw-auth">
      <BrandMark size="lg" />
      {workspace.status === 'loading' && <p role="status">لحظة واحدة…</p>}
      {workspace.status === 'error' && <p role="alert">في مشكلة في الاتصال دلوقتي. جرّب تحدّث الصفحة بعد لحظة.</p>}
      {workspace.status === 'signed_out' && (
        <form onSubmit={(event) => void sendLink(event)}>
          <h1>أهلاً بيك 👋</h1>
          <p>اكتب إيميلك وهنبعتلك رابط دخول سريع.</p>
          <input type="email" dir="ltr" required value={email} onChange={(event) => setEmail(event.target.value)} placeholder="name@example.com" aria-label="الإيميل" />
          <button type="submit" className="primary" disabled={busy || !email.trim()}>ابعتلي الرابط</button>
        </form>
      )}
      {workspace.status === 'no_org' && (
        <form onSubmit={(event) => void createBusiness(event)}>
          <h1>خلّينا نبدأ 🚀</h1>
          <p>إيه اسم نشاطك؟</p>
          <input required value={name} onChange={(event) => setName(event.target.value)} placeholder="اسم النشاط" aria-label="اسم النشاط" maxLength={80} />
          <button type="submit" className="primary" disabled={busy || !name.trim()}>ابدأ</button>
        </form>
      )}
      {notice && <p className="sw-notice" role="status">{notice}</p>}
    </main>
  )
}
