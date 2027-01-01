import { createElement, type ChangeEvent, type ReactNode } from 'react'
import { AIRTABLE_FIELD_TYPES, formatCurrency, type AirtableFieldType } from './fieldTypes'

export type FieldValidation = { valid: boolean; message?: string }

export type FieldConversion = {
  value: unknown
  dataLoss: boolean
  reason?: string
  undo: () => unknown
}

export type FieldEditorOptions = {
  choices?: string[]
  currency?: string
  precision?: number
  required?: boolean
  includeTime?: boolean
  allowMany?: boolean
  ariaLabel?: string
}

export type AirtableFieldBehavior = {
  validate: (value: unknown, options?: FieldEditorOptions) => FieldValidation
  format: (value: unknown, options?: FieldEditorOptions) => string
  parse: (input: string, options?: FieldEditorOptions) => unknown
  convert: (value: unknown, target: AirtableFieldType, options?: FieldEditorOptions) => FieldConversion
  filterOperators: readonly string[]
  sort: (left: unknown, right: unknown) => number
  cellRenderer: (value: unknown, options?: FieldEditorOptions) => ReactNode
  editor: (
    value: unknown,
    onChange: (value: unknown) => void,
    options?: FieldEditorOptions,
  ) => ReactNode
}

const EMPTY_VALUE_OPERATORS = ['فارغ', 'غير فارغ'] as const
const TEXT_OPERATORS = ['يحتوي', 'لا يحتوي', 'يساوي', 'لا يساوي', ...EMPTY_VALUE_OPERATORS] as const
const NUMBER_OPERATORS = ['يساوي', 'لا يساوي', 'أكبر من', 'أكبر من أو يساوي', 'أصغر من', 'أصغر من أو يساوي', ...EMPTY_VALUE_OPERATORS] as const
const DATE_OPERATORS = ['يساوي', 'قبل', 'بعد', 'اليوم', 'آخر 7 أيام', 'هذا الشهر', ...EMPTY_VALUE_OPERATORS] as const

const LTR_TYPES: ReadonlySet<AirtableFieldType> = new Set([
  'number', 'currency', 'percent', 'date_time', 'duration', 'email', 'phone', 'url',
  'barcode', 'autonumber', 'created_time', 'last_modified_time',
])
const READ_ONLY_TYPES: ReadonlySet<AirtableFieldType> = new Set([
  'formula', 'autonumber', 'created_time', 'created_by', 'last_modified_time',
  'last_modified_by', 'lookup', 'count', 'rollup',
])

function textValue(value: unknown): string {
  if (value === null || value === undefined) return ''
  if (Array.isArray(value)) return value.map(textValue).join(', ')
  if (typeof value === 'object') return JSON.stringify(value)
  return String(value)
}

function parseFieldValue(type: AirtableFieldType, input: string, options: FieldEditorOptions): unknown {
  const normalized = input.replace(/[٠-٩]/g, (digit) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(digit)))
    .replace(/[۰-۹]/g, (digit) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(digit)))
    .trim()
  if (!normalized) return null
  if (['number', 'currency', 'percent', 'rating', 'autonumber', 'count', 'rollup'].includes(type)) {
    const number = Number(normalized.replace(/,/g, ''))
    return Number.isFinite(number) ? number : normalized
  }
  if (type === 'checkbox') return /^(true|1|نعم|نعمًا|✓)$/i.test(normalized)
  if (type === 'multi_select' || type === 'linked_record') {
    return normalized.split(',').map((item) => item.trim()).filter(Boolean)
  }
  if (type === 'date_time' || type === 'created_time' || type === 'last_modified_time') {
    const timestamp = Date.parse(normalized)
    return Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : normalized
  }
  if (type === 'attachment') return normalized.split(',').map((url) => url.trim()).filter(Boolean)
  if (type === 'single_select' && options.choices?.length && !options.choices.includes(normalized)) return normalized
  return normalized
}

