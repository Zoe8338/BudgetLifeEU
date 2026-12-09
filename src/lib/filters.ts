import type { Prisma } from "@prisma/client";
import { prisma } from "./db.ts";
import { COUNTRIES, BASE_SUB_LINES } from "./lidl/catalog.ts";
import { RETAILERS, type RetailerCode } from "./retailers/catalog.ts";
import { brandScope, categoryScope } from "./taxonomy.ts";
import { parsePriceOp } from "./search.ts";
import { parseQuery } from "./searchQuery.ts";
import { relevanceScore, type ScoreableProduct } from "./searchRanking.ts";
import { translateQueryForSearch } from "./searchTranslate.ts";
import type { ParsedQuery } from "./searchQuery.ts";

// Single reusable filtering service for the catalogue, category/brand pages
// and search results. All filtering, counting and pagination happen in the
// database; within one filter group selections are OR, between groups AND.
//
// Country + price + availability + offer are evaluated against the SAME
// Listing record (Prisma `listings: { some: ... }`), so selecting Portugal
// with a max price of €100 can never match via a cheaper German listing.

export type Availability = "listed" | "online" | "instock" | "unavailable" | "unknown";
export type CountryMode = "any" | "all";
export type SortKey = "relevance" | "newest" | "updated" | "price-asc" | "price-desc" | "discount" | "name-asc" | "name-desc" | "tracked";

export type AttributeFilter = {
  attributeId: number;
  min?: number;
  max?: number;
  equals?: boolean;
  values?: string[];
};

export type ProductFilters = {
  q?: string;
  code?: string;
  identifier?: string;
  brandSlugs: string[];
  categorySlugs: string[];
  countries: string[];
  retailers: RetailerCode[];
  countryMode: CountryMode;
  minPrice?: number;
  maxPrice?: number;
  offer?: "yes" | "no";
  availability: Availability;
  attributes: AttributeFilter[];
  sort: SortKey;
  page: number;
  pageSize: number | "all";
  // filled in by resolveFilterSlugs()
  brandIdsResolved?: number[];
  categoryIdsResolved?: number[];
  // parent slugs of selected virtual base sub-lines (e.g. parkside-green):
  // added to the brandSlug fallback so unlinked products still match, while
  // brandIdsResolved deliberately stays unexpanded for them
  brandBaseSlugs?: string[];
  // visitor's website language — enables cross-language query translation
  // when the original-language search finds nothing
  uiLang?: string;
};

export const DEFAULT_PAGE_SIZE = 24;
export const PAGE_SIZES = [24, 50, 100, 200] as const;
// Upper bound for the aggregated sort-key pass used by price/discount sorting.
export const PRICE_SORT_SCAN_CAP = 20_000;
export const MAX_PAGE_SIZE = 200;

const COUNTRY_CODES = new Set([...COUNTRIES.map((c) => c.code), ...RETAILERS.flatMap((r) => r.stores.map((s) => s.code))]);

export const AVAILABILITY_LABELS: Record<Availability, string> = {
  listed: "Listed in the catalogue",
  online: "Available online",
  instock: "Confirmed in stock",
  unavailable: "Unavailable",
  unknown: "Unknown availability",
};

export function isAvailability(v: string | undefined | null): v is Availability {
  return !!v && ["listed", "online", "instock", "unavailable", "unknown"].includes(v);
}

export function isSortKey(v: string | undefined | null): v is SortKey {
  return !!v && ["relevance", "newest", "updated", "price-asc", "price-desc", "discount", "name-asc", "name-desc", "tracked"].includes(v);
}

export function parseNum(v: string | undefined, min = -Infinity, max = Infinity): number | undefined {
  if (v == null || v === "") return undefined;
  const n = Number(v);
  if (!Number.isFinite(n) || n < min || n > max) return undefined;
  return n;
}

export type RawParams = Record<string, string | string[] | undefined>;

function rawOne(sp: RawParams, key: string): string | undefined {
  const v = sp[key];
  return (Array.isArray(v) ? v[0] : v) || undefined;
}

function rawMany(sp: RawParams, key: string): string[] {
  const v = sp[key];
  if (!v) return [];
  return (Array.isArray(v) ? v : [v]).flatMap((x) => x.split(",")).map((s) => s.trim()).filter(Boolean);
}

