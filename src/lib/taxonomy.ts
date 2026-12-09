import { prisma } from "./db.ts";
import { detectBrandSlug } from "./lidl/catalog.ts";

// Canonical brand taxonomy: top-level brands and sub-brands. This is the
// initial seed list, not a limit — admins can add/edit brands and sub-brands
// from the admin Catalog tab without code changes.
export const BRAND_SEED: { name: string; slug: string; parent?: string; description?: string }[] = [
  { name: "Parkside", slug: "parkside" },
  { name: "Parkside Performance", slug: "parkside-performance", parent: "parkside" },
  { name: "Silvercrest", slug: "silvercrest" },
  { name: "Silvercrest Personal Care", slug: "silvercrest-personal-care", parent: "silvercrest" },
  { name: "Silvercrest Kitchen Tools", slug: "silvercrest-kitchen-tools", parent: "silvercrest" },
  { name: "Esmara", slug: "esmara" },
  { name: "Esmara Men", slug: "esmara-men", parent: "esmara" },
  { name: "Esmara Lingerie", slug: "esmara-lingerie", parent: "esmara" },
  { name: "Crivit", slug: "crivit" },
  { name: "Crivit Performance", slug: "crivit-performance", parent: "crivit" },
  { name: "Crivit by Jette Sport", slug: "crivit-by-jette-sport", parent: "crivit" },
  { name: "Livergy", slug: "livery" },
  { name: "Cien", slug: "cien" },
  { name: "Cien Men", slug: "cien-men", parent: "cien" },
  { name: "Dentalux", slug: "dentalux" },
  { name: "Livarno", slug: "livarno" },
  { name: "Livarno Lux", slug: "livarno-lux", parent: "livarno" },
  { name: "Livarno Home", slug: "livarno-home", parent: "livarno" },
  { name: "Ultimate Speed", slug: "ultimate-speed" },
  { name: "Axton", slug: "axton" },
  { name: "Artens", slug: "artens" },
  { name: "Delinia", slug: "delinia" },
  { name: "Dexter", slug: "dexter" },
  { name: "Equation", slug: "equation" },
  { name: "Geolia", slug: "geolia" },
  { name: "Inspire", slug: "inspire" },
  { name: "Isoxa", slug: "isoxa" },
  { name: "Lexman", slug: "lexman" },
  { name: "Luxens", slug: "luxens" },
  { name: "Naterial", slug: "naterial" },
  { name: "Sensea", slug: "sensea" },
  { name: "Spaceo", slug: "spaceo" },
  { name: "Standers", slug: "standers" },
  { name: "Sterwins", slug: "sterwins" },
];

export type CategorySeed = { name: string; slug: string; children?: { name: string; slug: string }[] };

