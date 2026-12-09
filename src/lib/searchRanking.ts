import type { ParsedQuery, SearchTerm } from "./searchQuery";
import { normalizeTerm } from "./searchQuery";

// Pure relevance scoring for parsed product-search queries.
//
// Weights (starting points, tuned for Lidl catalogue data):
//   exact product title match      100
//   all search terms in title       80
//   each partial title match        25 (capped at 75 so a full-title match
//                                   of fewer terms never beats all-in-title)
//   exact brand match               50
//   product category match          40
//   specification match             30
//   description match               10
//   synonym-only term match          5
//
// A term matched only through one of its synonym/plural/correction variants
// earns the small synonym-only bonus — never the full field weight — so a
// "strimmer" search still ranks a plain "trimmer" title above a
// foreign-language synonym hit. Deterministic tiebreak (applied by the
// caller): lastSeen desc, erpNumber asc.

export const WEIGHTS = {
  exactTitle: 100,
  allTermsInTitle: 80,
  partialTitle: 25,
  partialTitleCap: 75,
  brand: 50,
  category: 40,
  specs: 30,
  description: 10,
  synonymOnly: 5,
} as const;

export type ScoreableProduct = {
  erpNumber: string;
  title: string;
  titleEn?: string | null;
  brandName: string | null;
  brandSlug: string | null;
  category: string | null;
  description: string | null;
  descriptionEn?: string | null;
  specs: string | null;
  specsEn?: string | null;
  lastSeen: Date;
};

const includes = (haystack: string, needle: string) => haystack.length > 0 && haystack.includes(needle);

// A term matches "plainly" when the raw word itself occurs in the field; a
// term matched only through a variant (synonym, plural, correction) is a
// synonym-only match.
function variantHit(field: string, term: SearchTerm): boolean {
  if (term.kind !== "text") return false;
  return term.variants.some((v) => v !== term.raw && includes(field, v));
}

export function relevanceScore(p: ScoreableProduct, parsed: ParsedQuery): number {
  if (!parsed.terms.length) return 0;

  // originals are the source of truth for ranking — stored English columns
  // are legacy overrides and no longer influence relevance
  const originalTitle = normalizeTerm(p.title);
  const brandName = normalizeTerm(p.brandName ?? "");
  const brandSlug = (p.brandSlug ?? "").toLowerCase();
  const category = normalizeTerm(p.category ?? "");
  const specs = normalizeTerm(p.specs ?? "");
  const description = normalizeTerm(p.description ?? "");

  let score = 0;
  if (originalTitle === parsed.normalized) score += WEIGHTS.exactTitle;

  let titleHits = 0;
  let synonymOnlyTerms = 0;
  let brandHit = false;
  let categoryHit = false;
  let specsHit = false;
  let descriptionHit = false;

  for (const term of parsed.terms) {
    const plainTitle = includes(originalTitle, term.raw);
    const plainBrand = includes(brandName, term.raw) || includes(brandSlug, term.raw);
    const plainCategory = includes(category, term.raw);
    const plainSpecs = includes(specs, term.raw);
    const plainDesc = includes(description, term.raw);

    if (plainTitle) {
      titleHits++;
    } else if (variantHit(originalTitle, term)) {
      synonymOnlyTerms++;
    } else if (plainBrand || variantHit(brandName, term)) {
      brandHit = true;
    } else if (plainCategory || variantHit(category, term)) {
      categoryHit = true;
    } else if (plainSpecs || variantHit(specs, term)) {
      specsHit = true;
    } else if (plainDesc || variantHit(description, term)) {
      descriptionHit = true;
    } else {
      // the DB matcher guarantees the term matched somewhere; a term with no
      // JS-visible hit can only be a folding edge case — treat as synonym-only
      synonymOnlyTerms++;
    }
  }

  if (parsed.terms.length && titleHits === parsed.terms.length) score += WEIGHTS.allTermsInTitle;
  else score += Math.min(titleHits * WEIGHTS.partialTitle, WEIGHTS.partialTitleCap);

  if (brandHit) score += WEIGHTS.brand;
  if (categoryHit) score += WEIGHTS.category;
  if (specsHit) score += WEIGHTS.specs;
  if (descriptionHit) score += WEIGHTS.description;

  score += synonymOnlyTerms * WEIGHTS.synonymOnly;
  return score;
}
