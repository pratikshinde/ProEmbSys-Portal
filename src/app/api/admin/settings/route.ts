import { NextResponse } from "next/server"
import { Prisma } from "@prisma/client"
import { auth } from "@/lib/auth"
import { db } from "@/lib/db"
import { OPTION_KEYS, OPTION_LABELS, enabledOptions, parseSiteSettings } from "@/lib/site-settings-shared"

export async function PUT(req: Request) {
  const session = await auth()
  if (!session?.user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  if (session.user.role !== "ADMIN") return NextResponse.json({ error: "Forbidden" }, { status: 403 })

  const body = await req.json().catch(() => null)
  if (!body?.disabled || !body?.features) {
    return NextResponse.json({ error: "Invalid settings." }, { status: 400 })
  }
  const settings = parseSiteSettings(body)
  for (const key of OPTION_KEYS) {
    if (enabledOptions(settings, key).length === 0) {
      return NextResponse.json({ error: `Keep at least one ${OPTION_LABELS[key].toLowerCase()} choice on.` }, { status: 400 })
    }
  }

  const data = settings as unknown as Prisma.InputJsonValue
  const updatedBy = session.user.email ?? session.user.id
  const row = await db.siteSetting.upsert({
    where: { id: "default" },
    create: { id: "default", data, updatedBy },
    update: { data, updatedBy },
  })
  return NextResponse.json({ updatedBy: row.updatedBy, updatedAt: row.updatedAt })
}
