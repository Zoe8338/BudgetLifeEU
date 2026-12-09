import { createHash } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { gunzipSync } from "node:zlib";
import { safeFetch } from "../net.ts";
import { hostAllowed, IMAGE_HOST_SUFFIXES } from "../net.ts";
import { upsertRetailerItem } from "../lidl/crawler.ts";
import type { LidlItem } from "../lidl/client.ts";
import { KAUFLAND_OWN_BRANDS, LEROY_OWN_BRANDS, RETAILERS, type RetailerCode, type RetailerMarket } from "./catalog.ts";
import type { CountryConfig } from "../lidl/catalog.ts";

const prisma = new PrismaClient();
const CRAWL_DELAY_MS = Math.max(250, Number(process.env.RETAILER_CRAWL_DELAY_MS || 700));
const configuredConcurrency = Number(process.env.RETAILER_CRAWL_CONCURRENCY || 4);
const STORE_CONCURRENCY = Number.isFinite(configuredConcurrency) ? Math.max(1, Math.min(12, Math.floor(configuredConcurrency))) : 4;
const DEFAULT_MAX = Math.max(1, Number(process.env.RETAILER_MAX_ITEMS_PER_STORE || 100));
const MAX_CATEGORY_PAGES = Math.max(10, Number(process.env.RETAILER_MAX_CATEGORY_PAGES || 250));
const MAX_SITEMAP_BYTES = 16 * 1024 * 1024;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const robotsCache = new Map<string, Promise<string>>();

export type RetailerCrawlOptions = {
  retailers?: RetailerCode[];
  countries?: string[];
  maxItemsPerStore?: number;
  shouldStop?: () => boolean;
  onProgress?: (line: string) => void;
};

export type RetailerCrawlResult = {
  stores: number;
  discovered: number;
  processed: number;
  newItems: number;
  priceChanges: number;
  errors: number;
  details: { retailer: string; country: string; discovered: number; processed: number; errors: number }[];
};

type RobotsRule = { allow: boolean; path: string };

function rulesFromRobots(text: string): RobotsRule[] {
  const groups: { agents: string[]; rules: RobotsRule[] }[] = [];
  let agents: string[] = [];
  let rules: RobotsRule[] = [];
  let sawDirective = false;
  const save = () => { if (agents.length) groups.push({ agents, rules }); };
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.split("#")[0].trim();
    if (!line) continue;
    const m = /^([^:]+):\s*(.*)$/.exec(line);
    if (!m) continue;
    const key = m[1].trim().toLowerCase();
    const value = m[2].trim();
    if (key === "user-agent") {
      if (sawDirective) { save(); agents = []; rules = []; sawDirective = false; }
      agents.push(value.toLowerCase());
    } else if ((key === "allow" || key === "disallow") && agents.length && value) {
      rules.push({ allow: key === "allow", path: value });
      sawDirective = true;
    }
  }
  save();
  return groups.filter((g) => g.agents.includes("*")).flatMap((g) => g.rules);
}

function robotsMatch(rule: string, path: string): boolean {
  const anchored = rule.endsWith("$");
  const source = rule.replace(/\$$/, "").split("*").map((part) => part.replace(/[|\\{}()[\]^$+?.]/g, "\\$&")).join(".*");
  try { return new RegExp(`^${source}${anchored ? "$" : ""}`).test(path); } catch { return false; }
}

function allowedByRobots(text: string, url: string): boolean {
  const u = new URL(url);
  const path = `${u.pathname}${u.search}`;
  const matches = rulesFromRobots(text).filter((r) => robotsMatch(r.path, path));
  if (!matches.length) return true;
  matches.sort((a, b) => b.path.replace(/\*|\$$/g, "").length - a.path.replace(/\*|\$$/g, "").length || Number(b.allow) - Number(a.allow));
  return matches[0].allow;
}

