import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'

export interface EncryptedSecret {
  ciphertext: string
  iv: string
  authTag: string
  keyVersion: number
  maskedPreview: string
}

function parseMasterKey(input?: string | Buffer): Buffer {
  if (Buffer.isBuffer(input)) {
    if (input.length !== 32) throw new Error('VAULT_MASTER_KEY must be exactly 32 bytes')
    return input
  }
  const value = input ?? process.env.VAULT_MASTER_KEY
  if (!value) throw new Error('VAULT_MASTER_KEY is required')

  let key: Buffer
  if (/^[0-9a-fA-F]{64}$/.test(value)) {
    key = Buffer.from(value, 'hex')
  } else {
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(value)) {
      throw new Error('VAULT_MASTER_KEY must be base64 or 64-character hex')
    }
    key = Buffer.from(value, 'base64')
    if (key.length !== 32 || key.toString('base64').replace(/=+$/, '') !== value.replace(/=+$/, '')) {
      throw new Error('VAULT_MASTER_KEY must decode to exactly 32 bytes')
    }
  }
  return key
}

export function maskSecret(plain: string): string {
  if (!plain) return '••••'
  if (plain.length <= 4) return '•'.repeat(plain.length)
  return `${plain.slice(0, 3)}•`.repeat(1).concat('••••', plain.slice(-4))
}

export function encryptSecret(
  plain: string,
  masterKey?: string | Buffer,
  keyVersion = 1,
): EncryptedSecret {
  if (!plain) throw new Error('Secret cannot be empty')
  if (!Number.isInteger(keyVersion) || keyVersion < 1) throw new Error('Invalid key version')
  const key = parseMasterKey(masterKey)
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  const encrypted = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()])
  return {
    ciphertext: encrypted.toString('base64'),
    iv: iv.toString('base64'),
    authTag: cipher.getAuthTag().toString('base64'),
    keyVersion,
    maskedPreview: maskSecret(plain),
  }
}

export function decryptSecret(payload: EncryptedSecret, masterKey?: string | Buffer): string {
  const key = parseMasterKey(masterKey)
  try {
    const decipher = createDecipheriv(
      'aes-256-gcm',
      key,
      Buffer.from(payload.iv, 'base64'),
    )
    decipher.setAuthTag(Buffer.from(payload.authTag, 'base64'))
    return Buffer.concat([
      decipher.update(Buffer.from(payload.ciphertext, 'base64')),
      decipher.final(),
    ]).toString('utf8')
  } catch {
    throw new Error('Vault decryption failed: invalid key or tampered secret')
  }
}

export const encrypt = encryptSecret
export const decrypt = decryptSecret
