import { translateOne } from "./translate";
import { parseQuery } from "./searchQuery";

// Cross-language query support: when a visitor searches in their UI language
// but the catalogue stores original storefront-language text, the query is
// translated into the relevant source languages and used as extra OR branches.
// The original-language search always runs first; translation only kicks in
// when it returned nothing, and a failed/unsupported translation never blocks
// normal search.

const MAX_QUERY_TARGETS = 4;
const QUERY_DEADLINE_MS = 2500;

export type TranslatedQuery = { text: string; to: string };

// Translate the full query (never per product) into each source language.
// Results reuse the persistent TranslationCache; failures are skipped.
export async function translateQueryForSearch(
  q: string,
  fromLang: string,
  sourceLangs: string[],
): Promise<TranslatedQuery[]> {
  const trimmed = q.trim();
  if (!trimmed || trimmed.length > 160) return [];
  // skip pure identifiers/numbers — they match directly in any language
  if (!/[a-zà-ÿ]/i.test(trimmed)) return [];
  const targets = [...new Set(sourceLangs.map((l) => l.toLowerCase()))]
    .filter((l) => /^[a-z]{2,3}$/.test(l) && l !== fromLang && parseQuery(trimmed).terms.length >= 0)
    .slice(0, MAX_QUERY_TARGETS);
  const out: TranslatedQuery[] = [];
  const seen = new Set<string>([trimmed.toLowerCase()]);
  for (const to of targets) {
    const res = await translateOne(trimmed, fromLang, to, { deadlineMs: QUERY_DEADLINE_MS });
    const text = res.result?.trim();
    if (!text) continue;
    if (res.status !== "ok" && res.status !== "cache") continue;
    const key = text.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ text, to });
    if (out.length >= MAX_QUERY_TARGETS) break;
  }
  return out;
}
