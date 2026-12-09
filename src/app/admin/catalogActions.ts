"use server";

import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/db";
import { guardAdmin } from "@/lib/admin";
import { recordAudit } from "@/lib/audit";
import { seedTaxonomy, slugifyTaxon, linkProductBrands, isAttributeDataType } from "@/lib/taxonomy";
import { reclassifyBatch } from "@/lib/classify";
import {
  ingestSourceCategory,
  autoMapUnmapped,
  applyCategoryMappings,
  assignProductsForSourceCategory,
} from "@/lib/sourcecategories";
import { backfillListingEur } from "@/lib/eur";
import { setFlash } from "./flash";

const guard = () => guardAdmin("quality");

function fail(e: unknown): never {
  const message = e instanceof Error ? e.message : String(e);
  setFlash(message.slice(0, 300), false);
  return undefined as never;
}

function str(v: FormDataEntryValue | null, max = 200): string {
  return String(v ?? "").trim().slice(0, max);
}

function audit(actor: string, action: string, target: string) {
  void recordAudit({ actor, action, target, outcome: "ok" }).catch(() => {});
}

export async function adminSeedTaxonomy() {
  try {
    const admin = await guard();
    const res = await seedTaxonomy();
    setFlash(`Taxonomy ensured: ${res.brands} brands, ${res.categories} categories, ${res.translations} translations (existing rows untouched).`);
    audit(admin.email, "taxonomy.seed", `${res.brands} brands, ${res.categories} categories, ${res.translations} translations`);
    revalidatePath("/admin");
    revalidatePath("/products");
  } catch (e) {
    fail(e);
  }
}

export async function adminLinkBrands() {
  try {
    const admin = await guard();
    const res = await linkProductBrands();
    setFlash(
      `Linked ${res.linked} products to canonical brands` +
        (res.upgraded ? `, ${res.upgraded} upgraded to a sub-brand detected in the title (e.g. Parkside → Parkside Performance)` : "") +
        "." +
        (res.unrecognised.length ? ` Unrecognised labels left for review: ${res.unrecognised.slice(0, 8).join(", ")}.` : ""),
      res.unrecognised.length === 0,
    );
    audit(admin.email, "taxonomy.linkBrands", `linked=${res.linked} upgraded=${res.upgraded}`);
    revalidatePath("/admin");
    revalidatePath("/products");
  } catch (e) {
    fail(e);
  }
}

export async function adminBackfillEur() {
  try {
    const admin = await guard();
    const res = await backfillListingEur(500);
    setFlash(
      `EUR backfill batch: ${res.updated} listings updated, ${res.unconvertible} unconvertible (missing fx rate), ${res.missingPrice} without a price.` +
        (res.updated > 0 ? " Run again until 0 updated." : " Nothing left to convert."),
      res.unconvertible === 0,
    );
    audit(admin.email, "prices.backfillEur", `updated=${res.updated}`);
    revalidatePath("/admin");
    revalidatePath("/products");
  } catch (e) {
    fail(e);
  }
}

export async function adminSaveBrand(formData: FormData) {
  try {
    const admin = await guard();
    const id = Number(formData.get("id") || 0);
    const name = str(formData.get("name"), 80);
    if (!name) throw new Error("Brand name is required");
    const parentRaw = str(formData.get("parent"), 40);
    let parentId: number | null = null;
    if (parentRaw) {
      parentId = Number(parentRaw);
      if (!Number.isInteger(parentId)) throw new Error("Invalid parent brand");
      if (id && parentId === id) throw new Error("A brand cannot be its own parent");
    }
    if (id) {
      await prisma.brand.update({ where: { id }, data: { name, parentId } });
      setFlash(`Brand #${id} updated.`);
      audit(admin.email, "taxonomy.brand.update", `id=${id} name=${name}`);
    } else {
      const slug = slugifyTaxon(str(formData.get("slug"), 80) || name);
      const existing = await prisma.brand.findUnique({ where: { slug } });
      if (existing) throw new Error(`Brand slug "${slug}" already exists`);
      await prisma.brand.create({ data: { name, slug, parentId } });
      setFlash(`Brand "${name}" created.`);
      audit(admin.email, "taxonomy.brand.create", `slug=${slug}`);
    }
    revalidatePath("/admin");
    revalidatePath("/products");
  } catch (e) {
    fail(e);
  }
}

