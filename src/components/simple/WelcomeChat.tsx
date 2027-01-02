import { useEffect, useState } from 'react'
import {
  BUSINESS_PILLARS,
  BusinessFactsSchema,
  extractBusinessFacts,
  getMissingBusinessPillars,
  type BusinessFacts,
} from '../../lib/brain/architect'
import type { ArabicDialect } from '../../lib/brain/systemBlueprint'
import { ingestOwnerFile } from '../../lib/app/ingestFile'
import {
  BUILD_NOW_WORDS,
  FRIENDLY_QUESTIONS,
  inferIndustry,
  SKIP_WORDS,
} from '../../lib/app/engineer'
import type { CommandSystem } from '../../lib/app/useCommandSystem'
import { BrandMark } from './BrandMark'
import { assistantMessage, userMessage, type ChatMessage } from './chatTypes'
import { ChatComposer, ChatThread } from './ChatThread'

const QUICK_STARTS = ['عيادة أسنان', 'متجر إلكتروني', 'شركة عقارات'] as const
const TOTAL_QUESTIONS = BUSINESS_PILLARS.length

type Step = 'industry' | 'name' | 'facts' | 'dialect'

function progressHint(facts: Partial<BusinessFacts>): string {
  return `فهمت ${Object.keys(facts).length} من ${TOTAL_QUESTIONS} تفاصيل`
}

function dialectFromText(text: string): ArabicDialect {
  if (/نجدي/u.test(text)) return 'saudi_najdi'
  if (/حجازي/u.test(text)) return 'saudi_hijazi'
  if (/إماراتي|اماراتي/u.test(text)) return 'emirati'
  if (/كويتي/u.test(text)) return 'kuwaiti'
  if (/مصري/u.test(text)) return 'egyptian'
  if (/شامي/u.test(text)) return 'levantine'
  return 'msa'
}

function pickFacts(source: Record<string, string>): Partial<BusinessFacts> {
  const result = BusinessFactsSchema.partial().safeParse(
    Object.fromEntries(Object.entries(source).filter(([key]) => key in FRIENDLY_QUESTIONS)
      .map(([key, value]) => [key, value.slice(0, 240)])),
  )
  return result.success ? result.data : {}
}

