import { prisma } from "../db.ts";
import { enabledCountries } from "../countries.ts";
import { searchPage, type LidlItem } from "./client.ts";
import { upsertRetailerItem, type CrawlOptions, type CrawlState, type CrawlSummary } from "./crawler.ts";

const DEFAULT_API = "https://lidlr.unifiedberets.com/api/products";
const PAGE_SIZE = 200;
const MEDIA_PAGE_SIZE = 1000;
const MAX_MEDIA_SCAN = 20_000;
const REQUEST_DELAY_MS = Math.max(600, Number(process.env.LIDLR_API_DELAY_MS || 750));
const configuredConcurrency = Number(process.env.RETAILER_CRAWL_CONCURRENCY || 4);
const COUNTRY_CONCURRENCY = Number.isFinite(configuredConcurrency) ? Math.max(1, Math.min(12, Math.floor(configuredConcurrency))) : 4;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
let requestGate: Promise<void> = Promise.resolve();
let nextRequestAt = 0;

async function waitForRequestSlot(): Promise<void> {
  let release!: () => void;
  const slot = new Promise<void>((resolve) => { release = resolve; });
  const previous = requestGate;
  requestGate = previous.then(() => slot);
  await previous;
  const wait = nextRequestAt - Date.now();
  if (wait > 0) await sleep(wait);
  nextRequestAt = Date.now() + REQUEST_DELAY_MS;
  release();
}

type ApiProduct = {
  erpNumber?: string;
  title?: string;
  titleOriginal?: string;
  brandName?: string | null;
  imageUrl?: string | null;
  images?: string[] | null;
  url?: string | null;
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

type MediaCatalog = { offset: number; total: number; scanned: number; complete: boolean; items: Map<string, LidlItem> };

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
    await waitForRequestSlot();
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
  const mediaCatalogs = new Map<string, MediaCatalog>();
  const findMedia = async (country: (typeof selected)[number], wanted: Set<string>) => {
    let catalog = mediaCatalogs.get(country.code);
    if (!catalog) {
      catalog = { offset: 0, total: Infinity, scanned: 0, complete: false, items: new Map() };
      mediaCatalogs.set(country.code, catalog);
    }
    while (!catalog.complete && catalog.scanned < MAX_MEDIA_SCAN && [...wanted].some((erp) => !catalog!.items.has(erp))) {
      try {
        // Lidlr's public API provides titles/prices. Lidl's public JSON search
        // API supplies the missing image and canonical store URL, without
        // requesting or archiving a product webpage.
        if (opts.shouldStop?.()) { catalog.complete = true; break; }
        await waitForRequestSlot();
        const page = await searchPage({ country, offset: catalog.offset, fetchsize: MEDIA_PAGE_SIZE });
        for (const item of page.items) catalog.items.set(item.erpNumber, item);
        catalog.scanned += page.items.length;
        catalog.total = page.numFound;
        catalog.offset += page.items.length;
        if (!page.items.length || catalog.offset >= catalog.total) catalog.complete = true;
        if (!catalog.complete) await sleep(REQUEST_DELAY_MS);
      } catch {
        catalog.complete = true;
      }
    }
    return new Map([...wanted].flatMap((erp) => catalog!.items.has(erp) ? [[erp, catalog!.items.get(erp)!] as const] : []));
  };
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
  let fatalApiError: string | null = null;
  const addEvent = (cc: string, erp: string | undefined, status: string, detail: string) => {
    state.recent.unshift({ at: new Date().toISOString(), cc, ...(erp ? { erp } : {}), op: "ingest", status, detail });
    state.recent.length = Math.min(state.recent.length, 40);
    report();
  };

  const syncCountry = async (country: (typeof selected)[number]) => {
    if (opts.shouldStop?.() || fatalApiError) return;
    countries++;
    state.current.country = country.code;
    state.current.brand = brands?.join(",") ?? null;
    state.current.operation = `Fetching Lidl listings from Lidlr API for ${country.code}`;
    let pageNumber = 1;
    let processedInCountry = 0;
    let totalPages = 1;

    while (pageNumber <= totalPages && processedInCountry < maxItems && !opts.shouldStop?.() && !fatalApiError) {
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
        const wanted = new Set(result.products!.filter((item) => item.erpNumber && item.listing?.country === country.code).map((item) => item.erpNumber!));
        const media = wanted.size ? await findMedia(country, wanted) : new Map<string, LidlItem>();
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
            imageUrl: source.imageUrl || media.get(source.erpNumber)?.imageUrl,
            images: source.images?.length ? source.images : media.get(source.erpNumber)?.images,
            url: source.url || media.get(source.erpNumber)?.url,
          };
          try {
            const result = await upsertRetailerItem(item, country, "lidl");
            if (result.filtered) {
              addEvent(country.code, item.erpNumber, "filtered", "food product excluded from the non-food catalog");
              continue;
            }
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
        const detail = error instanceof Error ? error.message.slice(0, 200) : "Lidlr API request failed";
        if (/Lidlr API returned HTTP 403/.test(detail)) {
          if (!fatalApiError) {
            fatalApiError = detail;
            errors++;
            state.ingestion.failures++;
            state.current.operation = "Lidlr API access denied; stopping imports for all Lidl markets";
            addEvent("API", undefined, "error", `${detail}; skipped remaining markets`);
          }
        } else {
          errors++;
          state.ingestion.failures++;
          addEvent(country.code, undefined, "error", detail);
        }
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
  };

  let nextCountry = 0;
  const workerCount = Math.min(COUNTRY_CONCURRENCY, selected.length);
  await Promise.all(Array.from({ length: workerCount }, async () => {
    while (!opts.shouldStop?.()) {
      const index = nextCountry++;
      if (index >= selected.length) return;
      await syncCountry(selected[index]);
    }
  }));

  const notes = [`${items} Lidl listings synced from Lidlr API`, errors ? `${errors} errors` : null].filter(Boolean).join(" · ");
  await prisma.crawlRun.update({ where: { id: run.id }, data: { finishedAt: new Date(), countries, newItems, priceChanges, errors, notes } });
  state.current.operation = fatalApiError
    ? `Lidlr API denied access; skipped remaining markets (${fatalApiError})`
    : "Lidl API sync finished";
  report();
  return { runId: run.id, countries, newItems, priceChanges, errors, items, ...(state.truncated.length ? { truncated: state.truncated.length } : {}) };
}
