"use server";

import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/db";
import { guardAdmin } from "@/lib/admin";
import { startAdminJob, requestCancel, MAX_CONCURRENT_JOBS, type JobHandle } from "@/lib/jobs";
import { recordAudit } from "@/lib/audit";
import { COUNTRIES } from "@/lib/lidl/catalog";
import { RETAILERS } from "@/lib/retailers/catalog";
import { setFlash } from "./flash";

function guard(cap: string) {
  return guardAdmin(cap);
}

function dataDir(): string {
  return path.resolve(process.env.DATA_DIR || "data");
}

function parseDate(raw: FormDataEntryValue | null): Date | null {
  const s = String(raw || "").trim();
  if (!s) return null;
  const d = new Date(s);
  return isNaN(d.getTime()) ? null : d;
}

// Up to MAX_CONCURRENT_JOBS background jobs at a time — enforced by
// per-slot database leases (src/lib/jobs.ts) so it holds across restarts
// and replicas. Cancellation is cooperative via the job handle.

// Jobs that touch every country: starting one is high-impact, so the form
// must carry an explicit confirmation checkbox (validated here, server-side).
const CONFIRM_JOBS = new Set(["crawl-all", "leaflets-all", "parkprice"]);

async function runJob(name: string, type: string, scope: string | null, requestedBy: string | null, fn: (job: JobHandle) => Promise<string>) {
  const started = await startAdminJob({ name, type, scope, requestedBy, fn });
  if (!started) throw new Error(`All ${MAX_CONCURRENT_JOBS} background job slots are busy — wait for one to finish or cancel it`);
  revalidatePath("/admin");
}

export async function adminCancelJob(formData: FormData) {
  try {
    await guard("jobs");
    const id = String(formData.get("runId") || "").trim();
    if (!id) throw new Error("Missing job run id");
    const ok = await requestCancel(id);
    setFlash(ok ? "Cancel requested — the job stops at its next checkpoint, or is force-stopped after 30 s at the latest" : "Could not cancel — the job is not running", ok);
  } catch (err) {
    setFlash(err instanceof Error ? err.message : String(err), false);
  }
  revalidatePath("/admin");
}

export async function adminRunJob(formData: FormData) {
  try {
    await runAdminJob(formData);
  } catch (err) {
    setFlash(err instanceof Error ? err.message : String(err), false);
  }
  revalidatePath("/admin");
}

