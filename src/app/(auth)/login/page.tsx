"use client"

import { Suspense, useState } from "react"
import { signIn } from "next-auth/react"
import { useRouter, useSearchParams } from "next/navigation"
import Link from "next/link"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Button } from "@/components/ui/button"

// Passwordless sign-in: email -> 6-digit email code -> authenticator app code
// (first login also shows a QR to pair the app). All checks happen server-side
// in /api/auth/mfa; the session is only minted from a completed challenge.
type Step = "email" | "otp" | "enroll" | "totp" | "backup"

function LoginForm() {
  const router = useRouter()
  const searchParams = useSearchParams()
  const [step, setStep] = useState<Step>("email")
  const [email, setEmail] = useState("")
  const [code, setCode] = useState("")
  const [token, setToken] = useState("")
  const [qr, setQr] = useState("")
  const [secret, setSecret] = useState("")
  const [backupCodes, setBackupCodes] = useState<string[]>([])
  const [error, setError] = useState<string | null>(null)
  const [info, setInfo] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function call(payload: Record<string, unknown>) {
    setBusy(true)
    setError(null)
    setInfo(null)
    try {
      const res = await fetch("/api/auth/mfa", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        setError(data.error ?? "Something went wrong. Please try again.")
        return null
      }
      return data
    } catch {
      setError("Network error. Please try again.")
      return null
    } finally {
      setBusy(false)
    }
  }

  async function finish(tok: string) {
    setBusy(true)
    const result = await signIn("credentials", { mfaToken: tok, redirect: false })
    setBusy(false)
    if (result?.error) {
      setError("Sign-in failed. Please start again.")
      setStep("email")
      return
    }
    router.push(searchParams.get("callbackUrl") ?? "/")
    router.refresh()
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    if (step === "email") {
      const d = await call({ action: "start", email })
      if (d) { setToken(d.token); setCode(""); setStep("otp") }
    } else if (step === "otp") {
      const d = await call({ action: "verify-email", token, code })
      if (!d) return
      setCode("")
      if (d.next === "enroll") { setQr(d.qr); setSecret(d.secret); setStep("enroll") }
      else setStep("totp")
    } else if (step === "enroll") {
      const d = await call({ action: "enroll", token, code })
      if (d) setBackupCodes(d.backupCodes) // show once, then continue
    } else {
      const d = await call({ action: "verify-totp", token, code })
      if (d) await finish(token)
    }
  }

  async function resend() {
    const d = await call({ action: "resend", token })
    if (d) setInfo("A new code has been sent.")
  }

  const title =
    step === "email" ? "Sign in" :
    step === "otp" ? "Check your email" :
    step === "enroll" ? "Set up your authenticator" : "Authenticator code"

  const desc =
    step === "email" ? "Enter your email — we'll send you a sign-in code. No password needed." :
    step === "otp" ? `Enter the 6-digit code we sent to ${email}.` :
    step === "enroll" ? "Scan this QR code with Google Authenticator, Microsoft Authenticator or Authy, then enter the 6-digit code it shows." :
    "Open your authenticator app and enter the current 6-digit code."

  // After enrolment: show backup codes once before continuing.
  if (backupCodes.length > 0) {
    return (
      <Card>
        <CardHeader>
          <CardTitle>Save your backup codes</CardTitle>
          <CardDescription>
            Each code works once if you lose your phone. They won&apos;t be shown again — store them somewhere safe.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <pre className="rounded-md bg-muted p-3 font-mono text-sm">{backupCodes.join("\n")}</pre>
          <Button onClick={() => finish(token)} disabled={busy}>
            {busy ? "Signing in…" : "I've saved them — continue"}
          </Button>
        </CardContent>
      </Card>
    )
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
        <CardDescription>{desc}</CardDescription>
      </CardHeader>
      <CardContent>
        <form onSubmit={submit} className="flex flex-col gap-4">
          {step === "email" ? (
            <div className="flex flex-col gap-2">
              <Label htmlFor="email">Email</Label>
              <Input id="email" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
            </div>
          ) : (
            <>
              {step === "enroll" && qr && (
                <div className="flex flex-col items-center gap-2">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={qr} alt="Authenticator QR code" width={220} height={220} className="rounded-md bg-white" />
                  <p className="text-xs text-muted-foreground break-all text-center">
                    Can&apos;t scan? Enter this key manually: <span className="font-mono">{secret}</span>
                  </p>
                </div>
              )}
              <div className="flex flex-col gap-2">
                <Label htmlFor="code">{step === "backup" ? "Backup code" : "6-digit code"}</Label>
                <Input
                  id="code"
                  inputMode={step === "backup" ? "text" : "numeric"}
                  autoComplete="one-time-code"
                  required
                  autoFocus
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                />
              </div>
            </>
          )}
          {error && <p className="text-sm text-destructive">{error}</p>}
          {info && <p className="text-sm text-muted-foreground">{info}</p>}
          <Button type="submit" disabled={busy}>
            {busy ? "Please wait…" : step === "email" ? "Send code" : step === "enroll" ? "Verify & enable" : "Verify"}
          </Button>
          {step === "otp" && (
            <button type="button" onClick={resend} disabled={busy} className="text-sm text-muted-foreground hover:text-primary">
              Didn&apos;t get it? Resend code
            </button>
          )}
          {step === "totp" && (
            <button type="button" onClick={() => { setStep("backup"); setCode("") }} className="text-sm text-muted-foreground hover:text-primary">
              Lost your phone? Use a backup code
            </button>
          )}
          {step === "backup" && (
            <button type="button" onClick={() => { setStep("totp"); setCode("") }} className="text-sm text-muted-foreground hover:text-primary">
              Use authenticator app instead
            </button>
          )}
        </form>
        <p className="mt-6 text-center text-sm text-muted-foreground">
          Don&apos;t have an account?{" "}
          <Link href="/register" className="text-primary hover:underline">
            Register
          </Link>
        </p>
      </CardContent>
    </Card>
  )
}

export default function LoginPage() {
  return (
    <Suspense fallback={null}>
      <LoginForm />
    </Suspense>
  )
}
