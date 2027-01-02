import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  executeAirtableOperation,
  loadAirtableSnapshot,
  redoAirtableOperation,
  undoAirtableOperation,
  type AirtableStoreContext,
} from '../../src/lib/airtable/store'
import { crmTemplateResultSchema } from '../../src/lib/airtable/schemas'

const baseId = '40000000-0000-4000-8000-000000000001'
const batchId = '50000000-0000-4000-8000-000000000001'
const context: AirtableStoreContext = { organizationId: null, accessToken: null, offline: true }

describe('Airtable persisted view settings and operation history', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('persists complete view configuration and supports undo/redo after a reload', async () => {
    const values = new Map<string, string>()
    vi.stubGlobal('window', {
      localStorage: {
        getItem: (key: string) => values.get(key) ?? null,
        setItem: (key: string, value: string) => values.set(key, value),
        removeItem: (key: string) => values.delete(key),
      },
      dispatchEvent: () => true,
    })

    const tableId = await executeAirtableOperation(context, 'create_at_table', {
      p_base_id: baseId,
      p_name: 'Bookings',
      p_batch_id: batchId,
    }, baseId)
    const config = {
      filters: {
        logic: 'AND',
        rules: [{ fieldId: 'field-date', operator: 'اليوم', value: '' }],
        groups: [{ id: 'group-1', logic: 'OR', rules: [], groups: [] }],
      },
      sorts: [{ fieldId: 'field-date', direction: 'desc' }],
      groups: ['field-status', 'field-date'],
      colorConfig: { fieldId: 'field-status' },
      hiddenFieldIds: ['field-notes'],
      fieldOrder: ['field-name', 'field-date'],
      fieldWidths: { 'field-name': 240, 'field-date': 180 },
      rowHeight: 'واسع',
      frozenFieldIds: ['field-name'],
      summaryByField: { 'field-date': 'الممتلئ' },
    }
    const viewId = await executeAirtableOperation(context, 'create_at_view', {
      p_table_id: tableId,
      p_name: 'جدول',
      p_view_type: 'grid',
      p_config: config,
      p_batch_id: batchId,
    }, baseId)
    const updatedConfig = {
      ...config,
      hiddenFieldIds: ['field-notes', 'field-email'],
      rowHeight: 'متوسط',
    }
    await executeAirtableOperation(context, 'update_at_view', {
      p_view_id: viewId,
      p_name: 'جدول',
      p_view_type: 'grid',
      p_config: updatedConfig,
      p_position: 'a0',
      p_is_personal: false,
      p_is_locked: false,
      p_batch_id: batchId,
    }, baseId)

    const reloaded = await loadAirtableSnapshot(context)
    expect(reloaded.views[0]).toMatchObject({ table_id: tableId, config: updatedConfig })

    await undoAirtableOperation(context, baseId)
    expect(await loadAirtableSnapshot(context)).toMatchObject({ tables: [], views: [] })
    await redoAirtableOperation(context, baseId)
    expect((await loadAirtableSnapshot(context)).views[0]).toMatchObject({ config: updatedConfig })
  })

  it('creates a protected primary field with every empty table', async () => {
    const values = new Map<string, string>()
    vi.stubGlobal('window', {
      localStorage: {
        getItem: (key: string) => values.get(key) ?? null,
        setItem: (key: string, value: string) => values.set(key, value),
        removeItem: (key: string) => values.delete(key),
      },
      dispatchEvent: () => true,
    })

    const tableId = await executeAirtableOperation(context, 'create_at_table', {
      p_base_id: baseId,
      p_name: 'Empty',
    }, baseId)
    const snapshot = await loadAirtableSnapshot(context)
    const [primaryField] = snapshot.fields.filter((field) => field.table_id === tableId)
    expect(primaryField).toMatchObject({
      name: 'الاسم',
      field_type: 'single_line_text',
      is_primary: true,
    })
    expect(primaryField.position).toMatch(/^[0-9A-Za-z]{12}$/)

    await expect(executeAirtableOperation(context, 'delete_at_field', {
      p_field_id: String(primaryField.id),
    }, baseId)).rejects.toThrow('PRIMARY_FIELD_CANNOT_BE_DELETED')
    await expect(executeAirtableOperation(context, 'update_at_field', {
      p_field_id: String(primaryField.id),
      p_name: 'الاسم',
      p_description: null,
      p_field_type: 'single_line_text',
      p_options: {},
      p_default_value: null,
      p_is_primary: true,
      p_position: 'a1',
    }, baseId)).rejects.toThrow('PRIMARY_FIELD_CANNOT_BE_MOVED')
    await expect(executeAirtableOperation(context, 'create_at_view', {
      p_table_id: tableId,
      p_name: 'Grid',
      p_view_type: 'grid',
      p_config: { hiddenFieldIds: [primaryField.id] },
    }, baseId)).rejects.toThrow('PRIMARY_FIELD_CANNOT_BE_HIDDEN')

    await undoAirtableOperation(context, baseId)
    expect(await loadAirtableSnapshot(context)).toMatchObject({ tables: [], fields: [] })
    await redoAirtableOperation(context, baseId)
    expect((await loadAirtableSnapshot(context)).fields).toContainEqual(primaryField)
  })

  it('creates and reloads another field after the valid primary field position', async () => {
    const values = new Map<string, string>()
    vi.stubGlobal('window', {
      localStorage: {
        getItem: (key: string) => values.get(key) ?? null,
        setItem: (key: string, value: string) => values.set(key, value),
        removeItem: (key: string) => values.delete(key),
      },
      dispatchEvent: () => true,
    })

    const tableId = await executeAirtableOperation(context, 'create_at_table', {
      p_base_id: baseId,
      p_name: 'Fields',
    }, baseId)
    const fieldId = await executeAirtableOperation(context, 'create_at_field', {
      p_table_id: tableId,
      p_name: 'الهاتف',
      p_field_type: 'phone',
    }, baseId)
    const reloaded = await loadAirtableSnapshot(context)
    expect(reloaded.fields.find((field) => field.id === fieldId)).toMatchObject({
      table_id: tableId,
      name: 'الهاتف',
      field_type: 'phone',
      is_primary: false,
    })
  })

  it('repairs legacy offline tables with no fields and keeps the primary field across reloads', async () => {
    const values = new Map<string, string>()
    vi.stubGlobal('window', {
      localStorage: {
        getItem: (key: string) => values.get(key) ?? null,
        setItem: (key: string, value: string) => values.set(key, value),
        removeItem: (key: string) => values.delete(key),
      },
      dispatchEvent: () => true,
    })
    const tableId = await executeAirtableOperation(context, 'create_at_table', {
      p_base_id: baseId,
      p_name: 'Legacy',
    }, baseId)
    const storageKey = [...values.keys()].find((key) => key.endsWith(':store:v1'))
    expect(storageKey).toBeDefined()
    const stored = JSON.parse(values.get(storageKey as string) ?? '{}') as { tables: unknown[]; fields: unknown[] }
    stored.fields = []
    values.set(storageKey as string, JSON.stringify(stored))

    const repaired = await loadAirtableSnapshot(context)
    const [primary] = repaired.fields.filter((field) => field.table_id === tableId)
    expect(primary).toMatchObject({ name: 'الاسم', field_type: 'single_line_text', is_primary: true })
    expect((await loadAirtableSnapshot(context)).fields.filter((field) => field.table_id === tableId)).toHaveLength(1)
  })

  it('persists record notes, comments, and call activities across snapshot reloads', async () => {
    const values = new Map<string, string>()
    vi.stubGlobal('window', {
      localStorage: {
        getItem: (key: string) => values.get(key) ?? null,
        setItem: (key: string, value: string) => values.set(key, value),
        removeItem: (key: string) => values.delete(key),
      },
      dispatchEvent: () => true,
    })

    const tableId = await executeAirtableOperation(context, 'create_at_table', {
      p_base_id: baseId,
      p_name: 'Contacts',
    }, baseId)
    const recordId = await executeAirtableOperation(context, 'create_at_record', {
      p_table_id: tableId,
      p_cells: {},
    }, baseId)
    await executeAirtableOperation(context, 'create_at_record_activity', {
      p_base_id: baseId,
      p_record_id: recordId,
      p_activity_type: 'note',
      p_body: 'موعد متابعة',
    }, baseId)
    await executeAirtableOperation(context, 'create_at_record_activity', {
      p_base_id: baseId,
      p_record_id: recordId,
      p_activity_type: 'call',
      p_body: 'تم الاتصال',
    }, baseId)
    await executeAirtableOperation(context, 'create_at_record_comment', {
      p_base_id: baseId,
      p_record_id: recordId,
      p_body: 'تعليق محفوظ',
    }, baseId)

    const reloaded = await loadAirtableSnapshot(context)
    expect(reloaded.comments
      .filter((comment) => comment.record_id === recordId)
      .map((comment) => [comment.activity_type, comment.body]))
      .toEqual([
        ['note', 'موعد متابعة'],
        ['call', 'تم الاتصال'],
        ['comment', 'تعليق محفوظ'],
      ])
  })

  it('creates an empty linked CRM template and a deals Kanban view in one operation', async () => {
    const values = new Map<string, string>()
    vi.stubGlobal('window', {
      localStorage: {
        getItem: (key: string) => values.get(key) ?? null,
        setItem: (key: string, value: string) => values.set(key, value),
        removeItem: (key: string) => values.delete(key),
      },
      dispatchEvent: () => true,
    })

    const rawResult = await executeAirtableOperation(context, 'create_at_crm_template', {
      p_base_id: baseId,
    }, baseId)
    const result = crmTemplateResultSchema.parse(JSON.parse(rawResult))
    const snapshot = await loadAirtableSnapshot(context)
    expect(snapshot.tables.filter((table) => table.base_id === baseId).map((table) => table.name))
      .toEqual(['جهات الاتصال', 'الشركات', 'الصفقات'])
    expect(snapshot.records).toHaveLength(0)
    expect(snapshot.views.find((view) => view.id === result.dealsKanbanViewId))
      .toMatchObject({ table_id: result.dealsTableId, view_type: 'kanban' })
    expect(snapshot.fields.find((field) => field.id === result.contactLinkFieldId)?.options)
      .toMatchObject({ linkedTableId: result.contactsTableId, cardinality: 'one' })
    expect(snapshot.fields.find((field) => field.id === result.companyLinkFieldId)?.options)
      .toMatchObject({ linkedTableId: result.companiesTableId, cardinality: 'one' })
    await expect(executeAirtableOperation(context, 'create_at_crm_template', {
      p_base_id: baseId,
    }, baseId)).rejects.toThrow('CRM_TEMPLATE_ALREADY_EXISTS')
  })
})
