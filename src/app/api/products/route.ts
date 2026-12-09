import { NextRequest, NextResponse } from "next/server";
import { parseFilters, resolveFilterSlugs, runProductQuery, getFacets, rollUpTree } from "@/lib/filters";
import { clientIpFromHeaders, hit, limited429 } from "@/lib/ratelimit";

export async function GET(req: NextRequest) {
  const limit = hit(`api:products:${clientIpFromHeaders(req.headers)}`, 120, 60_000);
  if (!limit.ok) return limited429(limit);

  const sp: Record<string, string> = {};
  for (const [k, v] of req.nextUrl.searchParams.entries()) {
    if (k.length > 40 || v.length > 200) continue;
    sp[k] = sp[k] ? `${sp[k]},${v}` : v;
  }

  const filters = await resolveFilterSlugs(parseFilters(sp));
  if (filters.brandSlugs.length && !(filters.brandIdsResolved ?? []).length) {
    return NextResponse.json({ error: "unknown brand" }, { status: 400 });
  }

  const [result, facets] = await Promise.all([runProductQuery(filters), getFacets(filters)]);
  const brandCounts = rollUpTree(facets.brands);

  return NextResponse.json({
    total: result.total,
    page: result.page,
    totalPages: result.totalPages,
    filters: {
      q: filters.q ?? null,
      brands: filters.brandSlugs,
      categories: filters.categorySlugs,
      countries: filters.countries,
      minPrice: filters.minPrice ?? null,
      maxPrice: filters.maxPrice ?? null,
      offer: filters.offer ?? null,
      availability: filters.availability,
      sort: filters.sort,
    },
    facets: {
      brands: facets.brands.map((b) => ({ slug: b.slug, name: b.name, parentId: b.parentId, count: b.parentId ? b.count : brandCounts.get(b.id) ?? b.count })),
      countries: facets.countries,
      priceMin: facets.priceMin,
      priceMax: facets.priceMax,
    },
    products: result.products.map((p) => ({
      erpNumber: p.erpNumber,
      title: p.titleEn ?? p.title,
      titleOriginal: p.title,
      brandName: p.brandName,
      listing: p.listing
        ? {
            country: p.listing.countryCode,
            price: p.listing.currentPrice,
            priceEur: p.listing.currentPriceEur,
            oldPrice: p.listing.oldPrice,
            oldPriceEur: p.listing.oldPriceEur,
            currency: p.listing.currency,
            stockOk: p.listing.stockOk,
            online: p.listing.online,
            promo: p.listing.promo,
          }
        : null,
    })),
  });
}
