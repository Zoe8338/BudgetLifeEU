import { prisma } from "./db.ts";
import { runAllCrawls } from "./crawl.ts";
import { runRetailerCrawl } from "./retailers/crawler.ts";
import { RETAILERS } from "./retailers/catalog.ts";
import { evaluateTrackings } from "./lidl/crawler.ts";
import { enabledCountries } from "./countries.ts";
import { deliverPendingNotifications } from "./notify.ts";
import { fetchLeaflets, evaluateLeafletOffers } from "./leaflets.ts";
import { fetchManuals } from "./manuals.ts";
import { fetchImages } from "./images.ts";

const TICK_MS = 10 * 60 * 1000;
const CRAWL_HOUR = Number(process.env.CRAWL_HOUR || 5); // local time of each shop
const MIN_GAP_MS = 22 * 3600 * 1000;
const LEAFLET_INTERVAL_MS = Number(process.env.LEAFLET_INTERVAL_MS || 12 * 3600 * 1000);
// Dedicated notification-delivery cadence, fully independent of the crawl tick
// (default 5 min, floored at 30 s). Notifications are delivered even when
// crawls fail or run for hours.
const NOTIFICATION_DELIVERY_INTERVAL_MS = Math.max(30_000, Number(process.env.NOTIFICATION_DELIVERY_INTERVAL_MS || 5 * 60 * 1000));
// One delivery pass shortly after application startup, so pending
// notifications are picked up without waiting for the first interval.
const NOTIF_BOOT_DELAY_MS = 15 * 1000;

const TZ: Record<string, string> = {
  DE: "Europe/Berlin", AT: "Europe/Vienna", FR: "Europe/Paris", IT: "Europe/Rome",
  ES: "Europe/Madrid", PT: "Europe/Lisbon", NL: "Europe/Amsterdam", BE: "Europe/Brussels",
  PL: "Europe/Warsaw", CZ: "Europe/Prague", SK: "Europe/Bratislava", HU: "Europe/Budapest",
  RO: "Europe/Bucharest", BG: "Europe/Sofia", GR: "Europe/Athens", IE: "Europe/Dublin",
  HR: "Europe/Zagreb", SI: "Europe/Ljubljana", FI: "Europe/Helsinki", SE: "Europe/Stockholm",
  DK: "Europe/Copenhagen", LT: "Europe/Vilnius", LV: "Europe/Riga", EE: "Europe/Tallinn",
  CY: "Asia/Nicosia", LU: "Europe/Luxembourg", MT: "Europe/Malta", CH: "Europe/Zurich",
  GB: "Europe/London", MD: "Europe/Chisinau", UA: "Europe/Kyiv",
};

async function safe(name: string, fn: () => Promise<unknown>): Promise<boolean> {
  try {
    const t0 = Date.now();
    const res = await fn();
    console.log(`[scheduler] ${name} ok in ${Date.now() - t0}ms`, res);
    return true;
  } catch (e) {
    console.error(`[scheduler] ${name} failed:`, e);
    return false;
  }
}

function localHour(cc: string): number {
  try {
    return Number(new Intl.DateTimeFormat("en-GB", { timeZone: TZ[cc] ?? "UTC", hour: "2-digit", hour12: false }).format(new Date()));
  } catch {
    return new Date().getUTCHours();
  }
}

const lastCrawl = new Map<string, number>();
const lastLeafletFetch = new Map<string, number>();
let lastLeaflets = 0;
let boot = true;
let busy = false;

// crawl/leaflet state survives restarts (persisted on Country rows) — without
// this, every container restart used to re-trigger a full boot crawl of all
// countries, doubling the translation load and starving the sidecar
async function loadState() {
  try {
    const rows = await prisma.country.findMany({
      select: { code: true, lastCrawledAt: true, lastLeafletAt: true },
    });
    for (const r of rows) {
      if (r.lastCrawledAt) lastCrawl.set(r.code, r.lastCrawledAt.getTime());
      if (r.lastLeafletAt) lastLeafletFetch.set(r.code, r.lastLeafletAt.getTime());
    }
    if (rows.some((r) => r.lastCrawledAt)) console.log(`[scheduler] restored crawl state for ${rows.filter((r) => r.lastCrawledAt).length} countries from the DB`);
  } catch {
    // fresh DB — everything is due, boot pass will populate
  }
}

