import { z } from 'zod'
import { callP2Api } from '../p2/live'
import { fractionalIndexBetween } from './fractionalIndex'
import { airtableRpcArguments, type AirtableRpcOperation } from './schemas'

const rowSchema = z.record(z.string(), z.unknown())
const snapshotSchema = z.object({
  workspaces: z.array(rowSchema),
  bases: z.array(rowSchema),
  tables: z.array(rowSchema),
  fields: z.array(rowSchema),
  records: z.array(rowSchema),
  views: z.array(rowSchema),
  operations: z.array(rowSchema).optional(),
  comments: z.array(rowSchema).default([]),
})

export type AirtableSnapshot = z.infer<typeof snapshotSchema>

export type AirtableStoreContext = {
  organizationId: string | null
  accessToken: string | null
  offline: boolean
}

const OFFLINE_STORAGE_KEY = 'command-system:airtable:store:v1'
const OFFLINE_INTERFACES_KEY = 'command-system:airtable:interfaces:v1'
const HISTORY_STORAGE_PREFIX = 'command-system:airtable:history:v1:'
const BATCHED_OPERATIONS = new Set<AirtableRpcOperation>([
  'create_at_table', 'update_at_table', 'create_at_field', 'update_at_field',
  'create_at_record', 'patch_at_record_cells', 'set_at_record_links', 'delete_at_record', 'restore_at_record',
  'create_at_view', 'update_at_view',
  'create_at_form', 'create_at_snapshot',
  'create_at_crm_template',
  'create_at_automation', 'update_at_automation',
])
const historyEntrySchema = z.object({
  batchId: z.string().uuid(),
  before: snapshotSchema.optional(),
  after: snapshotSchema.optional(),
})
const historySchema = z.object({
  undo: z.array(historyEntrySchema),
  redo: z.array(historyEntrySchema),
})

type OperationHistory = z.infer<typeof historySchema>

function historyKey(baseId: string): string {
  return `${HISTORY_STORAGE_PREFIX}${encodeURIComponent(baseId)}`
}

function readHistory(baseId: string): OperationHistory {
  const stored = window.localStorage.getItem(historyKey(baseId))
  if (!stored) return { undo: [], redo: [] }
  let decoded: unknown
  try {
    decoded = JSON.parse(stored) as unknown
  } catch {
    throw new Error('AIRTABLE_HISTORY_INVALID')
  }
  const parsed = historySchema.safeParse(decoded)
  if (!parsed.success) throw new Error('AIRTABLE_HISTORY_INVALID')
  return parsed.data
}

function writeHistory(baseId: string, history: OperationHistory): void {
  window.localStorage.setItem(historyKey(baseId), JSON.stringify(history))
}

function publishHistoryState(baseId: string): void {
  if (typeof window === 'undefined') return
  window.dispatchEvent(new CustomEvent('airtable:history-state', {
    detail: { baseId, ...readAirtableHistoryState(baseId) },
  }))
}

export function emptyAirtableSnapshot(): AirtableSnapshot {
  return { workspaces: [], bases: [], tables: [], fields: [], records: [], views: [], comments: [] }
}

function readOfflineSnapshot(): AirtableSnapshot {
  const raw = window.localStorage.getItem(OFFLINE_STORAGE_KEY)
  if (!raw) return emptyAirtableSnapshot()
  let decoded: unknown
  try {
    decoded = JSON.parse(raw) as unknown
  } catch {
    throw new Error('AIRTABLE_LOCAL_DATA_INVALID')
  }
  const parsed = snapshotSchema.safeParse(decoded)
  if (!parsed.success) throw new Error('AIRTABLE_LOCAL_DATA_INVALID')
  return parsed.data
}

function writeOfflineSnapshot(snapshot: AirtableSnapshot): void {
  window.localStorage.setItem(OFFLINE_STORAGE_KEY, JSON.stringify(snapshot))
}

const interfaceSchema = z.object({
  id: z.string(),
  organization_id: z.string(),
  base_id: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  layout: z.enum(['list','gallery','kanban','calendar','timeline','record_review','dashboard','form','overview','blank']),
  table_id: z.string().nullable(),
  config: z.record(z.string(), z.unknown()),
  allowed_roles: z.array(z.enum(['owner','creator','editor','commenter','read_only'])),
  status: z.enum(['draft','published']),
  published_at: z.string().nullable(),
  created_by: z.string().nullable(),
  created_at: z.string(),
  updated_at: z.string(),
})

