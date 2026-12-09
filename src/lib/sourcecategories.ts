import type { SourceCategory } from "@prisma/client";
import { prisma } from "./db.ts";
import { classifyTitle } from "./classify.ts";
import { slugifyTaxon } from "./taxonomy.ts";

// Source-category pipeline: stores the original Lidl category labels per
// country, suggests canonical mappings from a curated multilingual alias
// dictionary, and assigns canonical categories to products using the
// priority chain approved-mapping -> verified manual assignment -> title
// classification -> unclassified. Original source data is never modified or
// deleted; uncertain categories simply stay unmapped for admin review.

// Curated alias dictionary: normalised Lidl category name -> canonical
// category slug. Only exact normalised matches create automatic mappings;
// everything else lands in the admin review queue. Extend as real storefront
// labels are observed (the admin UI shows every unmapped name verbatim).
export const CATEGORY_ALIAS_SEED: [string, string][] = [
  // top-level DIY / home improvement
  ["heimwerken", "tools-machinery"],
  ["heimwerker", "tools-machinery"],
  ["bricolage", "tools-machinery"],
  ["bricolaje", "tools-machinery"],
  ["fai da te", "tools-machinery"],
  ["bricolagem", "tools-machinery"],
  ["klussen", "tools-machinery"],
  ["do it yourself", "tools-machinery"],
  ["werkzeuge", "tools-machinery"],
  ["outillage", "tools-machinery"],
  ["herramientas", "tools-machinery"],
  ["attrezzi", "tools-machinery"],
  ["ferramentas", "tools-machinery"],
  ["gereedschap", "tools-machinery"],
  ["tool", "tools-machinery"],
  ["tools", "tools-machinery"],
  // power tools
  ["elektrowerkzeuge", "power-tools"],
  ["elektro werkzeuge", "power-tools"],
  ["outillage electrique", "power-tools"],
  ["outillage electromenager", "power-tools"],
  ["herramientas electricas", "power-tools"],
  ["elettroutensili", "power-tools"],
  ["ferramentas eletricas", "power-tools"],
  ["elektrisch gereedschap", "power-tools"],
  ["power tools", "power-tools"],
  ["akkuschrauber", "power-tools"],
  // hand tools
  ["handwerkzeug", "hand-tools"],
  ["handwerkzeuge", "hand-tools"],
  ["outillage a main", "hand-tools"],
  ["herramientas manuales", "hand-tools"],
  ["utensili manuali", "hand-tools"],
  ["ferramentas manuais", "hand-tools"],
  ["handgereedschap", "hand-tools"],
  ["hand tools", "hand-tools"],
  // garden
  ["garten", "garden-outdoor"],
  ["jardin", "garden-outdoor"],
  ["jardinage", "garden-outdoor"],
  ["jardin exterieur", "garden-outdoor"],
  ["jardin y bricolaje", "garden-outdoor"],
  ["giardino", "garden-outdoor"],
  ["jardim", "garden-outdoor"],
  ["tuin", "garden-outdoor"],
  ["garten machinen", "garden-machinery"],
  ["gartenmaschinen", "garden-machinery"],
  ["machines de jardin", "garden-machinery"],
  ["maquinas de jardin", "garden-machinery"],
  ["macchine da giardino", "garden-machinery"],
  ["maquinas de jardim", "garden-machinery"],
  ["tuinmachines", "garden-machinery"],
  // kitchen / household appliances
  ["kuchen gerate", "kitchen-appliances"],
  ["kuchengerate", "kitchen-appliances"],
  ["elektro kleingerate", "kitchen-appliances"],
  ["pet electromenager", "kitchen-appliances"],
  ["pequeno eletrodomestico", "kitchen-appliances"],
  ["piccoli elettrodomestici", "kitchen-appliances"],
  ["kleine huishoudelijke apparaten", "kitchen-appliances"],
  ["kuche", "kitchen"],
  ["cucina", "kitchen"],
  ["cozinha", "kitchen"],
  // household / home
  ["haushalt", "home"],
  ["haus", "home"],
  ["maison", "home"],
  ["hogar", "home"],
  ["casa", "home"],
  ["huis", "home"],
  ["wohnen", "home"],
  // cleaning
  ["reinigung", "cleaning-household"],
  ["nettoyage", "cleaning-household"],
  ["limpieza", "cleaning-household"],
  ["pulizia", "cleaning-household"],
  ["limpeza", "cleaning-household"],
  ["schoonmaken", "cleaning-household"],
  // clothing / footwear
  ["mode", "clothing-footwear"],
  ["damen", "womens-clothing"],
  ["herren", "mens-clothing"],
  ["textil", "clothing-footwear"],
  ["vetements", "clothing-footwear"],
  ["ropa", "clothing-footwear"],
  ["abbigliamento", "clothing-footwear"],
  ["vestuario", "clothing-footwear"],
  ["kleding", "clothing-footwear"],
  ["schuhe", "footwear"],
  ["chaussures", "footwear"],
  ["zapatos", "footwear"],
  ["scarpe", "footwear"],
  ["calcados", "footwear"],
  ["schoenen", "footwear"],
  // sports
  ["sport", "sports-fitness"],
  ["fitness", "sports-fitness"],
  ["sport freizeit", "sports-fitness"],
  ["sport et loisirs", "sports-fitness"],
  ["deporte", "sports-fitness"],
  ["sport e tempo libero", "sports-fitness"],
  ["desporto e lazer", "sports-fitness"],
  ["sport vrije tijd", "sports-fitness"],
  // personal care / beauty
  ["drogerie", "personal-care"],
  ["kosmetik", "personal-care"],
  ["beaute", "personal-care"],
  ["belleza", "personal-care"],
  ["bellezza", "personal-care"],
  ["beleza", "personal-care"],
  ["sanitaire", "personal-care"],
  // pets
  ["haustier", "pet-products"],
  ["haustiere", "pet-products"],
  ["animalerie", "pet-products"],
  ["mascotas", "pet-products"],
  ["animali", "pet-products"],
  ["animais", "pet-products"],
  ["huisdier", "pet-products"],
  // toys / baby
  ["spielzeug", "toys"],
  ["jouets", "toys"],
  ["juguetes", "toys"],
  ["giocattoli", "toys"],
  ["brinquedos", "toys"],
  ["speelgoed", "toys"],
  ["baby", "baby-products"],
  ["bebe", "baby-products"],
  ["bebes", "baby-products"],
  // electronics / multimedia
  ["multimedia", "electronics-technology"],
  ["elektronik", "electronics-technology"],
  ["electronique", "electronics-technology"],
  ["electronica", "electronics-technology"],
  ["elettronica", "electronics-technology"],
  ["eletronica", "electronics-technology"],
  ["elektronica", "electronics-technology"],
  // automotive
  ["auto", "automotive"],
  ["automotive", "automotive"],
  ["kfz", "automotive"],
  ["automobile", "automotive"],
  ["carro", "automotive"],
  ["auto motorrad", "automotive"],
  // lighting
  ["beleuchtung", "lighting-electrical"],
  ["licht", "lighting-electrical"],
  ["eclairage", "lighting-electrical"],
  ["iluminacion", "lighting-electrical"],
  ["illuminazione", "lighting-electrical"],
  ["iluminacao", "lighting-electrical"],
  ["verlichting", "lighting-electrical"],
];