// Canonical category taxonomy — describes what a product is, never who sells
// it. Uncertain products stay unclassified for admin review.
export const CATEGORY_SEED: CategorySeed[] = [
  {
    name: "Tools and Machinery",
    slug: "tools-machinery",
    children: [
      { name: "Power Tools", slug: "power-tools" },
      { name: "Hand Tools", slug: "hand-tools" },
      { name: "Measuring Equipment", slug: "measuring-equipment" },
      { name: "Tool Accessories", slug: "tool-accessories" },
      { name: "Workshop Equipment", slug: "workshop-equipment" },
    ],
  },
  {
    name: "Batteries and Chargers",
    slug: "batteries-chargers",
    children: [
      { name: "Batteries", slug: "batteries" },
      { name: "Chargers", slug: "chargers" },
      { name: "Battery Accessories", slug: "battery-accessories" },
    ],
  },
  {
    name: "Garden and Outdoor",
    slug: "garden-outdoor",
    children: [
      { name: "Lawn Care", slug: "lawn-care" },
      { name: "Garden Machinery", slug: "garden-machinery" },
      { name: "Irrigation", slug: "irrigation" },
      { name: "Garden Furniture", slug: "garden-furniture" },
      { name: "Outdoor Accessories", slug: "outdoor-accessories" },
    ],
  },
  {
    name: "Clothing and Footwear",
    slug: "clothing-footwear",
    children: [
      { name: "Men's Clothing", slug: "mens-clothing" },
      { name: "Women's Clothing", slug: "womens-clothing" },
      { name: "Workwear", slug: "workwear" },
      { name: "Footwear", slug: "footwear" },
      { name: "Sportswear", slug: "sportswear" },
    ],
  },
  {
    name: "Kitchen",
    slug: "kitchen",
    children: [
      { name: "Kitchen Appliances", slug: "kitchen-appliances" },
      { name: "Kitchen Accessories", slug: "kitchen-accessories" },
      { name: "Cookware", slug: "cookware" },
      { name: "Food Preparation", slug: "food-preparation" },
    ],
  },
  {
    name: "Home",
    slug: "home",
    children: [
      { name: "Furniture", slug: "furniture" },
      { name: "Storage", slug: "storage" },
      { name: "Decoration", slug: "decoration" },
      { name: "Household Accessories", slug: "household-accessories" },
    ],
  },
  {
    name: "Personal Care",
    slug: "personal-care",
    children: [
      { name: "Hair Care", slug: "hair-care" },
      { name: "Oral Care", slug: "oral-care" },
      { name: "Grooming", slug: "grooming" },
      { name: "Health and Beauty Accessories", slug: "health-beauty-accessories" },
    ],
  },
  {
    name: "Lighting and Electrical",
    slug: "lighting-electrical",
    children: [
      { name: "Indoor Lighting", slug: "indoor-lighting" },
      { name: "Outdoor Lighting", slug: "outdoor-lighting" },
      { name: "Electrical Accessories", slug: "electrical-accessories" },
    ],
  },
  {
    name: "Cleaning and Household",
    slug: "cleaning-household",
    children: [
      { name: "Cleaning Equipment", slug: "cleaning-equipment" },
      { name: "Cleaning Accessories", slug: "cleaning-accessories" },
      { name: "Household Consumables", slug: "household-consumables" },
    ],
  },
  {
    name: "Automotive",
    slug: "automotive",
    children: [
      { name: "Automotive Accessories", slug: "automotive-accessories" },
      { name: "Vehicle Maintenance", slug: "vehicle-maintenance" },
    ],
  },
  {
    name: "Sports and Fitness",
    slug: "sports-fitness",
    children: [
      { name: "Fitness Equipment", slug: "fitness-equipment" },
      { name: "Outdoor Sports", slug: "outdoor-sports" },
      { name: "Cycling", slug: "cycling" },
      { name: "Camping", slug: "camping" },
    ],
  },
  {
    name: "Pet Products",
    slug: "pet-products",
    children: [
      { name: "Pet Accessories", slug: "pet-accessories" },
      { name: "Pet Care", slug: "pet-care" },
    ],
  },
  {
    name: "Electronics and Technology",
    slug: "electronics-technology",
    children: [
      { name: "Audio", slug: "audio" },
      { name: "Computers and Accessories", slug: "computers-accessories" },
      { name: "Smart Home", slug: "smart-home" },
      { name: "Consumer Electronics", slug: "consumer-electronics" },
    ],
  },
  {
    name: "Baby and Children",
    slug: "baby-children",
    children: [
      { name: "Baby Products", slug: "baby-products" },
      { name: "Toys", slug: "toys" },
      { name: "Children's Accessories", slug: "childrens-accessories" },
    ],
  },
  {
    name: "Food and Groceries",
    slug: "food-groceries",
    children: [
      { name: "Food", slug: "food" },
      { name: "Drinks", slug: "drinks" },
    ],
  },
];

