// Import ParkPrice (park-price.com) product data into BudgetLife.eu: English titles,
// descriptions, brands, categories, images, IAN numbers and manual links.
// Gently: single-threaded, seconds between requests, robots-compliant (only
// sitemaps + public product pages; /api/ and /forms/ are never touched).
// Progress is cached in data/parkprice-progress.json so re-runs never
// re-download pages.
//
// IAN numbers come from BudgetLife.eu's own crawler (gridbox.data.ians): run a crawl
// first so products carry IANs, then this import can match ParkPrice's pages.
// The CLI wrapper is scripts/parkprice.mjs; the admin dashboard's
// "Import from ParkPrice" job calls importParkPrice() directly.
import fs from "node:fs";
import path from "node:path";
import { prisma } from "./db.ts";
import { archiveImage } from "./images.ts";
import { BRANDS } from "./lidl/catalog.ts";
import { stripHtml } from "./lidl/details.ts";
import { hostAllowed, IMAGE_HOST_SUFFIXES } from "./net.ts";
import { sourceHash } from "./langs.ts";

export type ParkPriceSummary = {
  urls: number;
  fetched: number;
  cached: number;
  matched: number;
  updated: number;
  created: number;
  notInCatalog: number;
  notFound: number;
  failed: number;
  manualsAdded: number;
  dryRun: boolean;
};

const DEFAULT_DELAY = 3000;
const UA = "BudgetLife.eu-product-import/1.0 (single-threaded, seconds between requests)";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function dataDir(): string {
  return path.resolve(process.env.DATA_DIR || "data");
}

function statePath(): string {
  return path.join(dataDir(), "parkprice-progress.json");
}

function loadState(): Record<string, unknown> {
  try {
    return JSON.parse(fs.readFileSync(statePath(), "utf8"));
  } catch {
    return {};
  }
}

function saveState(state: Record<string, unknown>) {
  try {
    fs.mkdirSync(dataDir(), { recursive: true });
    fs.writeFileSync(statePath(), JSON.stringify(state));
  } catch {
    // progress cache is best-effort
  }
}

async function fetchText(url: string, log?: (s: string) => void): Promise<string | null> {
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const r = await fetch(url, {
        headers: {
          "user-agent": UA,
          accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;0.8",
        },
        // a hung connection must not stall the job silently forever
        signal: AbortSignal.timeout(30000),
      });
      if (r.status === 200) return await r.text();
      if (r.status === 429 || r.status >= 500) {
        log?.(`HTTP ${r.status} — backing off 60 s`);
        await sleep(60000);
        continue;
      }
      log?.(`HTTP ${r.status} for ${url}`);
      return null;
    } catch (e) {
      log?.(`fetch error (${attempt}/3): ${e instanceof Error ? e.message : String(e)}`);
      await sleep(15000);
    }
  }
  return null;
}

async function productUrls(delay: number, log?: (s: string) => void): Promise<string[]> {
  const all: string[] = [];
  for (let p = 1; p <= 32; p++) {
    const xml = await fetchText(`https://www.park-price.com/sitemap-products.xml${p === 1 ? "" : `?p=${p}`}`, log);
    if (!xml) break;
    const locs = [...xml.matchAll(/<loc>(https:\/\/www\.park-price\.com\/en\/product\/[^<]+)<\/loc>/g)].map((m) =>
      m[1].replace(/ /g, "%20"),
    );
    if (!locs.length) break;
    all.push(...locs);
    log?.(`sitemap chunk ${p}: ${locs.length} products`);
    await sleep(delay);
  }
  return all;
}

function decodeEntities(s: string): string {
  return s
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .trim();
}

export type ParsedParkPriceProduct = {
  ian: string | null;
  title: string | null;
  img: string | null;
  images: string[];
  description: string | null;
  brand: string | null;
  category: string | null;
  soldIn: string[];
  manuals: string[];
};

// value shown right after a "<strong>Label:</strong>" / "<th>Label:</th>" style
// label; falls back to scanning the stripped page text
function afterLabel(mainHtml: string, label: string): string | null {
  const tagRe = new RegExp(
    `${label}\\s*:?\\s*<\\/(?:strong|b|th|td|span|div|p)>\\s*(?:<[^>]+>\\s*)*([^<]{1,80})`,
    "i",
  );
  const tag = mainHtml.match(tagRe);
  if (tag) {
    const v = decodeEntities(stripHtml(tag[1])).replace(/\s+/g, " ").trim();
    if (v) return v.slice(0, 120);
  }
  const text = stripHtml(mainHtml).replace(/\s+/g, " ");
  const textRe = new RegExp(
    `\\b${label}\\s*:\\s*(.{1,80}?)(?=\\s+(?:Sold in|Description|Category|Brand)\\b|$)`,
    "i",
  );
  const t = text.match(textRe);
  const v = t ? t[1].replace(/\s+/g, " ").trim() : "";
  return v ? v.slice(0, 120) : null;
}