const markCrawled = async (code: string, when = new Date()) => {
  lastCrawl.set(code, when.getTime());
  await prisma.country.update({ where: { code }, data: { lastCrawledAt: when } }).catch(() => null);
};

const markLeafletFetched = async (code: string, when = new Date()) => {
  lastLeafletFetch.set(code, when.getTime());
  await prisma.country.update({ where: { code }, data: { lastLeafletAt: when } }).catch(() => null);
};

// ---- notification delivery worker ------------------------------------------
// Runs on its own interval with its own lock: the main tick's `busy` lock (long
// crawls, leaflets, manuals, images) never blocks or delays delivery, and
// overlapping delivery passes are skipped rather than queued.
let notifBusy = false;

export async function runNotificationDeliveryPass(): Promise<{ processed: number; sent: number; failed: number } | null> {
  if (notifBusy) {
    console.log("[scheduler] notification delivery pass skipped — previous pass still running");
    return null;
  }
  notifBusy = true;
  const t0 = Date.now();
  try {
    const res = await deliverPendingNotifications();
    console.log(`[scheduler] notification delivery pass: ${res.processed} processed, ${res.sent} sent, ${res.failed} failed in ${Date.now() - t0}ms`);
    return res;
  } catch (e) {
    console.error(`[scheduler] notification delivery pass failed after ${Date.now() - t0}ms:`, e);
    return null;
  } finally {
    notifBusy = false;
  }
}

