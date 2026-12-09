import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { prisma } from "./db.ts";
import { IMAGE_HOST_SUFFIXES, safeFetch } from "./net.ts";
import { COUNTRIES, type CountryConfig } from "./lidl/catalog.ts";
import { enabledCountries } from "./countries.ts";

const USER_AGENT = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/120 Safari/537.36";
const ESI_OVERVIEW = "https://esi.leaflets.schwarz/overview";
const FLYER_API = "https://endpoints.leaflets.schwarz/v4/flyer";
const DELAY_MS = Number(process.env.CRAWL_DELAY_MS || 400);
// Cap per country per fetch; 0 (the default) = archive every leaflet the
// storefront offers — weekly flyers, seasonal specials, all of them.
const MAX_PER_COUNTRY = Number(process.env.LEAFLET_MAX_PER_COUNTRY || 0);
// Evergreen "leaflets" (Lidl Plus perks, seasonal toy catalogues valid for months) are
// skipped: anything valid longer than this is not a weekly flyer.
const MAX_VALIDITY_DAYS = Number(process.env.LEAFLET_MAX_VALIDITY_DAYS || 45);
const MAX_PDF_MB = Number(process.env.LEAFLET_MAX_PDF_MB || 60);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Some countries serve the leaflet widget under more than one locale; try them in order.
const LOCALE_FALLBACKS: Record<string, string[]> = {
  LU: ["de-LU", "fr-LU", "lb-LU"],
  BE: ["fr-BE", "nl-BE"],
};

const cardRe = /<a\s[^>]*class="flyer"[\s\S]*?<\/a>/g;

// Hosts leaflet PDFs and covers are actually served from (Schwarz flyer CDN,
// Lidl shop hosts). Anything else is rejected before the server connects.
const EXTERNAL_PDF_HOSTS = [
  ...IMAGE_HOST_SUFFIXES,
  "leaflets.schwarz",
  "schwarz",
  ...((process.env.EXTRA_PDF_HOSTS || "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean)),
];

function decodeEntities(s: string): string {
  return s
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&nbsp;/g, " ")
    .trim();
}

function attr(card: string, name: string): string | null {
  const m = card.match(new RegExp(`${name}="([^"]*)"`));
  return m ? decodeEntities(m[1]) : null;
}

function clientLocales(cc: CountryConfig): string[] {
  const dash = cc.locale.replace("_", "-");
  const alternates = LOCALE_FALLBACKS[cc.code] ?? [];
  return [dash, ...alternates.filter((a) => a !== dash)];
}

async function fetchText(url: string): Promise<string | null> {
  try {
    const r = await fetch(url, { headers: { "user-agent": USER_AGENT, "x-requested-with": "XMLHttpRequest" } });
    if (!r.ok) return null;
    return await r.text();
  } catch {
    return null;
  }
}

async function discoverCountry(cc: CountryConfig): Promise<
  { flyerId: string; name: string; coverUrl: string | null }[]
> {
  for (const locale of clientLocales(cc)) {
    const html = await fetchText(`${ESI_OVERVIEW}?client_locale=${encodeURIComponent(`lidl/${locale}`)}`);
    if (!html) continue;
    const seen = new Set<string>();
    const cards: { flyerId: string; name: string; coverUrl: string | null }[] = [];
    for (const card of html.match(cardRe) ?? []) {
      const flyerId = attr(card, "data-track-id");
      if (!flyerId || !/^[0-9a-f-]{36}$/i.test(flyerId) || seen.has(flyerId)) continue;
      seen.add(flyerId);
      const name = attr(card, "data-track-name") ?? "";
      const img = card.match(/<img[^>]*class="flyer__image"[^>]*src="([^"]+)"/);
      const coverUrl = img ? img[1] : null;
      // NOTE: several distinct flyers can share one name (e.g. five different
      // "Folheto Especial" seasonal catalogs) — dedupe only by flyer ID so
      // nothing gets dropped; identical PDFs are still deduped at storage.
      cards.push({ flyerId, name, coverUrl });
    }
    if (cards.length) return cards;
  }
  return [];
}

function dataDir(): string {
  return path.resolve(process.env.DATA_DIR || "data");
}

