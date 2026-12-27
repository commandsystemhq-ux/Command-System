export const DIALECTS = [
  'saudi_najdi',
  'saudi_hijazi',
  'emirati',
  'kuwaiti',
  'egyptian',
  'levantine',
  'english',
  'spanish',
] as const

export type Dialect = (typeof DIALECTS)[number]

const DIALECT_INSTRUCTIONS: Record<Dialect, string> = {
  saudi_najdi: 'حاكِ اللهجة النجدية السعودية بلطف وبشكل طبيعي، مع مفردات نجدية مناسبة دون مبالغة.',
  saudi_hijazi: 'حاكِ اللهجة الحجازية السعودية بنبرة ودودة وطبيعية، مع مفردات حجازية مناسبة.',
  emirati: 'حاكِ اللهجة الإماراتية باحترام ودفء، واستخدم مفردات إماراتية طبيعية دون تكلف.',
  kuwaiti: 'حاكِ اللهجة الكويتية بأسلوب ودود ومألوف، واستخدم مفرداتها الطبيعية دون مبالغة.',
  egyptian: 'حاكِ اللهجة المصرية اليومية بنبرة ودودة وواضحة، مع مفردات مصرية طبيعية.',
  levantine: 'حاكِ اللهجة الشامية اليومية بعبارات طبيعية وودودة ومفهومة.',
  english: 'Mirror the customer’s English register and vocabulary; keep the reply natural and clear.',
  spanish: 'Responde en español y refleja de forma natural el registro y el vocabulario del cliente.',
}

export function dialectMirrorInstructions(dialect: Dialect): string {
  return `استخدم لغة العميل ولهجته مع الحفاظ على الوضوح والاحترام. ${DIALECT_INSTRUCTIONS[dialect]}`
}

const DIALECT_MARKERS: ReadonlyArray<{ dialect: Dialect; markers: readonly string[] }> = [
  { dialect: 'saudi_najdi', markers: ['وشلون', 'وشو', 'أبي', 'ابغى', 'مير'] },
  { dialect: 'saudi_hijazi', markers: ['إيش', 'ايش', 'دحين', 'مرّة', 'فين'] },
  { dialect: 'emirati', markers: ['شو', 'أبا', 'ابا', 'وايد', 'هيه'] },
  { dialect: 'kuwaiti', markers: ['شلون', 'وايد', 'أبي', 'ابي', 'صج'] },
  { dialect: 'egyptian', markers: ['إزاي', 'ازاي', 'عايز', 'عايزة', 'بتاع'] },
  { dialect: 'levantine', markers: ['شو', 'بدي', 'كتير', 'هلأ', 'كيفك'] },
]

export function detectDialect(text: string): Dialect {
  const normalized = text.toLocaleLowerCase()
  if (/[¿¡ñáéíóú]/i.test(text) || /\b(hola|gracias|quiero|precio)\b/i.test(text)) return 'spanish'
  for (const { dialect, markers } of DIALECT_MARKERS) {
    if (markers.some((marker) => normalized.includes(marker))) return dialect
  }
  if (/[a-z]/i.test(text) && !/[\u0600-\u06ff]/.test(text)) return 'english'
  return 'saudi_najdi'
}