export function WelcomeChat({ system }: { system: CommandSystem }) {
  useEffect(() => {
    document.documentElement.dataset.uiTheme = 'dark'
  }, [])
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [input, setInput] = useState('')
  const [step, setStep] = useState<Step>('industry')
  const [industry, setIndustry] = useState('متجر إلكتروني')
  const [businessName, setBusinessName] = useState('')
  const [facts, setFacts] = useState<Partial<BusinessFacts>>({})
  const [skippedFacts, setSkippedFacts] = useState<Set<keyof BusinessFacts>>(new Set())
  const [dialect, setDialect] = useState<ArabicDialect | null>(null)
  const [busy, setBusy] = useState(false)
  const building = system.phase === 'building'
  const started = messages.length > 0

  const say = (text: string) => setMessages((items) => [...items, assistantMessage(text)])

  const startBuild = async (
    nextFacts: Partial<BusinessFacts>,
    name: string,
    nextIndustry: string,
    nextDialect: ArabicDialect,
  ) => {
    system.setBusinessFacts(nextFacts)
    say('تمام، هجهّز نظامك وأجرّب السيناريوهات قبل ما أفتحهولك.')
    const ok = await system.buildSystem(nextIndustry, { businessName: name, facts: nextFacts, dialect: nextDialect })
    if (!ok) {
      setMessages((items) => [...items, assistantMessage('حصلت مشكلة بسيطة وإحنا بنجهّز النظام. اكتب «ابني النظام» ونحاول تاني.')])
    }
  }

  const askNext = async (
    nextFacts: Partial<BusinessFacts>,
    name: string,
    nextIndustry: string,
    nextSkipped: Set<keyof BusinessFacts> = skippedFacts,
  ) => {
    const missing = getMissingBusinessPillars(nextFacts).filter(({ pillar }) => !nextSkipped.has(pillar))
    const next = missing[0]
    if (!next) {
      if (!dialect) {
        setStep('dialect')
        say('تحب يكون أسلوب الرد بأي لهجة؟ (مصري، سعودي، شامي، أو فصحى)')
        return
      }
      await startBuild(nextFacts, name, nextIndustry, dialect)
      return
    }
    say(`${FRIENDLY_QUESTIONS[next.pillar] ?? next.question} — ${progressHint(nextFacts)}`)
  }

  const handleSend = async (raw: string) => {
    const text = raw.trim()
    if (!text || busy || building) return
    setInput('')
    setMessages((items) => [...items, userMessage(text)])
    setBusy(true)
    try {
      if (BUILD_NOW_WORDS.test(text) && step !== 'industry') {
        await startBuild(facts, businessName || 'نشاطي', industry, dialect ?? 'msa')
        return
      }
      if (step === 'industry') {
        const detected = inferIndustry(text)
        setIndustry(detected)
        setStep('name')
        say(`جميل، هظبطلك نظام مناسب لنشاط «${detected}». إيه اسم نشاطك؟`)
        return
      }
      if (step === 'name') {
        const name = text.replace(/^(?:اسمه|اسمها|اسم\s+النشاط|اسمي)\s*/u, '').trim().slice(0, 80) || 'نشاطي'
        setBusinessName(name)
        setStep('facts')
        say(`أهلاً بـ«${name}». هسألك كام سؤال سريع عشان أجهّز النظام على احتياجك.`)
        await askNext(facts, name, industry)
        return
      }
      if (step === 'facts') {
        const missing = getMissingBusinessPillars(facts)
        const current = missing.find(({ pillar }) => !skippedFacts.has(pillar))
        const next: Partial<BusinessFacts> = extractBusinessFacts(text, facts)
        const nextSkipped = new Set(skippedFacts)
        if (current && !next[current.pillar]) {
          if (SKIP_WORDS.test(text)) nextSkipped.add(current.pillar)
          else next[current.pillar] = text.slice(0, 240)
        }
        setFacts(next)
        setSkippedFacts(nextSkipped)
        await askNext(next, businessName || 'نشاطي', industry, nextSkipped)
      } else {
        const selectedDialect = dialectFromText(text)
        setDialect(selectedDialect)
        await startBuild(facts, businessName || 'نشاطي', industry, selectedDialect)
      }
    } finally {
      setBusy(false)
    }
  }

  const handleFile = async (file: File) => {
    if (busy || building) return
    setMessages((items) => [...items, userMessage(`الملف: ${file.name}`)])
    setBusy(true)
    try {
      const extraction = await ingestOwnerFile(file)
      const learned = pickFacts(extraction.facts)
      const merged = { ...learned, ...facts }
      setFacts(merged)
      system.mergeFacts(learned)
      const factCount = Object.keys(learned).length
      say(`قريت الملف ولقيت ${extraction.items.length} عنصر${factCount ? ` و${factCount} معلومة عن شغلك` : ''}.`)
      if (step === 'facts') await askNext(merged, businessName || 'نشاطي', industry)
      else if (step === 'industry') say('قولي بقى إيه نوع نشاطك؟')
    } catch {
      say('معرفتش أقرأ الملف ده. جرّب PDF أو ملف نصي، أو اكتبلي المعلومات هنا.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className={started ? 'sw-welcome started' : 'sw-welcome'} aria-label="ابدأ بناء نظامك">
      <div className="sw-welcome-inner">
        <header className="sw-hero">
          <BrandMark size={started ? 'sm' : 'lg'} />
          <h1>أهلًا بيك. إيه النظام اللي حابب نبنيه لشغلك؟</h1>
        </header>
        {started && <ChatThread messages={messages} busy={busy && !building} />}
        {building && <section className="sw-build-card" aria-label="تجهيز النظام" aria-live="polite">
          <header><strong>بجهّز نظامك للتجربة</strong>{system.readiness > 0 && <span className="sw-readiness">{system.readiness}/100 جاهزية</span>}</header>
          <ol>{system.sandboxSteps.map((item) => <li key={item.title} data-state={item.state}>
            <span className="sw-step-mark" aria-hidden="true" />
            <span>{item.title}</span>
          </li>)}</ol>
          {system.sandboxMode === 'local' && <p>الاختبار يعمل في بيئة محلية آمنة؛ التشغيل السحابي غير مفعّل لهذا الحساب.</p>}
          {system.sandboxError && <p role="alert">{system.sandboxError}</p>}
        </section>}
        <div className="sw-dock">
          {!started && (
            <div className="sw-pills">
              {QUICK_STARTS.map((label) => (
                <button type="button" key={label} onClick={() => void handleSend(label)}>{label}</button>
              ))}
            </div>
          )}
          <ChatComposer
            value={input}
            onChange={setInput}
            onSend={(value) => void handleSend(value)}
            placeholder={step === 'dialect' ? 'اكتب اللهجة اللي تفضلها…' : 'احكيلي عن شغلك…'}
            disabled={busy || building}
            dialect={system.blueprint.dialect}
            onFile={(file) => void handleFile(file)}
            onVoiceUnavailable={() => say('المتصفح مش بيدعم الصوت دلوقتي. اكتب رسالتك وأنا معاك.')}
          />
        </div>
      </div>
    </section>
  )
}
