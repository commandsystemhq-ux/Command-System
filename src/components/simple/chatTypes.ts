export interface ChatCardAction {
  id: 'open-invoice' | 'download-invoice' | 'confirm-broadcast' | 'undo-edit'
  label: string
  data?: unknown
}

export interface ChatCardContent {
  title: string
  lines: string[]
  tone: 'success' | 'info' | 'warn'
}

export interface ChatMessage {
  id: string
  role: 'assistant' | 'user'
  text: string
  card?: ChatCardContent
  actions?: ChatCardAction[]
}

export function newMessageId(): string {
  return globalThis.crypto?.randomUUID?.() ?? `m-${Date.now()}-${Math.random().toString(36).slice(2)}`
}

export function assistantMessage(text: string, extra: Partial<Omit<ChatMessage, 'id' | 'role' | 'text'>> = {}): ChatMessage {
  return { id: newMessageId(), role: 'assistant', text, ...extra }
}

export function userMessage(text: string): ChatMessage {
  return { id: newMessageId(), role: 'user', text }
}
