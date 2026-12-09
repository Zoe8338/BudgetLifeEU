import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import fs from "node:fs";
import path from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { prisma } from "./db.ts";
import { safeFetch, SafeFetchError } from "./net.ts";
import { browserCaptureEnabled, captureRenderedPage } from "./archiveBrowser.ts";
import {
  ARCHIVE_HOST_SUFFIXES,
  ARCHIVE_MAX_HTML_BYTES,
  archiveBackoffMs,
  archiveRelPath,
  canonicalizeUrl,
  contentSha256,
  extractArchiveLinks,
  extractImageUrls,
  extractPageTitle,
  extractStylesheetLinks,
  hostAllowed,
  isMeaningfulCapture,
  isSafeArchiveRelPath,
  safeErp,
  sanitizeArchivedHtml,
  validateArchiveUrl,
} from "./archiveSanitize.ts";

// Preserved copies of the original Lidl product pages ("Wayback-style"
// snapshots). Captures run only from admin-initiated background jobs: the
// public product page only reads existing snapshots, so browsing never
// triggers outbound fetches.
//
// Capture method: when a headless chromium is available (ARCHIVE_BROWSER=1)
// the page is rendered first so JavaScript-built galleries and lazy-loaded
// images are part of the stored DOM, with a screenshot as fallback aid;
// otherwise the SSR HTML response is archived. Stylesheets and product images
// are inlined either way so the look survives Lidl removing its CDN files.
// With ARCHIVE_INTERACTIVE=1 the page's own scripts are kept so the archived
// page hydrates like the live one — they only ever run inside the opaque-
// origin sandbox of the serving route (no cookies, forms or popups), so
// purchasing through an archive is impossible. See
// src/app/api/archives/[id]/page/route.ts for the serving isolation model.
// Snapshots are stored gzip-compressed on disk under DATA_DIR/archives and
// served with a sandboxing CSP — see src/app/api/archives/[id]/page/route.ts.

const FETCH_TIMEOUT_MS = 45_000;
// Hard per-URL ceiling so capture runs cannot exhaust the disk; old snapshots
// are never auto-deleted, the cap only refuses new ones. Configurable via
// ARCHIVE_MAX_SNAPSHOTS (10–1000).
export const MAX_SNAPSHOTS_PER_URL = Math.max(
  10,
  Math.min(Number(process.env.ARCHIVE_MAX_SNAPSHOTS || 100), 1000),
);

const USER_AGENT = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/120 Safari/537.36";
// polite pacing between capture chunks in a bulk/crawl pass
const ARCHIVE_DELAY_MS = Math.max(0, Number(process.env.ARCHIVE_DELAY_MS || 1000));
// small worker pool for archive crawls — controlled concurrency, never a
// request storm against Lidl (headless-browser captures serialize inside
// archiveBrowser.ts anyway)
const ARCHIVE_CONCURRENCY = Math.max(1, Math.min(Number(process.env.ARCHIVE_CONCURRENCY || 2), 6));
// one archival crawl processes at least this many pages by default; the hard
// ceiling only exists to keep a fat-fingered admin input bounded
export const DEFAULT_ARCHIVE_CRAWL = Math.max(1, Number(process.env.ARCHIVE_CRAWL_PAGES || 2000));
export const HARD_MAX_ARCHIVE_CRAWL = 50_000;
// links discovered from archived pages queued per capture
const DISCOVER_LINKS_PER_PAGE = 12;
// ARCHIVE_INTERACTIVE=1 keeps the page's own scripts in the stored snapshot so
// the archived page renders/hydrates like the live one (working gallery). It
// only ever runs in a double-sandboxed opaque origin (no cookies, no forms,
// no popups, no top navigation — see the serving route), so purchasing or
// signing in through an archive is impossible. Default off = fully static.
const INTERACTIVE = process.env.ARCHIVE_INTERACTIVE === "1";
// product images are inlined as data URIs so they survive Lidl deleting the
// CDN files (gallery screenshots of the past stay complete). Generous caps:
// enough for a fully illustrated product page, still bounded storage.
const INLINE_IMG_MAX = 48;
const INLINE_IMG_MAX_BYTES = 3_000_000;
const INLINE_IMG_MAX_TOTAL = 24 * 1024 * 1024;
const INLINE_IMG_TIMEOUT_MS = 20_000;
// fonts/icons/background images referenced by inlined CSS get the same
// treatment so the archived page is self-contained
const CSS_ASSET_MAX = 30;
const CSS_ASSET_MAX_BYTES = 1_500_000;
const CSS_ASSET_MAX_TOTAL = 8 * 1024 * 1024;
const CSS_ASSET_TIMEOUT_MS = 15_000;

export type CaptureResult = {
  ok: boolean;
  archiveId: string | null;
  duplicate: boolean;
  error: string | null;
  notFound: boolean;
};

// ---- Canonical URL registry (ArchivedUrl) ----

