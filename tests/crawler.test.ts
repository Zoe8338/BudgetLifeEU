import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { PrismaClient } from "@prisma/client";
import { COUNTRIES, BRANDS } from "../src/lib/lidl/catalog.ts";
import type { LidlItem } from "../src/lib/lidl/client.ts";
import type { CrawlState, CrawlEvent } from "../src/lib/lidl/crawler.ts";

// Crawler pipeline tests: the incremental fetch→ingest→archive workflow, run
// against a throwaway SQLite database (test.db, reset by `npm run test:db`)
// with the Lidl search client and archive capture replaced by mocks. The
// real captureArchive is exercised separately in a network-disabled check to
// prove failure recording and backoff bookkeeping still work.

// Block ALL outbound network for the whole process: the pipeline under test
// must be driven exclusively by the injected mocks, and offline behaviour
// (fx rates unavailable, capture fetch fails) must degrade gracefully.
const realFetch = globalThis.fetch;
(globalThis as { fetch: typeof fetch }).fetch = (async (input: RequestInfo | URL) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
  if (url.startsWith("http://127.0.0.1") || url.startsWith("http://localhost")) return realFetch(input);
  throw new Error("network disabled in crawler tests");
}) as typeof fetch;

import { runCrawl } from "../src/lib/lidl/crawler.ts";
import { captureArchive, archiveProductPages, archiveProductEverywhere } from "../src/lib/archives.ts";

const prisma = new PrismaClient();

// ---- mock harness -----------------------------------------------------------

type SearchCall = { cc: string; query: string; offset: number };
type CaptureCall = { erp: string; url: string; countryCode: string };

const order: string[] = []; // global operation order across search/ingest/capture
const searchCalls: SearchCall[] = [];
const captureCalls: CaptureCall[] = [];
let pages = new Map<string, { numFound: number; items: LidlItem[] }>(); // key: cc|query|offset
let captureBehavior: (call: CaptureCall) => { ok: boolean; duplicate?: boolean; error?: string | null; notFound?: boolean };

const mockSearchPage = async (opts: { country: { code: string }; query?: string; offset?: number }) => {
  const call = { cc: opts.country.code, query: opts.query ?? "", offset: opts.offset ?? 0 };
  searchCalls.push(call);
  order.push(`search:${call.cc}:${call.query}:${call.offset}`);
  const hit = pages.get(`${call.cc}|${call.query}|${call.offset}`);
  return hit ?? { numFound: 0, items: [] };
};

const mockCapture = async (opts: { erp?: string | null; url: string; countryCode: string }) => {
  const call = { erp: opts.erp ?? "", url: opts.url, countryCode: opts.countryCode };
  captureCalls.push(call);
  order.push(`capture:${call.countryCode}:${call.erp}`);
  const r = captureBehavior(call);
  return { ok: r.ok, archiveId: r.ok ? "arch-1" : null, duplicate: !!r.duplicate, error: r.error ?? null, notFound: !!r.notFound };
};

const noSleep = () => Promise.resolve();
const deps = { searchPage: mockSearchPage, captureArchive: mockCapture, sleep: noSleep };

function resetMocks() {
  order.length = 0;
  searchCalls.length = 0;
  captureCalls.length = 0;
  pages = new Map();
  captureBehavior = () => ({ ok: true });
}

function item(erp: string, cc: string, extra: Partial<LidlItem> = {}): LidlItem {
  return {
    erpNumber: erp,
    title: `PARKSIDE test product ${erp}`,
    brandName: "PARKSIDE",
    url: `/p/${erp.toLowerCase()}`,
    price: 9.99,
    oldPrice: undefined,
    currency: "EUR",
    online: true,
    stockOk: true,
    ...extra,
  };
}

// collect crawl-state snapshots reported during a run
function stateCollector() {
  const states: CrawlState[] = [];
  return { states, onState: (s: CrawlState) => states.push(s) };
}

