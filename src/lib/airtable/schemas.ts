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
  'create_at_snapshot',
  'restore_at_snapshot',
  'run_at_automation',
  'create_at_invite',
  'create_at_view_share',
  'create_at_automation',
  'update_at_automation',
] as const

export type AirtableRpcOperation = typeof airtableRpcOperations[number]

const fieldType = z.enum(AIRTABLE_FIELD_TYPES.map(({ id }) => id) as [string, ...string[]])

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
}

export const airtableSnapshotRequestSchema = z.object({ organizationId: uuid }).strict()
export const airtableRpcRequestSchema = z.object({
  organizationId: uuid,
  operation: z.enum(airtableRpcOperations),
  args: z.record(z.string(), z.unknown()),
}).strict()
