import { BRANDS, BASE_SUB_LINES } from "@/lib/lidl/catalog";
import { SYNONYMS, CATEGORY_WORDS } from "./searchSynonyms";

// Pure query layer for product search: normalization, term parsing and
// variant expansion. No database access — everything here is deterministic
// and unit-testable.
//
// A parsed query is a list of terms that must ALL match the same product
// (AND). Each term matches through an OR over its variants across the
// searchable fields, so synonym expansion stays inside its own term and
// cannot turn the whole query into a broad OR.

export type TermKind = "text" | "voltage" | "measurement" | "brand" | "phrase";

export type SearchTerm = {
  raw: string;
  kind: TermKind;
  variants: string[];
};

export type ParsedQuery = {
  original: string;
  normalized: string;
  terms: SearchTerm[];
  // slugs of Lidl brands recognised in the query (for ranking)
  brandSlugs: string[];
  // "did you mean" corrections proposed for unrecognized words
  suggestions: string[];
};

export const MAX_TERMS = 8;
export const MAX_VARIANTS = 12;
const MAX_PHRASES = 3;
const MAX_PHRASE_LENGTH = 60;

// Unicode accent folding: é→e, ü→u (case folding happens first).
export function foldAccents(s: string): string {
  return s.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
}

// Normalize one search value for DB substring matching: lower-case, accents
// folded, whitespace collapsed, LIKE wildcards and quotes removed.
export function normalizeTerm(s: string): string {
  return foldAccents(s.toLowerCase())
    .replace(/[%_'"`]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function normalizeWhitespace(s: string): string {
  return s.replace(/\s+/g, " ").trim();
}

// ---------- vocabulary -------------------------------------------------------

type BrandAlias = { alias: string; slug: string };
let brandAliasCache: BrandAlias[] | null = null;

// Multi-word synonym phrases ("angle grinder", "disc grinder", "grass
// trimmer", "lawn mower", "pressure washer", "cordless drill", …) must each
// behave as ONE query term — never as two independent tokens. Built from the
// dictionary: multi-word keys, plus multi-word values mapped back to their key.
let phraseCache: { phrase: string; variants: string[] }[] | null = null;

function synonymPhrases(): { phrase: string; variants: string[] }[] {
  if (phraseCache) return phraseCache;
  const map = new Map<string, Set<string>>();
  const add = (phrase: string, key: string) => {
    const norm = normalizeTerm(phrase);
    if (!norm.includes(" ")) return;
    const set = map.get(norm) ?? new Set<string>();
    set.add(key);
    map.set(norm, set);
  };
  for (const [key, values] of Object.entries(SYNONYMS)) {
    add(key, key);
    for (const v of values) add(v, key);
  }
  const list: { phrase: string; variants: string[] }[] = [];
  for (const [phrase, keys] of map) {
    const variants = new Set<string>([phrase]);
    for (const key of keys) {
      variants.add(key);
      for (const v of SYNONYMS[key] ?? []) variants.add(normalizeTerm(v));
    }
    list.push({ phrase, variants: [...variants].slice(0, MAX_VARIANTS) });
  }
  list.sort((a, b) => b.phrase.length - a.phrase.length);
  phraseCache = list;
  return list;
}

// Brand phrases come from the existing crawler catalog — no duplicate source
// of truth. Longest aliases first so "parkside performance" wins over
// "parkside".
function brandAliases(): BrandAlias[] {
  if (brandAliasCache) return brandAliasCache;
  const seen = new Set<string>();
  const list: BrandAlias[] = [];
  const add = (alias: string, slug: string) => {
    const norm = normalizeTerm(alias);
    if (norm.length > 1 && !seen.has(norm)) {
      seen.add(norm);
      list.push({ alias: norm, slug });
    }
  };
  for (const b of BRANDS) {
    add(b.slug.replace(/-/g, " "), b.slug);
    for (const q of b.queries) add(q, b.slug);
  }
  for (const base of BASE_SUB_LINES) add(base.label, base.family);
  list.sort((a, b) => b.alias.length - a.alias.length);
  brandAliasCache = list;
  return list;
}

// Synonym expansion for a single token/phrase, plus crude plural/singular
// forgiveness. Accented and folded forms are both kept so titles in any
// storefront language can match.
export function variantsFor(token: string): string[] {
  const key = normalizeTerm(token);
  if (!key) return [];
  const out = new Set<string>([key]);
  const syn = SYNONYMS[key];
  if (syn) for (const s of syn) out.add(normalizeTerm(s));
  for (const b of brandAliases()) {
    if (b.alias === key) {
      out.add(b.slug);
      out.add(b.slug.replace(/-/g, " "));
    }
  }
  if (key.length > 4 && key.endsWith("s")) out.add(key.slice(0, -1));
  if (key.length > 3) out.add(`${key}s`);
  return [...out].slice(0, MAX_VARIANTS);
}

// ---------- typo tolerance ---------------------------------------------------

let typoVocabCache: string[] | null = null;

// Correction vocabulary: canonical dictionary keys, product-type words and
// brand names only. Deliberately small so corrections stay high-confidence.
function typoVocabulary(): string[] {
  if (typoVocabCache) return typoVocabCache;
  const set = new Set<string>();
  for (const key of Object.keys(SYNONYMS)) if (!key.includes(" ")) set.add(normalizeTerm(key));
  for (const w of CATEGORY_WORDS) {
    const norm = normalizeTerm(w);
    if (!norm.includes(" ")) set.add(norm);
  }
  for (const b of brandAliases()) if (!b.alias.includes(" ")) set.add(b.alias);
  typoVocabCache = [...set].filter((w) => w.length >= 4);
  return typoVocabCache;
}

function levenshtein(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let best = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
      best = Math.min(best, cur[j]);
    }
    if (best > max) return max + 1;
    prev = cur;
  }
  return prev[b.length];
}