const eventsFor = (states: CrawlState[], erp: string, op: string): CrawlEvent[] =>
  states.flatMap((s) => s.recent).filter((e) => e.erp === erp && e.op === op);

// ---- setup ------------------------------------------------------------------

before(async () => {
  // fresh tables (test.db is force-reset by npm run test:db; this also makes
  // the file runnable standalone)
  await prisma.pageArchive.deleteMany().catch(() => null);
  await prisma.archivedUrl.deleteMany().catch(() => null);
  await prisma.snapshot.deleteMany();
  await prisma.listing.deleteMany();
  await prisma.product.deleteMany();
  await prisma.crawlRun.deleteMany();
  await prisma.country.deleteMany();

  // create every catalog country, then enable exactly DE, ES, PT so
  // "all countries" runs are deterministic
  for (const c of COUNTRIES) {
    await prisma.country.create({
      data: { code: c.code, name: c.name, host: c.host, locale: c.locale, assortment: c.assortment, currency: c.currency, enabled: false },
    });
  }
  await prisma.country.updateMany({ where: { code: { in: ["DE", "ES", "PT"] } }, data: { enabled: true } });
});

after(async () => {
  await prisma.$disconnect();
  (globalThis as { fetch: typeof fetch }).fetch = realFetch;
});

// ---- Test A: specific-country crawl -----------------------------------------

test("A: Portugal-only crawl fetches PT results, ingests incrementally, archives PT pages only", async () => {
  resetMocks();
  pages.set("PT|PARKSIDE|0", { numFound: 3, items: [item("A1", "PT"), item("A2", "PT"), item("A3", "PT")] });
  const { states, onState } = stateCollector();

  const summary = await runCrawl({ countries: ["PT"], brands: ["parkside"], source: "test", onState, deps });

  assert.equal(summary.countries, 1);
  assert.equal(summary.items, 3);
  assert.equal(summary.newItems, 3);

  // only Portuguese search results were fetched — no other country queried
  assert.deepEqual(searchCalls.map((c) => c.cc), ["PT"]);
  assert.deepEqual(searchCalls.map((c) => c.offset), [0]);

  // each product's PT page archived immediately after ingestion
  assert.equal(captureCalls.length, 3);
  assert.deepEqual(captureCalls.map((c) => c.erp), ["A1", "A2", "A3"]);
  for (const c of captureCalls) {
    assert.equal(c.countryCode, "PT");
    assert.ok(c.url.startsWith("https://www.lidl.pt/"));
  }

  // country-specific listing rows with prices
  const listings = await prisma.listing.findMany({ where: { erpNumber: { in: ["A1", "A2", "A3"] } } });
  assert.equal(listings.length, 3);
  assert.ok(listings.every((l) => l.countryCode === "PT" && l.currentPrice === 9.99));

  // no truncation: numFound (3) fully fetched
  const last = states[states.length - 1];
  assert.equal(last.truncated.length, 0);
  assert.equal(last.ingestion.processed, 3);
  assert.equal(last.archive.captured, 3);
});

// ---- Test B: incremental processing order -----------------------------------