export async function adminMergeBrand(formData: FormData) {
  try {
    const admin = await guard();
    const fromId = Number(formData.get("fromId") || 0);
    const toId = Number(formData.get("toId") || 0);
    if (!fromId || !toId || fromId === toId) throw new Error("Pick two different brands");
    const [from, to] = await Promise.all([prisma.brand.findUnique({ where: { id: fromId } }), prisma.brand.findUnique({ where: { id: toId } })]);
    if (!from || !to) throw new Error("Unknown brand");
    const moved = await prisma.product.updateMany({ where: { brandId: from.id }, data: { brandId: to.id } });
    await prisma.brand.update({ where: { id: to.id }, data: { parentId: from.parentId } });
    await prisma.brand.delete({ where: { id: from.id } });
    setFlash(`Merged "${from.name}" into "${to.name}" — ${moved.count} products moved.`);
    audit(admin.email, "taxonomy.brand.merge", `${from.slug} -> ${to.slug} products=${moved.count}`);
    revalidatePath("/admin");
    revalidatePath("/products");
  } catch (e) {
    fail(e);
  }
}

export async function adminAssignBrand(formData: FormData) {
  try {
    const admin = await guard();
    const erp = str(formData.get("erp"), 40);
    const brandId = Number(formData.get("brandId") || 0);
    const p = await prisma.product.findUnique({ where: { erpNumber: erp } });
    if (!p) throw new Error("Unknown product");
    const brand = brandId ? await prisma.brand.findUnique({ where: { id: brandId } }) : null;
    if (brandId && !brand) throw new Error("Unknown brand");
    await prisma.product.update({ where: { erpNumber: erp }, data: { brandId: brandId || null, brandSource: brandId ? "admin" : null } });
    setFlash(brand ? `${erp} assigned to ${brand.name} (manual — survives crawler updates).` : `${erp} unassigned from brands.`);
    audit(admin.email, "taxonomy.brand.assign", `${erp} -> ${brand?.slug ?? "none"}`);
    revalidatePath("/admin");
    revalidatePath("/products");
  } catch (e) {
    fail(e);
  }
}

export async function adminSaveCategory(formData: FormData) {
  try {
    const admin = await guard();
    const id = Number(formData.get("id") || 0);
    const name = str(formData.get("name"), 80);
    if (!name) throw new Error("Category name is required");
    const parentRaw = str(formData.get("parent"), 40);
    let parentId: number | null = null;
    if (parentRaw) {
      parentId = Number(parentRaw);
      if (!Number.isInteger(parentId)) throw new Error("Invalid parent category");
      if (id && parentId === id) throw new Error("A category cannot be its own parent");
    }
    const displayOrder = Number(formData.get("displayOrder") || 0) || 0;
    const activeRaw = formData.get("isActive");
    const isActive = activeRaw != null ? activeRaw === "on" || activeRaw === "true" : undefined;
    if (id) {
      // prevent circular parents: walk up the ancestor chain
      if (parentId != null) {
        const all = await prisma.category.findMany({ select: { id: true, parentId: true } });
        const parentOf = new Map(all.map((c) => [c.id, c.parentId]));
        const seen = new Set([id]);
        let cur: number | null = parentId;
        while (cur != null) {
          if (seen.has(cur)) throw new Error("Moving the category here would create a circular parent chain");
          seen.add(cur);
          cur = parentOf.get(cur) ?? null;
        }
      }
      await prisma.category.update({
        where: { id },
        data: { name, parentId, displayOrder, ...(isActive === undefined ? {} : { isActive }) },
      });
      setFlash(`Category #${id} updated.`);
      audit(admin.email, "taxonomy.category.update", `id=${id} name=${name}`);
    } else {
      const slug = slugifyTaxon(str(formData.get("slug"), 80) || name);
      const existing = await prisma.category.findUnique({ where: { slug } });
      if (existing) throw new Error(`Category slug "${slug}" already exists`);
      await prisma.category.create({ data: { name, slug, parentId, displayOrder } });
      setFlash(`Category "${name}" created.`);
      audit(admin.email, "taxonomy.category.create", `slug=${slug}`);
    }
    revalidatePath("/admin");
    revalidatePath("/products");
  } catch (e) {
    fail(e);
  }
}

