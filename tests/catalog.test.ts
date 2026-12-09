import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { PrismaClient } from "@prisma/client";
import { seedTaxonomy } from "../src/lib/taxonomy.ts";
import { parseFilters, resolveFilterSlugs, runProductQuery, getFacets, rollUpTree, type ProductFilters } from "../src/lib/filters.ts";
import type { RawParams } from "../src/lib/filters.ts";

// Integration tests for the filtering engine, run against a dedicated SQLite
// database (tests/budgetlife-test.db, pushed by `npm test`). Fixtures intentionally
// include the cases that would have exposed the old country-filtering bug:
// products with multiple country listings, per-country prices that differ
// (A: PT €150 / DE €80 / FR €120), listings without prices and duplicate
// product-country upserts.

const prisma = new PrismaClient();

const F = (sp: RawParams): Promise<ProductFilters> => resolveFilterSlugs(parseFilters(sp));
const erps = async (sp: RawParams) => {
  const r = await runProductQuery(await F(sp));
  return { total: r.total, erps: r.products.map((p) => p.erpNumber).sort() };
};

before(async () => {
  // clean slate
  await prisma.productAttribute.deleteMany();
  await prisma.attributeDefinition.deleteMany();
  await prisma.productCategory.deleteMany();
  await prisma.snapshot.deleteMany();
  await prisma.listing.deleteMany();
  await prisma.product.deleteMany();
  await prisma.country.deleteMany();
  await prisma.brand.deleteMany();
  await prisma.category.deleteMany();

  for (const c of ["DE", "PT", "FR", "ES"]) {
    await prisma.country.create({
      data: { code: c, name: c, host: `www.lidl.${c.toLowerCase()}`, locale: "x", assortment: c, currency: "EUR" },
    });
  }
  await seedTaxonomy();

  const mk = async (erp: string, brandSlug: string, brandName: string, title: string) =>
    prisma.product.create({
      data: {
        erpNumber: erp,
        title,
        brandName,
        brandSlug,
        brandId: (await prisma.brand.findUnique({ where: { slug: brandSlug } }))?.id ?? null,
      },
    });

  const a = await mk("A1", "parkside-performance", "PARKSIDE PERFORMANCE", "Parkside Performance drill 20V");
  const b = await mk("B1", "parkside", "PARKSIDE", "Parkside screwdriver");
  const c = await mk("C1", "esmara", "ESMARA", "Esmara t-shirt");
  const d = await mk("D1", "parkside", "PARKSIDE", "Parkside saw");
  const e = await mk("E1", "silvercrest", "SILVERCREST", "Silvercrest kettle");
  const f = await mk("F1", "parkside", "PARKSIDE", "Parkside sander");
  const g = await mk("G2", "esmara-men", "ESMARA MEN", "Esmara Men shirt");

  const listing = (erp: string, cc: string, price: number | null, extra?: object) =>
    prisma.listing.create({
      data: {
        erpNumber: erp,
        countryCode: cc,
        currentPrice: price,
        currentPriceEur: price,
        currency: "EUR",
        stockOk: true,
        online: true,
        ...(extra ?? {}),
      },
    });

  await listing("A1", "PT", 150);
  await listing("A1", "DE", 80);
  await listing("A1", "FR", 120);
  await listing("B1", "DE", 19.99);
  await listing("B1", "FR", 21.99);
  await listing("C1", "PT", 12.99);
  await listing("D1", "DE", null); // listing without a price
  await listing("E1", "DE", 5, { online: false, stockOk: false }); // unavailable
  await listing("F1", "PT", 10, { oldPrice: 20, oldPriceEur: 20, promo: "-50%" });
  await listing("F1", "DE", 12);
  await listing("G2", "PT", 30);

  // duplicate-country guard: re-upserting the same pair must not create a row
  const beforeCount = await prisma.listing.count({ where: { erpNumber: "A1", countryCode: "PT" } });
  await prisma.listing.upsert({
    where: { erpNumber_countryCode: { erpNumber: "A1", countryCode: "PT" } },
    update: { currentPrice: 150, currentPriceEur: 150 },
    create: { erpNumber: "A1", countryCode: "PT", currentPrice: 150, currentPriceEur: 150, currency: "EUR", stockOk: true, online: true },
  });
  const afterCount = await prisma.listing.count({ where: { erpNumber: "A1", countryCode: "PT" } });
  assert.equal(beforeCount, 1);
  assert.equal(afterCount, 1);

  // categories: Power Tools + parent Tools and Machinery
  const powerTools = await prisma.category.findUnique({ where: { slug: "power-tools" } });
  const tools = await prisma.category.findUnique({ where: { slug: "tools-machinery" } });
  await prisma.productCategory.create({ data: { erpNumber: "B1", categoryId: powerTools!.id } });
  await prisma.productCategory.create({ data: { erpNumber: "F1", categoryId: powerTools!.id } });
  await prisma.productCategory.create({ data: { erpNumber: "F1", categoryId: tools!.id } });
});