async function storePdf(
  flyerId: string,
  cc: CountryConfig,
  pdfUrl: string,
): Promise<{ stored: boolean; sizeBytes: number | null; sha256: string | null }> {
  try {
    // SSRF-guarded download: leaflet PDF URLs come from the Schwarz flyer API
    // or admin input, so allowlist hosts, block private IPs, revalidate
    // redirects and cap the streamed size.
    const r = await safeFetch(pdfUrl, {
      headers: { "user-agent": USER_AGENT },
      timeoutMs: 90_000,
      maxBytes: MAX_PDF_MB * 1024 * 1024,
      hostSuffixes: EXTERNAL_PDF_HOSTS,
    });
    const buf = r.body;
    if (buf.subarray(0, 5).toString() !== "%PDF-") return { stored: false, sizeBytes: null, sha256: null };
    if (buf.length > MAX_PDF_MB * 1024 * 1024) return { stored: false, sizeBytes: buf.length, sha256: null };
    const sha = createHash("sha256").update(buf).digest("hex");
    const dupe = await prisma.leaflet.findFirst({
      where: { countryCode: cc.code, sha256: sha, flyerId: { not: flyerId } },
      select: { id: true },
    });
    if (dupe) return { stored: false, sizeBytes: buf.length, sha256: sha };
    const dir = path.join(dataDir(), "leaflets", cc.code);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${flyerId}.pdf`), buf);
    return { stored: true, sizeBytes: buf.length, sha256: sha };
  } catch {
    return { stored: false, sizeBytes: null, sha256: null };
  }
}

type FlyerProduct = {
  offerKey?: string;
  productId?: string;
  title?: string;
  brand?: string;
  price?: string | number;
  currencyText?: string;
  currencySymbol?: string;
  image?: string;
  canonicalUrl?: string;
};

type FlyerPage = { number?: number; keyWords?: string; image?: string; zoom?: string; thumbnail?: string };

// Some countries (e.g. PT) attach no structured products to their flyers — the
// only machine-readable offer data is the OCR text of each page (`keyWords`),
// which contains product titles, "Nº<IAN>" article numbers and prices. Extract
// the IANs with the words directly in front of them as offer titles; offers
// whose IAN is not a tracked own-brand product are dropped later, which keeps
// the site's food/off-brand leak filter intact.
const OCR_STOP = new Set(
  ("preços preco euros euro válidos válido promoções promoção artigos artigo salvo erro limitado stock adereços " +
    "fotos sugestão acumuláveis acumulavel reserva direito quantidade produtos produto adquirir poderão disponíveis " +
    "lojas loja face qualidade consumidores consumidor preço capa olhe página conclusões efetuadas base estudo " +
    "realizado ipsos apeme abril saiba mais levar embalagem gramo litro pack unidade unidades grátis disponivel " +
    "preise gültig angebot angebote artikel nur solange vorrat reicht bilder ohne gewähr sonstige" +
    " prices valid offer offers articles while stocks last available stores store photo photos")
    .split(/\s+/)
    .filter(Boolean),
);

export function extractOcrOffers(pages: FlyerPage[]): FlyerProduct[] {
  const out: FlyerProduct[] = [];
  const seen = new Set<string>();
  for (const page of pages ?? []) {
    const text = String(page.keyWords ?? "");
    if (!text) continue;
    const words = text.split(/\s+/);
    for (let i = 0; i < words.length; i++) {
      const m = words[i].match(/^[Nn][ºo]\s*([0-9]{3,9})$/); // Nº / No marker
      if (!m) continue;
      const ian = m[1];
      if (seen.has(ian)) continue;
      // title = up to 6 clean words directly before the Nº marker
      const titleWords: string[] = [];
      for (let j = i - 1; j >= 0 && titleWords.length < 6; j--) {
        const w = words[j];
        if (!/^[A-Za-zÀ-ÿ0-9'&.-]{2,}$/.test(w)) break; // stop at prices (-40€), symbols, sentence gaps
        if (OCR_STOP.has(w.toLowerCase())) break;
        titleWords.unshift(w);
      }
      if (!titleWords.length) continue;
      seen.add(ian);
      out.push({
        offerKey: `ocr-p${page.number ?? 0}-${ian}`,
        productId: ian,
        title: titleWords.join(" "),
        image: page.zoom || page.image || page.thumbnail || undefined,
      });
    }
  }
  return out;
}

async function fetchFlyerProducts(flyerId: string): Promise<FlyerProduct[] | null> {
  const raw = await fetchText(`${FLYER_API}?flyer_identifier=${flyerId}&include=products`);
  if (!raw) return null;
  try {
    const flyer = (JSON.parse(raw).flyer ?? {}) as {
      products?: Record<string, FlyerProduct> | FlyerProduct[];
      pages?: FlyerPage[];
    };
    let products: FlyerProduct[] = [];
    if (flyer.products) {
      products = Array.isArray(flyer.products)
        ? flyer.products
        : Object.entries(flyer.products).map(([key, p]) => ({ ...p, offerKey: key } as FlyerProduct));
    }
    if (!products.length && Array.isArray(flyer.pages)) {
      // no structured products (PT and others) — synthesize offers from page OCR
      products = extractOcrOffers(flyer.pages);
    }
    if (!products.length) return products;
    // OCR offers carry a raw IAN as productId: resolve it to a tracked product's
    // ERP so notifications and the deals page link correctly (unknown IANs =
    // untracked items, typically food — dropped, matching the crawl filter).
    const needsResolve = products.some((p) => p.offerKey?.startsWith("ocr-"));
    if (needsResolve) {
      const catalog = await prisma.product.findMany({ where: { ians: { not: null } }, select: { erpNumber: true, ians: true } });
      const byIan = new Map<string, string>();
      for (const row of catalog) {
        try {
          for (const i of JSON.parse(row.ians || "[]") as string[]) if (!byIan.has(i)) byIan.set(i, row.erpNumber);
        } catch {}
      }
      products = products.filter((p) => !p.offerKey?.startsWith("ocr-") || (p.productId && byIan.has(p.productId)));
      for (const p of products) {
        if (p.offerKey?.startsWith("ocr-") && p.productId) p.productId = byIan.get(p.productId) ?? p.productId;
      }
    }
    return products;
  } catch {
    return null;
  }
}

async function storeOffers(leafletId: number, flyerId: string, host: string, products: FlyerProduct[]): Promise<number> {
  const rows = products
    .filter((p) => typeof p.offerKey === "string" && p.title)
    .map((p) => ({
      offerKey: `${flyerId}:${p.offerKey}`,
      erpNumber: p.productId ? String(p.productId) : null,
      title: String(p.title).slice(0, 300),
      brand: p.brand ? String(p.brand).slice(0, 120) : null,
      price: p.price != null && p.price !== "" ? Number(p.price) : null,
      currency: p.currencyText ?? p.currencySymbol ?? null,
      imageUrl: p.image ?? null,
      url: p.canonicalUrl ? `https://${host}${p.canonicalUrl}` : null,
    }))
    .filter((r) => r.price == null || Number.isFinite(r.price));

  await prisma.$transaction([
    prisma.leafletOffer.deleteMany({ where: { leaflet: { flyerId } } }),
    ...(rows.length ? [prisma.leafletOffer.createMany({ data: rows.map((r) => ({ ...r, leafletId })) })] : []),
  ]);
  return rows.length;
}

