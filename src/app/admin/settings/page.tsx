import { redirect } from "next/navigation"
import { auth } from "@/lib/auth"
import { db } from "@/lib/db"
import { parseSiteSettings } from "@/lib/site-settings-shared"
import SiteSettingsForm from "@/components/admin/site-settings-form"

export default async function AdminSettingsPage() {
  const session = await auth()
  if (!session?.user) redirect("/login?callbackUrl=/admin/settings")
  if (session.user.role !== "ADMIN") redirect("/admin")

  const row = await db.siteSetting.findUnique({ where: { id: "default" } })

  return (
    <div className="flex flex-col gap-6">
      <h1 className="text-2xl font-bold text-foreground">Site Settings</h1>
      <p className="text-sm text-muted-foreground">
        Choose what customers can see and order. Changes apply when they next load the page. Existing orders are not
        changed.
      </p>
      <SiteSettingsForm
        initialSettings={parseSiteSettings(row?.data)}
        initialSaved={row ? { updatedBy: row.updatedBy, updatedAt: row.updatedAt.toISOString() } : null}
      />
    </div>
  )
}
