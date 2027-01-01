import { db } from "@/lib/db"
import { parseSiteSettings, type SiteSettings } from "@/lib/site-settings-shared"

// Server only. Falls back to the defaults if the table can't be read, so the
// order page keeps working before the SQL has been applied.
export async function getSiteSettings(): Promise<SiteSettings> {
  try {
    const row = await db.siteSetting.findUnique({ where: { id: "default" } })
    return parseSiteSettings(row?.data)
  } catch (err) {
    console.error("[site-settings] read failed, using defaults", err)
    return parseSiteSettings(null)
  }
}