after(async () => {
  await prisma.$disconnect();
});

describe("country filtering", () => {
  it("PT returns exactly the products with a PT listing", async () => {
    assert.deepEqual(await erps({ country: "PT" }), { total: 4, erps: ["A1", "C1", "F1", "G2"] });
  });

  it("DE returns exactly the products with a DE listing", async () => {
    assert.deepEqual(await erps({ country: "DE" }), { total: 5, erps: ["A1", "B1", "D1", "E1", "F1"] });
  });

  it("multiple countries OR together (any mode)", async () => {
    const r = await erps({ country: "PT,DE" });
    assert.equal(r.total, 7);
    assert.deepEqual(r.erps, ["A1", "B1", "C1", "D1", "E1", "F1", "G2"].sort());
  });

  it("all mode requires a listing in every selected country", async () => {
    assert.deepEqual(await erps({ country: "PT,DE", match: "all" }), { total: 2, erps: ["A1", "F1"] });
  });

  it("upserting the same product+country never duplicates listings", async () => {
    const n = await prisma.listing.count({ where: { erpNumber: "A1" } });
    assert.equal(n, 3);
  });
});

describe("country + price on the same listing", () => {
  it("PT with maxPrice 100 excludes A1 even though its DE listing is €80", async () => {
    assert.deepEqual(await erps({ country: "PT", maxPrice: "100" }), { total: 3, erps: ["C1", "F1", "G2"] });
  });

  it("PT with maxPrice 100 returns A1 only when DE is also selected", async () => {
    const r = await erps({ country: "PT,DE", maxPrice: "100" });
    assert.ok(r.erps.includes("A1"), "A1 must match via its €80 DE listing");
    assert.ok(r.erps.includes("G2"), "G2 (€30 PT) should match too");
    assert.ok(r.erps.includes("C1"));
  });

  it("legacy ParkPrice price syntax still works", async () => {
    assert.deepEqual(await erps({ country: "PT", price: "<15" }), { total: 2, erps: ["C1", "F1"] });
  });

  it("listings without a converted price are never treated as zero", async () => {
    const r = await runProductQuery(await F({ country: "DE", maxPrice: "3" }));
    assert.equal(r.total, 0, "D1 has a null price — it must not match a ≤€3 filter");
  });
});

describe("availability", () => {
  it("online filter excludes the unavailable listing", async () => {
    assert.deepEqual(await erps({ country: "DE", availability: "online" }), { total: 4, erps: ["A1", "B1", "D1", "F1"] });
  });

  it("unavailable filter matches E1 only", async () => {
    assert.deepEqual(await erps({ country: "DE", availability: "unavailable" }), { total: 1, erps: ["E1"] });
  });

  it("selecting a country does not imply availability", async () => {
    // default (listed) keeps E1 with its offline listing
    assert.deepEqual(await erps({ country: "DE" }), { total: 5, erps: ["A1", "B1", "D1", "E1", "F1"] });
  });
});

describe("brands", () => {
  it("parent brand includes sub-brand products", async () => {
    assert.deepEqual(await erps({ brand: "parkside" }), { total: 4, erps: ["A1", "B1", "D1", "F1"] });
  });

  it("sub-brand returns only its own products", async () => {
    assert.deepEqual(await erps({ brand: "parkside-performance" }), { total: 1, erps: ["A1"] });
  });

  it("multiple parents OR without duplicates", async () => {
    const r = await erps({ brand: "parkside,esmara" });
    assert.equal(r.total, 6);
    assert.equal(new Set(r.erps).size, r.erps.length);
    assert.deepEqual(r.erps, ["A1", "B1", "C1", "D1", "F1", "G2"]);
  });

  it("parent + its own child selected together does not duplicate", async () => {
    const r = await erps({ brand: "parkside,parkside-performance" });
    assert.deepEqual(r.erps, ["A1", "B1", "D1", "F1"]);
    assert.equal(new Set(r.erps).size, r.erps.length);
  });
});

describe("categories", () => {
  it("subcategory matches its own products", async () => {
    assert.deepEqual(await erps({ category: "power-tools" }), { total: 2, erps: ["B1", "F1"] });
  });

  it("parent category includes descendant products", async () => {
    assert.deepEqual(await erps({ category: "tools-machinery" }), { total: 2, erps: ["B1", "F1"] });
  });

  it("category and country combine", async () => {
    assert.deepEqual(await erps({ category: "power-tools", country: "PT" }), { total: 1, erps: ["F1"] });
  });
});

describe("promotions", () => {
  it("offer=yes matches discounted listings only", async () => {
    assert.deepEqual(await erps({ offer: "yes" }), { total: 1, erps: ["F1"] });
  });

  it("offer=no excludes discounted products", async () => {
    const r = await erps({ offer: "no", country: "PT" });
    assert.deepEqual(r.erps, ["A1", "C1", "G2"]);
  });
});

