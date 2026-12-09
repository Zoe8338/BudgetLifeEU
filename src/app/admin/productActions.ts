"use server";

import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/db";
import { guardAdmin } from "@/lib/admin";
import { recordAudit } from "@/lib/audit";
import { translateOne, invalidateTranslations } from "@/lib/translate";
import { sourceHash, isUiLanguage, resolveSourceLang } from "@/lib/langs";
import { setFlash } from "./flash";

function guard() {
  return guardAdmin("products");
}

function clip(v: FormDataEntryValue | null, max = 4000): string | null {
  const s = String(v ?? "").trim();
  return s ? s.slice(0, max) : null;
}

export async function adminSaveProduct(formData: FormData) {
  await guard();
  const erp = String(formData.get("erp") || "").trim();
  const p = await prisma.product.findUnique({ where: { erpNumber: erp } });
  if (!p) throw new Error("Unknown product");

  const title = clip(formData.get("title"), 300) ?? p.title;
  const titleEn = clip(formData.get("titleEn"), 300);
  const description = clip(formData.get("description"));
  const descriptionEn = clip(formData.get("descriptionEn"));
  const specs = formData.has("specs") ? clip(formData.get("specs")) : p.specs;
  const specsEn = formData.has("specsEn") ? clip(formData.get("specsEn")) : p.specsEn;

  await prisma.product.update({
    where: { erpNumber: erp },
    data: {
      title,
      // an administrator-entered English value is "manual": automatic
      // translation never overwrites it. Clearing it resets the origin so the
      // background pass can fill it again.
      ...(titleEn
        ? { titleEn, titleEnOrigin: titleEn === p.titleEn ? p.titleEnOrigin : "manual" }
        : { titleEn: null, titleEnOrigin: null }),
      ...(title !== p.title ? { titleSourceHash: sourceHash(title) } : {}),
      brandName: clip(formData.get("brandName"), 100),
      ...(description != null ? { description, descriptionSourceHash: description === p.description ? p.descriptionSourceHash : sourceHash(description) } : {}),
      ...(descriptionEn
        ? { descriptionEn, descriptionEnOrigin: descriptionEn === p.descriptionEn ? p.descriptionEnOrigin : "manual" }
        : { descriptionEn: null, descriptionEnOrigin: null }),
      // specs are managed by the dedicated info-table editor; keep the stored
      // value when the raw fields aren't part of the submitted form
      ...(specs !== p.specs && specs ? { specs, specsSourceHash: sourceHash(specs) } : {}),
      ...(specsEn
        ? { specsEn, specsEnOrigin: specsEn === p.specsEn ? p.specsEnOrigin : "manual" }
        : formData.has("specsEn")
          ? { specsEn: null, specsEnOrigin: null }
          : {}),
      removed: formData.get("removed") === "on",
    },
  });
  setFlash(`Saved ${erp}. English fields you entered are protected from automatic overwriting.`);
  revalidatePath("/admin");
  revalidatePath(`/products/${erp}`);
}

// Diagnostic only: runs a real on-demand translation of the product title
// into the requested target language and reports the result. Never writes to
// the product record — display translations happen at render time.
export async function adminTestProductTranslation(formData: FormData) {
  await guard();
  const erp = String(formData.get("erp") || "").trim();
  const p = await prisma.product.findUnique({ where: { erpNumber: erp } });
  if (!p) throw new Error("Unknown product");
  const to = String(formData.get("to") || "en").trim();
  if (!isUiLanguage(to)) {
    setFlash("Unsupported target language.", false);
    revalidatePath("/admin");
    return;
  }
  const from = resolveSourceLang(p.titleLanguage);
  if (!p.title || !from) {
    setFlash(`Cannot test: ${erp} has no title or no known source language.`, false);
    revalidatePath("/admin");
    return;
  }
  const t0 = Date.now();
  const res = await translateOne(p.title, from, to, { deadlineMs: 15000 });
  const ms = Date.now() - t0;
  if (res.status === "ok" || res.status === "cache" || res.status === "unchanged") {
    setFlash(`Pair test ${from}→${to} (${ms}ms, ${res.status}): “${p.title}” → “${res.result}”.`);
  } else {
    setFlash(`Pair test ${from}→${to} failed after ${ms}ms (status: ${res.status}). Original text is shown to visitors while the pair is unavailable.`, false);
  }
  revalidatePath("/admin");
  revalidatePath(`/products/${erp}`);
}