let aliasMapCache: Map<string, string> | null = null;
export function categoryAliasMap(): Map<string, string> {
  if (!aliasMapCache) aliasMapCache = new Map(CATEGORY_ALIAS_SEED.map(([name, slug]) => [slugifyTaxon(name), slug]));
  return aliasMapCache;
}

function languageOf(locale: string): string {
  return locale.split("_")[0].toLowerCase();
}

// canonical Category ids for alias dictionary targets (positive results only:
// the canonical taxonomy can be extended while the process is running)
const aliasCategoryCache = new Map<string, number>();
function aliasCategoryId(slug: string): number | null {
  const cached = aliasCategoryCache.get(slug);
  if (cached != null) return cached;
  return null;
}

async function aliasCategoryIdAsync(slug: string): Promise<number | null> {
  const cached = aliasCategoryId(slug);
  if (cached != null) return cached;
  const cat = await prisma.category.findUnique({ where: { slug }, select: { id: true } });
  if (cat) aliasCategoryCache.set(slug, cat.id);
  return cat?.id ?? null;
}

// Assign canonical categories to one product from approved mappings of the
// given source categories. Verified (admin) assignments always win; the
// product's existing categories are never duplicated. Returns the number of
// categories added.
export async function assignProductFromSourceCategories(
  erp: string,
  sourceCategoryIds: number[],
): Promise<number> {
  if (!sourceCategoryIds.length) return 0;
  const approved = await prisma.categoryMapping.findMany({
    where: { sourceCategoryId: { in: sourceCategoryIds }, status: "approved" },
    select: { categoryId: true },
  });
  if (!approved.length) return 0;
  const existing = await prisma.productCategory.findMany({
    where: { erpNumber: erp },
    select: { categoryId: true, source: true },
  });
  if (existing.some((e) => e.source === "verified")) return 0;
  const targets = [...new Set(approved.map((m) => m.categoryId))].filter(
    (id) => !existing.some((e) => e.categoryId === id),
  );
  for (const categoryId of targets) {
    await prisma.productCategory.upsert({
      where: { erpNumber_categoryId: { erpNumber: erp, categoryId } },
      update: { source: "auto" },
      create: { erpNumber: erp, categoryId, source: "auto", assignedBy: "mapping" },
    });
  }
  return targets.length;
}