// Conservative correction: unique closest vocabulary word within distance 1
// (words of 4–6 chars) or 2 (longer words). Ambiguous words get no
// correction — the original is always kept as a variant regardless.
export function suggestCorrection(token: string): string | null {
  const norm = normalizeTerm(token);
  if (norm.length < 4 || /\d/.test(norm) || SYNONYMS[norm]) return null;
  const max = norm.length >= 7 ? 2 : 1;
  let best: string | null = null;
  let bestDist = max + 1;
  let ties = 0;
  for (const word of typoVocabulary()) {
    const d = levenshtein(norm, word, max);
    if (d > max) continue;
    if (d < bestDist) {
      best = word;
      bestDist = d;
      ties = 1;
    } else if (d === bestDist) {
      ties++;
    }
  }
  return ties === 1 && best && best !== norm ? best : null;
}

// ---------- voltage normalization ---------------------------------------------

// "12 V", "12 volt", "12volts", "20v" → one voltage term. The value stays
// dynamic; different voltages never merge ("12V 20V" is two terms).
const VOLTAGE_RE = /(\d+(?:[.,]\d+)?)\s*(?:v|volts?)\b/gi;

function voltageVariants(value: string): string[] {
  const v = value.replace(",", ".");
  const c = value.includes(",") ? value : v.replace(".", ",");
  const out = new Set<string>([
    `${v}v`,
    `${v} v`,
    `${v} volt`,
    `${v} volts`,
    `${c}v`,
    `${c} v`,
  ]);
  return [...out].slice(0, MAX_VARIANTS);
}

// ---------- unit-aware measurement normalization -------------------------------

// "4Ah"↔"4000mAh" and "1.5kW"↔"1500W" must find the same products without
// touching the stored display values. Both directions are expanded, so a
// catalogue written either way matches. Identifiers/model numbers are not
// affected: only values directly followed by the unit token are converted.
const CAPACITY_RE = /(\d+(?:[.,]\d+)?)\s*(?:mah|ah)\b/gi;
const POWER_RE = /(\d+(?:[.,]\d+)?)\s*(?:kw|w)\b/gi;