// One registry row per Lidl URL identity. Existing rows keep their kind/
// source; only missing rows are created. Never throws — archival queueing
// must never break product ingestion or a running capture pass.
export async function ensureArchivedUrl(opts: {
  url: string;
  erpNumber?: string | null;
  countryCode?: string | null;
  kind?: string;
  source?: string;
}): Promise<{ id: string; isNew: boolean; notFound: boolean } | null> {
  const canonical = canonicalizeUrl(opts.url);
  if (!canonical) return null;
  try {
    const existing = await prisma.archivedUrl.findUnique({ where: { url: canonical } });
    if (existing) return { id: existing.id, isNew: false, notFound: existing.notFound };
    const host = (() => {
      try {
        return new URL(canonical).hostname;
      } catch {
        return "";
      }
    })();
    const created = await prisma.archivedUrl.create({
      data: {
        id: randomUUID(),
        url: canonical,
        host,
        kind: opts.kind ?? "product",
        source: opts.source ?? "crawl",
        countryCode: opts.countryCode ?? null,
        erpNumber: opts.erpNumber ?? null,
      },
    });
    return { id: created.id, isNew: true, notFound: false };
  } catch {
    try {
      const existing = await prisma.archivedUrl.findUnique({ where: { url: canonical } });
      return existing ? { id: existing.id, isNew: false, notFound: existing.notFound } : null;
    } catch {
      return null;
    }
  }
}

function ccFromHost(host: string): string | null {
  if (/\.lidl\.co\.uk$/i.test(host)) return "GB";
  const m = host.match(/\.lidl\.([a-z]{2})(\.|$)/i);
  if (m) return m[1].toUpperCase();
  return null;
}

// Keeps the registry in sync with the Listing table (every store-page URL
// becomes an ArchivedUrl row) and links snapshots created before the registry
// existed. Throttled per process; everything is best-effort.
const gReconcile = globalThis as unknown as { __budgetlifeArchiveReconcile?: number };
export async function reconcileArchivedUrls(): Promise<void> {
  if (Date.now() - (gReconcile.__budgetlifeArchiveReconcile ?? 0) < 10 * 60_000) return;
  gReconcile.__budgetlifeArchiveReconcile = Date.now();
  try {
    let cursor = 0;
    for (;;) {
      const listings = await prisma.listing.findMany({
        where: { url: { not: null }, id: { gt: cursor } },
        select: { id: true, url: true, countryCode: true, erpNumber: true },
        orderBy: { id: "asc" },
        take: 2000,
      });
      if (!listings.length) break;
      cursor = listings[listings.length - 1].id;
      const seen = new Set<string>();
      const rows = [];
      for (const l of listings) {
        const canonical = canonicalizeUrl(l.url!);
        if (!canonical || seen.has(canonical)) continue;
        seen.add(canonical);
        rows.push({
          id: randomUUID(),
          url: canonical,
          host: new URL(canonical).hostname,
          kind: "product",
          source: "crawl",
          countryCode: l.countryCode,
          erpNumber: l.erpNumber,
        });
      }
      for (let i = 0; i < rows.length; i += 500) {
        const batch = rows.slice(i, i + 500);
        // createMany's skipDuplicates is unsupported on SQLite — filter
        // against existing URLs first instead
        const have = new Set(
          (
            await prisma.archivedUrl.findMany({
              where: { url: { in: batch.map((r) => r.url) } },
              select: { url: true },
            })
          ).map((r) => r.url),
        );
        const fresh = batch.filter((r) => !have.has(r.url));
        if (fresh.length) await prisma.archivedUrl.createMany({ data: fresh });
      }
    }
    // link legacy snapshots (created before the registry) to URL rows
    const legacy = await prisma.pageArchive.findMany({
      where: { urlId: null, status: "success" },
      select: { id: true, url: true },
      take: 2000,
    });
    for (const a of legacy) {
      const canonical = canonicalizeUrl(a.url);
      if (!canonical) continue;
      const u = await ensureArchivedUrl({ url: canonical });
      if (u) await prisma.pageArchive.update({ where: { id: a.id }, data: { urlId: u.id } }).catch(() => null);
    }
  } catch {
    // reconcile is best-effort
  }
}

function dataDir(): string {
  return path.resolve(process.env.DATA_DIR || "data");
}

function archivesRoot(): string {
  return path.join(dataDir(), "archives");
}

// Process-local guard: one capture per product at a time (jobs only start on
// one instance, and startAdminJob already serializes whole job runs).
const g = globalThis as unknown as { __budgetlifeArchiveLocks?: Set<string> };
const locks: Set<string> = (g.__budgetlifeArchiveLocks ??= new Set());

