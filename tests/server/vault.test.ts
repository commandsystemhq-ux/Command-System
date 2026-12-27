import { describe, expect, it } from 'vitest'
import { decryptSecret, encryptSecret, maskSecret } from '../../src/server/crypto/vault'

const keyA = Buffer.alloc(32, 7)
const keyB = Buffer.alloc(32, 8)

describe('AES-256-GCM vault', () => {
  it('encrypts and decrypts a secret', () => {
    const payload = encryptSecret('sk-test-secret-123', keyA)
    expect(decryptSecret(payload, keyA)).toBe('sk-test-secret-123')
  })

  it('uses a unique IV for every call', () => {
    const first = encryptSecret('same-secret', keyA)
    const second = encryptSecret('same-secret', keyA)
    expect(first.iv).not.toBe(second.iv)
  })

  it('rejects a wrong master key', () => {
    const payload = encryptSecret('sensitive', keyA)
    expect(() => decryptSecret(payload, keyB)).toThrow(/decryption failed/i)
  })

  it('rejects tampered ciphertext and auth tags', () => {
    const payload = encryptSecret('sensitive', keyA)
    expect(() => decryptSecret({ ...payload, ciphertext: Buffer.from('tampered').toString('base64') }, keyA))
      .toThrow(/decryption failed/i)
    expect(() => decryptSecret({ ...payload, authTag: Buffer.alloc(16).toString('base64') }, keyA))
      .toThrow(/decryption failed/i)
  })

  it('safely masks normal and short secrets', () => {
    expect(maskSecret('sk-test-9f2c')).toContain('••••')
    expect(maskSecret('abc')).toBe('•••')
  })
})
