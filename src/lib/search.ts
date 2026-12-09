import type { Prisma } from "@prisma/client";
import { parseQuery } from "./searchQuery";
import type { ParsedQuery } from "./searchQuery";

// Search orchestration entry point. Query parsing/normalization lives in
// searchQuery.ts, synonyms in searchSynonyms.ts, relevance scoring in
// searchRanking.ts; the actual matcher used by every catalogue page is
// searchCondition() in filters.ts (AND across parsed terms).

export { parseQuery, variantsFor, tokenize, normalizeTerm, foldAccents, suggestCorrection } from "./searchQuery";
// `tokenize` is kept for compatibility; new code should use parseQuery().
export type { ParsedQuery, SearchTerm, TermKind } from "./searchQuery";

// Field list for text terms (original source-language fields only); brand
// terms additionally match brandSlug, every term also matches structured
// attribute names/values.
const TERM_FIELDS = ["title", "brandName", "description", "specs", "category"] as const;

function termCondition(term: ParsedQuery["terms"][number]): Prisma.ProductWhereInput {
  const fields: string[] = [...TERM_FIELDS];
  if (term.kind === "brand") fields.push("brandSlug");
  return {
    OR: term.variants.flatMap(
      (v): Prisma.ProductWhereInput[] => [
        ...fields.map((f) => ({ [f]: { contains: v } })),
        {
          attributes: {
            some: {
              OR: [{ attribute: { name: { contains: v } } }, { valueText: { contains: v } }],
            },
          },
        },
      ],
    ),
  };
}

// AND-of-terms matcher: every parsed term must match the product (each term
// through OR over its variants across fields). Identifiers are handled by
// filters.ts alongside this.
export function buildWhereForSearch(q: string | undefined): Prisma.ProductWhereInput | undefined {
  if (!q) return undefined;
  const parsed = parseQuery(q);
  if (!parsed.terms.length) return undefined;
  return { AND: parsed.terms.map(termCondition) };
}

// ParkPrice-style price filter: "<100", ">50", "<=100", ">=50", exact "99", or range "20-80".
export function parsePriceOp(s: string | string[] | undefined): { min?: number; max?: number } | undefined {
  const raw = Array.isArray(s) ? s[0] : s;
  if (!raw) return undefined;
  const t = raw.replace(/€|\bEUR\b|\s/g, "");
  const single = t.match(/^(<=|>=|<|>)?(\d+(?:[.,]\d+)?)$/);
  if (single) {
    const v = parseFloat(single[2].replace(",", "."));
    switch (single[1]) {
      case "<":
        return { max: v - 0.0001 };
      case "<=":
        return { max: v };
      case ">":
        return { min: v + 0.0001 };
      case ">=":
        return { min: v };
      default:
        return { min: v - 0.0001, max: v };
    }
  }
  const range = t.match(/^(\d+(?:[.,]\d+)?)-(\d+(?:[.,]\d+)?)$/);
  if (range) return { min: parseFloat(range[1].replace(",", ".")), max: parseFloat(range[2].replace(",", ".")) };
  return undefined;
}

export function one(sp: Record<string, string | string[] | undefined>, key: string): string | undefined {
  const v = sp[key];
  return Array.isArray(v) ? v[0] : v;
}

export function many(sp: Record<string, string | string[] | undefined>, key: string): string[] {
  const v = sp[key];
  if (!v) return [];
  return (Array.isArray(v) ? v : [v]).flatMap((x) => x.split(",")).filter(Boolean);
}