// Captures one Lidl page (product or discovered non-product page). Never
// throws for capture problems — failures are recorded as a status="failed"
// row (diagnostics only, never served) plus registry bookkeeping on the URL
// (known 404s are flagged so ordinary passes skip them; temporary failures
// increment a retry counter with backoff). Throws only for caller mistakes
// (unknown product for product captures, invalid input) so admin actions can
// show them.
export async function captureArchive(opts: {
  erp?: string | null;
  url: string;
  countryCode: string;
  // explicit retries (admin "retry capture") may re-check known 404 URLs;
  // ordinary crawl passes never set this
  force?: boolean;
  onProgress?: (line: string) => void;
}): Promise<CaptureResult> {
  const erp = opts.erp ?? null;
  const onProgress = opts.onProgress;
  const progress = (line: string) => onProgress?.(line);

  if (erp) {
    const product = await prisma.product.findUnique({ where: { erpNumber: erp }, select: { erpNumber: true } });
    if (!product) throw new Error("Unknown product");
  }

  let url: URL;
  try {
    url = validateArchiveUrl(opts.url);
  } catch (err) {
    throw err instanceof Error ? err : new Error("Invalid URL");
  }
  const cc = opts.countryCode.toUpperCase();
  if (!/^[A-Z]{2}$/.test(cc)) throw new Error("Invalid country code");

  const urlRow = await ensureArchivedUrl({
    url: url.toString(),
    erpNumber: erp,
    countryCode: cc,
    kind: erp ? "product" : "info",
  });
  const lockKey = urlRow?.id ?? erp ?? url.toString();
  if (locks.has(lockKey)) {
    return { ok: false, archiveId: null, duplicate: false, error: "A capture for this page is already running", notFound: false };
  }
  locks.add(lockKey);
  try {
    if (urlRow?.notFound && !opts.force) {
      return { ok: false, archiveId: null, duplicate: false, error: "URL previously returned 404", notFound: true };
    }
    const existing = await prisma.pageArchive.count({
      where: urlRow
        ? { urlId: urlRow.id, status: "success" }
        : { erpNumber: erp ?? undefined, status: "success" },
    });
    if (existing >= MAX_SNAPSHOTS_PER_URL) {
      throw new Error(`This page already has ${MAX_SNAPSHOTS_PER_URL} archived snapshots`);
    }

    progress(`Fetching ${url.host}${url.pathname}`);
    let html: string;
    let finalUrl: string;
    let screenshot: Buffer | null = null;
    let rendered = false;
    let httpStatus: number | null = null;
    try {
      // 1:1 capture: render the page in headless chromium when available —
      // the gallery/images are built by JavaScript and invisible to a plain
      // HTML fetch. Falls back to the SSR response otherwise.
      const renderedCapture = await captureRenderedPage(url.toString());
      if (renderedCapture) {
        html = renderedCapture.html;
        finalUrl = renderedCapture.finalUrl;
        screenshot = renderedCapture.screenshot;
        rendered = true;
        httpStatus = renderedCapture.status;
        progress("Captured rendered page (headless browser)");
      } else {
        const res = await safeFetch(url.toString(), {
          headers: { "user-agent": USER_AGENT, accept: "text/html,application/xhtml+xml" },
          timeoutMs: FETCH_TIMEOUT_MS,
          maxBytes: ARCHIVE_MAX_HTML_BYTES,
          hostSuffixes: ARCHIVE_HOST_SUFFIXES,
        });
        if (!/text\/html|application\/xhtml/i.test(res.contentType ?? "text/html")) {
          throw new SafeFetchError(`Unexpected content type ${res.contentType ?? "unknown"}`);
        }
        html = res.body.toString("utf8");
        finalUrl = res.finalUrl;
      }
    } catch (err) {
      const msg = err instanceof SafeFetchError ? err.message : "Could not reach the URL";
      await recordUrlFailure(urlRow, msg);
      await recordFailure({ erp, cc, url: url.toString(), error: msg });
      progress(`Capture failed: ${msg}`);
      return { ok: false, archiveId: null, duplicate: false, error: msg, notFound: isNotFoundStatus(msg) };
    }

    if (httpStatus === 404 || httpStatus === 410) {
      const msg = `HTTP ${httpStatus} — page does not exist`;
      await recordUrlFailure(urlRow, msg);
      await recordFailure({ erp, cc, url: url.toString(), error: msg });
      progress(`Capture failed: ${msg}`);
      return { ok: false, archiveId: null, duplicate: false, error: msg, notFound: true };
    }

    const meaningful = isMeaningfulCapture(html);
    if (!meaningful.ok) {
      await recordUrlFailure(urlRow, meaningful.reason ?? "Empty capture");
      await recordFailure({ erp, cc, url: url.toString(), error: meaningful.reason ?? "Empty capture" });
      progress(`Capture failed: ${meaningful.reason}`);
      return { ok: false, archiveId: null, duplicate: false, error: meaningful.reason, notFound: false };
    }

    let clean = sanitizeArchivedHtml(html, finalUrl, { keepScripts: INTERACTIVE });
    // inline the page's own stylesheets (and the fonts/icons/background
    // images they reference) so the archived page keeps the original look
    // even after Lidl removes the CSS from their CDN
    clean = await inlineStylesheets(clean, finalUrl, progress);
    clean = await inlineCssAssets(clean, finalUrl, progress);
    // inline the product images (data URIs) so the archived page stays
    // complete even after Lidl deletes them from the CDN
    clean = await inlineImages(clean, finalUrl, progress);
    const sha = contentSha256(clean);

    // Identical content already archived for this URL: keep the older
    // snapshot, nothing new is stored.
    const dupe = await prisma.pageArchive.findFirst({
      where: {
        status: "success",
        sha256: sha,
        ...(urlRow ? { urlId: urlRow.id } : { erpNumber: erp ?? undefined, countryCode: cc }),
      },
      select: { id: true, capturedAt: true },
    });
    if (dupe) {
      await prisma.archivedUrl
        .update({
          where: { id: urlRow!.id },
          data: { lastAttemptAt: new Date(), lastSuccessAt: new Date(), lastError: null, failCount: 0 },
        })
        .catch(() => null);
      progress("Identical snapshot already archived");
      return { ok: true, archiveId: dupe.id, duplicate: true, error: null, notFound: false };
    }

    const id = randomUUID();
    const rel = archiveRelPath(erp ?? "unknown", id);
    const file = path.join(dataDir(), rel);
    mkdirSync(path.dirname(file), { recursive: true });
    const gz = gzipSync(Buffer.from(clean, "utf8"));
    writeFileSync(file, gz);

    let screenshotPath: string | null = null;
    if (screenshot && screenshot.length) {
      try {
        const relShot = `archives/${safeErp(erp ?? "unknown")}/${id}/screenshot.jpg`;
        writeFileSync(path.join(dataDir(), relShot), screenshot);
        screenshotPath = relShot;
      } catch {
        // screenshot storage is best-effort
      }
    }

    const title = extractPageTitle(clean);
    await prisma.pageArchive.create({
      data: {
        id,
        erpNumber: erp,
        urlId: urlRow?.id,
        countryCode: cc,
        url: url.toString().slice(0, 2000),
        finalUrl: finalUrl.slice(0, 2000),
        title,
        status: "success",
        sha256: sha,
        bytes: gz.length,
        storedPath: rel,
        screenshotPath,
        rendered,
      },
    });
    if (urlRow) {
      await prisma.archivedUrl
        .update({
          where: { id: urlRow.id },
          data: { lastAttemptAt: new Date(), lastSuccessAt: new Date(), lastError: null, failCount: 0, notFound: false },
        })
        .catch(() => null);
    }
    progress(`Archived (${(gz.length / 1024).toFixed(0)} kB${screenshotPath ? ", screenshot saved" : ""})`);
    // discovery: queue allowlisted Lidl pages linked from this one (never
    // blocks or fails the capture itself)
    try {
      const discovered = await discoverLinkedUrls(clean, finalUrl);
      if (discovered) progress(`Discovered ${discovered} new Lidl page${discovered === 1 ? "" : "s"} from links`);
    } catch {
      // discovery is best-effort
    }
    return { ok: true, archiveId: id, duplicate: false, error: null, notFound: false };
  } finally {
    locks.delete(lockKey);
  }
}

