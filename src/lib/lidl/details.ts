// Product description + spec pairs ("Gewicht: 2 kg") parsed from the product
// page HTML. Lidl product pages keep the marketing copy in an
// article.content-tabs__description element and short highlight/lines in
// .short-description__description (often <strong>Key</strong>: value pairs).
// The article may embed <style> blocks (for its feature/dimension tables) and
// <table> markup — styles are dropped, table rows are folded into the
// description as "label: value" lines.

export function stripHtml(s: string): string {
  return s
    .replace(/<(style|script)\b[\s\S]*?<\/\1>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&Oslash;/g, "Ø")
    .replace(/&times;/g, "×")
    .replace(/&deg;/g, "°")
    .replace(/&nbsp;/g, " ")
    .replace(/&szlig;/g, "ß")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&auml;/g, "ä")
    .replace(/&ouml;/g, "ö")
    .replace(/&uuml;/g, "ü")
    .replace(/&Auml;/g, "Ä")
    .replace(/&Ouml;/g, "Ö")
    .replace(/&Uuml;/g, "Ü")
    .replace(/&reg;/g, "®")
    .replace(/&laquo;/g, "«")
    .replace(/&raquo;/g, "»")
    .replace(/\s+/g, " ")
    .trim();
}

function firstMatch(html: string, re: RegExp): string | null {
  const m = html.match(re);
  return m ? m[1] : null;
}

export type ProductDetails = { description?: string; specs?: { k: string; v: string }[] };

// Structured product data from JSON-LD (schema.org/Product) and Open Graph
// meta tags. Tolerant of missing/malformed blocks; values are kept exactly as
// published (no invention, no normalization). Used to enrich records with
// fields the visible-HTML parser cannot reach (brand, GTIN, gallery images).
export type StructuredProduct = {
  title?: string;
  brand?: string;
  gtin?: string;
  sku?: string;
  mpn?: string;
  description?: string;
  category?: string;
  images: string[];
  specs: { k: string; v: string }[];
};

function collectLdProducts(node: unknown, out: Record<string, unknown>[]): void {
  if (Array.isArray(node)) {
    for (const n of node) collectLdProducts(n, out);
    return;
  }
  if (!node || typeof node !== "object") return;
  const obj = node as Record<string, unknown>;
  const t = obj["@type"];
  if (t === "Product" || (Array.isArray(t) && t.includes("Product"))) out.push(obj);
  for (const v of Object.values(obj)) {
    if (v && typeof v === "object") collectLdProducts(v, out);
  }
}

function asString(v: unknown): string | undefined {
  if (typeof v === "string" && v.trim()) return v.trim();
  if (typeof v === "number") return String(v);
  return undefined;
}

export function parseProductJsonLd(html: string): StructuredProduct {
  const out: StructuredProduct = { images: [], specs: [] };
  const products: Record<string, unknown>[] = [];
  for (const m of html.matchAll(/<script[^>]*type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      collectLdProducts(JSON.parse(m[1].trim()), products);
    } catch {
      // malformed block — try the next one
    }
  }
  const images = new Set<string>();
  for (const p of products) {
    out.title ||= asString(p.name);
    out.brand ||= asString((p.brand as { name?: unknown } | undefined)?.name) ?? asString(p.brand);
    out.gtin ||= asString(p.gtin) ?? asString(p.gtin8) ?? asString(p.gtin12) ?? asString(p.gtin13) ?? asString(p.gtin14);
    out.sku ||= asString(p.sku);
    out.mpn ||= asString(p.mpn);
    out.description ||= asString(p.description);
    out.category ||= asString(p.category);
    const img = p.image;
    for (const v of Array.isArray(img) ? img : [img]) {
      const url = typeof v === "string" ? v : asString((v as { url?: unknown } | undefined)?.url);
      if (url && /^https:\/\//i.test(url)) images.add(url);
    }
    const props = p.additionalProperty;
    for (const a of Array.isArray(props) ? props : props ? [props] : []) {
      const prop = a as { name?: unknown; value?: unknown };
      const k = asString(prop?.name);
      const v = asString(prop?.value);
      if (k && v && v.length <= 120) out.specs.push({ k: k.slice(0, 100), v });
    }
  }
  out.images = [...images].slice(0, 10);
  out.specs = out.specs.slice(0, 30);
  return out;
}

function metaContent(html: string, property: string): string | null {
  const re = new RegExp(`<meta[^>]+(?:property|name)=["']${property}["'][^>]*content=["']([^"']*)["']`, "i");
  const re2 = new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]*(?:property|name)=["']${property}["']`, "i");
  const m = html.match(re) ?? html.match(re2);
  return m ? decodeEntitiesBasic(m[1]) : null;
}

function decodeEntitiesBasic(s: string): string {
  return s
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&nbsp;/g, " ")
    .trim();
}

