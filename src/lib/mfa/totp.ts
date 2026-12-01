import crypto from "crypto"

// RFC 6238 TOTP (HMAC-SHA1, 30s step, 6 digits) — what Google Authenticator,
// Microsoft Authenticator, Authy etc. all speak. Implemented on node:crypto,
// no dependency.
const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567"

export function base32Encode(buf: Buffer): string {
  let bits = 0, value = 0, out = ""
  for (const b of buf) {
    value = (value << 8) | b
    bits += 8
    while (bits >= 5) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5 }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31]
  return out
}

export function base32Decode(str: string): Buffer {
  let bits = 0, value = 0
  const out: number[] = []
  for (const c of str.replace(/=+$/, "").toUpperCase()) {
    const i = B32.indexOf(c)
    if (i < 0) continue
    value = (value << 5) | i
    bits += 5
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8 }
  }
  return Buffer.from(out)
}

export function generateTotpSecret(): string {
  return base32Encode(crypto.randomBytes(20))
}

export function totpAt(secret: string, step: number): string {
  const counter = Buffer.alloc(8)
  counter.writeBigUInt64BE(BigInt(step))
  const h = crypto.createHmac("sha1", base32Decode(secret)).update(counter).digest()
  const o = h[h.length - 1] & 15
  const n = ((h[o] & 127) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3]
  return String(n % 1_000_000).padStart(6, "0")
}

/** Returns the matching time step (so the caller can reject replays) or null. ±1 step tolerance. */
export function verifyTotp(secret: string, code: string, now = Date.now()): number | null {
  const clean = code.replace(/\s/g, "")
  if (!/^\d{6}$/.test(clean)) return null
  const cur = Math.floor(now / 30000)
  for (const d of [0, -1, 1]) {
    const a = Buffer.from(totpAt(secret, cur + d))
    if (crypto.timingSafeEqual(a, Buffer.from(clean))) return cur + d
  }
  return null
}

export function otpauthUrl(email: string, secret: string): string {
  const issuer = "ProPCB"
  return `otpauth://totp/${encodeURIComponent(issuer)}:${encodeURIComponent(email)}?secret=${secret}&issuer=${issuer}&algorithm=SHA1&digits=6&period=30`
}

// ── at-rest encryption for the stored secret (AES-256-GCM, key from AUTH_SECRET)
function key(): Buffer {
  const s = process.env.AUTH_SECRET
  if (!s) throw new Error("AUTH_SECRET is not set")
  return crypto.createHash("sha256").update("mfa-secret:" + s).digest()
}
export function encryptSecret(plain: string): string {
  const iv = crypto.randomBytes(12)
  const c = crypto.createCipheriv("aes-256-gcm", key(), iv)
  const ct = Buffer.concat([c.update(plain, "utf8"), c.final()])
  return [iv, c.getAuthTag(), ct].map((b) => b.toString("base64")).join(".")
}
export function decryptSecret(enc: string): string {
  const [iv, tag, ct] = enc.split(".").map((p) => Buffer.from(p, "base64"))
  const d = crypto.createDecipheriv("aes-256-gcm", key(), iv)
  d.setAuthTag(tag)
  return Buffer.concat([d.update(ct), d.final()]).toString("utf8")
}

export function sha256(s: string): string {
  return crypto.createHash("sha256").update(s).digest("hex")
}
export function hmacOtp(challengeId: string, code: string): string {
  return crypto.createHmac("sha256", key()).update(challengeId + ":" + code).digest("hex")
}
export function generateBackupCodes(n = 8): { plain: string[]; hashed: string[] } {
  const plain = Array.from({ length: n }, () => {
    const h = crypto.randomBytes(5).toString("hex")
    return `${h.slice(0, 5)}-${h.slice(5)}`
  })
  return { plain, hashed: plain.map((p) => sha256(p)) }
}
