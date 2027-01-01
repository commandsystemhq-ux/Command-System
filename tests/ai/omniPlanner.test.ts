import { afterEach, describe, expect, it } from 'vitest'
import { planOmniRequest } from '../../src/server/ai/omni'

const tableId = '91000000-0000-4000-8000-000000000001'
const fieldId = '92000000-0000-4000-8000-000000000001'
const originalApiKey = process.env.AI_API_KEY
const originalBaseUrl = process.env.AI_BASE_URL

afterEach(() => {
  if (originalApiKey === undefined) delete process.env.AI_API_KEY
  else process.env.AI_API_KEY = originalApiKey
  if (originalBaseUrl === undefined) delete process.env.AI_BASE_URL
  else process.env.AI_BASE_URL = originalBaseUrl
})

describe('Omni preview planning', () => {
  it('creates a dry-run table plan only from explicitly named Arabic/English fields', async () => {
    delete process.env.AI_API_KEY
    delete process.env.AI_BASE_URL
    const arabic = await planOmniRequest({
      organizationId: '93000000-0000-4000-8000-000000000001',
      request: 'أنشئ جدول المشاريع مع حقول الاسم والحالة',
      tables: [],
    })
    expect(arabic.mode).toBe('dry_run')
    expect(arabic.operations).toEqual([{
      type: 'table',
      name: 'المشاريع',
      fields: [
        { name: 'الاسم', fieldType: 'single_line_text' },
        { name: 'الحالة', fieldType: 'single_line_text' },
      ],
    }])

    const english = await planOmniRequest({
      organizationId: '93000000-0000-4000-8000-000000000001',
      request: 'Create a table Projects with fields Name, Status',
      tables: [],
    })
    expect(english.operations).toMatchObject([{ type: 'table', name: 'Projects', fields: [{ name: 'Name' }, { name: 'Status' }] }])
  })

  it('plans a record only for a direct create request with values mapped to existing stable field IDs', async () => {
    delete process.env.AI_API_KEY
    delete process.env.AI_BASE_URL
    const result = await planOmniRequest({
      organizationId: '93000000-0000-4000-8000-000000000001',
      request: 'Create a record in Contacts with Name=Amina',
      tables: [{ id: tableId, name: 'Contacts', fields: [{ id: fieldId, name: 'Name' }] }],
    })
    expect(result.operations).toEqual([{
      type: 'record', tableId, cells: { [fieldId]: 'Amina' }, explicitlyRequested: true,
    }])
    const question = await planOmniRequest({
      organizationId: '93000000-0000-4000-8000-000000000001',
      request: 'What tables do I have?',
      tables: [{ id: tableId, name: 'Contacts', fields: [] }],
    })
    expect(question.operations).toEqual([])
  })
})
