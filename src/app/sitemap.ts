import type { MetadataRoute } from "next"
import { db } from "@/lib/db"

const base = process.env.APP_URL ?? "https://propcb.in"
export const dynamic = "force-dynamic"

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const pages = ["", "/fab-capabilities", "/panelization", "/?page=order", "/?page=shop", "/?page=blog"].map((p) => ({
    url: `${base}${p}`,
  }))
  const posts = await db.blogPost
    .findMany({ where: { published: true }, select: { slug: true, updatedAt: true } })
    .catch(() => [])
  return [...pages, ...posts.map((b) => ({ url: `${base}/blog/${b.slug}`, lastModified: b.updatedAt }))]
}
