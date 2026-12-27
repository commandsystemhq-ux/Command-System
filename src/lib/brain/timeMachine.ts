import { SystemBlueprintSchema, type SystemBlueprint } from './systemBlueprint'

export type BlueprintBranch = 'production' | 'staging'

export interface BlueprintVersionSnapshot {
  id: string
  organizationId: string
  blueprintId: string
  branch: BlueprintBranch
  versionNumber: number
  parentVersionId: string | null
  snapshotJson: SystemBlueprint
  diffSummary: BlueprintDiff
  createdBy: string
  deployedAt: string | null
  isActive: boolean
  createdAt: string
}

export interface BlueprintDiffEntry {
  section: string
  path: string
  before?: unknown
  after?: unknown
  summaryAr: string
  summaryEn: string
}

export interface BlueprintDiff {
  added: BlueprintDiffEntry[]
  removed: BlueprintDiffEntry[]
  changed: BlueprintDiffEntry[]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function stableValue(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableValue).join(',')}]`
  if (!isRecord(value)) return JSON.stringify(value) ?? String(value)
  return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableValue(value[key])}`).join(',')}}`
}

function flatten(value: unknown, path = '', result = new Map<string, unknown>()): Map<string, unknown> {
  if (Array.isArray(value)) {
    if (value.length === 0) result.set(path, value)
    value.forEach((item, index) => {
      const identity = isRecord(item) && typeof item.key === 'string' ? item.key : String(index)
      flatten(item, path ? `${path}.${identity}` : identity, result)
    })
  } else if (isRecord(value)) {
    const entries = Object.entries(value)
    if (entries.length === 0 && path) result.set(path, value)
    for (const [key, nested] of entries) {
      flatten(nested, path ? `${path}.${key}` : key, result)
    }
  } else {
    result.set(path, value)
  }
  return result
}

function entry(path: string, before?: unknown, after?: unknown): BlueprintDiffEntry {
  const section = path.startsWith('crm.stages')
    ? 'stages'
    : path.startsWith('crm.fields')
      ? 'fields'
      : path.startsWith('policy.')
        ? 'policies'
        : path.startsWith('agent.')
          ? 'agent_instructions'
          : path.split('.')[0] ?? 'blueprint'
  return {
    section,
    path,
    ...(before === undefined ? {} : { before }),
    ...(after === undefined ? {} : { after }),
    summaryAr: before === undefined
      ? `إضافة ${path}`
      : after === undefined
        ? `حذف ${path}`
        : `تغيير ${path}`,
    summaryEn: before === undefined
      ? `Added ${path}`
      : after === undefined
        ? `Removed ${path}`
        : `Changed ${path}`,
  }
}

export function computeBlueprintDiff(fromBlueprint: unknown, toBlueprint: unknown): BlueprintDiff {
  const from = flatten(fromBlueprint)
  const to = flatten(toBlueprint)
  const added: BlueprintDiffEntry[] = []
  const removed: BlueprintDiffEntry[] = []
  const changed: BlueprintDiffEntry[] = []
  for (const [path, value] of to) {
    if (!from.has(path)) added.push(entry(path, undefined, value))
    else if (stableValue(from.get(path)) !== stableValue(value)) {
      changed.push(entry(path, from.get(path), value))
    }
  }
  for (const [path, value] of from) {
    if (!to.has(path)) removed.push(entry(path, value, undefined))
  }
  return {
    added: added.sort((a, b) => a.path.localeCompare(b.path)),
    removed: removed.sort((a, b) => a.path.localeCompare(b.path)),
    changed: changed.sort((a, b) => a.path.localeCompare(b.path)),
  }
}

function newId(): string {
  return crypto.randomUUID()
}

export function createVersionSnapshot(input: {
  versions: readonly BlueprintVersionSnapshot[]
  organizationId: string
  blueprintId: string
  branch: BlueprintBranch
  snapshot: unknown
  createdBy: string
  parentVersionId?: string | null
  fromSnapshot?: unknown
  now?: Date
}): BlueprintVersionSnapshot {
  const parsed = SystemBlueprintSchema.parse(input.snapshot)
  const versionsForBranch = input.versions.filter((version) =>
    version.organizationId === input.organizationId
    && version.blueprintId === input.blueprintId
    && version.branch === input.branch)
  const parentVersionId = input.parentVersionId ?? null
  return {
    id: newId(),
    organizationId: input.organizationId,
    blueprintId: input.blueprintId,
    branch: input.branch,
    versionNumber: Math.max(0, ...versionsForBranch.map((version) => version.versionNumber)) + 1,
    parentVersionId,
    snapshotJson: parsed,
    diffSummary: computeBlueprintDiff(input.fromSnapshot ?? {}, parsed),
    createdBy: input.createdBy,
    deployedAt: null,
    isActive: false,
    createdAt: (input.now ?? new Date()).toISOString(),
  }
}

export function createStagingBranch(
  versions: readonly BlueprintVersionSnapshot[],
  blueprintId: string,
  createdBy: string,
  now = new Date(),
): BlueprintVersionSnapshot {
  const production = versions
    .filter((version) => version.blueprintId === blueprintId && version.branch === 'production' && version.isActive)
    .sort((left, right) => right.versionNumber - left.versionNumber)[0]
  if (!production) throw new Error('ACTIVE_PRODUCTION_VERSION_NOT_FOUND')
  return createVersionSnapshot({
    versions,
    organizationId: production.organizationId,
    blueprintId,
    branch: 'staging',
    snapshot: production.snapshotJson,
    createdBy,
    parentVersionId: production.id,
    fromSnapshot: production.snapshotJson,
    now,
  })
}

export interface StagingValidation {
  valid: boolean
  deployable: boolean
  errors: string[]
}

export function validateStagingForDeploy(
  blueprint: unknown,
  readinessScore: number,
  threshold = 80,
  overrideReadiness = false,
): StagingValidation {
  const parsed = SystemBlueprintSchema.safeParse(blueprint)
  const errors = parsed.success ? [] : parsed.error.issues.map((issue) =>
    `${issue.path.join('.')}: ${issue.message}`)
  if (!Number.isFinite(readinessScore) || readinessScore < 0 || readinessScore > 100) {
    errors.push('Readiness score must be between 0 and 100')
  } else if (readinessScore < threshold && !overrideReadiness) {
    errors.push(`Readiness score ${readinessScore} is below required threshold ${threshold}`)
  }
  if (!Number.isFinite(threshold) || threshold < 0 || threshold > 100) {
    errors.push('Readiness threshold must be between 0 and 100')
  }
  return {
    valid: parsed.success,
    deployable: parsed.success && errors.length === 0,
    errors,
  }
}

export function deployStagingToLive(input: {
  versions: readonly BlueprintVersionSnapshot[]
  stagingVersionId: string
  readinessScore: number
  threshold?: number
  overrideReadiness?: boolean
  deployedBy: string
  now?: Date
}): { versions: BlueprintVersionSnapshot[]; deployed: BlueprintVersionSnapshot } {
  const staging = input.versions.find((version) =>
    version.id === input.stagingVersionId && version.branch === 'staging')
  if (!staging) throw new Error('STAGING_VERSION_NOT_FOUND')
  const validation = validateStagingForDeploy(
    staging.snapshotJson,
    input.readinessScore,
    input.threshold,
    input.overrideReadiness,
  )
  if (!validation.deployable) throw new Error(`STAGING_DEPLOY_BLOCKED: ${validation.errors.join('; ')}`)
  const currentProduction = input.versions
    .filter((version) => version.organizationId === staging.organizationId
      && version.blueprintId === staging.blueprintId
      && version.branch === 'production'
      && version.isActive)
    .sort((left, right) => right.versionNumber - left.versionNumber)[0]
  const deployed = createVersionSnapshot({
    versions: input.versions,
    organizationId: staging.organizationId,
    blueprintId: staging.blueprintId,
    branch: 'production',
    snapshot: staging.snapshotJson,
    createdBy: input.deployedBy,
    parentVersionId: staging.id,
    fromSnapshot: currentProduction?.snapshotJson,
    now: input.now,
  })
  deployed.isActive = true
  deployed.deployedAt = (input.now ?? new Date()).toISOString()
  const versions = input.versions.map((version) =>
    version.organizationId === staging.organizationId
      && version.blueprintId === staging.blueprintId
      && version.branch === 'production'
      ? { ...version, isActive: false }
      : { ...version })
  versions.push(deployed)
  return { versions, deployed }
}

export function rollbackToVersion(input: {
  versions: readonly BlueprintVersionSnapshot[]
  versionId: string
  rolledBackBy: string
  now?: Date
}): { versions: BlueprintVersionSnapshot[]; restored: BlueprintVersionSnapshot } {
  const target = input.versions.find((version) =>
    version.id === input.versionId && version.branch === 'production')
  if (!target) throw new Error('BLUEPRINT_VERSION_NOT_FOUND')
  const active = input.versions
    .filter((version) => version.organizationId === target.organizationId
      && version.blueprintId === target.blueprintId
      && version.branch === 'production'
      && version.isActive)
    .sort((left, right) => right.versionNumber - left.versionNumber)[0]
  const restored = createVersionSnapshot({
    versions: input.versions,
    organizationId: target.organizationId,
    blueprintId: target.blueprintId,
    branch: 'production',
    snapshot: target.snapshotJson,
    createdBy: input.rolledBackBy,
    parentVersionId: active?.id ?? target.id,
    fromSnapshot: active?.snapshotJson,
    now: input.now,
  })
  restored.isActive = true
  restored.deployedAt = (input.now ?? new Date()).toISOString()
  const versions = input.versions.map((version) =>
    version.organizationId === target.organizationId
      && version.blueprintId === target.blueprintId
      && version.branch === 'production'
      ? { ...version, isActive: false }
      : { ...version })
  versions.push(restored)
  return { versions, restored }
}
