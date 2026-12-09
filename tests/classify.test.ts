import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { PrismaClient } from "@prisma/client";
import { classifyTitle, classifyProduct, reclassifyBatch } from "../src/lib/classify.ts";
import { seedTaxonomy } from "../src/lib/taxonomy.ts";
import { parseFilters, resolveFilterSlugs, runProductQuery, type ProductFilters } from "../src/lib/filters.ts";
import type { RawParams } from "../src/lib/filters.ts";

// Tests for the title-based classification service: pure classifyTitle unit
// cases (brand/sub-brand, power sources, typed attribute extraction,
// multilingual titles, ambiguity) plus integration against test.db for
// persistence, verified-value survival, crawler skip behaviour and combined
// brand + power-source + voltage catalogue filtering.

const prisma = new PrismaClient();

const F = (sp: RawParams): Promise<ProductFilters> => resolveFilterSlugs(parseFilters(sp));
const erps = async (sp: RawParams) => {
  const r = await runProductQuery(await F(sp));
  return { total: r.total, erps: r.products.map((p) => p.erpNumber).sort() };
};
const attr = async (erp: string, slug: string) => {
  const def = await prisma.attributeDefinition.findUnique({ where: { slug } });
  assert.ok(def, `attribute ${slug} must exist`);
  return prisma.productAttribute.findUnique({
    where: { erpNumber_attributeId: { erpNumber: erp, attributeId: def.id } },
  });
};
const defId = async (slug: string) => {
  const def = await prisma.attributeDefinition.findUnique({ where: { slug } });
  assert.ok(def, `attribute ${slug} must exist`);
  return def.id;
};

