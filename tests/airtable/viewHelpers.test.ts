import { describe, expect, it } from 'vitest'
import {
  buildTodaySummary,
  buildHierarchy,
  businessDateKey,
  calendarDays,
  groupRecordsByField,
  hasDependencyCycle,
  missingRequiredViewFields,
  parseLocationCoordinates,
  recordDependencies,
} from '../../src/lib/airtable/viewHelpers'

describe('Airtable view helpers', () => {
  it('builds Today counts from live records using the business timezone', () => {
    const summary = buildTodaySummary({
      contacts: [
        { id: 'contact-today', created_at: '2027-01-01T21:30:00.000Z' },
        { id: 'contact-yesterday', created_at: '2027-01-01T20:30:00.000Z' },
      ],
      deals: [
        { id: 'overdue', created_at: '2026-12-01T00:00:00.000Z', cells: { stage: 'جديدة', due: '2027-01-01' } },
        { id: 'closed', cells: { stage: 'فائزة', due: '2026-12-01' } },
        { id: 'unassigned', cells: { due: '2027-01-01' } },
        { id: 'upcoming', cells: { stage: 'جديدة', due: '2027-01-03' } },
      ],
      today: '2027-01-02',
      timeZone: 'Asia/Riyadh',
      stageFieldId: 'stage',
      dueDateFieldId: 'due',
      stages: ['جديدة', 'فائزة'],
      closedStages: ['فائزة', 'خاسرة'],
    })

    expect(summary.newContacts.map(({ id }) => id)).toEqual(['contact-today'])
    expect(summary.overdueDeals.map(({ id }) => id)).toEqual(['overdue', 'unassigned'])
    expect(summary.dealsByStage).toEqual([{ name: 'جديدة', count: 2 }, { name: 'فائزة', count: 1 }])
    expect(summary.unassignedDeals).toBe(1)
  })

  it('uses business-timezone boundaries while preserving date-only values', () => {
    expect(businessDateKey('2027-01-01T21:30:00.000Z', 'Asia/Riyadh')).toBe('2027-01-02')
    expect(businessDateKey('2027-01-01', 'Asia/Riyadh')).toBe('2027-01-01')
    expect(businessDateKey('not-a-date', 'Asia/Riyadh')).toBeNull()
  })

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