export async function adminAssignCategory(formData: FormData) {
  try {
    const admin = await guard();
    const erp = str(formData.get("erp"), 40);
    const categoryId = Number(formData.get("categoryId") || 0);
    const p = await prisma.product.findUnique({ where: { erpNumber: erp } });
    if (!p) throw new Error("Unknown product");
    const category = await prisma.category.findUnique({ where: { id: categoryId } });
    if (!category) throw new Error("Unknown category");
    await prisma.productCategory.upsert({
      where: { erpNumber_categoryId: { erpNumber: erp, categoryId } },
      update: { source: "verified" },
      create: { erpNumber: erp, categoryId, assignedBy: `admin:${admin.email}`, source: "verified" },
    });
    setFlash(`${erp} assigned to ${category.name} (verified — survives automatic re-classification).`);
    audit(admin.email, "taxonomy.category.assign", `${erp} -> ${category.slug}`);
    revalidatePath("/admin");
    revalidatePath("/products");
  } catch (e) {
    fail(e);
  }
}

export async function adminUnassignCategory(formData: FormData) {
  try {
    const admin = await guard();
    const erp = str(formData.get("erp"), 40);
    const categoryId = Number(formData.get("categoryId") || 0);
    await prisma.productCategory.deleteMany({ where: { erpNumber: erp, categoryId } });
    setFlash(`Category #${categoryId} removed from ${erp}.`);
    audit(admin.email, "taxonomy.category.unassign", `${erp} -/-> ${categoryId}`);
    revalidatePath("/admin");
    revalidatePath("/products");
  } catch (e) {
    fail(e);
  }
}

export async function adminSaveAttributeValue(formData: FormData) {
  try {
    const admin = await guard();
    const erp = str(formData.get("erp"), 40);
    const attributeId = Number(formData.get("attributeId") || 0);
    const raw = str(formData.get("value"), 200);
    const p = await prisma.product.findUnique({ where: { erpNumber: erp } });
    if (!p) throw new Error("Unknown product");
    const def = await prisma.attributeDefinition.findUnique({ where: { id: attributeId } });
    if (!def) throw new Error("Unknown attribute");
    const data: { valueText?: string; valueNumber?: number; valueBoolean?: boolean } = {};
    if (raw === "") {
      await prisma.productAttribute.deleteMany({ where: { erpNumber: erp, attributeId } });
      setFlash(`${def.name} cleared for ${erp}.`);
      audit(admin.email, "taxonomy.attribute.clear", `${erp}:${def.slug}`);
      revalidatePath("/admin");
      revalidatePath("/products");
      return;
    }
    if (def.dataType === "number") {
      const n = Number(raw.replace(",", "."));
      if (!Number.isFinite(n)) throw new Error(`"${raw}" is not a number`);
      data.valueNumber = n;
    } else if (def.dataType === "boolean") {
      if (!/^(yes|no)$/i.test(raw)) throw new Error('Boolean value must be "yes" or "no"');
      data.valueBoolean = /^yes$/i.test(raw);
    } else {
      data.valueText = raw;
    }
    await prisma.productAttribute.upsert({
      where: { erpNumber_attributeId: { erpNumber: erp, attributeId } },
      update: { ...data, source: "verified" },
      create: { erpNumber: erp, attributeId, ...data, source: "verified" },
    });
    setFlash(`${def.name} = "${raw}" saved for ${erp} (verified — survives re-classification).`);
    audit(admin.email, "taxonomy.attribute.correct", `${erp}:${def.slug}=${raw}`);
    revalidatePath("/admin");
    revalidatePath("/products");
  } catch (e) {
    fail(e);
  }
}

export async function adminReclassify() {
  try {
    const admin = await guard();
    const res = await reclassifyBatch(500);
    setFlash(
      `Re-classification batch: ${res.processed} products classified, ${res.needsReview} flagged for review, ${res.remaining} not yet classified. Run again until 0 remaining.`,
    );
    audit(admin.email, "taxonomy.reclassify", `processed=${res.processed} review=${res.needsReview}`);
    revalidatePath("/admin");
    revalidatePath("/products");
  } catch (e) {
    fail(e);
  }
}

