// Hard-delete clearly identified food products crawled from retailer feeds.
// Dry-run by default; pass --apply only after reviewing the printed rows.
// Run in Docker: npm run clean:food
// Apply:          npm run clean:food -- --apply
import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();
const FOOD_TERMS = [
  "food", "aliment", "comest", "bebida", "boisson", "getrank", "napoj", "jedzenie", "jidel", "jedlo", "hrana", "mancare",
  "mercearia", "grocery", "drink", "padaria", "bakery", "pastelaria", "congelad", "frozen", "latic", "queijo", "cheese",
  "iogurte", "yogurt", "leite", "milk", "carne", "meat", "peixe", "fish", "fruta", "fruit", "legume", "vegetable", "horticola",
  "snack", "bolacha", "biscuit", "cookie", "chocolate", "cereal", "arroz", "rice", "acucar", "sugar", "cafe", "coffee", "cha", "tea",
  "sumo", "juice", "suco", "refrigerante", "soda", "cerveja", "beer", "vinho", "wine", "azeite", "olive oil", "oleo alimentar",
  "molho", "sauce", "sopa", "soup", "conserva", "racao", "pet food", "petisco", "croquete", "pepsi", "vallado", "oliveira da serra",
  "terra nossa", "pastelaria suica", "vitalis", "chupa chups", "trolli", "lindt", "haribo", "pringles", "oreo", "takis", "chio",
  "dulcesol", "snacks of the world", "natural happiness", "palazzo regular", "xxl nutrition",
];
const normalize = (s) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
const isFood = (p) => {
  const text = normalize([p.title, p.titleEn, p.brandName, p.category, p.description, p.descriptionEn].filter(Boolean).join(" "));
  return p.erpNumber === "CON-8926361" || FOOD_TERMS.some((term) => text.includes(term));
};
const rows = await prisma.product.findMany({
  where: { listings: { some: { retailerCode: { in: ["lidl", "action", "continente", "leroy-merlin", "kaufland"] } } } },
  select: { erpNumber: true, title: true, titleEn: true, brandName: true, category: true, description: true, descriptionEn: true,
    listings: { select: { retailerCode: true }, distinct: ["retailerCode"] } },
});
const bad = rows.filter(isFood);
console.log(`Food products found: ${bad.length}`);
for (const p of bad.slice(0, 100)) {
  const retailers = [...new Set(p.listings.map((l) => l.retailerCode))].join(",");
  console.log(`${p.erpNumber}\t${retailers}\t${p.brandName ?? "(no brand)"}\t${p.title}`);
}
if (bad.length > 100) console.log(`... and ${bad.length - 100} more`);

if (!process.argv.includes("--apply")) {
  console.log("Dry run only. Review the list, then rerun with --apply to hard-delete these products.");
} else if (bad.length) {
  const erps = bad.map((p) => p.erpNumber);
  await prisma.$transaction(async (tx) => {
    await tx.snapshot.deleteMany({ where: { erpNumber: { in: erps } } });
    await tx.listing.deleteMany({ where: { erpNumber: { in: erps } } });
    await tx.product.deleteMany({ where: { erpNumber: { in: erps } } });
    const slugs = [...new Set(bad.map((p) => p.brandName?.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "")).filter(Boolean))];
    if (slugs.length) await tx.brand.deleteMany({ where: { slug: { in: slugs }, products: { none: {} }, children: { none: {} } } });
  });
  console.log(`Hard-deleted ${bad.length} food products, retailer listings, price snapshots, and now-unused leaf brand rows.`);
}
await prisma.$disconnect();
