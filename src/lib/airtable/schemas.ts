import { z } from 'zod'
import { AIRTABLE_FIELD_TYPES } from './fieldTypes'

const uuid = z.string().uuid()
const nullableText = z.string().max(4000).nullable()
const jsonObject = z.record(z.string(), z.unknown())

export const airtableRpcOperations = [
  'create_at_workspace',
  'update_at_workspace',
  'delete_at_workspace',
  'create_at_base',
  'update_at_base',
  'delete_at_base',
  'create_at_table',
  'update_at_table',
  'delete_at_table',
  'restore_at_table',
  'create_at_field',
  'update_at_field',
  'delete_at_field',
  'create_at_record',
  'patch_at_record_cells',
  'set_at_record_links',
  'delete_at_record',
  'restore_at_record',
  'create_at_view',
  'update_at_view',
  'delete_at_view',
  'undo_at_operation_batch',
  'redo_at_operation_batch',
  'create_at_form',
  'submit_at_public_form',
  'add_at_base_member',
  'create_at_record_comment',
  'create_at_record_activity',
  'create_at_snapshot',
  'restore_at_snapshot',
  'run_at_automation',
  'create_at_invite',
  'create_at_view_share',
  'create_at_automation',
  'update_at_automation',
  'create_at_crm_template',
  'list_at_interfaces',
  'create_at_interface',
  'update_at_interface',
  'publish_at_interface',
  'create_at_api_token',
  'revoke_at_api_token',
  'list_at_api_tokens',
  'create_at_webhook',
  'update_at_webhook_status',
  'list_at_webhooks',
  'list_at_webhook_deliveries',
  'create_at_ai_agent_run',
  'apply_at_omni_batch',
] as const

export type AirtableRpcOperation = typeof airtableRpcOperations[number]

const fieldType = z.enum(AIRTABLE_FIELD_TYPES.map(({ id }) => id) as [string, ...string[]])
export const omniOperationSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('table'),
    name: z.string().trim().min(1).max(120),
    fields: z.array(z.object({
      name: z.string().trim().min(1).max(120),
      fieldType,
      options: jsonObject.optional(),
    }).strict()).max(40).default([]),
  }).strict(),
  z.object({
    type: z.literal('field'),
    tableId: uuid,
    name: z.string().trim().min(1).max(120),
    fieldType,
    options: jsonObject.optional(),
  }).strict(),
  z.object({
    type: z.literal('view'),
    tableId: uuid,
    name: z.string().trim().min(1).max(120),
    viewType: z.string().trim().min(1).max(40),
    config: jsonObject.optional(),
  }).strict(),
  z.object({
    type: z.literal('record'),
    tableId: uuid,
    cells: jsonObject,
    explicitlyRequested: z.literal(true),
  }).strict(),
])
export type OmniOperation = z.infer<typeof omniOperationSchema>

