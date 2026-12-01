import { NextResponse } from "next/server"
import crypto from "crypto"
import QRCode from "qrcode"
import { z } from "zod"
import { db } from "@/lib/db"
import { limitRequest, tooMany } from "@/lib/request-limit"
import { sendLoginOtpEmail } from "@/lib/email"
import { roleUsesMfa } from "@/lib/mfa/config"
import {
  decryptSecret, encryptSecret, generateBackupCodes, generateTotpSecret,
  hmacOtp, otpauthUrl, sha256, verifyTotp,
} from "@/lib/mfa/totp"

// Passwordless login state machine. The browser holds an opaque token; the DB
// row (keyed by its sha256) records which stage has been passed. No session is
// created here — only auth.ts's authorize() can, and only for a COMPLETE row.
const CHALLENGE_TTL_MS = 15 * 60 * 1000
const OTP_TTL_MS = 10 * 60 * 1000
const MAX_ATTEMPTS = 5
const MAX_SENDS = 3
const RESEND_COOLDOWN_MS = 30 * 1000
const MAX_STARTS_PER_15MIN = 5

const body = z.discriminatedUnion("action", [
  z.object({ action: z.literal("start"), email: z.string().email() }),
  z.object({ action: z.literal("verify-email"), token: z.string(), code: z.string() }),
  z.object({ action: z.literal("resend"), token: z.string() }),
  z.object({ action: z.literal("enroll"), token: z.string(), code: z.string() }),
  z.object({ action: z.literal("verify-totp"), token: z.string(), code: z.string() }),
])

const fail = (msg: string, status = 400) => NextResponse.json({ error: msg }, { status })

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a)
  const y = Buffer.from(b)
  return x.length === y.length && crypto.timingSafeEqual(x, y)
}

async function mintAndSendOtp(challengeId: string, email: string) {
  const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, "0")
  await db.loginChallenge.update({
    where: { id: challengeId },
    data: {
      emailOtpHash: hmacOtp(challengeId, code),
      emailOtpSentAt: new Date(),
      emailSends: { increment: 1 },
      attempts: 0,
    },
  })
  await sendLoginOtpEmail(email, code)
}

async function bumpOrKill(id: string, attempts: number) {
  if (attempts + 1 >= MAX_ATTEMPTS) await db.loginChallenge.delete({ where: { id } }).catch(() => {})
  else await db.loginChallenge.update({ where: { id }, data: { attempts: { increment: 1 } } })
}

