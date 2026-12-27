import { useEffect, useMemo, useState, type FormEvent } from 'react'
import { z } from 'zod'
import { generateExecutiveBrief } from '../lib/analytics/executiveBrief'
import { aggregateRoiMetrics, type DailyRoiMetric } from '../lib/analytics/roiTracker'
import { extractKnowledge, KnowledgeSourceTypeSchema, type KnowledgeExtraction, type KnowledgeSourceType } from '../lib/brain/knowledgeIngestor'
import {
  computeBlueprintDiff,
  createStagingBranch,
  createVersionSnapshot,
  deployStagingToLive,
  rollbackToVersion,
  validateStagingForDeploy,
  type BlueprintVersionSnapshot,
} from '../lib/brain/timeMachine'
import { SystemBlueprintSchema, type SystemBlueprint } from '../lib/brain/systemBlueprint'
import { callP2Api, type P2Workspace } from '../lib/p2/live'
import type { DailyRoiMetric as RoiMetric } from '../lib/analytics/roiTracker'
import { SUBSCRIPTION_PLANS } from '../lib/billing/plans'
import './P3Views.css'

const gapSchema = z.object({
  id: z.string().uuid(),
  customer_question: z.string(),
  occurrences: z.number(),
  status: z.enum(['open', 'answered', 'dismissed']),
})

const memorySchema = z.object({
  id: z.string().uuid(),
  entry_type: z.string(),
  question_pattern: z.string(),
  approved_answer: z.string(),
  dialect: z.string().nullable(),
  confidence: z.coerce.number(),
  usage_count: z.number(),
})

const versionRowSchema = z.object({
  id: z.string().uuid(),
  organization_id: z.string().uuid(),
  blueprint_id: z.string().uuid(),
  branch: z.enum(['production', 'staging']),
  version_number: z.number(),
  parent_version_id: z.string().uuid().nullable(),
  snapshot_json: z.unknown(),
  diff_summary: z.unknown(),
  created_by: z.string().uuid(),
  deployed_at: z.string().nullable(),
  is_active: z.boolean(),
  created_at: z.string(),
})

const briefConfigSchema = z.object({
  organization_id: z.string().uuid(),
  owner_phone: z.string(),
  schedule_time_utc: z.string(),
  format: z.enum(['text', 'voice']),
  dialect: z.string().nullable(),
  is_active: z.boolean(),
})

const metricRowSchema = z.object({
  metric_date: z.string(),
  hours_saved: z.coerce.number(),
  carts_recovered: z.coerce.number(),
  appointments_booked: z.coerce.number(),
  deals_won: z.coerce.number(),
  estimated_revenue_usd: z.coerce.number(),
})

const PREVIEW_GAPS: Array<z.infer<typeof gapSchema>> = [{
  id: 'preview-gap-1',
  customer_question: 'هل يمكن استبدال المنتج بعد فتح العبوة؟',
  occurrences: 3,
  status: 'open',
}]
const PREVIEW_MEMORIES: Array<z.infer<typeof memorySchema>> = [{
  id: 'preview-memory-1',
  entry_type: 'winning_reply',
  question_pattern: 'السعر والتوصيل',
  approved_answer: 'التوصيل متاح، ويسعدنا مساعدتك في اختيار المنتج المناسب.',
  dialect: 'saudi_najdi',
  confidence: 0.94,
  usage_count: 12,
}]

async function loadAllRoiMetrics(
  client: NonNullable<P2Workspace['client']>,
  organizationId: string,
): Promise<RoiMetric[]> {
  const rows: RoiMetric[] = []
  for (let page = 0; ; page += 1) {
    const { data, error } = await client.from('roi_metrics_daily')
      .select('metric_date, hours_saved, carts_recovered, appointments_booked, deals_won, estimated_revenue_usd')
      .eq('organization_id', organizationId)
      .order('metric_date', { ascending: false })
      .range(page * 1_000, page * 1_000 + 999)
    if (error) throw new Error('ROI_METRICS_LOAD_FAILED')
    const batch = metricRowSchema.array().parse(data)
    rows.push(...batch.map((row) => ({
      metricDate: row.metric_date,
      hoursSaved: row.hours_saved,
      cartsRecovered: row.carts_recovered,
      appointmentsBooked: row.appointments_booked,
      dealsWon: row.deals_won,
      estimatedRevenueUsd: row.estimated_revenue_usd,
    })))
    if (batch.length < 1_000) return rows
  }
}