function isNotFoundStatus(msg: string): boolean {
  return /\bHTTP (404|410)\b/.test(msg);
}

async function recordUrlFailure(
  urlRow: { id: string } | null,
  msg: string,
): Promise<void> {
  if (!urlRow) return;
  const notFound = isNotFoundStatus(msg);
  try {
    await prisma.archivedUrl.update({
      where: { id: urlRow.id },
      data: {
        lastAttemptAt: new Date(),
        lastError: msg.slice(0, 500),
        ...(notFound ? { notFound: true } : { failCount: { increment: 1 } }),
      },
    });
  } catch {
    // diagnostics only
  }
}


// Fetches a snapshot's stylesheet links (allowlisted Lidl hosts only, small
// byte caps) and inlines them as <style> blocks so the archived page keeps
// its original appearance even if Lidl later deletes the CSS files. Relative
// url() references inside the inlined CSS keep resolving against the pinned
// <base href>. Failures leave the original <link> in place — the CDN copy is
// still referenced as a fallback.
const INLINE_CSS_MAX_PER_FILE = 1024 * 1024;
const INLINE_CSS_MAX_TOTAL = 4 * 1024 * 1024;
const INLINE_CSS_TIMEOUT_MS = 15_000;

export async function inlineStylesheets(
  html: string,
  baseUrl: string,
  progress?: (line: string) => void,
): Promise<string> {
  let inlined = 0;
  let totalBytes = 0;
  let out = html;
  for (const { tag, url } of extractStylesheetLinks(html, baseUrl)) {
    if (totalBytes >= INLINE_CSS_MAX_TOTAL) break;
    try {
      const res = await safeFetch(url, {
        headers: { "user-agent": USER_AGENT, accept: "text/css,*/*;q=0.1" },
        timeoutMs: INLINE_CSS_TIMEOUT_MS,
        maxBytes: INLINE_CSS_MAX_PER_FILE,
        hostSuffixes: ARCHIVE_HOST_SUFFIXES,
      });
      if (!/text\/css|text\/plain/i.test(res.contentType ?? "text/css")) continue;
      const css = res.body.toString("utf8").replace(/<\/(style)/gi, "<\\/$1");
      if (!css.trim()) continue;
      totalBytes += css.length;
      // function replacement so `$` sequences inside the CSS stay literal
      out = out.replace(tag, () => `<style data-budgetlife-inlined="${url}">${css}</style>`);
      inlined++;
    } catch {
      // CSS unreachable at capture time — the original <link> stays as fallback
    }
  }
  if (inlined) progress?.(`Inlined ${inlined} stylesheet${inlined === 1 ? "" : "s"}`);
  return out;
}

async function recordFailure(opts: { erp: string | null; cc: string; url: string; error: string }): Promise<void> {
  try {
    await prisma.pageArchive.create({
      data: {
        id: randomUUID(),
        erpNumber: opts.erp,
        countryCode: opts.cc,
        url: opts.url.slice(0, 2000),
        status: "failed",
        error: opts.error.slice(0, 1000),
      },
    });
  } catch {
    // diagnostics only — a failed diagnostics write must never break a job
  }
}

