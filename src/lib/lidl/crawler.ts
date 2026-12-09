import { PrismaClient } from "@prisma/client";
import { BRANDS, COUNTRIES, inFamily, detectBrandSlug, slugifyBrand, type CountryConfig } from "./catalog.ts";
import { enabledCountries } from "../countries.ts";
import { searchPage, type LidlItem } from "./client.ts";
import { getFxRates, type FxRates } from "../fx.ts";
import { classifyProduct } from "../classify.ts";
import { ensureBrandForSlug } from "../taxonomy.ts";
import { ingestSourceCategory } from "../sourcecategories.ts";
import { localeToLang, sourceHash } from "../langs.ts";
import { captureArchive, ensureArchivedUrl } from "../archives.ts";

const prisma = new PrismaClient();

export type CrawlOptions = {
  countries?: string[];
  brands?: string[];
  source?: string;
  maxItemsPerBrand?: number;
  /** cooperative cancellation — checked before each country, page AND product */
  shouldStop?: () => boolean;
  /** plain progress lines (admin job live progress ring buffer) */
  onProgress?: (line: string) => void;
  /** structured live state snapshot (admin Jobs tab crawl panel) */
  onState?: (state: CrawlState) => void;
  /** inline archive-capture budget for THIS run (default ARCHIVE_PER_CRAWL) */
  archiveBudget?: number;
  /** internal: injectable I/O boundary for automated tests */
  deps?: Partial<CrawlDeps>;
};

export type CrawlSummary = {
  runId: number;
  countries: number;
  newItems: number;
  priceChanges: number;
  errors: number;
  items: number;
  truncated?: number;
  archived?: number;
  archiveFailed?: number;
  archivePending?: number;
};

// ---- Structured crawl state -------------------------------------------------
// Reported via onState and persisted (JSON) in JobRun.crawlState so the admin
// Jobs tab can show product-level ingestion/archiving progress live, including
// after a page refresh. Recent events are a capped ring buffer (newest first).

export type CrawlEvent = {
  at: string; // ISO timestamp
  cc: string; // country code
  brand?: string; // brand slug
  erp?: string;
  op: "search" | "ingest" | "archive" | "country" | "brand" | "info";
  status: string; // ok | created | updated | captured | reused | failed | not-found | pending | skipped | no-url | error | info
  detail?: string; // title snippet, error message, …
};

export type CrawlState = {
  startedAt: string;
  elapsedMs: number;
  current: {
    country: string | null;
    brand: string | null;
    query: string | null;
    page: number; // 1-based search-results page
    operation: string;
    erp: string | null;
    title: string | null;
    url: string | null;
    archiveStatus: string | null;
  };
  discovery: {
    countriesDone: number;
    countriesTotal: number;
    brandsDone: number; // within the current country
    pagesFetched: number;
    productsFetched: number;
  };
  ingestion: {
    processed: number;
    created: number;
    updated: number;
    newListings: number;
    updatedListings: number;
    priceChanges: number;
    skipped: number;
    failures: number;
  };
  archive: {
    attempts: number;
    captured: number;
    reused: number; // existing unchanged snapshot served again
    failed: number;
    notFound: number;
    pending: number; // URL registered, capture deferred to an archive-only job
    noUrl: number; // search data carried no product URL
    budgetLeft: number;
  };
  truncated: { cc: string; brand: string; query: string; numFound: number; fetched: number }[];
  recent: CrawlEvent[];
};

const RECENT_EVENTS_MAX = 40;