// Fire "in the leaflet" notifications for tracked products that appear in a
// current or upcoming leaflet (ParkPrice-style in-store sale alert).
export async function evaluateLeafletOffers(): Promise<number> {
  const upcoming = await prisma.leaflet.findMany({
    where: { OR: [{ validUntil: { gte: new Date() } }, { validUntil: null }], offers: { some: {} } },
  });
  if (!upcoming.length) return 0;
  const trackings = await prisma.tracking.findMany({ include: { product: true } });
  if (!trackings.length) return 0;
  const byErp = new Map<string, typeof trackings>();
  for (const t of trackings) {
    const list = byErp.get(t.erpNumber) ?? [];
    list.push(t);
    byErp.set(t.erpNumber, list);
  }

  let created = 0;
  for (const lf of upcoming) {
    const erps = [...byErp.keys()];
    if (!erps.length) return created;
    const offers = await prisma.leafletOffer.findMany({
      where: { leafletId: lf.id, erpNumber: { in: erps } },
    });
    for (const offer of offers) {
      for (const t of byErp.get(offer.erpNumber ?? "") ?? []) {
        if (t.countryCode && t.countryCode !== lf.countryCode) continue;
        const when = lf.validFrom ? new Date(lf.validFrom).toLocaleDateString() : "now";
        const priceTxt = offer.price != null ? ` at ${offer.price.toFixed(2)} ${offer.currency ?? ""}`.trimEnd() : "";
        const message = `In the leaflet "${lf.name}" (from ${when}) in ${lf.countryCode}: ${offer.title}${priceTxt}`;
        const dupe = await prisma.notification.findFirst({
          where: {
            userId: t.userId,
            erpNumber: offer.erpNumber,
            message,
            createdAt: { gt: new Date(Date.now() - 7 * 86400000) },
          },
          select: { id: true },
        });
        if (dupe) continue;
        await prisma.notification.create({
          data: {
            userId: t.userId,
            erpNumber: offer.erpNumber,
            title: offer.title.slice(0, 200),
            message,
            viaEmail: t.notifyEmail,
            viaWhatsapp: t.notifyWhatsapp,
          },
        });
        created++;
        if (created >= 200) return created;
      }
    }
  }
  return created;
}