// Syntactic parse from URL params. Invalid values (bad country codes, out-of
// range numbers, malformed attribute ops) are dropped, never trusted.
export function parseFilters(sp: RawParams): ProductFilters {
  const q = rawOne(sp, "q")?.trim().slice(0, 120) || undefined;
  const code = rawOne(sp, "code")?.trim().slice(0, 20) || undefined;
  const identifier = rawOne(sp, "id")?.trim().slice(0, 20) || undefined;
  const countries = [...new Set(rawMany(sp, "country").map((c) => c.toUpperCase()).filter((c) => COUNTRY_CODES.has(c)))].slice(0, 35);
  const retailerCodes = new Set(RETAILERS.map((r) => r.code));
  const retailers = [...new Set(rawMany(sp, "retailer").filter((r): r is RetailerCode => retailerCodes.has(r as RetailerCode)))];
  const countryMode: CountryMode = rawOne(sp, "match") === "all" ? "all" : "any";

  let minPrice = parseNum(rawOne(sp, "minPrice"), 0, 10_000_000);
  let maxPrice = parseNum(rawOne(sp, "maxPrice"), 0, 10_000_000);
  const legacyPrice = parsePriceOp(rawOne(sp, "price"));
  if (minPrice == null && maxPrice == null && legacyPrice) {
    minPrice = legacyPrice.min;
    maxPrice = legacyPrice.max;
  }
  if (minPrice != null && maxPrice != null && minPrice > maxPrice) [minPrice, maxPrice] = [maxPrice, minPrice];

  const offerRaw = rawOne(sp, "offer");
  const offer = offerRaw === "yes" || offerRaw === "no" ? offerRaw : undefined;
  const availability: Availability = isAvailability(rawOne(sp, "availability")) ? (rawOne(sp, "availability") as Availability) : "listed";
  const sort: SortKey = isSortKey(rawOne(sp, "sort")) ? (rawOne(sp, "sort") as SortKey) : legacySort(rawOne(sp, "sortcol"), rawOne(sp, "sortdir"));
  const page = Math.max(1, Math.floor(parseNum(rawOne(sp, "page"), 1, 100_000) ?? 1));
  const psRaw = rawOne(sp, "ps") ?? String(DEFAULT_PAGE_SIZE);
  const pageSize: number | "all" = psRaw === "all" ? "all" : (parseNum(psRaw, 10, MAX_PAGE_SIZE) ?? DEFAULT_PAGE_SIZE);

  // Technical attribute filters arrive as per-attribute inputs:
  //   amin-<id> / amax-<id>  numeric range
  //   aval-<id>              "yes" | "no" | comma-separated text values
  const attributes: AttributeFilter[] = [];
  const attrIds = new Set<number>();
  for (const key of Object.keys(sp)) {
    const m = key.match(/^a(?:min|max|val)-(\d+)$/);
    if (m) attrIds.add(Number(m[1]));
  }
  for (const attributeId of [...attrIds].slice(0, 12)) {
    const min = parseNum(rawOne(sp, `amin-${attributeId}`), -1e12, 1e12);
    const max = parseNum(rawOne(sp, `amax-${attributeId}`), -1e12, 1e12);
    const val = rawOne(sp, `aval-${attributeId}`)?.trim();
    if (min != null || max != null) {
      attributes.push({ attributeId, min, max });
    } else if (val === "yes" || val === "no") {
      attributes.push({ attributeId, equals: val === "yes" });
    } else if (val) {
      const values = val.split(",").map((s) => s.trim().slice(0, 80)).filter(Boolean).slice(0, 20);
      if (values.length) attributes.push({ attributeId, values });
    }
  }

  return {
    q,
    code,
    identifier,
    brandSlugs: rawMany(sp, "brand").map((s) => s.toLowerCase().slice(0, 80)).filter((s) => /^[a-z0-9-]+$/.test(s)).slice(0, 12),
    categorySlugs: rawMany(sp, "category").map((s) => s.toLowerCase().slice(0, 80)).filter((s) => /^[a-z0-9-]+$/.test(s)).slice(0, 12),
    countries,
    retailers,
    countryMode,
    minPrice,
    maxPrice,
    offer,
    availability,
    attributes,
    sort,
    page,
    pageSize,
  };
}

function legacySort(col: string | undefined, dir: string | undefined): SortKey {
  const asc = dir === "asc";
  if (col === "name") return asc ? "name-asc" : "name-desc";
  if (col === "price") return asc ? "price-asc" : "price-desc";
  return "relevance";
}

