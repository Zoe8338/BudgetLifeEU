"use server";

import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/db";
import { guardAdmin } from "@/lib/admin";
import { createApiKey } from "@/lib/apikeys";
import { recordAudit } from "@/lib/audit";
import { setFlash } from "./flash";
import { setKeyOnce } from "./keyonce";

// ---- API key management (super admin) ----------------------------------------

export async function adminCreateApiKey(formData: FormData) {
  const admin = await guardAdmin("api");
  try {
    const name = String(formData.get("name") || "").trim().slice(0, 100);
    if (!name) throw new Error("Give the key a name so it can be identified later");
    const scope = String(formData.get("scope") || "crawl");
    if (!/^[a-z]+$/.test(scope)) throw new Error("Invalid scope");
    const daysRaw = Number(formData.get("expiresInDays") || 0);
    const days = Number.isFinite(daysRaw) && daysRaw > 0 ? Math.min(Math.round(daysRaw), 3650) : null;
    const { id, raw } = await createApiKey(name, [scope], days);
    setKeyOnce({ id, raw, name });
    await recordAudit({ actor: admin.email, action: "apikey.create", target: `apikey #${id} (${name})`, detail: `scope ${scope}${days ? `, expires in ${days} d` : ", no expiry"}` });
    setFlash(`API key “${name}” created — copy the secret now, it is shown only once.`);
  } catch (err) {
    setFlash(err instanceof Error ? err.message : String(err), false);
  }
  revalidatePath("/admin");
}

export async function adminRevokeApiKey(formData: FormData) {
  const admin = await guardAdmin("api");
  try {
    const id = Number(formData.get("id") || 0);
    const key = await prisma.apiKey.findUnique({ where: { id } });
    if (!key) throw new Error("API key not found");
    if (key.revokedAt) throw new Error("Key is already revoked");
    await prisma.apiKey.update({ where: { id }, data: { revokedAt: new Date() } });
    await recordAudit({ actor: admin.email, action: "apikey.revoke", target: `apikey #${id} (${key.name})` });
    setFlash(`Revoked API key “${key.name}”.`);
  } catch (err) {
    setFlash(err instanceof Error ? err.message : String(err), false);
  }
  revalidatePath("/admin");
}

export async function adminDeleteApiKey(formData: FormData) {
  const admin = await guardAdmin("api");
  try {
    const id = Number(formData.get("id") || 0);
    const key = await prisma.apiKey.findUnique({ where: { id } });
    if (!key) throw new Error("API key not found");
    if (key.revokedAt) {
      await prisma.apiKey.delete({ where: { id } });
      await recordAudit({ actor: admin.email, action: "apikey.delete", target: `apikey #${id} (${key.name})` });
      setFlash(`Deleted revoked key “${key.name}”.`);
    } else {
      throw new Error("Revoke the key before deleting it");
    }
  } catch (err) {
    setFlash(err instanceof Error ? err.message : String(err), false);
  }
  revalidatePath("/admin");
}
