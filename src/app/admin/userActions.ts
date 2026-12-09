"use server";

import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/db";
import { guardAdmin } from "@/lib/admin";
import { recordAudit } from "@/lib/audit";
import { setFlash } from "./flash";

// ---- User management (support) ----------------------------------------------

// Revokes every active session of a user: they are signed out everywhere on
// their next request. Does not touch their data.
export async function adminRevokeSessions(formData: FormData) {
  const admin = await guardAdmin("users");
  try {
    const id = Number(formData.get("id") || 0);
    const user = await prisma.user.findUnique({ where: { id }, select: { id: true, email: true } });
    if (!user) throw new Error("User not found");
    const r = await prisma.session.updateMany({
      where: { userId: id, revokedAt: null, expiresAt: { gt: new Date() } },
      data: { revokedAt: new Date() },
    });
    await recordAudit({ actor: admin.email, action: "user.sessions.revoke", target: `user #${id} (${user.email})`, detail: `${r.count} session(s) revoked` });
    setFlash(`Revoked ${r.count} active session(s) for ${user.email}.`);
  } catch (err) {
    setFlash(err instanceof Error ? err.message : String(err), false);
  }
  revalidatePath("/admin");
}

// Permanent GDPR deletion of a user and everything attached to them
// (trackings, notifications, sessions, login codes cascade). Requires typing
// the user's email to confirm; audited.
export async function adminDeleteUser(formData: FormData) {
  const admin = await guardAdmin("users");
  try {
    const id = Number(formData.get("id") || 0);
    const typed = String(formData.get("confirmEmail") || "").trim().toLowerCase();
    const user = await prisma.user.findUnique({ where: { id }, select: { id: true, email: true } });
    if (!user) throw new Error("User not found");
    if (typed !== user.email.toLowerCase()) throw new Error("Type the user's exact email to confirm deletion");
    if (user.email.toLowerCase() === admin.email.toLowerCase()) throw new Error("You cannot delete your own admin account here");
    await prisma.user.delete({ where: { id } });
    await recordAudit({ actor: admin.email, action: "user.delete", target: `user #${id} (${user.email})`, detail: "account, trackings, notifications, sessions and login codes removed" });
    setFlash(`Deleted user ${user.email} and all of their data.`);
  } catch (err) {
    setFlash(err instanceof Error ? err.message : String(err), false);
  }
  revalidatePath("/admin");
}

// Privacy retention sweep: removes expired login codes and expired/revoked
// sessions older than 30 days. Bounded, idempotent, audited.
export async function adminRetentionCleanup(formData: FormData) {
  const admin = await guardAdmin("users");
  try {
    if (formData.get("confirm") !== "on") throw new Error("Tick the confirmation box to run the retention cleanup");
    const cutoff = new Date(Date.now() - 30 * 86400_000);
    const tokens = await prisma.loginToken.deleteMany({ where: { expiresAt: { lt: cutoff } } });
    const sessions = await prisma.session.deleteMany({
      where: { OR: [{ expiresAt: { lt: cutoff } }, { revokedAt: { lt: cutoff } }] },
    });
    await recordAudit({
      actor: admin.email,
      action: "privacy.retention",
      target: "login tokens + sessions",
      detail: `${tokens.count} token(s), ${sessions.count} session(s) removed (expired/revoked 30+ days ago)`,
    });
    setFlash(`Retention cleanup: removed ${tokens.count} expired login code(s) and ${sessions.count} expired/revoked session(s).`);
  } catch (err) {
    setFlash(err instanceof Error ? err.message : String(err), false);
  }
  revalidatePath("/admin");
}