// Resolve brand/category slugs into canonical ids, expanding each selected
// parent to include its descendants — except virtual base sub-lines
// (BASE_SUB_LINES), which resolve to the parent brand only, so "Parkside
// (Green)" returns plain Parkside products without Parkside Performance.
// Unknown slugs are ignored.
export async function resolveFilterSlugs(f: ProductFilters): Promise<ProductFilters> {
  const brandIds: number[] = [];
  const categoryIds: number[] = [];
  const brandBaseSlugs: string[] = [];
  if (f.brandSlugs.length) {
    const rows = await prisma.brand.findMany({ where: { slug: { in: f.brandSlugs } }, select: { id: true, slug: true } });
    if (rows.length) brandIds.push(...(await brandScope(rows.map((r) => r.id))));
    const found = new Set(rows.map((r) => r.slug));
    for (const slug of f.brandSlugs) {
      if (found.has(slug)) continue;
      const base = BASE_SUB_LINES.find((b) => b.slug === slug);
      if (!base) continue;
      const parent = rows.find((r) => r.slug === base.family) ??
        (await prisma.brand.findUnique({ where: { slug: base.family }, select: { id: true, slug: true } }));
      if (parent) {
        brandIds.push(parent.id);
        brandBaseSlugs.push(parent.slug);
      }
    }
  }
  if (f.categorySlugs.length) {
    const rows = await prisma.category.findMany({ where: { slug: { in: f.categorySlugs }, isActive: true }, select: { id: true } });
    if (rows.length) categoryIds.push(...(await categoryScope(rows.map((r) => r.id))));
  }
  return { ...f, brandIdsResolved: [...new Set(brandIds)], categoryIdsResolved: categoryIds, brandBaseSlugs };
}

// ---------- where builders ----------

// Original source-language fields only: stored English columns are legacy
// overrides, not catalogue data — search must find what Lidl actually published.
const SEARCH_FIELDS = ["title", "brandName", "description", "specs", "category"] as const;

// Text matcher: AND across parsed query terms — every term must match the
// product, each through OR over its variants (synonyms, plurals, corrections,
// voltage forms) across the searchable fields. Identifiers (ERP/IAN) remain
// top-level OR branches so "432809" or an IAN keeps working alongside text.
function searchCondition(f: ProductFilters, parsed: ParsedQuery): Prisma.ProductWhereInput | undefined {
  const or: Prisma.ProductWhereInput[] = [];
  if (f.identifier) {
    // exact identifiers outrank text: ERP number or a listed IAN/EAN
    or.push({ erpNumber: f.identifier });
    or.push({ ians: { contains: `"${f.identifier.replace(/"/g, "")}"` } });
  }
  if (f.code) or.push({ erpNumber: { contains: f.code } });
  if (parsed.terms.length) {
    or.push({
      AND: parsed.terms.map((term) => ({
        OR: term.variants.flatMap(
          (v): Prisma.ProductWhereInput[] => [
            ...SEARCH_FIELDS.map((field) => ({ [field]: { contains: v } })),
            // structured attributes: spec/feature names and text values
            {
              attributes: {
                some: {
                  OR: [{ attribute: { name: { contains: v } } }, { valueText: { contains: v } }],
                },
              },
            },
            ...(term.kind === "brand" ? [{ brandSlug: { contains: v } }] : []),
          ],
        ),
      })),
    });
  }
  return or.length ? { OR: or } : undefined;
}

function availabilityCondition(a: Availability): Prisma.ListingWhereInput {
  switch (a) {
    case "online":
      return { online: true };
    case "instock":
      return { stockOk: true };
    case "unavailable":
      return { OR: [{ online: false }, { stockOk: false }] };
    case "unknown":
      return { online: null };
    case "listed":
    default:
      return {};
  }
}

function offerCondition(offer: "yes" | "no" | undefined): Prisma.ListingWhereInput {
  if (offer === "yes") return { OR: [{ promo: { not: null } }, { oldPriceEur: { not: null } }] };
  if (offer === "no") return { AND: [{ promo: null }, { oldPriceEur: null }] };
  return {};
}

// The Listing conditions that qualify a listing for the active country, price,
// offer and availability filters — always evaluated on one and the same row.
export function qualifyingListingWhere(f: ProductFilters, opts?: { excludePrice?: boolean; excludeAvailability?: boolean; excludeRetailer?: boolean }): Prisma.ListingWhereInput {
  const w: Prisma.ListingWhereInput = {};
  if (f.countries.length === 1) w.countryCode = f.countries[0];
  else if (f.countries.length > 1) w.countryCode = { in: f.countries };
  if (!opts?.excludeRetailer && f.retailers.length === 1) w.retailerCode = f.retailers[0];
  else if (!opts?.excludeRetailer && f.retailers.length > 1) w.retailerCode = { in: f.retailers };
  if (!opts?.excludePrice) {
    const price: Prisma.FloatNullableFilter = {};
    if (f.minPrice != null) price.gte = f.minPrice;
    if (f.maxPrice != null) price.lte = f.maxPrice;
    if (f.minPrice != null || f.maxPrice != null) {
      w.currentPriceEur = price;
      w.currentPrice = { not: null };
    }
  }
  if (!opts?.excludeAvailability) Object.assign(w, availabilityCondition(f.availability));
  Object.assign(w, offerCondition(f.offer));
  return w;
}