test("B: product 1 is ingested+archived before product 2; next page only after the batch", async () => {
  resetMocks();
  // two pages of two products each (offset advances by page size)
  pages.set("PT|PARKSIDE|0", { numFound: 4, items: [item("B1", "PT"), item("B2", "PT")] });
  pages.set("PT|PARKSIDE|2", { numFound: 4, items: [item("B3", "PT"), item("B4", "PT")] });
  const { states, onState } = stateCollector();

  // ingest order recorded from the activity feed (onState fires per event)
  const ingests: string[] = [];
  await runCrawl({
    countries: ["PT"],
    brands: ["parkside"],
    source: "test",
    onState: (s) => {
      onState(s);
      const last = s.recent[0];
      if (last && last.op === "ingest" && (last.status === "created" || last.status === "updated") && !ingests.includes(last.erp!)) {
        ingests.push(last.erp!);
      }
    },
    deps,
  });

  // the exact pipeline order: search → (ingest+archive)×batch → next search
  assert.deepEqual(order, [
    "search:PT:PARKSIDE:0",
    "capture:PT:B1", // ingest events land before the capture via onState; assert relative order below
    "capture:PT:B2",
    "search:PT:PARKSIDE:2",
    "capture:PT:B3",
    "capture:PT:B4",
  ]);
  // product order preserved and interleaved before captures of the NEXT product
  assert.deepEqual(ingests, ["B1", "B2", "B3", "B4"]);
  // first archive did not wait for all pages/brands: capture B1 happens while
  // page 2 is still unfetched
  assert.ok(order.indexOf("capture:PT:B1") < order.indexOf("search:PT:PARKSIDE:2"));
  // every ingest of page 1 is reported before page 2 is requested
  assert.ok(order.indexOf("capture:PT:B2") < order.indexOf("search:PT:PARKSIDE:2"));
  // activity feed: newest first, ingest+archive distinguishable
  const top = states[states.length - 1].recent;
  assert.ok(top.length >= 2);
  const ingestEvents = eventsFor(states, "B1", "ingest");
  assert.ok(ingestEvents.some((e) => e.status === "created"));
  assert.ok(eventsFor(states, "B1", "archive").some((e) => e.status === "captured"));
});

// ---- Test C: all-country coverage + complete pagination ---------------------

test("C: all-country crawl processes every enabled country and brand with full pagination, sequentially", async () => {
  resetMocks();
  // DE: 1 page; ES: 1 page; PT: 2 pages (pagination until exhaustion)
  pages.set("DE|PARKSIDE|0", { numFound: 2, items: [item("C-DE-1", "DE"), item("C-DE-2", "DE")] });
  pages.set("ES|PARKSIDE|0", { numFound: 1, items: [item("C-ES-1", "ES")] });
  pages.set("PT|PARKSIDE|0", { numFound: 4, items: [item("C-PT-1", "PT"), item("C-PT-2", "PT")] });
  pages.set("PT|PARKSIDE|2", { numFound: 4, items: [item("C-PT-3", "PT"), item("C-PT-4", "PT")] });
  const { states, onState } = stateCollector();

  const summary = await runCrawl({ source: "test", onState, deps });

  assert.equal(summary.countries, 3); // every enabled country (DE, ES, PT)
  // sequential country processing in catalog order, then pagination
  const ccSequence = [...new Set(searchCalls.map((c) => c.cc))];
  assert.deepEqual(ccSequence, ["DE", "ES", "PT"]);
  // pagination continued until numFound was reached (PT page 2 fetched)
  assert.ok(searchCalls.some((c) => c.cc === "PT" && c.offset === 2));
  // each product archived with its OWN country's URL
  for (const call of captureCalls) {
    assert.equal(call.countryCode, call.erp.split("-")[1]);
  }
  assert.equal(captureCalls.length, 7);
  const last = states[states.length - 1];
  assert.equal(last.discovery.countriesDone, 3);
  assert.equal(last.ingestion.processed, 7);
});

// ---- Test D: shared ERP across countries ------------------------------------