export async function POST(req: Request) {
  const wait = limitRequest(req, "mfa", 40, 900000)
  if (wait) return tooMany(wait)
  const parsed = body.safeParse(await req.json().catch(() => null))
  if (!parsed.success) return fail("Invalid request")
  const b = parsed.data

  if (b.action === "start") {
    const email = b.email.trim().toLowerCase()
    const token = crypto.randomBytes(32).toString("hex")
    const user = await db.user.findFirst({ where: { email: { equals: email, mode: "insensitive" } } })
    // Same response whether or not the account exists — no email enumeration.
    if (!user || !user.isActive || !roleUsesMfa(user.role)) return NextResponse.json({ token, next: "email" })

    const recent = await db.loginChallenge.count({
      where: { userId: user.id, createdAt: { gt: new Date(Date.now() - 15 * 60 * 1000) } },
    })
    if (recent >= MAX_STARTS_PER_15MIN) return fail("Too many attempts. Try again in a few minutes.", 429)

    const id = sha256(token)
    await db.loginChallenge.create({
      data: { id, userId: user.id, stage: "EMAIL", expiresAt: new Date(Date.now() + CHALLENGE_TTL_MS) },
    })
    try {
      await mintAndSendOtp(id, user.email)
    } catch (e) {
      console.error("[mfa] OTP email failed", e)
      return fail("Couldn't send the sign-in code. Please try again shortly.", 502)
    }
    return NextResponse.json({ token, next: "email" })
  }

  const id = sha256(b.token)
  const ch = await db.loginChallenge.findUnique({ where: { id }, include: { user: true } })
  // Unknown token (incl. the fake one from "start") behaves like a wrong code.
  if (!ch || ch.expiresAt < new Date()) return fail("Incorrect code or session expired.", 401)

  if (b.action === "resend") {
    if (ch.stage !== "EMAIL") return fail("Invalid request")
    if (ch.emailSends >= MAX_SENDS) return fail("Resend limit reached. Start again.", 429)
    if (ch.emailOtpSentAt && Date.now() - ch.emailOtpSentAt.getTime() < RESEND_COOLDOWN_MS)
      return fail("Please wait a few seconds before resending.", 429)
    try {
      await mintAndSendOtp(id, ch.user.email)
    } catch {
      return fail("Couldn't send the code.", 502)
    }
    return NextResponse.json({ ok: true })
  }

  if (b.action === "verify-email") {
    if (ch.stage !== "EMAIL" || !ch.emailOtpHash || !ch.emailOtpSentAt) return fail("Invalid request")
    if (Date.now() - ch.emailOtpSentAt.getTime() > OTP_TTL_MS) return fail("Code expired. Request a new one.", 401)
    if (!safeEqual(hmacOtp(id, b.code.replace(/\s/g, "")), ch.emailOtpHash)) {
      await bumpOrKill(id, ch.attempts)
      return fail("Incorrect code.", 401)
    }

    if (ch.user.totpEnabled && ch.user.totpSecret) {
      await db.loginChallenge.update({ where: { id }, data: { stage: "TOTP", emailOtpHash: null, attempts: 0 } })
      return NextResponse.json({ next: "totp" })
    }
    const secret = generateTotpSecret()
    await db.loginChallenge.update({
      where: { id },
      data: { stage: "ENROLL", emailOtpHash: null, attempts: 0, pendingTotpSecret: encryptSecret(secret) },
    })
    const qr = await QRCode.toDataURL(otpauthUrl(ch.user.email, secret), { margin: 1, width: 220 })
    return NextResponse.json({ next: "enroll", qr, secret })
  }

  if (b.action === "enroll") {
    if (ch.stage !== "ENROLL" || !ch.pendingTotpSecret) return fail("Invalid request")
    const step = verifyTotp(decryptSecret(ch.pendingTotpSecret), b.code)
    if (step === null) {
      await bumpOrKill(id, ch.attempts)
      return fail("Incorrect code.", 401)
    }
    const { plain, hashed } = generateBackupCodes()
    await db.$transaction([
      db.user.update({
        where: { id: ch.userId },
        data: {
          totpSecret: ch.pendingTotpSecret,
          totpEnabled: true,
          totpLastStep: step,
          mfaBackupCodes: hashed,
          emailVerified: ch.user.emailVerified ?? new Date(),
        },
      }),
      db.loginChallenge.update({ where: { id }, data: { stage: "COMPLETE", pendingTotpSecret: null } }),
    ])
    return NextResponse.json({ next: "done", backupCodes: plain })
  }

  // verify-totp: authenticator code, or a one-time backup code
  if (ch.stage !== "TOTP" || !ch.user.totpSecret) return fail("Invalid request")
  const input = b.code.trim()
  const step = verifyTotp(decryptSecret(ch.user.totpSecret), input)
  if (step !== null) {
    if (ch.user.totpLastStep !== null && step <= ch.user.totpLastStep)
      return fail("That code was already used. Wait for the next one.", 401)
    await db.user.update({ where: { id: ch.userId }, data: { totpLastStep: step } })
  } else {
    const h = sha256(input.toLowerCase())
    if (!ch.user.mfaBackupCodes.includes(h)) {
      await bumpOrKill(id, ch.attempts)
      return fail("Incorrect code.", 401)
    }
    await db.user.update({
      where: { id: ch.userId },
      data: { mfaBackupCodes: ch.user.mfaBackupCodes.filter((c) => c !== h) },
    })
  }
  await db.loginChallenge.update({ where: { id }, data: { stage: "COMPLETE" } })
  return NextResponse.json({ next: "done" })
}
