import { useEffect, useMemo, useState, type FormEvent } from 'react'
import { Clipboard, Code2, ExternalLink, Plus, RefreshCw, ShieldCheck, X } from 'lucide-react'
import { z } from 'zod'
import { callP2Api } from '../../lib/p2/live'
import { executeAirtableOperation, type AirtableSnapshot, type AirtableStoreContext } from '../../lib/airtable/store'
import { Dialog } from '../ui'

const tokenSchema = z.object({
  id: z.string().uuid(),
  name: z.string(),
  token_prefix: z.string(),
  scopes: z.array(z.string()),
  expires_at: z.string().nullable(),
  revoked_at: z.string().nullable(),
  last_used_at: z.string().nullable(),
  created_at: z.string(),
})
const webhookSchema = z.object({
  id: z.string().uuid(),
  table_id: z.string().uuid().nullable(),
  name: z.string(),
  target_url: z.string(),
  events: z.array(z.string()),
  is_active: z.boolean(),
})
const deliverySchema = z.object({
  id: z.string().uuid(),
  event_type: z.string(),
  status_code: z.number().nullable(),
  attempt: z.number(),
  status: z.enum(['pending','delivered','failed']),
  error: z.string().nullable(),
  created_at: z.string(),
})

type Props = {
  baseId: string
  snapshot: AirtableSnapshot | null
  storeContext: AirtableStoreContext
  onClose: () => void
}

function rowText(row: Record<string, unknown>, key: string): string {
  return typeof row[key] === 'string' ? row[key] as string : ''
}

async function rpc(context: AirtableStoreContext, operation: string, args: Record<string, unknown>): Promise<unknown> {
  if (!context.accessToken || !context.organizationId) throw new Error('AIRTABLE_SESSION_REQUIRED')
  const result = await callP2Api<{ result: unknown }>('/api/airtable/rpc', context.accessToken, {
    organizationId: context.organizationId,
    operation,
    args,
  })
  return result.result
}

async function loadApiDocsData(
  context: AirtableStoreContext,
  baseId: string,
): Promise<{ tokens: z.infer<typeof tokenSchema>[]; webhooks: z.infer<typeof webhookSchema>[] }> {
  const [tokenResult, webhookResult] = await Promise.all([
    rpc(context, 'list_at_api_tokens', { p_base_id: baseId }),
    rpc(context, 'list_at_webhooks', { p_base_id: baseId }),
  ])
  return {
    tokens: tokenSchema.array().parse(tokenResult),
    webhooks: webhookSchema.array().parse(webhookResult),
  }
}

function newPersonalToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32))
  const binary = Array.from(bytes, (byte) => String.fromCharCode(byte)).join('')
  return `cs_pat_${btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')}`
}