function hasConditions(w: Prisma.ListingWhereInput): boolean {
  return Object.keys(w).length > 0;
}

export type BuildOptions = { exclude?: "brand" | "category" | "listing" | "search" | "attributes" | "retailer" };

export async function buildProductWhere(f: ProductFilters, opts: BuildOptions = {}): Promise<Prisma.ProductWhereInput> {
  const and: Prisma.ProductWhereInput[] = [{ removed: false }];

  if (opts.exclude !== "search") {
    const s = searchCondition(f, parseQuery(f.q));
    if (s) and.push(s);
  }

  if (opts.exclude !== "brand" && (f.brandIdsResolved?.length || f.brandSlugs.length)) {
    const ids = f.brandIdsResolved ?? [];
    const slugs = [...f.brandSlugs, ...(f.brandBaseSlugs ?? [])];
    const or: Prisma.ProductWhereInput[] = [];
    if (ids.length) or.push({ brandId: { in: ids } });
    if (slugs.length) or.push({ brandSlug: { in: slugs } });
    if (or.length === 1) and.push(or[0]);
    else and.push({ OR: or });
  }

  if (opts.exclude !== "category" && f.categoryIdsResolved?.length) {
    and.push({ categories: { some: { categoryId: { in: f.categoryIdsResolved } } } });
  }

  if (opts.exclude !== "attributes" && f.attributes.length) {
    for (const af of f.attributes) {
      const some: Prisma.ProductAttributeWhereInput = { attributeId: af.attributeId };
      if (af.equals != null) some.valueBoolean = af.equals;
      else if (af.values?.length) some.valueText = { in: af.values };
      else {
        const num: Prisma.FloatNullableFilter = {};
        if (af.min != null) num.gte = af.min;
        if (af.max != null) num.lte = af.max;
        if (af.min != null || af.max != null) some.valueNumber = num;
        else continue;
      }
      and.push({ attributes: { some } });
    }
  }

  if (opts.exclude !== "listing") {
    const lw = qualifyingListingWhere(f, { excludeRetailer: opts.exclude === "retailer" });
    if (f.countries.length > 1 && f.countryMode === "all") {
      // availability in EVERY selected country; price must qualify on each too
      for (const cc of f.countries) and.push({ listings: { some: { ...lw, countryCode: cc } } });
    } else if (hasConditions(lw)) {
      and.push({ listings: { some: lw } });
    } else {
      // default: listed somewhere (historical products with no listing left
      // still exist but are not part of the default catalogue view)
      and.push({ listings: { some: {} } });
    }
  }

  return { AND: and };
}

// ---------- query runner ----------

export type DisplayListing = {
  id: number;
  retailerCode: string;
  countryCode: string;
  currentPrice: number | null;
  currentPriceEur: number | null;
  oldPrice: number | null;
  oldPriceEur: number | null;
  currency: string | null;
  online: boolean | null;
  stockOk: boolean;
  promo: string | null;
  promoEn: string | null;
  url: string | null;
};

export type ProductRow = {
  erpNumber: string;
  title: string;
  titleEn: string | null;
  brandName: string | null;
  brandSlug: string | null;
  category: string | null;
  imageUrl: string | null;
  images: string | null;
  firstSeen: Date;
  lastSeen: Date;
  listing: DisplayListing | null;
  listings?: { countryCode: string; currentPrice: number | null; currentPriceEur: number | null; currency: string | null; stockOk: boolean; promo: string | null; promoEn: string | null; oldPrice: number | null; oldPriceEur: number | null; online: boolean | null; url: string | null; id: number }[];
};

export type ProductQueryResult = {
  filters: ProductFilters;
  total: number;
  totalPages: number;
  page: number;
  products: ProductRow[];
};

function displayListingWhere(f: ProductFilters): Prisma.ListingWhereInput {
  // the listing shown on a card is the cheapest qualifying one for the active
  // country selection (price/offer/availability included when active)
  return qualifyingListingWhere(f, { excludePrice: f.minPrice == null && f.maxPrice == null });
}

const LISTING_SELECT = {
  id: true,
  retailerCode: true,
  countryCode: true,
  currentPrice: true,
  currentPriceEur: true,
  oldPrice: true,
  oldPriceEur: true,
  currency: true,
  online: true,
  stockOk: true,
  promo: true,
  promoEn: true,
  url: true,
} as const;

