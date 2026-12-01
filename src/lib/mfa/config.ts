import type { Role } from "@prisma/client"

/** Set MFA_ENFORCE=false in .env to fall back to password login (emergency lockout hatch). */
export function mfaEnforced(): boolean {
  return process.env.MFA_ENFORCE !== "false"
}
/** Shop-floor operators keep their own password login (/operator/login). */
export function roleUsesMfa(role: Role): boolean {
  return mfaEnforced() && role !== "OPERATOR"
}
