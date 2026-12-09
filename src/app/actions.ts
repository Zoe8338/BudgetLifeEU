"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { prisma } from "@/lib/db";
import { currentUser, encryptSecret, endSession, issueLoginCode, revokeAllSessions, startSession, verifyLoginCode } from "@/lib/auth";
import { sendLoginCode } from "@/lib/mail";
import { EMAIL_LANGS } from "@/lib/email/i18n";
import { clientIpFromHeaders, hit } from "@/lib/ratelimit";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const CODE_RE = /^\d{8}$/;
const PHONE_RE = /^\+[1-9]\d{6,14}$/;

async function clientIp(): Promise<string> {
  return clientIpFromHeaders(await headers());
}

function safeNext(raw: string | null | undefined): string | null {
  if (!raw) return null;
  return raw.startsWith("/") && !raw.startsWith("//") ? raw : null;
}

export async function requestLogin(formData: FormData) {
  const email = String(formData.get("email") || "").trim().toLowerCase().slice(0, 254);
  const next = safeNext(String(formData.get("next") || ""));
  if (!EMAIL_RE.test(email) || /[\x00-\x1f\x7f]/.test(email)) {
    redirect(`/login?error=email${next ? `&next=${encodeURIComponent(next)}` : ""}`);
  }
  if (!hit(`login:req:email:${email}`, 3, 15 * 60_000).ok || !hit(`login:req:ip:${await clientIp()}`, 10, 15 * 60_000).ok) {
    redirect(`/login?error=rate${next ? `&next=${encodeURIComponent(next)}` : ""}`);
  }
  const code = await issueLoginCode(email);
  const sent = await sendLoginCode(email, code);
  if (!sent) {
    redirect(`/login?error=send${next ? `&next=${encodeURIComponent(next)}` : ""}`);
  }
  redirect(
    `/login/verify?email=${encodeURIComponent(email)}${next ? `&next=${encodeURIComponent(next)}` : ""}`,
  );
}

export async function confirmLogin(formData: FormData) {
  const email = String(formData.get("email") || "").trim().toLowerCase().slice(0, 254);
  const code = String(formData.get("code") || "").trim();
  const next = safeNext(String(formData.get("next") || ""));
  if (!EMAIL_RE.test(email) || !CODE_RE.test(code)) {
    redirect(`/login/verify?email=${encodeURIComponent(email)}&error=invalid`);
  }
  if (!hit(`login:verify:ip:${await clientIp()}`, 20, 15 * 60_000).ok || !hit(`login:verify:email:${email}`, 5, 15 * 60_000).ok) {
    redirect(`/login?error=rate`);
  }
  const userId = await verifyLoginCode(email, code);
  if (!userId) {
    redirect(
      `/login/verify?email=${encodeURIComponent(email)}&error=invalid${next ? `&next=${encodeURIComponent(next)}` : ""}`,
    );
  }
  await startSession(userId);
  redirect(next ?? "/alerts");
}

function triState(raw: string): boolean | null {
  if (raw === "yes") return true;
  if (raw === "no") return false;
  return null;
}

export async function saveTracking(formData: FormData) {
  const user = await currentUser();
  if (!user) throw new Error("Sign in required");
  if (!hit(`track:save:${user.id}`, 20, 60_000).ok) throw new Error("Too many changes — try again in a minute");
  const erp = String(formData.get("erp") || "");
  const product = await prisma.product.findUnique({ where: { erpNumber: erp }, select: { erpNumber: true } });
  if (!product) throw new Error("Unknown product");
  const ccRaw = String(formData.get("countryCode") || "").trim().toUpperCase();
  const countryCode = /^[A-Z]{2}$/.test(ccRaw) ? ccRaw : null;
  const rawPrice = String(formData.get("maxPrice") || "").trim();
  const maxPrice = rawPrice === "" ? null : Number(rawPrice.replace(",", "."));
  if (maxPrice != null && (!Number.isFinite(maxPrice) || maxPrice < 0)) throw new Error("Invalid price");
  const offerOnly = triState(String(formData.get("offer") || "any"));
  const onlineOnly = triState(String(formData.get("online") || "any"));
  const notifyEmail = formData.get("notifyEmail") === "on" || formData.get("notifyEmail") === "1";
  const notifyWhatsapp = formData.get("notifyWhatsapp") === "on" || formData.get("notifyWhatsapp") === "1";
  await prisma.tracking.upsert({
    where: { userId_erpNumber: { userId: user.id, erpNumber: erp } },
    update: { countryCode, maxPrice, offerOnly, onlineOnly, notifyEmail, notifyWhatsapp },
    create: {
      userId: user.id,
      erpNumber: erp,
      countryCode,
      maxPrice,
      offerOnly,
      onlineOnly,
      notifyEmail,
      notifyWhatsapp,
    },
  });
  revalidatePath("/alerts");
  revalidatePath(`/products/${erp}`);
  return { ok: true };
}