function formatFieldValue(type: AirtableFieldType, value: unknown, options: FieldEditorOptions): string {
  if (value === null || value === undefined || value === '') return ''
  if (type === 'currency') return formatCurrency(value, options.currency)
  if (type === 'percent' && typeof value === 'number') return `${new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 }).format(value)}%`
  if (['number', 'rating', 'autonumber', 'count', 'rollup'].includes(type) && typeof value === 'number') {
    return new Intl.NumberFormat('en-US', {
      maximumFractionDigits: options.precision ?? (type === 'number' ? 2 : 0),
    }).format(value)
  }
  if (type === 'checkbox') return value === true ? 'نعم' : value === false ? 'لا' : ''
  return textValue(value)
}

function compareValues(left: unknown, right: unknown): number {
  const leftEmpty = left === null || left === undefined || left === ''
  const rightEmpty = right === null || right === undefined || right === ''
  if (leftEmpty || rightEmpty) return leftEmpty === rightEmpty ? 0 : leftEmpty ? -1 : 1
  if (typeof left === 'number' && typeof right === 'number') return left - right
  if (typeof left === 'boolean' && typeof right === 'boolean') return Number(left) - Number(right)
  const leftDate = typeof left === 'string' ? Date.parse(left) : Number.NaN
  const rightDate = typeof right === 'string' ? Date.parse(right) : Number.NaN
  if (Number.isFinite(leftDate) && Number.isFinite(rightDate)) return leftDate - rightDate
  return textValue(left).localeCompare(textValue(right), 'ar', { numeric: true, sensitivity: 'base' })
}

