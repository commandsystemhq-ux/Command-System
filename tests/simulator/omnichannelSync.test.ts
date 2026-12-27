import { describe, expect, it } from 'vitest'
import { syncOmnichannelMessage } from '../../src/lib/simulator/omnichannelSync'

describe('omnichannel simulator CRM sync', () => {
  it.each(['whatsapp', 'instagram', 'web'] as const)(
    'creates/updates a CRM record and timeline for %s',
    (channel) => {
      const first = syncOmnichannelMessage({
        records: [],
        events: [],
        channel,
        message: 'أحتاج معلومات عن الخدمة',
        response: 'يسعدنا مساعدتك',
        time: '10:00',
      })
      expect(first.records).toHaveLength(1)
      expect(first.events.map((event) => event.actor)).toEqual(['customer', 'agent'])
      expect(first.events.every((event) => event.channel === channel)).toBe(true)

      const second = syncOmnichannelMessage({
        records: first.records,
        events: first.events,
        channel,
        message: 'هل يوجد موعد غدًا؟',
        response: 'سنتحقق من المواعيد المتاحة',
        time: '10:05',
      })
      expect(second.records).toHaveLength(1)
      expect(second.events).toHaveLength(4)
      expect(second.record.id).toBe(first.record.id)
      expect(second.events[2].content).toBe('هل يوجد موعد غدًا؟')
    },
  )
})