async function runAdminJob(formData: FormData) {
  const admin = await guard("jobs");
  const job = String(formData.get("job") || "");
  const cc = String(formData.get("cc") || "").trim().toUpperCase() || null;
  if (cc && !COUNTRIES.some((c) => c.enabled && c.code === cc) && !RETAILERS.some((r) => r.stores.some((s) => s.code === cc))) {
    throw new Error("Unknown or disabled country code");
  }
  if (CONFIRM_JOBS.has(job) && formData.get("confirm") !== "on") {
    throw new Error("This job affects every country — tick the confirmation box to run it");
  }
  const maxRaw = Number(formData.get("max") || 0);
  const max = Number.isFinite(maxRaw) && maxRaw > 0 ? Math.min(maxRaw, 10000) : undefined;
  const requestedBy = admin.email;

  const { runAllCrawls } = await import("@/lib/crawl");
  const { fetchLeaflets, evaluateLeafletOffers } = await import("@/lib/leaflets");
  const { fetchManuals } = await import("@/lib/manuals");
  const { fetchImages } = await import("@/lib/images");

  switch (job) {
    case "crawl-country":
      if (!cc) throw new Error("Country code required");
      await runJob(`crawl ${cc}`, "crawl", cc, requestedBy, async (job) =>
        JSON.stringify(
          await runAllCrawls({
            countries: [cc],
            source: "admin",
            maxItemsPerStore: max,
            shouldStop: job.cancelled,
            onProgress: job.progress,
            // product-level live state for the Jobs-tab crawl panel
            onState: job.progressState,
          }),
        ),
      );
      break;
    case "crawl-all":
      await runJob("crawl all countries", "crawl", "all", requestedBy, async (job) =>
        JSON.stringify(
          await runAllCrawls({
            countries: undefined,
            source: "admin",
            maxItemsPerStore: max,
            shouldStop: job.cancelled,
            onProgress: job.progress,
            onState: job.progressState,
          }),
        ),
      );
      break;
    case "leaflets-country":
      if (!cc) throw new Error("Country code required");
      await runJob(`leaflets ${cc}`, "leaflets", cc, requestedBy, async (job) =>
        JSON.stringify(await fetchLeaflets({ countries: [cc], shouldStop: job.cancelled, onProgress: job.progress })),
      );
      break;
    case "leaflets-all":
      await runJob("leaflets all countries", "leaflets", "all", requestedBy, async (job) =>
        JSON.stringify(await fetchLeaflets({ shouldStop: job.cancelled, onProgress: job.progress })),
      );
      break;
    case "offers-eval":
      await runJob("re-evaluate leaflet offers", "offers-eval", null, requestedBy, async () =>
        `${await evaluateLeafletOffers()} notifications created`,
      );
      break;
    case "tr-pair-test": {
      // On-demand translation diagnostic: run a REAL inference test for one
      // language pair (following its actual direct/pivot route). Replaces the
      // old catalogue-wide "translate everything" bulk job — the catalogue is
      // translated on demand when visitors browse, never pre-translated.
      const from = String(formData.get("from") || "").trim().toLowerCase().slice(0, 5);
      const to = String(formData.get("to") || "").trim().toLowerCase().slice(0, 5);
      if (!/^[a-z]{2,3}$/.test(from) || !/^[a-z]{2,3}$/.test(to)) throw new Error("Invalid language pair");
      await runJob(`translation test ${from}→${to}`, "tr-pair-test", `${from}>${to}`, requestedBy, async () => {
        const { testTranslationPair } = await import("@/lib/trdiag");
        const r = await testTranslationPair(from, to);
        return JSON.stringify(r, null, 2);
      });
      break;
    }
    case "manuals":
      await runJob("manuals + descriptions", "manuals", null, requestedBy, async (job) =>
        JSON.stringify(await fetchManuals({ maxPerRun: max ?? 150, shouldStop: job.cancelled, onProgress: job.progress })),
      );
      break;
    case "images":
      await runJob("archive images", "images", null, requestedBy, async (job) =>
        JSON.stringify(await fetchImages({ maxPerRun: max ?? 400, shouldStop: job.cancelled, onProgress: job.progress })),
      );
      break;
    case "parkprice": {
      const createMissing = formData.get("createMissing") === "on";
      const refetch = formData.get("refetch") === "on";
      await runJob("ParkPrice import", "parkprice", "all", requestedBy, async (job) => {
        const { importParkPrice } = await import("@/lib/parkprice");
        const lines: string[] = [];
        const summary = await importParkPrice({
          max: max ?? 300,
          createMissing,
          refetch,
          shouldStop: job.cancelled,
          log: (line) => {
            lines.push(line);
            if (lines.length > 40) lines.shift();
            console.log(`[parkprice] ${line}`);
            job.progress(line);
          },
        });
        return JSON.stringify(summary, null, 2) + (lines.length ? `\nlast log:\n${lines.join("\n")}` : "");
      });
      break;
    }
    default:
      throw new Error("Unknown job");
  }
  revalidatePath("/admin");
}

// ---- Leaflet helpers -------------------------------------------------------

function leafletDir(cc: string): string {
  return path.join(dataDir(), "leaflets", cc);
}

function leafletPdfPath(cc: string, flyerId: string): string {
  return path.join(leafletDir(cc), `${flyerId}.pdf`);
}

function maxPdfMb(): number {
  return Number(process.env.LEAFLET_MAX_PDF_MB || 60);
}

function strOrNull(raw: FormDataEntryValue | null, max = 500): string | null {
  const s = String(raw ?? "").trim();
  return s ? s.slice(0, max) : null;
}