function makeBehavior(type: AirtableFieldType): AirtableFieldBehavior {
  const numberType = ['number', 'currency', 'percent', 'rating', 'autonumber', 'count', 'rollup'].includes(type)
  const dateType = ['date_time', 'created_time', 'last_modified_time'].includes(type)
  const booleanType = type === 'checkbox'
  const computed = READ_ONLY_TYPES.has(type)
  const operators = numberType ? NUMBER_OPERATORS : dateType ? DATE_OPERATORS : booleanType ? ['يساوي', 'لا يساوي', ...EMPTY_VALUE_OPERATORS] : TEXT_OPERATORS
  return {
    validate(value, options = {}) {
      if (value === null || value === undefined || value === '') {
        if (options.required) return { valid: false, message: 'هذا الحقل مطلوب.' }
        return { valid: true }
      }
      if (computed) return { valid: false, message: 'هذا الحقل محسوب ولا يقبل تعديلاً مباشراً.' }
      if (options.required && (value === null || value === undefined || value === '')) {
        return { valid: false, message: 'هذا الحقل مطلوب.' }
      }
      if (numberType && (typeof value !== 'number' || !Number.isFinite(value))) {
        return { valid: false, message: 'أدخل رقماً صالحاً.' }
      }
      if (booleanType && typeof value !== 'boolean') return { valid: false, message: 'قيمة مربع الاختيار غير صالحة.' }
      if ((type === 'email') && (typeof value !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value))) {
        return { valid: false, message: 'أدخل بريداً إلكترونياً صالحاً.' }
      }
      if (type === 'url' && (typeof value !== 'string' || !/^https?:\/\/\S+$/i.test(value))) {
        return { valid: false, message: 'أدخل رابطاً يبدأ بـ http أو https.' }
      }
      if (dateType && (typeof value !== 'string' || !Number.isFinite(Date.parse(value)))) {
        return { valid: false, message: 'أدخل تاريخاً صالحاً.' }
      }
      if (type === 'single_select' && options.choices?.length && !options.choices.includes(String(value))) {
        return { valid: false, message: 'اختر قيمة من الخيارات المتاحة.' }
      }
      if (type === 'multi_select' && (!Array.isArray(value) || value.some((item) => typeof item !== 'string'))) {
        return { valid: false, message: 'اختر قيمة واحدة أو أكثر.' }
      }
      if (type === 'linked_record') {
        const values = Array.isArray(value) ? value : [value]
        if ((!options.allowMany && values.length > 1) || values.some((item) => typeof item !== 'string')) {
          return { valid: false, message: 'اختيار السجلات المرتبطة غير صالح.' }
        }
      }
      if (type === 'phone' && (typeof value !== 'string' || !/^[+()\d\s.-]{3,32}$/.test(value))) {
        return { valid: false, message: 'أدخل رقم هاتف صالحاً.' }
      }
      return { valid: true }
    },
    format(value, options = {}) {
      return formatFieldValue(type, value, options)
    },
    parse(input, options = {}) {
      return parseFieldValue(type, input, options)
    },
    convert(value, target, options = {}) {
      const converted = parseFieldValue(target, textValue(value), options)
      const restored = parseFieldValue(type, textValue(converted), options)
      const dataLoss = !makeBehavior(target).validate(converted, options).valid
        || compareValues(value, restored) !== 0
      return {
        value: converted,
        dataLoss,
        ...(dataLoss ? { reason: `قد يفقد التحويل إلى ${target} جزءاً من القيمة الأصلية.` } : {}),
        undo: () => value,
      }
    },
    filterOperators: operators,
    sort: compareValues,
    cellRenderer(value, options = {}) {
      return createElement('span', {
        dir: LTR_TYPES.has(type) ? 'ltr' : undefined,
        className: LTR_TYPES.has(type) ? 'tabular-nums' : undefined,
      }, formatFieldValue(type, value, options))
    },
    editor(value, onChange, options = {}) {
      const dateValue = type === 'date_time' && typeof value === 'string' ? new Date(value) : null
      const editorValue = dateValue && Number.isFinite(dateValue.getTime())
        ? options.includeTime
          ? `${dateValue.getFullYear()}-${String(dateValue.getMonth() + 1).padStart(2, '0')}-${String(dateValue.getDate()).padStart(2, '0')}T${String(dateValue.getHours()).padStart(2, '0')}:${String(dateValue.getMinutes()).padStart(2, '0')}`
          : `${dateValue.getFullYear()}-${String(dateValue.getMonth() + 1).padStart(2, '0')}-${String(dateValue.getDate()).padStart(2, '0')}`
        : textValue(value)
      const common = {
        value: editorValue,
        dir: LTR_TYPES.has(type) ? 'ltr' : undefined,
        className: LTR_TYPES.has(type) ? 'tabular-nums' : undefined,
        'aria-label': options.ariaLabel,
        onChange: (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => {
          onChange(parseFieldValue(type, event.target.value, options))
        },
      }
      if (computed) {
        return createElement('output', {
          dir: LTR_TYPES.has(type) ? 'ltr' : undefined,
          className: LTR_TYPES.has(type) ? 'tabular-nums' : undefined,
        }, formatFieldValue(type, value, options))
      }
      if (type === 'long_text') return createElement('textarea', common)
      if (type === 'checkbox') {
        return createElement('input', {
          type: 'checkbox',
          checked: value === true,
          onChange: (event: ChangeEvent<HTMLInputElement>) => onChange(event.target.checked),
          'aria-label': 'مربع اختيار',
        })
      }
      if (type === 'single_select' && options.choices?.length) {
        return createElement('select', common,
          createElement('option', { value: '' }, ''),
          ...options.choices.map((choice) => createElement('option', { key: choice, value: choice }, choice)))
      }
      const inputType = type === 'number' || type === 'currency' || type === 'percent' || type === 'rating'
        ? 'number'
        : type === 'email' ? 'email'
          : type === 'url' ? 'url'
            : type === 'date_time' ? options.includeTime ? 'datetime-local' : 'date'
              : type === 'phone' ? 'tel' : 'text'
      return createElement('input', {
        ...common,
        type: inputType,
        step: type === 'number' ? String(10 ** -(options.precision ?? 2)) : undefined,
      })
    },
  }
}

const registry: Partial<Record<AirtableFieldType, AirtableFieldBehavior>> = {}
for (const { id } of AIRTABLE_FIELD_TYPES) registry[id] = makeBehavior(id)

export const fieldRegistry = registry as Readonly<Record<AirtableFieldType, AirtableFieldBehavior>>
