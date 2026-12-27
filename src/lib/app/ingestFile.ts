import { extractKnowledge, type KnowledgeExtraction, type KnowledgeSourceType } from '../brain/knowledgeIngestor'

export const SUPPORTED_UPLOAD_ACCEPT = '.pdf,.csv,.txt,application/pdf,text/csv,text/plain'

export function sourceTypeForFile(file: { name: string; type: string }): KnowledgeSourceType {
  const name = file.name.toLowerCase()
  if (file.type === 'application/pdf' || name.endsWith('.pdf')) return 'pdf'
  if (file.type === 'text/csv' || name.endsWith('.csv')) return 'price_sheet'
  return 'menu'
}

/** Reads an owner-provided PDF/CSV/text file entirely in the browser and extracts items and facts. */
export async function ingestOwnerFile(file: File): Promise<KnowledgeExtraction> {
  const sourceType = sourceTypeForFile(file)
  if (sourceType === 'pdf') {
    return extractKnowledge({
      sourceType,
      content: new Uint8Array(await file.arrayBuffer()),
      mimeType: 'application/pdf',
    })
  }
  return extractKnowledge({
    sourceType,
    content: await file.text(),
    mimeType: sourceType === 'price_sheet' ? 'text/csv' : 'text/plain',
  })
}
