import { prisma } from "./db.ts";
import { COUNTRIES } from "./lidl/catalog.ts";

// Catalogue diagnostics: distinguishes a filtering bug from missing crawler
// data by reporting the actual shape of Product/Listing/Country data.

export type Diagnostics = {
  totalProducts: number;
  productsWithListings: number;
  productsWithoutListings: number;
  totalListings: number;
  listingsWithPrice: number;
  listingsMissingPrice: number;
  listingsWithEurPrice: number;
  listingsMissingEurPrice: number;
  perCountry: { code: string; name: string; listings: number; uniqueProducts: number; missingPrice: number }[];
  invalidCountryCodes: string[];
  productsMultiCountry: number;
  duplicateProductCountry: number;
  productsWithoutBrand: number;
  productsWithUnknownBrandLabel: { slug: string; count: number }[];
  productsWithoutCategory: number;
  removedProducts: number;
  crawlerStaleProducts: number;
};

const KNOWN_CODES = new Set(COUNTRIES.map((c) => c.code));

export async function getDiagnostics(): Promise<Diagnostics> {
  const [
    totalProducts,
    removedProducts,
    productsWithListings,
    totalListings,
    listingsWithPrice,
    listingsWithEurPrice,
    perCountryRows,
    invalidRows,
    multiCountryRows,
    dupRows,
    productsWithoutBrand,
    unknownBrandRows,
    productsWithoutCategory,
  ] = await Promise.all([
    prisma.product.count({ where: { removed: false } }),
    prisma.product.count({ where: { removed: true } }),
    prisma.product.count({ where: { removed: false, listings: { some: {} } } }),
    prisma.listing.count(),
    prisma.listing.count({ where: { currentPrice: { not: null } } }),
    prisma.listing.count({ where: { currentPriceEur: { not: null } } }),
    prisma.listing.groupBy({ by: ["countryCode"], _count: { _all: true }, where: { product: { removed: false } } }),
    prisma.listing.groupBy({ by: ["countryCode"], _count: { _all: true } }),
    prisma.listing.groupBy({ by: ["erpNumber"], _count: { _all: true }, where: { product: { removed: false } }, having: { countryCode: { _count: { gte: 2 } } } }),
    // the @@unique([erpNumber, countryCode]) constraint makes true duplicates
    // impossible; this check verifies the invariant still holds after merges
    prisma.$queryRaw<{ erpNumber: string; countryCode: string; n: number }[]>`
      SELECT erpNumber, countryCode, COUNT(*) as n FROM Listing GROUP BY erpNumber, countryCode HAVING n > 1 LIMIT 20
   `,
    prisma.product.count({ where: { removed: false, brandId: null } }),
    prisma.product.groupBy({ by: ["brandSlug"], _count: { _all: true }, where: { removed: false, brandId: null, brandSlug: { not: null } } }),
    prisma.product.count({ where: { removed: false, categories: { none: {} } } }),
  ]);

  const missingPriceRows = await prisma.listing.groupBy({
    by: ["countryCode"],
    _count: { _all: true },
    where: { currentPrice: null },
  });

  const names = new Map(COUNTRIES.map((c) => [c.code, c.name]));
  const perCountry = perCountryRows
    .map((r) => ({
      code: r.countryCode,
      name: names.get(r.countryCode) ?? r.countryCode,
      listings: r._count._all,
      uniqueProducts: r._count._all, // unique (product, country) by constraint
      missingPrice: missingPriceRows.find((m) => m.countryCode === r.countryCode)?._count._all ?? 0,
    }))
    .sort((a, b) => b.listings - a.listings);

  const staleCutoff = new Date(Date.now() - 60 * 24 * 3600 * 1000);
  const crawlerStaleProducts = await prisma.product.count({ where: { removed: false, lastSeen: { lt: staleCutoff } } });

  return {
    totalProducts,
    removedProducts,
    productsWithListings,
    productsWithoutListings: totalProducts - productsWithListings,
    totalListings,
    listingsWithPrice,
    listingsMissingPrice: totalListings - listingsWithPrice,
    listingsWithEurPrice,
    listingsMissingEurPrice: listingsWithPrice - listingsWithEurPrice,
    perCountry,
    invalidCountryCodes: invalidRows.map((r) => r.countryCode).filter((cc) => !KNOWN_CODES.has(cc)),
    productsMultiCountry: multiCountryRows.length,
    duplicateProductCountry: dupRows.length,
    productsWithoutBrand,
    productsWithUnknownBrandLabel: unknownBrandRows.map((r) => ({ slug: r.brandSlug ?? "?", count: r._count._all })).sort((a, b) => b.count - a.count),
    productsWithoutCategory,
    crawlerStaleProducts,
  };
}
