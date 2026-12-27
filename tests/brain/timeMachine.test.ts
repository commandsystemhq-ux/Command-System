import { describe, expect, it } from 'vitest'
import { createDeterministicBlueprint } from '../../src/lib/brain/systemBlueprint'
import {
  computeBlueprintDiff,
  createStagingBranch,
  createVersionSnapshot,
  deployStagingToLive,
  rollbackToVersion,
  validateStagingForDeploy,
  type BlueprintVersionSnapshot,
} from '../../src/lib/brain/timeMachine'

const original = createDeterministicBlueprint()
const updated = createDeterministicBlueprint({
  businessName: 'متجر جديد',
  facts: { refund_policy: 'الاسترجاع خلال سبعة أيام.' },
})

function productionVersion(snapshot = original): BlueprintVersionSnapshot {
  const version = createVersionSnapshot({
    versions: [],
    organizationId: 'org-a',
    blueprintId: 'blueprint-a',
    branch: 'production',
    snapshot,
    createdBy: 'owner-a',
    now: new Date('2026-01-01T00:00:00.000Z'),
  })
  version.isActive = true
  version.deployedAt = version.createdAt
  return version
}

describe('P3 blueprint time machine', () => {
  it('reports human-readable added, removed, and changed blueprint fields', () => {
    const diffTarget = structuredClone(updated)
    diffTarget.crm.fields.push({
      key: 'favorite_color',
      labelAr: 'اللون المفضل',
      labelEn: 'Favorite color',
      type: 'text',
      required: false,
    })
    diffTarget.crm.stages.pop()
    const diff = computeBlueprintDiff(original, diffTarget)
    expect(diff.changed.some(({ path, before, after }) =>
      path === 'name' && before === original.name && after === updated.name)).toBe(true)
    expect(diff.changed.some(({ path }) => path.startsWith('policy.refundRules'))).toBe(true)
    expect(diff.added.length).toBeGreaterThan(0)
    expect(diff.removed.length).toBeGreaterThan(0)
    expect(diff.changed.every(({ summaryAr, summaryEn }) => Boolean(summaryAr && summaryEn))).toBe(true)
  })

  it('keeps staging isolated and blocks deploys below the readiness gate', () => {
    const production = productionVersion()
    const staging = createStagingBranch([production], 'blueprint-a', 'owner-a')
    const changedStaging = createVersionSnapshot({
      versions: [production, staging],
      organizationId: 'org-a',
      blueprintId: 'blueprint-a',
      branch: 'staging',
      snapshot: updated,
      createdBy: 'owner-a',
      parentVersionId: staging.id,
      fromSnapshot: staging.snapshotJson,
    })
    expect(production.snapshotJson.name).toBe(original.name)
    expect(validateStagingForDeploy(updated, 79).deployable).toBe(false)
    expect(validateStagingForDeploy(updated, 79, 80, true).deployable).toBe(true)
    expect(() => deployStagingToLive({
      versions: [production, staging, changedStaging],
      stagingVersionId: changedStaging.id,
      readinessScore: 79,
      deployedBy: 'owner-a',
    })).toThrow(/STAGING_DEPLOY_BLOCKED/)
  })

  it('deploys an approved staging snapshot and rolls back by adding exact historical content', () => {
    const production = productionVersion()
    const staging = createVersionSnapshot({
      versions: [production],
      organizationId: 'org-a',
      blueprintId: 'blueprint-a',
      branch: 'staging',
      snapshot: updated,
      createdBy: 'owner-a',
      parentVersionId: production.id,
      fromSnapshot: original,
    })
    const deployed = deployStagingToLive({
      versions: [production, staging],
      stagingVersionId: staging.id,
      readinessScore: 95,
      deployedBy: 'owner-a',
    })
    expect(deployed.deployed.snapshotJson).toEqual(updated)
    expect(deployed.versions.filter(({ branch, isActive }) => branch === 'production' && isActive))
      .toHaveLength(1)

    const rollback = rollbackToVersion({
      versions: deployed.versions,
      versionId: production.id,
      rolledBackBy: 'owner-a',
    })
    expect(rollback.restored.snapshotJson).toEqual(original)
    expect(rollback.versions).toContainEqual(expect.objectContaining({
      id: production.id,
      isActive: false,
      snapshotJson: original,
    }))
    expect(rollback.versions.filter(({ branch, isActive }) => branch === 'production' && isActive))
      .toEqual([rollback.restored])
  })
})