function intOrNull(raw: FormDataEntryValue | null): number | null {
  const s = String(raw ?? "").trim();
  if (!s) return null;
  const n = Number(s);
  return Number.isFinite(n) ? Math.round(n) : null;
}

// Saves a PDF buffer as the archived copy for a leaflet (used by upload + create).
async function storePdfBuffer(cc: string, flyerId: string, buf: Buffer): Promise<{ sha256: string; sizeBytes: number }> {
  if (buf.subarray(0, 5).toString() !== "%PDF-") throw new Error("Not a PDF file (missing %PDF- header)");
  if (buf.length > maxPdfMb() * 1024 * 1024) throw new Error(`PDF larger than ${maxPdfMb()} MB`);
  fs.mkdirSync(leafletDir(cc), { recursive: true });
  fs.writeFileSync(leafletPdfPath(cc, flyerId), buf);
  return { sha256: createHash("sha256").update(buf).digest("hex"), sizeBytes: buf.length };
}

// Downloads a PDF from a pasted link (same headers the leaflet crawler uses
// so Lidl's CDN serves it). Used by the admin PDF control as an alternative
// to browser uploads, which choke on multi-MB bodies behind reverse proxies.
// Admin-only, but still SSRF-guarded: HTTPS-only, host allowlist (extensible
// via EXTRA_PDF_HOSTS), private-IP/DNS rejection, redirect revalidation and a
// streamed size cap.
const PDF_UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/120 Safari/537.36";
async function downloadPdfFromUrl(url: string): Promise<Buffer> {
  const { safeFetch, SafeFetchError, IMAGE_HOST_SUFFIXES } = await import("@/lib/net");
  let r;
  try {
    r = await safeFetch(url, {
      headers: { "user-agent": PDF_UA, accept: "application/pdf,*/*" },
      timeoutMs: 90_000,
      maxBytes: maxPdfMb() * 1024 * 1024,
      hostSuffixes: [
        ...IMAGE_HOST_SUFFIXES,
        "leaflets.schwarz",
        "schwarz",
        ...(process.env.EXTRA_PDF_HOSTS || "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean),
      ],
    });
  } catch (e) {
    if (e instanceof SafeFetchError && e.message === "HTTP 404") throw new Error("PDF link answered HTTP 404 — check the link is public/direct");
    throw new Error("Could not reach that PDF link (blocked, network error or timeout)");
  }
  const buf = r.body;
  if (buf.subarray(0, 5).toString() !== "%PDF-") throw new Error("That link did not return a PDF (missing %PDF- header)");
  if (buf.length > maxPdfMb() * 1024 * 1024) throw new Error(`PDF larger than ${maxPdfMb()} MB`);
  return buf;
}

// The one PDF source for set/create: an uploaded file wins; otherwise the
// selected server PDF; otherwise a pasted link is downloaded by the server.
async function pdfSource(formData: FormData, cc: string, flyerId: string): Promise<{ sha256: string; sizeBytes: number } | null> {
  const uploaded = await pdfFromForm(formData);
  if (uploaded) return storePdfBuffer(cc, flyerId, uploaded);
  const src = path.basename(String(formData.get("src") || ""));
  if (src.endsWith(".pdf")) return adoptServerPdf(cc, src, flyerId);
  const link = strOrNull(formData.get("url"), 1000);
  if (link) return storePdfBuffer(cc, flyerId, await downloadPdfFromUrl(link));
  return null;
}

// Shared field parser for create + edit: every Leaflet column is editable.
function leafletFields(formData: FormData) {
  return {
    name: String(formData.get("name") || "").trim().slice(0, 200),
    title: strOrNull(formData.get("title"), 200),
    flyerId: String(formData.get("flyerId") || "").trim().slice(0, 64),
    countryCode: String(formData.get("countryCode") || "").trim().toUpperCase().slice(0, 2),
    validFrom: parseDate(formData.get("validFrom")),
    validUntil: parseDate(formData.get("validUntil")),
    coverUrl: strOrNull(formData.get("coverUrl")),
    pdfUrl: strOrNull(formData.get("pdfUrl")),
    viewUrl: strOrNull(formData.get("viewUrl")),
    pages: intOrNull(formData.get("pages")),
    sizeBytes: intOrNull(formData.get("sizeBytes")),
    sha256: strOrNull(formData.get("sha256"), 64),
    pdfStored: formData.get("pdfStored") === "on",
    archivedAt: parseDate(formData.get("archivedAt")),
    fetchedAt: parseDate(formData.get("fetchedAt")),
  };
}

async function pdfFromForm(formData: FormData): Promise<Buffer | null> {
  const f = formData.get("pdf");
  if (!(f instanceof File) || f.size === 0) return null;
  return Buffer.from(await f.arrayBuffer());
}

export async function adminSaveLeaflet(formData: FormData) {
  await guard("leaflets");
  try {
    const id = Number(formData.get("id") || 0);
    if (!id) throw new Error("Leaflet id required");
    const prev = await prisma.leaflet.findUnique({ where: { id } });
    if (!prev) throw new Error("Leaflet no longer exists");
    const f = leafletFields(formData);
    if (!f.name) throw new Error("Name is required");
    if (!/^[A-Z]{2}$/.test(f.countryCode)) throw new Error("Country code must be two letters (e.g. PT)");
    if (!f.flyerId) throw new Error("Flyer ID is required");

    // If the PDF was archived and its location key changed, move the file too.
    if (prev.pdfStored && (prev.countryCode !== f.countryCode || prev.flyerId !== f.flyerId)) {
      const from = leafletPdfPath(prev.countryCode, prev.flyerId);
      if (fs.existsSync(from)) {
        fs.mkdirSync(leafletDir(f.countryCode), { recursive: true });
        fs.renameSync(from, leafletPdfPath(f.countryCode, f.flyerId));
      }
    }

    // fetchedAt is non-nullable: empty input keeps the existing value
    const { fetchedAt, ...rest } = f;
    const base = { ...rest, ...(fetchedAt ? { fetchedAt } : {}) };
    const uploaded = await pdfFromForm(formData);
    if (uploaded) {
      const { sha256, sizeBytes } = await storePdfBuffer(f.countryCode, f.flyerId, uploaded);
      await prisma.leaflet.update({
        where: { id },
        data: { ...base, sha256, sizeBytes, pdfStored: true, archivedAt: f.archivedAt ?? new Date() },
      });
    } else {
      await prisma.leaflet.update({ where: { id }, data: base });
    }
    setFlash(`Saved leaflet #${id} (${f.countryCode} · ${f.name}).`);
  } catch (err) {
    setFlash(err instanceof Error ? err.message : String(err), false);
  }
  revalidatePath("/admin");
  revalidatePath("/archive");
}

export async function adminCreateLeaflet(formData: FormData) {
  await guard("leaflets");
  try {
    const f = leafletFields(formData);
    if (!f.name) throw new Error("Name is required");
    if (!/^[A-Z]{2}$/.test(f.countryCode)) throw new Error("Country code must be two letters (e.g. PT)");
    const flyerId = f.flyerId || randomUUID();
    // uploaded file wins; else server PDF; else a pasted link is downloaded
    const pdf = await pdfSource(formData, f.countryCode, flyerId);
    const row = await prisma.leaflet.create({
      data: {
        ...f,
        flyerId,
        fetchedAt: f.fetchedAt ?? new Date(),
        ...(pdf ? { sha256: pdf.sha256, sizeBytes: pdf.sizeBytes, pdfStored: true, archivedAt: new Date() } : {}),
      },
    });
    setFlash(`Created leaflet #${row.id} (${f.countryCode} · ${f.name})${pdf ? " with archived PDF" : ""}.`);
  } catch (err) {
    setFlash(err instanceof Error ? err.message : String(err), false);
  }
  revalidatePath("/admin");
  revalidatePath("/archive");
}

// Copies (if another leaflet uses the file) or renames (if unclaimed) an
// existing server PDF into place for a leaflet, returning its hash + size.
async function adoptServerPdf(cc: string, src: string, flyerId: string): Promise<{ sha256: string; sizeBytes: number }> {
  const from = path.join(leafletDir(cc), src);
  if (!fs.existsSync(from)) throw new Error("That file is no longer on the server");
  const to = leafletPdfPath(cc, flyerId);
  const claimedBy = await prisma.leaflet.findFirst({
    where: { countryCode: cc, pdfStored: true, flyerId: src.replace(/\.pdf$/, "") },
    select: { id: true },
  });
  if (from !== to) {
    if (claimedBy) fs.copyFileSync(from, to);
    else fs.renameSync(from, to);
  }
  const content = fs.readFileSync(to);
  return { sha256: createHash("sha256").update(content).digest("hex"), sizeBytes: content.length };
}

// One action for all ways of setting a leaflet's archived PDF: an uploaded
// file wins; otherwise the selected server PDF (from the `src` dropdown);
// otherwise a pasted PDF link is downloaded by the server itself. This is
// what makes "choose from the menu" and "fetch by link" actually work.
export async function adminSetLeafletPdf(formData: FormData) {
  await guard("leaflets");
  try {
    const id = Number(formData.get("id") || 0);
    const leaflet = await prisma.leaflet.findUnique({ where: { id } });
    if (!leaflet) throw new Error("Leaflet not found");
    const link = strOrNull(formData.get("url"), 1000);
    const pdf = await pdfSource(formData, leaflet.countryCode, leaflet.flyerId);
    if (!pdf) throw new Error("Choose a file, pick a PDF from the server list, or paste a PDF link first");
    const how = (await pdfFromForm(formData)) ? "Uploaded" : !link && String(formData.get("src") || "").endsWith(".pdf") ? `Attached ${path.basename(String(formData.get("src")))}` : "Fetched from link";
    setFlash(`${how} PDF for #${id} (${(pdf.sizeBytes / 1024 / 1024).toFixed(1)} MB).`);
    await prisma.leaflet.update({
      where: { id },
      data: { sha256: pdf.sha256, sizeBytes: pdf.sizeBytes, pdfStored: true, archivedAt: new Date() },
    });
  } catch (err) {
    setFlash(err instanceof Error ? err.message : String(err), false);
  }
  revalidatePath("/admin");
  revalidatePath("/archive");
}

// Media manager: delete a file from data/images, data/leaflets/<CC>/ or
// data/manuals/ and keep the database rows consistent with the disk.
export async function adminDeleteMedia(formData: FormData) {
  const admin = await guard("media");
  try {
    const kind = String(formData.get("kind") || "");
    const file = path.basename(String(formData.get("file") || "")); // basename blocks path traversal
    if (!file) throw new Error("File required");
    if (kind === "image") {
      const p = path.join(dataDir(), "images", file);
      if (!fs.existsSync(p)) throw new Error("File not found");
      fs.rmSync(p);
      await recordAudit({ actor: admin.email, action: "media.delete", target: `images/${file}` });
      setFlash(`Deleted image ${file}. Products that used it fall back to their other images.`);
    } else if (kind === "leaflet") {
      const cc = String(formData.get("cc") || "").toUpperCase();
      if (!/^[A-Z]{2}$/.test(cc)) throw new Error("Country code required");
      const p = path.join(dataDir(), "leaflets", cc, file);
      if (!fs.existsSync(p)) throw new Error("File not found");
      fs.rmSync(p);
      const flyerId = file.replace(/\.pdf$/, "");
      const r = await prisma.leaflet.updateMany({ where: { countryCode: cc, flyerId }, data: { pdfStored: false } });
      await recordAudit({ actor: admin.email, action: "media.delete", target: `leaflets/${cc}/${file}`, detail: `${r.count} leaflet row(s) reset to cover-only` });
      setFlash(`Deleted leaflet PDF ${cc}/${file}${r.count ? `; ${r.count} leaflet row(s) now show “cover only”` : ""}.`);
    } else if (kind === "manual") {
      // manuals live in per-product subfolders: data/manuals/<erp>/<sha>.pdf —
      // `file` is the path relative to data/manuals, verified to stay inside it
      const root = path.join(dataDir(), "manuals");
      const p = path.resolve(root, file);
      if (!p.startsWith(root + path.sep)) throw new Error("Invalid path");
      if (!fs.existsSync(p)) throw new Error("File not found");
      const base = path.basename(p);
      fs.rmSync(p);
      try {
        if (fs.readdirSync(path.dirname(p)).length === 0) fs.rmdirSync(path.dirname(p));
      } catch {
        // folder not empty or already gone — fine
      }
      const r = await prisma.manual.updateMany({ where: { storedPath: { contains: base } }, data: { stored: false, storedPath: null } });
      await recordAudit({ actor: admin.email, action: "media.delete", target: `manuals/${file}`, detail: `${r.count} manual row(s) reset` });
      setFlash(`Deleted manual file ${file}${r.count ? `; ${r.count} manual row(s) reset and will re-fetch` : ""}.`);
    } else {
      throw new Error("Unknown media kind");
    }
  } catch (err) {
    setFlash(err instanceof Error ? err.message : String(err), false);
  }
  revalidatePath("/admin");
  revalidatePath("/archive");
}

export async function adminDeleteLeaflet(formData: FormData) {
  const admin = await guard("media");
  const id = Number(formData.get("id") || 0);
  if (!id) throw new Error("Leaflet id required");
  const leaflet = await prisma.leaflet.findUnique({ where: { id } });
  if (!leaflet) return;
  if (leaflet.pdfStored) {
    const file = path.join(dataDir(), "leaflets", leaflet.countryCode, `${leaflet.flyerId}.pdf`);
    try {
      fs.rmSync(file, { force: true });
    } catch {
      // file already gone — fine
    }
  }
  await prisma.leaflet.delete({ where: { id } });
  await recordAudit({
    actor: admin.email,
    action: "leaflet.delete",
    target: `leaflet #${id} (${leaflet.countryCode} · ${leaflet.flyerId})`,
    detail: leaflet.pdfStored ? "archived PDF removed from disk" : null,
  });
  revalidatePath("/admin");
  revalidatePath("/archive");
}

// ---- Notification centre (operations) ---------------------------------------

// Re-queues ONE delivery channel (email | whatsapp | all) by resetting that
// channel's flag, attempt counter, error and retry timer — the next delivery
// pass sends it again. A succeeded channel is never reset (retrying only the
// failed channel can't accidentally resend a delivered message). Audited.
export async function adminRetryNotification(formData: FormData) {
  const admin = await guard("notifications");
  try {
    const id = Number(formData.get("id") || 0);
    const channel = String(formData.get("channel") || "all");
    if (!["email", "whatsapp", "all"].includes(channel)) throw new Error("Unknown retry channel");
    const n = await prisma.notification.findUnique({ where: { id } });
    if (!n) throw new Error("Notification not found");
    const emailRetryable = n.viaEmail && !n.emailed;
    const waRetryable = n.viaWhatsapp && !n.whatsapp;
    const emailReset = channel !== "whatsapp" && emailRetryable
      ? { emailed: false, emailAttempts: 0, lastEmailError: null, emailNextRetryAt: null }
      : {};
    const waReset = channel !== "email" && waRetryable
      ? { whatsapp: false, whatsappAttempts: 0, lastWhatsappError: null, whatsappNextRetryAt: null }
      : {};
    if (Object.keys(emailReset).length === 0 && Object.keys(waReset).length === 0) {
      throw new Error("Nothing to retry for that channel — it was either not requested or already delivered");
    }
    await prisma.notification.update({
      where: { id },
      data: { ...emailReset, ...waReset, processing: false, processingAt: null },
    });
    await recordAudit({
      actor: admin.email,
      action: "notification.retry",
      target: `notification #${id} (user #${n.userId})`,
      detail: `channel=${channel}`,
    });
    setFlash(`Re-queued ${channel === "all" ? "all pending channels" : channel} of notification #${id} for delivery.`);
  } catch (err) {
    setFlash(err instanceof Error ? err.message : String(err), false);
  }
  revalidatePath("/admin");
}

// Cancels a pending notification by deleting it (sent history is kept, so this
// only ever removes undelivered rows). Audited.
export async function adminCancelNotification(formData: FormData) {
  const admin = await guard("notifications");
  try {
    const id = Number(formData.get("id") || 0);
    const n = await prisma.notification.findUnique({ where: { id } });
    if (!n) throw new Error("Notification not found");
    const emailDone = n.emailed || !n.viaEmail;
    const waDone = n.whatsapp || !n.viaWhatsapp;
    if (emailDone && waDone) throw new Error("Already delivered — use retry instead of cancelling");
    await prisma.notification.delete({ where: { id } });
    await recordAudit({ actor: admin.email, action: "notification.cancel", target: `notification #${id} (user #${n.userId})`, detail: n.title.slice(0, 120) });
    setFlash(`Cancelled pending notification #${id}.`);
  } catch (err) {
    setFlash(err instanceof Error ? err.message : String(err), false);
  }
  revalidatePath("/admin");
}

// ---- Media orphan sweep (operations) ----------------------------------------
//
// The Media tab listing is the dry run; this action deletes every unclaimed
// file of one media type. Bounded at MAX_SWEEP files per run and requires an
// explicit confirmation checkbox.

const MAX_SWEEP = 2000;

function listFiles(root: string, relPrefix = ""): { name: string; rel: string }[] {
  if (!fs.existsSync(root)) return [];
  const out: { name: string; rel: string }[] = [];
  for (const e of fs.readdirSync(root, { withFileTypes: true })) {
    const rel = relPrefix ? `${relPrefix}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...listFiles(path.join(root, e.name), rel));
    else if (e.isFile()) out.push({ name: e.name, rel });
  }
  return out;
}

export async function adminCleanOrphans(formData: FormData) {
  const admin = await guard("media");
  try {
    if (formData.get("confirm") !== "on") throw new Error("Tick the confirmation box — this permanently deletes unclaimed files");
    const kind = String(formData.get("kind") || "");
    if (!["images", "leaflets", "manuals"].includes(kind)) throw new Error("Unknown media kind");
    const root = path.join(dataDir(), kind);
    const files = listFiles(root).slice(0, MAX_SWEEP);
    let deleted = 0;
    let bytes = 0;
    for (const f of files) {
      try {
        let claimed: unknown = null;
        if (kind === "images") {
          claimed = await prisma.product.findFirst({ where: { storedImages: { contains: f.name } }, select: { erpNumber: true } });
        } else if (kind === "leaflets") {
          const cc = f.rel.split("/")[0];
          if (!/^[A-Z]{2}$/.test(cc)) continue;
          claimed = await prisma.leaflet.findFirst({ where: { flyerId: f.name.replace(/\.pdf$/, "") }, select: { id: true } });
        } else {
          const base = path.basename(f.rel);
          claimed = await prisma.manual.findFirst({ where: { storedPath: { contains: base } }, select: { id: true } });
        }
        if (claimed) continue;
        const p = path.resolve(root, f.rel);
        if (!p.startsWith(root + path.sep)) continue;
        bytes += fs.statSync(p).size;
        fs.rmSync(p);
        deleted++;
        try {
          if (fs.readdirSync(path.dirname(p)).length === 0) fs.rmdirSync(path.dirname(p));
        } catch {
          // folder not empty — fine
        }
      } catch {
        // vanished mid-sweep — continue
      }
    }
    await recordAudit({ actor: admin.email, action: "media.clean-orphans", target: kind, detail: `${deleted} file(s), ${(bytes / 1024 / 1024).toFixed(1)} MB freed` });
    setFlash(`Orphan sweep (${kind}): deleted ${deleted} unclaimed file(s), ${(bytes / 1024 / 1024).toFixed(1)} MB freed.`);
  } catch (err) {
    setFlash(err instanceof Error ? err.message : String(err), false);
  }
  revalidatePath("/admin");
}