function pickDisplayListing(f: ProductFilters, listings: DisplayListing[]): DisplayListing | null {
  const usable = listings.filter((l) => l.currentPriceEur != null);
  if (!usable.length) return listings[0] ?? null;
  usable.sort((a, b) => (a.currentPriceEur! - b.currentPriceEur!) || a.countryCode.localeCompare(b.countryCode));
  return usable[0];
}

type PageRow = Prisma.ProductGetPayload<{ include: { listings: { select: typeof LISTING_SELECT } } }>;

function pageIncludeFor(f: ProductFilters): { listings: { where: Prisma.ListingWhereInput; select: typeof LISTING_SELECT } } {
  return { listings: { where: displayListingWhere(f), select: LISTING_SELECT } };
}

async function fetchPageRows(
  f: ProductFilters,
  where: Prisma.ProductWhereInput,
  erpNumbers?: string[],
): Promise<PageRow[]> {
  const include = pageIncludeFor(f);
  if (erpNumbers) {
    if (!erpNumbers.length) return [];
    const rows = await prisma.product.findMany({ where: { ...where, erpNumber: { in: erpNumbers } }, include });
    const byId = new Map(rows.map((r) => [r.erpNumber, r]));
    return erpNumbers.map((id) => byId.get(id)).filter((r): r is PageRow => !!r);
  }
  return prisma.product.findMany({
    where,
    include,
    orderBy: orderByFor(f),
    take: f.pageSize === "all" ? MAX_PAGE_SIZE * 2 : f.pageSize,
    skip: f.pageSize === "all" ? 0 : (f.page - 1) * f.pageSize,
  });
}

function orderByFor(f: ProductFilters): Prisma.ProductOrderByWithRelationInput[] {
  switch (f.sort) {
    case "newest":
      return [{ firstSeen: "desc" }, { erpNumber: "asc" }];
    case "updated":
      return [{ lastSeen: "desc" }, { erpNumber: "asc" }];
    case "name-asc":
      return [{ title: "asc" }, { erpNumber: "asc" }];
    case "name-desc":
      return [{ title: "desc" }, { erpNumber: "asc" }];
    case "tracked":
      return [{ trackings: { _count: "desc" } }, { erpNumber: "asc" }];
    default:
      return [{ lastSeen: "desc" }, { erpNumber: "asc" }];
  }
}

// relevance sort for text searches: score the candidate set in one capped
// query (candidates are already narrowed by the AND-of-terms matcher and the
// active filters), order by score, then fetch only the page's rows — the same
// two-phase pattern as priceSortedPage.
export const RELEVANCE_SCAN_CAP = 10_000;

async function relevanceSortedPage(
  f: ProductFilters,
  where: Prisma.ProductWhereInput,
  parsed: ParsedQuery,
): Promise<string[] | null> {
  if (!parsed.terms.length) return null;
  const rows = await prisma.product.findMany({
    where,
    select: {
      erpNumber: true,
      title: true,
      brandName: true,
      brandSlug: true,
      category: true,
      description: true,
      specs: true,
      lastSeen: true,
    },
    orderBy: [{ lastSeen: "desc" }, { erpNumber: "asc" }],
    take: RELEVANCE_SCAN_CAP,
  });
  const scored = rows.map((r) => ({ erp: r.erpNumber, score: relevanceScore(r, parsed) }));
  scored.sort((a, b) => b.score - a.score || a.erp.localeCompare(b.erp));
  const size = f.pageSize === "all" ? MAX_PAGE_SIZE * 2 : f.pageSize;
  const start = f.pageSize === "all" ? 0 : (f.page - 1) * size;
  return scored.slice(start, start + size).map((s) => s.erp);
}

