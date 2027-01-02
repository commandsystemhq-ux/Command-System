import { useRef } from 'react'
import { Paperclip } from 'lucide-react'
import { SUPPORTED_UPLOAD_ACCEPT } from '../../lib/app/ingestFile'

export function FileAttachButton({ disabled, onFile }: { disabled?: boolean; onFile: (file: File) => void }) {
  const input = useRef<HTMLInputElement | null>(null)
  return (
    <>
      <button
        type="button"
        className="sw-icon-button"
        disabled={disabled}
        onClick={() => input.current?.click()}
        aria-label="إرفاق ملف"
        title="إرفاق ملف (PDF أو قائمة أسعار)"
      >
        <Paperclip size={16} strokeWidth={1.75} aria-hidden="true" />
      </button>
      <input
        ref={input}
        type="file"
        hidden
        accept={SUPPORTED_UPLOAD_ACCEPT}
        onChange={(event) => {
          const file = event.target.files?.[0]
          event.target.value = ''
          if (file) onFile(file)
        }}
      />
    </>
  )
}
