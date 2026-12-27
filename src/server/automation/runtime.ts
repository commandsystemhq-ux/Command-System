import { createWhatsAppCloudClient } from '../whatsapp/cloudClient'
import { transcribeWhatsAppVoiceNote } from '../whatsapp/voiceTranscriber'
import { generateSmartAgentReply } from '../ai/smartAgent'
import { hasSupabaseServiceConfiguration, createSupabaseWorkflowStore } from './supabaseStore'
import { LocalAutomationStore } from './localStore'
import type { WorkflowDependencies } from './workflowHandlers'

const localStore = new LocalAutomationStore()

export function createWorkflowDependencies(
  waitForSeconds: (seconds: number) => Promise<void> = async () => {},
): WorkflowDependencies {
  if (process.env.TRIGGER_SECRET_KEY && !hasSupabaseServiceConfiguration()) {
    throw new Error('SUPABASE_SERVICE_CONFIGURATION_REQUIRED_FOR_TRIGGER')
  }
  const store = hasSupabaseServiceConfiguration()
    ? createSupabaseWorkflowStore()
    : localStore
  const cloud = createWhatsAppCloudClient()
  return {
    store,
    transcribeVoice: (mediaId, dialect) => transcribeWhatsAppVoiceNote(mediaId, { dialect }),
    sendWhatsAppText: (phoneNumber, text) => cloud.sendText(phoneNumber, text),
    waitForSeconds,
    async generateAgentReply(input) {
      const response = await generateSmartAgentReply(input)
      return response?.text ?? null
    },
  }
}

export function getLocalAutomationStore() {
  return localStore
}
