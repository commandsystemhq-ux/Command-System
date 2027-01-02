import { useEffect, useRef, type FormEvent } from 'react'
import { ArrowUp, LoaderCircle } from 'lucide-react'
import type { ArabicDialect } from '../../lib/brain/systemBlueprint'
import type { ChatCardAction, ChatMessage } from './chatTypes'
import { FileAttachButton } from './FileAttachButton'
import { VoiceNoteButton } from './VoiceNoteButton'

export function ChatThread({ messages, busy, onAction }: {
  messages: readonly ChatMessage[]
  busy?: boolean
  onAction?: (action: ChatCardAction) => void
}) {
  const end = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    end.current?.scrollIntoView?.({ block: 'end', behavior: 'smooth' })
  }, [messages.length, busy])
  return (
    <div className="sw-thread" aria-live="polite">
      {messages.map((message) => (
        <div className={`sw-bubble ${message.role}`} key={message.id}>
          {message.text && <p>{message.text}</p>}
          {message.card && (
            <div className={`sw-card ${message.card.tone}`}>
              <strong>{message.card.title}</strong>
              {message.card.lines.map((line, index) => <span key={`${index}-${line}`}>{line}</span>)}
            </div>
          )}
          {message.actions && message.actions.length > 0 && (
            <div className="sw-actions">
              {message.actions.map((action) => (
                <button type="button" key={action.id} onClick={() => onAction?.(action)}>{action.label}</button>
              ))}
            </div>
          )}
        </div>
      ))}
      {busy && <div className="sw-bubble assistant"><p className="sw-typing" aria-label="يكتب"><LoaderCircle size={16} strokeWidth={1.75} /> جاري تجهيز الرد</p></div>}
      <div ref={end} />
    </div>
  )
}

export function ChatComposer({ value, onChange, onSend, placeholder, disabled, dialect, onFile, onVoiceUnavailable }: {
  value: string
  onChange: (value: string) => void
  onSend: (value: string) => void
  placeholder: string
  disabled?: boolean
  dialect: ArabicDialect
  onFile: (file: File) => void
  onVoiceUnavailable: () => void
}) {
  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (value.trim()) onSend(value)
  }
  return (
    <form className="sw-composer" onSubmit={submit}>
      <FileAttachButton disabled={disabled} onFile={onFile} />
      <input
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder}
        disabled={disabled}
        aria-label="اكتب رسالتك"
        maxLength={1000}
      />
      <VoiceNoteButton
        dialect={dialect}
        disabled={disabled}
        onTranscript={(text) => onChange(value ? `${value} ${text}` : text)}
        onUnavailable={onVoiceUnavailable}
      />
      <button type="submit" className="sw-send" disabled={disabled || !value.trim()} aria-label="إرسال"><ArrowUp size={16} strokeWidth={1.75} aria-hidden="true" /></button>
    </form>
  )
}
