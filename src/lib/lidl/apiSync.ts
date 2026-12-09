import { prisma } from "../db.ts";
import { enabledCountries } from "../countries.ts";
import type { LidlItem } from "./client.ts";
import { upsertRetailerItem, type CrawlOptions, type CrawlState, type CrawlSummary } from "./crawler.ts";

const DEFAULT_API = "https://lidlr.unifiedberets.com/api/products";
const PAGE_SIZE = 200;
const REQUEST_DELAY_MS = Math.max(600, Number(process.env.LIDLR_API_DELAY_MS || 750));
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

type ApiProduct = {
  erpNumber?: string;
  title?: string;
  titleOriginal?: string;
  brandName?: string | null;
  listing?: {
    country?: string;
    price?: number | null;
    oldPrice?: number | null;
    currency?: string | null;
    stockOk?: boolean | null;
    online?: boolean | null;
    promo?: string | null;
  } | null;
};

type ApiPage = { total?: number; page?: number; totalPages?: number; products?: ApiProduct[] };

function apiUrl(): URL {
  const raw = process.env.LIDLR_API_BASE_URL || DEFAULT_API;
  const url = new URL(raw);
  if (url.protocol !== "https:" || url.hostname !== "lidlr.unifiedberets.com") {
    throw new Error("LIDLR_API_BASE_URL must use https://lidlr.unifiedberets.com");
  }
  return url;
}

async function fetchPage(url: URL, shouldStop?: () => boolean): Promise<ApiPage> {
  for (let attempt = 0; attempt < 5; attempt++) {
    if (shouldStop?.()) throw new Error("Cancelled");
    const response = await fetch(url, {
      headers: { accept: "application/json", "user-agent": "BudgetLife.eu/1.0 (Lidl catalog sync)" },
      signal: AbortSignal.timeout(30_000),
      cache: "no-store",
    });
    if (response.status === 429 && attempt < 4) {
      const retryAfter = Number(response.headers.get("retry-after"));
      await sleep(Number.isFinite(retryAfter) && retryAfter > 0 ? Math.min(retryAfter * 1000, 60_000) : 5_000 * (attempt + 1));
      continue;
    }
    if (!response.ok) throw new Error(`Lidlr API returned HTTP ${response.status}`);
    const data = await response.json() as ApiPage;
    if (!Array.isArray(data.products) || !Number.isFinite(data.totalPages)) throw new Error("Lidlr API response is missing product pages");
    return data;
  }
  throw new Error("Lidlr API rate limit retry budget exhausted");
}

/** Import current Lidl catalog and listing prices from Lidlr's public API.
 *  This does not trigger a crawl on Lidlr and does not request product pages. */
