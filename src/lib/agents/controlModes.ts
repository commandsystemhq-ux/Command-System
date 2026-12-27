export type ControlMode = 'shadow' | 'autopilot' | 'human_takeover'

export interface ControlModeInput {
  mode: ControlMode
  angry?: boolean
  vip?: boolean
  humanTakeoverUntil?: Date | null
  now?: Date
}

export interface ControlModeDecision {
  mode: ControlMode
  createDraft: boolean
  shouldSend: boolean
  escalated: boolean
  handedBack: boolean
  humanTakeoverUntil: Date | null
}

const DEFAULT_TAKEOVER_MS = 60 * 60 * 1000

export function decideControlMode(input: ControlModeInput): ControlModeDecision {
  const now = input.now ?? new Date()
  const escalated = input.angry === true || input.vip === true
  const expired = input.mode === 'human_takeover'
    && input.humanTakeoverUntil !== null
    && input.humanTakeoverUntil !== undefined
    && input.humanTakeoverUntil.getTime() <= now.getTime()

  if (escalated) {
    return {
      mode: 'human_takeover',
      createDraft: false,
      shouldSend: false,
      escalated: true,
      handedBack: false,
      humanTakeoverUntil: new Date(now.getTime() + DEFAULT_TAKEOVER_MS),
    }
  }

  const mode = expired ? 'shadow' : input.mode
  return {
    mode,
    createDraft: mode === 'shadow',
    shouldSend: mode === 'autopilot',
    escalated: false,
    handedBack: expired,
    humanTakeoverUntil: mode === 'human_takeover' ? input.humanTakeoverUntil ?? null : null,
  }
}