test("D: same ERP in PT+DE+ES reuses one Product record with three independent listings", async () => {
  resetMocks();
  const mk = (cc: string, price: number) => pages.set(`${cc}|PARKSIDE|0`, {
    numFound: 1,
    items: [item("SHARED-D", cc, { price, url: `/p/shared-d-${cc.toLowerCase()}` })],
  });
  mk("PT", 10); // 1st run: PT
  const ptWindow = [searchCalls.length, captureCalls.length];
  await runCrawl({ countries: ["PT"], brands: ["parkside"], source: "test", deps });
  const ptSearches = searchCalls.slice(ptWindow[0]).map((c) => c.cc);
  mk("DE", 8); // 2nd run: DE — must NOT query PT
  const deWindow = searchCalls.length;
  await runCrawl({ countries: ["DE"], brands: ["parkside"], source: "test", deps });
  const deSearches = searchCalls.slice(deWindow).map((c) => c.cc);
  assert.deepEqual(deSearches, ["DE"]); // no cross-country lookups
  mk("ES", 9); // 3rd run: ES
  await runCrawl({ countries: ["ES"], brands: ["parkside"], source: "test", deps });

  // exactly ONE shared product record
  const products = await prisma.product.findMany({ where: { erpNumber: "SHARED-D" } });
  assert.equal(products.length, 1);
  // three separate country listings
  const listings = await prisma.listing.findMany({ where: { erpNumber: "SHARED-D" }, orderBy: { countryCode: "asc" } });
  assert.equal(listings.length, 3);
  const byCc = Object.fromEntries(listings.map((l) => [l.countryCode, l]));
  assert.equal(byCc.PT.currentPrice, 10);
  assert.equal(byCc.DE.currentPrice, 8);
  assert.equal(byCc.ES.currentPrice, 9);
  // one listing per country — no cross-country price overwrite
  assert.ok(Number(byCc.PT.currentPrice) !== Number(byCc.DE.currentPrice));
  // independent price histories: one snapshot per listing
  for (const l of listings) {
    const snaps = await prisma.snapshot.findMany({ where: { listingId: l.id } });
    assert.equal(snaps.length, 1);
    assert.equal(snaps[0].price, l.currentPrice);
  }
  // each country archived its own URL; the first crawl never touched the others
  assert.deepEqual(deSearches, ["DE"]);
  assert.ok(ptSearches.every((c) => c === "PT"));
  const sharedCaptures = captureCalls.filter((c) => c.erp === "SHARED-D");
  assert.equal(sharedCaptures.length, 3, "each country captured its own page");
  assert.deepEqual(
    sharedCaptures.map((c) => c.url).sort(),
    ["https://www.lidl.de/p/shared-d-de", "https://www.lidl.es/p/shared-d-es", "https://www.lidl.pt/p/shared-d-pt"],
  );
});

// ---- Test E: different ERPs are never auto-merged ---------------------------

test("E: similar titles with different ERPs stay separate products", async () => {
  resetMocks();
  pages.set("PT|PARKSIDE|0", {
    numFound: 2,
    items: [item("E1", "PT", { title: "PARKSIDE cordless drill 20V" }), item("E2", "PT", { title: "PARKSIDE cordless drill 20V" })],
  });
  await runCrawl({ countries: ["PT"], brands: ["parkside"], source: "test", deps });

  const products = await prisma.product.findMany({ where: { erpNumber: { in: ["E1", "E2"] } } });
  assert.equal(products.length, 2); // no title-similarity merging
  const listings = await prisma.listing.findMany({ where: { erpNumber: { in: ["E1", "E2"] } } });
  assert.equal(listings.length, 2);
});

// ---- Test F: archive failure does not stop ingestion ------------------------

test("F: archive failure is recorded, ingestion continues with the next product, backoff bookkeeping intact", async () => {
  resetMocks();
  pages.set("PT|PARKSIDE|0", { numFound: 3, items: [item("F1", "PT"), item("F2", "PT"), item("F3", "PT")] });
  captureBehavior = (c) => (c.erp === "F2" ? { ok: false, error: "boom — capture failed" } : { ok: true });
  const { states, onState } = stateCollector();

  const summary = await runCrawl({ countries: ["PT"], brands: ["parkside"], source: "test", onState, deps });

  // ingestion succeeded for ALL products including the one whose archive failed
  assert.equal(summary.items, 3);
  const f2 = await prisma.listing.findUnique({ where: { erpNumber_countryCode: { erpNumber: "F2", countryCode: "PT" } } });
  assert.ok(f2, "F2 listing ingested despite archive failure");
  assert.ok(await prisma.snapshot.findFirst({ where: { erpNumber: "F2" } }));
  // F3 processed after the failure
  assert.ok(order.indexOf("capture:PT:F3") > order.indexOf("capture:PT:F2"));
  // failure visible in progress: counters + activity feed
  const last = states[states.length - 1];
  assert.equal(last.archive.failed, 1);
  assert.equal(last.archive.captured, 2);
  const failEvents = eventsFor(states, "F2", "archive");
  assert.ok(failEvents.some((e) => e.status === "failed" && e.detail?.includes("boom")));

  // real captureArchive with the network disabled: failure must be recorded on
  // the registry row (lastError + failCount) — the backoff/retry data — and
  // must not throw out of the pipeline
  const cap = await captureArchive({ erp: "F1", url: "https://www.lidl.pt/p/f1", countryCode: "PT" });
  assert.equal(cap.ok, false);
  const urlRow = await prisma.archivedUrl.findFirst({ where: { erpNumber: "F1", countryCode: "PT" } });
  assert.ok(urlRow, "failed URL still registered for later retry");
  assert.equal(urlRow!.notFound, false, "network failure is not a 404");
  assert.ok((urlRow!.failCount ?? 0) >= 1);
  assert.ok(urlRow!.lastError);
});