// Drops the persistent cache entries for this product's source texts so the
// next on-demand request performs fresh inference rather than replaying the
// cache. Product records are never modified.
export async function adminResetTranslations(formData: FormData) {
  await guard();
  const erp = String(formData.get("erp") || "").trim();
  const p = await prisma.product.findUnique({ where: { erpNumber: erp } });
  if (!p) throw new Error("Unknown product");
  const groups = new Map<string, string[]>();
  for (const [text, lang] of [
    [p.title, p.titleLanguage],
    [p.description, p.descriptionLanguage],
    [p.specs, p.specsLanguage],
  ] as const) {
    const resolved = resolveSourceLang(lang);
    if (text && resolved) {
      const list = groups.get(resolved) ?? [];
      list.push(text);
      groups.set(resolved, list);
    }
  }
  let invalidated = 0;
  for (const [lang, texts] of groups) {
    invalidated += await invalidateTranslations(texts, lang);
  }
  setFlash(`Invalidated ${invalidated} cache entries for ${erp} — the next page view will re-translate on demand. Product records were not modified.`);
  revalidatePath("/admin");
}

export async function adminDeleteProduct(formData: FormData) {
  const admin = await guard();
  const erp = String(formData.get("erp") || "").trim();
  const p = await prisma.product.findUnique({ where: { erpNumber: erp }, select: { erpNumber: true } });
  if (!p) throw new Error("Unknown product");
  // FK-safe order, same as scripts/prune.mjs — transactional so a failure
  // never leaves the product half-deleted
  const counts = await prisma.$transaction(async (tx) => {
    const snapshots = await tx.snapshot.deleteMany({ where: { listing: { erpNumber: erp } } });
    const listings = await tx.listing.deleteMany({ where: { erpNumber: erp } });
    const trackings = await tx.tracking.deleteMany({ where: { erpNumber: erp } });
    const notifications = await tx.notification.deleteMany({ where: { erpNumber: erp } });
    const manuals = await tx.manual.deleteMany({ where: { erpNumber: erp } });
    await tx.product.delete({ where: { erpNumber: erp } });
    return { snapshots: snapshots.count, listings: listings.count, trackings: trackings.count, notifications: notifications.count, manuals: manuals.count };
  });
  await recordAudit({
    actor: admin.email,
    action: "product.delete",
    target: erp,
    detail: `${counts.listings} listings, ${counts.snapshots} snapshots, ${counts.trackings} trackings, ${counts.notifications} notifications, ${counts.manuals} manuals removed`,
  });
  setFlash(`Deleted product ${erp} (with its listings, snapshots, trackings, notifications and manuals).`);
  revalidatePath("/admin");
  revalidatePath("/products");
}

export async function adminSaveSpecs(formData: FormData) {
  await guard();
  const erp = String(formData.get("erp") || "").trim();
  const p = await prisma.product.findUnique({ where: { erpNumber: erp }, select: { erpNumber: true } });
  if (!p) throw new Error("Unknown product");

  const count = Number(formData.get("specCount") || 0);
  const rows: { k: string; v: string }[] = [];
  const seen = new Set<string>();
  const push = (rawK: FormDataEntryValue | null, rawV: FormDataEntryValue | null) => {
    const k = String(rawK ?? "").trim().slice(0, 100);
    const v = String(rawV ?? "").trim().slice(0, 300);
    if (!k && !v) return;
    const key = k.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    rows.push({ k, v });
  };
  for (let i = 0; i < count; i++) {
    if (formData.get(`specDel${i}`) === "on") continue;
    push(formData.get(`specK${i}`), formData.get(`specV${i}`));
  }
  // up to three brand-new rows per save
  for (let i = 0; i < 3; i++) {
    push(formData.get(`newK${i}`), formData.get(`newV${i}`));
  }

  const json = rows.length ? JSON.stringify(rows) : null;
  // written to both columns so the site always shows the (English) table
  await prisma.product.update({ where: { erpNumber: erp }, data: { specs: json, specsEn: json } });
  setFlash(`Saved info table for ${erp}: ${rows.length} row${rows.length === 1 ? "" : "s"}.`);
  revalidatePath("/admin");
  revalidatePath(`/products/${erp}`);
}

export async function adminRefetchDetails(formData: FormData) {
  await guard();
  const erp = String(formData.get("erp") || "").trim();
  const p = await prisma.product.findUnique({ where: { erpNumber: erp }, select: { erpNumber: true, manualCheckedAt: true } });
  if (!p) throw new Error("Unknown product");
  await prisma.product.update({ where: { erpNumber: erp }, data: { description: null, descriptionEn: null, specs: null, specsEn: null, manualCheckedAt: null } });
  setFlash(`Cleared description/specs/manual state for ${erp} — the manuals+descriptions pass will re-fetch them from Lidl.`);
  revalidatePath("/admin");
}
