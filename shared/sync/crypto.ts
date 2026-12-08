// Sync v2 — vault cryptography, platform-agnostic (Web Crypto API).
//
// Blob format (all cloud files except manifest.json.enc):
//
//   MAGIC "MWS2"  (4 bytes)
//   version       (1 byte, currently 1)
//   deviceIdLen   (1 byte)
//   deviceId      (deviceIdLen bytes, UTF-8)
//   iv            (12 bytes)
//   ciphertext+tag (remainder; AES-256-GCM appends its 16-byte tag)
//
// AAD = "<vaultId>/<name>" — binds a blob to its vault and its path in the
// cloud layout, so a blob cannot be replayed as a different file.
//
// Key hierarchy:
//   passphrase ──PBKDF2-SHA256 (600k)──▶ KEK ──wraps──▶ DK (data key)
//   DK encrypts every blob. wrap(KEK, DK) lives in the vault manifest so a new
//   device joins with the passphrase alone. Locally the DK sits in the OS
//   keystore (see deviceKeystore.ts) so sync works while the UI is locked.

const MAGIC = 'MWS2'
const BLOB_VERSION = 1
const IV_LENGTH = 12
const SALT_LENGTH = 16
export const DK_LENGTH = 32
export const KEK_PBKDF2_ITERATIONS = 600_000

const encoder = new TextEncoder()
const decoder = new TextDecoder()

function getCrypto(): Crypto {
  const c = (globalThis as any).crypto
  if (!c || !c.subtle) {
    throw new Error('Web Crypto API not available in this environment')
  }
  return c
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let off = 0
  for (const p of parts) {
    out.set(p, off)
    off += p.length
  }
  return out
}

export function generateSalt(): Uint8Array {
  return getCrypto().getRandomValues(new Uint8Array(SALT_LENGTH))
}

/** Random 256-bit vault data key, returned as raw bytes for wrapping/storage. */
export function generateDataKey(): Uint8Array {
  return getCrypto().getRandomValues(new Uint8Array(DK_LENGTH))
}

/** Derive the key-encryption-key from the vault passphrase. */
export async function deriveKek(passphrase: string, salt: Uint8Array): Promise<CryptoKey> {
  const crypto = getCrypto()
  const material = await crypto.subtle.importKey(
    'raw',
    encoder.encode(passphrase),
    { name: 'PBKDF2' },
    false,
    ['deriveKey']
  )
  return crypto.subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: salt as BufferSource,
      iterations: KEK_PBKDF2_ITERATIONS,
      hash: 'SHA-256',
    },
    material,
    { name: 'AES-GCM', length: DK_LENGTH * 8 },
    false,
    ['encrypt', 'decrypt']
  )
}

async function importDataKey(dk: Uint8Array): Promise<CryptoKey> {
  if (dk.length !== DK_LENGTH) throw new Error(`Data key must be ${DK_LENGTH} bytes`)
  return getCrypto().subtle.importKey(
    'raw',
    dk as BufferSource,
    { name: 'AES-GCM', length: DK_LENGTH * 8 },
    false,
    ['encrypt', 'decrypt']
  )
}

async function aesGcm(
  op: 'encrypt' | 'decrypt',
  key: CryptoKey,
  data: Uint8Array,
  iv: Uint8Array,
  aad?: Uint8Array
): Promise<Uint8Array> {
  const alg: AesGcmParams = { name: 'AES-GCM', iv: iv as BufferSource }
  if (aad) alg.additionalData = aad as BufferSource
  const result = await getCrypto().subtle[op](alg, key, data as BufferSource)
  return new Uint8Array(result)
}

/** JSON-serializable wrapped-key bundle (stored in manifest.json.enc). */
export interface WrappedKeyBundle {
  salt: string // base64
  iv: string // base64
  ct: string // base64, ciphertext+tag
}

function b64encode(buf: Uint8Array): string {
  let s = ''
  for (const b of buf) s += String.fromCharCode(b)
  return btoa(s)
}

function b64decode(s: string): Uint8Array {
  const bin = atob(s)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

/** Wrap a data key with a passphrase-derived KEK. Bundle includes the KDF salt. */
export async function wrapDataKey(dk: Uint8Array, kek: CryptoKey, salt: Uint8Array): Promise<WrappedKeyBundle> {
  const iv = getCrypto().getRandomValues(new Uint8Array(IV_LENGTH))
  const ct = await aesGcm('encrypt', kek, dk, iv)
  return { salt: b64encode(salt), iv: b64encode(iv), ct: b64encode(ct) }
}

/** Unwrap a data key. Returns null on wrong passphrase/corruption. */
export async function unwrapDataKey(bundle: WrappedKeyBundle, kek: CryptoKey): Promise<Uint8Array | null> {
  try {
    const dk = await aesGcm('decrypt', kek, b64decode(bundle.ct), b64decode(bundle.iv))
    return dk.length === DK_LENGTH ? dk : null
  } catch {
    return null
  }
}

export interface EncryptOptions {
  deviceId: string
  vaultId: string
  /** Cloud-relative name used in the AAD, e.g. "devices/abc.enc". */
  name: string
}

/** Encrypt a blob for upload. */
export async function encryptBlob(
  plaintext: Uint8Array,
  dk: Uint8Array,
  opts: EncryptOptions
): Promise<Uint8Array> {
  const key = await importDataKey(dk)
  const iv = getCrypto().getRandomValues(new Uint8Array(IV_LENGTH))
  const aad = encoder.encode(`${opts.vaultId}/${opts.name}`)
  const ct = await aesGcm('encrypt', key, plaintext, iv, aad)

  const deviceId = encoder.encode(opts.deviceId)
  if (deviceId.length > 255) throw new Error('deviceId too long')
  const header = concat(
    encoder.encode(MAGIC),
    new Uint8Array([BLOB_VERSION, deviceId.length]),
    deviceId,
    iv
  )
  return concat(header, ct)
}

export interface DecryptResult {
  deviceId: string
  data: Uint8Array
}

/**
 * Decrypt and verify a blob. Throws on bad magic/version, tampering, or an AAD
 * mismatch (wrong vault/name).
 */
export async function decryptBlob(
  blob: Uint8Array,
  dk: Uint8Array,
  opts: { vaultId: string; name: string }
): Promise<DecryptResult> {
  if (blob.length < 4 + 1 + 1 + IV_LENGTH + 16) throw new Error('Blob too short')
  if (decoder.decode(blob.subarray(0, 4)) !== MAGIC) throw new Error('Bad blob magic')
  if (blob[4] !== BLOB_VERSION) throw new Error(`Unsupported blob version ${blob[4]}`)

  const idLen = blob[5]
  const idEnd = 6 + idLen
  if (blob.length < idEnd + IV_LENGTH + 16) throw new Error('Blob truncated')
  const deviceId = decoder.decode(blob.subarray(6, idEnd))
  const iv = blob.subarray(idEnd, idEnd + IV_LENGTH)
  const ct = blob.subarray(idEnd + IV_LENGTH)

  const key = await importDataKey(dk)
  const aad = encoder.encode(`${opts.vaultId}/${opts.name}`)
  const data = await aesGcm('decrypt', key, ct, iv, aad)
  return { deviceId, data }
}
