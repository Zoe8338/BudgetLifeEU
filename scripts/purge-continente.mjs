// Remove all Continente crawl listings and products that belong only to Continente.
// Dry-run by default; pass --apply only after reviewing the counts and product list.
//   npm run purge:continente
//   npm run purge:continente -- --apply
import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();
const products = await prisma.product.findMany({
  where: { listings: { some: { retailerCode: "continente" } } },
  select: {
    erpNumber: true, title: true, brandName: true, brandId: true,
    listings: { select: { retailerCode: true, countryCode: true } },
  },
});
const exclusive = products.filter((p) => p.listings.every((l) => l.retailerCode === "continente"));
const shared = products.filter((p) => p.listings.some((l) => l.retailerCode !== "continente"));
console.log(`Continente product rows: ${products.length}`);
console.log(`Products only listed by Continente (will be deleted): ${exclusive.length}`);
console.log(`Products also listed by another retailer (product retained): ${shared.length}`);
for (const p of exclusive.slice(0, 100)) console.log(`${p.erpNumber}\t${p.brandName ?? "(no brand)"}\t${p.title}`);
if (exclusive.length > 100) console.log(`... and ${exclusive.length - 100} more`);

if (!process.argv.includes("--apply")) {
  console.log("Dry run only. Review this list, then rerun with --apply to purge Continente crawl data.");
} else {
  const exclusiveErps = exclusive.map((p) => p.erpNumber);
  const brandIds = [...new Set(exclusive.map((p) => p.brandId).filter((id) => id != null))];
  const result = await prisma.$transaction(async (tx) => {
    const snapshots = await tx.snapshot.deleteMany({ where: { listing: { retailerCode: "continente" } } });
    const listings = await tx.listing.deleteMany({ where: { retailerCode: "continente" } });
    const deletedProducts = exclusiveErps.length
      ? await tx.product.deleteMany({ where: { erpNumber: { in: exclusiveErps } } })
      : { count: 0 };
    const brands = brandIds.length
      ? await tx.brand.deleteMany({ where: { id: { in: brandIds }, products: { none: {} }, children: { none: {} } } })
      : { count: 0 };
    const states = await tx.retailerCrawlerState.deleteMany({ where: { retailerCode: "continente" } });
    return { snapshots: snapshots.count, listings: listings.count, products: deletedProducts.count, brands: brands.count, states: states.count };
  });
  console.log(`Purged Continente crawl data: ${JSON.stringify(result)}.`);
  if (shared.length) console.log(`${shared.length} shared product records were kept because another retailer still lists them.`);
}
await prisma.$disconnect();
