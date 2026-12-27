import { describe, expect, it } from 'vitest'
import {
  runIncomingWebhookWorkflow,
  runNoReplyWorkflow,
  runScheduledCronWorkflow,
  runStageChangeWorkflow,
  validateNoReplyDelay,
  type WorkflowDependencies,
} from '../../src/server/automation/workflowHandlers'
import { RecordingWorkflowStore } from '../helpers/workflowStore'
import { createP0Database, setAuthUser } from '../helpers/pglite'

const OWNER = '62000000-0000-4000-8000-000000000001'

function createDependencies(store: RecordingWorkflowStore): WorkflowDependencies {
  return {
    store,
    transcribeVoice: async () => '',
    sendWhatsAppText: async () => ({ messageId: 'sent-1' }),
    waitForSeconds: async () => {},
  }
}

describe('durable automation workflows', () => {
  it('accepts the exact 20-minute and 180-day wait bounds and rejects out-of-range durations', () => {
    expect(validateNoReplyDelay(1_200)).toBe(1_200)
    expect(validateNoReplyDelay(15_552_000)).toBe(15_552_000)
    expect(() => validateNoReplyDelay(1_199)).toThrow('INVALID_NO_REPLY_DELAY')
    expect(() => validateNoReplyDelay(15_552_001)).toThrow('INVALID_NO_REPLY_DELAY')
    expect(() => validateNoReplyDelay(1_200.5)).toThrow('INVALID_NO_REPLY_DELAY')
  })

  it('rechecks reply state and cancels instead of sending after a reply or human takeover', async () => {
    const store = new RecordingWorkflowStore()
    const dependencies = createDependencies(store)
    const input = {
      organizationId: 'org-1',
      conversationId: 'conversation-1',
      runId: 'run-followup',
      phoneNumber: '+15550001',
      message: 'متابعة',
      delaySeconds: 1_200,
      startedAt: '2026-12-27T12:00:00.000Z',
    }

    store.hasReplied = true
    await expect(runNoReplyWorkflow(input, dependencies)).resolves.toMatchObject({
      sent: false,
      cancelled: true,
      reason: 'customer_replied',
    })
    expect(store.calls.some((call) =>
      call.name === 'transitionRun' && call.input?.status === 'cancelled')).toBe(true)

    store.calls.length = 0
    store.hasReplied = false
    store.mode = 'human_takeover'
    await expect(runNoReplyWorkflow(input, dependencies)).resolves.toMatchObject({
      sent: false,
      cancelled: true,
    })
    expect(store.calls.some((call) => call.name === 'appendOutbound')).toBe(false)
  })

  it('uses a durable-wait port and only sends after rechecking autopilot state', async () => {
    const store = new RecordingWorkflowStore()
    store.mode = 'autopilot'
    const waits: number[] = []
    const dependencies = createDependencies(store)
    dependencies.waitForSeconds = async (seconds) => { waits.push(seconds) }
    const result = await runNoReplyWorkflow({
      organizationId: 'org-1',
      conversationId: 'conversation-1',
      runId: 'run-followup',
      phoneNumber: '+15550001',
      message: 'متابعة',
      delaySeconds: 15_552_000,
      startedAt: '2026-12-27T12:00:00.000Z',
    }, dependencies)
    expect(waits).toEqual([15_552_000])
    expect(result).toMatchObject({ sent: true, messageId: 'sent-1' })
    expect(store.calls.some((call) => call.name === 'appendOutbound')).toBe(true)
  })

  it('executes configured stage-change actions and records completed runs', async () => {
    const store = new RecordingWorkflowStore()
    const results = await runStageChangeWorkflow({
      organizationId: 'org-1',
      recordId: 'record-1',
      fromStage: 'lead',
      toStage: 'qualified',
    }, { store })
    expect(results).toEqual([{ ruleId: 'rule-1', result: { executed: true } }])
    expect(store.calls.some((call) => call.name === 'executeStageAction')).toBe(true)
    expect(store.calls.some((call) =>
      call.name === 'transitionRun' && call.input?.status === 'completed')).toBe(true)
  })

  it('runs renewal and human-takeover handback checks for every organization', async () => {
    const store = new RecordingWorkflowStore()
    store.organizationIds = ['org-1', 'org-2']
    const result = await runScheduledCronWorkflow({ now: '2026-12-27T12:00:00.000Z' }, { store })
    expect(result).toEqual([
      { organizationId: 'org-1', handedBack: 1, renewalReminders: 1 },
      { organizationId: 'org-2', handedBack: 1, renewalReminders: 1 },
    ])
    expect(store.calls.filter((call) => call.name === 'expireHumanTakeovers')).toHaveLength(2)
    expect(store.calls.filter((call) => call.name === 'getRenewalReminders')).toHaveLength(2)
  })

  it('uses the P2 RPC to hand back expired conversations to Shadow Mode', async () => {
    const db = await createP0Database()
    await setAuthUser(db, OWNER)
    await db.exec(`select create_organization('Cron Handback', 'cron-handback')`)
    const organizationId = (await db.query<{ id: string }>(
      `select id from organizations where slug = 'cron-handback'`,
    )).rows[0].id
    const channelId = (await db.query<{ id: string }>(`
      select upsert_whatsapp_channel('${organizationId}', 'Main', '+15550004') as id
    `)).rows[0].id
    await db.exec(`
      select ingest_inbound_message('${organizationId}', '${channelId}', '15550002', 'Hello', 'cron-inbound');
    `)
    const conversationId = (await db.query<{ id: string }>(
      `select id from conversations where organization_id = '${organizationId}'`,
    )).rows[0].id
    await db.exec(`
      select switch_conversation_control_mode(
        '${organizationId}', '${conversationId}', 'human_takeover', now() - interval '1 minute'
      );
    `)
    expect((await db.query<{ count: number }>(`
      select expire_human_takeovers('${organizationId}') as count
    `)).rows[0].count).toBe(1)
    expect((await db.query<{ control_mode: string; human_takeover_until: string | null }>(`
      select control_mode, human_takeover_until from conversations where id = '${conversationId}'
    `)).rows[0]).toMatchObject({ control_mode: 'shadow', human_takeover_until: null })
  })

  it('dispatches verified webhook payloads through enabled automation rules', async () => {
    const store = new RecordingWorkflowStore()
    const result = await runIncomingWebhookWorkflow({
      organizationId: 'org-1',
      eventId: 'evt-1',
      eventType: 'order.updated',
      payload: { record_id: 'record-1' },
    }, { store })
    expect(result.dispatchedRunIds).toEqual(['run-1'])
    expect(store.calls.some((call) => call.name === 'executeWebhookAction')).toBe(true)
    expect(store.calls.some((call) =>
      call.name === 'transitionRun' && call.input?.status === 'completed')).toBe(true)
  })
})