// ---- Test G: archive budget exhaustion --------------------------------------

test("G: budget exhausted → ingestion continues, URLs stay registered+pending, archive-only job can drain them", async () => {
  resetMocks();
  pages.set("PT|PARKSIDE|0", { numFound: 4, items: [item("G1", "PT"), item("G2", "PT"), item("G3", "PT"), item("G4", "PT")] });
  const { states, onState } = stateCollector();

  const summary = await runCrawl({ countries: ["PT"], brands: ["parkside"], source: "test", archiveBudget: 2, onState, deps });

  // ingestion NEVER stopped
  assert.equal(summary.items, 4);
  const last = states[states.length - 1];
  assert.equal(last.archive.attempts, 2);
  assert.equal(last.archive.captured, 2);
  assert.equal(last.archive.pending, 2);
  assert.equal(last.ingestion.processed, 4);
  // pending status visible in the activity feed (latest snapshot's ring)
  const pendingEvents = last.recent.filter((e) => e.op === "archive" && e.status === "pending");
  assert.equal(pendingEvents.length, 2);

  // all four URLs registered (capture deferred ≠ unregistered)
  const urls = await prisma.archivedUrl.findMany({ where: { erpNumber: { in: ["G1", "G2", "G3", "G4"] }, countryCode: "PT" } });
  assert.equal(urls.length, 4);
  assert.ok(urls.every((u) => !u.lastSuccessAt));

  // an archive-only job can later process the pending registered URLs
  // (real archive pass against the disabled network → failures recorded, but
  // every pending URL is picked up and attempted)
  const r = await archiveProductPages({ countries: ["PT"], maxPerRun: 10 });
  assert.ok(r.processed >= 2, `pending URLs picked up by archive-only job (processed=${r.processed})`);
});

// ---- Test H: admin progress (structured state + persistence) ----------------

