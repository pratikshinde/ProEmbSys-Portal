"use client"

import { useState } from "react"
import { Button } from "@/components/ui/button"
import { Switch } from "@/components/ui/switch"
import {
  FEATURES, OPTION_KEYS, OPTION_LABELS, ORDER_OPTIONS,
  enabledOptions, type OptionKey, type SiteSettings,
} from "@/lib/site-settings-shared"

type Saved = { updatedBy: string | null; updatedAt: string } | null

export default function SiteSettingsForm({ initialSettings, initialSaved }: { initialSettings: SiteSettings; initialSaved: Saved }) {
  const [settings, setSettings] = useState(initialSettings)
  const [saved, setSaved] = useState(initialSaved)
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null)

  function toggleOption(key: OptionKey, option: string, on: boolean) {
    setMessage(null)
    setSettings((s) => ({
      ...s,
      disabled: { ...s.disabled, [key]: on ? s.disabled[key].filter((o) => o !== option) : [...s.disabled[key], option] },
    }))
  }

  async function save() {
    setSaving(true)
    setMessage(null)
    try {
      const res = await fetch("/api/admin/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(settings),
      })
      const body = await res.json().catch(() => null)
      if (!res.ok) return setMessage({ ok: false, text: body?.error ?? "Could not save." })
      setSaved(body)
      setMessage({ ok: true, text: "Saved." })
    } catch {
      setMessage({ ok: false, text: "Could not save. Check your connection." })
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="flex flex-col gap-4">
      {OPTION_KEYS.map((key) => (
        <section key={key} className="rounded-lg border border-border bg-card p-5">
          <h2 className="mb-3 text-sm font-semibold text-foreground">{OPTION_LABELS[key]}</h2>
          <div className="flex flex-wrap gap-x-6 gap-y-3">
            {ORDER_OPTIONS[key].map((option) => {
              const on = !settings.disabled[key].includes(option)
              const last = on && enabledOptions(settings, key).length === 1
              return (
                <label key={option} className="flex items-center gap-2 text-sm text-foreground">
                  <Switch checked={on} disabled={last} onCheckedChange={(v) => toggleOption(key, option, v)} />
                  {option}
                </label>
              )
            })}
          </div>
        </section>
      ))}

      <section className="rounded-lg border border-border bg-card p-5">
        <h2 className="mb-3 text-sm font-semibold text-foreground">Features</h2>
        <div className="flex flex-col gap-3">
          {FEATURES.map((f) => (
            <label key={f.key} className="flex items-center gap-2 text-sm text-foreground">
              <Switch
                checked={settings.features[f.key]}
                onCheckedChange={(v) => {
                  setMessage(null)
                  setSettings((s) => ({ ...s, features: { ...s.features, [f.key]: v } }))
                }}
              />
              {f.label}
            </label>
          ))}
        </div>
      </section>

      <div className="flex flex-wrap items-center gap-4">
        <Button onClick={save} disabled={saving}>{saving ? "Saving…" : "Save settings"}</Button>
        {message && <span className={message.ok ? "text-sm text-primary" : "text-sm text-destructive"}>{message.text}</span>}
        {saved && (
          <span className="text-xs text-muted-foreground">
            Last changed by {saved.updatedBy ?? "unknown"} on{" "}
            {new Date(saved.updatedAt).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata" })}
          </span>
        )}
      </div>
    </div>
  )
}
