/**
 * In-memory sliding-window limiter for unauthenticated endpoints (register,
 * forgot/reset password, login-code start). Per process: the app runs as one
 * standalone container, so a shared store isn't needed; a restart just resets
 * the counters. Keys are `<bucket>:<client ip>`.
 */
const hits = new Map<string, number[]>()

export function clientIp(req: Request): string {
  const xff = req.headers.get("x-forwarded-for")
  return (xff?.split(",")[0] ?? req.headers.get("x-real-ip") ?? "unknown").trim()
}

/** Returns seconds to wait if over the limit, else null. */
export function limitRequest(req: Request, bucket: string, max: number, windowMs: number): number | null {
  const key = `${bucket}:${clientIp(req)}`
  const now = Date.now()
  const recent = (hits.get(key) ?? []).filter((t) => now - t < windowMs)
  if (recent.length >= max) {
    hits.set(key, recent)
    return Math.max(1, Math.ceil((recent[0] + windowMs - now) / 1000))
  }
  recent.push(now)
  hits.set(key, recent)
  if (hits.size > 5000) {
    for (const [k, v] of hits) if (!v.some((t) => now - t < windowMs)) hits.delete(k)
  }
  return null
}

import { NextResponse } from "next/server"
export function tooMany(retryAfter: number) {
  return NextResponse.json(
    { error: "Too many attempts. Please try again later." },
    { status: 429, headers: { "Retry-After": String(retryAfter) } },
  )
}