// One-click backfill for existing products: seed the taxonomy, link brands,
// alias-map unmapped source categories, assign canonical categories from
// approved mappings (with title fallback) and classify titles/attributes.
// Every step is idempotent and verified/manual values are preserved, so the
// action is safe to repeat until the remaining counters reach 0.
export async function adminBackfillTaxonomy() {
  try {
    const admin = await guard();
    const seeded = await seedTaxonomy();
    const brands = await linkProductBrands();
    const mapped = await autoMapUnmapped(500);
    let assigned = 0;
    let fallback = 0;
    let remaining = 0;
    for (let i = 0; i < 20; i++) {
      const res = await applyCategoryMappings(500);
      assigned += res.assigned;
      fallback += res.fallback;
      remaining = res.remaining;
      if (res.remaining === 0 || (res.assigned === 0 && res.fallback === 0)) break;
    }
    let classified = 0;
    let review = 0;
    for (let i = 0; i < 10; i++) {
      const res = await reclassifyBatch(500);
      classified += res.processed;
      review += res.needsReview;
      if (res.processed === 0) break;
    }
    setFlash(
      `Backfill done: taxonomy ensured (${seeded.brands} brands, ${seeded.categories} categories), ${brands.linked} products linked to brands` +
        (brands.unrecognised.length ? ` (${brands.unrecognised.length} unrecognised brand labels for review)` : "") +
        `, ${mapped.mapped} source categories alias-mapped (${mapped.remaining} unmapped), ${assigned} products categorised from mappings + ${fallback} from titles (${remaining} still unclassified), ${classified} products classified (${review} need review). Repeat to continue if counters are non-zero.`,
      remaining === 0,
    );
    audit(
      admin.email,
      "taxonomy.backfill",
      `linked=${brands.linked} mapped=${mapped.mapped} assigned=${assigned} title=${fallback} classified=${classified}`,
    );
    revalidatePath("/admin");
    revalidatePath("/products");
  } catch (e) {
    fail(e);
  }
}

export async function adminSaveAttribute(formData: FormData) {
  try {
    const admin = await guard();
    const id = Number(formData.get("id") || 0);
    const name = str(formData.get("name"), 80);
    if (!name) throw new Error("Attribute name is required");
    const dataType = str(formData.get("dataType"), 20);
    if (!isAttributeDataType(dataType)) throw new Error("Data type must be text, number or boolean");
    const unit = str(formData.get("unit"), 20) || null;
    const parentRaw = str(formData.get("category"), 40);
    const categoryId = parentRaw ? Number(parentRaw) : null;
    if (categoryId != null && !Number.isInteger(categoryId)) throw new Error("Invalid category");
    const filterable = formData.get("filterable") === "on";
    const displayOrder = Number(formData.get("displayOrder") || 0) || 0;
    if (id) {
      await prisma.attributeDefinition.update({ where: { id }, data: { name, dataType, unit, categoryId, filterable, displayOrder } });
      setFlash(`Attribute #${id} updated.`);
      audit(admin.email, "taxonomy.attribute.update", `id=${id} name=${name}`);
    } else {
      const slug = slugifyTaxon(str(formData.get("slug"), 80) || name);
      const existing = await prisma.attributeDefinition.findUnique({ where: { slug } });
      if (existing) throw new Error(`Attribute slug "${slug}" already exists`);
      await prisma.attributeDefinition.create({ data: { name, slug, dataType, unit, categoryId, filterable, displayOrder } });
      setFlash(`Attribute "${name}" created.`);
      audit(admin.email, "taxonomy.attribute.create", `slug=${slug}`);
    }
    revalidatePath("/admin");
    revalidatePath("/products");
  } catch (e) {
    fail(e);
  }
}

export async function adminAutoMapCategories() {
  try {
    const admin = await guard();
    const res = await autoMapUnmapped(500);
    setFlash(
      `Alias mapping pass: ${res.mapped} source categories mapped from the curated dictionary, ${res.remaining} still unmapped. Run again until 0.`,
    );
    audit(admin.email, "taxonomy.sourcecategory.automap", `mapped=${res.mapped} remaining=${res.remaining}`);
    revalidatePath("/admin");
    revalidatePath("/products");
  } catch (e) {
    fail(e);
  }
}

export async function adminApplyCategoryMappings() {
  try {
    const admin = await guard();
    const res = await applyCategoryMappings(500);
    setFlash(
      `Category assignment pass: ${res.assigned} products classified from approved mappings, ${res.fallback} from title classification, ${res.remaining} still unclassified. Run again until 0.`,
    );
    audit(admin.email, "taxonomy.sourcecategory.apply", `mapping=${res.assigned} title=${res.fallback} remaining=${res.remaining}`);
    revalidatePath("/admin");
    revalidatePath("/products");
  } catch (e) {
    fail(e);
  }
}

