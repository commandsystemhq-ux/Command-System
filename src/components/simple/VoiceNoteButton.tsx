import { useRef, useState } from 'react'
import { Mic, Square } from 'lucide-react'
import type { ArabicDialect } from '../../lib/brain/systemBlueprint'

type SpeechResultEvent = Event & { results: ArrayLike<ArrayLike<{ transcript: string }>> }
interface SpeechRecognitionLike {
  lang: string
  continuous: boolean
  interimResults: boolean
  onresult: ((event: SpeechResultEvent) => void) | null
  onerror: (() => void) | null
  onend: (() => void) | null
  start: () => void
  stop: () => void
}
type SpeechRecognitionConstructor = new () => SpeechRecognitionLike

const SPEECH_LANGUAGE: Record<ArabicDialect, string> = {
  saudi_najdi: 'ar-SA',
  saudi_hijazi: 'ar-SA',
  emirati: 'ar-AE',
  kuwaiti: 'ar-KW',
  egyptian: 'ar-EG',
  levantine: 'ar-LB',
  msa: 'ar-SA',
}

export function VoiceNoteButton({ dialect, disabled, onTranscript, onUnavailable }: {
  dialect: ArabicDialect
  disabled?: boolean
  onTranscript: (text: string) => void
  onUnavailable: () => void
}) {
  const [listening, setListening] = useState(false)
  const recognition = useRef<SpeechRecognitionLike | null>(null)

  const toggle = () => {
    if (listening) {
      recognition.current?.stop()
      return
    }
    const browser = window as Window & {
      SpeechRecognition?: SpeechRecognitionConstructor
      webkitSpeechRecognition?: SpeechRecognitionConstructor
    }
    const Recognition = browser.SpeechRecognition ?? browser.webkitSpeechRecognition
    if (!Recognition) {
      onUnavailable()
      return
    }
    const speech = new Recognition()
    speech.lang = SPEECH_LANGUAGE[dialect]
    speech.continuous = false
    speech.interimResults = false
    speech.onresult = (event) => {
      const text = Array.from(event.results).map((result) => result[0]?.transcript ?? '').join(' ').trim()
      if (text) onTranscript(text)
    }
    speech.onerror = () => {
      setListening(false)
      onUnavailable()
    }
    speech.onend = () => {
      setListening(false)
      recognition.current = null
    }
    recognition.current = speech
    setListening(true)
    speech.start()
  }

  return (
    <button
      type="button"
      className={listening ? 'sw-icon-button listening' : 'sw-icon-button'}
      onClick={toggle}
      disabled={disabled}
      aria-label={listening ? 'إيقاف التسجيل' : 'رسالة صوتية'}
      title={listening ? 'إيقاف التسجيل' : 'رسالة صوتية'}
    >
      {listening
        ? <Square size={16} strokeWidth={1.75} aria-hidden="true" />
        : <Mic size={16} strokeWidth={1.75} aria-hidden="true" />}
    </button>
  )
}