// Product-page archive budget per crawl run (bounded, polite). Unlike the old
// per-country ERP-wide pass this is spent INLINE, immediately after each
// product is ingested, on that product's OWN country URL. When the budget is
// exhausted the crawl keeps ingesting; URLs stay registered (ArchivedUrl rows)
// and are reported as pending for the next archive-only job. 0 disables
// inline capture entirely (everything is registered + pending).
const ARCHIVE_PER_CRAWL = Math.max(0, Number(process.env.ARCHIVE_PER_CRAWL || 2000));
// polite pacing between inline archive captures (separate from the search
// pagination delay; bulk archive jobs keep their own ARCHIVE_DELAY_MS)
const ARCHIVE_INLINE_DELAY_MS = Math.max(0, Number(process.env.ARCHIVE_INLINE_DELAY_MS || 400));

// per-brand/keyword cap; large storefronts (DE/UK) can return >1000 items for
// a single brand keyword, so this must stay comfortably above numFound
const MAX_PER_BRAND = Number(process.env.CRAWL_MAX_PER_BRAND || 3000);

const DELAY_MS = Number(process.env.CRAWL_DELAY_MS || 400);
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

let fxCache: FxRates | null = null;
// rate such that local = EUR x fxRate (ECB reference at crawl time; 1 for the euro area)
async function fxRateFor(currency?: string): Promise<number | null> {
  if (!currency) return null;
  if (currency === "EUR") return 1;
  if (!fxCache) fxCache = await getFxRates();
  return fxCache?.rates[currency] ?? null;
}

// EUR-normalised copy of a local price, written alongside the raw amount so
// filters can compare prices across countries in the database. Null when the
// conversion is impossible (unknown currency/rate) — never zero.
function toEur(amount: number | null | undefined, currency: string | undefined, rates: Record<string, number> | undefined): number | null {
  if (amount == null) return null;
  const cur = currency || "EUR";
  if (cur === "EUR") return amount;
  const rate = rates?.[cur];
  return rate ? amount / rate : null;
}

async function eurRates(): Promise<Record<string, number> | undefined> {
  if (!fxCache) fxCache = await getFxRates();
  return fxCache?.rates;
}

function promoLabel(item: LidlItem): string | undefined {
  if (item.dealOfDay) return "Deal of the day" + (item.promo ? ` | ${item.promo}` : "");
  if (item.flashSale) return "Flash sale" + (item.promo ? ` | ${item.promo}` : "");
  return item.promo;
}

async function ensureCountries() {
  for (const c of COUNTRIES) {
    await prisma.country.upsert({
      where: { code: c.code },
      update: { host: c.host, locale: c.locale, assortment: c.assortment, currency: c.currency },
      create: { code: c.code, name: c.name, host: c.host, locale: c.locale, assortment: c.assortment, currency: c.currency, enabled: c.enabled },
    });
  }
}

// canonical Brand id per crawler brandSlug (undefined = unrecognised label,
// left for the admin review queue). Known brand slugs get their Brand row
// created on demand (ensureBrandForSlug), so a fresh database self-heals and
// every crawl links brands without any admin step. Only hits are cached: the
// taxonomy may be seeded while the process is running, and a cached miss
// would keep new crawls unlinked until restart.
const brandIdCache = new Map<string, number>();
async function brandIdFor(slug: string | undefined): Promise<number | null> {
  if (!slug) return null;
  const cached = brandIdCache.get(slug);
  if (cached != null) return cached;
  const id = await ensureBrandForSlug(slug);
  if (id != null) brandIdCache.set(slug, id);
  return id;
}

