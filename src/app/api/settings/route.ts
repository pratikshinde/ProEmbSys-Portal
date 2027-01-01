import { NextResponse } from "next/server"
import { getSiteSettings } from "@/lib/site-settings"

export const dynamic = "force-dynamic"

export async function GET() {
  return NextResponse.json(await getSiteSettings())
}