export async function syncLidlFromApi(opts: CrawlOptions & { maxItemsPerCountry?: number } = {}): Promise<CrawlSummary> {
  const api = apiUrl();
  const selected = (await enabledCountries()).filter((country) =>
    !opts.countries || opts.countries.map((code) => code.toUpperCase()).includes(country.code),
  );
  const brands = opts.brands?.length ? opts.brands : undefined;
  const maxItems = opts.maxItemsPerCountry && opts.maxItemsPerCountry > 0
    ? Math.min(Math.floor(opts.maxItemsPerCountry), 5000)
    : Infinity;
  const run = await prisma.crawlRun.create({ data: { source: opts.source ?? "lidlr-api", countries: 0 } });
  const state: CrawlState = {
    startedAt: new Date().toISOString(), elapsedMs: 0,
    current: { country: null, brand: null, query: "Lidlr API", page: 0, operation: "starting Lidl API sync", erp: null, title: null, url: null, archiveStatus: null },
    discovery: { countriesDone: 0, countriesTotal: selected.length, brandsDone: 0, pagesFetched: 0, productsFetched: 0 },
    ingestion: { processed: 0, created: 0, updated: 0, newListings: 0, updatedListings: 0, priceChanges: 0, skipped: 0, failures: 0 },
    archive: { attempts: 0, captured: 0, reused: 0, failed: 0, notFound: 0, pending: 0, noUrl: 0, budgetLeft: 0 },
    truncated: [], recent: [],
  };
  const report = () => {
    state.elapsedMs = Date.now() - Date.parse(state.startedAt);
    opts.onState?.(JSON.parse(JSON.stringify(state)));
  };
  let newItems = 0;
  let priceChanges = 0;
  let errors = 0;
  let items = 0;
  let countries = 0;
  const addEvent = (cc: string, erp: string | undefined, status: string, detail: string) => {
    state.recent.unshift({ at: new Date().toISOString(), cc, ...(erp ? { erp } : {}), op: "ingest", status, detail });
    state.recent.length = Math.min(state.recent.length, 40);
    report();
  };

  for (const country of selected) {
    if (opts.shouldStop?.()) break;
    countries++;
    state.current.country = country.code;
    state.current.brand = brands?.join(",") ?? null;
    state.current.operation = `Fetching Lidl listings from Lidlr API for ${country.code}`;
    let pageNumber = 1;
    let processedInCountry = 0;
    let totalPages = 1;

    while (pageNumber <= totalPages && processedInCountry < maxItems && !opts.shouldStop?.()) {
      const url = new URL(api);
      url.searchParams.set("country", country.code);
      url.searchParams.set("page", String(pageNumber));
      url.searchParams.set("ps", String(PAGE_SIZE));
      if (brands?.length) url.searchParams.set("brand", brands.join(","));
      state.current.page = pageNumber;
      state.current.operation = `${country.code} → Lidlr API page ${pageNumber}`;
      report();
      try {
        const result = await fetchPage(url, opts.shouldStop);
        totalPages = Math.max(1, result.totalPages ?? 1);
        state.discovery.pagesFetched++;
        state.discovery.productsFetched += result.products!.length;
        for (const source of result.products!) {
          if (opts.shouldStop?.() || processedInCountry >= maxItems) break;
          if (!source.erpNumber || !source.listing || source.listing.country !== country.code) continue;
          const item: LidlItem = {
            erpNumber: source.erpNumber,
            title: source.titleOriginal || source.title || source.erpNumber,
            brandName: source.brandName ?? undefined,
            price: source.listing.price ?? undefined,
            oldPrice: source.listing.oldPrice ?? undefined,
            currency: source.listing.currency ?? country.currency,
            online: source.listing.online ?? undefined,
            stockOk: source.listing.stockOk ?? false,
            promo: source.listing.promo ?? undefined,
          };
          try {
            const result = await upsertRetailerItem(item, country, "lidl");
            items++;
            processedInCountry++;
            state.ingestion.processed++;
            if (result.isNew) { newItems++; state.ingestion.created++; }
            else state.ingestion.updated++;
            if (result.newListing) state.ingestion.newListings++;
            else state.ingestion.updatedListings++;
            if (result.priceChanged) { priceChanges++; state.ingestion.priceChanges++; }
            state.current.erp = item.erpNumber;
            state.current.title = item.title;
            addEvent(country.code, item.erpNumber, result.isNew ? "created" : "updated", item.title.slice(0, 80));
            opts.onProgress?.(`${country.code} · ${item.erpNumber} · ${item.title.slice(0, 70)} (Lidlr API)`);
          } catch (error) {
            errors++;
            state.ingestion.failures++;
            addEvent(country.code, item.erpNumber, "error", error instanceof Error ? error.message.slice(0, 160) : "ingest failed");
          }
        }
      } catch (error) {
        if (opts.shouldStop?.()) break;
        errors++;
        state.ingestion.failures++;
        addEvent(country.code, undefined, "error", error instanceof Error ? error.message.slice(0, 200) : "Lidlr API request failed");
        break;
      }
      if (pageNumber < totalPages && processedInCountry < maxItems && !opts.shouldStop?.()) await sleep(REQUEST_DELAY_MS);
      pageNumber++;
    }
    if (!opts.shouldStop?.() && Number.isFinite(maxItems) && processedInCountry >= (maxItems as number) && pageNumber <= totalPages) {
      // The per-country cap limited this sync; report it as truncated.
      state.truncated.push({ cc: country.code, brand: "lidl-api", query: "all products", numFound: maxItems, fetched: processedInCountry });
    }
    state.discovery.countriesDone++;
    report();
  }

  const notes = [`${items} Lidl listings synced from Lidlr API`, errors ? `${errors} errors` : null].filter(Boolean).join(" · ");
  await prisma.crawlRun.update({ where: { id: run.id }, data: { finishedAt: new Date(), countries, newItems, priceChanges, errors, notes } });
  state.current.operation = "Lidl API sync finished";
  report();
  return { runId: run.id, countries, newItems, priceChanges, errors, items, ...(state.truncated.length ? { truncated: state.truncated.length } : {}) };
}