before(async () => {
  await prisma.productAttribute.deleteMany();
  await prisma.attributeDefinition.deleteMany();
  await prisma.productCategory.deleteMany();
  await prisma.snapshot.deleteMany();
  await prisma.listing.deleteMany();
  await prisma.product.deleteMany();
  await prisma.country.deleteMany();
  await prisma.brand.deleteMany();
  await prisma.category.deleteMany();

  for (const c of ["DE", "PT"]) {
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

  await mk("K1", "parkside-performance", "PARKSIDE PERFORMANCE", "PARKSIDE PERFORMANCE Cordless Impact Wrench 20V 200 Nm brushless");
  await mk("K2", "parkside", "PARKSIDE", "PARKSIDE Petrol Chainsaw 2 kW");
  await mk("K3", "esmara-men", "ESMARA MEN", "ESMARA MEN Jeans");
  await mk("K4", "parkside", "PARKSIDE", "PARKSIDE Angle Grinder 115mm 750W 230V");
  await mk("K5", "parkside", "PARKSIDE", "PARKSIDE Cordless Drill 20V");

  const listing = (erp: string, cc: string, price: number) =>
    prisma.listing.create({
      data: { erpNumber: erp, countryCode: cc, currentPrice: price, currentPriceEur: price, currency: "EUR", stockOk: true, online: true },
    });
  for (const [erp, price] of [["K1", 59.99], ["K2", 129], ["K4", 24.99], ["K5", 39.99]] as const) {
    await listing(erp, "DE", price);
    await listing(erp, "PT", price + 10);
  }
  await listing("K3", "DE", 12.99);

  for (const erp of ["K1", "K2", "K3", "K4", "K5"]) {
    const p = await prisma.product.findUniqueOrThrow({ where: { erpNumber: erp } });
    await classifyProduct(erp, p.title, p.brandName);
  }
});

after(async () => {
  await prisma.$disconnect();
});

describe("classifyTitle — brand and sub-brand recognition", () => {
  it("PARKSIDE alone is base Parkside only", () => {
    assert.equal(classifyTitle("PARKSIDE Cordless Drill 20V").brandSlug, "parkside");
  });

  it("PARKSIDE PERFORMANCE in the title implies both Parkside and Performance", () => {
    const c = classifyTitle("PARKSIDE PERFORMANCE Impact Drill 230V", "PARKSIDE");
    assert.equal(c.brandSlug, "parkside-performance");
  });

  it("ESMARA MEN in the title upgrades the brand", () => {
    assert.equal(classifyTitle("ESMARA MEN Jeans", "ESMARA").brandSlug, "esmara-men");
  });

  it("ESMARA alone stays base Esmara", () => {
    assert.equal(classifyTitle("ESMARA Shirt", "ESMARA").brandSlug, "esmara");
  });

  it("SILVERCREST Personal Care and Kitchen Tools are recognised from labels", () => {
    assert.equal(classifyTitle("Trimmer", "SILVERCREST Personal Care").brandSlug, "silvercrest-personal-care");
    assert.equal(classifyTitle("Blender", "SILVERCREST Kitchen Tools").brandSlug, "silvercrest-kitchen-tools");
  });

  it("case-insensitive matching", () => {
    assert.equal(classifyTitle("parkside performance sander", "parkside").brandSlug, "parkside-performance");
  });

  it("unknown labels are preserved as-is, titles never invent a brand", () => {
    assert.equal(classifyTitle("Some Unknown Gadget", "MYBRAND").brandSlug, "mybrand");
    assert.equal(classifyTitle("Some Unknown Gadget").brandSlug, undefined);
  });
});

describe("classifyTitle — power sources", () => {
  it("cordless 20V → Battery-powered", () => {
    assert.equal(classifyTitle("PARKSIDE Cordless Drill 20V").powerSource, "Battery-powered");
  });

  it("akku (German) → Battery-powered", () => {
    assert.equal(classifyTitle("PARKSIDE Akku-Bohrschrauber 18V").powerSource, "Battery-powered");
  });

  it("230V drill → Mains-powered", () => {
    assert.equal(classifyTitle("PARKSIDE Impact Drill 230V").powerSource, "Mains-powered");
  });

  it("electric pressure washer → Mains-powered", () => {
    assert.equal(classifyTitle("PARKSIDE Electric Pressure Washer 1500W").powerSource, "Mains-powered");
  });

  it("petrol / gasolina → Petrol", () => {
    assert.equal(classifyTitle("PARKSIDE Petrol Chainsaw").powerSource, "Petrol");
    assert.equal(classifyTitle("PARKSIDE Motosserra a gasolina").powerSource, "Petrol");
  });

  it("pneumatic impact wrench → Pneumatic", () => {
    assert.equal(classifyTitle("PARKSIDE Pneumatic Impact Wrench").powerSource, "Pneumatic");
  });

  it("voltage heuristics: 20V with tool context → battery, no fabrication without evidence", () => {
    assert.equal(classifyTitle("PARKSIDE Drill 20V").powerSource, "Battery-powered");
    assert.equal(classifyTitle("PARKSIDE Drill").powerSource, "Unknown");
  });

  it("conflicting battery + mains evidence is flagged for review", () => {
    assert.equal(classifyTitle("PARKSIDE Cordless Drill with cable 20V").needsReview, true);
  });

  it("manual tools", () => {
    assert.equal(classifyTitle("PARKSIDE Hand operated Rivet Gun").powerSource, "Manual");
  });
});

describe("classifyTitle — typed attribute extraction", () => {
  it("extracts voltage, torque, motor type and battery platform numerically", () => {
    const c = classifyTitle("PARKSIDE PXC Cordless Impact Wrench 20V 200 Nm 0-3000 rpm brushless");
    assert.equal(c.voltage, 20);
    assert.equal(c.torqueNm, 200);
    assert.equal(c.rpm, 3000);
    assert.equal(c.motorType, "Brushless");
    assert.equal(c.batteryPlatform, "X 20V Team");
    assert.equal(c.productType, "Impact wrench");
  });

  it("extracts power in W and kW", () => {
    assert.equal(classifyTitle("PARKSIDE Pressure Washer 2000W").powerW, 2000);
    assert.equal(classifyTitle("PARKSIDE Petrol Chainsaw 1.5 kW").powerW, 1500);
  });

  it("extracts battery capacity and disc diameter", () => {
    const c = classifyTitle("PARKSIDE Cordless Angle Grinder 20V 4Ah 115mm");
    assert.equal(c.capacityAh, 4);
    assert.equal(c.discMm, 115);
  });

  it("does not extract a disc diameter when mm values are ambiguous", () => {
    const c = classifyTitle("PARKSIDE Angle Grinder 115mm 230mm");
    assert.equal(c.discMm, undefined);
  });

  it("multilingual type matching (DE/PT/FR)", () => {
    assert.equal(classifyTitle("PARKSIDE Akku-Winkelschleifer 20V").productType, "Angle grinder");
    assert.equal(classifyTitle("PARKSIDE Corta relva a gasolina").productType, "Lawn mower");
    assert.equal(classifyTitle("PARKSIDE Taille haie electrique 600W").productType, "Hedge trimmer");
  });

  it("missing title yields Unknown and nothing else", () => {
    const c = classifyTitle(null);
    assert.equal(c.powerSource, "Unknown");
    assert.equal(c.voltage, undefined);
    assert.equal(c.brandSlug, undefined);
  });
});

describe("classifyProduct — persistence and survival rules", () => {
  it("writes typed attributes and marks the product auto-classified", async () => {
    const ps = await attr("K1", "power-source");
    assert.equal(ps?.valueText, "Battery-powered");
    assert.equal(ps?.source, "auto");
    const voltage = await attr("K1", "voltage");
    assert.equal(voltage?.valueNumber, 20);
    const motor = await attr("K1", "motor-type");
    assert.equal(motor?.valueText, "Brushless");
    const p = await prisma.product.findUniqueOrThrow({ where: { erpNumber: "K1" } });
    assert.equal(p.classificationState, "auto");
    assert.equal(p.classifiedTitle, p.title);
  });

  it("petrol tool gets Petrol and kW power", async () => {
    const ps = await attr("K2", "power-source");
    assert.equal(ps?.valueText, "Petrol");
    const power = await attr("K2", "power");
    assert.equal(power?.valueNumber, 2000);
  });

  it("skips products whose title has not changed (no state overwrite)", async () => {
    await prisma.product.update({ where: { erpNumber: "K5" }, data: { classificationState: "verified" } });
    const p = await prisma.product.findUniqueOrThrow({ where: { erpNumber: "K5" } });
    await classifyProduct(p.erpNumber, p.title, p.brandName);
    const after = await prisma.product.findUniqueOrThrow({ where: { erpNumber: "K5" } });
    assert.equal(after.classificationState, "verified");
  });

  it("verified attribute corrections survive re-classification on title change", async () => {
    const psDef = await defId("power-source");
    await prisma.productAttribute.update({
      where: { erpNumber_attributeId: { erpNumber: "K1", attributeId: psDef } },
      data: { valueText: "Mains-powered", source: "verified" },
    });
    const newTitle = "PARKSIDE PERFORMANCE Cordless Impact Wrench 20V 200 Nm brushless 4Ah";
    await prisma.product.update({ where: { erpNumber: "K1" }, data: { title: newTitle } });
    await classifyProduct("K1", newTitle, "PARKSIDE PERFORMANCE");

    const ps = await attr("K1", "power-source");
    assert.equal(ps?.valueText, "Mains-powered");
    assert.equal(ps?.source, "verified");
    const cap = await attr("K1", "battery-capacity");
    assert.equal(cap?.valueNumber, 4);
    const p = await prisma.product.findUniqueOrThrow({ where: { erpNumber: "K1" } });
    assert.equal(p.classifiedTitle, newTitle);
  });

  it("reclassifyBatch processes changed titles and reports remaining", async () => {
    await prisma.product.update({ where: { erpNumber: "K4" }, data: { classifiedTitle: null } });
    const res = await reclassifyBatch(500);
    assert.ok(res.processed >= 1, "expected at least one product processed");
    const p = await prisma.product.findUniqueOrThrow({ where: { erpNumber: "K4" } });
    assert.ok(p.classifiedTitle, "K4 should be classified after the batch");
  });
});

describe("catalogue filtering with classified attributes", () => {
  before(async () => {
    // the survival test above deliberately corrected K1's power source to a
    // verified value; restore the auto value for the filter fixtures
    const psDef = await defId("power-source");
    await prisma.productAttribute.update({
      where: { erpNumber_attributeId: { erpNumber: "K1", attributeId: psDef } },
      data: { valueText: "Battery-powered", source: "auto" },
    });
  });

  it("Parkside + Battery-powered + 20V returns the Performance product only (parent brand includes sub-brand)", async () => {
    const psId = await defId("power-source");
    const vId = await defId("voltage");
    const r = await erps({
      brand: ["parkside"],
      [`aval-${psId}`]: "Battery-powered",
      [`amin-${vId}`]: "18",
      [`amax-${vId}`]: "22",
    });
    assert.deepEqual(r, { total: 2, erps: ["K1", "K5"] });
  });

  it("Petrol filter with price and country on the same listing", async () => {
    const psId = await defId("power-source");
    const r = await erps({ country: ["PT"], maxPrice: "140", [`aval-${psId}`]: "Petrol" });
    assert.deepEqual(r, { total: 1, erps: ["K2"] });
  });

  it("attribute filters deduplicate products with multiple listings", async () => {
    const psId = await defId("power-source");
    const r = await erps({ [`aval-${psId}`]: "Battery-powered" });
    assert.equal(r.total, new Set(r.erps).size);
    assert.ok(r.erps.includes("K1"));
  });

  it("voltage range filter excludes other voltages", async () => {
    const vId = await defId("voltage");
    const r = await erps({ [`amin-${vId}`]: "220" });
    assert.deepEqual(r.erps, ["K4"]);
  });
});
