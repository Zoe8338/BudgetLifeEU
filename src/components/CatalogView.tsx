import Link from "next/link";
import { Suspense } from "react";
import {
  parseFilters,
  resolveFilterSlugs,
  runProductQuery,
  getFacets,
  rollUpTree,
  getFilterableAttributes,
  getTextAttributeOptions,
  AVAILABILITY_LABELS,
  PAGE_SIZES,
  type RawParams,
  type ProductFilters,
} from "@/lib/filters";
import { countryFlag } from "@/lib/format";
import { fmtEur, fmtLocal } from "@/lib/fx";
import { fmtDate } from "@/lib/format";
import { ProductCard } from "@/components/ProductCard";
import { productImageSrcs } from "@/lib/images";
import { CheckboxGroup, ParamSelect, ViewToggle, FilterButton, type GroupOption } from "@/components/Filters";
import { PageNumbers } from "@/components/Pager";
import { parseQuery, suggestionQuery } from "@/lib/searchQuery";
import { displayLang, translateCardDisplay } from "@/lib/display";
import { RETAILER_LABELS } from "@/lib/retailers/catalog";

// Shared catalogue view: one filtering implementation used by /products and
// the dedicated brand/category pages. All state lives in the URL.

type Preset = { brandSlug?: string; categorySlug?: string; heading?: string; intro?: string };

const SORTS: { value: string; label: string }[] = [
  { value: "relevance", label: "Recently updated" },
  { value: "newest", label: "Newest" },
  { value: "price-asc", label: "Price: low to high" },
  { value: "price-desc", label: "Price: high to low" },
  { value: "discount", label: "Largest discount" },
  { value: "name-asc", label: "Name A–Z" },
  { value: "name-desc", label: "Name Z–A" },
  { value: "tracked", label: "Most tracked" },
];

function fmtEurShort(n: number): string {
  if (n >= 1000) return `€${Math.round(n).toLocaleString("en")}`;
  return `€${n.toFixed(2).replace(/\.00$/, "")}`;
}

function buildQs(base: RawParams, overrides: Record<string, string | string[] | undefined | null>): string {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries({ ...base, ...overrides })) {
    if (v == null) continue;
    for (const item of Array.isArray(v) ? v : [v]) if (item) p.append(k, item);
  }
  const s = p.toString();
  return s ? `/products?${s}` : "/products";
}

function Chip({ label, href }: { label: string; href: string }) {
  return (
    <Link className="chip" href={href} title={`Remove filter: ${label}`}>
      {label} <span aria-hidden>×</span>
    </Link>
  );
}

