import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "standalone",
  reactStrictMode: false,
  async headers() {
    // CSP is deliberately omitted: the app uses inline styles/scripts, Razorpay
    // and Next dev tooling, so a strict policy needs its own tested rollout.
    const security = [
      { key: "X-Frame-Options", value: "SAMEORIGIN" },
      { key: "X-Content-Type-Options", value: "nosniff" },
      { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
      { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
      ...(process.env.NODE_ENV === "production"
        ? [{ key: "Strict-Transport-Security", value: "max-age=31536000; includeSubDomains" }]
        : []),
    ]
    return [{ source: "/:path*", headers: security }]
  },
  allowedDevOrigins: [
    "preview-chat-ed3f2eff-3f7b-431c-b289-69927dfb980e.space.z.ai",
    "*.space.z.ai",
    "*.space.chatglm.site",
    "192.168.68.101",
  ],
};

export default nextConfig;
