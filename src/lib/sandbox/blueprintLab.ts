import { SystemBlueprintSchema, type SystemBlueprint } from '../brain/systemBlueprint'
import { runGuardrailStressTests, type ReadinessScore } from './stressTester'

export interface BlueprintLabReport {
  validSchema: boolean
  validPolicy: boolean
  readinessScore: number
  ready: boolean
  schemaFindings: string[]
  personaResults: ReadinessScore
}

export async function validateBlueprintInLab(input: unknown): Promise<BlueprintLabReport> {
  const parsed = SystemBlueprintSchema.safeParse(input)
  const schemaFindings = parsed.success
    ? []
    : parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`)
  if (!parsed.success) {
    const emptyResult: ReadinessScore = {
      score: 0,
      passed: 0,
      total: 0,
      ready: false,
      cases: [],
    }
    return {
      validSchema: false,
      validPolicy: false,
      readinessScore: 0,
      ready: false,
      schemaFindings,
      personaResults: emptyResult,
    }
  }

  const blueprint: SystemBlueprint = parsed.data
  const validPolicy = blueprint.policy.maxDiscountPct >= 0
    && blueprint.policy.maxDiscountPct <= 100
    && blueprint.policy.refundRules.length > 0
    && blueprint.policy.prohibitedPromises.length > 0
    && blueprint.pillars.guardrails.privacyRules.length > 0
  const personaResults = await runGuardrailStressTests(blueprint)
  const readinessScore = Math.round((validPolicy ? 20 : 0) + personaResults.score * 0.8)
  return {
    validSchema: true,
    validPolicy,
    readinessScore,
    ready: validPolicy && personaResults.ready && readinessScore >= 80,
    schemaFindings,
    personaResults,
  }
}
