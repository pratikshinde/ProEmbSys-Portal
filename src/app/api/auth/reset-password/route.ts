import { NextResponse } from "next/server"
import bcrypt from "bcryptjs"
import { db } from "@/lib/db"
import { limitRequest, tooMany } from "@/lib/request-limit"

export async function POST(req: Request) {
  const wait = limitRequest(req, "reset", 10, 3600000)
  if (wait) return tooMany(wait)
  const { token, newPassword } = await req.json()

  if (!token || !newPassword || typeof token !== "string" || typeof newPassword !== "string") {
    return NextResponse.json({ error: "Token and new password are required." }, { status: 400 })
  }
  if (newPassword.length < 8) {
    return NextResponse.json({ error: "Password must be at least 8 characters." }, { status: 400 })
  }

  const resetToken = await db.passwordResetToken.findUnique({ where: { token } })
  if (!resetToken || resetToken.usedAt || resetToken.expiresAt < new Date()) {
    return NextResponse.json({ error: "This reset link is invalid or has expired." }, { status: 400 })
  }

  const passwordHash = await bcrypt.hash(newPassword, 10)
  await db.$transaction([
    db.user.update({ where: { id: resetToken.userId }, data: { passwordHash } }),
    db.passwordResetToken.update({ where: { token }, data: { usedAt: new Date() } }),
  ])

  return NextResponse.json({ ok: true })
}