// Assign a canonical category to every product linked to a source category
// (used right after a mapping is approved, so the change is live without a
// batch pass). Bounded; safe to repeat. Returns the number of products that
// gained a category.
export async function assignProductsForSourceCategory(
  sourceCategoryId: number,
  limit = 2000,
): Promise<number> {
  const mappings = await prisma.categoryMapping.findMany({
    where: { sourceCategoryId, status: "approved" },
    select: { categoryId: true },
  });
  if (!mappings.length) return 0;
  const links = await prisma.productSourceCategory.findMany({
    where: { sourceCategoryId },
    select: { erpNumber: true },
    take: limit,
  });
  let assigned = 0;
  for (const { erpNumber } of links) {
    assigned += await assignProductFromSourceCategories(erpNumber, [sourceCategoryId]);
  }
  return assigned;
}

// At ingest time: if the source category has no mapping yet but matches the
// curated alias dictionary exactly, create the approved mapping immediately —
// new Lidl labels then flow into canonical categories with no admin step.
// Anything the dictionary doesn't recognise stays unmapped for review.
async function ensureAliasMapping(sc: SourceCategory): Promise<void> {
  const hasMapping = await prisma.categoryMapping.findFirst({
    where: { sourceCategoryId: sc.id, status: { in: ["approved", "pending"] } },
    select: { id: true },
  });
  if (hasMapping) return;
  const canonicalSlug = categoryAliasMap().get(sc.slug);
  if (!canonicalSlug) return;
  const categoryId = await aliasCategoryIdAsync(canonicalSlug);
  if (!categoryId) return;
  await prisma.categoryMapping.upsert({
    where: { sourceCategoryId_categoryId: { sourceCategoryId: sc.id, categoryId } },
    update: {},
    create: { sourceCategoryId: sc.id, categoryId, method: "alias", status: "approved", confidence: 0.9 },
  });
}

const languageCache = new Map<string, string | null>();
async function languageForCountry(countryCode: string): Promise<string | null> {
  if (!languageCache.has(countryCode)) {
    const c = await prisma.country.findUnique({ where: { code: countryCode }, select: { locale: true } });
    languageCache.set(countryCode, c ? languageOf(c.locale) : null);
  }
  return languageCache.get(countryCode) ?? null;
}