export type LeafletSummary = {
  countries: number;
  found: number;
  archived: number;
  errors: number;
};

export async function fetchLeaflets(
  opts: { countries?: string[]; downloadPdf?: boolean; shouldStop?: () => boolean; onProgress?: (line: string) => void } = {},
): Promise<LeafletSummary> {
  const downloadPdf = opts.downloadPdf ?? process.env.ARCHIVE_LEAFLET_PDF !== "0";
  const wanted = opts.countries?.map((c) => c.toUpperCase());
  const countries = (await enabledCountries()).filter((c) => !wanted || wanted.includes(c.code));

  let found = 0;
  let archived = 0;
  let errors = 0;

  for (const cc of countries) {
    if (opts.shouldStop?.()) break;
    const cards = await discoverCountry(cc);
    if (!cards.length) {
      errors++;
      continue;
    }
    const limited = MAX_PER_COUNTRY > 0 ? cards.slice(0, MAX_PER_COUNTRY) : cards;
    for (const card of limited) {
      try {
        const meta = await (async () => {
          const raw = await fetchText(`${FLYER_API}?flyer_identifier=${card.flyerId}`);
          if (!raw) return null;
          try {
            return (JSON.parse(raw).flyer ?? null) as Record<string, unknown> | null;
          } catch {
            return null;
          }
        })();
        await sleep(DELAY_MS);

        const name = String(meta?.name ?? card.name) || card.name;
        const title = meta?.title != null ? String(meta.title) : null;
        // startDate/endDate are the publication window (Lidl publishes next
        // week's flyer days early); offerStartDate/offerEndDate are when the
        // offers actually run — use those so "Next Week" tabs and archives
        // reflect the real sale period, falling back to the publication dates.
        const validFrom = meta?.offerStartDate
          ? new Date(String(meta.offerStartDate))
          : meta?.startDate
            ? new Date(String(meta.startDate))
            : null;
        const validUntil = meta?.offerEndDate
          ? new Date(String(meta.offerEndDate))
          : meta?.endDate
            ? new Date(String(meta.endDate))
            : null;
        const coverUrl = meta?.thumbnailUrl ? String(meta.thumbnailUrl) : card.coverUrl;
        const pdfUrl = meta?.pdfUrl ? String(meta.pdfUrl) : null;
        const viewUrl = meta?.flyerUrlAbsolute ? String(meta.flyerUrlAbsolute) : null;
        // the flyer API returns pages either as a count or as an array of page objects
        const pages = Array.isArray(meta?.pages) ? meta.pages.length : typeof meta?.pages === "number" ? meta.pages : null;

        const spanDays =
          validFrom && validUntil && !isNaN(validFrom.getTime()) && !isNaN(validUntil.getTime())
            ? (validUntil.getTime() - validFrom.getTime()) / 86400000
            : 0;
        if (spanDays > MAX_VALIDITY_DAYS) {
          await sleep(DELAY_MS);
          continue;
        }
        found++;

        const existing = await prisma.leaflet.findUnique({ where: { flyerId: card.flyerId } });
        const needsPdf = downloadPdf && pdfUrl && !existing?.pdfStored;

        const dl = needsPdf && pdfUrl ? await storePdf(card.flyerId, cc, pdfUrl) : { stored: false, sizeBytes: null, sha256: null };
        if (dl.stored) archived++;

        const row = {
          name,
          title,
          validFrom: validFrom && !isNaN(validFrom.getTime()) ? validFrom : null,
          validUntil: validUntil && !isNaN(validUntil.getTime()) ? validUntil : null,
          coverUrl,
          pdfUrl,
          viewUrl,
          pages,
          ...(dl.sizeBytes != null ? { sizeBytes: dl.sizeBytes } : {}),
          ...(dl.sha256 ? { sha256: dl.sha256 } : {}),
          ...(dl.stored ? { pdfStored: true, archivedAt: new Date() } : {}),
        };

        const stored = await prisma.leaflet.upsert({
          where: { flyerId: card.flyerId },
          update: { ...row, fetchedAt: new Date() },
          create: { countryCode: cc.code, flyerId: card.flyerId, ...row },
        });

        const products = await fetchFlyerProducts(card.flyerId);
        if (products && products.length) {
          try {
            await storeOffers(stored.id, card.flyerId, cc.host, products);
          } catch {}
        }
        opts.onProgress?.(`${cc.code}: ${name}${dl.stored ? " — PDF archived" : ""}${products?.length ? `, ${products.length} offers` : ""}`);
        await sleep(DELAY_MS);
      } catch {
        errors++;
      }
    }
    await sleep(DELAY_MS);
  }

  return { countries: countries.length, found, archived, errors };
}
