import { useState } from 'react'

export function BrandMark({ size = 'md' }: { size?: 'sm' | 'md' | 'lg' }) {
  const [failed, setFailed] = useState(false)
  return (
    <span className={`sw-brand sw-brand-${size}`}>
      {failed ? (
        <svg viewBox="0 0 48 48" role="img" aria-label="Command System">
          <path d="M37 8H19L8 18v12l11 10h8l8-7H20l-5-5v-8l6-5h11l5-7Zm-3 10H22l-5 5 9 9h8l-7-7h8l5-5H28l6-2Z" />
        </svg>
      ) : (
        <img src="/logo.png" alt="Command System" onError={() => setFailed(true)} />
      )}
    </span>
  )
}