async function tick() {
  if (busy) return;
  busy = true;
  try {
    const bootPass = boot;
    // daily crawl per country once the shop's local time has reached CRAWL_HOUR.
    // "hour >= CRAWL_HOUR" keeps every country eligible until it has actually been
    // crawled, so a heavy night (13+ countries share CET) drains over successive
    // ticks (max 4 per tick) instead of being skipped after the 05:00-05:09 window.
    const enabled = await enabledCountries();
    const due = enabled.filter(
      (c) =>
        localHour(c.code) >= CRAWL_HOUR &&
        Date.now() - (lastCrawl.get(c.code) ?? 0) > MIN_GAP_MS,
    );
    if (due.length) console.log(`[scheduler] due for daily crawl: ${due.map((c) => c.code).join(",")}`);
    let crawled = 0;
    let offersDirty = false;
    for (const cc of due.slice(0, 4)) {
      const ok = await safe(`daily-crawl-${cc.code}`, () => runAllCrawls({ countries: [cc.code], source: "scheduled-daily" }));
      if (ok) await markCrawled(cc.code);
      crawled += ok ? 1 : 0;
      // new weekly flyers usually appear at the same cadence as the drops —
      // refresh that country's leaflets right after its crawl (max every 12 h)
      if (ok && Date.now() - (lastLeafletFetch.get(cc.code) ?? 0) > LEAFLET_INTERVAL_MS) {
        const lfOk = await safe(`leaflets-${cc.code}`, () => fetchLeaflets({ countries: [cc.code] }));
        if (lfOk) await markLeafletFetched(cc.code);
        offersDirty = true;
      }
    }
    // Notification delivery is NOT tied to crawl success: the dedicated
    // worker below runs on NOTIFICATION_DELIVERY_INTERVAL_MS regardless of
    // whether anything was crawled (or whether crawls are failing).
    if (crawled) {
      await safe("track-eval", () => evaluateTrackings());
      await safe("manuals+descriptions", () => fetchManuals({ maxPerRun: 150 }));
      await safe("image-archive", () => fetchImages({ maxPerRun: 400 }));
    }
    if (offersDirty) {
      await safe("leaflet-offers", () => evaluateLeafletOffers());
    }
    if (boot) {
      // catch-up pass at start so a fresh deployment has everything quickly —
      // but only for countries whose crawl is actually stale, so restarts and
      // update.sh runs don't re-crawl a fresh catalog
      boot = false;
      await loadState();
      const stale = enabled.filter(
        (c) => Date.now() - (lastCrawl.get(c.code) ?? 0) > MIN_GAP_MS,
      );
      if (stale.length) {
        console.log(`[scheduler] boot catch-up crawl: ${stale.map((c) => c.code).join(",")}`);
        const bootOk = await safe("boot-crawl", () => runAllCrawls({ countries: stale.map((c) => c.code), source: "scheduled-boot" }));
        if (bootOk) for (const c of stale) await markCrawled(c.code);
      } else {
        console.log("[scheduler] boot: crawl state is fresh — no catch-up needed");
      }
      await safe("track-eval", () => evaluateTrackings());
      await safe("leaflets", () => fetchLeaflets());
      await safe("leaflet-offers", () => evaluateLeafletOffers());
      await safe("manuals+descriptions", () => fetchManuals({ maxPerRun: 150 }));
      await safe("image-archive", () => fetchImages({ maxPerRun: 400 }));
      lastLeaflets = Date.now();
      for (const c of enabled) {
        if (!lastLeafletFetch.get(c.code)) await markLeafletFetched(c.code);
      }
    }
    // Retailer schedules use their own per-store state. This keeps Action's
    // full 16-market coverage independent from the Lidl country toggles (for
    // example, Lidl Switzerland is disabled by default while Action CH is live).
    const retailerStates = await prisma.retailerCrawlerState.findMany({
      select: { retailerCode: true, countryCode: true, lastCrawledAt: true },
    });
    const retailerStateByKey = new Map(retailerStates.map((s) => [`${s.retailerCode}:${s.countryCode}`, s.lastCrawledAt?.getTime() ?? 0]));
    let retailerCrawled = false;
    for (const retailer of RETAILERS) {
      for (const store of retailer.stores) {
        const last = retailerStateByKey.get(`${retailer.code}:${store.code}`) ?? 0;
        const stale = Date.now() - last > MIN_GAP_MS;
        if (!stale || (!bootPass && localHour(store.code) < CRAWL_HOUR)) continue;
        const ok = await safe(`daily-${retailer.code}-${store.code}`, async () => {
          const result = await runRetailerCrawl({ retailers: [retailer.code], countries: [store.code] });
          return result.stores > 0;
        });
        retailerCrawled ||= ok;
      }
    }
    if (retailerCrawled) {
      await safe("retailer-track-eval", () => evaluateTrackings());
      await safe("retailer-image-archive", () => fetchImages({ maxPerRun: 400 }));
    }
    // fallback leaflet refresh for anything the per-country path missed
    if (Date.now() - lastLeaflets > LEAFLET_INTERVAL_MS) {
      lastLeaflets = Date.now();
      await safe("leaflets-daily", () => fetchLeaflets());
      await safe("leaflet-offers", () => evaluateLeafletOffers());
    }
    // prune translation diagnostics older than 30 days
    if (boot === false && Date.now() - lastLeaflets > LEAFLET_INTERVAL_MS) {
      await safe("tr-event-prune", () => prisma.translationEvent.deleteMany({
        where: { at: { lt: new Date(Date.now() - 30 * 24 * 3600 * 1000) } },
      }));
    }
  } finally {
    busy = false;
  }
}

export function startScheduler() {
  if (process.env.SCHEDULER_DISABLED === "1") return;
  void prisma.$queryRaw`SELECT 1`.catch(() => null);
  setTimeout(() => {
    void tick();
    setInterval(tick, TICK_MS);
  }, 60 * 1000);
  // dedicated notification worker: one pass shortly after startup (so pending
  // notifications left over from before a restart deploy are delivered fast),
  // then its own interval — never gated on the crawl tick or its lock
  setTimeout(() => {
    void runNotificationDeliveryPass();
    setInterval(() => void runNotificationDeliveryPass(), NOTIFICATION_DELIVERY_INTERVAL_MS);
  }, NOTIF_BOOT_DELAY_MS);
  // restore persisted crawl state before the first tick
  void loadState();
}
