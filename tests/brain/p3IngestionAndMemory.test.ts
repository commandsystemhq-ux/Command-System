import { describe, expect, it } from 'vitest'
import { deflateSync } from 'node:zlib'
import { extractKnowledge } from '../../src/lib/brain/knowledgeIngestor'
import {
  detectKnowledgeGap,
  extractWinningReplies,
  matchMemoryEntries,
  type MemoryEntry,
} from '../../src/lib/brain/selfMemory'

describe('P3 knowledge ingestion and self-improving memory', () => {
  it('extracts product items and business facts from menu and CSV text', async () => {
    const menu = await extractKnowledge({
      sourceType: 'menu',
      content: 'المشروبات\nقهوة عربية - 25 ريال\nساعات العمل: الأحد إلى الخميس 9 صباحًا',
      mimeType: 'text/plain',
    })
    expect(menu.items[0]).toMatchObject({ name: 'قهوة عربية', price: 25, category: 'المشروبات' })
    expect(menu.facts.working_hours).toContain('الأحد')

    const priceSheet = await extractKnowledge({
      sourceType: 'price_sheet',
      content: 'name,price,category,description\nCoffee,18,Drinks,Arabica blend',
      mimeType: 'text/csv',
    })
    expect(priceSheet.items).toEqual([{
      name: 'Coffee',
      price: 18,
      category: 'Drinks',
      description: 'Arabica blend',
    }])
  })

  it('extracts readable text from a bounded PDF and rejects oversized or invalid files', async () => {
    const pdf = new TextEncoder().encode('%PDF-1.4\nBT (Latte 18 SAR) Tj ET\n%%EOF')
    const result = await extractKnowledge({
      sourceType: 'pdf',
      content: pdf,
      mimeType: 'application/pdf',
    })
    expect(result.items[0]).toMatchObject({ name: 'Latte', price: 18 })
    const streamPrefix = Buffer.from('%PDF-1.4\n<< /Filter /FlateDecode >>\nstream\n')
    const compressedPdf = Buffer.concat([
      streamPrefix,
      deflateSync(Buffer.from('BT (Tea - 12 SAR) Tj ET')),
      Buffer.from('\nendstream\n%%EOF'),
    ])
    const compressedResult = await extractKnowledge({
      sourceType: 'pdf',
      content: new Uint8Array(compressedPdf),
      mimeType: 'application/pdf',
    })
    expect(compressedResult.items[0]).toMatchObject({ name: 'Tea', price: 12 })
    await expect(extractKnowledge({
      sourceType: 'pdf',
      content: new Uint8Array(5 * 1024 * 1024 + 1),
      mimeType: 'application/pdf',
    })).rejects.toThrow('INGEST_FILE_TOO_LARGE')
  })

  it('learns high-conversion answers, deduplicates gaps, and retrieves approved memory', () => {
    const replies = extractWinningReplies([
      { role: 'customer', content: 'وش سعر الاشتراك الشهري؟' },
      { role: 'assistant', content: 'اشتراكنا الشهري يبدأ من ١٠٠ ريال، ويسعدني توضيح الباقات.' },
    ], 'won')
    expect(replies).toHaveLength(1)
    expect(replies[0]).toMatchObject({ entryType: 'winning_reply', dialect: 'saudi_najdi' })
    expect(extractWinningReplies([
      { role: 'customer', content: 'What is the price?' },
      { role: 'assistant', content: 'Our subscription starts at one hundred per month.' },
    ], 'lost')).toEqual([])

    const firstGap = detectKnowledgeGap('ما سياسة استرجاع الطلبات؟', [], [])
    const duplicateGap = detectKnowledgeGap(
      'ما سياسة استرجاع الطلبات!',
      [],
      [],
      firstGap ? [firstGap] : [],
    )
    expect(firstGap?.normalizedQuestion).toBe(duplicateGap?.normalizedQuestion)
    expect(duplicateGap?.occurrences).toBe(2)
    expect(detectKnowledgeGap('ما سعر القهوة؟', [{ name: 'قهوة', description: 'سعر القهوة 18 ريال' }], []))
      .toBeNull()

    const memory: MemoryEntry[] = [{
      id: 'm1',
      entryType: 'owner_faq',
      questionPattern: 'ما سياسة الاسترجاع',
      approvedAnswer: 'يمكن استرجاع المنتج خلال سبعة أيام.',
      dialect: 'msa',
      confidence: 1,
      usageCount: 0,
      isActive: true,
    }]
    expect(matchMemoryEntries('ما سياسة الاسترجاع المعتمدة؟', memory)).toEqual(memory)
  })
})