// price/discount sorts: aggregate the qualifying-listing price per product in
// the database, order on those keys, then fetch only the page's rows.
async function priceSortedPage(
  f: ProductFilters,
  where: Prisma.ProductWhereInput,
): Promise<{ erpNumbers: string[]; total: number } | null> {
  if (f.sort !== "price-asc" && f.sort !== "price-desc" && f.sort !== "discount") return null;
  const rows = await prisma.product.findMany({
    where,
    select: {
      erpNumber: true,
      listings: { where: qualifyingListingWhere(f, { excludePrice: f.minPrice == null && f.maxPrice == null }), select: { currentPriceEur: true, oldPriceEur: true } },
    },
    orderBy: [{ lastSeen: "desc" }, { erpNumber: "asc" }],
    take: PRICE_SORT_SCAN_CAP,
  });
  const keyed = rows.map((r) => {
    const priced = r.listings.filter((l) => l.currentPriceEur != null);
    const cheapest = priced.length ? Math.min(...priced.map((l) => l.currentPriceEur!)) : Infinity;
    const bestDiscount = priced.reduce((acc, l) => {
      if (l.oldPriceEur == null || l.currentPriceEur == null || l.oldPriceEur <= l.currentPriceEur) return acc;
      return Math.max(acc, (l.oldPriceEur - l.currentPriceEur) / l.oldPriceEur);
    }, -1);
    // products without any discount sort last on the discount key
    const key = f.sort === "discount" ? (bestDiscount < 0 ? Infinity : bestDiscount) : cheapest;
    return { erp: r.erpNumber, key };
  });
  keyed.sort((a, b) =>
    f.sort === "price-desc" ? b.key - a.key || a.erp.localeCompare(b.erp) : a.key - b.key || a.erp.localeCompare(b.erp),
  );
  const size = f.pageSize === "all" ? MAX_PAGE_SIZE * 2 : f.pageSize;
  const start = f.pageSize === "all" ? 0 : (f.page - 1) * size;
  return { erpNumbers: keyed.slice(start, start + size).map((k) => k.erp), total: rows.length };
}

// Cross-language fallback: when the original-language search found nothing,
// translate the full query into the source languages of the result scope and
// offer those matches as additional OR branches. Never rewrites the user's
// query or filters; a failed translation simply keeps the empty result.
async function crossLanguageWhere(f: ProductFilters, base: Prisma.ProductWhereInput): Promise<Prisma.ProductWhereInput | null> {
  if (!f.q || !f.uiLang || f.uiLang === "en") return null;
  const marketCountries = new Map([...COUNTRIES, ...RETAILERS.flatMap((r) => r.stores)].map((c) => [c.code, c]));
  const ccList = f.countries.length ? f.countries : COUNTRIES.filter((c) => c.enabled).map((c) => c.code);
  const sourceLangs = [
    ...new Set(
      ccList
        .map((cc) => marketCountries.get(cc)?.locale.split(/[-_]/)[0].toLowerCase())
        .filter((l): l is string => Boolean(l)),
    ),
  ];
  if (!sourceLangs.length) return null;
  const translated = await translateQueryForSearch(f.q, f.uiLang, sourceLangs);
  if (!translated.length) return null;
  const branches: Prisma.ProductWhereInput[] = [];
  for (const t of translated) {
    const parsed = parseQuery(t.text);
    if (!parsed.terms.length) continue;
    const cond = searchCondition({ ...f, q: t.text, identifier: undefined, code: undefined }, parsed);
    if (cond) branches.push(cond);
  }
  return branches.length ? { OR: [base, ...branches] } : null;
}

export async function runProductQuery(input: ProductFilters): Promise<ProductQueryResult> {
  const f = input.brandIdsResolved || input.categoryIdsResolved ? input : await resolveFilterSlugs(input);
  let where = await buildProductWhere(f);
  let total = await prisma.product.count({ where });
  if (total === 0) {
    const widened = await crossLanguageWhere(f, where);
    if (widened) {
      where = widened;
      total = await prisma.product.count({ where });
    }
  }

  let erpNumbers: string[] | undefined;
  if (total > 0) {
    const parsed = parseQuery(f.q);
    const priceSorted = await priceSortedPage(f, where);
    if (priceSorted) erpNumbers = priceSorted.erpNumbers;
    else if (f.sort === "relevance") erpNumbers = (await relevanceSortedPage(f, where, parsed)) ?? undefined;
  }

  const size = f.pageSize === "all" ? Math.min(total, MAX_PAGE_SIZE * 2) : f.pageSize;
  const totalPages = Math.max(1, Math.ceil(total / (typeof size === "number" ? size : DEFAULT_PAGE_SIZE)));
  const page = Math.min(f.page, totalPages);

  const rows: PageRow[] = total === 0 ? [] : await fetchPageRows({ ...f, page }, where, erpNumbers);
  const products: ProductRow[] = rows.map((p) => ({
    erpNumber: p.erpNumber,
    title: p.title,
    titleEn: p.titleEn,
    brandName: p.brandName,
    brandSlug: p.brandSlug,
    category: p.category,
    imageUrl: p.imageUrl,
    images: p.images,
    firstSeen: p.firstSeen,
    lastSeen: p.lastSeen,
    listing: pickDisplayListing(f, p.listings),
  }));

  return { filters: { ...f, page }, total, totalPages, page, products };
}

// ---------- facets ----------

