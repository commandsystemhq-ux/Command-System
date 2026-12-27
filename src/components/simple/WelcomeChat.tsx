import { useState } from 'react'
import {
  BusinessFactsSchema,
  extractBusinessFacts,
  getMissingBusinessPillars,
  type BusinessFacts,
} from '../../lib/brain/architect'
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
const DEFAULT_FACT = 'هنحدده لاحقًا'
const TOTAL_QUESTIONS = 6

type Step = 'industry' | 'name' | 'facts'

function progressHint(facts: Partial<BusinessFacts>): string {
  const answered = TOTAL_QUESTIONS - getMissingBusinessPillars(facts).length
  return `(${answered + 1} من ${TOTAL_QUESTIONS})`
}

function pickFacts(source: Record<string, string>): Partial<BusinessFacts> {
  const result = BusinessFactsSchema.partial().safeParse(
    Object.fromEntries(Object.entries(source).filter(([key]) => key in FRIENDLY_QUESTIONS)
      .map(([key, value]) => [key, value.slice(0, 240)])),
  )
  return result.success ? result.data : {}
}

export function WelcomeChat({ system }: { system: CommandSystem }) {
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [input, setInput] = useState('')
  const [step, setStep] = useState<Step>('industry')
  const [industry, setIndustry] = useState('متجر إلكتروني')
  const [businessName, setBusinessName] = useState('')
  const [facts, setFacts] = useState<Partial<BusinessFacts>>({})
  const [busy, setBusy] = useState(false)
  const building = system.phase === 'building'
  const started = messages.length > 0

  const say = (text: string) => setMessages((items) => [...items, assistantMessage(text)])

  const startBuild = async (nextFacts: Partial<BusinessFacts>, name: string, nextIndustry: string) => {
    const complete: Partial<BusinessFacts> = { ...nextFacts }
    for (const { pillar } of getMissingBusinessPillars(nextFacts)) complete[pillar] = DEFAULT_FACT
    system.setBusinessFacts(complete)
    say('تمام! هجهّز نظامك دلوقتي، ثواني وهتلاقيه جاهز.')
    const ok = await system.buildSystem(nextIndustry, { businessName: name, facts: complete })
    if (!ok) {
      setMessages((items) => [...items, assistantMessage('حصلت مشكلة بسيطة وإحنا بنجهّز النظام. اكتب «ابني النظام» ونحاول تاني.')])
    }
  }

  const askNext = async (nextFacts: Partial<BusinessFacts>, name: string, nextIndustry: string) => {
    const missing = getMissingBusinessPillars(nextFacts)
    const next = missing[0]
    if (!next) {
      await startBuild(nextFacts, name, nextIndustry)
      return
    }
    say(`${FRIENDLY_QUESTIONS[next.pillar] ?? next.question} ${progressHint(nextFacts)}`)
  }

  const handleSend = async (raw: string) => {
    const text = raw.trim()
    if (!text || busy || building) return
    setInput('')
    setMessages((items) => [...items, userMessage(text)])
    setBusy(true)
    try {
      if (BUILD_NOW_WORDS.test(text) && step !== 'industry') {
        await startBuild(facts, businessName || 'نشاطي', industry)
        return
      }
      if (step === 'industry') {
        const detected = inferIndustry(text)
        setIndustry(detected)
        setStep('name')
        say(`جميل 👌 هظبطلك نظام مناسب لنشاط «${detected}». إيه اسم نشاطك؟`)
        return
      }
      if (step === 'name') {
        const name = text.replace(/^(?:اسمه|اسمها|اسم\s+النشاط|اسمي)\s*/u, '').trim().slice(0, 80) || 'نشاطي'
        setBusinessName(name)
        setStep('facts')
        say(`أهلاً بـ«${name}» 🌟 هسألك كام سؤال سريع عشان أجهّز كل حاجة صح.`)
        await askNext(facts, name, industry)
        return
      }
      const missing = getMissingBusinessPillars(facts)
      const current = missing[0]
      const next: Partial<BusinessFacts> = extractBusinessFacts(text, facts)
      if (current && !next[current.pillar]) {
        next[current.pillar] = SKIP_WORDS.test(text) ? DEFAULT_FACT : text.slice(0, 240)
      }
      setFacts(next)
      await askNext(next, businessName || 'نشاطي', industry)
    } finally {
      setBusy(false)
    }
  }

  const handleFile = async (file: File) => {
    if (busy || building) return
    setMessages((items) => [...items, userMessage(`📎 ${file.name}`)])
    setBusy(true)
    try {
      const extraction = await ingestOwnerFile(file)
      const learned = pickFacts(extraction.facts)
      const merged = { ...learned, ...facts }
      setFacts(merged)
      system.mergeFacts(learned)
      const factCount = Object.keys(learned).length
      say(`قريت الملف ✅ لقيت ${extraction.items.length} عنصر${factCount ? ` و${factCount} معلومة عن شغلك` : ''}.`)
      if (step === 'facts') await askNext(merged, businessName || 'نشاطي', industry)
      else if (step === 'industry') say('قولي بقى إيه نوع نشاطك؟')
    } catch {
      say('معرفتش أقرأ الملف ده. جرّب PDF أو ملف نصي، أو اكتبلي المعلومات هنا.')
    } finally {
      setBusy(false)
    }
  }

  const progressText = system.buildProgress === 'done'
    ? 'اتأكدت إن كل حاجة شغالة تمام ✅'
    : 'بجهّزلك النظام الآن...'

  return (
    <section className={started ? 'sw-welcome started' : 'sw-welcome'} aria-label="ابدأ بناء نظامك">
      <div className="sw-welcome-inner">
        <header className="sw-hero">
          <BrandMark size={started ? 'sm' : 'lg'} />
          <h1>أهلاً بيك 👋 إيه النظام اللي حابب نبنيه لشغلك النهاردة؟</h1>
        </header>
        {started && <ChatThread messages={messages} busy={busy && !building} />}
        {building && <p className="sw-progress" role="status"><span className="sw-pulse" />{progressText}</p>}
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
            placeholder="احكيلي عن شغلك…"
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