describe("sorting and pagination", () => {
  it("price-asc uses the qualifying country's listing", async () => {
    const r = await runProductQuery(await F({ country: "PT", sort: "price-asc" }));
    assert.deepEqual(
      r.products.map((p) => p.erpNumber),
      ["F1", "C1", "G2", "A1"],
    );
  });

  it("price-desc uses the qualifying country's listing", async () => {
    const r = await runProductQuery(await F({ country: "PT", sort: "price-desc" }));
    assert.equal(r.products[0].erpNumber, "A1");
  });

  it("display price comes from the selected country, never a cheaper unselected one", async () => {
    const r = await runProductQuery(await F({ country: "PT" }));
    const a = r.products.find((p) => p.erpNumber === "A1")!;
    assert.equal(a.listing?.countryCode, "PT");
    assert.equal(a.listing?.currentPriceEur, 150);
  });

  it("largest discount first", async () => {
    const r = await runProductQuery(await F({ sort: "discount", country: "PT" }));
    assert.equal(r.products[0].erpNumber, "F1");
  });

  it("pagination is stable, deduplicated and matches total", async () => {
    const base = await F({ country: "DE", sort: "name-asc" });
    const r = await runProductQuery({ ...base, pageSize: 2, page: 1 });
    assert.equal(r.total, 5);
    assert.equal(r.totalPages, 3);
    assert.equal(r.products.length, 2);
    const p2 = await runProductQuery({ ...base, pageSize: 2, page: 2 });
    const all = [...r.products, ...p2.products].map((p) => p.erpNumber);
    assert.equal(new Set(all).size, all.length, "pages must not overlap");
  });
});

describe("search", () => {
  it("exact IAN identifier wins", async () => {
    await prisma.product.update({ where: { erpNumber: "A1" }, data: { ians: '["9008007"]' } });
    assert.deepEqual(await erps({ id: "9008007" }), { total: 1, erps: ["A1"] });
    assert.deepEqual(await erps({ id: "9999999" }), { total: 0, erps: [] });
  });

  it("ERP code substring search", async () => {
    assert.deepEqual(await erps({ code: "B1" }), { total: 1, erps: ["B1"] });
  });

  it("text search works with filters", async () => {
    assert.deepEqual(await erps({ q: "drill", brand: "parkside-performance", country: "PT" }), { total: 1, erps: ["A1"] });
    assert.deepEqual(await erps({ q: "drill", brand: "esmara" }), { total: 0, erps: [] });
  });
});

describe("facets", () => {
  it("country facet counts distinct products per country", async () => {
    const facets = await getFacets(await F({ brand: "parkside" }));
    const pt = facets.countries.find((c) => c.code === "PT");
    const de = facets.countries.find((c) => c.code === "DE");
    assert.equal(pt?.count, 2, "parkside products with a PT listing: A1, F1");
    assert.equal(de?.count, 4, "parkside products with a DE listing: A1, B1, D1, F1");
  });

  it("brand facet rolls sub-brand counts into parents", async () => {
    const facets = await getFacets(await F({}));
    const parent = facets.brands.find((b) => b.slug === "parkside");
    const counts = rollUpTree(facets.brands);
    assert.equal(counts.get(parent!.id), 4);
  });

  it("price bounds come from qualifying listings only", async () => {
    const facets = await getFacets(await F({ country: "PT" }));
    assert.equal(facets.priceMin, 10);
    assert.equal(facets.priceMax, 150);
  });
});

describe("virtual base sub-line (Parkside Green)", () => {
  it("brand=parkside-green returns plain Parkside products only", async () => {
    const r = await erps({ brand: "parkside-green" });
    assert.deepEqual(r, { total: 3, erps: ["B1", "D1", "F1"] });
  });

  it("brand=parkside still includes Parkside Performance", async () => {
    const r = await erps({ brand: "parkside" });
    assert.deepEqual(r.erps, ["A1", "B1", "D1", "F1"]);
  });

  it("base-only + sub-brand selections combine without duplicates", async () => {
    const r = await erps({ brand: "parkside-green,parkside-performance" });
    assert.deepEqual(r.erps, ["A1", "B1", "D1", "F1"]);
  });

  it("base-only scope combines with country and price on the same listing", async () => {
    const r = await erps({ brand: "parkside-green", country: "PT" });
    assert.deepEqual(r.erps, ["F1"], "A1 is Performance and must not match the base-only scope");
  });

  it("facet shows the virtual base row under its parent without double counting", async () => {
    const facets = await getFacets(await F({}));
    const parent = facets.brands.find((b) => b.slug === "parkside");
    const green = facets.brands.find((b) => b.slug === "parkside-green");
    assert.ok(parent && green, "both parent and base row must be listed");
    assert.equal(green!.parentId, parent!.id);
    assert.equal(green!.name, "Parkside Green");
    assert.equal(green!.count, 3, "parent's own (base) products");
    const counts = rollUpTree(facets.brands);
    assert.equal(counts.get(parent!.id), 4, "rolled-up total must not double-count the base row");
  });
});