export function parseOgMeta(html: string): { title?: string; description?: string; image?: string; price?: string; currency?: string } {
  const title = metaContent(html, "og:title") ?? undefined;
  const description = metaContent(html, "og:description") ?? undefined;
  const image = metaContent(html, "og:image") ?? undefined;
  const price = metaContent(html, "product:price:amount") ?? undefined;
  const currency = metaContent(html, "product:price:currency") ?? undefined;
  return {
    ...(title ? { title: title.slice(0, 300) } : {}),
    ...(description ? { description: description.slice(0, 1500) } : {}),
    ...(image && /^https:\/\//i.test(image) ? { image } : {}),
    ...(price ? { price } : {}),
    ...(currency ? { currency } : {}),
  };
}

// localised "home" breadcrumb roots to drop
const BREADCRUMB_ROOT = /^(home|startseite|start|accueil|inicio|início|prima|homepage|startpagina| home page)$/i;

// Category breadcrumb from an already-fetched product page. Lidl pages embed
// a JSON-LD BreadcrumbList (preferred) and/or a nav.breadcrumb anchor chain;
// both are tolerated, malformed blocks are skipped. Returns [] when the page
// has no usable breadcrumb so callers can proceed without source categories.
export function parseBreadcrumb(html: string): string[] {
  const take = (names: (string | undefined)[]) => {
    const clean = names
      .filter((n): n is string => typeof n === "string" && n.trim().length > 0)
      .map((n) => stripHtml(n).replace(/\s+/g, " ").trim())
      .filter((n) => n.length > 0 && n.length <= 120);
    while (clean.length && BREADCRUMB_ROOT.test(clean[0])) clean.shift();
    return clean;
  };
  for (const m of html.matchAll(/<script[^>]*type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      const j = JSON.parse(m[1].trim()) as unknown;
      const candidates = Array.isArray(j) ? j : [j];
      for (const node of candidates) {
        const list = node as { "@type"?: string; itemListElement?: unknown[] };
        if (list?.["@type"] !== "BreadcrumbList" || !Array.isArray(list.itemListElement)) continue;
        const names = take(
          list.itemListElement.map((e) => {
            const el = e as { name?: unknown; item?: { name?: unknown } | string };
            if (typeof el === "string") return el;
            if (el?.item && typeof el.item === "object") return (el.item.name ?? el.name) as string | undefined;
            return (el?.name ?? undefined) as string | undefined;
          }),
        );
        if (names.length) return names;
      }
    } catch {
      // malformed JSON-LD — try the next block
    }
  }
  const nav = html.match(/<nav[^>]*class="[^"]*breadcrumb[^"]*"[^>]*>([\s\S]*?)<\/nav>/i);
  if (nav) {
    const names = take([...nav[1].matchAll(/<a[^>]*>([\s\S]*?)<\/a>/gi)].map((m) => m[1]));
    if (names.length) return names;
  }
  return [];
}

// headings that end the intro copy on localised Lidl pages
const FEATURE_HEADING =
  /\b(Eigenschaften|Ausstattung|Features|Feature|Caractéristiques|Características|Caratteristiche|Właściwości|Funkcje|Specifikace|Specificații|Technische Daten|Dane techniczne)\b/;

export function parseDetails(html: string): ProductDetails {
  const out: ProductDetails = {};

  // structured data first — visible-HTML extraction below wins when both
  // exist, because the rendered page reflects what shoppers actually see
  const ld = parseProductJsonLd(html);
  const og = parseOgMeta(html);

  const short = firstMatch(html, /class="short-description__description"[^>]*>([\s\S]*?)<\/(?:div|section)>/);
  const raw = firstMatch(html, /<article class="content-tabs__description[^"]*"[^>]*>([\s\S]*?)<\/article>/);
  const primary = raw ? raw.replace(/<(style|script)\b[\s\S]*?<\/\1>/gi, " ") : null;

  const bullets = primary
    ? [...primary.matchAll(/<li[^>]*>([\s\S]*?)<\/li>/g)].map((m) => stripHtml(m[1])).filter(Boolean)
    : [];

  // feature/dimension tables -> "label: value" lines
  const tableLines: string[] = [];
  for (const t of primary?.matchAll(/<table\b[\s\S]*?<\/table>/gi) ?? []) {
    for (const r of t[0].matchAll(/<tr\b[\s\S]*?<\/tr>/gi)) {
      const cells = [...r[0].matchAll(/<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/gi)]
        .map((m) => stripHtml(m[1]))
        .filter(Boolean);
      if (!cells.length) continue;
      const label = cells[0].replace(/\s*:\s*$/, "");
      tableLines.push(cells.length === 1 ? label : `${label}: ${cells.slice(1).join(", ")}`);
    }
  }

  // body text without tables (added back as structured lines below)
  const lead = primary ? stripHtml(primary.replace(/<table\b[\s\S]*?<\/table>/gi, " ")) : null;

  const seen = new Set<string>();
  const dedup = (xs: string[]) =>
    xs.filter((x) => {
      const k = x.toLowerCase();
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });

  if (bullets.length > 1 || tableLines.length) {
    const intro = lead ? lead.split(FEATURE_HEADING)[0].trim() : "";
    const parts = dedup([intro, dedup(bullets).join("; "), dedup(tableLines).join("; ")].map((x) => x.trim()).filter(Boolean));
    out.description = parts.join(" — ").replace(/\s*;\s*/g, "; ").slice(0, 1500) || undefined;
  } else if (short) {
    out.description = stripHtml(short).slice(0, 1200) || undefined;
  } else if (lead) {
    out.description = lead.slice(0, 1200) || undefined;
  }

  const specs: { k: string; v: string }[] = [];
  if (short) {
    for (const m of short.matchAll(/<strong[^>]*>([\s\S]*?)<\/strong>\s*:?\s*([^<]*)/g)) {
      const k = stripHtml(m[1]).replace(/:$/, "");
      const v = stripHtml(m[2]).replace(/^:/, "").trim();
      if (k && v && v.length <= 120) specs.push({ k, v });
    }
  }
  if (specs.length) out.specs = specs.slice(0, 12);

  // fill gaps from structured data — never overwrite better HTML-extracted
  // values, and never invent fields that neither source provides
  if (!out.description) {
    const fallback = (og.description ?? ld.description)?.trim();
    if (fallback) out.description = fallback.slice(0, 1200);
  }
  if (out.specs) {
    const seen = new Set(out.specs.map((s) => s.k.toLowerCase()));
    for (const s of ld.specs) {
      if (seen.has(s.k.toLowerCase())) continue;
      seen.add(s.k.toLowerCase());
      out.specs.push(s);
      if (out.specs.length >= 30) break;
    }
  } else if (ld.specs.length) {
    out.specs = ld.specs;
  }
  return out;
}

// Identity fields from JSON-LD/OG for enrichment: brand, GTIN/EAN, gallery.
// Callers decide what to store — nothing here mutates the DB.
export function parseProductIdentity(html: string): {
  brand?: string;
  gtin?: string;
  sku?: string;
  mpn?: string;
  images: string[];
} {
  const ld = parseProductJsonLd(html);
  const og = parseOgMeta(html);
  const images = [...ld.images];
  if (og.image && !images.includes(og.image)) images.unshift(og.image);
  return {
    ...(ld.brand ? { brand: ld.brand } : {}),
    ...(ld.gtin ? { gtin: ld.gtin } : {}),
    ...(ld.sku ? { sku: ld.sku } : {}),
    ...(ld.mpn ? { mpn: ld.mpn } : {}),
    images: images.slice(0, 10),
  };
}