test("H: live progress — current country/brand/ERP visible, ingestion vs archive distinct, state JSON persists", async () => {
  resetMocks();
  pages.set("PT|PARKSIDE|0", { numFound: 2, items: [item("H1", "PT"), item("H2", "PT")] });
  const { states, onState } = stateCollector();

  await runCrawl({ countries: ["PT"], brands: ["parkside"], source: "test", onState, deps });

  // current operation names country → brand → ERP
  const withErp = states.filter((s) => s.current.erp);
  assert.ok(withErp.length > 0);
  assert.ok(withErp.some((s) => s.current.country === "PT" && s.current.brand === "parkside" && s.current.erp === "H1"));
  assert.ok(withErp.some((s) => /archiving product page/.test(s.current.operation)));
  // ingestion and archive counters are separately tracked
  const last = states[states.length - 1];
  assert.equal(last.ingestion.processed, 2);
  assert.equal(last.archive.captured, 2);
  // chronological activity, newest first, actual completed operations
  const evs = last.recent;
  assert.ok(evs.length >= 4);
  assert.deepEqual(evs.map((e) => e.at).every((t, i, a) => i === 0 || a[i - 1] >= t), true);

  // persistence: the jobs runner stores the JSON snapshot in JobRun.crawlState
  const { startAdminJob } = await import("../src/lib/jobs.ts");
  const payload = { current: { country: "PT", erp: "H1", operation: "testing" }, ingestion: { processed: 1 } };
  const started = await startAdminJob({
    name: "crawl-state test",
    type: "crawl",
    fn: async (job) => {
      job.progressState(payload);
      await new Promise((r) => setTimeout(r, 2500)); // > PROGRESS_WRITE_MS throttle
      return "ok";
    },
  });
  assert.ok(started);
  // read WHILE the job is still running (crawlState is cleared on finish);
  // poll — the write is throttled (PROGRESS_WRITE_MS)
  let row: { crawlState: string | null } | null = null;
  for (let i = 0; i < 20 && !row?.crawlState; i++) {
    await new Promise((r) => setTimeout(r, 150));
    row = await prisma.jobRun.findFirst({ where: { type: "crawl", name: "crawl-state test" } });
  }
  assert.ok(row?.crawlState, "crawlState column persisted while running");
  const parsed = JSON.parse(row!.crawlState!) as typeof payload;
  assert.equal(parsed.current.erp, "H1");
  await new Promise((r) => setTimeout(r, 1200)); // let the job finish + clear
});

test("H2: CrawlLivePanel renders counters + activity feed from persisted state", async () => {
  // react-dom/server has no @types package in this repo — load it untyped
  const { createRequire } = await import("node:module");
  const require_ = createRequire(import.meta.url);
  const { renderToString } = require_("react-dom/server") as { renderToString: (el: unknown) => string };
  const React = (await import("react")).default;
  // tsx compiles JSX with the classic runtime (tsconfig jsx: preserve) — the
  // panel references the bare React identifier, so provide it globally
  (globalThis as unknown as { React: unknown }).React = React;
  const { CrawlLivePanel } = await import("../src/app/admin/CrawlLivePanel.tsx");
  const state: CrawlState = {
    startedAt: new Date().toISOString(),
    elapsedMs: 4200,
    current: { country: "PT", brand: "parkside", query: "PARKSIDE", page: 1, operation: "PT → parkside → archiving product page — ERP 123", erp: "123", title: "PARKSIDE drill", url: "https://www.lidl.pt/p/123", archiveStatus: "captured" },
    discovery: { countriesDone: 1, countriesTotal: 3, brandsDone: 2, pagesFetched: 5, productsFetched: 42 },
    ingestion: { processed: 40, created: 10, updated: 30, newListings: 38, updatedListings: 2, priceChanges: 4, skipped: 2, failures: 0 },
    archive: { attempts: 38, captured: 30, reused: 5, failed: 1, notFound: 2, pending: 0, noUrl: 0, budgetLeft: 1962 },
    truncated: [{ cc: "DE", brand: "parkside", query: "PARKSIDE", numFound: 3500, fetched: 3000 }],
    recent: [
      { at: new Date().toISOString(), cc: "PT", erp: "123", op: "archive", status: "captured", detail: "Snapshot captured" },
      { at: new Date(Date.now() - 1000).toISOString(), cc: "PT", erp: "123", op: "ingest", status: "created", detail: "PARKSIDE drill" },
    ],
  };
  const html = renderToString(
    React.createElement(CrawlLivePanel, { job: { name: "crawl PT", startedAt: new Date() }, crawlState: JSON.stringify(state) }),
  );
  assert.ok(html.includes("Product ingestion"));
  assert.ok(html.includes("Archiving"));
  assert.ok(html.includes("Recent activity"));
  assert.ok(html.includes("ERP 123"));
  assert.ok(html.includes("captured"));
  assert.ok(html.includes("truncated"), "truncation warning rendered");
  assert.ok(html.includes("budget left"));
});

