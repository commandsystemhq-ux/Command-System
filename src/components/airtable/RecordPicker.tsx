import { useEffect, useRef, useState } from 'react'
import { Check, Link2, Plus, Search } from 'lucide-react'

export type RecordPickerItem = { id: string; label: string; detail?: string }

export function RecordPicker({
  label,
  selectedIds,
  items,
  allowMany,
  onChange,
  onCreate,
}: {
  label: string
  selectedIds: string[]
  items: RecordPickerItem[]
  allowMany: boolean
  onChange: (ids: string[]) => void
  onCreate: (() => Promise<RecordPickerItem | null>) | null
}) {
  const [open, setOpen] = useState(false)
  const [search, setSearch] = useState('')
  const [creating, setCreating] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  const selected = items.filter((item) => selectedIds.includes(item.id))
  const filtered = items.filter((item) =>
    `${item.label} ${item.detail ?? ''}`.toLocaleLowerCase('ar').includes(search.trim().toLocaleLowerCase('ar')))

  useEffect(() => {
    if (!open) return
    const closeOnOutside = (event: PointerEvent) => {
      if (event.target instanceof Node && !rootRef.current?.contains(event.target)) setOpen(false)
    }
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false)
    }
    document.addEventListener('pointerdown', closeOnOutside)
    document.addEventListener('keydown', closeOnEscape)
    return () => {
      document.removeEventListener('pointerdown', closeOnOutside)
      document.removeEventListener('keydown', closeOnEscape)
    }
  }, [open])

  const toggle = (id: string) => {
    if (!allowMany) {
      onChange([id])
      setOpen(false)
      return
    }
    onChange(selectedIds.includes(id) ? selectedIds.filter((value) => value !== id) : [...selectedIds, id])
  }

  const createRecord = async () => {
    if (!onCreate || creating) return
    setCreating(true)
    try {
      const item = await onCreate()
      if (item) {
        onChange(allowMany ? [...new Set([...selectedIds, item.id])] : [item.id])
        setSearch('')
      }
    } finally {
      setCreating(false)
    }
  }

  return (
    <div className="airtable-record-picker" ref={rootRef}>
      <button
        type="button"
        className="airtable-record-picker-trigger"
        aria-label={`${label}: ${selected.map((item) => item.label).join('، ') || 'اختيار سجل'}`}
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <Link2 size={13} aria-hidden="true" />
        {selected.length
          ? selected.map((item) => <span key={item.id} className="airtable-record-chip">{item.label}</span>)
          : <span>{label}</span>}
        <span className="airtable-record-picker-count">{allowMany ? selectedIds.length : ''}</span>
      </button>
      {open && (
        <div className="airtable-record-picker-popover" role="dialog" aria-label={`اختيار ${label}`}>
          <label className="airtable-record-picker-search">
            <Search size={14} aria-hidden="true" />
            <input aria-label="ابحث عن سجل مرتبط" value={search} onChange={(event) => setSearch(event.target.value)} autoFocus />
          </label>
          <div className="airtable-record-picker-list">
            {filtered.map((item) => (
              <button type="button" key={item.id} aria-pressed={selectedIds.includes(item.id)} onClick={() => toggle(item.id)}>
                <span><strong>{item.label}</strong>{item.detail && <small>{item.detail}</small>}</span>
                {selectedIds.includes(item.id) && <Check size={14} aria-hidden="true" />}
              </button>
            ))}
            {!filtered.length && <p className="airtable-record-picker-empty">لا توجد سجلات مطابقة.</p>}
          </div>
          {onCreate && (
            <button type="button" className="airtable-record-picker-create" disabled={creating} onClick={() => void createRecord()}>
              <Plus size={14} aria-hidden="true" />{creating ? 'جارٍ الإنشاء…' : 'إنشاء سجل مرتبط'}
            </button>
          )}
        </div>
      )}
    </div>
  )
}