async function robotsFor(origin: string, suffixes: string[]): Promise<string> {
  let pending = robotsCache.get(origin);
  if (!pending) {
    pending = (async () => {
      const url = `${origin}/robots.txt`;
      const r = await safeFetch(url, { timeoutMs: 12000, maxBytes: 512_000, hostSuffixes: suffixes,
        headers: { "user-agent": "Mozilla/5.0 (compatible; Basketwise/1.0; +https://example.invalid/bot)" } });
      return r.body.toString("utf8");
    })();
    robotsCache.set(origin, pending);
  }
  try { return await pending; }
  catch { robotsCache.delete(origin); throw new Error(`Could not read published robots.txt for ${origin}`); }
}

async function getText(url: string, suffixes: string[], maxBytes = 3 * 1024 * 1024): Promise<string> {
  const r = await safeFetch(url, { timeoutMs: 25_000, maxBytes, hostSuffixes: suffixes,
    headers: { "user-agent": "Mozilla/5.0 (compatible; Basketwise/1.0)", accept: "text/html,application/xml,text/xml;q=0.9,*/*;q=0.5" } });
  if (!suffixes.some((s) => new URL(r.finalUrl).hostname === s || new URL(r.finalUrl).hostname.endsWith(`.${s}`))) {
    throw new Error("Retailer redirected outside its approved storefront host");
  }
  return r.body.toString("utf8");
}

async function getSitemapText(url: string, suffixes: string[]): Promise<string> {
  const r = await safeFetch(url, { timeoutMs: 25_000, maxBytes: MAX_SITEMAP_BYTES, hostSuffixes: suffixes,
    headers: { "user-agent": "Mozilla/5.0 (compatible; BudgetLife.eu/1.0)", accept: "application/xml,text/xml,*/*;q=0.5" } });
  if (!suffixes.some((s) => new URL(r.finalUrl).hostname === s || new URL(r.finalUrl).hostname.endsWith(`.${s}`))) {
    throw new Error("Retailer redirected outside its approved sitemap host");
  }
  const compressed = /\.gz(?:\?|$)/i.test(url) || /gzip/i.test(r.contentType ?? "");
  const body = compressed ? gunzipSync(r.body, { maxOutputLength: 64 * 1024 * 1024 }) : r.body;
  return body.toString("utf8");
}

function sitemapsFromRobots(text: string, fallback?: string): string[] {
  const listed = [...text.matchAll(/^\s*sitemap:\s*(\S+)/gim)].map((m) => m[1]);
  return [...new Set(listed.length ? listed : fallback ? [fallback] : [])];
}

function xmlLocs(xml: string): string[] {
  return [...xml.matchAll(/<loc>\s*([^<]+)\s*<\/loc>/gi)].map((m) => decodeHtml(m[1].trim()));
}

function isXmlUrl(url: string): boolean { return /\.xml(?:\.gz)?(?:\?|$)/i.test(url); }

async function sitemapUrls(seeds: string[], suffixes: string[], robots: string, limit = 80): Promise<string[]> {
  const queue = [...seeds];
  const seenMaps = new Set<string>();
  const urls = new Set<string>();
  let requests = 0;
  while (queue.length && requests < limit) {
    const sitemap = queue.shift()!;
    if (seenMaps.has(sitemap) || !allowedByRobots(robots, sitemap)) continue;
    seenMaps.add(sitemap);
    requests++;
    const xml = await getSitemapText(sitemap, suffixes);
    for (const loc of xmlLocs(xml)) {
      if (isXmlUrl(loc)) { if (!seenMaps.has(loc) && queue.length < 500) queue.push(loc); }
      else if (loc.startsWith("https://")) urls.add(loc.split("#")[0]);
    }
    if (queue.length) await sleep(CRAWL_DELAY_MS);
  }
  return [...urls];
}

function decodeHtml(value: string): string {
  return value.replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([\da-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)));
}

