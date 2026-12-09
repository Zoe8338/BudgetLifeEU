// Hard-delete clearly identified food products crawled from retailer feeds.
// Dry-run by default; pass --apply only after reviewing the printed rows.
// Run in Docker: npm run clean:food
// Apply:          npm run clean:food -- --apply
import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();
const FOOD_WORDS = new Set([
  "food", "grocery", "alimento", "alimentos", "hrana", "drink", "frozen", "dairy", "cheese", "yogurt", "milk", "meat", "fish", "fruit", "vegetable",
  "snack", "biscuit", "cookie", "chocolate", "cereal", "rice", "sugar", "coffee", "tea", "juice", "soda", "beer",
  "wine", "sauce", "soup", "pepsi", "vallado", "vitalis", "trolli", "lindt", "haribo", "pringles", "oreo", "takis",
  "chio", "dulcesol", "racao", "sumo", "suco", "cha", "queijo", "leite", "carne", "peixe", "fruta", "arroz",
  "acucar", "cafe", "cerveja", "vinho", "azeite", "molho", "sopa", "croquete",
]);
const FOOD_STEMS = [
  "comest", "bebida", "boisson", "napoj", "jedzenie", "jidel", "jedlo", "mancare",
  "mercearia", "padaria", "pastelaria", "congelad", "latic", "iogurt", "queijo", "leite", "carne", "peixe", "fruta",
  "legum", "horticol", "bolacha", "biscoit", "chocolat", "cereal", "arroz", "acucar", "cafe", "sumo", "refrigerante",
  "cervej", "vinho", "azeite", "racao", "petisco", "croquet",
];
const FOOD_CATEGORY_WORDS = new Set(["alimentacao", "alimentacion", "alimentation", "comida", "boissons", "getranke", "bebidas", "napoje"]);
const FOOD_BRANDS = [
  "oliveira da serra", "terra nossa", "pastelaria suica", "olive oil", "oleo alimentar", "pet food", "chupa chups",
  "snacks of the world", "natural happiness", "palazzo regular", "xxl nutrition",
];
const normalizeWords = (values) => values.filter(Boolean).join(" ").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().match(/[a-z0-9]+/g) ?? [];
const NONFOOD_TITLE_CUES = new Set([
  "machine", "machines", "maquina", "maquinas", "automat", "batidora", "blender", "mixeur", "mixer", "liquidificador",
  "cafetier", "cafetiere", "cafetera", "cafeteira", "grinder", "moulin", "molinillo", "molino", "processor", "procesador",
  "processador", "deshydrator", "deshydrateur", "dehydrator", "deshidratador", "refrigerator", "refrigerador", "fridge", "refrigerateur",
  "slicer", "rallador", "grater", "rape", "coupe", "press", "moule", "moules", "mold", "mould", "verres", "copos", "vasos",
  "glasses", "drinkware", "container", "contenedor", "recipiente", "boite", "caja", "storage", "holder", "support",
  "shelf", "estante", "rangement", "capsule", "station", "ladder", "leiter", "escalera", "escada", "lamp", "lampe",
  "svietidlo", "luz", "led", "poele", "sarten", "pot", "kettle", "jarro", "chaleira", "teapot", "theiere",
  "accessoire", "accessory", "acessorio", "utensil", "utensils", "spoon", "spoons", "colher", "colheres", "tijeras",
  "tool", "tools", "lunchbox",
]);
const foodSignalsIn = (value) => {
  const words = normalizeWords([value]);
  const wordSet = new Set(words);
  return [
    ...[...FOOD_WORDS].filter((word) => wordSet.has(word)),
    ...FOOD_STEMS.filter((stem) => words.some((word) => word.startsWith(stem))),
    ...FOOD_BRANDS.filter((phrase) => ` ${words.join(" ")} `.includes(` ${phrase} `)),
  ];
};
const foodSignals = (p) => {
  const titleWords = normalizeWords([p.title, p.titleEn]);
  if (titleWords.some((word) => NONFOOD_TITLE_CUES.has(word) || word.endsWith("automat"))) return [];
  const fields = [["title", p.title], ["English title", p.titleEn], ["brand", p.brandName], ["category", p.category]];
  if (normalizeWords([p.category]).some((word) => FOOD_CATEGORY_WORDS.has(word))) return ["category:food-category"];

  return [...(p.erpNumber === "CON-8926361" ? ["reported product ID"] : []),
    ...fields.flatMap(([label, value]) => foodSignalsIn(value).map((term) => `${label}:${term}`))];
};
const isFood = (p) => foodSignals(p).length > 0;
const rows = await prisma.product.findMany({
  where: { listings: { some: { retailerCode: { in: ["lidl", "action", "continente", "leroy-merlin", "kaufland"] } } } },
  select: { erpNumber: true, title: true, titleEn: true, brandName: true, category: true,
    listings: { select: { retailerCode: true }, distinct: ["retailerCode"] } },
});
const bad = rows.filter(isFood);
console.log(`Food products found: ${bad.length}`);
for (const p of bad.slice(0, 100)) {
  const retailers = [...new Set(p.listings.map((l) => l.retailerCode))].join(",");
  console.log(`${p.erpNumber}\t${retailers}\t${p.brandName ?? "(no brand)"}\t${p.title}\tmatch=${foodSignals(p).join(",")}`);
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