// Archive crawl over the canonical URL registry. PRIORITY: pages that have
// NEVER been archived successfully first (known 404s are excluded entirely;
// temporary failures only come back after their backoff window), and only
// then previously-archived URLs older than the re-archive window get fresh
// historical snapshots. Runs a small worker pool (ARCHIVE_CONCURRENCY, 2 by
// default) with polite pacing, re-queries the work list in batches so it can
// resume after interruption without duplicate work, and processes at least
// 2,000 pages per run by default (ARCHIVE_CRAWL_PAGES).
export async function archiveUrlCrawl(
  opts: {
    max?: number;
    countries?: string[];
    // restrict the work list to these products (all their countries) — used
    // by the per-crawl pass so a crawled item is archived everywhere it shows
    erps?: string[];
    rearchiveDays?: number;
    shouldStop?: () => boolean;
    onProgress?: (line: string) => void;
  } = {},
): Promise<{ processed: number; captured: number; duplicates: number; failed: number; notFound: number; recrawled: number }> {
  const budget = Math.max(1, Math.min(Math.floor(opts.max ?? DEFAULT_ARCHIVE_CRAWL), HARD_MAX_ARCHIVE_CRAWL));
  const wanted = opts.countries?.map((c) => c.toUpperCase()).filter((c) => /^[A-Z]{2}$/.test(c));
  const erpWanted = opts.erps?.length ? [...new Set(opts.erps)].slice(0, 2000) : null;
  const rearchiveDays = opts.rearchiveDays ?? Number(process.env.ARCHIVE_REARCHIVE_DAYS || 0);
  const progress = opts.onProgress;
  const summary = { processed: 0, captured: 0, duplicates: 0, failed: 0, notFound: 0, recrawled: 0 };
  let budgetLeft = budget;
  const stop = () => opts.shouldStop?.() ?? false;

  const fetchBatch = async (mode: "new" | "recrawl", take: number) => {
    const now = Date.now();
    // never fetch a URL before even the minimum backoff window has passed
    const backoffFloor = new Date(now - 5 * 60_000);
    if (mode === "new") {
      return prisma.archivedUrl.findMany({
        where: {
          notFound: false,
          lastSuccessAt: null,
          OR: [{ lastAttemptAt: null }, { lastAttemptAt: { lt: backoffFloor } }],
          ...(wanted?.length ? { countryCode: { in: wanted } } : {}),
          ...(erpWanted ? { erpNumber: { in: erpWanted } } : {}),
        },
        orderBy: [{ lastAttemptAt: "asc" }, { addedAt: "asc" }],
        take,
      });
    }
    return prisma.archivedUrl.findMany({
      where: {
        notFound: false,
        lastSuccessAt: { not: null, lt: new Date(now - rearchiveDays * 86_400_000) },
        OR: [{ lastAttemptAt: null }, { lastAttemptAt: { lt: backoffFloor } }],
        ...(wanted?.length ? { countryCode: { in: wanted } } : {}),
        ...(erpWanted ? { erpNumber: { in: erpWanted } } : {}),
      },
      orderBy: { lastSuccessAt: "asc" },
      take,
    });
  };

  const processRow = async (
    row: { url: string; erpNumber: string | null; countryCode: string | null; host: string },
    recrawl: boolean,
  ): Promise<void> => {
    const cc = row.countryCode ?? ccFromHost(row.host) ?? "EU";
    try {
      const r = await captureArchive({
        erp: row.erpNumber,
        url: row.url,
        countryCode: cc,
        onProgress: progress,
      });
      summary.processed++;
      if (r.ok) {
        if (r.duplicate) {
          summary.duplicates++;
        } else {
          summary.captured++;
          if (recrawl) summary.recrawled++;
        }
      } else if (r.notFound) {
        summary.notFound++;
      } else {
        summary.failed++;
      }
    } catch (err) {
      // one bad row (snapshot cap reached, disallowed URL) must not kill the pass
      summary.processed++;
      summary.failed++;
      progress?.(`${row.url}: ${err instanceof Error ? err.message : "capture failed"}`);
    }
  };

  for (const mode of ["new", "recrawl"] as const) {
    if (mode === "recrawl" && rearchiveDays <= 0) break;
    while (budgetLeft > 0 && !stop()) {
      let batch = await fetchBatch(mode, Math.min(400, budgetLeft * 2));
      const now = Date.now();
      batch = batch.filter((r) => !r.lastAttemptAt || r.lastAttemptAt.getTime() < now - archiveBackoffMs(r.failCount));
      if (!batch.length) break;
      for (let i = 0; i < batch.length && budgetLeft > 0 && !stop(); i += ARCHIVE_CONCURRENCY) {
        const chunk = batch.slice(i, i + ARCHIVE_CONCURRENCY);
        budgetLeft -= chunk.length;
        await Promise.all(chunk.map((row) => processRow(row, mode === "recrawl")));
        await new Promise((resolve) => setTimeout(resolve, ARCHIVE_DELAY_MS));
        if (summary.processed && summary.processed % 50 < ARCHIVE_CONCURRENCY) {
          progress?.(
            `Archive crawl: ${summary.processed}/${budget - budgetLeft} of budget — ${summary.captured} captured, ` +
              `${summary.notFound} not found, ${summary.failed} failed, ${summary.duplicates} unchanged`,
          );
        }
      }
    }
  }
  return summary;
}