function cleanText(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = decodeHtml(value.replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim();
  return text || undefined;
}

function attributes(raw: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of raw.matchAll(/([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g)) out[m[1].toLowerCase()] = decodeHtml(m[2] ?? m[3] ?? m[4] ?? "");
  return out;
}

function metaContent(html: string, key: string): string | undefined {
  for (const m of html.matchAll(/<meta\b([^>]+)>/gi)) {
    const a = attributes(m[1]);
    if ((a.property ?? a.name ?? a.itemprop ?? "").toLowerCase() === key.toLowerCase()) return a.content;
  }
}

function structuredProducts(html: string): Record<string, any>[] {
  const output: Record<string, any>[] = [];
  const visit = (value: any) => {
    if (!value || typeof value !== "object") return;
    const type = Array.isArray(value["@type"]) ? value["@type"] : [value["@type"]];
    if (type.some((t: unknown) => String(t).toLowerCase() === "product")) output.push(value);
    if (Array.isArray(value)) value.forEach(visit);
    else for (const child of Object.values(value)) visit(child);
  };
  for (const m of html.matchAll(/<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    try { visit(JSON.parse(decodeHtml(m[1].trim()))); } catch { /* malformed structured data is skipped */ }
  }
  return output;
}

function firstValue(...values: unknown[]): string | undefined {
  for (const v of values) {
    const text = cleanText(v);
    if (text) return text;
  }
}

function money(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value !== "string") return undefined;
  const s = value.replace(/\s/g, "").replace(/[€£$]/g, "");
  const normalized = s.includes(",") ? s.replace(/\./g, "").replace(",", ".") : s;
  const n = Number(normalized.replace(/[^\d.-]/g, ""));
  return Number.isFinite(n) ? n : undefined;
}

function productId(product: Record<string, any>, url: string): string {
  const raw = firstValue(product.sku, product.mpn, product.productID, product.gtin13, product.gtin);
  if (raw && /^[A-Z0-9._-]{2,64}$/i.test(raw)) return raw;
  const pathId = /(?:\/p\/(\d+)|-(\d+)\.html(?:$|\?))/.exec(new URL(url).pathname);
  if (pathId) return pathId[1] ?? pathId[2];
  return createHash("sha256").update(url).digest("hex").slice(0, 20);
}

function parseProduct(html: string, url: string, store: CountryConfig, prefix: string, ownBrands?: readonly string[]): LidlItem | null {
  const productSchemas = structuredProducts(html);
  const schema = productSchemas[0] ?? {};
  const offers = Array.isArray(schema.offers) ? schema.offers[0] ?? {} : schema.offers ?? {};
  const title = firstValue(schema.name, metaContent(html, "og:title"), metaContent(html, "twitter:title"), /<h1\b[^>]*>([\s\S]*?)<\/h1>/i.exec(html)?.[1]);
  if (!title || title.length < 2) return null;
  const price = money(offers.price ?? offers.lowPrice ?? metaContent(html, "product:price:amount") ?? metaContent(html, "price"));
  const currency = firstValue(offers.priceCurrency, metaContent(html, "product:price:currency")) ?? store.currency;
  const brandValue = typeof schema.brand === "string" ? schema.brand : schema.brand?.name;
  const namedBrand = firstValue(brandValue);
  const matchedOwnBrand = ownBrands?.find((name) => new RegExp(`\\b${name}\\b`, "i").test(`${namedBrand ?? ""} ${title}`));
  const brandName = ownBrands ? matchedOwnBrand : namedBrand;
  const imageField = Array.isArray(schema.image) ? schema.image : schema.image ? [schema.image] : [];
  const imageCandidates: unknown[] = imageField.flatMap((image: any) => typeof image === "string"
    ? [image]
    : [image?.url, image?.contentUrl, image?.thumbnailUrl]);
  imageCandidates.push(metaContent(html, "og:image"), metaContent(html, "og:image:url"), metaContent(html, "twitter:image"), metaContent(html, "twitter:image:src"));
  for (const match of html.matchAll(/<(?:img|source)\b([^>]+)>/gi)) {
    const attrs = attributes(match[1]);
    if (attrs.itemprop?.toLowerCase() === "image") imageCandidates.push(attrs.content);
    imageCandidates.push(attrs.src, attrs["data-src"], attrs["data-original"], attrs["data-lazy-src"]);
    const srcset = attrs.srcset ?? attrs["data-srcset"];
    if (srcset) imageCandidates.push(srcset.split(",")[0].trim().split(/\s+/)[0]);
  }
  const images = [...new Set(imageCandidates.flatMap((raw) => {
    if (typeof raw !== "string") return [];
    try {
      const image = new URL(decodeHtml(raw.trim()), url);
      return image.protocol === "https:" && hostAllowed(image.hostname, IMAGE_HOST_SUFFIXES) ? [image.toString()] : [];
    } catch { return []; }
  }))].slice(0, 4);
  const productPath = (() => {
    const path = new URL(url).pathname;
    if (prefix === "ACT") return /\/p\/\d+\//.test(path);
    if (prefix === "CON") return /\/produto\/[^/?#]+-\d+\.html$/i.test(path);
    if (prefix === "KAU") return /\/product\//i.test(path) || /kloffer-articleid=/i.test(url);
    return /\d{5,}/.test(path);
  })();
  const productMeta = metaContent(html, "og:type")?.toLowerCase() === "product";
  const hasProductEvidence = productSchemas.length > 0 || (productPath && price != null && images.length > 0) || (productMeta && price != null);
  if (!hasProductEvidence) return null;
  const availability = String(offers.availability ?? "");
  const properties = Array.isArray(schema.additionalProperty) ? schema.additionalProperty : [];
  const specs = properties.flatMap((p: any) => {
    const name = cleanText(p.name); const value = firstValue(p.value, p.valueReference?.name);
    return name && value ? [{ k: name.slice(0, 120), v: value.slice(0, 240) }] : [];
  }).slice(0, 20);
  const oldPrice = money(metaContent(html, "product:original_price:amount") ?? offers.priceSpecification?.referencePrice?.price);
  const description = firstValue(schema.description, metaContent(html, "og:description"));
  return {
    erpNumber: `${prefix}-${productId(schema, url)}`,
    title: title.slice(0, 500), brandName, brandSlug: brandName?.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, ""),
    category: firstValue(schema.category, metaContent(html, "article:section")), description, specs,
    imageUrl: images[0], images: images.length ? images : undefined,
    url, currency, price, oldPrice: oldPrice != null && price != null && oldPrice > price ? oldPrice : undefined,
    online: !/outofstock|discontinued/i.test(availability), stockOk: !/outofstock|discontinued/i.test(availability),
    stockText: availability || undefined, promo: oldPrice != null && price != null && oldPrice > price ? "Sale price" : undefined,
  };
}

function links(html: string, pageUrl: string): { text: string; url: string }[] {
  const out: { text: string; url: string }[] = [];
  for (const m of html.matchAll(/<a\b([^>]*?)href\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))([^>]*)>([\s\S]*?)<\/a>/gi)) {
    const href = decodeHtml(m[2] ?? m[3] ?? m[4] ?? "");
    try {
      const url = new URL(href, pageUrl);
      if (url.protocol === "https:") out.push({ text: cleanText(m[6]) ?? "", url: url.toString() });
    } catch { /* skip malformed anchors */ }
  }
  return out;
}