function isUuid(value: string | null | undefined): value is string {
  return Boolean(value && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value))
}

function toVersionSnapshot(row: z.infer<typeof versionRowSchema>): BlueprintVersionSnapshot {
  return {
    id: row.id,
    organizationId: row.organization_id,
    blueprintId: row.blueprint_id,
    branch: row.branch,
    versionNumber: row.version_number,
    parentVersionId: row.parent_version_id,
    snapshotJson: SystemBlueprintSchema.parse(row.snapshot_json),
    diffSummary: z.object({
      added: z.array(z.object({ section: z.string(), path: z.string(), summaryAr: z.string(), summaryEn: z.string() }).passthrough()).default([]),
      removed: z.array(z.object({ section: z.string(), path: z.string(), summaryAr: z.string(), summaryEn: z.string() }).passthrough()).default([]),
      changed: z.array(z.object({ section: z.string(), path: z.string(), summaryAr: z.string(), summaryEn: z.string() }).passthrough()).default([]),
    }).parse(row.diff_summary),
    createdBy: row.created_by,
    deployedAt: row.deployed_at,
    isActive: row.is_active,
    createdAt: row.created_at,
  }
}

export function KnowledgeCard({ workspace }: { workspace: P2Workspace }) {
  const [sourceType, setSourceType] = useState<KnowledgeSourceType>('pdf')
  const [url, setUrl] = useState('')
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const [extraction, setExtraction] = useState<KnowledgeExtraction | null>(null)

  const saveExtractedFile = async (file: File, content: string | Uint8Array, mimeType: string) => {
    const result = await extractKnowledge({ sourceType, content, mimeType })
    if (workspace.status === 'ready' && workspace.client && workspace.organizationId) {
      const { data: sourceId, error: registerError } = await workspace.client.rpc('register_knowledge_source', {
        p_org_id: workspace.organizationId,
        p_source_type: sourceType,
        p_title: file.name,
        p_file_meta: { name: file.name, size: file.size, mime_type: mimeType },
      })
      if (registerError || typeof sourceId !== 'string') throw new Error('KNOWLEDGE_SOURCE_REGISTER_FAILED')
      const { error: completeError } = await workspace.client.rpc('complete_knowledge_source', {
        p_org_id: workspace.organizationId,
        p_source_id: sourceId,
        p_status: 'ready',
        p_items: result.items,
        p_summary: result.summary,
      })
      if (completeError) throw new Error('KNOWLEDGE_SOURCE_COMPLETE_FAILED')
    }
    setExtraction(result)
    setNotice(workspace.status === 'ready'
      ? 'تم التحليل والحفظ عبر عمليات RPC المدققة.'
      : 'معاينة محلية فقط؛ لم تُحفظ البيانات في قاعدة البيانات.')
  }

  const onFile = async (file: File | undefined) => {
    if (!file) return
    setBusy(true)
    setNotice('')
    try {
      const content = sourceType === 'pdf'
        ? new Uint8Array(await file.arrayBuffer())
        : await file.text()
      const fallbackMimeType = sourceType === 'pdf'
        ? 'application/pdf'
        : sourceType === 'price_sheet' ? 'text/csv' : 'text/plain'
      await saveExtractedFile(file, content, file.type || fallbackMimeType)
    } catch (error) {
      setNotice(error instanceof Error ? `تعذر تحليل الملف: ${error.message}` : 'تعذر تحليل الملف.')
    } finally {
      setBusy(false)
    }
  }

  const ingestUrl = async (event: FormEvent) => {
    event.preventDefault()
    setBusy(true)
    setNotice('')
    try {
      if (workspace.status !== 'ready' || !workspace.organizationId || !workspace.accessToken) {
        setNotice('معاينة فقط: يتطلب جلب الموقع اتصالًا ومصادقة؛ لم يتم إرسال أي طلب شبكة.')
        return
      }
      const result = await callP2Api<KnowledgeExtraction & { sourceId: string }>(
        '/api/onboarding/ingest-url',
        workspace.accessToken,
        { organizationId: workspace.organizationId, url, sourceType: url.includes('instagram.com') ? 'instagram_url' : 'website_url' },
      )
      setExtraction(result)
      setNotice('تم جلب الصفحة العامة وتحليلها وحفظها عبر الخادم.')
      setUrl('')
    } catch (error) {
      setNotice(error instanceof Error ? `تعذر استيراد الرابط: ${error.message}` : 'تعذر استيراد الرابط.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="card p3-knowledge-card">
      <div className="p3-heading"><div><span className="eyebrow">KNOWLEDGE INGESTION</span><h2>مصادر معرفة النشاط</h2></div>
        <span className="p3-local-tag">{workspace.status === 'ready' ? 'اتصال موثّق' : 'معاينة محلية'}</span>
      </div>
      <div className="p3-ingest-controls">
        <label>نوع الملف
          <select value={sourceType} onChange={(event) => setSourceType(KnowledgeSourceTypeSchema.parse(event.target.value))}>
            <option value="pdf">PDF</option><option value="menu">قائمة طعام</option>
            <option value="catalog">كتالوج منتجات</option><option value="price_sheet">CSV / قائمة أسعار</option>
          </select>
        </label>
        <label className="p3-file-picker">اختر ملفًا
          <input type="file" accept={sourceType === 'pdf' ? '.pdf,application/pdf' : '.txt,.csv,text/plain,text/csv'} disabled={busy} onChange={(event) => void onFile(event.target.files?.[0])} />
        </label>
      </div>
      <form className="p3-url-form" onSubmit={(event) => void ingestUrl(event)}>
        <label>موقع إلكتروني أو ملف Instagram عام
          <input type="url" required maxLength={2_000} value={url} onChange={(event) => setUrl(event.target.value)} placeholder="https://example.com" />
        </label>
        <button className="secondary-button" disabled={busy || !url.trim()}>{busy ? 'جارٍ التحليل…' : 'استيراد رابط آمن'}</button>
      </form>
      {notice && <p className="p3-notice" role="status">{notice}</p>}
      {extraction && <div className="p3-extraction-preview">
        <strong>{extraction.items.length} عنصرًا · {Object.keys(extraction.facts).length} حقائق</strong>
        {extraction.items.slice(0, 5).map((item, index) => <span key={`${item.name}-${index}`}>{item.name} · {item.price ?? '—'}</span>)}
        <small>{extraction.summary.slice(0, 220)}</small>
      </div>}
    </section>
  )
}

export function MemoryLearningView({ workspace }: { workspace: P2Workspace }) {
  const [gaps, setGaps] = useState<Array<z.infer<typeof gapSchema>>>(() =>
    workspace.status === 'demo' ? PREVIEW_GAPS : [])
  const [memories, setMemories] = useState<Array<z.infer<typeof memorySchema>>>(() =>
    workspace.status === 'demo' ? PREVIEW_MEMORIES : [])
  const [answers, setAnswers] = useState<Record<string, string>>({})
  const [notice, setNotice] = useState('')
  const [loadedOrgId, setLoadedOrgId] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const loading = workspace.status === 'ready' && loadedOrgId !== workspace.organizationId

  useEffect(() => {
    if (workspace.status !== 'ready' || !workspace.client || !workspace.organizationId) return
    let active = true
    const orgId = workspace.organizationId
    void Promise.all([
      workspace.client.from('knowledge_gaps').select('id, customer_question, occurrences, status')
        .eq('organization_id', workspace.organizationId).eq('status', 'open').order('occurrences', { ascending: false }),
      workspace.client.from('memory_entries').select('id, entry_type, question_pattern, approved_answer, dialect, confidence, usage_count')
        .eq('organization_id', workspace.organizationId).eq('is_active', true).order('usage_count', { ascending: false }),
    ]).then(([gapResult, memoryResult]) => {
      if (!active) return
      if (gapResult.error || memoryResult.error) throw new Error('MEMORY_DATA_LOAD_FAILED')
      setGaps(gapSchema.array().parse(gapResult.data))
      setMemories(memorySchema.array().parse(memoryResult.data))
      setNotice('')
    }).catch((error: unknown) => {
      if (active) setNotice(error instanceof Error ? error.message : 'تعذر تحميل بيانات الذاكرة.')
    }).finally(() => { if (active) setLoadedOrgId(orgId) })
    return () => { active = false }
  }, [workspace.status, workspace.client, workspace.organizationId])

  const answerGap = async (gapId: string) => {
    const answer = answers[gapId]?.trim()
    if (!answer) return
    if (workspace.status !== 'ready' || !workspace.client || !workspace.organizationId || !isUuid(gapId)) {
      setGaps((current) => current.filter((gap) => gap.id !== gapId))
      setNotice('تم تحديث نموذج المعاينة فقط؛ لا توجد كتابة على قاعدة البيانات.')
      return
    }
    setSaving(true)
    setNotice('')
    try {
      const { error } = await workspace.client.rpc('answer_knowledge_gap_and_promote_memory', {
        p_org_id: workspace.organizationId,
        p_gap_id: gapId,
        p_answer: answer,
        p_entry_type: 'owner_faq',
      })
      if (error) throw new Error('KNOWLEDGE_GAP_PROMOTION_FAILED')
      setGaps((current) => current.filter((gap) => gap.id !== gapId))
      setAnswers((current) => ({ ...current, [gapId]: '' }))
      setNotice('أُجيب السؤال ورُقّيت الإجابة إلى ذاكرة معتمدة بعملية ذرية.')
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'تعذر ترقية الإجابة.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="p3-page-grid">
      <section className="card p3-list-card">
        <div className="p3-heading"><div><span className="eyebrow">OPEN KNOWLEDGE GAPS</span><h2>فجوات المعرفة المفتوحة</h2></div><b>{gaps.length}</b></div>
        {loading && <p className="p3-muted">جارٍ تحميل السجلات…</p>}
        {gaps.map((gap) => <article className="p3-gap" key={gap.id}>
          <div><strong>{gap.customer_question}</strong><span>تكرر {gap.occurrences} مرات</span></div>
          <textarea maxLength={4_000} rows={3} value={answers[gap.id] ?? ''} onChange={(event) => setAnswers((current) => ({ ...current, [gap.id]: event.target.value }))} placeholder="اكتب إجابة معتمدة للفريق…" />
          <button className="primary" disabled={loading || saving || !answers[gap.id]?.trim()} onClick={() => void answerGap(gap.id)}>اعتماد الإجابة وحفظها</button>
        </article>)}
        {!gaps.length && !loading && <p className="p3-muted">لا توجد فجوات مفتوحة الآن.</p>}
      </section>
      <section className="card p3-list-card">
        <div className="p3-heading"><div><span className="eyebrow">APPROVED LEARNED REPLIES</span><h2>الردود الرابحة المتعلمة</h2></div><b>{memories.length}</b></div>
        {memories.map((entry) => <article className="p3-memory" key={entry.id}>
          <header><strong>{entry.question_pattern}</strong><span>{entry.dialect ?? 'غير محدد'}</span></header>
          <p>{entry.approved_answer}</p>
          <footer><span>الثقة {Math.round(entry.confidence * 100)}%</span><span>الاستخدام {entry.usage_count}</span></footer>
        </article>)}
      </section>
      {notice && <p className="p3-notice p3-full" role="status">{notice}</p>}
    </div>
  )
}

export function TimeMachineView({
  blueprint,
  readiness,
  workspace,
}: {
  blueprint: SystemBlueprint
  readiness: number
  workspace: P2Workspace
}) {
  const [versions, setVersions] = useState<BlueprintVersionSnapshot[]>([])
  const [blueprintId, setBlueprintId] = useState('')
  const [selectedId, setSelectedId] = useState('')
  const [override, setOverride] = useState(false)
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const liveReady = workspace.status === 'ready' && Boolean(workspace.client && workspace.organizationId)
  const selected = versions.find((version) => version.id === selectedId)
  const activeProduction = versions.find((version) => version.branch === 'production' && version.isActive)

  const refresh = async (orgId: string, client: NonNullable<P2Workspace['client']>) => {
    const { data, error } = await client.from('system_blueprints').select('id')
      .eq('organization_id', orgId).order('version', { ascending: false }).limit(1).maybeSingle()
    if (error) throw new Error('BLUEPRINT_LOAD_FAILED')
    if (!data?.id || !isUuid(data.id)) return { blueprintId: '', versions: [] }
    const { data: rows, error: versionsError } = await client.from('blueprint_versions')
      .select('id, organization_id, blueprint_id, branch, version_number, parent_version_id, snapshot_json, diff_summary, created_by, deployed_at, is_active, created_at')
      .eq('organization_id', orgId).eq('blueprint_id', data.id).order('version_number', { ascending: false })
    if (versionsError) throw new Error('BLUEPRINT_VERSIONS_LOAD_FAILED')
    return { blueprintId: data.id, versions: versionRowSchema.array().parse(rows).map(toVersionSnapshot) }
  }

  const applyRefresh = async (orgId: string, client: NonNullable<P2Workspace['client']>) => {
    const result = await refresh(orgId, client)
    setBlueprintId(result.blueprintId)
    setVersions(result.versions)
  }

  useEffect(() => {
    if (!liveReady || !workspace.client || !workspace.organizationId) return
    let active = true
    void refresh(workspace.organizationId, workspace.client).then((result) => {
      if (!active) return
      setBlueprintId(result.blueprintId)
      setVersions(result.versions)
    }).catch((error: unknown) => {
      if (active) setNotice(error instanceof Error ? error.message : 'تعذر تحميل الإصدارات.')
    })
    return () => { active = false }
  }, [liveReady, workspace.client, workspace.organizationId])

  const run = async (action: () => Promise<void>) => {
    setBusy(true)
    setNotice('')
    try {
      await action()
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'تعذر تنفيذ إجراء آلة الزمن.')
    } finally {
      setBusy(false)
    }
  }

  const createProductionBaseline = () => run(async () => {
    if (liveReady && workspace.client && workspace.organizationId) {
      const { data: id, error } = await workspace.client.rpc('save_system_blueprint', {
        p_org_id: workspace.organizationId,
        p_blueprint: blueprint,
      })
      if (error || typeof id !== 'string') throw new Error('BLUEPRINT_SAVE_FAILED')
      const { data: versionId, error: versionError } = await workspace.client.rpc('create_blueprint_snapshot', {
        p_org_id: workspace.organizationId,
        p_blueprint_id: id,
        p_branch: 'production',
        p_snapshot: blueprint,
        p_diff: { added: [], removed: [], changed: [] },
      })
      if (versionError || typeof versionId !== 'string') throw new Error('BLUEPRINT_SNAPSHOT_FAILED')
      await applyRefresh(workspace.organizationId, workspace.client)
      setNotice('تم إنشاء نقطة إنتاج محفوظة.')
      return
    }
    const localOrg = 'preview-org'
    const localUser = 'preview-owner'
    const snapshot = createVersionSnapshot({
      versions,
      organizationId: localOrg,
      blueprintId: 'preview-blueprint',
      branch: 'production',
      snapshot: blueprint,
      createdBy: localUser,
      now: new Date(),
    })
    snapshot.isActive = true
    snapshot.deployedAt = snapshot.createdAt
    setVersions((current) => [...current.map((version) => ({ ...version, isActive: false })), snapshot])
    setNotice('نقطة الإنتاج محفوظة في المعاينة المحلية فقط.')
  })

  const createStaging = () => run(async () => {
    if (liveReady && workspace.client && workspace.organizationId && isUuid(blueprintId)) {
      const { error } = await workspace.client.rpc('create_staging_branch', {
        p_org_id: workspace.organizationId,
        p_blueprint_id: blueprintId,
      })
      if (error) throw new Error('STAGING_BRANCH_CREATE_FAILED')
      await applyRefresh(workspace.organizationId, workspace.client)
      return
    }
    const staging = createStagingBranch(versions, 'preview-blueprint', 'preview-owner')
    setVersions((current) => [...current, staging])
    setSelectedId(staging.id)
    setNotice('أُنشئ فرع staging محليًا من الإنتاج الحالي.')
  })

  const saveStaging = () => run(async () => {
    if (!selected || selected.branch !== 'staging') throw new Error('SELECT_STAGING_VERSION')
    const diff = computeBlueprintDiff(selected.snapshotJson, blueprint)
    if (liveReady && workspace.client && workspace.organizationId && isUuid(blueprintId)) {
      const { error } = await workspace.client.rpc('create_blueprint_snapshot', {
        p_org_id: workspace.organizationId,
        p_blueprint_id: blueprintId,
        p_branch: 'staging',
        p_snapshot: blueprint,
        p_diff: diff,
        p_parent_version_id: selected.id,
      })
      if (error) throw new Error('STAGING_SNAPSHOT_CREATE_FAILED')
      await applyRefresh(workspace.organizationId, workspace.client)
      return
    }
    const version = createVersionSnapshot({
      versions,
      organizationId: selected.organizationId,
      blueprintId: selected.blueprintId,
      branch: 'staging',
      snapshot: blueprint,
      createdBy: 'preview-owner',
      parentVersionId: selected.id,
      fromSnapshot: selected.snapshotJson,
    })
    setVersions((current) => [...current, version])
    setSelectedId(version.id)
  })

  const deploy = () => run(async () => {
    if (!selected || selected.branch !== 'staging') throw new Error('SELECT_STAGING_VERSION')
    const validation = validateStagingForDeploy(selected.snapshotJson, readiness, 80, override)
    if (!validation.deployable) throw new Error(`DEPLOY_BLOCKED: ${validation.errors.join(' · ')}`)
    if (liveReady && workspace.client && workspace.organizationId) {
      const { error } = await workspace.client.rpc('deploy_staging_blueprint', {
        p_org_id: workspace.organizationId,
        p_version_id: selected.id,
        p_readiness_score: readiness,
        p_readiness_override: override,
      })
      if (error) throw new Error('STAGING_DEPLOY_FAILED')
      await applyRefresh(workspace.organizationId, workspace.client)
      setNotice('تم نشر النسخة بعد اجتياز بوابة الجاهزية.')
      return
    }
    const result = deployStagingToLive({
      versions,
      stagingVersionId: selected.id,
      readinessScore: readiness,
      threshold: 80,
      overrideReadiness: override,
      deployedBy: 'preview-owner',
    })
    setVersions(result.versions)
    setSelectedId(result.deployed.id)
    setNotice('تم نشر النسخة في سجل المعاينة المحلي فقط.')
  })

  const rollback = (version: BlueprintVersionSnapshot) => run(async () => {
    if (liveReady && workspace.client && workspace.organizationId) {
      const { error } = await workspace.client.rpc('rollback_blueprint_version', {
        p_org_id: workspace.organizationId,
        p_version_id: version.id,
      })
      if (error) throw new Error('BLUEPRINT_ROLLBACK_FAILED')
      await applyRefresh(workspace.organizationId, workspace.client)
      setNotice('تم إنشاء نسخة استعادة جديدة؛ بقي السجل السابق محفوظًا.')
      return
    }
    const result = rollbackToVersion({ versions, versionId: version.id, rolledBackBy: 'preview-owner' })
    setVersions(result.versions)
    setSelectedId(result.restored.id)
    setNotice('تمت الاستعادة في المعاينة المحلية مع الاحتفاظ بالتاريخ.')
  })

  const diff = useMemo(() => selected
    ? computeBlueprintDiff(activeProduction?.snapshotJson ?? {}, selected.snapshotJson)
    : null, [activeProduction, selected])

  return (
    <div className="p3-page-grid">
      <section className="card p3-list-card p3-time-toolbar">
        <div className="p3-heading"><div><span className="eyebrow">BLUEPRINT HISTORY</span><h2>آلة الزمن والفروع</h2></div>
          <span className="p3-local-tag">{liveReady ? 'تاريخ محفوظ' : 'معاينة محلية'}</span>
        </div>
        <p>الجاهزية الحالية: <strong>{readiness}/100</strong> · النشر يتطلب 80 على الأقل أو تجاوزًا صريحًا.</p>
        <div className="p3-actions">
          <button className="secondary-button" disabled={busy || Boolean(activeProduction)} onClick={() => void createProductionBaseline()}>حفظ أول نقطة إنتاج</button>
          <button className="secondary-button" disabled={busy || !activeProduction} onClick={() => void createStaging()}>إنشاء فرع staging</button>
          <button className="secondary-button" disabled={busy || selected?.branch !== 'staging'} onClick={() => void saveStaging()}>حفظ المخطط في staging</button>
          <button className="primary" disabled={busy || selected?.branch !== 'staging'} onClick={() => void deploy()}>نشر إلى الإنتاج</button>
        </div>
        <label className="p3-override"><input type="checkbox" checked={override} onChange={(event) => setOverride(event.target.checked)} /> أتجاوز عتبة الجاهزية صراحةً</label>
      </section>
      <section className="card p3-list-card">
        <div className="p3-heading"><div><span className="eyebrow">VERSION TIMELINE</span><h2>الإصدارات</h2></div></div>
        {versions.length === 0 && <p className="p3-muted">احفظ نقطة إنتاج أولًا لبدء سجل الإصدارات.</p>}
        {versions.map((version) => <article className={`p3-version ${version.id === selectedId ? 'selected' : ''}`} key={version.id}>
          <button onClick={() => setSelectedId(version.id)}>
            <strong>{version.branch === 'production' ? 'Production' : 'Staging'} · v{version.versionNumber}</strong>
            <span>{new Date(version.createdAt).toLocaleString('ar')} {version.isActive ? '· نشط' : ''}</span>
          </button>
          {version.branch === 'production' && <button className="text-button" disabled={busy || version.isActive} onClick={() => void rollback(version)}>استعادة هذه النسخة</button>}
        </article>)}
      </section>
      <section className="card p3-list-card">
        <div className="p3-heading"><div><span className="eyebrow">STRUCTURED DIFF</span><h2>عارض التغييرات</h2></div></div>
        {diff && [...diff.added, ...diff.removed, ...diff.changed].map((entry) => <div className="p3-diff-row" key={`${entry.path}-${entry.section}`}>
          <span>{entry.section}</span><strong>{entry.summaryAr}</strong><code>{entry.path}</code>
        </div>)}
        {selected?.branch === 'staging' && <div className="p3-diff-row">
          <span>البوابة</span><strong>{validateStagingForDeploy(selected.snapshotJson, readiness, 80, override).deployable ? 'جاهز للنشر' : 'النشر محجوب حتى اجتياز التحقق'}</strong>
        </div>}
      </section>
      {notice && <p className="p3-notice p3-full" role="status">{notice}</p>}
    </div>
  )
}

export function P3Overview({ workspace }: { workspace: P2Workspace }) {
  const [range, setRange] = useState<'today' | '7d' | '30d' | 'all'>('7d')
  const [metrics, setMetrics] = useState<DailyRoiMetric[]>(() => workspace.status === 'demo' ? [{
    metricDate: new Date().toISOString().slice(0, 10),
    hoursSaved: 18.5,
    cartsRecovered: 7,
    appointmentsBooked: 4,
    dealsWon: 3,
    estimatedRevenueUsd: 2_450,
  }] : [])
  const [ownerPhone, setOwnerPhone] = useState(() =>
    workspace.status === 'demo' ? '+966 55 000 0000' : '')
  const [scheduleTime, setScheduleTime] = useState('08:30')
  const [format, setFormat] = useState<'text' | 'voice'>('text')
  const [dialect, setDialect] = useState('msa')
  const [planPriceUsd, setPlanPriceUsd] = useState(199)
  const [planLabel, setPlanLabel] = useState('Starter')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const live = workspace.status === 'ready' && Boolean(workspace.client && workspace.organizationId)
  const [now] = useState(() => new Date())

  useEffect(() => {
    if (!live || !workspace.client || !workspace.organizationId) return
    let active = true
    void Promise.all([
      loadAllRoiMetrics(workspace.client, workspace.organizationId),
      workspace.client.from('executive_brief_configs').select('organization_id, owner_phone, schedule_time_utc, format, dialect, is_active')
        .eq('organization_id', workspace.organizationId).maybeSingle(),
      workspace.client.from('billing_subscriptions').select('plan_code')
        .eq('organization_id', workspace.organizationId).eq('status', 'active')
        .order('updated_at', { ascending: false }).limit(1).maybeSingle(),
    ]).then(([parsedMetrics, configResult, planResult]) => {
      if (!active) return
      if (configResult.error || planResult.error) throw new Error('ROI_OR_BRIEF_CONFIG_LOAD_FAILED')
      setMetrics(parsedMetrics)
      const currentPlan = SUBSCRIPTION_PLANS.find((plan) => plan.id === planResult.data?.plan_code)
      if (currentPlan) {
        setPlanPriceUsd(currentPlan.monthlyUsd)
        setPlanLabel(currentPlan.name)
      } else {
        setPlanPriceUsd(0)
        setPlanLabel('غير محدد')
      }
      if (configResult.data) {
        const config = briefConfigSchema.parse(configResult.data)
        setOwnerPhone(config.owner_phone)
        setScheduleTime(config.schedule_time_utc)
        setFormat(config.format)
        setDialect(config.dialect ?? 'msa')
      }
      setNotice('')
    }).catch((error: unknown) => {
      if (active) setNotice(error instanceof Error ? error.message : 'تعذر تحميل مؤشرات العائد.')
    })
    return () => { active = false }
  }, [live, workspace.client, workspace.organizationId])

  const summary = useMemo(() => aggregateRoiMetrics({
    metrics,
    range,
    planPriceUsd,
    now,
  }), [metrics, range, planPriceUsd, now])

  const brief = useMemo(() => generateExecutiveBrief({
    organizationName: workspace.organizationName ?? 'متجر Command',
    dialect,
    metrics: summary,
  }), [workspace.organizationName, dialect, summary])

  const saveConfig = async (event: FormEvent) => {
    event.preventDefault()
    if (!live || !workspace.client || !workspace.organizationId) {
      setNotice('تم حفظ الإعداد للمعاينة فقط؛ لم تُكتب بيانات.')
      return
    }
    setBusy(true)
    setNotice('')
    try {
      const { error } = await workspace.client.rpc('upsert_executive_brief_config', {
        p_org_id: workspace.organizationId,
        p_owner_phone: ownerPhone,
        p_schedule_time_utc: scheduleTime,
        p_format: format,
        p_dialect: dialect,
        p_is_active: true,
      })
      if (error) throw new Error('EXECUTIVE_BRIEF_CONFIG_SAVE_FAILED')
      setNotice('تم حفظ إعداد التقرير عبر RPC مدقق.')
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'تعذر حفظ إعداد التقرير.')
    } finally {
      setBusy(false)
    }
  }

  const sendTest = async () => {
    if (!live || !workspace.accessToken || !workspace.organizationId) {
      setNotice('معاينة اختبار محلية فقط؛ لم يُرسل أي اتصال.')
      return
    }
    setBusy(true)
    setNotice('')
    try {
      const result = await callP2Api<{ mode: 'live' | 'mock'; format: 'text' | 'voice' }>(
        '/api/analytics/executive-brief/test',
        workspace.accessToken,
        { organizationId: workspace.organizationId },
      )
      setNotice(result.mode === 'live'
        ? `تم إرسال التقرير الاختباري بصيغة ${result.format}.`
        : 'اكتملت المعاينة الجافة؛ لم تُرسل رسالة خارجية.')
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'تعذر إرسال التقرير الاختباري.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="p3-page-grid">
      <section className="card p3-roi-banner p3-full">
        <div className="p3-heading"><div><span className="eyebrow">LIVE ROI TICKER</span><h2>الأثر اليومي على النشاط</h2></div>
          <select value={range} onChange={(event) => setRange(event.target.value as typeof range)}><option value="today">اليوم</option><option value="7d">7 أيام</option><option value="30d">30 يومًا</option><option value="all">الكل</option></select>
        </div>
        <div className="p3-roi-metrics">
          <div><strong>{summary.hoursSaved.toFixed(1)}</strong><span>ساعة موفرة</span></div>
          <div><strong>{summary.cartsRecovered}</strong><span>سلة مستعادة</span></div>
          <div><strong>{summary.appointmentsBooked}</strong><span>موعد محجوز</span></div>
          <div><strong>{summary.dealsWon}</strong><span>صفقة رابحة</span></div>
          <div><strong>${summary.estimatedRevenueUsd.toLocaleString('en-US')}</strong><span>إيراد تقديري</span></div>
          <div><strong>{summary.roiMultiple.toFixed(1)}×</strong><span>مقابل {planLabel} · ${planPriceUsd}/شهر</span></div>
        </div>
        <small>الأرقام تقديرية، وتعتمد على بيانات المؤسسة المسجلة.</small>
      </section>
      <section className="card p3-brief-card">
        <div className="p3-heading"><div><span className="eyebrow">DAILY EXECUTIVE BRIEF</span><h2>تقرير المدير اليومي</h2></div><span className="p3-local-tag">{live ? 'مجدول' : 'معاينة'}</span></div>
        <form className="p3-brief-form" onSubmit={(event) => void saveConfig(event)}>
          <label>هاتف المالك<input required minLength={3} maxLength={40} value={ownerPhone} onChange={(event) => setOwnerPhone(event.target.value)} placeholder="+966..." /></label>
          <label>التوقيت UTC<input required type="time" value={scheduleTime} onChange={(event) => setScheduleTime(event.target.value)} /></label>
          <label>الصيغة<select value={format} onChange={(event) => setFormat(event.target.value as 'text' | 'voice')}><option value="text">نص</option><option value="voice">صوت · دقيقة</option></select></label>
          <label>اللهجة<select value={dialect} onChange={(event) => setDialect(event.target.value)}>{['msa', 'saudi_najdi', 'saudi_hijazi', 'emirati', 'kuwaiti', 'egyptian', 'levantine'].map((value) => <option key={value} value={value}>{value}</option>)}</select></label>
          <button className="primary" disabled={busy}>{busy ? 'جارٍ الحفظ…' : 'حفظ الإعداد'}</button>
        </form>
        <div className="p3-brief-preview"><strong>معاينة التقرير</strong><p>{brief.summaryText}</p><small>النص الصوتي: {brief.voiceWordCount} كلمة · {dialect}</small></div>
        <button className="secondary-button" disabled={busy
          || (!live && workspace.status !== 'demo')
          || (live && !['owner', 'manager'].includes(workspace.role ?? ''))} onClick={() => void sendTest()}>
          {busy ? 'جارٍ إرسال الاختبار…' : 'إرسال تقرير اختباري'}
        </button>
        {notice && <p className="p3-notice" role="status">{notice}</p>}
      </section>
    </div>
  )
}
