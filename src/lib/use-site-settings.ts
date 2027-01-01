"use client"

import { useEffect, useState } from "react"
import { DEFAULT_SITE_SETTINGS, parseSiteSettings, type SiteSettings } from "@/lib/site-settings-shared"

export function useSiteSettings(): SiteSettings {
  const [settings, setSettings] = useState<SiteSettings>(DEFAULT_SITE_SETTINGS)
  useEffect(() => {
    fetch("/api/settings", { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => data && setSettings(parseSiteSettings(data)))
      .catch(() => {})
  }, [])
  return settings
}
