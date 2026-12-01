import type { MetadataRoute } from "next"

const base = process.env.APP_URL ?? "https://propcb.in"

export default function robots(): MetadataRoute.Robots {
  return {
    rules: [{ userAgent: "*", allow: "/", disallow: ["/admin", "/production", "/operator", "/api", "/account", "/orders", "/share"] }],
    sitemap: `${base}/sitemap.xml`,
  }
}