export const airtableRpcArguments: Record<AirtableRpcOperation, z.ZodType<Record<string, unknown>>> = {
  create_at_workspace: z.object({ p_name: z.string().trim().min(1).max(120) }).strict(),
  update_at_workspace: z.object({ p_workspace_id: uuid, p_name: z.string().trim().min(1).max(120) }).strict(),
  delete_at_workspace: z.object({ p_workspace_id: uuid }).strict(),
  create_at_base: z.object({
    p_workspace_id: uuid, p_name: z.string().trim().min(1).max(120),
    p_icon: z.string().max(80).optional(), p_color: z.string().max(32).optional(),
    p_default_currency: z.string().length(3).optional(),
  }).strict(),
  update_at_base: z.object({
    p_base_id: uuid, p_name: z.string().trim().min(1).max(120), p_icon: z.string().max(80),
    p_color: z.string().max(32), p_default_currency: z.string().length(3),
  }).strict(),
  delete_at_base: z.object({ p_base_id: uuid }).strict(),
  create_at_table: z.object({
    p_base_id: uuid, p_name: z.string().trim().min(1).max(120), p_position: z.string().max(256).optional(),
    p_batch_id: uuid.optional(),
  }).strict(),
  update_at_table: z.object({
    p_table_id: uuid, p_name: z.string().trim().min(1).max(120), p_description: nullableText,
    p_position: z.string().max(256), p_is_hidden: z.boolean(), p_batch_id: uuid.optional(),
  }).strict(),
  delete_at_table: z.object({ p_table_id: uuid }).strict(),
  restore_at_table: z.object({ p_table_id: uuid }).strict(),
  create_at_field: z.object({
    p_table_id: uuid, p_name: z.string().trim().min(1).max(120), p_field_type: fieldType,
    p_options: jsonObject.optional(), p_default_value: z.unknown().optional(),
    p_is_primary: z.boolean().optional(), p_position: z.string().max(256).optional(),
    p_description: nullableText.optional(), p_batch_id: uuid.optional(),
  }).strict(),
  update_at_field: z.object({
    p_field_id: uuid, p_name: z.string().trim().min(1).max(120), p_description: nullableText,
    p_field_type: fieldType, p_options: jsonObject, p_default_value: z.unknown(),
    p_is_primary: z.boolean(), p_position: z.string().max(256), p_batch_id: uuid.optional(),
  }).strict(),
  delete_at_field: z.object({ p_field_id: uuid }).strict(),
  create_at_record: z.object({
    p_table_id: uuid, p_cells: jsonObject.optional(), p_position: z.string().max(256).optional(),
    p_batch_id: uuid.optional(),
  }).strict(),
  patch_at_record_cells: z.object({ p_record_id: uuid, p_patch: jsonObject, p_batch_id: uuid.optional() }).strict(),
  set_at_record_links: z.object({
    p_record_id: uuid,
    p_field_id: uuid,
    p_linked_record_ids: z.array(uuid).max(250),
    p_batch_id: uuid.optional(),
  }).strict(),
  delete_at_record: z.object({ p_record_id: uuid, p_batch_id: uuid.optional() }).strict(),
  restore_at_record: z.object({ p_record_id: uuid, p_batch_id: uuid.optional() }).strict(),
  create_at_view: z.object({
    p_table_id: uuid, p_name: z.string().trim().min(1).max(120), p_view_type: z.string().min(1).max(40),
    p_config: jsonObject.optional(), p_position: z.string().max(256).optional(),
    p_is_personal: z.boolean().optional(), p_is_locked: z.boolean().optional(), p_batch_id: uuid.optional(),
  }).strict(),
  update_at_view: z.object({
    p_view_id: uuid, p_name: z.string().trim().min(1).max(120), p_view_type: z.string().min(1).max(40),
    p_config: jsonObject, p_position: z.string().max(256), p_is_personal: z.boolean(), p_is_locked: z.boolean(),
    p_batch_id: uuid.optional(),
  }).strict(),
  delete_at_view: z.object({ p_view_id: uuid }).strict(),
  undo_at_operation_batch: z.object({ p_base_id: uuid, p_batch_id: uuid }).strict(),
  redo_at_operation_batch: z.object({ p_base_id: uuid, p_batch_id: uuid }).strict(),
  create_at_form: z.object({
    p_base_id: uuid, p_table_id: uuid, p_title: z.string().trim().min(1).max(120),
    p_description: z.string().max(4000).nullable(), p_thank_you: z.string().max(4000).nullable(),
    p_cover_url: z.string().max(4000).nullable(), p_logo_url: z.string().max(4000).nullable(),
    p_config: jsonObject, p_share_token_hash: z.string().min(16).max(128),
  }).strict(),
  submit_at_public_form: z.object({
    p_share_token_hash: z.string().min(16).max(128),
    p_cells: jsonObject,
    p_honeypot: z.string().max(200).nullable().optional(),
  }).strict(),
  add_at_base_member: z.object({
    p_base_id: uuid, p_user_id: uuid,
    p_role: z.enum(['owner','creator','editor','commenter','read_only']),
  }).strict(),
  create_at_record_comment: z.object({
    p_base_id: uuid, p_record_id: uuid, p_body: z.string().trim().min(1).max(10000),
    p_mentions: z.array(uuid).optional(),
  }).strict(),
  create_at_record_activity: z.object({
    p_base_id: uuid,
    p_record_id: uuid,
    p_activity_type: z.enum(['note', 'call']),
    p_body: z.string().trim().min(1).max(10000),
  }).strict(),
  create_at_snapshot: z.object({ p_base_id: uuid, p_name: z.string().trim().min(1).max(120) }).strict(),
  restore_at_snapshot: z.object({ p_base_id: uuid, p_snapshot_id: uuid }).strict(),
  run_at_automation: z.object({ p_automation_id: uuid, p_payload: jsonObject.optional() }).strict(),
  create_at_invite: z.object({
    p_base_id: uuid, p_email: z.string().email().max(320),
    p_role: z.enum(['owner','creator','editor','commenter','read_only']),
    p_token_hash: z.string().min(16).max(128), p_expires_at: z.string().datetime(),
  }).strict(),
  create_at_view_share: z.object({
    p_base_id: uuid, p_view_id: uuid, p_share_token_hash: z.string().min(16).max(128),
    p_password_hash: z.string().max(512).nullable().optional(), p_expires_at: z.string().datetime().nullable().optional(),
  }).strict(),
  create_at_automation: z.object({
    p_base_id: uuid, p_table_id: uuid.nullable().optional(), p_name: z.string().trim().min(1).max(120),
    p_description: z.string().max(4000).nullable().optional(), p_trigger_type: z.enum([
      'record_created','record_updated','record_matches_conditions','record_enters_view','form_submitted',
      'scheduled_time','webhook_received','button_clicked',
    ]), p_trigger_config: jsonObject.optional(), p_steps: z.array(jsonObject).max(100).optional(),
  }).strict(),
  update_at_automation: z.object({
    p_automation_id: uuid, p_name: z.string().trim().min(1).max(120),
    p_description: z.string().max(4000).nullable(), p_trigger_config: jsonObject,
    p_steps: z.array(jsonObject).max(100), p_is_enabled: z.boolean(),
  }).strict(),
  create_at_crm_template: z.object({ p_base_id: uuid, p_batch_id: uuid.optional() }).strict(),
  list_at_interfaces: z.object({ p_base_id: uuid }).strict(),
  create_at_interface: z.object({
    p_base_id: uuid, p_table_id: uuid.nullable(), p_name: z.string().trim().min(1).max(120),
    p_description: nullableText, p_layout: z.enum([
      'list','gallery','kanban','calendar','timeline','record_review','dashboard','form','overview','blank',
    ]), p_config: jsonObject.optional(),
    p_allowed_roles: z.array(z.enum(['owner','creator','editor','commenter','read_only'])).min(1),
  }).strict(),
  update_at_interface: z.object({
    p_interface_id: uuid, p_table_id: uuid.nullable(), p_name: z.string().trim().min(1).max(120),
    p_description: nullableText, p_layout: z.enum([
      'list','gallery','kanban','calendar','timeline','record_review','dashboard','form','overview','blank',
    ]), p_config: jsonObject,
    p_allowed_roles: z.array(z.enum(['owner','creator','editor','commenter','read_only'])).min(1),
  }).strict(),
  publish_at_interface: z.object({ p_interface_id: uuid, p_publish: z.boolean() }).strict(),
  create_at_api_token: z.object({
    p_base_id: uuid, p_name: z.string().trim().min(1).max(120),
    p_prefix: z.string().min(8).max(32), p_hash: z.string().regex(/^[0-9a-f]{64}$/),
    p_scopes: z.array(z.enum(['read','write'])).min(1),
    p_expires_at: z.string().datetime().nullable(),
  }).strict(),
  revoke_at_api_token: z.object({ p_token_id: uuid }).strict(),
  list_at_api_tokens: z.object({ p_base_id: uuid }).strict(),
  create_at_webhook: z.object({
    p_base_id: uuid, p_table_id: uuid.nullable(), p_name: z.string().trim().min(1).max(120),
    p_target_url: z.string().url().max(2048),
    p_events: z.array(z.enum(['record_created','record_updated','record_deleted','form_submitted'])).min(1),
    p_signing_secret_id: uuid,
  }).strict(),
  update_at_webhook_status: z.object({ p_webhook_id: uuid, p_is_active: z.boolean() }).strict(),
  list_at_webhooks: z.object({ p_base_id: uuid }).strict(),
  list_at_webhook_deliveries: z.object({ p_webhook_id: uuid }).strict(),
  create_at_ai_agent_run: z.object({
    p_base_id: uuid,p_table_id: uuid,p_field_id: uuid.nullable(),
    p_action_type: z.enum(['summarize','classify','extract_from_attachment','generate_text']),
    p_record_count: z.number().int().min(1).max(1000),p_estimated_cost_usd: z.number().min(0),
  }).strict(),
  apply_at_omni_batch: z.object({
    p_base_id: uuid,
    p_batch_id: uuid,
    p_operations: z.array(omniOperationSchema).min(1).max(100),
  }).strict(),
}

export const crmTemplateResultSchema = z.object({
  contactsTableId: uuid,
  companiesTableId: uuid,
  dealsTableId: uuid,
  dealsKanbanViewId: uuid,
  dealStageFieldId: uuid,
  dealNameFieldId: uuid,
  contactLinkFieldId: uuid,
  companyLinkFieldId: uuid,
}).strict()

export const airtableSnapshotRequestSchema = z.object({ organizationId: uuid }).strict()
export const airtableRpcRequestSchema = z.object({
  organizationId: uuid,
  operation: z.enum(airtableRpcOperations),
  args: z.record(z.string(), z.unknown()),
}).strict()