function actionProducts(urls: string[], locale: string): string[] {
  const prefix = `/${locale}/p/`;
  return urls.filter((u) => { const url = new URL(u); return url.hostname === "www.action.com" && url.pathname.startsWith(prefix) && /\/p\/\d+\//.test(url.pathname) && !url.search; });
}

async function categoryProductUrls(opts: { roots: string[]; basePrefix: string; suffixes: string[]; robots: string; productTest: (url: string) => boolean; }): Promise<string[]> {
  const queue = [...opts.roots];
  const seenPages = new Set<string>();
  const products = new Set<string>();
  while (queue.length && seenPages.size < MAX_CATEGORY_PAGES) {
    const page = queue.shift()!;
    if (seenPages.has(page) || !allowedByRobots(opts.robots, page)) continue;
    seenPages.add(page);
    let html = "";
    try { html = await getText(page, opts.suffixes); } catch { continue; }
    for (const link of links(html, page)) {
      const url = new URL(link.url);
      if (!opts.suffixes.some((s) => url.hostname === s || url.hostname.endsWith(`.${s}`))) continue;
      if (opts.productTest(url.toString())) products.add(url.toString());
      else if (!url.search && !url.hash && url.pathname.startsWith(opts.basePrefix) && !/ver-todos|pesquisa|search/i.test(url.pathname) && queue.length + seenPages.size < MAX_CATEGORY_PAGES) queue.push(url.toString());
    }
    await sleep(CRAWL_DELAY_MS);
  }
  return [...products];
}

async function discoverAction(store: CountryConfig, robots: string): Promise<string[]> {
  const suffixes = ["action.com"];
  const seeds = sitemapsFromRobots(robots, `https://www.action.com/${store.locale}/language-sitemap.xml`);
  const urls = await sitemapUrls(seeds, suffixes, robots);
  return [...new Set(actionProducts(urls, store.locale))];
}

async function discoverContinente(store: CountryConfig, robots: string): Promise<string[]> {
  const suffixes = ["continente.pt"];
  const root = "https://www.continente.pt/casa-e-jardim/";
  const productTest = (url: string) => new URL(url).hostname === "www.continente.pt" && /\/produto\/[^/?#]+-\d+\.html$/i.test(new URL(url).pathname);
  return categoryProductUrls({ roots: [root], basePrefix: "/casa-e-jardim/", suffixes, robots, productTest });
}

async function discoverLeroy(store: CountryConfig, robots: string): Promise<string[]> {
  const market = store as RetailerMarket;
  const root = market.siteUrl ?? `https://${store.host}/`;
  const suffixes = [store.host.replace(/^www\./, "")];
  let html = "";
  try { html = await getText(root, suffixes); } catch { /* sitemap can still provide eligible product URLs */ }
  const discovered = new Set<string>();
  const categoryRoots: string[] = [];
  const anchors = links(html, root);
  for (const brand of LEROY_OWN_BRANDS) {
    const slug = brand.toLowerCase();
    const link = anchors.find((a) => a.text.toLowerCase().includes(slug) || new URL(a.url).pathname.toLowerCase().includes(slug));
    if (link && !categoryRoots.includes(link.url)) categoryRoots.push(link.url);
  }
  const prefix = market.productPrefix ?? "/";
  const productTest = (url: string) => {
    const u = new URL(url);
    return suffixes.some((s) => u.hostname === s || u.hostname.endsWith(`.${s}`)) &&
      !/\/marcas\/|\/marques\/|\/brands?\//i.test(u.pathname) && /\.(?:html?|aspx)$/i.test(u.pathname) &&
      (u.pathname.toLowerCase().startsWith(prefix.toLowerCase()) || /\d{5,}/.test(u.pathname));
  };
  const fromCategories = await categoryProductUrls({ roots: categoryRoots, basePrefix: prefix, suffixes, robots, productTest });
  fromCategories.forEach((url) => discovered.add(url));
  if (!discovered.size) {
    const sitemap = RETAILERS.find((r) => r.code === "leroy-merlin")?.sitemap;
    const seeds = sitemapsFromRobots(robots, typeof sitemap === "function" ? sitemap(store) : sitemap);
    const all = await sitemapUrls(seeds, suffixes, robots);
    all.filter(productTest).forEach((url) => discovered.add(url));
  }
  return [...discovered];
}

async function discoverKaufland(store: CountryConfig, robots: string): Promise<string[]> {
  const market = store as RetailerMarket;
  const suffixes = [store.host.replace(/^.*?kaufland\./, "kaufland.")];
  const roots = market.brandRoots?.length ? market.brandRoots : [`https://${store.host}/`];
  const productTest = (url: string) => {
    const u = new URL(url);
    return suffixes.some((s) => u.hostname === s || u.hostname.endsWith(`.${s}`)) &&
      (/\/product\//i.test(u.pathname) || /kloffer-articleid=/i.test(u.search));
  };
  const discovered = new Set<string>();
  for (const root of roots) {
    if (!allowedByRobots(robots, root)) continue;
    try {
      const html = await getText(root, suffixes);
      for (const link of links(html, root)) if (productTest(link.url)) discovered.add(link.url);
      const found = await categoryProductUrls({ roots: [root], basePrefix: new URL(root).pathname, suffixes, robots, productTest });
      found.forEach((url) => discovered.add(url));
    } catch { /* another local brand page may still work */ }
  }
  if (!discovered.size) {
    const seed = `https://${store.host}/.sitemap.xml`;
    const all = await sitemapUrls(sitemapsFromRobots(robots, seed), suffixes, robots);
    all.filter(productTest).forEach((url) => discovered.add(url));
  }
  return [...discovered];
}

async function discoverContinenteViaSitemap(robots: string): Promise<string[]> {
  const suffixes = ["continente.pt"];
  const seeds = sitemapsFromRobots(robots, "https://www.continente.pt/sitemap_index.xml");
  return (await sitemapUrls(seeds, suffixes, robots)).filter((url) => /\/produto\/[^/?#]+-\d+\.html$/i.test(new URL(url).pathname));
}

async function saveState(id: string, retailerCode: string, countryCode: string, cursor: number, lastError: string | null = null) {
  await prisma.retailerCrawlerState.upsert({
    where: { id },
    update: { retailerCode, countryCode, cursor, lastCrawledAt: new Date(), lastError },
    create: { id, retailerCode, countryCode, cursor, lastCrawledAt: new Date(), lastError },
  });
}

export async function runRetailerCrawl(opts: RetailerCrawlOptions = {}): Promise<RetailerCrawlResult> {
  const wanted = opts.retailers?.length ? new Set(opts.retailers) : new Set< RetailerCode >(["action", "continente", "leroy-merlin", "kaufland"]);
  const countrySet = opts.countries?.length ? new Set(opts.countries.map((c) => c.toUpperCase())) : null;
  const stores = RETAILERS.flatMap((r) => wanted.has(r.code) ? r.stores.filter((s) => !countrySet || countrySet.has(s.code)).map((store) => ({ retailer: r, store })) : []);
  if (stores.some(({ retailer }) => retailer.code === "kaufland")) {
    // Hide the three known category/brand landing pages that older crawler
    // versions accidentally saved as products. Soft-removal keeps recovery
    // possible while preventing these pages from polluting the catalog.
    const legacyNonProducts = await prisma.product.findMany({
      where: {
        erpNumber: { startsWith: "KAU-" },
        OR: [
          { title: { contains: "Discover your new Powertools" } },
          { title: { contains: "Your home, your style" } },
        ],
        listings: { some: { retailerCode: "kaufland" } },
      },
      select: { erpNumber: true },
    });
    if (legacyNonProducts.length) {
      await prisma.product.updateMany({ where: { erpNumber: { in: legacyNonProducts.map((p) => p.erpNumber) } }, data: { removed: true } });
      opts.onProgress?.(`Kaufland · hid ${legacyNonProducts.length} old brand landing page${legacyNonProducts.length === 1 ? "" : "s"} saved as products`);
    }
  }
  for (const { store } of stores) {
    const existing = await prisma.country.findUnique({ where: { code: store.code }, select: { code: true } });
    if (!existing) await prisma.country.create({ data: {
      code: store.code, name: store.name, host: store.host, locale: store.locale,
      assortment: store.assortment, currency: store.currency, enabled: false,
    } });
  }
  const maxItems = Math.max(1, Math.min(5000, opts.maxItemsPerStore ?? DEFAULT_MAX));
  const output: RetailerCrawlResult = { stores: 0, discovered: 0, processed: 0, newItems: 0, priceChanges: 0, errors: 0, details: [] };
  const crawlStore = async ({ retailer, store }: typeof stores[number]) => {
    if (opts.shouldStop?.()) return;
    const host = (store as RetailerMarket).siteUrl ? new URL((store as RetailerMarket).siteUrl!).hostname : store.host;
    const marketSuffix = retailer.code === "action" ? "action.com" : retailer.code === "continente" ? "continente.pt" :
      store.host.replace(/^.*?((?:leroymerlin|kaufland)\..+)$/, "$1");
    const suffixes = [marketSuffix];
    const origin = `https://${host}`;
    const stateId = `${retailer.code}:${store.code}`;
    const prior = await prisma.retailerCrawlerState.findUnique({ where: { id: stateId } });
    let storeError: string | null = null;
    let storeErrors = 0;
    let seenCount = 0;
    let done = 0;
    let newItems = 0;
    let priceChanges = 0;
    let urls: string[] = [];
    try {
      const robots = await robotsFor(origin, suffixes);
      if (retailer.code === "action") urls = await discoverAction(store, robots);
      else if (retailer.code === "continente") {
        urls = await discoverContinente(store, robots);
        if (!urls.length) urls = await discoverContinenteViaSitemap(robots);
      } else if (retailer.code === "leroy-merlin") urls = await discoverLeroy(store, robots);
      else urls = await discoverKaufland(store, robots);
      urls = [...new Set(urls)].filter((url) => allowedByRobots(robots, url));
      output.discovered += urls.length;
      const cursor = urls.length ? (prior?.cursor ?? 0) % urls.length : 0;
      const batch = Array.from({ length: Math.min(maxItems, urls.length) }, (_, i) => (cursor + i) % urls.length);
      for (let i = 0; i < batch.length; i++) {
        if (opts.shouldStop?.()) break;
        const index = batch[i]; const url = urls[index]; seenCount++;
        try {
          const html = await getText(url, suffixes);
          const prefix = retailer.code === "action" ? "ACT" : retailer.code === "continente" ? "CON" : retailer.code === "leroy-merlin" ? "LM" : "KAU";
          const brands = retailer.code === "leroy-merlin" ? LEROY_OWN_BRANDS : retailer.code === "kaufland" ? KAUFLAND_OWN_BRANDS : undefined;
          const item = parseProduct(html, url, store, prefix, brands);
          const acceptedBrand = !["kaufland", "leroy-merlin"].includes(retailer.code) || brands?.some((brand) =>
            `${item?.brandName ?? ""} ${item?.title ?? ""}`.toLowerCase().includes(brand.toLowerCase()));
          if (item && acceptedBrand) {
            const result = await upsertRetailerItem(item, store, retailer.code);
            done++;
            if (result.isNew) newItems++;
            if (result.priceChanged) priceChanges++;
            opts.onProgress?.(`${retailer.name} ${store.code} · ${item.erpNumber} · ${item.title.slice(0, 70)}`);
          }
        } catch (error) {
          output.errors++;
          storeErrors++;
          storeError = error instanceof Error ? error.message.slice(0, 240) : String(error).slice(0, 240);
          opts.onProgress?.(`${retailer.name} ${store.code} · skipped ${url} · ${storeError}`);
        }
        const nextCursor = urls.length ? (index + 1) % urls.length : 0;
        await saveState(stateId, retailer.code, store.code, nextCursor, storeError);
        if (i + 1 < batch.length) await sleep(CRAWL_DELAY_MS);
      }
      const lastIndex = batch.at(-1);
      const nextCursor = lastIndex == null || !urls.length
        ? prior?.cursor ?? 0
        : (lastIndex + 1) % urls.length;
      await saveState(stateId, retailer.code, store.code, nextCursor, storeError);
    } catch (error) {
      output.errors++;
      storeErrors++;
      storeError = error instanceof Error ? error.message.slice(0, 240) : String(error).slice(0, 240);
      await saveState(stateId, retailer.code, store.code, prior?.cursor ?? 0, storeError).catch(() => null);
      opts.onProgress?.(`${retailer.name} ${store.code} · crawl error · ${storeError}`);
    }
    output.stores++;
    output.processed += done;
    output.newItems += newItems;
    output.priceChanges += priceChanges;
    output.details.push({ retailer: retailer.name, country: store.code, discovered: urls.length, processed: done, errors: storeErrors });
    opts.onProgress?.(`${retailer.name} ${store.code} complete · ${done}/${seenCount} pages processed · ${urls.length} product pages found`);
  };
  // Each market has independent discovery/cursor state. A small worker pool
  // lets separate storefronts progress at once while preserving per-store
  // pacing and bounded outbound load.
  let nextStore = 0;
  const workerCount = Math.min(STORE_CONCURRENCY, stores.length);
  await Promise.all(Array.from({ length: workerCount }, async () => {
    while (!opts.shouldStop?.()) {
      const index = nextStore++;
      if (index >= stores.length) return;
      await crawlStore(stores[index]);
    }
  }));
  return output;
}