// Canonical category names per language (English lives on Category.name).
// Starting set curated for the seeded tree — editable in the admin panel;
// missing languages fall back to English in any consumer.
export const CATEGORY_TRANSLATION_SEED: { slug: string; language: string; name: string }[] = [
  { slug: "tools-machinery", language: "de", name: "Werkzeuge & Maschinen" },
  { slug: "tools-machinery", language: "fr", name: "Outillage & Machines" },
  { slug: "tools-machinery", language: "es", name: "Herramientas y Máquinas" },
  { slug: "tools-machinery", language: "it", name: "Utensili e Macchine" },
  { slug: "tools-machinery", language: "pt", name: "Ferramentas e Máquinas" },
  { slug: "tools-machinery", language: "nl", name: "Gereedschap & Machines" },
  { slug: "power-tools", language: "de", name: "Elektrowerkzeuge" },
  { slug: "power-tools", language: "fr", name: "Outillage électrique" },
  { slug: "power-tools", language: "es", name: "Herramientas eléctricas" },
  { slug: "power-tools", language: "it", name: "Elettroutensili" },
  { slug: "power-tools", language: "pt", name: "Ferramentas elétricas" },
  { slug: "power-tools", language: "nl", name: "Elektrisch gereedschap" },
  { slug: "hand-tools", language: "de", name: "Handwerkzeug" },
  { slug: "hand-tools", language: "fr", name: "Outillage à main" },
  { slug: "hand-tools", language: "es", name: "Herramientas manuales" },
  { slug: "hand-tools", language: "it", name: "Utensili manuali" },
  { slug: "hand-tools", language: "pt", name: "Ferramentas manuais" },
  { slug: "hand-tools", language: "nl", name: "Handgereedschap" },
  { slug: "garden-outdoor", language: "de", name: "Garten & Outdoor" },
  { slug: "garden-outdoor", language: "fr", name: "Jardin & Extérieur" },
  { slug: "garden-outdoor", language: "es", name: "Jardín y Exterior" },
  { slug: "garden-outdoor", language: "it", name: "Giardino e Outdoor" },
  { slug: "garden-outdoor", language: "pt", name: "Jardim e Exterior" },
  { slug: "garden-outdoor", language: "nl", name: "Tuin & Buiten" },
  { slug: "garden-machinery", language: "de", name: "Gartenmaschinen" },
  { slug: "garden-machinery", language: "fr", name: "Machines de jardin" },
  { slug: "garden-machinery", language: "es", name: "Máquinas de jardín" },
  { slug: "garden-machinery", language: "it", name: "Macchine da giardino" },
  { slug: "garden-machinery", language: "pt", name: "Máquinas de jardim" },
  { slug: "garden-machinery", language: "nl", name: "Tuinmachines" },
  { slug: "kitchen", language: "de", name: "Küche" },
  { slug: "kitchen", language: "fr", name: "Cuisine" },
  { slug: "kitchen", language: "es", name: "Cocina" },
  { slug: "kitchen", language: "it", name: "Cucina" },
  { slug: "kitchen", language: "pt", name: "Cozinha" },
  { slug: "kitchen", language: "nl", name: "Keuken" },
  { slug: "kitchen-appliances", language: "de", name: "Küchengeräte" },
  { slug: "kitchen-appliances", language: "fr", name: "Électroménager" },
  { slug: "kitchen-appliances", language: "es", name: "Electrodomésticos de cocina" },
  { slug: "kitchen-appliances", language: "it", name: "Elettrodomestici da cucina" },
  { slug: "kitchen-appliances", language: "pt", name: "Eletrodomésticos de cozinha" },
  { slug: "kitchen-appliances", language: "nl", name: "Keukenapparatuur" },
  { slug: "clothing-footwear", language: "de", name: "Bekleidung & Schuhe" },
  { slug: "clothing-footwear", language: "fr", name: "Vêtements & Chaussures" },
  { slug: "clothing-footwear", language: "es", name: "Ropa y Calzado" },
  { slug: "clothing-footwear", language: "it", name: "Abbigliamento e Calzature" },
  { slug: "clothing-footwear", language: "pt", name: "Vestuário e Calçado" },
  { slug: "clothing-footwear", language: "nl", name: "Kleding & Schoenen" },
  { slug: "home", language: "de", name: "Haushalt & Wohnen" },
  { slug: "home", language: "fr", name: "Maison" },
  { slug: "home", language: "es", name: "Hogar" },
  { slug: "home", language: "it", name: "Casa" },
  { slug: "home", language: "pt", name: "Casa" },
  { slug: "home", language: "nl", name: "Huishouden" },
  { slug: "personal-care", language: "de", name: "Drogerie & Beauty" },
  { slug: "personal-care", language: "fr", name: "Beauté & Santé" },
  { slug: "personal-care", language: "es", name: "Belleza y Cuidado personal" },
  { slug: "personal-care", language: "it", name: "Bellezza e Cura personale" },
  { slug: "personal-care", language: "pt", name: "Beleza e Cuidado pessoal" },
  { slug: "personal-care", language: "nl", name: "Verzorging & Beauty" },
  { slug: "lighting-electrical", language: "de", name: "Beleuchtung & Elektrik" },
  { slug: "lighting-electrical", language: "fr", name: "Éclairage & Électricité" },
  { slug: "lighting-electrical", language: "es", name: "Iluminación y Electricidad" },
  { slug: "lighting-electrical", language: "it", name: "Illuminazione ed Elettricità" },
  { slug: "lighting-electrical", language: "pt", name: "Iluminação e Eletricidade" },
  { slug: "lighting-electrical", language: "nl", name: "Verlichting & Elektra" },
  { slug: "cleaning-household", language: "de", name: "Reinigung & Haushalt" },
  { slug: "cleaning-household", language: "fr", name: "Nettoyage & Ménage" },
  { slug: "cleaning-household", language: "es", name: "Limpieza del hogar" },
  { slug: "cleaning-household", language: "it", name: "Pulizia della casa" },
  { slug: "cleaning-household", language: "pt", name: "Limpeza da casa" },
  { slug: "cleaning-household", language: "nl", name: "Schoonmaak & Huishouden" },
  { slug: "automotive", language: "de", name: "Auto & KFZ" },
  { slug: "automotive", language: "fr", name: "Auto" },
  { slug: "automotive", language: "es", name: "Automoción" },
  { slug: "automotive", language: "it", name: "Auto" },
  { slug: "automotive", language: "pt", name: "Automóvel" },
  { slug: "automotive", language: "nl", name: "Auto" },
  { slug: "sports-fitness", language: "de", name: "Sport & Fitness" },
  { slug: "sports-fitness", language: "fr", name: "Sport & Fitness" },
  { slug: "sports-fitness", language: "es", name: "Deporte y Fitness" },
  { slug: "sports-fitness", language: "it", name: "Sport e Fitness" },
  { slug: "sports-fitness", language: "pt", name: "Desporto e Fitness" },
  { slug: "sports-fitness", language: "nl", name: "Sport & Fitness" },
  { slug: "pet-products", language: "de", name: "Haustiere" },
  { slug: "pet-products", language: "fr", name: "Animalerie" },
  { slug: "pet-products", language: "es", name: "Mascotas" },
  { slug: "pet-products", language: "it", name: "Animali" },
  { slug: "pet-products", language: "pt", name: "Animais" },
  { slug: "pet-products", language: "nl", name: "Huisdieren" },
  { slug: "electronics-technology", language: "de", name: "Elektronik & Technik" },
  { slug: "electronics-technology", language: "fr", name: "Électronique & Technologie" },
  { slug: "electronics-technology", language: "es", name: "Electrónica y Tecnología" },
  { slug: "electronics-technology", language: "it", name: "Elettronica e Tecnologia" },
  { slug: "electronics-technology", language: "pt", name: "Eletrónica e Tecnologia" },
  { slug: "electronics-technology", language: "nl", name: "Elektronica & Technologie" },
  { slug: "baby-children", language: "de", name: "Baby & Kind" },
  { slug: "baby-children", language: "fr", name: "Bébé & Enfant" },
  { slug: "baby-children", language: "es", name: "Bebé y Niño" },
  { slug: "baby-children", language: "it", name: "Bambino" },
  { slug: "baby-children", language: "pt", name: "Bebé e Criança" },
  { slug: "baby-children", language: "nl", name: "Baby & Kind" },
  { slug: "food-groceries", language: "de", name: "Lebensmittel" },
  { slug: "food-groceries", language: "fr", name: "Alimentation" },
  { slug: "food-groceries", language: "es", name: "Alimentación" },
  { slug: "food-groceries", language: "it", name: "Alimentari" },
  { slug: "food-groceries", language: "pt", name: "Alimentação" },
  { slug: "food-groceries", language: "nl", name: "Levensmiddelen" },
  { slug: "batteries-chargers", language: "de", name: "Akkus & Ladegeräte" },
  { slug: "batteries-chargers", language: "fr", name: "Batteries & Chargeurs" },
  { slug: "batteries-chargers", language: "es", name: "Baterías y Cargadores" },
  { slug: "batteries-chargers", language: "it", name: "Batterie e Caricatori" },
  { slug: "batteries-chargers", language: "pt", name: "Baterias e Carregadores" },
  { slug: "batteries-chargers", language: "nl", name: "Accu's & Laders" },
];