function decimalsOf(v: string): number {
  const i = v.indexOf(".");
  return i === -1 ? 0 : v.length - i - 1;
}

function capacityVariants(match: string): string[] {
  const isMah = /mah/i.test(match);
  const num = match.replace(/\s*(?:mah|ah)/i, "").trim().replace(",", ".");
  const c = num.includes(",") ? num : num.replace(".", ",");
  const out = new Set<string>(
    isMah
      ? [`${num}mah`, `${num} mah`, `${c}mah`, `${c} mah`]
      : [`${num}ah`, `${num} ah`, `${c}ah`, `${c} ah`],
  );
  const amp = isMah ? Number(num) / 1000 : Number(num);
  if (Number.isFinite(amp) && amp > 0) {
    const mah = Math.round(amp * 1000);
    if (Number.isInteger(mah)) {
      if (!isMah) {
        out.add(`${mah}mah`);
        out.add(`${mah} mah`);
      }
      const roundA = String(amp).replace(/\.?0+$/, "");
      if (roundA !== num) {
        out.add(`${roundA}ah`);
        out.add(`${roundA} ah`);
      }
    }
  }
  return [...out].slice(0, MAX_VARIANTS);
}

function powerVariants(match: string): string[] {
  const isKw = /kw/i.test(match);
  const num = match.replace(/\s*(?:kw|w)/i, "").trim().replace(",", ".");
  const c = num.includes(",") ? num : num.replace(".", ",");
  const out = new Set<string>(
    isKw
      ? [`${num}kw`, `${num} kw`, `${c}kw`, `${c} kw`]
      : [`${num}w`, `${num} w`, `${c}w`, `${c} w`],
  );
  const watts = isKw ? Number(num) * 1000 : Number(num);
  if (Number.isFinite(watts) && watts > 0 && Number.isInteger(watts)) {
    if (!isKw) {
      const kw = watts / 1000;
      if (kw > 0.1) {
        const roundKw = kw.toFixed(Math.max(decimalsOf(String(kw)), 1)).replace(/\.?0+$/, "");
        out.add(`${roundKw}kw`);
        out.add(`${roundKw} kw`);
        const cKw = roundKw.replace(".", ",");
        out.add(`${cKw}kw`);
        out.add(`${cKw} kw`);
      }
    } else {
      out.add(`${watts}w`);
      out.add(`${watts} w`);
    }
  }
  return [...out].slice(0, MAX_VARIANTS);
}

// ---------- parsing -----------------------------------------------------------

// Legacy free-text tokenization (kept for compatibility; new code should
// use parseQuery).
export function tokenize(q: string): string[] {
  return normalizeTerm(q)
    .split(/[\s,;+&]+/)
    .filter((t) => t.length > 1)
    .slice(0, MAX_TERMS);
}