// Upsert one original category label for a country and link the product to
// it. Idempotent: repeated ingests refresh lastSeenAt and never duplicate.
// Unknown/absent labels are a no-op; failures are the caller's problem (they
// must never block product import).
export async function ingestSourceCategory(
  erp: string,
  countryCode: string,
  rawName: string | null | undefined,
  language?: string,
): Promise<void> {
  const name = (rawName ?? "").trim();
  if (!name || name.length > 200) return;
  const lang = language ?? (await languageForCountry(countryCode));
  const sc = await prisma.sourceCategory.upsert({
    where: { countryCode_name: { countryCode, name } },
    update: { lastSeenAt: new Date() },
    create: { countryCode, name, slug: slugifyTaxon(name), language: lang },
  });
  await prisma.productSourceCategory.upsert({
    where: { erpNumber_sourceCategoryId: { erpNumber: erp, sourceCategoryId: sc.id } },
    update: { assignedAt: new Date() },
    create: { erpNumber: erp, sourceCategoryId: sc.id },
  });
  // automatic enrichment: alias-map the label and assign the canonical
  // category right away; failures must never block the import
  try {
    await ensureAliasMapping(sc);
    await assignProductFromSourceCategories(erp, [sc.id]);
  } catch {
    // assignment is best-effort; the batch pass and review queue catch up
  }
}

// Ingest a breadcrumb path (deepest last, home/root entries removed) from a
// product page: creates the ancestor chain with parent links and links the
// product to every level, so the flat search category and the breadcrumb
// hierarchy both survive. Idempotent.
export async function ingestSourcePath(
  erp: string,
  countryCode: string,
  segments: string[],
  language?: string,
): Promise<void> {
  const cleaned = segments.map((s) => s.trim()).filter((s) => s && s.length <= 200).slice(0, 6);
  if (!cleaned.length) return;
  const lang = language ?? (await languageForCountry(countryCode));
  let parent: { id: number } | null = null;
  for (let i = 0; i < cleaned.length; i++) {
    const name = cleaned[i];
    const path = cleaned.slice(0, i + 1).join(" > ");
    const sc: SourceCategory = await prisma.sourceCategory.upsert({
      where: { countryCode_name: { countryCode, name } },
      update: { lastSeenAt: new Date() },
      create: {
        countryCode,
        name,
        slug: slugifyTaxon(name),
        language: lang,
        parentId: parent?.id ?? null,
        path,
      },
    });
    if (sc.parentId !== (parent?.id ?? null) && parent) {
      await prisma.sourceCategory.update({ where: { id: sc.id }, data: { parentId: parent.id, path } });
    }
    await prisma.productSourceCategory.upsert({
      where: { erpNumber_sourceCategoryId: { erpNumber: erp, sourceCategoryId: sc.id } },
      update: { assignedAt: new Date() },
      create: { erpNumber: erp, sourceCategoryId: sc.id },
    });
    try {
      await ensureAliasMapping(sc);
      await assignProductFromSourceCategories(erp, [sc.id]);
    } catch {
      // best-effort; the batch pass and review queue catch up
    }
    parent = { id: sc.id };
  }
}

// Create approved alias mappings for source categories that have none yet.
// Exact dictionary matches only; anything uncertain stays unmapped.
export async function autoMapUnmapped(limit = 500): Promise<{ mapped: number; remaining: number }> {
  const alias = categoryAliasMap();
  const slugs = [...new Set(alias.values())];
  const cats = await prisma.category.findMany({
    where: { slug: { in: slugs } },
    select: { id: true, slug: true },
  });
  const bySlug = new Map(cats.map((c) => [c.slug, c.id]));
  const mapped = await prisma.categoryMapping.findMany({
    where: { status: { in: ["approved", "pending", "rejected"] } },
    select: { sourceCategoryId: true },
  });
  const hasMapping = new Set(mapped.map((m) => m.sourceCategoryId));
  const pending = await prisma.sourceCategory.findMany({
    where: { id: { notIn: [...hasMapping] } },
    select: { id: true, slug: true },
    orderBy: { id: "asc" },
    take: limit,
  });
  let created = 0;
  for (const sc of pending) {
    const categoryId = alias.get(sc.slug) != null ? bySlug.get(alias.get(sc.slug)!) : undefined;
    if (!categoryId) continue;
    await prisma.categoryMapping.upsert({
      where: { sourceCategoryId_categoryId: { sourceCategoryId: sc.id, categoryId } },
      update: {},
      create: { sourceCategoryId: sc.id, categoryId, method: "alias", status: "approved", confidence: 0.9 },
    });
    created++;
  }
  const remaining = await prisma.sourceCategory.count({
    where: { mappings: { none: { status: { in: ["approved", "pending"] } } } },
  });
  return { mapped: created, remaining };
}