export type BrandFacet = { id: number; slug: string; name: string; parentId: number | null; count: number };
export type CategoryFacet = { id: number; slug: string; name: string; parentId: number | null; count: number };
export type CountryFacet = { code: string; count: number };

export type Facets = {
  total: number;
  brands: BrandFacet[];
  categories: CategoryFacet[];
  countries: CountryFacet[];
  retailers: { code: RetailerCode; count: number }[];
  priceMin: number | null;
  priceMax: number | null;
  unclassifiedBrands: { slug: string; count: number }[];
};

// Facet counts are distinct products (groupBy on product rows), computed from
// the full filtered set with one dimension excluded — never from the page.
export async function getFacets(f: ProductFilters): Promise<Facets> {
  const baseBrand = await buildProductWhere(f, { exclude: "brand" });
  const baseCategory = await buildProductWhere(f, { exclude: "category" });
  const baseListing = await buildProductWhere(f, { exclude: "listing" });
  const baseRetailer = await buildProductWhere(f, { exclude: "retailer" });

  const [brandById, brandBySlug, allBrands, unknownBrandNames, catRows, allCats, countryRows, retailerRows, priceAgg] = await Promise.all([
    prisma.product.groupBy({ by: ["brandId"], where: { ...baseBrand, brandId: { not: null } }, _count: { _all: true } }),
    prisma.product.groupBy({ by: ["brandSlug"], where: { ...baseBrand, brandId: null, brandSlug: { not: null } }, _count: { _all: true } }),
    prisma.brand.findMany({ select: { id: true, slug: true, name: true, parentId: true } }),
    prisma.product.findMany({ where: { ...baseBrand, brandId: null, brandSlug: { not: null } }, select: { brandSlug: true, brandName: true }, distinct: ["brandSlug"], take: 500 }),
    prisma.productCategory.groupBy({ by: ["categoryId"], where: { product: baseCategory }, _count: { _all: true } }),
    prisma.category.findMany({ where: { isActive: true }, select: { id: true, slug: true, name: true, parentId: true } }),
    prisma.listing.groupBy({
      by: ["countryCode"],
      where: { product: baseListing, ...(f.availability !== "listed" ? availabilityCondition(f.availability) : {}) },
      _count: { _all: true },
    }),
    prisma.listing.groupBy({
      by: ["retailerCode"],
      where: { product: baseRetailer, ...(f.availability !== "listed" ? availabilityCondition(f.availability) : {}) },
      _count: { _all: true },
    }),
    prisma.listing.aggregate({
      where: { product: baseListing, currentPriceEur: { not: null }, ...(f.countries.length ? { countryCode: { in: f.countries } } : {}) },
      _min: { currentPriceEur: true },
      _max: { currentPriceEur: true },
    }),
  ]);

  const countById = new Map<number, number>();
  for (const g of brandById) if (g.brandId != null) countById.set(g.brandId, g._count._all);
  const slugToId = new Map(allBrands.map((b) => [b.slug, b.id]));
  const unclassified: { slug: string; count: number }[] = [];
  for (const g of brandBySlug) {
    if (!g.brandSlug) continue;
    const id = slugToId.get(g.brandSlug);
    if (id) countById.set(id, (countById.get(id) ?? 0) + g._count._all);
    else unclassified.push({ slug: g.brandSlug, count: g._count._all });
  }

  // rolled-up counts (own + descendants) decide visibility: a parent with no
  // direct products but populated sub-brands must stay in the facet list
  const brandChildren = new Map<number, number[]>();
  for (const b of allBrands) if (b.parentId != null) brandChildren.set(b.parentId, [...(brandChildren.get(b.parentId) ?? []), b.id]);
  const brandRolled = (id: number): number => {
    let sum = countById.get(id) ?? 0;
    for (const c of brandChildren.get(id) ?? []) sum += brandRolled(c);
    return sum;
  };

  const brands = allBrands
    .map((b) => ({ ...b, count: countById.get(b.id) ?? 0 }))
    .filter((b) => brandRolled(b.id) > 0 || f.brandSlugs.includes(b.slug));

  // Crawlers may encounter retailer brands that are not in the curated Lidl
  // taxonomy. Show those live in the facet list too; brandSlug filtering
  // already supports these rows without requiring a Brand table entry.
  const nameByUnknownSlug = new Map(unknownBrandNames.map((row) => [row.brandSlug!, row.brandName?.trim() || row.brandSlug!]));
  for (const [index, brand] of unclassified.entries()) {
    const rawName = nameByUnknownSlug.get(brand.slug) ?? brand.slug;
    const name = rawName.replace(/[-_]+/g, " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
    brands.push({ id: -1_000_000 - index, slug: brand.slug, name, parentId: null, count: brand.count });
  }

  // virtual base sub-lines (e.g. Parkside (Green)): a child row holding the
  // parent brand's own products; id stays negative so rollUpTree() never adds
  // it back into the parent's total
  for (const base of BASE_SUB_LINES) {
    const parentId = slugToId.get(base.family);
    if (!parentId) continue;
    const direct = countById.get(parentId) ?? 0;
    if (direct > 0 || f.brandSlugs.includes(base.slug)) {
      brands.push({ id: -parentId, slug: base.slug, name: base.label, parentId, count: direct });
    }
  }

  const catCount = new Map(catRows.map((c) => [c.categoryId, c._count._all]));
  const catChildren = new Map<number, number[]>();
  for (const c of allCats) if (c.parentId != null) catChildren.set(c.parentId, [...(catChildren.get(c.parentId) ?? []), c.id]);
  const catRolled = (id: number): number => {
    let sum = catCount.get(id) ?? 0;
    for (const ch of catChildren.get(id) ?? []) sum += catRolled(ch);
    return sum;
  };
  const categories = allCats
    .map((c) => ({ ...c, count: catCount.get(c.id) ?? 0 }))
    .filter((c) => catRolled(c.id) > 0 || f.categorySlugs.includes(c.slug));

  return {
    total: 0,
    brands,
    categories,
    countries: countryRows.map((c) => ({ code: c.countryCode, count: c._count._all })).sort((a, b) => b.count - a.count),
    retailers: retailerRows.filter((r) => RETAILERS.some((retailer) => retailer.code === r.retailerCode))
      .map((r) => ({ code: r.retailerCode as RetailerCode, count: r._count._all })).sort((a, b) => b.count - a.count),
    priceMin: priceAgg._min.currentPriceEur ?? null,
    priceMax: priceAgg._max.currentPriceEur ?? null,
    unclassifiedBrands: unclassified.sort((a, b) => b.count - a.count),
  };
}

// Filterable technical attribute definitions for the active category
// selection (category-specific ones plus global ones). Drives the dynamic
// technical filter group in the UI.
export async function getFilterableAttributes(categoryIds: number[]) {
  const defs = await prisma.attributeDefinition.findMany({
    where: {
      filterable: true,
      ...(categoryIds.length ? { OR: [{ categoryId: null }, { categoryId: { in: categoryIds } }] } : { categoryId: null }),
    },
    orderBy: [{ displayOrder: "asc" }, { name: "asc" }],
    select: { id: true, name: true, slug: true, dataType: true, unit: true, categoryId: true, _count: { select: { values: true } } },
  });
  // filters with no stored data would only be dead UI — hide them
  return defs.filter((d) => d._count.values > 0).map(({ _count, ...d }) => d);
}

// Distinct stored values (with product counts) for text-typed filterable
// attributes, so the UI can offer canonical dropdowns instead of free-text
// input. Counts are distinct products per value.
export async function getTextAttributeOptions(attributeIds: number[]) {
  const map = new Map<number, { value: string; count: number }[]>();
  if (!attributeIds.length) return map;
  const rows = await prisma.productAttribute.groupBy({
    by: ["attributeId", "valueText"],
    where: { attributeId: { in: attributeIds }, valueText: { not: null } },
    _count: { _all: true },
  });
  for (const r of rows) {
    if (!r.valueText) continue;
    const list = map.get(r.attributeId) ?? [];
    list.push({ value: r.valueText, count: r._count._all });
    map.set(r.attributeId, list);
  }
  for (const list of map.values()) list.sort((a, b) => b.count - a.count || a.value.localeCompare(b.value));
  return map;
}

// Roll sub-brand counts into their parents for display: a parent shows
// its family total, children show their own counts.
export function rollUpTree<T extends { id: number; parentId: number | null; count: number }>(rows: T[]): Map<number, number> {
  const byId = new Map(rows.map((r) => [r.id, r]));
  const memo = new Map<number, number>();
  const visiting = new Set<number>();
  const totalFor = (r: T): number => {
    if (memo.has(r.id)) return memo.get(r.id)!;
    if (visiting.has(r.id)) return r.count;
    visiting.add(r.id);
    let sum = r.count;
    // virtual rows (id <= 0, e.g. the "Parkside (Green)" base sub-line) are
    // displayed as children but hold the parent's own products — never add
    // them back into the parent's rolled-up total
    for (const child of rows.filter((x) => x.parentId === r.id && x.id > 0)) sum += totalFor(child);
    visiting.delete(r.id);
    memo.set(r.id, sum);
    return sum;
  };
  for (const r of rows) totalFor(r);
  return memo;
}
