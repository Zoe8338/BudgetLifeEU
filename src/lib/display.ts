// On-demand display translation for Lidl-originated content.
//
// This is the presentation-boundary helper used by server pages/components:
// batched, cache-backed, deadline-bounded translation of the visible text of
// the current page into the visitor's website language. Nothing here ever
// writes to Product/Listing/LeafletOffer — the stored source text stays
// canonical. Items that cannot be translated in time (model loading, service
// down, unsupported pair) fall back to the ORIGINAL text.
import { translateForDisplay } from "./translate";
import { getLocale } from "./i18n/locale";
import { resolveSourceLang } from "./langs";
import { isUiLanguage } from "./langs";

export { LOCALE_COOKIE } from "./i18n/locale";
export { isUiLanguage, normalizeUiLanguage, UI_LANGUAGES, translationRoute } from "./langs";
export { dictFor, t, en as enDictionary } from "./i18n/dictionaries";
export type { TranslationKey } from "./i18n/dictionaries";

// Effective website language for the current request (server components).
export async function displayLang(): Promise<string> {
  return getLocale();
}

export type DisplayItem = { key: string; text: string; from: string };

// Translate a batch of display items into `lang`. Returns a map from item key
// to the text to render: the translation when available, the original
// otherwise. Identical texts are translated once per request.
export async function translateDisplayMap(items: DisplayItem[], lang: string): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const usable = items.filter((i) => i.text && i.text.trim());
  if (!usable.length) return out;
  const target = isUiLanguage(lang) ? lang : "en";

  // group by resolved source language so each batch is one translateMany call.
  // Items whose source language cannot be determined are never machine-
  // translated — a guessed source would pipe text through the wrong model —
  // so they keep their original text.
  const byLang = new Map<string, DisplayItem[]>();
  for (const item of usable) {
    const from = resolveSourceLang(item.from);
    if (!from) {
      out.set(item.key, item.text);
      continue;
    }
    const list = byLang.get(from) ?? [];
    list.push(item);
    byLang.set(from, list);
  }

  await Promise.all(
    [...byLang.entries()].map(async ([from, list]) => {
      const results = await translateForDisplay(
        list.map((i) => ({ text: i.text, from })),
        target,
      );
      list.forEach((item, i) => {
        const translated = results[i];
        out.set(item.key, translated && translated.trim() ? translated : item.text);
      });
    }),
  );
  return out;
}

// Long-text handling: split at paragraph boundaries, pack chunks under the
// sidecar's input limit, translate every chunk, and only return a result when
// ALL chunks succeeded. A partial translation is never shown or cached.
const CHUNK_LIMIT = 4000;

function packChunks(text: string): string[] {
  const paragraphs = text.split(/\n{2,}/);
  const chunks: string[] = [];
  let current = "";
  const pushCurrent = () => {
    if (current.trim()) chunks.push(current.trim());
    current = "";
  };
  for (const p of paragraphs) {
    if (p.length > CHUNK_LIMIT) {
      // a single oversized paragraph: split at sentence boundaries, then
      // hard-split as a last resort (words are never cut mid-word unless one
      // sentence exceeds the whole limit)
      pushCurrent();
      const sentences = p.split(/(?<=[.!?\u2026])\s+/);
      for (const s of sentences) {
        if (s.length > CHUNK_LIMIT) {
          for (let i = 0; i < s.length; i += CHUNK_LIMIT) chunks.push(s.slice(i, i + CHUNK_LIMIT));
          continue;
        }
        if (current.length + s.length + 1 > CHUNK_LIMIT) pushCurrent();
        current = current ? `${current} ${s}` : s;
      }
      pushCurrent();
      continue;
    }
    if (current.length + p.length + 2 > CHUNK_LIMIT) pushCurrent();
    current = current ? `${current}\n\n${p}` : p;
  }
  pushCurrent();
  return chunks;
}

// Translate a long description with context-preserving chunking. Returns the
// fully reassembled translation, or null when ANY chunk failed (the caller
// then shows the original text).
export async function translateLongText(text: string, from: string, lang: string): Promise<string | null> {
  const trimmed = (text ?? "").trim();
  if (!trimmed) return null;
  const source = resolveSourceLang(from);
  if (!source) return null;
  const chunks = packChunks(trimmed);
  const results = await translateForDisplay(chunks.map((c) => ({ text: c, from: source })), lang);
  if (results.some((r) => !r || !r.trim())) return null;
  return chunks.map((_, i) => results[i]!.trim()).join("\n\n");
}

// Descriptive specification values are translated; numbers, units, standards
// and identifier-like tokens stay exactly as captured.
export function specValueTranslatable(v: string): boolean {
  const s = (v ?? "").trim();
  if (!s) return false;
  if (/^[\d\s.,+\/(\u00d7xX°%\-\u2013\u2014)]+$/.test(s)) return false;
  if (/^(IP\s?X?\d\d?|CE|GS|DIN|ISO|EN[\s-]?\d*)$/i.test(s)) return false;
  if (/^[A-Z0-9][A-Z0-9\s.\/\-]{1,15}$/.test(s) && /\d/.test(s)) return false;
  return /[A-Za-z\u00c0-\u017f]{3,}/.test(s);
}

// Convenience wrapper for product-card batches: derives each product's source
// language from its display listing's country storefront.
export async function translateCardDisplay<T extends { erpNumber: string; title: string; listing?: { countryCode: string; promo?: string | null; stockText?: string | null } | null }>(
  rows: T[],
  lang: string,
): Promise<Map<string, { title?: string; promo?: string }>> {
  const items: DisplayItem[] = [];
  for (const r of rows) {
    items.push({ key: `${r.erpNumber}:title`, text: r.title, from: r.listing?.countryCode ?? "" });
    const promo = (r.listing?.promo ?? "").trim();
    if (promo) items.push({ key: `${r.erpNumber}:promo`, text: promo, from: r.listing?.countryCode ?? "" });
  }
  const map = await translateDisplayMap(items, lang);
  const out = new Map<string, { title?: string; promo?: string }>();
  for (const r of rows) {
    const title = map.get(`${r.erpNumber}:title`);
    const promo = map.get(`${r.erpNumber}:promo`);
    const entry: { title?: string; promo?: string } = {};
    if (title && title !== r.title) entry.title = title;
    if (promo && r.listing?.promo && promo !== r.listing.promo) entry.promo = promo;
    out.set(r.erpNumber, entry);
  }
  return out;
}