// Backwards-compatible entry point used by the crawler and the admin bulk
// action: reconciles the URL registry with the Listing table, then runs the
// URL-priority crawl (never-archived first).
export async function archiveProductPages(
  opts: {
    maxPerRun?: number;
    countries?: string[];
    // item-driven coverage: archive these products in every country they are
    // listed in (the crawler passes the items it just crawled)
    erps?: string[];
    shouldStop?: () => boolean;
    onProgress?: (line: string) => void;
  } = {},
): Promise<{ products: number; processed: number; captured: number; duplicates: number; failed: number; notFound: number }> {
  await reconcileArchivedUrls();
  const r = await archiveUrlCrawl({
    max: opts.maxPerRun,
    countries: opts.countries,
    erps: opts.erps,
    shouldStop: opts.shouldStop,
    onProgress: opts.onProgress,
  });
  return {
    products: 0,
    processed: r.processed,
    captured: r.captured,
    duplicates: r.duplicates,
    failed: r.failed,
    notFound: r.notFound,
  };
}

// Explicit admin request for ONE product: captures its page in every Lidl
// country shop it is listed in (countries that already have a snapshot are
// re-fetched too — the content dedupe collapses unchanged ones). URLs known
// to return 404 are skipped: they are never retried outside an explicit
// per-snapshot retry.
export async function archiveProductEverywhere(
  erp: string,
  opts: { shouldStop?: () => boolean; onProgress?: (line: string) => void } = {},
): Promise<{ countries: number; captured: number; duplicates: number; failed: number; errors: string[] }> {
  const listings = await prisma.listing.findMany({
    where: { erpNumber: erp, url: { not: null } },
    select: { url: true, countryCode: true },
    orderBy: { id: "asc" },
  });
  const seenCountries = new Set<string>();
  let captured = 0;
  let duplicates = 0;
  let failed = 0;
  let skipped = 0;
  const errors: string[] = [];
  let countries = 0;
  for (const listing of listings) {
    if (opts.shouldStop?.()) break;
    const cc = listing.countryCode.toUpperCase();
    if (seenCountries.has(cc)) continue;
    seenCountries.add(cc);
    countries++;
    const urlRow = await ensureArchivedUrl({ url: listing.url!, erpNumber: erp, countryCode: cc, kind: "product" });
    if (urlRow?.notFound) {
      skipped++;
      continue;
    }
    const r = await captureArchive({
      erp,
      url: listing.url!,
      countryCode: cc,
      onProgress: opts.onProgress,
    });
    if (r.ok) {
      if (r.duplicate) duplicates++;
      else captured++;
    } else {
      failed++;
      errors.push(`${cc}: ${r.error ?? "capture failed"}`);
    }
    await new Promise((resolve) => setTimeout(resolve, ARCHIVE_DELAY_MS));
  }
  if (skipped) opts.onProgress?.(`Skipped ${skipped} URL${skipped === 1 ? "" : "s"} that previously returned 404`);
  return { countries, captured, duplicates, failed, errors };
}

// Queues allowlisted Lidl pages linked from a captured page (product-related
// info pages, manuals hosted on Lidl domains, other public pages). Cap per
// capture keeps discovery from flooding the registry; already-known URLs are
// not re-created.
export async function discoverLinkedUrls(
  html: string,
  baseUrl: string,
  opts: { cap?: number; onProgress?: (line: string) => void } = {},
): Promise<number> {
  const cap = opts.cap ?? DISCOVER_LINKS_PER_PAGE;
  const links = extractArchiveLinks(html, baseUrl, cap * 4);
  let added = 0;
  for (const link of links) {
    if (added >= cap) break;
    const row = await ensureArchivedUrl({ url: link, kind: "linked", source: "discovery" });
    if (row?.isNew) added++;
  }
  if (added) opts.onProgress?.(`Discovered ${added} new Lidl page${added === 1 ? "" : "s"} from links`);
  return added;
}

// Reads a stored snapshot back for serving. Returns null when the row is not
// a successful archive or the file is missing — the viewer then shows its
// fallback instead of a broken frame.
export async function loadArchivedPage(
  id: string,
): Promise<{
  html: string;
  row: { id: string; erpNumber: string | null; countryCode: string; url: string; finalUrl: string | null; title: string | null; capturedAt: Date };
} | null> {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) return null;
  const row = await prisma.pageArchive.findUnique({ where: { id } });
  if (!row || row.status !== "success" || !row.storedPath) return null;
  if (!isSafeArchiveRelPath(row.storedPath)) return null;
  const file = path.join(dataDir(), row.storedPath);
  if (!file.startsWith(archivesRoot() + path.sep) || !existsSync(file)) return null;
  let html: string;
  try {
    html = gunzipSync(readFileSync(file)).toString("utf8");
  } catch {
    return null;
  }
  return {
    html,
    row: {
      id: row.id,
      erpNumber: row.erpNumber,
      countryCode: row.countryCode,
      url: row.url,
      finalUrl: row.finalUrl,
      title: row.title,
      capturedAt: row.capturedAt,
    },
  };
}