// ---- Test I: existing data preserved ----------------------------------------

test("I: existing products/listings/snapshots/archives intact; history preserved; archive-only actions still work", async () => {
  // pre-existing data
  const now = new Date(Date.now() - 60_000);
  await prisma.product.create({ data: { erpNumber: "OLD1", title: "PARKSIDE old product", brandName: "PARKSIDE" } });
  const oldListing = await prisma.listing.create({
    data: { erpNumber: "OLD1", countryCode: "PT", url: "https://www.lidl.pt/p/old1", currentPrice: 5, currency: "EUR", stockOk: true },
  });
  await prisma.snapshot.create({ data: { listingId: oldListing.id, erpNumber: "OLD1", countryCode: "PT", price: 5, takenAt: now } });
  await prisma.snapshot.create({ data: { listingId: oldListing.id, erpNumber: "OLD1", countryCode: "PT", price: 5.5, takenAt: new Date(now.getTime() - 1000) } });

  resetMocks();
  pages.set("PT|PARKSIDE|0", { numFound: 1, items: [item("OLD1", "PT", { price: 7, url: "/p/old1" })] });
  const summary = await runCrawl({ countries: ["PT"], brands: ["parkside"], source: "test", deps });

  // product not duplicated, history not deleted, listing updated in place
  assert.equal(await prisma.product.count({ where: { erpNumber: "OLD1" } }), 1);
  const snaps = await prisma.snapshot.findMany({ where: { erpNumber: "OLD1" }, orderBy: { takenAt: "desc" } });
  assert.equal(snaps.length, 3, "new snapshot appended, old ones kept");
  assert.equal(snaps[0].price, 7);
  assert.ok(snaps[1].price === 5 && snaps[2].price === 5.5, "historical prices untouched");
  const listing = await prisma.listing.findUnique({ where: { erpNumber_countryCode: { erpNumber: "OLD1", countryCode: "PT" } } });
  assert.equal(listing!.currentPrice, 7);
  assert.equal(listing!.id, oldListing.id, "listing updated, not recreated");
  assert.equal(summary.priceChanges, 1);

  // existing archive-only functionality still works end to end: the explicit
  // per-product cross-country action returns a structured result (network is
  // disabled → capture fails gracefully instead of throwing)
  const r = await archiveProductEverywhere("OLD1");
  assert.equal(r.countries, 1);
  assert.equal(r.captured + r.duplicates, 0);
  assert.equal(r.failed, 1);
  assert.ok(r.errors[0]);

  // BRANDS catalog still drives coverage (unchanged brand configuration)
  assert.ok(BRANDS.length >= 16);
});

// ---- Truncation is reported, never silent -----------------------------------

test("J: hitting the explicit per-brand cap is reported as truncation, not silent completion", async () => {
  resetMocks();
  // 5 results exist, cap allows only 2 → one page, then a documented stop
  pages.set("PT|PARKSIDE|0", {
    numFound: 5,
    items: [item("J1", "PT"), item("J2", "PT")],
  });
  const lines: string[] = [];
  const { states, onState } = stateCollector();

  const summary = await runCrawl({
    countries: ["PT"],
    brands: ["parkside"],
    source: "test",
    maxItemsPerBrand: 2,
    onState,
    onProgress: (l) => lines.push(l),
    deps,
  });

  // only 2 products ingested, but the crawl REPORTS the truncation
  assert.equal(summary.items, 2);
  assert.equal(summary.truncated, 1);
  const last = states[states.length - 1];
  assert.deepEqual(last.truncated, [{ cc: "PT", brand: "parkside", query: "PARKSIDE", numFound: 5, fetched: 2 }]);
  assert.ok(lines.some((l) => l.includes("TRUNCATED")), `progress line reports truncation: ${lines.join(" | ")}`);
  // the CrawlRun notes carry it too
  const run = await prisma.crawlRun.findFirst({ where: { id: summary.runId } });
  assert.ok(run?.notes?.includes("truncated"));
});