export async function upsertRetailerItem(
  item: LidlItem,
  cc: CountryConfig,
  retailerCode = "lidl",
): Promise<{ isNew: boolean; priceChanged: boolean; newListing: boolean }> {
  const brandSlug = retailerCode === "lidl"
    ? detectBrandSlug(item.brandName, item.title)
    : item.brandSlug ?? (item.brandName ? slugifyBrand(item.brandName) : undefined);
  const now = new Date();
  const brandId = await brandIdFor(brandSlug);

  const lang = localeToLang(cc.locale);
  const titleHash = sourceHash(item.title);
  const existingProduct = await prisma.product.findUnique({
    where: { erpNumber: item.erpNumber },
    select: { titleEn: true, brandSource: true, titleLanguage: true, titleSourceHash: true, titleEnOrigin: true },
  });
  const productData = {
    title: item.title,
    brandName: item.brandName,
    brandSlug,
    lastSeen: now,
    removed: false,
    ...(item.description ? { description: item.description.slice(0, 12000), descriptionLanguage: lang } : {}),
    ...(item.specs ? { specs: JSON.stringify(item.specs).slice(0, 12000), specsLanguage: lang } : {}),
    ...(item.images?.length ? { images: JSON.stringify(item.images.slice(0, 4)) } : {}),
  };
  // translation is decoupled from crawling: originals are stored here fast,
  // the background translation pass translates them in its own scheduled pass
  //
  // language provenance: the stored title is whatever this country's crawl
  // last wrote, so titleLanguage always matches the stored title. If the
  // source title or its language changed, an automatic ("auto") English
  // translation is stale and dropped; manual ("manual") edits and
  // English-source ("source", e.g. ParkPrice) values are preserved.
  const sourceChanged =
    existingProduct &&
    (existingProduct.titleLanguage !== lang || existingProduct.titleSourceHash !== titleHash);
  const preserveTitle =
    existingProduct?.titleEnOrigin === "manual" || existingProduct?.titleEnOrigin === "source";
  const titleEn = sourceChanged && !preserveTitle ? null : existingProduct?.titleEn ?? null;
  const titleEnOrigin = sourceChanged && !preserveTitle ? null : existingProduct?.titleEnOrigin ?? null;

  const titleProvenance = {
    titleLanguage: lang,
    titleSourceHash: titleHash,
    ...(titleEn !== null ? { titleEn, titleEnOrigin } : { titleEn: null, titleEnOrigin: null }),
  };

  await prisma.product.upsert({
    where: { erpNumber: item.erpNumber },
    update: {
      ...productData,
      ...titleProvenance,
      // admin-corrected brands survive crawler updates
      ...(brandId && existingProduct?.brandSource !== "admin" ? { brandId, brandSource: "crawler" } : {}),
      ...(item.ians?.length ? { ians: JSON.stringify(item.ians) } : {}),
    },
    create: {
      erpNumber: item.erpNumber,
      ...productData,
      ...titleProvenance,
      ...(brandId ? { brandId, brandSource: "crawler" } : {}),
      ...(item.ians?.length ? { ians: JSON.stringify(item.ians) } : {}),
      category: item.category,
      imageUrl: item.imageUrl,
      images: item.images?.length ? JSON.stringify(item.images.slice(0, 4)) : undefined,
    },
  });

  // title-based classification (brand-independent attributes: power source,
  // voltage, battery platform, ...). Skips unchanged titles internally;
  // failures must never prevent the import.
  try {
    await classifyProduct(item.erpNumber, item.title, item.brandName);
  } catch (e) {
    console.error(`classification failed for ${item.erpNumber}:`, e instanceof Error ? e.message : e);
  }

  // original source category from the search API (flat localised label;
  // idempotent upserts). Failures must never prevent the import.
  if (item.category) {
    try {
      if (retailerCode === "lidl") await ingestSourceCategory(item.erpNumber, cc.code, item.category);
    } catch (e) {
      console.error(`source-category ingest failed for ${item.erpNumber}:`, e instanceof Error ? e.message : e);
    }
  }

  const price = item.price ?? null;
  const existing = await prisma.listing.findUnique({
    where: { erpNumber_countryCode_retailerCode: { erpNumber: item.erpNumber, countryCode: cc.code, retailerCode } },
  });

  const rates = await eurRates();
  const currency = item.currency ?? cc.currency;
  const data = {
    url: item.url ? new URL(item.url, `https://${cc.host}`).toString() : null,
    retailerCode,
    currentPrice: price,
    oldPrice: item.oldPrice,
    currentPriceEur: toEur(price, currency, rates),
    oldPriceEur: toEur(item.oldPrice, currency, rates),
    currency,
    online: item.online,
    stockText: item.stockText,
    stockOk: item.stockOk,
    promo: promoLabel(item),
    priceUpdatedAt: now,
  };

  const listing = await prisma.listing.upsert({
    where: { erpNumber_countryCode_retailerCode: { erpNumber: item.erpNumber, countryCode: cc.code, retailerCode } },
    update: data,
    create: { erpNumber: item.erpNumber, countryCode: cc.code, ...data },
  });

  // archival integration: the moment this country's product page is saved, its
  // URL goes into the archive registry. This crawl NEVER touches other
  // countries' URLs here — each country's page is archived by that country's
  // own crawl (immediately after this registration, see runCrawl), and the
  // explicit admin action archiveProductEverywhere() remains available for
  // cross-country coverage on demand. One cheap idempotent upsert — ingestion
  // never waits for or depends on the capture itself.
  if (data.url) {
    try {
      await ensureArchivedUrl({
        url: data.url,
        erpNumber: item.erpNumber,
        countryCode: cc.code,
        kind: "product",
        source: "crawl",
      });
    } catch {
      // archival queueing must never break product discovery
    }
  }

  await prisma.snapshot.create({
    data: {
      listingId: listing.id,
      erpNumber: item.erpNumber,
      countryCode: cc.code,
      price,
      oldPrice: item.oldPrice,
      available: item.stockOk,
      promo: promoLabel(item),
      fxRate: await fxRateFor(item.currency ?? cc.currency),
    },
  });

  return {
    isNew: !existing,
    newListing: !existing,
    priceChanged: !!existing && existing.currentPrice !== null && price !== null && existing.currentPrice !== price,
  };
}