// Assign canonical categories to products from their source-category
// mappings, falling back to title classification. Priority:
//   1. verified ProductCategory rows (admin) survive untouched,
//   2. approved mappings of the product's source categories,
//   3. title-based classification (existing classifyTitle),
//   4. nothing — product stays unclassified.
export async function applyCategoryMappings(limit = 500): Promise<{
  assigned: number;
  fallback: number;
  scanned: number;
  remaining: number;
}> {
  let cursor = "";
  let assigned = 0;
  let fallback = 0;
  let scanned = 0;
  for (;;) {
    const products = await prisma.product.findMany({
      where: { removed: false, sourceCategories: { some: {} }, erpNumber: { gt: cursor } },
      orderBy: { erpNumber: "asc" },
      take: limit,
      select: {
        erpNumber: true,
        title: true,
        brandName: true,
        sourceCategories: { select: { sourceCategoryId: true } },
      },
    });
    if (!products.length) break;
    cursor = products[products.length - 1].erpNumber;
    for (const product of products) {
      scanned++;
      const existing = await prisma.productCategory.findMany({
        where: { erpNumber: product.erpNumber },
        select: { categoryId: true, source: true },
      });
      if (existing.some((e) => e.source === "verified")) continue;
      const approved = await prisma.categoryMapping.findMany({
        where: {
          sourceCategoryId: { in: product.sourceCategories.map((s) => s.sourceCategoryId) },
          status: "approved",
        },
        select: { categoryId: true },
      });
      const targets = [...new Set(approved.map((m) => m.categoryId))].filter(
        (id) => !existing.some((e) => e.categoryId === id),
      );
      for (const categoryId of targets) {
        await prisma.productCategory.upsert({
          where: { erpNumber_categoryId: { erpNumber: product.erpNumber, categoryId } },
          update: { source: "auto" },
          create: { erpNumber: product.erpNumber, categoryId, source: "auto", assignedBy: "mapping" },
        });
      }
      if (targets.length) {
        assigned++;
        continue;
      }
      // fallback: title classification only when the product has no
      // canonical category at all
      if (existing.length === 0) {
        const c = classifyTitle(product.title, product.brandName);
        if (c.categorySlug) {
          const cat = await prisma.category.findUnique({ where: { slug: c.categorySlug }, select: { id: true } });
          if (cat) {
            await prisma.productCategory.upsert({
              where: { erpNumber_categoryId: { erpNumber: product.erpNumber, categoryId: cat.id } },
              update: { source: "auto" },
              create: { erpNumber: product.erpNumber, categoryId: cat.id, source: "auto", assignedBy: "title" },
            });
            fallback++;
          }
        }
      }
    }
    if (products.length < limit) break;
  }
  const remaining = await prisma.product.count({
    where: { removed: false, categories: { none: {} } },
  });
  return { assigned, fallback, scanned, remaining };
}

// Admin diagnostics for the source-category section.
export async function getSourceCategoryStats(): Promise<{
  total: number;
  byCountry: { code: string; total: number; unmapped: number }[];
  unmapped: number;
}> {
  const [total, byCountryRaw, unmappedGroups] = await Promise.all([
    prisma.sourceCategory.count(),
    prisma.sourceCategory.groupBy({
      by: ["countryCode"],
      _count: { _all: true },
    }),
    prisma.sourceCategory.groupBy({
      by: ["countryCode"],
      where: { mappings: { none: { status: { in: ["approved", "pending"] } } } },
      _count: { _all: true },
    }),
  ]);
  const unmappedBy = new Map(unmappedGroups.map((g) => [g.countryCode, g._count._all]));
  return {
    total,
    byCountry: byCountryRaw
      .map((g) => ({ code: g.countryCode, total: g._count._all, unmapped: unmappedBy.get(g.countryCode) ?? 0 }))
      .sort((a, b) => b.total - a.total),
    unmapped: unmappedBy.size ? [...unmappedBy.values()].reduce((a, b) => a + b, 0) : 0,
  };
}