export async function CatalogView({ searchParams, preset }: { searchParams: RawParams; preset?: Preset }) {
  const merged: RawParams = { ...searchParams };
  // preset only applies when the URL doesn't override it (users can widen the
  // selection from a brand/category page via the checkboxes)
  if (preset?.brandSlug && !merged.brand) merged.brand = preset.brandSlug;
  if (preset?.categorySlug && !merged.category) merged.category = preset.categorySlug;

  const filters = { ...(await resolveFilterSlugs(parseFilters(merged))), uiLang: await displayLang() };
  const [result, facets] = await Promise.all([runProductQuery(filters), getFacets(filters)]);
  // on-demand display translation for this page's cards (batched, cached,
  // falls back to the original Lidl text per item)
  const lang = await displayLang();
  const displayMap = await translateCardDisplay(
    result.products.map((p) => ({ erpNumber: p.erpNumber, title: p.title, listing: p.listing })),
    lang,
  );
  const attributes = await getFilterableAttributes(filters.categoryIdsResolved ?? []);
  const textAttrOptions = await getTextAttributeOptions(
    attributes.filter((a) => a.dataType === "text").map((a) => a.id),
  );

  const brandById = new Map(facets.brands.map((b) => [b.id, b]));
  const brandCounts = rollUpTree(facets.brands);
  const catCounts = rollUpTree(facets.categories);

  const selectedBrands = new Set(filters.brandSlugs);
  const selectedCats = new Set(filters.categorySlugs);
  const selectedCountries = new Set(filters.countries);
  const selectedRetailers = new Set(filters.retailers);

  // tree order: each parent first, its sub-brands indented directly beneath
  // it, families sorted by rolled-up product count
  const treeSort = <T extends { id: number; parentId: number | null; count: number }>(counts: Map<number, number>) =>
    (a: T, b: T) =>
      (a.parentId ?? a.id) - (b.parentId ?? b.id) ||
      (a.parentId ? 1 : 0) - (b.parentId ? 1 : 0) ||
      (b.parentId ? b.count : counts.get(b.id) ?? b.count) - (a.parentId ? a.count : counts.get(a.id) ?? a.count);

  const brandOptions: GroupOption[] = facets.brands
    .slice()
    .sort(treeSort(brandCounts))
    .map((b) => ({
      value: b.slug,
      label: b.parentId ? `↳ ${b.name}` : b.name,
      count: b.parentId ? b.count : brandCounts.get(b.id) ?? b.count,
      depth: b.parentId ? 1 : 0,
      selected: selectedBrands.has(b.slug),
    }));

  const catOptions: GroupOption[] = facets.categories
    .slice()
    .sort(treeSort(catCounts))
    .map((c) => ({
      value: c.slug,
      label: c.parentId ? `↳ ${c.name}` : c.name,
      count: c.parentId ? c.count : catCounts.get(c.id) ?? c.count,
      depth: c.parentId ? 1 : 0,
      selected: selectedCats.has(c.slug),
    }));

  const countryNames = new Map([
    ["DE", "Germany"],
    ["AT", "Austria"],
    ["FR", "France"],
    ["IT", "Italy"],
    ["ES", "Spain"],
    ["PT", "Portugal"],
    ["NL", "Netherlands"],
    ["BE", "Belgium"],
    ["PL", "Poland"],
    ["CZ", "Czechia"],
    ["SK", "Slovakia"],
    ["HU", "Hungary"],
    ["RO", "Romania"],
    ["BG", "Bulgaria"],
    ["GR", "Greece"],
    ["IE", "Ireland"],
    ["HR", "Croatia"],
    ["SI", "Slovenia"],
    ["FI", "Finland"],
    ["SE", "Sweden"],
    ["DK", "Denmark"],
    ["LT", "Lithuania"],
    ["LV", "Latvia"],
    ["EE", "Estonia"],
    ["CY", "Cyprus"],
    ["LU", "Luxembourg"],
    ["MT", "Malta"],
    ["CH", "Switzerland"],
    ["GB", "United Kingdom"],
    ["MD", "Moldova"],
    ["UA", "Ukraine"],
  ]);
  const countryOptions: GroupOption[] = facets.countries.map((c) => ({
    value: c.code,
    label: `${countryFlag(c.code)} ${countryNames.get(c.code) ?? c.code}`,
    count: c.count,
    selected: selectedCountries.has(c.code),
  }));
  const retailerOptions: GroupOption[] = facets.retailers.map((r) => ({
    value: r.code,
    label: RETAILER_LABELS[r.code],
    count: r.count,
    selected: selectedRetailers.has(r.code),
  }));

  // ---------- active filter chips ----------
  const suggestion = filters.q ? suggestionQuery(parseQuery(filters.q)) : null;
  const drop = (overrides: Record<string, string | string[] | null>) =>
    buildQs(merged, { page: null, ...overrides });
  const dropValue = (key: string, value: string) =>
    drop({ [key]: ((merged[key] as string | string[] | undefined) ?? "").toString().split(",").filter((v) => v && v !== value) });

  const chips: { label: string; href: string }[] = [];
  if (filters.q) chips.push({ label: `“${filters.q}”`, href: drop({ q: null }) });
  if (filters.code) chips.push({ label: `ERP ${filters.code}`, href: drop({ code: null }) });
  if (filters.identifier) chips.push({ label: `ID ${filters.identifier}`, href: drop({ id: null }) });
  for (const slug of filters.brandSlugs) {
    const b = facets.brands.find((x) => x.slug === slug);
    chips.push({ label: b?.name ?? slug, href: dropValue("brand", slug) });
  }
  for (const slug of filters.categorySlugs) {
    const c = facets.categories.find((x) => x.slug === slug);
    chips.push({ label: c?.name ?? slug, href: dropValue("category", slug) });
  }
  for (const cc of filters.countries) {
    chips.push({ label: `${countryFlag(cc)} ${countryNames.get(cc) ?? cc}`, href: dropValue("country", cc) });
  }
  for (const retailer of filters.retailers) {
    chips.push({ label: RETAILER_LABELS[retailer], href: dropValue("retailer", retailer) });
  }
  if (filters.minPrice != null || filters.maxPrice != null) {
    const label =
      filters.minPrice != null && filters.maxPrice != null
        ? `${fmtEurShort(filters.minPrice)}–${fmtEurShort(filters.maxPrice)}`
        : filters.minPrice != null
          ? `from ${fmtEurShort(filters.minPrice)}`
          : `under ${fmtEurShort(filters.maxPrice!)}`;
    chips.push({ label, href: drop({ minPrice: null, maxPrice: null, price: null }) });
  }
  if (filters.offer) chips.push({ label: filters.offer === "yes" ? "On offer" : "Not on offer", href: drop({ offer: null }) });
  if (filters.availability !== "listed")
    chips.push({ label: AVAILABILITY_LABELS[filters.availability], href: drop({ availability: null }) });
  if (filters.countryMode === "all" && filters.countries.length > 1)
    chips.push({ label: "in all selected countries", href: drop({ match: null }) });
  for (const af of filters.attributes) {
    const def = attributes.find((a: { id: number }) => a.id === af.attributeId);
    const label =
      af.equals != null
        ? `${def?.name ?? `#${af.attributeId}`}: ${af.equals ? "yes" : "no"}`
        : af.values?.length
          ? `${def?.name ?? `#${af.attributeId}`}: ${af.values.join(", ")}`
          : `${def?.name ?? `#${af.attributeId}`}: ${af.min != null ? fmtEurShort(af.min).replace("€", "") : "0"}–${af.max != null ? fmtEurShort(af.max).replace("€", "") : "∞"}${def?.unit ? ` ${def.unit}` : ""}`;
    chips.push({ label, href: drop({ [`amin-${af.attributeId}`]: null, [`amax-${af.attributeId}`]: null, [`aval-${af.attributeId}`]: null }) });
  }

  const stateParams = (): RawParams => ({
    q: filters.q,
    code: filters.code,
    id: filters.identifier,
    brand: filters.brandSlugs,
    category: filters.categorySlugs,
    country: filters.countries,
    retailer: filters.retailers,
    match: filters.countryMode === "all" ? "all" : undefined,
    minPrice: filters.minPrice != null ? String(filters.minPrice) : undefined,
    maxPrice: filters.maxPrice != null ? String(filters.maxPrice) : undefined,
    offer: filters.offer,
    availability: filters.availability !== "listed" ? filters.availability : undefined,
    sort: filters.sort !== "relevance" ? filters.sort : undefined,
    ps: String(filters.pageSize),
    view: (merged.view as string) || undefined,
  });

  const attrValue = (id: number, kind: "min" | "max" | "val") => {
    const af = filters.attributes.find((a) => a.attributeId === id);
    if (!af) return "";
    if (kind === "min") return af.min != null ? String(af.min) : "";
    if (kind === "max") return af.max != null ? String(af.max) : "";
    if (af.equals != null) return af.equals ? "yes" : "no";
    return af.values?.join(",") ?? "";
  };

  const panel = (
    <>
      <CheckboxGroup name="brand" title="Brand" options={brandOptions} searchable />
      <CheckboxGroup name="category" title="Category" options={catOptions} searchable />
      {retailerOptions.length ? <CheckboxGroup name="retailer" title="Retailer" options={retailerOptions} searchable /> : null}
      {countryOptions.length ? <CheckboxGroup name="country" title="Country" options={countryOptions} searchable /> : null}
      <fieldset className="facet-group">
        <legend>Price (EUR)</legend>
        {facets.priceMin != null && facets.priceMax != null && facets.priceMax > facets.priceMin ? (
          <div className="facet-hint">
            {fmtEurShort(facets.priceMin)} – {fmtEurShort(facets.priceMax)}
          </div>
        ) : null}
        <div className="facet-range">
          <input type="number" name="minPrice" min="0" step="0.01" placeholder="Min" defaultValue={filters.minPrice ?? ""} aria-label="Minimum price in EUR" />
          <span>–</span>
          <input type="number" name="maxPrice" min="0" step="0.01" placeholder="Max" defaultValue={filters.maxPrice ?? ""} aria-label="Maximum price in EUR" />
        </div>
      </fieldset>
      <fieldset className="facet-group">
        <legend>Promotions</legend>
        <ParamSelect
          name="offer"
          value={filters.offer ?? ""}
          options={[
            { value: "", label: "Any" },
            { value: "yes", label: "On offer" },
            { value: "no", label: "Not on offer" },
          ]}
        />
      </fieldset>
      <fieldset className="facet-group">
        <legend>Availability</legend>
        <ParamSelect
          name="availability"
          value={filters.availability}
          options={(Object.keys(AVAILABILITY_LABELS) as (keyof typeof AVAILABILITY_LABELS)[]).map((k) => ({
            value: k,
            label: AVAILABILITY_LABELS[k],
          }))}
        />
        {filters.countries.length > 1 ? (
          <ParamSelect
            name="match"
            value={filters.countryMode}
            options={[
              { value: "any", label: "In any selected country" },
              { value: "all", label: "In all selected countries" },
            ]}
          />
        ) : null}
      </fieldset>
      {attributes.length ? (
        <fieldset className="facet-group">
          <legend>Technical</legend>
          {attributes.map((a) => (
            <div key={a.id} className="facet-attr">
              <span className="facet-attr-name">
                {a.name}
                {a.unit ? ` (${a.unit})` : ""}
              </span>
              {a.dataType === "number" ? (
                <div className="facet-range">
                  <input type="number" name={`amin-${a.id}`} step="any" placeholder="Min" defaultValue={attrValue(a.id, "min")} aria-label={`${a.name} minimum`} />
                  <span>–</span>
                  <input type="number" name={`amax-${a.id}`} step="any" placeholder="Max" defaultValue={attrValue(a.id, "max")} aria-label={`${a.name} maximum`} />
                </div>
              ) : a.dataType === "boolean" ? (
                <select name={`aval-${a.id}`} defaultValue={attrValue(a.id, "val")} aria-label={a.name}>
                  <option value="">Any</option>
                  <option value="yes">Yes</option>
                  <option value="no">No</option>
                </select>
              ) : (textAttrOptions.get(a.id)?.length ?? 0) > 0 ? (
                <select name={`aval-${a.id}`} defaultValue={attrValue(a.id, "val")} aria-label={a.name}>
                  <option value="">Any</option>
                  {textAttrOptions.get(a.id)!.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.value} ({o.count})
                    </option>
                  ))}
                </select>
              ) : (
                <input type="text" name={`aval-${a.id}`} defaultValue={attrValue(a.id, "val")} placeholder="comma-separated values" aria-label={a.name} />
              )}
            </div>
          ))}
        </fieldset>
      ) : null}
      <div className="facet-actions">
        <button className="button" type="submit">
          Apply
        </button>
        <Link className="button ghost" href={preset?.brandSlug ? `/products?brand=${preset.brandSlug}` : preset?.categorySlug ? `/products?category=${preset.categorySlug}` : "/products"}>
          Clear all
        </Link>
      </div>
    </>
  );

  const view = merged.view === "table" ? "table" : "cards";
  const ps = String(filters.pageSize);

  return (
    <div>
      <h1 style={{ margin: "24px 0 4px" }}>{preset?.heading ?? "Products"}</h1>
      <p style={{ color: "var(--muted)" }}>
        {result.total} product{result.total === 1 ? "" : "s"}
        {filters.countries.length ? ` with a listing in ${filters.countries.join(", ").toUpperCase()}` : ""}.{" "}
        {preset?.intro ?? "Prices are EUR-normalised per country listing; the local shop currency is shown alongside."}
      </p>

      <div className="pp-bar">
        <form method="get" action="/products" className="pp-search">
          {Object.entries(stateParams())
            .filter(([k]) => !["q", "code", "id"].includes(k))
            .map(([k, v]) =>
              v == null ? null : Array.isArray(v) ? (
                v.map((x) => <input key={`${k}-${x}`} type="hidden" name={k} value={x} />)
              ) : (
                <input key={k} type="hidden" name={k} value={v} />
              ),
            )}
          <input type="search" name="q" placeholder="Search name, brand, description, ERP or IAN…" defaultValue={filters.q || ""} aria-label="Search" maxLength={120} />
          <button type="submit" className="pp-btn" aria-label="Search">
            <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor" aria-hidden>
              <path d="M11.7 10.3a6 6 0 1 0-1.4 1.4l3.5 3.5 1.4-1.4zM6.5 10.5a4 4 0 1 1 0-8 4 4 0 0 1 0 8" />
            </svg>
          </button>
        </form>
        <Suspense fallback={null}>
          <ParamSelect name="sort" value={filters.sort} options={SORTS} />
          <ViewToggle view={view as "table" | "cards"} />
          <ParamSelect
            name="ps"
            value={ps}
            options={PAGE_SIZES.map((v) => ({ value: String(v), label: String(v) }))}
          />
        </Suspense>
      </div>

      {/* mobile: the exact same filter panel behind the filter button, at the
          top of the page where it is actually reachable */}
      <div className="mobile-filter-bar">
        <Suspense fallback={null}>
          <FilterButton active={chips.length} resetParams={["page"]}>
            {panel}
          </FilterButton>
        </Suspense>
      </div>

      {chips.length ? (
        <div className="chip-row">
          {chips.map((c) => (
            <Chip key={c.label + c.href} label={c.label} href={c.href} />
          ))}
          <Link className="chip chip-clear" href={preset?.brandSlug ? `/products?brand=${preset.brandSlug}` : preset?.categorySlug ? `/products?category=${preset.categorySlug}` : "/products"}>
            Clear all
          </Link>
        </div>
      ) : null}

      {suggestion ? (
        <div className="chip-row">
          <Link className="chip" href={drop({ q: suggestion })}>
            Did you mean “{suggestion}”?
          </Link>
        </div>
      ) : null}

      <div className="catalog-layout">
        <aside className="catalog-side">
          <form method="get" action="/products" className="filter-panel">
            {Object.entries(stateParams())
              .filter(([k]) => !["brand", "category", "country", "retailer", "minPrice", "maxPrice", "offer", "availability", "match"].includes(k) && !k.startsWith("a"))
              .map(([k, v]) =>
                v == null ? null : Array.isArray(v) ? (
                  v.map((x) => <input key={`${k}-${x}`} type="hidden" name={k} value={x} />)
                ) : (
                  <input key={k} type="hidden" name={k} value={v} />
                ),
              )}
            {panel}
          </form>
        </aside>

        <div className="catalog-main">
          {result.total === 0 ? (
            <div className="empty">
              No products match these filters. Try removing a filter, broadening the price range, or fewer search
              words — the search requires every word to match, also understands German, French, Spanish, Italian
              and Portuguese terms, and corrects small typos.
            </div>
          ) : view === "cards" ? (
            <div className="grid">
              {result.products.map((p) => (
                <ProductCard
                  key={p.erpNumber}
                  product={{ ...p, imageSrcs: productImageSrcs(p) }}
                  listing={p.listing ? { ...p.listing, stockOk: p.listing.stockOk } : undefined}
                  titleDisplay={displayMap.get(p.erpNumber)?.title}
                  promoDisplay={displayMap.get(p.erpNumber)?.promo}
                />
              ))}
            </div>
          ) : (
            <div className="table-scroll">
              <table className="prices pp-table">
                <thead>
                  <tr>
                    <th>Image</th>
                    <th>Code</th>
                    <th>Name</th>
                    <th>Brand</th>
                    <th>Price (EUR)</th>
                    <th>Local</th>
                    <th>Country</th>
                    <th>Date</th>
                  </tr>
                </thead>
                <tbody>
                  {result.products.map((p) => (
                    <tr key={p.erpNumber}>
                      <td>
                        {p.imageUrl ? (
                          <img src={productImageSrcs(p)[0]} alt="" loading="lazy" style={{ width: 44, height: 44, objectFit: "contain" }} />
                        ) : null}
                      </td>
                      <td className="pp-code">
                        <Link href={`/products/${p.erpNumber}`}>{p.erpNumber}</Link>
                      </td>
                      <td className="pp-name">
                        <Link href={`/products/${p.erpNumber}`}>{displayMap.get(p.erpNumber)?.title ?? p.title}</Link>
                      </td>
                      <td>{p.brandName || p.brandSlug || ""}</td>
                      <td className="cell-eur">{p.listing?.currentPriceEur != null ? fmtEur(p.listing.currentPriceEur) : "—"}</td>
                      <td className="cell-local">
                        {p.listing && p.listing.currency && p.listing.currency !== "EUR" && p.listing.currentPrice != null
                          ? fmtLocal(p.listing.currentPrice, p.listing.currency)
                          : ""}
                      </td>
                      <td>{p.listing ? `${countryFlag(p.listing.countryCode)} ${p.listing.countryCode}` : ""}</td>
                      <td>{fmtDate(p.lastSeen)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <div className="pager">
            {result.page > 1 ? (
              <Link className="button ghost" href={buildQs(merged, { ...stateParams(), page: String(result.page - 1) })}>
                ‹ Previous
              </Link>
            ) : null}
            <PageNumbers page={result.page} totalPages={result.totalPages} href={(n) => buildQs(merged, { ...stateParams(), page: String(n) })} />
            <span style={{ alignSelf: "center", color: "var(--muted)", fontSize: 13 }}>
              Page {result.page} / {result.totalPages}
            </span>
            {result.page < result.totalPages ? (
              <Link className="button ghost" href={buildQs(merged, { ...stateParams(), page: String(result.page + 1) })}>
                Next ›
              </Link>
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );
}
