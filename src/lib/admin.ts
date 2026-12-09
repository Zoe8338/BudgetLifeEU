// Admin roles & permissions. Roles come from the optional ADMIN_ROLES env
// ("email=operations,bob@example.com=catalogue"); admins not mapped there are
// Super Admin, so existing single-admin deployments keep full access with no
// configuration change. Permissions are enforced in every server action and
// route handler via guardAdmin(capability) — hiding UI is never the check.
import { headers } from "next/headers";
import type { User } from "@prisma/client";
import { currentUser } from "./auth.ts";
import { hit } from "./ratelimit.ts";

export type AdminRole = "super" | "operations" | "catalogue" | "support";

export async function currentAdmin() {
  const user = await currentUser();
  return user && isAdminEmail(user.email) ? user : null;
}

export function adminEmails(): string[] {
  return (process.env.ADMIN_EMAILS || "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

export function isAdminEmail(email: string | null | undefined): boolean {
  if (!email) return false;
  return adminEmails().includes(email.toLowerCase());
}

export function adminRole(email: string | null | undefined): AdminRole {
  const e = (email ?? "").toLowerCase();
  for (const pair of (process.env.ADMIN_ROLES || "").split(",")) {
    const [addr, role] = pair.split("=").map((s) => s.trim().toLowerCase());
    if (addr && addr === e && ["super", "operations", "catalogue", "support"].includes(role)) {
      return role as AdminRole;
    }
  }
  return "super";
}

const ROLE_CAPS: Record<AdminRole, string[]> = {
  super: ["*"],
  operations: ["view", "jobs", "leaflets", "media", "notifications", "countries", "system", "audit"],
  catalogue: ["view", "products", "quality", "prices", "leaflets", "media", "audit"],
  support: ["view", "users", "notifications", "audit"],
};

export function roleCan(role: AdminRole, cap: string): boolean {
  const caps = ROLE_CAPS[role];
  return caps.includes("*") || caps.includes(cap);
}

export function canAccess(email: string | null | undefined, cap: string): boolean {
  return roleCan(adminRole(email), cap);
}

// Guard for admin server actions: authorization + capability check + per-admin
// action rate limit. Fails closed; an unknown/unsupported capability is denied.
export async function guardAdmin(cap = "view"): Promise<User> {
  const admin = await currentAdmin();
  if (!admin) throw new Error("Forbidden — admin sign-in required");
  if (!cap || !/^[a-z]+$/.test(cap) || !roleCan(adminRole(admin.email), cap)) {
    throw new Error("Forbidden — your admin role does not allow this action");
  }
  const h = await headers();
  if (!hit(`admin:actions:${admin.email}`, 30, 60_000).ok) {
    throw new Error("Too many admin actions — slow down");
  }
  return admin;
}