export type TrackSignal = {
  erpNumber: string;
  title: string;
  kind: "price_drop" | "restock" | "on_sale" | "target";
  message: string;
};

const MAX_NOTIFS_PER_RUN = 200;

// ParkPrice-style evaluation: for every tracked product, compare the two
// newest snapshots of each country listing and emit signals on
// price drops, restocks and new promo ribbons, applying the per-track
// filters set in the tracking popup (country / price ≤ / offer / online).
export async function evaluateTrackings(): Promise<number> {
  const trackings = await prisma.tracking.findMany({ include: { product: { include: { listings: true } } } });
  if (!trackings.length) return 0;

  let created = 0;
  const seenSignals = new Set<string>();

  for (const t of trackings) {
    const p = t.product;
    for (const listing of p.listings) {
      if (t.countryCode && listing.countryCode !== t.countryCode) continue;
      if (t.onlineOnly != null && (listing.online ?? false) !== t.onlineOnly) continue;
      const snaps = await prisma.snapshot.findMany({
        where: { listingId: listing.id },
        orderBy: { takenAt: "desc" },
        take: 2,
      });
      if (snaps.length < 2) continue;
      const [nowSn, beforeSn] = snaps;

      const target = t.maxPrice;

      let signal: TrackSignal | null = null;
      if (
        target != null &&
        nowSn.price != null &&
        nowSn.price <= target &&
        (beforeSn.price == null || beforeSn.price > target)
      ) {
        signal = {
          erpNumber: p.erpNumber,
          title: p.title,
          kind: "target",
          message: `Target price reached in ${listing.countryCode}: now ${nowSn.price.toFixed(2)} ${listing.currency ?? ""} (your target ≤ ${target})`,
        };
      } else if (target != null && nowSn.price != null && nowSn.price > target) {
        signal = null;
      } else if (nowSn.price != null && beforeSn.price != null && nowSn.price < beforeSn.price) {
        signal = {
          erpNumber: p.erpNumber,
          title: p.title,
          kind: "price_drop",
          message: `Price drop in ${listing.countryCode}: ${beforeSn.price.toFixed(2)} → ${nowSn.price.toFixed(2)} ${listing.currency ?? ""}`,
        };
      } else if (beforeSn.available === false && nowSn.available === true) {
        signal = {
          erpNumber: p.erpNumber,
          title: p.title,
          kind: "restock",
          message: `Back in stock in ${listing.countryCode}${nowSn.price != null ? ` at ${nowSn.price.toFixed(2)} ${listing.currency ?? ""}` : ""}`,
        };
      } else if (nowSn.promo && nowSn.promo !== beforeSn.promo) {
        signal = {
          erpNumber: p.erpNumber,
          title: p.title,
          kind: "on_sale",
          message: `New promo in ${listing.countryCode}: ${nowSn.promo}`,
        };
      }
      if (!signal) continue;
      if (t.offerOnly === true && !nowSn.promo) continue;
      if (t.offerOnly === false && nowSn.promo) continue;

      const dupe = await prisma.notification.findFirst({
        where: {
          userId: t.userId,
          erpNumber: signal.erpNumber,
          message: signal.message,
          createdAt: { gt: new Date(Date.now() - 7 * 24 * 3600 * 1000) },
        },
      });
      if (dupe) continue;
      const sigKey = `${t.userId}:${signal.erpNumber}:${signal.kind}`;
      if (seenSignals.has(sigKey)) continue;

      await prisma.notification.create({
        data: {
          userId: t.userId,
          erpNumber: t.erpNumber,
          title: signal.title,
          message: signal.message,
          viaEmail: t.notifyEmail,
          viaWhatsapp: t.notifyWhatsapp,
        },
      });
      seenSignals.add(sigKey);
      created++;
      if (created >= MAX_NOTIFS_PER_RUN) return created;
    }
  }
  return created;
}

