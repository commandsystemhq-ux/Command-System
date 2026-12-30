import { useRef, useState } from 'react'
import type { ChangeEvent } from 'react'
import type { CommandSystem } from '../../lib/app/useCommandSystem'
import { extractKnowledge } from '../../lib/brain/knowledgeIngestor'

type Row = { id: string; name: string; phone: string; status: string; date: string; city: string }

const seedRows = (system: CommandSystem): Row[] => {
  if (system.records.length > 0) {
    return system.records.map((record) => ({
      id: record.id,
      name: record.contactName,
      phone: record.phone,
      status: record.stage,
      date: record.scheduledAt?.slice(0, 10) ?? '',
      city: typeof record.data?.city === 'string' ? record.data.city : '',
    }))
  }
  return [{
    id: 'row-1', name: 'أحمد محمد', phone: '+966 55 000 0000', status: 'جديد', date: '2026-12-30', city: 'الرياض',
  }]
}

export function DataGridView({ system }: { system: CommandSystem }) {
  const [tables, setTables] = useState(['العملاء', 'الحجوزات', 'الطلبات'])
  const [activeTable, setActiveTable] = useState('العملاء')
  const [viewsOpen, setViewsOpen] = useState(true)
  const [rows, setRows] = useState<Row[]>(() => seedRows(system))
  const [search, setSearch] = useState('')
  const fileRef = useRef<HTMLInputElement>(null)

  const addTable = () => {
    const number = tables.length + 1
    setTables((current) => [...current, `جدول ${number}`])
    setActiveTable(`جدول ${number}`)
  }

  const updateRow = (id: string, field: keyof Omit<Row, 'id'>, value: string) => {
    setRows((current) => current.map((row) => row.id === id ? { ...row, [field]: value } : row))
  }

  const importFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    if (!file) return
    try {
      const sourceType = file.name.toLowerCase().endsWith('.pdf') ? 'pdf' : 'catalog'
      const content = sourceType === 'pdf'
        ? new Uint8Array(await file.arrayBuffer())
        : await file.text()
      const extracted = await extractKnowledge({
        sourceType,
        content,
        mimeType: sourceType === 'pdf' ? 'application/pdf' : file.type || 'text/plain',
      })
      if (extracted.items.length) {
        setRows((current) => [
          ...current,
          ...extracted.items.map((item, index) => ({
            id: `import-${index}-${Date.now()}`,
            name: item.name,
            phone: '',
            status: 'جديد',
            date: '',
            city: item.category ?? '',
          })),
        ])
      }
    } catch {
      // The visible grid remains usable if an import cannot be parsed.
    } finally {
      event.target.value = ''
    }
  }

  const visibleRows = rows.filter((row) => !search || Object.values(row).some((value) => value.toLowerCase().includes(search.toLowerCase())))

  return (
    <section className="airtable-data" aria-label="البيانات">
      <div className="airtable-table-tabs">
        <div className="airtable-table-list">
          {tables.map((table) => (
            <button type="button" key={table} className={activeTable === table ? 'active' : undefined} onClick={() => setActiveTable(table)}>
              {table}
            </button>
          ))}
          <button type="button" className="airtable-add-table" onClick={addTable}>+ إضافة أو استيراد</button>
          <input ref={fileRef} className="airtable-file-input" type="file" accept=".csv,.txt,.pdf,.xlsx" onChange={importFile} />
          <button type="button" className="airtable-import-link" onClick={() => fileRef.current?.click()} aria-label="استيراد ملف">استيراد</button>
        </div>
      </div>

      <div className="airtable-view-toolbar">
        <button type="button" className="airtable-view-toggle" onClick={() => setViewsOpen((value) => !value)}>☰ عرض الجدول ▾</button>
        <div className="airtable-view-actions">
          <button type="button">إخفاء حقول</button>
          <button type="button">فلتر</button>
          <button type="button">تجميع</button>
          <button type="button">ترتيب</button>
          <button type="button">تلوين</button>
          <label className="airtable-search">
            <span>بحث</span>
            <input value={search} onChange={(event) => setSearch(event.target.value)} aria-label="بحث" />
          </label>
        </div>
      </div>

      <div className={viewsOpen ? 'airtable-grid-layout' : 'airtable-grid-layout collapsed'}>
        {viewsOpen && (
          <aside className="airtable-views-panel">
            <button type="button" className="airtable-new-view">+ عرض جديد</button>
            {['جدول', 'كانبان', 'تقويم', 'معرض'].map((view, index) => (
              <button type="button" className={index === 0 ? 'active' : undefined} key={view}>
                <span>{index === 0 ? '▦' : index === 1 ? '◫' : index === 2 ? '◷' : '▧'}</span>{view}
              </button>
            ))}
          </aside>
        )}

        <div className="airtable-grid-wrap">
          <div className="airtable-grid" role="table" aria-label={`جدول ${activeTable}`}>
            <div className="airtable-grid-row airtable-grid-header" role="row">
              <div role="columnheader">▦</div>
              <div role="columnheader">☷ الاسم</div>
              <div role="columnheader">☎ الهاتف</div>
              <div role="columnheader">● الحالة</div>
              <div role="columnheader">▣ التاريخ</div>
              <div role="columnheader">⌑ المدينة</div>
              <button type="button" className="airtable-add-column" aria-label="إضافة عمود">+</button>
            </div>
            {visibleRows.map((row, index) => (
              <div className="airtable-grid-row" role="row" key={row.id}>
                <div role="cell" className="airtable-row-number">{index + 1}</div>
                <input aria-label={`الاسم ${index + 1}`} value={row.name} onChange={(event) => updateRow(row.id, 'name', event.target.value)} />
                <input aria-label={`الهاتف ${index + 1}`} value={row.phone} onChange={(event) => updateRow(row.id, 'phone', event.target.value)} />
                <input aria-label={`الحالة ${index + 1}`} value={row.status} onChange={(event) => updateRow(row.id, 'status', event.target.value)} />
                <input aria-label={`التاريخ ${index + 1}`} value={row.date} onChange={(event) => updateRow(row.id, 'date', event.target.value)} />
                <input aria-label={`المدينة ${index + 1}`} value={row.city} onChange={(event) => updateRow(row.id, 'city', event.target.value)} />
                <button type="button" className="airtable-expand" title="فتح السجل">↗</button>
              </div>
            ))}
            <div className="airtable-grid-row airtable-add-row">
              <button type="button" onClick={() => setRows((current) => [...current, {
                id: `row-${Date.now()}`, name: '', phone: '', status: 'جديد', date: '', city: '',
              }])}>+ إضافة صف</button>
            </div>
          </div>
          <div className="airtable-floating-add">
            <button type="button" onClick={() => setRows((current) => [...current, {
              id: `row-${Date.now()}`, name: '', phone: '', status: 'جديد', date: '', city: '',
            }])}>+ إضافة</button>
            <button type="button">✨ توليد بالذكاء</button>
          </div>
        </div>
      </div>
    </section>
  )
}