export type AirtableInterface = z.infer<typeof interfaceSchema>

function readOfflineInterfaces(): AirtableInterface[] {
  const raw = window.localStorage.getItem(OFFLINE_INTERFACES_KEY)
  if (!raw) return []
  let decoded: unknown
  try {
    decoded = JSON.parse(raw) as unknown
  } catch {
    throw new Error('AIRTABLE_LOCAL_INTERFACES_INVALID')
  }
  const parsed = interfaceSchema.array().safeParse(decoded)
  if (!parsed.success) throw new Error('AIRTABLE_LOCAL_INTERFACES_INVALID')
  return parsed.data
}

function writeOfflineInterfaces(interfaces: AirtableInterface[]): void {
  window.localStorage.setItem(OFFLINE_INTERFACES_KEY, JSON.stringify(interfaces))
}

function requiredString(args: Record<string, unknown>, key: string): string {
  const value = args[key]
  if (typeof value !== 'string' || value.length === 0) throw new Error('INVALID_AIRTABLE_ARGUMENT')
  return value
}

function optionalString(args: Record<string, unknown>, key: string, fallback: string | (() => string)): string {
  const value = args[key]
  return typeof value === 'string' ? value : typeof fallback === 'function' ? fallback() : fallback
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function findRow(rows: Record<string, unknown>[], id: string): Record<string, unknown> {
  const row = rows.find((item) => item.id === id)
  if (!row) throw new Error('AIRTABLE_ITEM_NOT_FOUND')
  return row
}

function assertPrimaryFieldVisible(snapshot: AirtableSnapshot, tableId: string, config: unknown): void {
  const primaryField = snapshot.fields.find((field) => field.table_id === tableId && field.is_primary === true)
  if (!primaryField || !isRecord(config)) return
  const hiddenIds = [
    ...(Array.isArray(config.hiddenFieldIds) ? config.hiddenFieldIds : []),
    ...(Array.isArray(config.hiddenFields) ? config.hiddenFields : []),
  ]
  if (hiddenIds.includes(primaryField.id)) throw new Error('PRIMARY_FIELD_CANNOT_BE_HIDDEN')
}

function applyOfflineOperation(
  snapshot: AirtableSnapshot,
  operation: AirtableRpcOperation,
  args: Record<string, unknown>,
  organizationId: string,
): string {
  const now = new Date().toISOString()
  const id = () => crypto.randomUUID()
  const result = (() => {
    switch (operation) {
      case 'create_at_workspace': {
        const newId = id()
        snapshot.workspaces.push({ id: newId, organization_id: organizationId, name: requiredString(args, 'p_name'), created_at: now })
        return newId
      }
      case 'update_at_workspace': {
        const row = findRow(snapshot.workspaces, requiredString(args, 'p_workspace_id'))
        row.name = requiredString(args, 'p_name')
        return String(row.id)
      }
      case 'delete_at_workspace': {
        const workspaceId = requiredString(args, 'p_workspace_id')
        if (snapshot.bases.some((base) => base.workspace_id === workspaceId)) throw new Error('WORKSPACE_NOT_EMPTY')
        snapshot.workspaces = snapshot.workspaces.filter((row) => row.id !== workspaceId)
        return workspaceId
      }
      case 'create_at_base': {
        const newId = id()
        snapshot.bases.push({
          id: newId, organization_id: organizationId, workspace_id: requiredString(args, 'p_workspace_id'),
          name: requiredString(args, 'p_name'), icon: optionalString(args, 'p_icon', 'grid'),
          color: optionalString(args, 'p_color', '#00d4ff'), default_currency: optionalString(args, 'p_default_currency', 'SAR'),
          created_at: now, updated_at: now,
        })
        return newId
      }
      case 'update_at_base': {
        const row = findRow(snapshot.bases, requiredString(args, 'p_base_id'))
        Object.assign(row, {
          name: requiredString(args, 'p_name'), icon: requiredString(args, 'p_icon'),
          color: requiredString(args, 'p_color'), default_currency: requiredString(args, 'p_default_currency'), updated_at: now,
        })
        return String(row.id)
      }
      case 'delete_at_base': {
        const baseId = requiredString(args, 'p_base_id')
        if (snapshot.tables.some((table) => table.base_id === baseId)) throw new Error('BASE_NOT_EMPTY')
        snapshot.bases = snapshot.bases.filter((row) => row.id !== baseId)
        return baseId
      }
      case 'create_at_table': {
        const baseId = requiredString(args, 'p_base_id')
        const position = optionalString(args, 'p_position', () => fractionalIndexBetween(
          snapshot.tables.filter((table) => table.base_id === baseId).at(-1)?.position as string | undefined ?? null,
          null,
        ))
        const newId = id()
        snapshot.tables.push({
          id: newId, organization_id: organizationId, base_id: baseId, name: requiredString(args, 'p_name'),
          description: null, icon: 'table', color: '#00d4ff', position, is_hidden: false,
          deleted_at: null, created_at: now, updated_at: now,
        })
        snapshot.fields.push({
          id: id(), organization_id: organizationId, table_id: newId,
          name: 'الاسم', field_type: 'single_line_text', description: null, options: {},
          default_value: null, is_primary: true, position: fractionalIndexBetween(null, null), created_at: now, updated_at: now,
        })
        return newId
      }
      case 'create_at_crm_template': {
        const baseId = requiredString(args, 'p_base_id')
        const names = ['جهات الاتصال', 'الشركات', 'الصفقات']
        if (snapshot.tables.some((table) => table.base_id === baseId && table.deleted_at == null && names.includes(String(table.name)))) {
          throw new Error('CRM_TEMPLATE_ALREADY_EXISTS')
        }
        const tablePosition = () => {
          const positions = snapshot.tables
            .filter((table) => table.base_id === baseId && table.deleted_at == null)
            .map((table) => typeof table.position === 'string' ? table.position : '')
          return `${positions.sort().at(-1) ?? ''}z`
        }
        const createTable = (name: string) => {
          const tableId = id()
          snapshot.tables.push({
            id: tableId, organization_id: organizationId, base_id: baseId, name,
            description: null, icon: 'table', color: '#00d4ff', position: tablePosition(),
            is_hidden: false, deleted_at: null, created_at: now, updated_at: now,
          })
          const primaryId = id()
          snapshot.fields.push({
            id: primaryId, organization_id: organizationId, table_id: tableId,
            name: 'الاسم', field_type: 'single_line_text', description: null, options: {},
            default_value: null, is_primary: true, position: 'a0', created_at: now, updated_at: now,
          })
          return { tableId, primaryId }
        }
        const createField = (
          tableId: string,
          name: string,
          fieldType: string,
          position: string,
          options: Record<string, unknown> = {},
        ) => {
          const fieldId = id()
          snapshot.fields.push({
            id: fieldId, organization_id: organizationId, table_id: tableId, name,
            field_type: fieldType, description: null, options, default_value: null,
            is_primary: false, position, created_at: now, updated_at: now,
          })
          return fieldId
        }
        const contacts = createTable(names[0])
        const companies = createTable(names[1])
        const deals = createTable(names[2])
        for (const [tableId, statusChoices] of [
          [contacts.tableId, 'جديد, مؤهل, عميل, غير نشط'],
          [companies.tableId, 'محتملة, نشطة, غير نشطة'],
        ]) {
          createField(tableId, 'الهاتف', 'phone', 'b0')
          createField(tableId, 'الحالة', 'single_select', 'c0', { choices: statusChoices })
          createField(tableId, 'المسؤول', 'single_line_text', 'd0')
          createField(tableId, 'ملاحظات', 'long_text', 'e0')
        }
        createField(deals.tableId, 'القيمة', 'currency', 'b0', { currency: 'SAR' })
        const stageFieldId = createField(deals.tableId, 'المرحلة', 'single_select', 'c0', {
          choices: 'جديدة, مؤهلة, عرض, فائزة, خاسرة',
        })
        createField(deals.tableId, 'المسؤول', 'single_line_text', 'd0')
        createField(deals.tableId, 'النشاط التالي', 'date_time', 'e0', { includeTime: true })
        const contactLinkFieldId = createField(deals.tableId, 'جهة الاتصال', 'linked_record', 'f0', {
          linkedTableId: contacts.tableId, cardinality: 'one', allowMany: false,
        })
        const companyLinkFieldId = createField(deals.tableId, 'الشركة', 'linked_record', 'g0', {
          linkedTableId: companies.tableId, cardinality: 'one', allowMany: false,
        })
        const dealsViewId = id()
        snapshot.views.push({
          id: dealsViewId, organization_id: organizationId, table_id: deals.tableId,
          name: 'الصفقات حسب المرحلة', view_type: 'kanban',
          config: { groupFieldId: stageFieldId, cardTitleFieldId: deals.primaryId },
          position: 'b0', is_personal: false, is_locked: false, created_by: null,
          created_at: now, updated_at: now,
        })
        return JSON.stringify({
          contactsTableId: contacts.tableId,
          companiesTableId: companies.tableId,
          dealsTableId: deals.tableId,
          dealsKanbanViewId: dealsViewId,
          dealStageFieldId: stageFieldId,
          dealNameFieldId: deals.primaryId,
          contactLinkFieldId,
          companyLinkFieldId,
        })
      }
      case 'update_at_table': {
        const row = findRow(snapshot.tables, requiredString(args, 'p_table_id'))
        Object.assign(row, {
          name: requiredString(args, 'p_name'), description: args.p_description,
          position: requiredString(args, 'p_position'), is_hidden: args.p_is_hidden, updated_at: now,
        })
        return String(row.id)
      }
      case 'delete_at_table':
      case 'restore_at_table': {
        const row = findRow(snapshot.tables, requiredString(args, 'p_table_id'))
        row.deleted_at = operation === 'delete_at_table' ? now : null
        row.updated_at = now
        return String(row.id)
      }
      case 'create_at_field': {
        const tableId = requiredString(args, 'p_table_id')
        const relatedFields = snapshot.fields.filter((field) => field.table_id === tableId)
        if (args.p_is_primary === true && relatedFields.some((field) => field.is_primary === true)) {
          throw new Error('PRIMARY_FIELD_EXISTS')
        }
        const position = optionalString(args, 'p_position', () => fractionalIndexBetween(
          relatedFields.at(-1)?.position as string | undefined ?? null, null,
        ))
        const newId = id()
        snapshot.fields.push({
          id: newId, organization_id: organizationId, table_id: tableId, name: requiredString(args, 'p_name'),
          field_type: requiredString(args, 'p_field_type'), description: args.p_description ?? null,
          options: args.p_options ?? {}, default_value: args.p_default_value ?? null,
          is_primary: args.p_is_primary ?? false, position, created_at: now, updated_at: now,
        })
        return newId
      }
      case 'update_at_field': {
        const row = findRow(snapshot.fields, requiredString(args, 'p_field_id'))
        if (row.is_primary === true && args.p_is_primary !== true) {
          throw new Error('PRIMARY_FIELD_CANNOT_BE_DEMOTED')
        }
        if (row.is_primary === true && args.p_position !== row.position) {
          throw new Error('PRIMARY_FIELD_CANNOT_BE_MOVED')
        }
        if (row.is_primary !== true && args.p_is_primary === true
          && snapshot.fields.some((field) => field.table_id === row.table_id && field.is_primary === true)) {
          throw new Error('PRIMARY_FIELD_EXISTS')
        }
        Object.assign(row, {
          name: requiredString(args, 'p_name'),
          description: args.p_description ?? null,
          field_type: requiredString(args, 'p_field_type'),
          options: args.p_options ?? {},
          default_value: args.p_default_value ?? null,
          is_primary: args.p_is_primary ?? false,
          position: requiredString(args, 'p_position'),
          updated_at: now,
        })
        return String(row.id)
      }
      case 'delete_at_field': {
        const fieldId = requiredString(args, 'p_field_id')
        if (findRow(snapshot.fields, fieldId).is_primary === true) {
          throw new Error('PRIMARY_FIELD_CANNOT_BE_DELETED')
        }
        snapshot.fields = snapshot.fields.filter((row) => row.id !== fieldId)
        return fieldId
      }
      case 'create_at_record': {
        const tableId = requiredString(args, 'p_table_id')
        const relatedRecords = snapshot.records.filter((row) => row.table_id === tableId)
        const position = optionalString(args, 'p_position', () => fractionalIndexBetween(
          relatedRecords.at(-1)?.position as string | undefined ?? null, null,
        ))
        const newId = id()
        snapshot.records.push({
          id: newId, organization_id: organizationId, table_id: tableId,
          cells: args.p_cells ?? {}, position, autonumber: relatedRecords.length + 1,
          created_at: now, updated_at: now, created_by: null, updated_by: null, deleted_at: null,
        })
        return newId
      }
      case 'patch_at_record_cells': {
        const row = findRow(snapshot.records, requiredString(args, 'p_record_id'))
        const cells = row.cells
        if (typeof cells !== 'object' || cells === null || Array.isArray(cells)) throw new Error('AIRTABLE_LOCAL_DATA_INVALID')
        row.cells = { ...cells, ...(args.p_patch as Record<string, unknown>) }
        row.updated_at = now
        return String(row.id)
      }
      case 'set_at_record_links': {
        const recordId = requiredString(args, 'p_record_id')
        const fieldId = requiredString(args, 'p_field_id')
        const source = findRow(snapshot.records, recordId)
        const field = findRow(snapshot.fields, fieldId)
        const sourceTable = findRow(snapshot.tables, String(source.table_id))
        const options = isRecord(field.options) ? field.options : {}
        const targetTableId = requiredString(options, 'linkedTableId')
        const targetTable = findRow(snapshot.tables, targetTableId)
        if (field.table_id !== source.table_id || field.field_type !== 'linked_record'
          || targetTable.base_id !== sourceTable.base_id) throw new Error('LINK_TARGET_TABLE_INVALID')
        const ids = args.p_linked_record_ids
        if (!Array.isArray(ids) || ids.some((id) => typeof id !== 'string') || new Set(ids).size !== ids.length) {
          throw new Error('INVALID_LINKED_RECORDS')
        }
        const sourceAllowMany = options.allowMany !== false
        if (!sourceAllowMany && ids.length > 1) throw new Error('LINK_FIELD_SINGLE_VALUE')
        const targets = ids.map((id) => findRow(snapshot.records, String(id)))
        if (targets.some((row) => row.table_id !== targetTableId || row.deleted_at != null)) {
          throw new Error('LINK_TARGET_RECORD_INVALID')
        }
        const inverseFieldId = typeof options.inverseFieldId === 'string' ? options.inverseFieldId : ''
        const inverseField = inverseFieldId ? findRow(snapshot.fields, inverseFieldId) : null
        const inverseOptions = inverseField && isRecord(inverseField.options) ? inverseField.options : {}
        if (inverseField && (inverseField.table_id !== targetTableId || inverseField.field_type !== 'linked_record'
          || inverseOptions.linkedTableId !== source.table_id)) throw new Error('LINK_INVERSE_FIELD_INVALID')
        const inverseAllowMany = inverseOptions.allowMany !== false
        const readIds = (row: Record<string, unknown>, relationFieldId: string): string[] => {
          const cells = isRecord(row.cells) ? row.cells : {}
          const value = cells[relationFieldId]
          return Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string')
            : typeof value === 'string' && value ? [value] : []
        }
        if (inverseField && !inverseAllowMany && targets.some((row) =>
          readIds(row, inverseFieldId).some((id) => id !== recordId))) throw new Error('LINK_TARGET_ALREADY_ASSIGNED')
        const oldIds = readIds(source, fieldId)
        const sourceValue = sourceAllowMany ? ids : ids[0] ?? null
        const sourceCells = isRecord(source.cells) ? source.cells : {}
        source.cells = { ...sourceCells, [fieldId]: sourceValue }
        source.updated_at = now
        if (inverseField) {
          for (const targetId of new Set([...oldIds, ...ids])) {
            const target = findRow(snapshot.records, targetId)
            const targetCells = isRecord(target.cells) ? target.cells : {}
            let inverseIds = readIds(target, inverseFieldId).filter((id) => id !== recordId)
            if (ids.includes(targetId)) inverseIds = [...inverseIds, recordId]
            if (!inverseAllowMany && inverseIds.length > 1) throw new Error('LINK_INVERSE_SINGLE_VALUE')
            target.cells = {
              ...targetCells,
              [inverseFieldId]: inverseAllowMany ? inverseIds : inverseIds[0] ?? null,
            }
            target.updated_at = now
          }
        }
        return recordId
      }
      case 'delete_at_record':
      case 'restore_at_record': {
        const row = findRow(snapshot.records, requiredString(args, 'p_record_id'))
        row.deleted_at = operation === 'delete_at_record' ? now : null
        row.updated_at = now
        return String(row.id)
      }
      case 'create_at_view': {
        assertPrimaryFieldVisible(snapshot, requiredString(args, 'p_table_id'), args.p_config)
        const newId = id()
        snapshot.views.push({
          id: newId, organization_id: organizationId, table_id: requiredString(args, 'p_table_id'),
          name: requiredString(args, 'p_name'), view_type: requiredString(args, 'p_view_type'),
          config: args.p_config ?? {}, position: optionalString(args, 'p_position', 'a0'),
          is_personal: args.p_is_personal ?? false, is_locked: args.p_is_locked ?? false, created_at: now, updated_at: now,
        })
        return newId
      }
      case 'update_at_view': {
        const row = findRow(snapshot.views, requiredString(args, 'p_view_id'))
        assertPrimaryFieldVisible(snapshot, String(row.table_id), args.p_config)
        Object.assign(row, {
          name: requiredString(args, 'p_name'),
          view_type: requiredString(args, 'p_view_type'),
          config: args.p_config ?? {},
          position: requiredString(args, 'p_position'),
          is_personal: args.p_is_personal ?? false,
          is_locked: args.p_is_locked ?? false,
          updated_at: now,
        })
        return String(row.id)
      }
      case 'delete_at_view': {
        const viewId = requiredString(args, 'p_view_id')
        snapshot.views = snapshot.views.filter((row) => row.id !== viewId)
        return viewId
      }
      case 'create_at_form': {
        return id()
      }
      case 'create_at_record_comment':
      case 'create_at_record_activity': {
        const recordId = requiredString(args, 'p_record_id')
        const record = findRow(snapshot.records, recordId)
        if (record.deleted_at != null) throw new Error('RECORD_NOT_FOUND')
        const activityType = operation === 'create_at_record_comment'
          ? 'comment'
          : requiredString(args, 'p_activity_type')
        const commentId = id()
        snapshot.comments.push({
          id: commentId,
          organization_id: organizationId,
          base_id: requiredString(args, 'p_base_id'),
          record_id: recordId,
          body: requiredString(args, 'p_body'),
          activity_type: activityType,
          author_id: null,
          created_at: now,
          deleted_at: null,
        })
        return commentId
      }
      case 'submit_at_public_form': {
        const tableId = typeof args.p_table_id === 'string' ? args.p_table_id : ''
        if (!tableId) throw new Error('AIRTABLE_LOCAL_FORM_TARGET_REQUIRED')
        const recordId = id()
        snapshot.records.push({
          id: recordId, organization_id: organizationId, table_id: tableId,
          cells: isRecord(args.p_cells) ? args.p_cells : {}, position: 'a0',
          autonumber: snapshot.records.filter((row) => row.table_id === tableId).length + 1,
          created_at: now, updated_at: now, created_by: null, updated_by: null, deleted_at: null,
        })
        return recordId
      }
      case 'add_at_base_member':
      case 'create_at_snapshot':
      case 'restore_at_snapshot':
      case 'run_at_automation':
      case 'create_at_invite':
      case 'create_at_view_share':
      case 'create_at_automation':
      case 'update_at_automation': {
        return id()
      }
      case 'create_at_interface': {
        const row: AirtableInterface = {
          id: id(),
          organization_id: organizationId,
          base_id: requiredString(args, 'p_base_id'),
          name: requiredString(args, 'p_name'),
          description: typeof args.p_description === 'string' ? args.p_description : null,
          layout: args.p_layout as AirtableInterface['layout'],
          table_id: typeof args.p_table_id === 'string' ? args.p_table_id : null,
          config: isRecord(args.p_config) ? args.p_config : {},
          allowed_roles: Array.isArray(args.p_allowed_roles) ? args.p_allowed_roles as AirtableInterface['allowed_roles'] : ['owner','creator','editor','commenter','read_only'],
          status: 'draft',
          published_at: null,
          created_by: null,
          created_at: now,
          updated_at: now,
        }
        writeOfflineInterfaces([...readOfflineInterfaces(), row])
        return row.id
      }
      case 'update_at_interface': {
        const interfaceId = requiredString(args, 'p_interface_id')
        const rows = readOfflineInterfaces()
        const row = rows.find((item) => item.id === interfaceId)
        if (!row) throw new Error('INTERFACE_NOT_FOUND')
        Object.assign(row, {
          name: requiredString(args, 'p_name'),
          description: typeof args.p_description === 'string' ? args.p_description : null,
          layout: args.p_layout,
          table_id: typeof args.p_table_id === 'string' ? args.p_table_id : null,
          config: isRecord(args.p_config) ? args.p_config : {},
          allowed_roles: args.p_allowed_roles,
          updated_at: now,
        })
        writeOfflineInterfaces(rows)
        return row.id
      }
      case 'publish_at_interface': {
        const interfaceId = requiredString(args, 'p_interface_id')
        const rows = readOfflineInterfaces()
        const row = rows.find((item) => item.id === interfaceId)
        if (!row) throw new Error('INTERFACE_NOT_FOUND')
        row.status = args.p_publish === true ? 'published' : 'draft'
        row.published_at = row.status === 'published' ? now : null
        row.updated_at = now
        writeOfflineInterfaces(rows)
        return row.id
      }
      case 'list_at_interfaces':
        return JSON.stringify(readOfflineInterfaces().filter((row) => row.base_id === args.p_base_id))
      case 'list_at_api_tokens':
      case 'list_at_webhooks':
      case 'list_at_webhook_deliveries':
        return JSON.stringify([])
      case 'create_at_api_token':
      case 'revoke_at_api_token':
      case 'create_at_webhook':
      case 'update_at_webhook_status':
      case 'create_at_ai_agent_run':
      case 'apply_at_omni_batch':
        throw new Error('OFFLINE_API_CONFIGURATION_REQUIRED')
      case 'undo_at_operation_batch':
      case 'redo_at_operation_batch':
        throw new Error('OFFLINE_HISTORY_NOT_AVAILABLE')
    }
  })()
  writeOfflineSnapshot(snapshot)
  return result
}

export async function loadAirtableSnapshot(context: AirtableStoreContext): Promise<AirtableSnapshot> {
  if (context.organizationId && context.accessToken) {
    const raw = await callP2Api<unknown>('/api/airtable/snapshot', context.accessToken, {
      organizationId: context.organizationId,
    })
    const parsed = snapshotSchema.safeParse(raw)
    if (!parsed.success) throw new Error('AIRTABLE_SNAPSHOT_INVALID')
    return parsed.data
  }
  if (!context.offline) throw new Error('AIRTABLE_SESSION_REQUIRED')
  const snapshot = readOfflineSnapshot()
  const missingPrimaryFields = snapshot.tables.filter((table) =>
    table.deleted_at == null
    && !snapshot.fields.some((field) => field.table_id === table.id),
  )
  if (missingPrimaryFields.length) {
    const now = new Date().toISOString()
    snapshot.fields.push(...missingPrimaryFields.map((table) => ({
      id: crypto.randomUUID(),
      organization_id: String(table.organization_id ?? context.organizationId ?? 'offline'),
      table_id: String(table.id),
      name: 'الاسم',
      field_type: 'single_line_text',
      description: null,
      options: {},
      default_value: null,
      is_primary: true,
      position: 'a0',
      created_at: now,
      updated_at: now,
    })))
    writeOfflineSnapshot(snapshot)
  }
  return snapshot
}

export async function loadAirtableInterfaces(
  context: AirtableStoreContext,
  baseId: string,
): Promise<AirtableInterface[]> {
  if (context.organizationId && context.accessToken) {
    const response = await callP2Api<{ result: unknown }>('/api/airtable/rpc', context.accessToken, {
      organizationId: context.organizationId,
      operation: 'list_at_interfaces',
      args: { p_base_id: baseId },
    })
    const parsed = interfaceSchema.array().safeParse(response.result)
    if (!parsed.success) throw new Error('AIRTABLE_INTERFACES_INVALID')
    return parsed.data
  }
  if (!context.offline) throw new Error('AIRTABLE_SESSION_REQUIRED')
  return readOfflineInterfaces().filter((row) => row.base_id === baseId)
}

export async function executeAirtableOperation(
  context: AirtableStoreContext,
  operation: AirtableRpcOperation,
  args: Record<string, unknown>,
  baseId?: string,
): Promise<string> {
  const tracked = BATCHED_OPERATIONS.has(operation) && Boolean(baseId)
  const batchId = tracked
    ? (typeof args.p_batch_id === 'string' ? args.p_batch_id : crypto.randomUUID())
    : undefined
  const operationArgs = batchId ? { ...args, p_batch_id: batchId } : args
  const parsedArgs = airtableRpcArguments[operation].safeParse(operationArgs)
  if (!parsedArgs.success) throw new Error('INVALID_AIRTABLE_ARGUMENT')
  const validatedArgs = parsedArgs.data
  if (context.organizationId && context.accessToken) {
    const result = await callP2Api<{ result: unknown }>('/api/airtable/rpc', context.accessToken, {
      organizationId: context.organizationId,
      operation,
      args: validatedArgs,
    })
    if (typeof result.result !== 'string') throw new Error('AIRTABLE_RPC_RESULT_INVALID')
    if (tracked && batchId && baseId) {
      const history = readHistory(baseId)
      if (history.undo.at(-1)?.batchId !== batchId) history.undo = [...history.undo, { batchId }].slice(-50)
      history.redo = []
      writeHistory(baseId, history)
      publishHistoryState(baseId)
    }
    return result.result
  }
  if (!context.offline) throw new Error('AIRTABLE_SESSION_REQUIRED')
  const parsed = snapshotSchema.safeParse(readOfflineSnapshot())
  if (!parsed.success) throw new Error('AIRTABLE_LOCAL_DATA_INVALID')
  const before = tracked ? snapshotSchema.parse(JSON.parse(JSON.stringify(parsed.data)) as unknown) : undefined
  const result = applyOfflineOperation(parsed.data, operation, validatedArgs, context.organizationId ?? 'offline')
  if (tracked && batchId && baseId && before) {
    const history = readHistory(baseId)
    const after = readOfflineSnapshot()
    const previous = history.undo.at(-1)
    history.undo = previous?.batchId === batchId
      ? [...history.undo.slice(0, -1), { ...previous, after }]
      : [...history.undo, { batchId, before, after }].slice(-50)
    history.redo = []
    writeHistory(baseId, history)
    publishHistoryState(baseId)
  }
  return result
}

export function readAirtableHistoryState(baseId: string): { canUndo: boolean; canRedo: boolean } {
  const history = readHistory(baseId)
  return { canUndo: history.undo.length > 0, canRedo: history.redo.length > 0 }
}

export function rememberAirtableUndoBatch(baseId: string, batchId: string): void {
  const history = readHistory(baseId)
  if (history.undo.at(-1)?.batchId !== batchId) {
    history.undo = [...history.undo, { batchId }].slice(-50)
  }
  history.redo = []
  writeHistory(baseId, history)
  publishHistoryState(baseId)
}

export async function undoAirtableOperation(context: AirtableStoreContext, baseId: string): Promise<void> {
  const history = readHistory(baseId)
  const entry = history.undo[history.undo.length - 1]
  if (!entry) return
  if (context.organizationId && context.accessToken) {
    await callP2Api('/api/airtable/rpc', context.accessToken, {
      organizationId: context.organizationId,
      operation: 'undo_at_operation_batch',
      args: { p_base_id: baseId, p_batch_id: entry.batchId },
    })
  } else if (context.offline && entry.before) {
    writeOfflineSnapshot(entry.before)
  } else if (!context.offline) {
    throw new Error('AIRTABLE_SESSION_REQUIRED')
  } else {
    throw new Error('AIRTABLE_HISTORY_IMAGE_MISSING')
  }
  history.undo = history.undo.slice(0, -1)
  history.redo = [...history.redo, entry].slice(-50)
  writeHistory(baseId, history)
  publishHistoryState(baseId)
}

export async function redoAirtableOperation(context: AirtableStoreContext, baseId: string): Promise<void> {
  const history = readHistory(baseId)
  const entry = history.redo[history.redo.length - 1]
  if (!entry) return
  if (context.organizationId && context.accessToken) {
    await callP2Api('/api/airtable/rpc', context.accessToken, {
      organizationId: context.organizationId,
      operation: 'redo_at_operation_batch',
      args: { p_base_id: baseId, p_batch_id: entry.batchId },
    })
  } else if (context.offline && entry.after) {
    writeOfflineSnapshot(entry.after)
  } else if (!context.offline) {
    throw new Error('AIRTABLE_SESSION_REQUIRED')
  } else {
    throw new Error('AIRTABLE_HISTORY_IMAGE_MISSING')
  }
  history.redo = history.redo.slice(0, -1)
  history.undo = [...history.undo, entry].slice(-50)
  writeHistory(baseId, history)
  publishHistoryState(baseId)
}