export async function logout() {
  await endSession();
  revalidatePath("/");
  redirect("/");
}

export async function toggleTrack(formData: FormData) {
  const user = await currentUser();
  if (!user) throw new Error("Sign in to track products");
  if (!hit(`track:toggle:${user.id}`, 20, 60_000).ok) throw new Error("Too many changes — try again in a minute");
  const erp = String(formData.get("erp") || "");
  const product = await prisma.product.findUnique({ where: { erpNumber: erp } });
  if (!product) throw new Error("Unknown product");
  const existing = await prisma.tracking.findUnique({
    where: { userId_erpNumber: { userId: user.id, erpNumber: erp } },
  });
  if (existing) {
    await prisma.tracking.delete({ where: { id: existing.id } });
  } else {
    await prisma.tracking.create({ data: { userId: user.id, erpNumber: erp } });
  }
  revalidatePath("/alerts");
  revalidatePath(`/products/${erp}`);
}

export async function saveTarget(formData: FormData) {
  const user = await currentUser();
  if (!user) throw new Error("Sign in required");
  const erp = String(formData.get("erp") || "");
  const raw = String(formData.get("maxPrice") || "").trim();
  const maxPrice = raw === "" ? null : Number(raw.replace(",", "."));
  if (maxPrice != null && (!Number.isFinite(maxPrice) || maxPrice < 0)) throw new Error("Invalid price");
  const result = await prisma.tracking.updateMany({
    where: { userId: user.id, erpNumber: erp },
    data: { maxPrice },
  });
  if (result.count === 0) throw new Error("Not tracking this product");
  revalidatePath("/alerts");
  revalidatePath(`/products/${erp}`);
}

export async function saveNotifSettings(formData: FormData) {
  const user = await currentUser();
  if (!user) throw new Error("Sign in required");
  const notifyEmail = formData.get("notifyEmail") === "on";
  const rawLang = String(formData.get("language") || "").trim().toLowerCase();
  const language = EMAIL_LANGS.includes(rawLang) ? rawLang : null;
  const rawPhone = String(formData.get("whatsappPhone") || "").trim().replace(/[\s()-]/g, "");
  if (rawPhone && !PHONE_RE.test(rawPhone)) throw new Error("WhatsApp number must be in international format, e.g. +351912345678");
  const rawKey = String(formData.get("whatsappKey") || "").trim().slice(0, 200);
  if (/[\x00-\x1f\x7f]/.test(rawKey)) throw new Error("Invalid WhatsApp key");
  const notifyWhatsapp = !!rawPhone && (!!rawKey || !!user.whatsappKey);
  await prisma.user.update({
    where: { id: user.id },
    data: {
      language,
      notifyEmail,
      notifyWhatsapp,
      whatsappPhone: rawPhone || null,
      whatsappKey: rawKey
        ? encryptSecret(rawKey)
        : user.whatsappKey && user.whatsappKey.startsWith("v1:")
          ? user.whatsappKey
          : user.whatsappKey
            ? encryptSecret(user.whatsappKey)
            : null,
    },
  });
  revalidatePath("/alerts");
}

export async function deleteAccount() {
  const user = await currentUser();
  if (!user) throw new Error("Sign in required");
  await revokeAllSessions(user.id);
  await prisma.user.delete({ where: { id: user.id } });
  await endSession();
  redirect("/");
}

export async function fetchLeafletsAction() {
  const { guardAdmin } = await import("@/lib/admin");
  await guardAdmin();
  const { fetchLeaflets } = await import("@/lib/leaflets");
  await fetchLeaflets();
  revalidatePath("/archive");
}

// Website language selection (BudgetLife.eu UI language) — independent of the Lidl
// country being browsed and of the email-language preference. Validates the
// language against the supported allowlist and the return path as a
// same-origin relative URL (no open redirect), then persists the choice.
export async function setLanguage(formData: FormData) {
  const lang = String(formData.get("lang") || "").trim();
  const path = String(formData.get("path") || "/").trim();
  const safePath = path.startsWith("/") && !path.startsWith("//") ? path : "/";
  const { saveLocale } = await import("@/lib/i18n/locale");
  await saveLocale(lang);
  redirect(safePath);
}