async function sha256(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

export function ApiDocsDialog({ baseId, snapshot, storeContext, onClose }: Props) {
  const [tokens, setTokens] = useState<z.infer<typeof tokenSchema>[]>([])
  const [webhooks, setWebhooks] = useState<z.infer<typeof webhookSchema>[]>([])
  const [deliveries, setDeliveries] = useState<z.infer<typeof deliverySchema>[]>([])
  const [tokenName, setTokenName] = useState('')
  const [scopes, setScopes] = useState<Array<'read'|'write'>>(['read'])
  const [tokenOnce, setTokenOnce] = useState('')
  const [hookName, setHookName] = useState('')
  const [hookUrl, setHookUrl] = useState('')
  const [hookTableId, setHookTableId] = useState('')
  const [secretId, setSecretId] = useState('')
  const [hookEvents, setHookEvents] = useState<Array<'record_created'|'record_updated'|'record_deleted'|'form_submitted'>>(['record_created'])
  const [selectedWebhookId, setSelectedWebhookId] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  const tables = useMemo(() => snapshot?.tables.filter((table) => table.base_id === baseId) ?? [], [baseId, snapshot])
  const activeTableId = hookTableId || (typeof tables[0]?.id === 'string' ? tables[0].id : '')
  const fields = useMemo(() => snapshot?.fields.filter((field) => field.table_id === activeTableId) ?? [], [activeTableId, snapshot])
  const selectedWebhook = webhooks.find((hook) => hook.id === selectedWebhookId)

  const reload = async () => {
    try {
      const { tokens: nextTokens, webhooks: nextWebhooks } = await loadApiDocsData(storeContext, baseId)
      setTokens(nextTokens)
      setWebhooks(nextWebhooks)
      setError('')
    } catch {
      setError('تعذّر تحميل الرموز أو خطافات الويب. تحقّق من الدور وإعداد قاعدة البيانات.')
    }
  }

  useEffect(() => {
    let active = true
    void loadApiDocsData(storeContext, baseId).then(({ tokens: nextTokens, webhooks: nextWebhooks }) => {
      if (!active) return
      setTokens(nextTokens)
      setWebhooks(nextWebhooks)
      setError('')
    }).catch(() => {
      if (active) setError('تعذّر تحميل الرموز أو خطافات الويب. تحقّق من الدور وإعداد قاعدة البيانات.')
    })
    return () => { active = false }
  }, [baseId, storeContext])

  const createToken = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!tokenName.trim()) return
    setBusy(true)
    try {
      const rawToken = newPersonalToken()
      const tokenHash = await sha256(rawToken)
      await executeAirtableOperation(storeContext, 'create_at_api_token', {
        p_base_id: baseId,
        p_name: tokenName.trim(),
        p_prefix: rawToken.slice(0, 15),
        p_hash: tokenHash,
        p_scopes: scopes,
        p_expires_at: null,
      })
      setTokenOnce(rawToken)
      setTokenName('')
      await reload()
    } catch {
      setError('تعذّر إنشاء الرمز. لا يُحفظ الرمز الخام في قاعدة البيانات.')
    } finally {
      setBusy(false)
    }
  }

  const revokeToken = async (tokenId: string) => {
    setBusy(true)
    try {
      await executeAirtableOperation(storeContext, 'revoke_at_api_token', { p_token_id: tokenId })
      await reload()
    } catch {
      setError('تعذّر إلغاء الرمز.')
    } finally {
      setBusy(false)
    }
  }

  const createWebhook = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!hookName.trim() || !hookUrl.trim() || !secretId) return
    setBusy(true)
    try {
      const webhookId = await executeAirtableOperation(storeContext, 'create_at_webhook', {
        p_base_id: baseId,
        p_table_id: hookTableId || null,
        p_name: hookName.trim(),
        p_target_url: hookUrl.trim(),
        p_events: hookEvents,
        p_signing_secret_id: secretId.trim(),
      })
      setSelectedWebhookId(webhookId)
      setHookName('')
      setHookUrl('')
      await reload()
    } catch {
      setError('تعذّر إنشاء الخطاف. استخدم عنوان URL عاماً ومفتاح توقيع محفوظاً في الخزنة.')
    } finally {
      setBusy(false)
    }
  }

  const loadDeliveries = async (webhookId: string) => {
    setSelectedWebhookId(webhookId)
    try {
      setDeliveries(deliverySchema.array().parse(await rpc(storeContext, 'list_at_webhook_deliveries', {
        p_webhook_id: webhookId,
      })))
      setError('')
    } catch {
      setError('تعذّر تحميل سجل التسليم.')
    }
  }

  const setWebhookActive = async (hookId: string, isActive: boolean) => {
    setBusy(true)
    try {
      await executeAirtableOperation(storeContext, 'update_at_webhook_status', {
        p_webhook_id: hookId,
        p_is_active: isActive,
      })
      await reload()
    } catch {
      setError('تعذّر تحديث حالة الخطاف.')
    } finally {
      setBusy(false)
    }
  }

  const retryDelivery = async (deliveryId: string) => {
    if (!storeContext.accessToken) return
    setBusy(true)
    try {
      await callP2Api(`/api/airtable/webhook-deliveries/${deliveryId}/retry`, storeContext.accessToken, {
        organizationId: storeContext.organizationId,
      })
      if (selectedWebhookId) await loadDeliveries(selectedWebhookId)
    } catch {
      setError('تعذّرت إعادة المحاولة. راجع عنوان الوجهة وسجل التسليم.')
    } finally {
      setBusy(false)
    }
  }

  const baseUrl = import.meta.env.VITE_API_BASE_URL?.replace(/\/+$/, '') ?? ''
  const endpoint = `${baseUrl}/api/v1/bases/${baseId}/tables/${activeTableId}/records`
  const curl = `curl -H "Authorization: Bearer YOUR_TOKEN" "${endpoint}?limit=50&cursor=CURSOR"`
  const fetchSnippet = `const response = await fetch("${endpoint}", {
  headers: { Authorization: "Bearer YOUR_TOKEN" }
});
const page = await response.json();`

  return <Dialog
    open
    onOpenChange={(open) => { if (!open) onClose() }}
    title="API والمطوّرون"
    className="airtable-api-docs-dialog"
    showCloseButton={false}
  >
    <section className="airtable-api-docs">
      <header><div><Code2 size={18} /><div><h2>API والمطوّرون</h2><p>وثائق ديناميكية ورموز شخصية وخطافات ويب.</p></div></div>
        <button type="button" aria-label="إغلاق" onClick={onClose}><X size={16} /></button></header>
      <div className="airtable-api-docs-body">
        <section>
          <h3>واجهة REST</h3>
          <p><code>GET</code> و<code>POST</code> {endpoint}</p>
          <p><code>PATCH</code> و<code>DELETE</code> {endpoint}/:recordId</p>
          <p>يدعم GET المؤشر <code>cursor</code>، وعدد النتائج <code>limit</code> (حتى 100)، والتصفية بواسطة <code>filterFieldId</code> و<code>filterValue</code>، والترتيب بواسطة <code>sortFieldId</code> و<code>sortDirection</code>.</p>
          <label>الجدول<select value={hookTableId} onChange={(event) => setHookTableId(event.target.value)}>
            <option value="">الجدول الأول</option>{tables.map((table) => <option key={String(table.id)} value={String(table.id)}>{rowText(table, 'name')}</option>)}
          </select></label>
          <ul className="airtable-api-id-map">{fields.map((field) => <li key={String(field.id)}><strong>{rowText(field, 'name')}</strong><code>{rowText(field, 'id')}</code></li>)}</ul>
          <h4>curl</h4><pre dir="ltr"><code>{curl}</code></pre>
          <h4>fetch</h4><pre dir="ltr"><code>{fetchSnippet}</code></pre>
          <p>تتطلب الكتابة نطاق <code>write</code>. الحذف ينقل السجل إلى سلة المحذوفات.</p>
        </section>
        <section>
          <h3><ShieldCheck size={16} /> الرموز الشخصية</h3>
          <form className="airtable-api-create" onSubmit={(event) => void createToken(event)}>
            <input value={tokenName} onChange={(event) => setTokenName(event.target.value)} placeholder="اسم الرمز" aria-label="اسم الرمز" required />
            <label><input type="checkbox" checked={scopes.includes('read')} onChange={(event) => setScopes((current) =>
              event.target.checked ? current.includes('read') ? current : [...current,'read'] : current.filter((scope) => scope !== 'read'))} /> قراءة</label>
            <label><input type="checkbox" checked={scopes.includes('write')} onChange={(event) => setScopes((current) =>
              event.target.checked ? current.includes('write') ? current : [...current,'write'] : current.filter((scope) => scope !== 'write'))} /> كتابة</label>
            <button type="submit" disabled={busy || !tokenName.trim() || scopes.length === 0}><Plus size={14} /> إنشاء</button>
          </form>
          {tokenOnce && <div className="airtable-api-token-once" role="status">
            <strong>انسخ الرمز الآن؛ لن يظهر مرة أخرى.</strong>
            <input readOnly value={tokenOnce} aria-label="الرمز الشخصي، يظهر مرة واحدة" />
            <button type="button" onClick={() => void navigator.clipboard.writeText(tokenOnce)}><Clipboard size={14} /> نسخ</button>
          </div>}
          <ul className="airtable-api-token-list">{tokens.map((token) => <li key={token.id}>
            <div><strong>{token.name}</strong><code>{token.token_prefix}…</code><small>{token.scopes.join('، ')} · {token.revoked_at ? 'ملغى' : token.expires_at ? `ينتهي ${token.expires_at}` : 'بلا تاريخ انتهاء'}</small></div>
            {!token.revoked_at && <button type="button" disabled={busy} onClick={() => void revokeToken(token.id)}>إلغاء</button>}
          </li>)}</ul>
        </section>
        <section>
          <h3><ExternalLink size={16} /> خطافات الويب الصادرة</h3>
          <form className="airtable-api-create airtable-webhook-create" onSubmit={(event) => void createWebhook(event)}>
            <input value={hookName} onChange={(event) => setHookName(event.target.value)} placeholder="اسم الخطاف" aria-label="اسم الخطاف" required />
            <input value={hookUrl} onChange={(event) => setHookUrl(event.target.value)} type="url" placeholder="https://example.com/webhook" aria-label="عنوان الوجهة" required dir="ltr" />
            <select value={hookTableId} onChange={(event) => setHookTableId(event.target.value)} aria-label="جدول الخطاف">
              <option value="">كل الجداول</option>{tables.map((table) => <option key={String(table.id)} value={String(table.id)}>{rowText(table, 'name')}</option>)}
            </select>
            <input value={secretId} onChange={(event) => setSecretId(event.target.value)} placeholder="معرّف سر التوقيع من الخزنة" aria-label="معرّف سر التوقيع" required />
            {(['record_created','record_updated','record_deleted','form_submitted'] as const).map((eventName) =>
              <label key={eventName}><input type="checkbox" checked={hookEvents.includes(eventName)} onChange={(event) => setHookEvents((current) =>
                event.target.checked ? [...new Set([...current,eventName])] : current.filter((value) => value !== eventName))} />{eventName}</label>,
            )}
            <button type="submit" disabled={busy || !hookName.trim() || !hookUrl.trim() || !secretId || !hookEvents.length}><Plus size={14} /> إنشاء</button>
          </form>
          <ul className="airtable-api-token-list">{webhooks.map((hook) => <li key={hook.id}>
            <div><strong>{hook.name}</strong><code dir="ltr">{hook.target_url}</code><small>{hook.events.join('، ')}</small></div>
            <button type="button" disabled={busy} onClick={() => void setWebhookActive(hook.id, !hook.is_active)}>{hook.is_active ? 'إيقاف' : 'تفعيل'}</button>
            <button type="button" onClick={() => void loadDeliveries(hook.id)}>سجل التسليم</button>
          </li>)}</ul>
          {selectedWebhook && <div className="airtable-delivery-log">
            <h4>سجل {selectedWebhook.name} <button type="button" onClick={() => void loadDeliveries(selectedWebhook.id)} aria-label="تحديث سجل التسليم"><RefreshCw size={13} /></button></h4>
            {deliveries.map((delivery) => <article key={delivery.id}>
              <span>{delivery.event_type} · {delivery.status_code ?? '—'} · المحاولة {delivery.attempt}</span>
              <small>{delivery.error || delivery.status} · {delivery.created_at}</small>
              {delivery.status !== 'delivered' && <button type="button" disabled={busy} onClick={() => void retryDelivery(delivery.id)}>إعادة المحاولة</button>}
            </article>)}
            {!deliveries.length && <p className="airtable-empty-state">لا توجد محاولات تسليم بعد.</p>}
          </div>}
        </section>
      </div>
      {error && <p className="airtable-storage-error" role="alert">{error}</p>}
    </section>
  </Dialog>
}