export function slugifyTaxon(raw: string): string {
  return raw
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

// Idempotent: creates missing brands/categories, never renames or deletes.
export async function seedTaxonomy(): Promise<{ brands: number; categories: number; translations: number }> {
  let brands = 0;
  const brandIds = new Map<string, number>();
  for (const b of BRAND_SEED) {
    const row = await prisma.brand.upsert({
      where: { slug: b.slug },
      update: {},
      create: { name: b.name, slug: b.slug, description: b.description },
    });
    brandIds.set(b.slug, row.id);
    brands++;
  }
  for (const b of BRAND_SEED) {
    if (b.parent) {
      const parentId = brandIds.get(b.parent);
      const row = await prisma.brand.update({ where: { slug: b.slug }, data: { parentId } });
      brandIds.set(b.slug, row.id);
    }
  }

  let categories = 0;
  const catIds = new Map<string, number>();
  let order = 0;
  for (const c of CATEGORY_SEED) {
    const row = await prisma.category.upsert({
      where: { slug: c.slug },
      update: {},
      create: { name: c.name, slug: c.slug, displayOrder: order++ },
    });
    catIds.set(c.slug, row.id);
    categories++;
    for (const sub of c.children ?? []) {
      const subRow = await prisma.category.upsert({
        where: { slug: sub.slug },
        update: {},
        create: { name: sub.name, slug: sub.slug, parentId: row.id, displayOrder: order++ },
      });
      catIds.set(sub.slug, subRow.id);
      categories++;
    }
  }
  for (const a of ATTRIBUTE_SEED) {
    const categoryId = a.categorySlug ? catIds.get(a.categorySlug) ?? null : null;
    await prisma.attributeDefinition.upsert({
      where: { slug: a.slug },
      update: {},
      create: { name: a.name, slug: a.slug, dataType: a.dataType, unit: a.unit ?? null, categoryId, filterable: true },
    });
  }
  let translations = 0;
  for (const t of CATEGORY_TRANSLATION_SEED) {
    const categoryId = catIds.get(t.slug);
    if (!categoryId) continue;
    const existing = await prisma.categoryTranslation.findUnique({
      where: { categoryId_language: { categoryId, language: t.language } },
    });
    if (!existing) {
      await prisma.categoryTranslation.create({ data: { categoryId, language: t.language, name: t.name } });
    }
    translations++;
  }
  return { brands, categories, translations };
}

// Ensure a canonical Brand row exists for a known brand slug, creating it
// (and its parent chain) from BRAND_SEED when missing. Unknown slugs return
// null and stay in the admin review queue — free text can never invent a
// brand. Idempotent.
export async function ensureBrandForSlug(slug: string): Promise<number | null> {
  const existing = await prisma.brand.findUnique({ where: { slug }, select: { id: true } });
  if (existing) return existing.id;
  const seed = BRAND_SEED.find((b) => b.slug === slug);
  if (!seed) return null;
  const parentId = seed.parent ? await ensureBrandForSlug(seed.parent) : null;
  const row = await prisma.brand.upsert({
    where: { slug },
    update: {},
    create: { name: seed.name, slug, description: seed.description, parentId },
  });
  return row.id;
}

// All descendant brand ids of the given ids (including the ids themselves).
export async function brandScope(ids: number[]): Promise<number[]> {
  const all = await prisma.brand.findMany({ select: { id: true, parentId: true } });
  const childrenOf = new Map<number, number[]>();
  for (const b of all) if (b.parentId != null) childrenOf.set(b.parentId, [...(childrenOf.get(b.parentId) ?? []), b.id]);
  const out = new Set<number>();
  const walk = (id: number) => {
    if (out.has(id)) return;
    out.add(id);
    for (const c of childrenOf.get(id) ?? []) walk(c);
  };
  for (const id of ids) walk(id);
  return [...out];
}

// All descendant category ids of the given ids (including the ids themselves).
export async function categoryScope(ids: number[]): Promise<number[]> {
  const all = await prisma.category.findMany({ select: { id: true, parentId: true } });
  const childrenOf = new Map<number, number[]>();
  for (const c of all) if (c.parentId != null) childrenOf.set(c.parentId, [...(childrenOf.get(c.parentId) ?? []), c.id]);
  const out = new Set<number>();
  const walk = (id: number) => {
    if (out.has(id)) return;
    out.add(id);
    for (const ch of childrenOf.get(id) ?? []) walk(ch);
  };
  for (const id of ids) walk(id);
  return [...out];
}

// Link products to canonical brands. Detection uses the crawler brand label
// AND the title (a "PARKSIDE PERFORMANCE …" title means the sub-brand even
// when the label is just PARKSIDE or missing). Idempotent; upgrades within a
// family only (never downgrades a sub-brand to its base), and unknown labels
// stay for the admin review queue.
export async function linkProductBrands(): Promise<{ linked: number; upgraded: number; unrecognised: string[] }> {
  const brands = await prisma.brand.findMany({ select: { id: true, slug: true } });
  const bySlug = new Map(brands.map((b) => [b.slug, b.id]));
  const known = new Set(bySlug.keys());
  const unrecognised = new Map<string, number>();
  let linked = 0;
  let upgraded = 0;
  let cursor = "";

  for (;;) {
    const rows = await prisma.product.findMany({
      where: { removed: false, erpNumber: { gt: cursor } },
      select: { erpNumber: true, brandName: true, brandSlug: true, brandId: true, title: true },
      orderBy: { erpNumber: "asc" },
      take: 500,
    });
    if (!rows.length) break;
    cursor = rows[rows.length - 1].erpNumber;
    for (const p of rows) {
      const currentSlug = p.brandSlug;
      const detected = detectBrandSlug(p.brandName, p.title);
      // target slug: detected when the current label is unknown, or when the
      // title reveals a more specific sub-brand of the same family
      let target: string | undefined;
      if (currentSlug && known.has(currentSlug)) {
        target =
          detected && detected.split("-")[0] === currentSlug.split("-")[0] && detected.split("-").length > currentSlug.split("-").length
            ? detected
            : currentSlug;
      } else {
        target = detected;
      }
      if (!target) {
        if (currentSlug) unrecognised.set(currentSlug, (unrecognised.get(currentSlug) ?? 0) + 1);
        continue;
      }
      if (target !== currentSlug) {
        await prisma.product.update({
          where: { erpNumber: p.erpNumber },
          data: { brandSlug: target, brandId: bySlug.get(target) ?? p.brandId },
        });
        if (currentSlug && known.has(currentSlug)) upgraded++;
        else linked++;
      } else if (p.brandId == null && bySlug.has(target)) {
        await prisma.product.update({ where: { erpNumber: p.erpNumber }, data: { brandId: bySlug.get(target)! } });
        linked++;
      }
    }
  }
  return { linked, upgraded, unrecognised: [...unrecognised.entries()].map(([slug, n]) => `${slug} (${n})`) };
}

// Filterable technical attribute definitions seeded alongside the taxonomy.
// Global (categoryId null) so they stay usable while category assignment is
// still sparse; admins can re-scope or add category-specific ones at runtime.
export const ATTRIBUTE_SEED: { name: string; slug: string; dataType: AttributeDataType; unit?: string; categorySlug?: string }[] = [
  { name: "Power source", slug: "power-source", dataType: "text" },
  { name: "Voltage", slug: "voltage", dataType: "number", unit: "V" },
  { name: "Power", slug: "power", dataType: "number", unit: "W" },
  { name: "Battery platform", slug: "battery-platform", dataType: "text" },
  { name: "Motor type", slug: "motor-type", dataType: "text" },
  { name: "Battery capacity", slug: "battery-capacity", dataType: "number", unit: "Ah" },
  { name: "Torque", slug: "torque", dataType: "number", unit: "Nm" },
  { name: "Speed", slug: "speed", dataType: "number", unit: "rpm" },
  { name: "Disc diameter", slug: "disc-diameter", dataType: "number", unit: "mm" },
  { name: "Cutting diameter", slug: "cutting-diameter", dataType: "number", unit: "mm" },
  { name: "Cutting width", slug: "cutting-width", dataType: "number", unit: "cm", categorySlug: "garden-machinery" },
  { name: "Lumens", slug: "lumens", dataType: "number", unit: "lm", categorySlug: "indoor-lighting" },
  { name: "Colour temperature", slug: "colour-temperature", dataType: "number", unit: "K", categorySlug: "lighting-electrical" },
  { name: "Capacity", slug: "capacity-l", dataType: "number", unit: "L", categorySlug: "kitchen-appliances" },
  { name: "Gender", slug: "gender", dataType: "text", categorySlug: "clothing-footwear" },
  { name: "Size", slug: "size", dataType: "text", categorySlug: "clothing-footwear" },
];

export const ATTRIBUTE_DATA_TYPES = ["text", "number", "boolean"] as const;
export type AttributeDataType = (typeof ATTRIBUTE_DATA_TYPES)[number];

export function isAttributeDataType(v: string): v is AttributeDataType {
  return (ATTRIBUTE_DATA_TYPES as readonly string[]).includes(v);
}