export function parseQuery(q: string | undefined | null): ParsedQuery {
  const original = (q ?? "").slice(0, 160);
  const normalized = normalizeWhitespace(original);
  const terms: SearchTerm[] = [];
  const brandSlugs: string[] = [];
  const suggestions: string[] = [];

  if (!normalized) return { original, normalized, terms, brandSlugs, suggestions };

  let rest = normalized;

  // 1. quoted phrases → phrase terms (substring match, one AND term each)
  const phraseRe = /"([^"]{2,60})"/g;
  const phrases: string[] = [];
  rest = rest.replace(phraseRe, (_, p: string) => {
    if (phrases.length < MAX_PHRASES) phrases.push(normalizeTerm(p));
    return " ";
  });

  // 2. brand phrases (longest first); recognized brands are removed from the
  //    free-text remainder so they do not double as text tokens
  for (const { alias, slug } of brandAliases()) {
    if (terms.length + phrases.length >= MAX_TERMS) break;
    const re = new RegExp(`(?<![a-z0-9])${alias.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![a-z0-9])`, "i");
    if (!re.test(rest)) continue;
    rest = rest.replace(re, " ");
    if (!brandSlugs.includes(slug)) brandSlugs.push(slug);
    const variants = new Set<string>([alias, slug, slug.replace(/-/g, " ")]);
    for (const b of BRANDS) {
      if (b.slug !== slug) continue;
      for (const alt of b.queries) variants.add(normalizeTerm(alt));
    }
    terms.push({ raw: alias, kind: "brand", variants: [...variants].slice(0, MAX_VARIANTS) });
  }

  // 3. multi-word synonym phrases → single terms ("angle grinder" must stay
  //    one concept, with "disc grinder"/"winkelschleifer" as OR-variants)
  for (const { phrase, variants } of synonymPhrases()) {
    if (terms.length + phrases.length >= MAX_TERMS) break;
    const re = new RegExp(`(?<![a-z0-9])${phrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![a-z0-9])`, "i");
    if (!re.test(rest)) continue;
    rest = rest.replace(re, " ");
    terms.push({ raw: phrase, kind: "text", variants });
  }

  // 4. voltages → normalized voltage terms (dynamic values, never merged)
  rest = rest.replace(VOLTAGE_RE, (_, num: string) => {
    if (terms.length + phrases.length < MAX_TERMS) {
      terms.push({ raw: `${num.replace(",", ".")}v`, kind: "voltage", variants: voltageVariants(num) });
    }
    return " ";
  });

  // 4b. capacities (Ah/mAh) and power (kW/W) → unit-normalized measurement
  //     terms, so "4Ah battery" and "4000mAh battery" find the same products
  rest = rest.replace(CAPACITY_RE, (m: string) => {
    if (terms.length + phrases.length < MAX_TERMS) {
      terms.push({ raw: normalizeTerm(m), kind: "measurement", variants: capacityVariants(m) });
    }
    return " ";
  });
  rest = rest.replace(POWER_RE, (m: string) => {
    if (terms.length + phrases.length < MAX_TERMS) {
      terms.push({ raw: normalizeTerm(m), kind: "measurement", variants: powerVariants(m) });
    }
    return " ";
  });

  // 5. remaining free-text tokens
  const tokens = rest
    .toLowerCase()
    .split(/[^a-zà-ž0-9.,+-]+/i)
    .map((t) => t.replace(/^[.,+]+|[.,+]+$/g, "").trim())
    .filter((t) => t.length > 1)
    .slice(0, MAX_TERMS);

  for (const token of tokens) {
    if (terms.length + phrases.length >= MAX_TERMS) break;
    const variants = variantsFor(token);
    if (!variants.length) continue;
    const correction = suggestCorrection(token);
    if (correction) {
      suggestions.push(correction);
      for (const v of variantsFor(correction)) if (!variants.includes(v) && variants.length < MAX_VARIANTS) variants.push(v);
    }
    terms.push({ raw: normalizeTerm(token), kind: "text", variants });
  }

  for (const p of phrases) {
    if (terms.length >= MAX_TERMS) break;
    terms.push({ raw: p, kind: "phrase", variants: [p] });
  }

  return { original, normalized, terms, brandSlugs, suggestions: [...new Set(suggestions)] };
}

// Human-readable suggestion string for the "did you mean" chip.
export function suggestionQuery(parsed: ParsedQuery): string | null {
  if (!parsed.suggestions.length) return null;
  let q = parsed.original;
  for (const s of parsed.suggestions) {
    // replace the first word that is not itself a dictionary key
    const tokens = q.split(/\s+/);
    const idx = tokens.findIndex((t) => {
      const n = normalizeTerm(t);
      return n.length >= 4 && !/\d/.test(n) && !SYNONYMS[n];
    });
    if (idx >= 0) {
      tokens[idx] = s;
      q = tokens.join(" ");
    }
  }
  return q === parsed.original ? null : q;
}
