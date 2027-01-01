import { describe, expect, it } from 'vitest'
import {
  buildHierarchy,
  calendarDays,
  groupRecordsByField,
  hasDependencyCycle,
  missingRequiredViewFields,
  parseLocationCoordinates,
  recordDependencies,
} from '../../src/lib/airtable/viewHelpers'

describe('Airtable view helpers', () => {
  it('detects missing fields for every view type', () => {
    expect(missingRequiredViewFields('kanban', [])).toEqual([
      { key: 'stackFieldId', label: 'الحالة', type: 'single_select' },
    ])
    expect(missingRequiredViewFields('calendar', [])).toEqual([
      { key: 'dateFieldId', label: 'التاريخ', type: 'date_time' },
    ])
    expect(missingRequiredViewFields('gallery', [])).toEqual([
      { key: 'coverFieldId', label: 'صورة الغلاف', type: 'attachment' },
    ])
    expect(missingRequiredViewFields('map', [])).toEqual([
      { key: 'locationFieldId', label: 'الموقع', type: 'single_line_text' },
    ])
  })

  it('calculates calendar month and week dates', () => {
    expect(calendarDays(2027, 0, 'month')).toHaveLength(42)
    expect(calendarDays(2027, 0, 'week', new Date(2027, 0, 6))).toHaveLength(7)
  })

  it('groups records and builds cycle-safe hierarchies', () => {
    const rows = [
      { id: 'a', status: 'مكتمل' },
      { id: 'b', status: 'جديد', parent: 'a' },
      { id: 'c', status: 'جديد', parent: 'b' },
    ]
    expect(groupRecordsByField(rows, 'status').get('جديد')).toHaveLength(2)
    expect(buildHierarchy(rows, 'parent').map((node) => node.record.id)).toEqual(['a'])

    const rowsWithCycle = [
      { id: 'a', parent: 'b' },
      { id: 'b', parent: 'a' },
    ]
    const links = recordDependencies(rowsWithCycle, 'parent')
    expect(hasDependencyCycle(['a', 'b'], links)).toBe(true)
  })

  it('parses map coordinates safely', () => {
    expect(parseLocationCoordinates('24.7136, 46.6753')).toEqual({ latitude: 24.7136, longitude: 46.6753 })
    expect(parseLocationCoordinates('not a location')).toBeNull()
  })
})