// Replaces <img src> references with inlined data URIs (allowlisted Lidl CDN
// hosts only, hard byte caps) and drops srcset/sizes on those tags so the
// inlined image is what the browser displays. The archived page therefore
// stays visually complete even after Lidl deletes the CDN files.
const IMG_MIME: Record<string, string> = {
  ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png",
  ".webp": "image/webp", ".gif": "image/gif", ".avif": "image/avif",
};

export async function inlineImages(
  html: string,
  baseUrl: string,
  progress?: (line: string) => void,
): Promise<string> {
  const urls = extractImageUrls(html, baseUrl, INLINE_IMG_MAX);
  if (!urls.length) return html;
  const dataUris = new Map<string, string>();
  let total = 0;
  for (const url of urls) {
    if (dataUris.size >= INLINE_IMG_MAX || total >= INLINE_IMG_MAX_TOTAL) break;
    try {
      const res = await safeFetch(url, {
        headers: { "user-agent": USER_AGENT, accept: "image/*" },
        timeoutMs: INLINE_IMG_TIMEOUT_MS,
        maxBytes: INLINE_IMG_MAX_BYTES,
        hostSuffixes: ARCHIVE_HOST_SUFFIXES,
      });
      if (!res.body.length) continue;
      const mime = (res.contentType ?? "").split(";")[0].trim();
      const ext = url.match(/\.(jpe?g|png|webp|gif|avif)(?=\?|$)/i)?.[1]?.toLowerCase() ?? "";
      const resolved =
        mime.startsWith("image/") ? mime : IMG_MIME[`.${ext}`] ?? (ext === "jpeg" ? "image/jpeg" : "");
      if (!resolved) continue;
      total += res.body.length;
      dataUris.set(url, `data:${resolved};base64,${res.body.toString("base64")}`);
    } catch {
      // image unreachable at capture time — its live reference stays as-is
    }
  }
  if (!dataUris.size) return html;
  let inlined = 0;
  const out = html.replace(/<img\b[^>]*>/gi, (tag) => {
    const src = tag.match(/\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
    const raw = src?.[1] ?? src?.[2] ?? src?.[3];
    if (!raw) return tag;
    let abs: string;
    try {
      abs = new URL(raw, baseUrl).toString();
    } catch {
      return tag;
    }
    const dataUri = dataUris.get(abs);
    if (!dataUri) return tag;
    inlined++;
    return tag
      .replace(/\ssrcset\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]*)/gi, "")
      .replace(/\ssizes\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]*)/gi, "")
      .replace(/\ssrc\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]*)/i, ` src="${dataUri}"`);
  });
  if (inlined) progress?.(`Inlined ${inlined} image${inlined === 1 ? "" : "s"}`);
  return out;
}


// Fetches url(...) references (fonts, icons, background images, SVGs) from
// the inlined <style> blocks and replaces them with data URIs, so the
// archived page is visually self-contained even after Lidl removes the assets
// from its CDN. Allowlisted hosts only, hard caps, best-effort per asset.
const CSS_ASSET_MIME: Record<string, string> = {
  ".woff2": "font/woff2", ".woff": "font/woff", ".ttf": "font/ttf", ".otf": "font/otf",
  ".eot": "application/vnd.ms-fontobject", ".svg": "image/svg+xml", ".png": "image/png",
  ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif",
  ".avif": "image/avif", ".ico": "image/x-icon",
};