export async function adminMapSourceCategory(formData: FormData) {
  try {
    const admin = await guard();
    const sourceCategoryId = Number(formData.get("sourceCategoryId") || 0);
    const categoryId = Number(formData.get("categoryId") || 0);
    const sc = await prisma.sourceCategory.findUnique({ where: { id: sourceCategoryId }, include: { country: true } });
    if (!sc) throw new Error("Unknown source category");
    const category = await prisma.category.findUnique({ where: { id: categoryId } });
    if (!category) throw new Error("Unknown canonical category");
    // approved manual mapping wins: disable automatic rows for this source
    await prisma.categoryMapping.updateMany({
      where: { sourceCategoryId, method: { not: "manual" } },
      data: { status: "disabled" },
    });
    await prisma.categoryMapping.upsert({
      where: { sourceCategoryId_categoryId: { sourceCategoryId, categoryId } },
      update: { method: "manual", status: "approved", confidence: 1, reviewedBy: admin.email, reviewedAt: new Date() },
      create: {
        sourceCategoryId,
        categoryId,
        method: "manual",
        status: "approved",
        confidence: 1,
        reviewedBy: admin.email,
        reviewedAt: new Date(),
      },
    });
    // apply to every product already linked to this source category, so the
    // mapping is live immediately instead of waiting for the batch pass
    const applied = await assignProductsForSourceCategory(sourceCategoryId);
    setFlash(`"${sc.name}" (${sc.country.code}) mapped to ${category.name}${applied ? `, applied to ${applied} products` : ""}.`);
    audit(admin.email, "taxonomy.sourcecategory.map", `${sc.country.code}:${sc.slug} -> ${category.slug}`);
    revalidatePath("/admin");
    revalidatePath("/products");
  } catch (e) {
    fail(e);
  }
}

export async function adminSetMappingStatus(formData: FormData) {
  try {
    const admin = await guard();
    const mappingId = Number(formData.get("mappingId") || 0);
    const status = str(formData.get("status"), 20);
    if (!["approved", "pending", "rejected", "disabled"].includes(status)) throw new Error("Invalid mapping status");
    const m = await prisma.categoryMapping.update({
      where: { id: mappingId },
      data: { status, reviewedBy: admin.email, reviewedAt: new Date() },
      include: { sourceCategory: { include: { country: true } }, category: true },
    });
    let appliedNote = "";
    if (status === "approved") {
      const applied = await assignProductsForSourceCategory(m.sourceCategoryId);
      if (applied) appliedNote = ` Applied to ${applied} products.`;
    }
    setFlash(`Mapping "${m.sourceCategory.name}" -> ${m.category.name} set to ${status}.${appliedNote}`);
    audit(admin.email, "taxonomy.sourcecategory.status", `${m.id}=${status}`);
    revalidatePath("/admin");
    revalidatePath("/products");
  } catch (e) {
    fail(e);
  }
}

export async function adminSaveCategoryTranslation(formData: FormData) {
  try {
    const admin = await guard();
    const categoryId = Number(formData.get("categoryId") || 0);
    const language = str(formData.get("language"), 5).toLowerCase();
    const name = str(formData.get("name"), 120);
    if (!/^[a-z]{2}$/.test(language)) throw new Error("Language must be a 2-letter code (de, fr, pt, ...)");
    if (!name) throw new Error("Translation name is required");
    const category = await prisma.category.findUnique({ where: { id: categoryId } });
    if (!category) throw new Error("Unknown category");
    await prisma.categoryTranslation.upsert({
      where: { categoryId_language: { categoryId, language } },
      update: { name },
      create: { categoryId, language, name },
    });
    setFlash(`${language.toUpperCase()} translation for ${category.name} saved: "${name}".`);
    audit(admin.email, "taxonomy.translation.save", `${category.slug}:${language}`);
    revalidatePath("/admin");
  } catch (e) {
    fail(e);
  }
}

export async function adminIngestCategoryLabel(formData: FormData) {
  try {
    const admin = await guard();
    const erp = str(formData.get("erp"), 40);
    const countryCode = str(formData.get("country"), 2).toUpperCase();
    const name = str(formData.get("name"), 200);
    if (!erp) throw new Error("ERP number is required");
    if (!/^[A-Z]{2}$/.test(countryCode)) throw new Error("Invalid country code");
    const country = await prisma.country.findUnique({ where: { code: countryCode } });
    if (!country) throw new Error("Unknown country");
    await ingestSourceCategory(erp, countryCode, name || null);
    setFlash(name ? `Source category "${name}" linked to ${erp} (${countryCode}).` : `No label stored for ${erp}.`);
    audit(admin.email, "taxonomy.sourcecategory.ingest", `${erp}:${countryCode}=${name}`);
    revalidatePath("/admin");
  } catch (e) {
    fail(e);
  }
}
