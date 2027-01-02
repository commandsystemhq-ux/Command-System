export type AirtableFieldType =
  | 'single_line_text'
  | 'long_text'
  | 'number'
  | 'currency'
  | 'percent'
  | 'date_time'
  | 'duration'
  | 'email'
  | 'phone'
  | 'url'
  | 'single_select'
  | 'multi_select'
  | 'checkbox'
  | 'rating'
  | 'attachment'
  | 'barcode'
  | 'user'
  | 'button'
  | 'formula'
  | 'autonumber'
  | 'created_time'
  | 'created_by'
  | 'last_modified_time'
  | 'last_modified_by'
  | 'linked_record'
  | 'lookup'
  | 'count'
  | 'rollup'

export type AirtableFieldDefinition = {
  id: string
  name: string
  description?: string
  type: AirtableFieldType
  width: number
  isPrimary?: boolean
  formula?: string
  defaultValue?: unknown
  options?: Record<string, unknown>
}

export const AIRTABLE_FIELD_TYPES: ReadonlyArray<{
  id: AirtableFieldType
  label: string
  icon: LucideIcon
  computed: boolean
}> = [
  { id: 'single_line_text', label: 'نص بسطر واحد', icon: Type, computed: false },
  { id: 'long_text', label: 'نص طويل', icon: AlignLeft, computed: false },
  { id: 'number', label: 'رقم', icon: Hash, computed: false },
  { id: 'currency', label: 'عملة', icon: DollarSign, computed: false },
  { id: 'percent', label: 'نسبة مئوية', icon: Percent, computed: false },
  { id: 'date_time', label: 'تاريخ ووقت', icon: CalendarDays, computed: false },
  { id: 'duration', label: 'مدة', icon: Timer, computed: false },
  { id: 'email', label: 'بريد إلكتروني', icon: Mail, computed: false },
  { id: 'phone', label: 'رقم هاتف', icon: Phone, computed: false },
  { id: 'url', label: 'رابط ويب', icon: Link2, computed: false },
  { id: 'single_select', label: 'اختيار واحد', icon: CircleDot, computed: false },
  { id: 'multi_select', label: 'اختيارات متعددة', icon: Tags, computed: false },
  { id: 'checkbox', label: 'مربع اختيار', icon: CheckSquare, computed: false },
  { id: 'rating', label: 'تقييم', icon: Star, computed: false },
  { id: 'attachment', label: 'مرفقات', icon: Paperclip, computed: false },
  { id: 'barcode', label: 'باركود / QR', icon: Barcode, computed: false },
  { id: 'user', label: 'مستخدم / متعاون', icon: UserRound, computed: false },
  { id: 'button', label: 'زر', icon: MousePointerClick, computed: false },
  { id: 'formula', label: 'صيغة', icon: Calculator, computed: true },
  { id: 'autonumber', label: 'ترقيم تلقائي', icon: ListOrdered, computed: true },
  { id: 'created_time', label: 'وقت الإنشاء', icon: Clock3, computed: true },
  { id: 'created_by', label: 'أنشأه', icon: UserRound, computed: true },
  { id: 'last_modified_time', label: 'آخر تعديل', icon: History, computed: true },
  { id: 'last_modified_by', label: 'آخر من عدّل', icon: UserRound, computed: true },
  { id: 'linked_record', label: 'ربط سجل', icon: Link2, computed: false },
  { id: 'lookup', label: 'بحث Lookup', icon: Search, computed: true },
  { id: 'count', label: 'عدّ Count', icon: Sigma, computed: true },
  { id: 'rollup', label: 'تلخيص Rollup', icon: Sigma, computed: true },
]

export const PRIMARY_FIELD_TYPES: ReadonlySet<AirtableFieldType> = new Set([
  'single_line_text',
  'number',
  'currency',
  'date_time',
  'phone',
  'email',
  'url',
  'formula',
  'autonumber',
  'duration',
  'percent',
])

export const COMPUTED_FIELD_TYPES: ReadonlySet<AirtableFieldType> = new Set(
  AIRTABLE_FIELD_TYPES.filter((field) => field.computed).map((field) => field.id),
)

export function isAirtableFieldType(value: string): value is AirtableFieldType {
  return AIRTABLE_FIELD_TYPES.some((field) => field.id === value)
}

export const CURRENCY_OPTIONS = [
  { code: 'SAR', label: 'ريال سعودي', decimals: 2 },
  { code: 'AED', label: 'درهم إماراتي', decimals: 2 },
  { code: 'KWD', label: 'دينار كويتي', decimals: 3 },
  { code: 'EGP', label: 'جنيه مصري', decimals: 2 },
  { code: 'USD', label: 'دولار أمريكي', decimals: 2 },
  { code: 'EUR', label: 'يورو', decimals: 2 },
] as const

export function formatCurrency(value: unknown, currencyCode = 'SAR'): string {
  const currency = CURRENCY_OPTIONS.find((option) => option.code === currencyCode) ?? CURRENCY_OPTIONS[0]
  if (typeof value === 'bigint') {
    const negative = value < 0n
    const grouped = (negative ? -value : value).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',')
    return `${negative ? '-' : ''}${grouped}.${'0'.repeat(currency.decimals)} ${currency.code}`
  }
  const text = typeof value === 'bigint' ? value.toString() : String(value ?? '0')
  const normalized = text.replace(/[٠-٩]/g, (digit) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(digit)))
    .replace(/[۰-۹]/g, (digit) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(digit)))
  const exactAmount = normalized.match(/^(-?)(\d{16,})(?:\.(\d+))?$/)
  if (exactAmount) {
    const whole = exactAmount[2].replace(/\B(?=(\d{3})+(?!\d))/g, ',')
    const fraction = (exactAmount[3] ?? '').padEnd(currency.decimals, '0').slice(0, currency.decimals)
    return `${exactAmount[1]}${whole}.${fraction} ${currency.code}`
  }
  const amount = Number(normalized)
  if (!Number.isFinite(amount)) return `— ${currency.code}`
  return `${new Intl.NumberFormat('en-US', {
    minimumFractionDigits: currency.decimals,
    maximumFractionDigits: currency.decimals,
  }).format(amount)} ${currency.code}`
}

export function nextAutoNumber(rows: Array<Record<string, unknown>>, fieldId: string): number {
  return rows.reduce((maximum, row) => {
    const value = Number(row[fieldId])
    return Number.isSafeInteger(value) && value > maximum ? value : maximum
  }, 0) + 1
}
import {
  AlignLeft,
  Barcode,
  Calculator,
  CalendarDays,
  CheckSquare,
  Clock3,
  DollarSign,
  Hash,
  History,
  Link2,
  ListOrdered,
  Mail,
  MousePointerClick,
  Paperclip,
  Percent,
  Phone,
  Search,
  Sigma,
  Star,
  Tags,
  Timer,
  Type,
  UserRound,
  CircleDot,
  type LucideIcon,
} from 'lucide-react'