// Injectable I/O boundary for automated tests: tests swap the Lidl search
// client and the archive capture for mocks and drive a real pipeline against
// a throwaway SQLite database.
export type CrawlDeps = {
  searchPage: typeof searchPage;
  captureArchive: (opts: {
    erp?: string | null;
    url: string;
    countryCode: string;
    force?: boolean;
    onProgress?: (line: string) => void;
  }) => Promise<{ ok: boolean; archiveId: string | null; duplicate: boolean; error: string | null; notFound: boolean }>;
  sleep: (ms: number) => Promise<void>;
};

// ---- Incremental crawl pipeline ---------------------------------------------
//
// The intended sequence, per product (the old implementation collected every
// brand query's full pagination into memory first, ingested afterwards and
// then ran a cross-country archive pass; see the README's crawler section):
//
//   fetch one search-results page → for each product of that batch:
//     save shared product → save country listing → record price/snapshot →
//     register + immediately capture that country's product page → next
//
// The first product is saved and archived as soon as the first search page
// returns — never after all brands, queries, pages or countries. Countries
// are processed sequentially; within a country, brands and their queries are
// processed sequentially with full pagination.
export async function runCrawl(opts: CrawlOptions = {}): Promise<CrawlSummary> {
  const deps: CrawlDeps = {
    searchPage,
    captureArchive,
    sleep,
    ...opts.deps,
  };
  await ensureCountries();
  const run = await prisma.crawlRun.create({
    data: { source: opts.source ?? "manual", countries: 0 },
  });

  const countriesToCrawl = (await enabledCountries()).filter((c) => !opts.countries || opts.countries.map((x) => x.toUpperCase()).includes(c.code));
  const brandsToCrawl = BRANDS.filter((b) => !opts.brands || opts.brands.includes(b.slug));

  const state: CrawlState = {
    startedAt: new Date().toISOString(),
    elapsedMs: 0,
    current: { country: null, brand: null, query: null, page: 0, operation: "starting", erp: null, title: null, url: null, archiveStatus: null },
    discovery: { countriesDone: 0, countriesTotal: countriesToCrawl.length, brandsDone: 0, pagesFetched: 0, productsFetched: 0 },
    ingestion: { processed: 0, created: 0, updated: 0, newListings: 0, updatedListings: 0, priceChanges: 0, skipped: 0, failures: 0 },
    archive: { attempts: 0, captured: 0, reused: 0, failed: 0, notFound: 0, pending: 0, noUrl: 0, budgetLeft: opts.archiveBudget ?? ARCHIVE_PER_CRAWL },
    truncated: [],
    recent: [],
  };
  const report = () => {
    state.elapsedMs = Date.now() - Date.parse(state.startedAt);
    opts.onState?.(JSON.parse(JSON.stringify(state)));
  };
  // newest-first activity feed; every finished operation lands here
  const event = (e: Omit<CrawlEvent, "at"> & { at?: string }) => {
    state.recent.unshift({ at: e.at ?? new Date().toISOString(), ...e } as CrawlEvent);
    if (state.recent.length > RECENT_EVENTS_MAX) state.recent.length = RECENT_EVENTS_MAX;
    report();
  };

  let countries = 0;
  let newItems = 0;
  let priceChanges = 0;
  let errors = 0;
  let items = 0; // products ingested (deduped, in-family)
  let archived = 0; // captured + reused
  let archiveFailed = 0;
  let archivePending = 0;

  // shared-product dedupe: one crawl run must not process the same ERP twice
  // in the same country (brand queries overlap, e.g. PARKSIDE / PARKSIDE X20)
  const seen = new Set<string>();

  for (const cc of countriesToCrawl) {
    if (opts.shouldStop?.()) break;
    countries++;
    state.current.country = cc.code;
    state.current.brand = null;
    state.current.query = null;
    state.current.page = 0;
    state.current.operation = `Crawling ${cc.code}`;
    state.discovery.brandsDone = 0;
    event({ cc: cc.code, op: "country", status: "info", detail: `Crawling ${cc.name} (${cc.code})` });

    const countryNewBefore = newItems;
    const countryChangesBefore = priceChanges;
    let countryItems = 0;

    for (const brand of brandsToCrawl) {
      if (opts.shouldStop?.()) break;
      state.current.brand = brand.slug;
      event({ cc: cc.code, brand: brand.slug, op: "brand", status: "info", detail: `Brand ${brand.slug}` });

      for (const query of brand.queries) {
        if (opts.shouldStop?.()) break;
        state.current.query = query;
        state.current.page = 0;

        const maxItems = opts.maxItemsPerBrand ?? MAX_PER_BRAND;
        let offset = 0;
        let numFound = Infinity;
        let queryFetched = 0;
        let pageNo = 0;

        while (offset < Math.min(numFound, maxItems)) {
          if (opts.shouldStop?.()) break;
          pageNo++;
          state.current.page = pageNo;
          state.current.operation = `${cc.code} → ${brand.slug} → fetching search results (page ${pageNo})`;
          report();

          // use the keyword query, not the brand filter: several storefronts
          // (PT etc.) ignore the brand= parameter entirely
          let page: { numFound: number; items: LidlItem[] };
          try {
            page = await deps.searchPage({ country: cc, query, offset });
          } catch {
            errors++;
            event({ cc: cc.code, brand: brand.slug, op: "search", status: "error", detail: `Search failed for "${query}" (page ${pageNo})` });
            break;
          }
          numFound = page.numFound;
          state.discovery.pagesFetched++;
          state.discovery.productsFetched += page.items.length;
          state.current.operation = `${cc.code} → ${brand.slug} → received ${page.items.length} products (page ${pageNo}, ${numFound} total)`;
          event({ cc: cc.code, brand: brand.slug, op: "search", status: "ok", detail: `Received ${page.items.length} products for "${query}" (page ${pageNo}, ${numFound} total)` });

          if (!page.items.length) break;

          // process the batch product by product — the next search page is
          // only requested after this batch has been fully ingested
          for (const item of page.items) {
            if (opts.shouldStop?.()) break;
            const key = `${cc.code}:${item.erpNumber}`;
            if (seen.has(key) || !inFamily(brand.family, item.brandName, item.title)) {
              state.ingestion.skipped++;
              continue;
            }
            seen.add(key);
            state.current.erp = item.erpNumber;
            state.current.title = item.title;
            state.current.url = item.url ? `https://${cc.host}${item.url}` : null;
            state.current.archiveStatus = null;
            state.current.operation = `${cc.code} → ${brand.slug} → saving product — ERP ${item.erpNumber}`;
            event({ cc: cc.code, brand: brand.slug, erp: item.erpNumber, op: "ingest", status: "info", detail: `Saving product — ${item.title.slice(0, 80)}` });

            let r: Awaited<ReturnType<typeof upsertRetailerItem>>;
            try {
      r = await upsertRetailerItem(item, cc);
              items++;
              countryItems++;
              state.ingestion.processed++;
              if (r.isNew) {
                state.ingestion.created++;
                newItems++;
              } else {
                state.ingestion.updated++;
              }
              if (r.newListing) state.ingestion.newListings++;
              else state.ingestion.updatedListings++;
              if (r.priceChanged) {
                state.ingestion.priceChanges++;
                priceChanges++;
              }
              event({
                cc: cc.code,
                brand: brand.slug,
                erp: item.erpNumber,
                op: "ingest",
                status: r.isNew ? "created" : "updated",
                detail: `${item.title.slice(0, 60)}${r.priceChanged ? " · price changed" : ""}`,
              });
            } catch (err) {
              state.ingestion.failures++;
              errors++;
              event({ cc: cc.code, brand: brand.slug, erp: item.erpNumber, op: "ingest", status: "error", detail: err instanceof Error ? err.message.slice(0, 160) : "ingest failed" });
              continue; // an ingest failure must not stop discovery
            }

            // ---- immediate archive of THIS country's product page ----
            const url = state.current.url;
            if (!url) {
              state.archive.noUrl++;
              state.current.archiveStatus = "no-url";
              event({ cc: cc.code, brand: brand.slug, erp: item.erpNumber, op: "archive", status: "no-url", detail: "No product URL in the search data — nothing to archive" });
            } else if (state.archive.budgetLeft <= 0) {
              // budget exhausted: the URL is already registered (upsertItem);
              // an archive-only job will pick it up later
              state.archive.pending++;
              archivePending++;
              state.current.archiveStatus = "pending";
              event({ cc: cc.code, brand: brand.slug, erp: item.erpNumber, op: "archive", status: "pending", detail: "Archive budget exhausted — URL registered, capture pending" });
            } else {
              state.current.operation = `${cc.code} → ${brand.slug} → archiving product page — ERP ${item.erpNumber}`;
              state.current.archiveStatus = "capturing";
              event({ cc: cc.code, brand: brand.slug, erp: item.erpNumber, op: "archive", status: "info", detail: "Capturing product page" });
              state.archive.attempts++;
              state.archive.budgetLeft--;
              try {
                const cap = await deps.captureArchive({ erp: item.erpNumber, url, countryCode: cc.code, onProgress: opts.onProgress });
                if (cap.ok) {
                  if (cap.duplicate) {
                    state.archive.reused++;
                    archived++;
                    state.current.archiveStatus = "reused";
                    event({ cc: cc.code, brand: brand.slug, erp: item.erpNumber, op: "archive", status: "reused", detail: "Existing unchanged snapshot reused" });
                  } else {
                    state.archive.captured++;
                    archived++;
                    state.current.archiveStatus = "captured";
                    event({ cc: cc.code, brand: brand.slug, erp: item.erpNumber, op: "archive", status: "captured", detail: "Snapshot captured" });
                  }
                } else if (cap.notFound) {
                  state.archive.notFound++;
                  state.current.archiveStatus = "not-found";
                  event({ cc: cc.code, brand: brand.slug, erp: item.erpNumber, op: "archive", status: "not-found", detail: cap.error ?? "Page not found" });
                } else {
                  state.archive.failed++;
                  archiveFailed++;
                  state.current.archiveStatus = "failed";
                  event({ cc: cc.code, brand: brand.slug, erp: item.erpNumber, op: "archive", status: "failed", detail: cap.error ?? "Capture failed" });
                }
              } catch (err) {
                state.archive.failed++;
                archiveFailed++;
                state.current.archiveStatus = "failed";
                event({ cc: cc.code, brand: brand.slug, erp: item.erpNumber, op: "archive", status: "failed", detail: err instanceof Error ? err.message.slice(0, 160) : "capture failed" });
              }
              // inline captures are paced separately from search pagination
              await deps.sleep(ARCHIVE_INLINE_DELAY_MS);
            }

            state.current.operation = `${cc.code} → ${brand.slug} → product ${state.ingestion.processed} processed — ERP ${item.erpNumber}`;
            opts.onProgress?.(
              `${cc.code} → ${brand.slug} → ERP ${item.erpNumber} ${r.isNew ? "new" : "updated"}${state.current.archiveStatus ? ` · archive ${state.current.archiveStatus}` : ""}`,
            );
          }

          queryFetched += page.items.length;
          offset += page.items.length;
          if (offset < Math.min(numFound, maxItems)) await deps.sleep(DELAY_MS);
        }

        // the storefront had more results than the configured cap — report it,
        // never silently end a truncated crawl as if it were complete
        if (Number.isFinite(numFound) && numFound > queryFetched) {
          state.truncated.push({ cc: cc.code, brand: brand.slug, query, numFound, fetched: queryFetched });
          event({ cc: cc.code, brand: brand.slug, op: "search", status: "info", detail: `Truncated: ${numFound} results for "${query}", ${queryFetched} fetched (raise CRAWL_MAX_PER_BRAND)` });
          opts.onProgress?.(`${cc.code} → ${brand.slug}: TRUNCATED — ${numFound} results, ${queryFetched} fetched (raise CRAWL_MAX_PER_BRAND)`);
        }
      }

      state.discovery.brandsDone++;
    }

    opts.onProgress?.(
      `${cc.code}: ${countryItems} items, +${newItems - countryNewBefore} new, ${priceChanges - countryChangesBefore} price changes`,
    );
    state.discovery.countriesDone++;
    state.current.operation = `${cc.code} complete — moving to the next country`;
    event({ cc: cc.code, op: "country", status: "ok", detail: `${cc.code} complete (${countryItems} items)` });
    report();
    await deps.sleep(DELAY_MS);
  }

  const notes = [
    `${items} listings scraped`,
    state.truncated.length ? `${state.truncated.length} quer${state.truncated.length === 1 ? "y" : "ies"} truncated (raise CRAWL_MAX_PER_BRAND)` : null,
    ARCHIVE_PER_CRAWL > 0 ? `archive: ${archived} ok, ${archiveFailed} failed, ${archivePending} pending` : null,
  ]
    .filter(Boolean)
    .join(" · ");

  await prisma.crawlRun.update({
    where: { id: run.id },
    data: {
      finishedAt: new Date(),
      countries,
      newItems,
      priceChanges,
      errors,
      notes,
    },
  });

  state.current.operation = "Crawl finished";
  event({ cc: "", op: "info", status: "ok", detail: notes });
  report();

  const summary: CrawlSummary = { runId: run.id, countries, newItems, priceChanges, errors, items };
  if (state.truncated.length) summary.truncated = state.truncated.length;
  if (archived || archiveFailed || archivePending) {
    summary.archived = archived;
    summary.archiveFailed = archiveFailed;
    summary.archivePending = archivePending;
  }
  return summary;
}
