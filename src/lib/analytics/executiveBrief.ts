import type { RoiSummary } from './roiTracker'

export type ExecutiveBriefFormat = 'text' | 'voice'

export interface ExecutiveBrief {
  format: ExecutiveBriefFormat
  dialect: string
  summaryText: string
  voiceScript: string
  voiceWordCount: number
}

function formatNumber(value: number, maximumFractionDigits = 0): string {
  return new Intl.NumberFormat('ar', { maximumFractionDigits }).format(value)
}

function voiceGreeting(dialect: string): string {
  if (dialect === 'egyptian') return 'صباح الخير يا فندم، هذا ملخص أداء اليوم لفريقكم.'
  if (dialect === 'saudi_najdi') return 'هلا والله، هذا ملخص أداء اليوم لفريقكم.'
  if (dialect === 'saudi_hijazi') return 'يا هلا، هذا ملخص أداء اليوم لفريقكم.'
  if (dialect === 'emirati') return 'مرحبا الساع، هذا ملخص أداء اليوم لفريقكم.'
  if (dialect === 'kuwaiti') return 'هلا وغلا، هذا ملخص أداء اليوم لفريقكم.'
  if (dialect === 'levantine') return 'يسعد صباحكم، هذا ملخص أداء اليوم لفريقكم.'
  return 'صباح الخير، هذا ملخص أداء اليوم لفريقكم.'
}

export function generateExecutiveBrief(input: {
  organizationName?: string
  dialect: string
  metrics: RoiSummary
  date?: string
}): ExecutiveBrief {
  const organization = input.organizationName?.trim() || 'فريقكم'
  const revenue = formatNumber(input.metrics.estimatedRevenueUsd, 2)
  const planPrice = formatNumber(input.metrics.planPriceUsd, 2)
  const roi = formatNumber(input.metrics.roiMultiple, 1)
  const summaryText = [
    `ملخص ${input.date ?? 'اليوم'} — ${organization}`,
    `وفّر الفريق ${formatNumber(input.metrics.hoursSaved, 1)} ساعة، واستعاد ${formatNumber(input.metrics.cartsRecovered)} سلة.`,
    `تم حجز ${formatNumber(input.metrics.appointmentsBooked)} موعدًا، وإغلاق ${formatNumber(input.metrics.dealsWon)} صفقة.`,
    `الإيرادات التقديرية ${revenue} دولار، والعائد ${roi} مرة مقابل خطة ${planPrice} دولار.`,
    'الأرقام تقديرية وتعكس البيانات المسجلة. راجعوا المحادثات والمهام العاجلة قبل نهاية اليوم.',
  ].join('\n')
  const voiceScript = input.dialect === 'english'
    ? [
      'Good morning, this is today’s performance brief for your team.',
      `We closed ${formatNumber(input.metrics.dealsWon)} deals and recorded ${formatNumber(input.metrics.appointmentsBooked)} new appointments today.`,
      `Automation recovered ${formatNumber(input.metrics.cartsRecovered)} abandoned carts and saved ${formatNumber(input.metrics.hoursSaved, 1)} hours of staff time.`,
      `Estimated revenue reached ${revenue} dollars, while the monthly plan costs ${planPrice} dollars.`,
      `That represents an estimated return of ${roi} times the subscription plan price.`,
      'The assistant monitored new conversations and routed requests to the right team member promptly.',
      'Customers received initial replies, and staff followed open cases through to resolution.',
      'Verify quotes before sharing, and remember that estimated revenue is not confirmed payment.',
      'Review conversation quality and urgent tasks before the end of the business day.',
      'If a knowledge gap appears, capture the question and add an approved team answer.',
      'These estimates reflect activity recorded in the system and should guide review, not replace judgment.',
      'Have a productive day; another executive update will arrive at your scheduled time.',
    ].join(' ')
    : [
      voiceGreeting(input.dialect),
      `حققنا ${formatNumber(input.metrics.dealsWon)} صفقة رابحة، وسجلنا ${formatNumber(input.metrics.appointmentsBooked)} حجزًا جديدًا.`,
      `واستعدنا ${formatNumber(input.metrics.cartsRecovered)} سلة مهجورة، ووفّر التشغيل الذكي ${formatNumber(input.metrics.hoursSaved, 1)} ساعة عمل.`,
      `بلغت الإيرادات التقديرية ${revenue} دولارًا، مقابل تكلفة خطة ${planPrice} دولارًا.`,
      `وهذا يعادل عائدًا تقديريًا قدره ${roi} مرة من قيمة الخطة.`,
      'تابع المساعد المحادثات الجديدة، ووجّه الطلبات إلى الفريق المناسب بسرعة.',
      'حصل العملاء على ردود أولية، وتابعت الفرق الحالات المفتوحة حتى إغلاقها.',
      'ركز فريق المبيعات على الفرص الجادة، وأجاب الدعم على الأسئلة المتكررة.',
      'وبقيت المواعيد المهمة واضحة، مع متابعة الحجوزات دون إغفال أي طلب.',
      'راجعوا اليوم الحالات المتأخرة، وحدثوا معلومات المنتجات والسياسات عند الحاجة.',
      'تأكدوا من مراجعة العروض قبل مشاركتها، ولا تعتمدوا تقديرات الإيرادات كتحصيل مؤكد.',
      'يمكنكم الآن مراجعة المحادثات، والتأكد من جودة الردود، ومتابعة المهام العاجلة.',
      'إذا ظهرت فجوة معرفة، سجّلوا السؤال وأضيفوا الإجابة المعتمدة للفريق.',
      'أداء اليوم مؤشر مساعد، والأرقام تقديرية وتعتمد على البيانات المسجلة في النظام.',
      'نتمنى لكم يومًا موفقًا، وسنوافيكم بتحديث جديد في الموعد المحدد.',
    ].join(' ')
  const voiceWordCount = voiceScript.trim().split(/\s+/).length
  if (voiceWordCount < 120 || voiceWordCount > 160) {
    throw new Error('EXECUTIVE_VOICE_SCRIPT_LENGTH_INVALID')
  }
  return {
    format: 'text',
    dialect: input.dialect,
    summaryText,
    voiceScript,
    voiceWordCount,
  }
}
