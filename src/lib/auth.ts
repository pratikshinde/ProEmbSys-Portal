import NextAuth from "next-auth"
import CredentialsProvider from "next-auth/providers/credentials"
import { PrismaAdapter } from "@auth/prisma-adapter"
import bcrypt from "bcryptjs"
import { db } from "@/lib/db"
import type { Role } from "@prisma/client"
import { authConfig } from "@/lib/auth.config"
import { roleUsesMfa } from "@/lib/mfa/config"
import { sha256 } from "@/lib/mfa/totp"

export const { handlers, auth, signIn, signOut } = NextAuth({
  ...authConfig,
  adapter: PrismaAdapter(db),
  providers: [
    CredentialsProvider({
      name: "Credentials",
      credentials: {
        email: { label: "Email", type: "email" },
        password: { label: "Password", type: "password" },
        mfaToken: { label: "MFA token", type: "text" },
      },
      async authorize(credentials) {
        // Passwordless path: a COMPLETE login challenge (email OTP + authenticator
        // both passed in /api/auth/mfa) is the only way in for MFA roles. Single-use.
        if (credentials?.mfaToken) {
          const id = sha256(credentials.mfaToken as string)
          const ch = await db.loginChallenge.findUnique({ where: { id }, include: { user: true } })
          if (!ch || ch.stage !== "COMPLETE" || ch.expiresAt < new Date()) return null
          await db.loginChallenge.delete({ where: { id } }).catch(() => {})
          if (!ch.user.isActive) return null
          return { id: ch.user.id, email: ch.user.email, name: ch.user.name, role: ch.user.role }
        }
        if (!credentials?.email || !credentials?.password) return null
        const user = await db.user.findUnique({ where: { email: credentials.email as string } })
        if (!user?.passwordHash || !user.isActive) return null
        // Password-only login is closed for MFA roles (everyone but shop-floor operators).
        if (roleUsesMfa(user.role)) return null
        const valid = await bcrypt.compare(credentials.password as string, user.passwordHash)
        if (!valid) return null
        return { id: user.id, email: user.email, name: user.name, role: user.role }
      },
    }),
  ],
})