// ParkPrice pages repeat the product block (mobile/desktop) and end the
// product-specific content with a "Similar Products" section whose thumbnails
// are other products' Lidl CDN images — never collect images from there.
function mainSection(html: string): string {
  const idx = html.search(/similar\s+products/i);
  return idx > 0 ? html.slice(0, idx) : html;
}

// "Sold in" block: one flag span per country (class "fi fi-<iso>", real pages)
// or a /flags/<iso>.png image (older markup). Uppercase ISO-3166 alpha-2 codes.
function parseSoldIn(mainHtml: string): string[] {
  const scope = mainHtml.match(/Sold in[\s\S]{0,2000}?(?:<\/p>|<\/div>|<\/li>)/i)?.[0] ?? "";
  if (!scope) return [];
  const codes = new Set<string>();
  for (const m of scope.matchAll(/fi fi-([a-z]{2})(?=["\s])/gi)) codes.add(m[1].toUpperCase());
  for (const m of scope.matchAll(/flags\/([a-z]{2})\.(?:png|svg|gif|webp)/gi)) codes.add(m[1].toUpperCase());
  return [...codes].slice(0, 40);
}

// Remote image list in the exact order the product page pairs URLs with stored
// files (productImageSrcs: imageUrl first, then the gallery, deduped, max 4).
export function importImageUrls(imageUrl: string | null, images: string[]): string[] {
  return [...new Set([imageUrl ?? null, ...images].filter((x): x is string => !!x))].slice(0, 4);
}

// Archive the product's images during import so no extra backfill pass is
// needed. A failed download keeps a "" placeholder so indices stay aligned
// with the remote list; when nothing archived, null is returned and
// storedImages stays unset so the backfill job can retry later.
async function archiveImportImages(imageUrl: string | null, images: string[]): Promise<string[] | null> {
  const urls = importImageUrls(imageUrl, images);
  if (!urls.length) return null;
  const files: string[] = [];
  for (const u of urls) {
    files.push((await archiveImage(u)) ?? "");
    await sleep(150);
  }
  return files.some(Boolean) ? files : null;
}

export function parseProduct(html: string): ParsedParkPriceProduct {
  const mainHtml = mainSection(html);
  const ian = html.match(/\(IAN:? ([0-9a-zA-Z]+)\)/)?.[1] ?? null;
  const h1 = html.match(/<h1>([^<]+)<\/h1>/)?.[1];
  const title = h1 ? decodeEntities(h1) : null;

  // og:image meta tag in either attribute order; content extracted separately
  const og = html.match(/<meta[^>]+property=["']og:image["'][^>]*>/i)?.[0] ?? null;
  const img = og ? decodeEntities(og.match(/content=["']([^"']+)['"]/i)?.[1] ?? "") || null : null;

  // gallery: og:image, the lightbox gallery array (full-size images, often
  // hosted on park-price.com itself) and any Lidl-CDN product images in the
  // main section. The lightbox script sits AFTER the Similar Products section
  // (and live pages no longer carry og:image at all), so the gallery array is
  // taken from the full page — it is the product's own lightbox, not a
  // similar-products one.
  const candidates: string[] = img ? [img] : [];
  for (const g of html.matchAll(/galleryElements\s*=\s*\[([\s\S]{0,4000}?)\]/g)) {
    for (const h of g[1].matchAll(/href:\s*["']([^"']+)["']/g)) {
      let u = decodeEntities(h[1] ?? "");
      if (u.startsWith("/")) u = `https://www.park-price.com${u}`;
      if (/\/media\/CACHE\//i.test(u)) continue; // resized thumbnails
      candidates.push(u);
    }
  }
  for (const m of mainHtml.matchAll(/<img\b[^>]+(?:data-src|src)=["']([^"']+)['"][^>]*>/gi)) {
    const u = decodeEntities(m[1] ?? "");
    if (/\/flags\/[a-z]{2}\.(?:png|svg|gif|webp)/i.test(u)) continue; // Sold-in flag icons
    if (/^https?:\/\//i.test(u)) candidates.push(u);
  }
  const images = [...new Set(
    candidates.filter((u) => {
      try {
        return hostAllowed(new URL(u).hostname, IMAGE_HOST_SUFFIXES);
      } catch {
        return false;
      }
    }),
  )].slice(0, 4);

  // description: bullet list after the "Description" heading; falls back to
  // the plain text block right after the heading
  let description: string | null = null;
  const head = mainHtml.match(/(^|>)\s*Description\s*:?\s*<\/(?:h[1-6]|strong|b|span|td|div|p)\s*>?/i);
  if (head) {
    const rest = mainHtml.slice((head.index ?? 0) + head[0].length, (head.index ?? 0) + head[0].length + 6000);
    const ul = rest.match(/<ul\b[\s\S]*?<\/ul>/i);
    if (ul) {
      const bullets = [...ul[0].matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/gi)]
        .map((m) => decodeEntities(stripHtml(m[1])).replace(/\s+/g, " ").trim())
        .filter(Boolean);
      if (bullets.length) description = bullets.join("; ");
    }
    if (!description) {
      const text = decodeEntities(stripHtml(rest)).replace(/\s+/g, " ").trim();
      const cut = text.search(/\b(Price|Access required|Similar products)\b/i);
      const block = (cut > 0 ? text.slice(0, cut) : text).trim();
      if (block) description = block;
    }
  }
  if (description) description = description.slice(0, 1200);

  const brand = afterLabel(mainHtml, "Brand");
  const category = afterLabel(mainHtml, "Category");
  const soldIn = parseSoldIn(mainHtml);

  // ParkPrice product pages link manuals two ways: a single "btnOpenPDF"
  // button and/or a "Download the file" table of <a class="downloads-link">,
  // sometimes several per language; both lead to Lidl's media.sit-connect.com
  // PDFs. Accept every .pdf anchor on the page.
  const manuals = [...new Set(
    [...html.matchAll(/<a\b[^>]*href=["']([^"']+\.pdf[^"']*)["'][^>]*>/gi)]
      .map((m) => decodeEntities(m[1]))
      .filter(Boolean),
  )];
  return { ian, title, img, images, description, brand, category, soldIn, manuals };
}

// Lidl own-brand lookup by an explicit ParkPrice brand label (falls back to
// scanning the English title)
function matchBrandName(brand: string | null): { brandName: string; brandSlug: string } | null {
  if (!brand) return null;
  const up = brand.trim().toUpperCase();
  for (const b of BRANDS) {
    const hit = b.queries.find((q) => q.toUpperCase() === up);
    if (hit) return { brandName: hit, brandSlug: b.slug };
  }
  return null;
}

function parseJsonList(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const v = JSON.parse(raw);
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

// Best-effort brand inference from a ParkPrice English title.
function inferBrand(title: string | null): { brandName: string; brandSlug: string } | null {
  if (!title) return null;
  const up = ` ${title.toUpperCase()} `;
  for (const b of BRANDS) {
    const hit = b.queries.find((q) => up.includes(` ${q.toUpperCase()} `) || up.includes(` ${q.toUpperCase()}`));
    if (hit) return { brandName: hit, brandSlug: b.slug };
  }
  return null;
}

export async function importParkPrice(
  opts: {
    max?: number;
    offset?: number;
    delay?: number;
    refetch?: boolean;
    dryRun?: boolean;
    /** park-price product URLs, URL slugs, or IAN numbers — import only these */
    targets?: string[];
    /** create shell products (erpNumber "IAN-<ian>") for pages with no catalog match */
    createMissing?: boolean;
    log?: (s: string) => void;
    /** cooperative cancellation — checked before each page */
    shouldStop?: () => boolean;
  } = {},
): Promise<ParkPriceSummary> {
  const max = opts.max ?? 1e9;
  const offset = opts.offset ?? 0;
  const delay = opts.delay ?? DEFAULT_DELAY;
  const dryRun = !!opts.dryRun;
  const createMissing = !!opts.createMissing;
  const targets = (opts.targets ?? []).map((t) => t.trim()).filter(Boolean).slice(0, 50);
  const log = opts.log ?? ((s: string) => console.log(s));
  const state = loadState();
  const persist = () => saveState(state);

  const products = await prisma.product.findMany({ where: { ians: { not: null } }, select: { erpNumber: true, ians: true } });
  const byIan = new Map<string, string>();
  for (const p of products) {
    try {
      for (const i of JSON.parse(p.ians || "[]") as string[]) if (!byIan.has(i)) byIan.set(i, p.erpNumber);
    } catch {}
  }
  log(`BudgetLife.eu catalog: ${byIan.size} unique IANs across ${products.length} products`);

  let urls = await productUrls(delay, log);
  log(`park-price sitemap: ${urls.length} product pages`);

  if (targets.length) {
    // targeted mode: pick just the requested pages. Targets may be full URLs,
    // URL slugs, or IAN numbers (ParkPrice slugs end in "-<IAN>/<internal-id>").
    const norm = (u: string) => u.replace(/\/$/, "").toLowerCase();
    const matchedUrls = new Set<string>();
    for (const t of targets) {
      const isUrl = /^https?:\/\//i.test(t);
      const needle = t.toLowerCase().replace(/\/$/, "");
      // boundary-guarded so IAN 521608 cannot match slug ...-1521608-...
      const re = new RegExp(`(^|[^0-9a-z])${needle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}($|[^0-9a-z])`);
      const hit = urls.find((u) => {
        const nu = norm(u);
        return isUrl ? nu === needle || nu.includes(needle) : re.test(nu);
      });
      if (hit) matchedUrls.add(hit);
      else log(`target not found in sitemap: ${t}`);
    }
    urls = [...matchedUrls];
  }
  urls = urls.slice(offset).slice(0, Number.isFinite(max) ? max : undefined);
  log(
    `processing ${urls.length} pages (${targets.length ? "targeted" : `offset ${offset}`}, delay ${delay} ms, ${
      dryRun ? "DRY RUN" : "writing"
    }${createMissing ? ", create-missing ON" : ""})`,
  );

  const summary: ParkPriceSummary = {
    urls: urls.length,
    fetched: 0,
    cached: 0,
    matched: 0,
    updated: 0,
    created: 0,
    notInCatalog: 0,
    notFound: targets.length ? Math.max(0, targets.length - urls.length) : 0,
    failed: 0,
    manualsAdded: 0,
    dryRun,
  };

  let processed = 0;
  for (const url of urls) {
    if (opts.shouldStop?.()) break;
    const key = url.replace(/^https?:\/\/www\.park-price\.com\/en\/product\//, "").split("/")[0];
    // targeted imports always re-fetch (the admin explicitly asked for these pages)
    if (state[key] && !opts.refetch && !targets.length) {
      summary.cached++;
      continue;
    }
    processed++;
    const at = `${processed}/${urls.length}`;

    await sleep(delay);
    const html = await fetchText(url, log);
    if (!html) {
      summary.failed++;
      log(`${at} · ${key} — fetch failed after retries`);
      continue;
    }
    summary.fetched++;
    const { ian, title, img, images, description, brand, category, soldIn, manuals } = parseProduct(html);
    const englishDescription = (description || "").trim() || null;

    const matchedErp = ian ? byIan.get(ian) ?? null : null;
    let targetErp: string | null = matchedErp;
    if (!matchedErp && createMissing && ian && !dryRun) {
      // No catalog match: create a shell product keyed by the IAN ("IAN-<ian>").
      // It carries the English title/description/images/manuals now; if a later
      // crawl finds the real ERP product, both carry the same IAN and surface as
      // a merge suggestion in the admin Products tab.
      const shellErp = `IAN-${ian}`;
      const englishTitle = (title || "").trim();
      const existing = await prisma.product.findUnique({ where: { erpNumber: shellErp }, select: { erpNumber: true } });
      if (!existing) {
        const brandInfo = matchBrandName(brand) ?? inferBrand(englishTitle);
        const stored = await archiveImportImages(img ?? images[0] ?? null, images);
        await prisma.product.create({
          data: {
            erpNumber: shellErp,
            title: englishTitle || shellErp,
            // ParkPrice listings are English — mark the values as English-origin
            // ("source") so the translation pass never re-translates them
            ...(englishTitle
              ? { titleEn: englishTitle, titleEnOrigin: "source", titleLanguage: "en", titleSourceHash: sourceHash(englishTitle) }
              : {}),
            ...(englishDescription
              ? { descriptionEn: englishDescription, descriptionEnOrigin: "source", descriptionLanguage: "en", descriptionSourceHash: sourceHash(englishDescription), description: englishDescription }
              : {}),
            imageUrl: img ?? images[0] ?? null,
            ...(images.length > (img ? 1 : 0) ? { images: JSON.stringify(images) } : {}),
            ...(soldIn.length ? { soldIn: JSON.stringify(soldIn) } : {}),
            ...(stored ? { storedImages: JSON.stringify(stored) } : {}),
            ...(category ? { category: category.slice(0, 120) } : {}),
            ians: JSON.stringify([ian]),
            brandName: brandInfo?.brandName ?? null,
            brandSlug: brandInfo?.brandSlug ?? null,
          },
        });
        summary.created++;
        log(`created shell product ${shellErp} (${englishTitle || "no title"})`);
      }
      targetErp = shellErp;
    }
    if (!targetErp) {
      summary.notInCatalog++;
      log(`${at} · ${ian ?? "?"} — not in catalog (no product carries this IAN; run a crawl first or tick "create missing products")`);
      // never cache pages during a probe/dry-run, so a later real run retries them
      if (!dryRun) {
        state[key] = { ian, title, updated: 0, at: new Date().toISOString() };
        if (summary.fetched % 10 === 0) persist();
      }
      continue;
    }

    const changes: Record<string, string> = {};
    const p = await prisma.product.findUnique({
      where: { erpNumber: targetErp },
      select: { title: true, titleEn: true, imageUrl: true, images: true, storedImages: true, description: true, descriptionEn: true, category: true, soldIn: true },
    });
    const englishTitle = (title || "").trim();
    if (englishTitle && !p?.titleEn) {
      changes.titleEn = englishTitle;
      changes.titleEnOrigin = "source";
      changes.titleLanguage = "en";
      changes.titleSourceHash = sourceHash(englishTitle);
    }
    if (englishTitle && !p?.title) changes.title = englishTitle;
    if (img && !p?.imageUrl) changes.imageUrl = img;
    if (englishDescription && !p?.descriptionEn) {
      changes.descriptionEn = englishDescription;
      changes.descriptionEnOrigin = "source";
      changes.descriptionLanguage = "en";
      changes.descriptionSourceHash = sourceHash(englishDescription);
    }
    if (englishDescription && !p?.description) changes.description = englishDescription;
    if (category && !p?.category) changes.category = category.slice(0, 120);
    if (soldIn.length && !p?.soldIn) changes.soldIn = JSON.stringify(soldIn);
    if (images.length && !p?.imageUrl) changes.imageUrl = images[0];
    if (images.length > (img ? 1 : 0) && !parseJsonList(p?.images)) changes.images = JSON.stringify(images);
    if (Object.keys(changes).length && !dryRun) {
      // archive inline when this run is what added the product's images
      if ((changes.imageUrl || changes.images) && !p?.storedImages) {
        const stored = await archiveImportImages(
          (changes.imageUrl ?? p?.imageUrl) ?? null,
          changes.images ? images : parseJsonList(p?.images),
        );
        if (stored) changes.storedImages = JSON.stringify(stored);
      }
      await prisma.product.update({ where: { erpNumber: targetErp }, data: changes });
      summary.updated++;
    }
    log(
      `${at} · ${ian ?? "?"} → ${targetErp}${dryRun ? " (dry run)" : ""} — ${
        Object.keys(changes).length
          ? `updated ${Object.keys(changes).length} field${Object.keys(changes).length === 1 ? "" : "s"}${changes.storedImages ? " + images archived" : ""}`
          : "already up to date"
      }`,
    );
    for (const mUrl of manuals) {
      if (dryRun) continue;
      await prisma.manual.upsert({
        where: { erpNumber_url: { erpNumber: targetErp, url: mUrl } },
        update: {},
        create: { erpNumber: targetErp, url: mUrl, title: "Instruction manual", language: null },
      });
      summary.manualsAdded++;
    }
    summary.matched++;
    if (!dryRun) {
      state[key] = { ian, title, erp: targetErp, manuals, updated: Object.keys(changes).length, at: new Date().toISOString() };
      if (summary.fetched % 10 === 0) persist();
    }
  }
  persist();

  log(
    `Done. fetched=${summary.fetched} cached=${summary.cached} matched=${summary.matched} created=${summary.created} notInCatalog=${summary.notInCatalog} httpFailed=${summary.failed}` +
      ` | products updated: ${dryRun ? "(dry-run — nothing written)" : summary.updated} | manuals added: ${dryRun ? "(dry-run)" : summary.manualsAdded}`,
  );
  return summary;
}
