# Product search — architecture & overhaul notes

## 1. Audit of the previous implementation (pre-overhaul)

### Architecture
- `src/lib/search.ts` — multilingual synonym dictionary, `variantsFor(token)`
  (token + synonyms + brand aliases + plural/singular forms, capped at 12),
  `tokenize()` (split on whitespace/`,;+&`, max 8 tokens), the legacy
  `price=<op>` parser and `buildWhereForSearch()` (AND per token — dead code,
  nothing called it).
- `src/lib/filters.ts` — the single reusable filtering service used by
  `/products`, `/brand/[slug]`, `/category/[slug]`, `/deals`, `/new` and
  `GET /api/products`. `searchCondition()` inside it is the **actual** search
  matcher. Pagination, facets, attribute filters, country/price/offer/availability
  scoping and price/discount sorting all live here and run in the database.
- `src/components/CatalogView.tsx` — server-rendered search box (plain GET
  form, `q` param, max 120 chars) + result count + filter chips. No
  autocomplete component existed.

### Matching behaviour (the bug)
`searchCondition()` built one OR-group per query token (variants × fields:
title, titleEn, brandName, description, descriptionEn) and joined all groups
under a **single top-level `OR`**:

```
(title contains 12v OR title contains "12 v" OR …)
OR
(title contains trimmer OR rasentrimmer OR …)
```

So `12V trimmer` returned every product containing *either* term as equally
relevant — the OR semantics also made synonym expansion broaden the query
further instead of staying inside its own term.

### Other shortcomings
- "Relevance" sort was literally `ORDER BY lastSeen DESC` — no scoring existed.
- Description matches ranked the same as title matches (no ranking at all).
- No voltage/spec normalization ("12 V", "12 volt", "12v" were three different
  substring probes; "12 v" could even match "112 volts").
- No typo tolerance, no phrase handling, no "did you mean".
- Brand slugs (`parkside-performance`) were never matched; categories and
  spec text (`specs`/`specsEn`) were not searched.

## 2. FTS5 evaluation

Prisma 6's bundled SQLite is 3.46.0 and **does** include FTS5 (verified with a
live `CREATE VIRTUAL TABLE … USING fts5` through `prisma.$executeRawUnsafe`).

FTS5 was evaluated and **not** adopted, for architectural reasons:

1. BudgetLife.eu's filtering is composed by Prisma (`buildProductWhere`): recursive
   brand/category scopes, per-listing country+price+offer+availability
   conditions, `countryMode=all` cross-joins, attribute filters, facet counts.
   Ranking with FTS5 `bm25()` would require either re-implementing all of that
   in raw SQL or round-tripping potentially thousands of erpNumbers between
   the FTS index and Prisma on every request.
2. Keeping an external-content FTS index in sync across the many write paths
   (crawler upserts, ParkPrice import, admin edits, reconcile, prune) needs
   SQLite triggers that cannot reproduce the application-side normalization
   (voltage folding, synonym vocabulary), producing a permanently inconsistent
   index for exactly the queries that matter most.
3. Catalogue size is ~10⁴ products; the AND-of-terms matcher narrows candidates
   before ranking, so in-JS scoring over the capped candidate set is fast and
   deterministic.

The implemented alternative keeps everything in Prisma and adds a capped
relevance pass that mirrors the existing `priceSortedPage()` pattern
(candidate erpNumbers computed first, page rows fetched afterwards).

## 3. Current architecture (post-overhaul)

- `src/lib/searchSynonyms.ts` — the synonym/category dictionary (single
  maintainable source: term → list of multilingual variants).
- `src/lib/searchQuery.ts` — pure query layer:
  - `normalizeTerm()`: lower-case, Unicode accent folding, whitespace collapse,
    `%`/`_` stripped (LIKE wildcards), punctuation split.
  - `parseQuery(q)` → `{ terms, brandSlugs, suggestions, queryNorm }`:
    quoted phrases become phrase terms; brand phrases are recognised from the
    existing `BRANDS` catalog (`src/lib/lidl/catalog.ts`, no duplicate source
    of truth); voltages are normalized dynamically (`12 V`, `12 volt`, `12v`
    → one term with variants `12v`, `12 v`, `12 volt`, `12 volts` — different
    voltages stay distinct); remaining words expand through the synonym
    dictionary; unknown words get a conservative typo correction (unique
    Levenshtein neighbour in the dictionary vocabulary only — never applied to
    digit-containing tokens like voltages).
- `src/lib/searchRanking.ts` — pure scoring:
  exact-title 100 · all terms in title 80 · brand 50 · category 40 ·
  specs 30 · description 10 · synonym-only 5; deterministic tiebreak
  (lastSeen desc, erpNumber asc).
- `src/lib/filters.ts` — `searchCondition()` now ANDs the parsed terms (each
  term = OR over its variants × searchable fields, so synonyms stay inside
  their term); `runProductQuery()` ranks `relevance`-sorted searches via
  `relevanceSortedPage()` (candidates capped at `RELEVANCE_SCAN_CAP`).
- Identifier/code search (ERP, IAN) is unchanged and still outranks text.

### Matching fields per term
`title`, `titleEn`, `brandName`, `brandSlug`, `category`,
`description`, `descriptionEn`, `specs`, `specsEn`.

## 4. Limitations
- Substring matching is case-insensitive for ASCII only (SQLite LIKE);
  accented query words need the accented form (the synonym dictionary stores
  accented variants where they matter).
- No autocomplete component existed, so none was added; "did you mean"
  suggestions appear on result pages when a confident correction exists.
- Relevance ranking sees at most the newest `RELEVANCE_SCAN_CAP` (10 000)
  candidates; broader sets are cut deterministically by recency.
- SQLite `LIKE` cannot use an index for `%term%` contains; the AND matcher
  scans the catalogue per term (~10⁴ rows — cheap at the current scale; FTS5
  remains the upgrade path if the catalogue grows by orders of magnitude).
