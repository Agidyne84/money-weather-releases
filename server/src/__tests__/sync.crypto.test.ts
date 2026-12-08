import { describe, it, expect } from 'vitest'
import {
  generateDataKey,
  generateSalt,
  deriveKek,
  wrapDataKey,
  unwrapDataKey,
  encryptBlob,
  decryptBlob,
  DK_LENGTH,
  KEK_PBKDF2_ITERATIONS,
} from '../../../shared/sync/crypto'

const enc = new TextEncoder()

async function testKek() {
  return deriveKek('correct horse battery staple', generateSalt())
}

describe('data key + KEK', () => {
  it('generates 256-bit data keys', () => {
    const dk = generateDataKey()
    expect(dk.length).toBe(DK_LENGTH)
    expect(generateDataKey()).not.toEqual(dk) // random
  })

  it('deriveKek uses 600k PBKDF2 iterations', () => {
    expect(KEK_PBKDF2_ITERATIONS).toBe(600_000)
  })

  it('wrap/unwrap round-trips the data key', async () => {
    const dk = generateDataKey()
    const salt = generateSalt()
    const kek = await deriveKek('pw', salt)
    const bundle = await wrapDataKey(dk, kek, salt)

    // Re-derive from passphrase+salt like a joining device would
    const kek2 = await deriveKek('pw', new Uint8Array(Buffer.from(bundle.salt, 'base64')))
    const unwrapped = await unwrapDataKey(bundle, kek2)
    expect(unwrapped).not.toBeNull()
    expect(Buffer.from(unwrapped!)).toEqual(Buffer.from(dk))
  })

  it('wrong passphrase fails unwrap', async () => {
    const dk = generateDataKey()
    const salt = generateSalt()
    const bundle = await wrapDataKey(dk, await deriveKek('right', salt), salt)
    const badKek = await deriveKek('wrong', new Uint8Array(Buffer.from(bundle.salt, 'base64')))
    expect(await unwrapDataKey(bundle, badKek)).toBeNull()
  })
})

describe('blob encrypt/decrypt', () => {
  const opts = { deviceId: 'dev-1', vaultId: 'vault-A', name: 'devices/dev-1.enc' }

  it('round-trips binary payloads', async () => {
    const dk = generateDataKey()
    const payload = new Uint8Array([0, 1, 2, 250, 255])
    const blob = await encryptBlob(payload, dk, opts)
    const out = await decryptBlob(blob, dk, { vaultId: opts.vaultId, name: opts.name })
    expect(out.deviceId).toBe('dev-1')
    expect(Buffer.from(out.data)).toEqual(Buffer.from(payload))
  })

  it('header carries magic, version, deviceId', async () => {
    const dk = generateDataKey()
    const blob = await encryptBlob(enc.encode('x'), dk, opts)
    expect(new TextDecoder().decode(blob.subarray(0, 4))).toBe('MWS2')
    expect(blob[4]).toBe(1)
    expect(blob[5]).toBe(5) // "dev-1".length
  })

  it('rejects wrong data key', async () => {
    const blob = await encryptBlob(enc.encode('data'), generateDataKey(), opts)
    await expect(
      decryptBlob(blob, generateDataKey(), { vaultId: opts.vaultId, name: opts.name })
    ).rejects.toThrow()
  })

  it('rejects tampered ciphertext', async () => {
    const dk = generateDataKey()
    const blob = await encryptBlob(enc.encode('hello'), dk, opts)
    blob[blob.length - 5] ^= 0xff
    await expect(
      decryptBlob(blob, dk, { vaultId: opts.vaultId, name: opts.name })
    ).rejects.toThrow()
  })

  it('AAD binds blob to vault+name', async () => {
    const dk = generateDataKey()
    const blob = await encryptBlob(enc.encode('hi'), dk, opts)
    await expect(
      decryptBlob(blob, dk, { vaultId: opts.vaultId, name: 'devices/other.enc' })
    ).rejects.toThrow()
    await expect(
      decryptBlob(blob, dk, { vaultId: 'vault-B', name: opts.name })
    ).rejects.toThrow()
  })

  it('rejects bad magic and truncated blobs', async () => {
    const dk = generateDataKey()
    const blob = await encryptBlob(enc.encode('x'), dk, opts)
    const bad = blob.slice()
    bad[0] = 0x58 // 'X'
    await expect(
      decryptBlob(bad, dk, { vaultId: opts.vaultId, name: opts.name })
    ).rejects.toThrow('magic')
    await expect(
      decryptBlob(blob.subarray(0, 10), dk, { vaultId: opts.vaultId, name: opts.name })
    ).rejects.toThrow('short')
  })
})