export async function inlineCssAssets(
  html: string,
  baseUrl: string,
  progress?: (line: string) => void,
): Promise<string> {
  const CSS_URL_RE = /url\(\s*(['"]?)([^'")]+)\1\s*\)/gi;
  const styleRe = /<style\b[^>]*>[\s\S]*?<\/style\s*>/gi;
  const candidates: string[] = [];
  const seen = new Set<string>();
  for (const block of html.match(styleRe) ?? []) {
    for (const um of block.matchAll(CSS_URL_RE)) {
      const raw = um[2].trim();
      if (!raw || raw.startsWith("data:") || raw.startsWith("#")) continue;
      try {
        const u = new URL(raw, baseUrl);
        if (u.protocol !== "https:" || !hostAllowed(u.hostname)) continue;
        const abs = u.toString();
        if (!seen.has(abs)) {
          seen.add(abs);
          candidates.push(abs);
        }
      } catch {
        // unresolvable asset reference — left as-is
      }
      if (candidates.length >= CSS_ASSET_MAX) break;
    }
    if (candidates.length >= CSS_ASSET_MAX) break;
  }
  if (!candidates.length) return html;

  const dataUris = new Map<string, string>();
  let total = 0;
  for (const url of candidates) {
    if (dataUris.size >= CSS_ASSET_MAX || total >= CSS_ASSET_MAX_TOTAL) break;
    try {
      const res = await safeFetch(url, {
        headers: { "user-agent": USER_AGENT, accept: "*/*" },
        timeoutMs: CSS_ASSET_TIMEOUT_MS,
        maxBytes: CSS_ASSET_MAX_BYTES,
        hostSuffixes: ARCHIVE_HOST_SUFFIXES,
      });
      if (!res.body.length) continue;
      const ext = url.match(/\.(woff2?|ttf|otf|eot|svg|png|jpe?g|webp|gif|avif|ico)(?=\?|$)/i)?.[1]?.toLowerCase() ?? "";
      const mime = (res.contentType ?? "").split(";")[0].trim();
      const resolved =
        CSS_ASSET_MIME[`.${ext}`] ?? (mime && mime !== "application/octet-stream" ? mime : "");
      if (!resolved) continue;
      total += res.body.length;
      dataUris.set(url, `data:${resolved};base64,${res.body.toString("base64")}`);
    } catch {
      // asset unreachable at capture time — its live reference stays as-is
    }
  }
  if (!dataUris.size) return html;
  let inlined = 0;
  const out = html.replace(styleRe, (block) =>
    block.replace(CSS_URL_RE, (m, _q, raw: string) => {
      let abs: string;
      try {
        abs = new URL(raw.trim(), baseUrl).toString();
      } catch {
        return m;
      }
      const dataUri = dataUris.get(abs);
      if (!dataUri) return m;
      inlined++;
      return `url("${dataUri}")`;
    }),
  );
  if (inlined) progress?.(`Inlined ${inlined} CSS asset${inlined === 1 ? "" : "s"} (fonts/icons)`);
  return out;
}

// Reads a snapshot's fallback screenshot (best-effort capture aid). Returns
// null when the snapshot has none or the path does not match the expected
// shape exactly.
export async function loadArchivedScreenshot(id: string): Promise<Buffer | null> {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) return null;
  const row = await prisma.pageArchive.findUnique({ where: { id }, select: { status: true, screenshotPath: true } });
  if (!row || row.status !== "success" || !row.screenshotPath) return null;
  const parts = row.screenshotPath.split("/");
  if (parts.length !== 4 || parts[0] !== "archives" || parts[3] !== "screenshot.jpg") return null;
  if (parts.some((p) => p === "." || p === ".." || p === "")) return null;
  const file = path.join(dataDir(), row.screenshotPath);
  if (!file.startsWith(archivesRoot() + path.sep) || !existsSync(file)) return null;
  try {
    return readFileSync(file);
  } catch {
    return null;
  }
}

// Deletes one snapshot (row + files). Called from admin actions after an
// explicit confirmation step.
export async function deleteArchive(id: string): Promise<boolean> {
  const row = await prisma.pageArchive.findUnique({ where: { id } });
  if (!row) return false;
  if (row.storedPath && isSafeArchiveRelPath(row.storedPath)) {
    const dir = path.dirname(path.join(dataDir(), row.storedPath));
    if (dir.startsWith(archivesRoot() + path.sep)) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
  await prisma.pageArchive.delete({ where: { id } });
  return true;
}

// Retries a failed capture with the original URL. On success the failed
// diagnostics row is removed so only real snapshots remain.
export async function retryArchive(id: string): Promise<CaptureResult> {
  const row = await prisma.pageArchive.findUnique({ where: { id } });
  if (!row) throw new Error("Unknown snapshot");
  if (row.status === "success") {
    return { ok: true, archiveId: row.id, duplicate: true, error: null, notFound: false };
  }
  if (!row.erpNumber) throw new Error("The product for this snapshot no longer exists — delete it instead");
  const r = await captureArchive({ erp: row.erpNumber, url: row.url, countryCode: row.countryCode, force: true });
  if (r.ok) await prisma.pageArchive.delete({ where: { id } }).catch(() => null);
  return r;
}

// Removes snapshot directories that no successful row references anymore
// (e.g. after a crash between file write and row insert).
export async function removeOrphanArchiveFiles(): Promise<{ removed: number }> {
  const candidates: string[] = [];
  const root = archivesRoot();
  if (existsSync(root)) {
    for (const erpDir of readdirSync(root)) {
      const erpPath = path.join(root, erpDir);
      if (!statSync(erpPath).isDirectory()) continue;
      for (const snapId of readdirSync(erpPath)) {
        const snapPath = path.join(erpPath, snapId);
        if (!statSync(snapPath).isDirectory()) continue;
        const rel = `archives/${erpDir}/${snapId}/index.html.gz`;
        if (isSafeArchiveRelPath(rel)) candidates.push(rel);
      }
    }
  }
  if (!candidates.length) return { removed: 0 };
  const known = new Set(
    (
      await prisma.pageArchive.findMany({
        where: { storedPath: { in: candidates }, status: "success" },
        select: { storedPath: true },
      })
    ).map((r) => r.storedPath),
  );
  let removed = 0;
  for (const rel of candidates) {
    if (known.has(rel)) continue;
    const dir = path.dirname(path.join(dataDir(), rel));
    if (!dir.startsWith(archivesRoot() + path.sep)) continue;
    rmSync(dir, { recursive: true, force: true });
    removed++;
  }
  return { removed };
}

export function archiveStorageBytes(): number {
  const root = archivesRoot();
  if (!existsSync(root)) return 0;
  let total = 0;
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(p);
      else total += statSync(p).size;
    }
  };
  try {
    walk(root);
  } catch {
    // partial stat failure only under-counts
  }
  return total;
}
