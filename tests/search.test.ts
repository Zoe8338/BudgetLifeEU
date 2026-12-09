import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { PrismaClient } from "@prisma/client";
import { parseFilters, resolveFilterSlugs, runProductQuery, type ProductFilters } from "../src/lib/filters.ts";
import type { RawParams } from "../src/lib/filters.ts";
import { parseQuery, normalizeTerm, variantsFor, suggestionQuery } from "../src/lib/searchQuery.ts";
import { relevanceScore, type ScoreableProduct } from "../src/lib/searchRanking.ts";
import { buildWhereForSearch } from "../src/lib/search.ts";

// Search engine tests: pure parser/ranker scenarios plus DB-backed
// integration tests over the same catalogue fixtures used by the filtering
// engine. The AND-of-terms matcher means every parsed term must match the
// same product — the regression case for the old OR-everything behaviour.

const prisma = new PrismaClient();

const F = (sp: RawParams): Promise<ProductFilters> => resolveFilterSlugs(parseFilters(sp));
const search = async (q: string, extra: RawParams = {}) => {
  const r = await runProductQuery(await F({ q, ...extra }));
  return { total: r.total, erps: r.products.map((p) => p.erpNumber) };
};

// ---------- pure parser tests ----------

describe("query parsing", () => {
  it("splits multi-word queries into AND terms", () => {
    const p = parseQuery("12V trimmer");
    assert.equal(p.terms.length, 2);
    const voltage = p.terms.find((t) => t.kind === "voltage")!;
    assert.ok(voltage.variants.includes("12v"));
    assert.ok(p.terms.some((t) => t.raw === "trimmer"));
  });

  it("normalizes voltage forms dynamically (12 V / 12 volt / 12v)", () => {
    for (const q of ["12V drill", "12 V drill", "12 volt drill", "12volts drill"]) {
      const p = parseQuery(q);
      const voltage = p.terms.find((t) => t.kind === "voltage");
      assert.ok(voltage, q);
      assert.ok(voltage!.variants.includes("12v"), q);
      assert.ok(voltage!.variants.includes("12 v"), q);
    }
  });

  it("keeps different voltages distinct", () => {
    const p = parseQuery("12V 20V");
    const voltages = p.terms.filter((t) => t.kind === "voltage");
    assert.equal(voltages.length, 2);
    assert.ok(voltages.some((t) => t.variants.includes("12v")));
    assert.ok(voltages.some((t) => t.variants.includes("20v")));
  });

  it("handles decimal-comma and decimal-point voltages", () => {
    for (const q of ["12,5V lighter", "12.5V lighter"]) {
      const p = parseQuery(q);
      const v = p.terms.find((t) => t.kind === "voltage");
      assert.ok(v, q);
      assert.ok(v!.variants.some((x) => x.startsWith("12.5") || x.startsWith("12,5")), q);
    }
  });

  it("recognizes brands from the crawler catalog as one term", () => {
    const p = parseQuery("Parkside Performance drill");
    const brand = p.terms.find((t) => t.kind === "brand");
    assert.ok(brand);
    assert.ok(brand!.variants.includes("parkside-performance"));
    assert.ok(brand!.variants.includes("parkside performance"));
    assert.ok(brand!.raw.length > "parkside".length);
    assert.ok(p.terms.some((t) => t.raw === "drill"));
    assert.deepEqual(p.brandSlugs, ["parkside-performance"]);
  });

  it("keeps synonym expansion inside its own term", () => {
    const p = parseQuery("strimmer");
    assert.equal(p.terms.length, 1);
    assert.ok(p.terms[0].variants.includes("trimmer"));
    assert.ok(p.terms[0].variants.includes("rasentrimmer"));
    assert.ok(p.terms[0].variants.includes("grass trimmer"));
  });

  it("treats multi-word synonym phrases as single terms", () => {
    const p = parseQuery("angle grinder");
    assert.equal(p.terms.length, 1);
    assert.ok(p.terms[0].variants.includes("disc grinder"));
    const p2 = parseQuery("disc grinder");
    assert.equal(p2.terms.length, 1);
    assert.ok(p2.terms[0].variants.includes("angle grinder"));
  });

  it("parses quoted phrases as single terms", () => {
    const p = parseQuery('"grass trimmer" 12V');
    assert.ok(p.terms.some((t) => t.kind === "phrase" && t.raw === "grass trimmer"));
    assert.ok(p.terms.some((t) => t.kind === "voltage"));
  });

  it("suggests confident typo corrections", () => {
    assert.ok(parseQuery("compreessor").suggestions.includes("compressor"));
    assert.ok(parseQuery("trimer").suggestions.includes("trimmer"));
    assert.ok(parseQuery("cordles drill").suggestions.includes("cordless"));
    const corrected = parseQuery("trimer");
    assert.ok(corrected.terms[0].variants.includes("trimmer"));
    assert.ok(suggestionQuery(parseQuery("trimer")) === "trimmer");
  });

  it("never fuzzy-matches technical specifications", () => {
    assert.deepEqual(parseQuery("12v").suggestions, []);
    assert.deepEqual(parseQuery("20v battery").suggestions, []);
    assert.deepEqual(parseQuery("5v").suggestions, []);
  });

  it("folds accents and case for matching", () => {
    assert.equal(normalizeTerm("Débroussailleuse Électrique"), "debroussailleuse electrique");
    assert.ok(variantsFor("Perceuse").includes("perceuse"));
    assert.ok(parseQuery("DÉBROUSSAILLEUSE").terms[0].variants.includes("debroussailleuse"));
  });

  it("strips LIKE wildcards and quotes from input", () => {
    const p = parseQuery('100% "trim"mer_');
    for (const t of p.terms) for (const v of t.variants) assert.ok(!v.includes("%") && !v.includes("_") && !v.includes('"'));
  });

  it("returns no terms for empty or trivial queries", () => {
    assert.equal(parseQuery("").terms.length, 0);
    assert.equal(parseQuery("   ").terms.length, 0);
    assert.equal(parseQuery("a").terms.length, 0);
    assert.equal(buildWhereForSearch(undefined), undefined);
  });

  it("caps the number of terms for very long queries", () => {
    const long = Array.from({ length: 60 }, (_, i) => `word${i}`).join(" ");
    const p = parseQuery(long);
    assert.ok(p.terms.length <= 8);
    const huge = `${"drill ".repeat(200)}12v`;
    assert.doesNotThrow(() => parseQuery(huge));
  });

  it("builds an AND-of-terms where clause (never a top-level OR)", () => {
    const w = buildWhereForSearch("12V trimmer") as { AND: unknown[] };
    assert.ok(w && Array.isArray(w.AND));
    assert.equal(w.AND.length, 2);
    assert.equal((buildWhereForSearch("'; DROP TABLE product;--") as { AND: unknown[] } | undefined)?.AND?.length! > 0, true);
  });
});

// ---------- pure ranking tests ----------

const now = new Date();
const row = (over: Partial<ScoreableProduct>): ScoreableProduct => ({
  erpNumber: "X1",
  title: "",
  titleEn: null,
  brandName: null,
  brandSlug: null,
  category: null,
  description: null,
  descriptionEn: null,
  specs: null,
  specsEn: null,
  lastSeen: now,
  ...over,
});

describe("relevance ranking", () => {
  const q = parseQuery("12v drill");

  it("scores an exact title match highest", () => {
    const exact = relevanceScore(row({ title: "12V drill" }), q);
    const partial = relevanceScore(row({ title: "12V cordless drill with 2 batteries" }), q);
    const descOnly = relevanceScore(row({ title: "Work light", description: "runs on a 12v drill battery" }), q);
    assert.ok(exact > partial, `${exact} > ${partial}`);
    assert.ok(partial > descOnly, `${partial} > ${descOnly}`);
  });

  it("scores all-terms-in-title above a single term in the title", () => {
    const both = relevanceScore(row({ title: "12V drill" }), q);
    const one = relevanceScore(row({ title: "12V work light", description: "a drill companion" }), q);
    assert.ok(both > one);
  });

  it("prefers exact brand matches", () => {
    const brand = relevanceScore(row({ title: "Drill 12V", brandName: "PARKSIDE", brandSlug: "parkside" }), parseQuery("parkside drill"));
    const other = relevanceScore(row({ title: "Drill 12V", brandName: "ESMARA", brandSlug: "esmara" }), parseQuery("parkside drill"));
    assert.ok(brand > other);
  });

  it("adds the small synonym-only bonus instead of a full match", () => {
    const syn = parseQuery("strimmer");
    const plain = relevanceScore(row({ title: "Strimmer 20V" }), syn);
    const synonymTitle = relevanceScore(row({ title: "Débroussailleuse électrique" }), syn);
    assert.ok(synonymTitle > 0);
    assert.ok(plain > synonymTitle, `${plain} > ${synonymTitle}`);
  });

  it("rewards specification and category matches", () => {
    const specs = relevanceScore(row({ title: "Work light", specs: '["Battery: 12V"]', description: "a drill light" }), q);
    const none = relevanceScore(row({ title: "Work light", description: "a light" }), q);
    assert.ok(specs > none);
  });
});

// ---------- DB-backed integration tests ----------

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

  await prisma.country.create({
    data: { code: "DE", name: "DE", host: "www.lidl.de", locale: "x", assortment: "DE", currency: "EUR" },
  });

  const mk = async (
    erp: string,
    brandSlug: string | null,
    brandName: string | null,
    title: string,
    extra: object = {},
  ) =>
    prisma.product.create({
      data: {
        erpNumber: erp,
        title,
        brandName,
        brandSlug,
        ...(brandSlug ? { brandId: (await prisma.brand.findUnique({ where: { slug: brandSlug } }))?.id ?? null } : {}),
        ...extra,
      },
    });

  await mk("T1", "parkside", "PARKSIDE", "PARKSIDE 12V grass trimmer");
  await mk("T2", "parkside", "PARKSIDE", "PARKSIDE trimmer 20V");
  await mk("D1", "silvercrest", "SILVERCREST", "SILVERCREST 12V drill");
  await mk("D2", "silvercrest", "SILVERCREST", "SILVERCREST 20V drill");
  await mk("PP1", "parkside-performance", "PARKSIDE PERFORMANCE", "PARKSIDE PERFORMANCE drill 18V");
  await mk("B1", "parkside", "PARKSIDE", "PARKSIDE 20V battery");
  await mk("B2", "esmara", "ESMARA", "ESMARA battery pack AA");
  await mk("CS1", "parkside", "PARKSIDE", "PARKSIDE cordless chainsaw 20V");
  await mk("AG1", "parkside", "PARKSIDE", "PARKSIDE angle grinder 750W");
  await mk("AG2", "esmara", "ESMARA", "ESMARA disc grinder");
  await mk("CP1", "silvercrest", "SILVERCREST", "SILVERCREST air compressor 6 bar");
  await mk("AC1", null, null, "Perceuse à percussion 18V");
  await mk("EX1", "parkside", "PARKSIDE", "12V drill");
  await mk("S1", "esmara", "ESMARA", "ESMARA work light", { specs: '["Battery: 12 V included"]' });
  // filler trimmers so a relevance-sorted search spans more than one page
  for (let i = 1; i <= 10; i++) await mk(`R${i}`, "parkside", "PARKSIDE", `PARKSIDE trimmer R${i}`);

  for (const [erp, price] of [
    ["T1", 30], ["T2", 25], ["D1", 40], ["D2", 45], ["PP1", 60], ["B1", 20],
    ["B2", 3], ["CS1", 50], ["AG1", 15], ["AG2", 10], ["CP1", 35], ["AC1", 55], ["EX1", 29], ["S1", 8],
    ...Array.from({ length: 10 }, (_, i) => [`R${i + 1}`, 6 + i] as [string, number]),
  ] as [string, number][]) {
    await prisma.listing.create({
      data: { erpNumber: erp, countryCode: "DE", currentPrice: price, currentPriceEur: price, currency: "EUR", stockOk: true, online: true },
    });
  }
});

after(async () => {
  await prisma.$disconnect();
});

describe("multi-term search matching (DB)", () => {
  it("12V trimmer requires BOTH terms — the old OR bug returned everything", async () => {
    const r = await search("12V trimmer");
    assert.deepEqual(r.erps, ["T1"]);
  });

  it("20V drill finds 20V drills, not 12V ones", async () => {
    const r = await search("20V drill");
    assert.deepEqual(r.erps, ["D2"]);
  });

  it("12V alone finds products with the spec in title or specs", async () => {
    const r = await search("12V");
    assert.deepEqual(r.erps.sort(), ["D1", "EX1", "S1", "T1"]);
  });

  it("12V 20V does not treat the specs as interchangeable", async () => {
    const r = await search("12V 20V");
    assert.equal(r.total, 0);
  });

  it("12 volt drill is equivalent to 12V drill", async () => {
    const r = await search("12 volt drill");
    assert.deepEqual(r.erps, ["D1", "EX1"]);
  });

  it("Parkside battery respects the brand term", async () => {
    const r = await search("Parkside battery");
    assert.deepEqual(r.erps, ["B1"]);
  });

  it("Parkside Performance drill matches the sub-brand phrase", async () => {
    const r = await search("Parkside Performance drill");
    assert.deepEqual(r.erps, ["PP1"]);
  });

  it("cordless chainsaw matches both words", async () => {
    const r = await search("cordless chainsaw");
    assert.deepEqual(r.erps, ["CS1"]);
  });

  it("trimmer returns all relevant trimmers", async () => {
    const r = await search("trimmer");
    assert.equal(r.total, 12);
    assert.ok(r.erps.includes("T1") && r.erps.includes("T2"));
  });

  it("strimmer reaches trimmers through synonyms", async () => {
    const r = await search("strimmer");
    assert.equal(r.total, 12);
    assert.ok(r.erps.includes("T1") && r.erps.includes("T2"));
  });

  it("angle grinder matches the phrase and its disc-grinder synonym", async () => {
    const r = await search("angle grinder");
    assert.deepEqual(r.erps.sort(), ["AG1", "AG2"]);
  });

  it("typos still find the product without replacing the user's words", async () => {
    const r = await search("compreessor");
    assert.deepEqual(r.erps, ["CP1"]);
  });

  it("accented titles match after accent folding", async () => {
    const r = await search("perceuse");
    assert.deepEqual(r.erps, ["AC1"]);
  });

  it("empty search returns the whole catalogue", async () => {
    const r = await search("");
    assert.ok(r.total >= 14);
  });
});

describe("relevance ordering (DB)", () => {
  it("exact title match outranks partial matches", async () => {
    const r = await search("12v drill");
    assert.equal(r.erps[0], "EX1");
    assert.ok(r.erps.includes("D1"));
  });

  it("user-selected sorting overrides relevance ordering", async () => {
    const r = await search("trimmer", { sort: "price-asc", minPrice: "20" });
    assert.deepEqual(r.erps, ["T2", "T1"]);
  });

  it("pagination over a ranked search is stable and complete", async () => {
    const page1 = await search("trimmer", { ps: "10", page: "1" });
    const page1again = await search("trimmer", { ps: "10", page: "1" });
    const page2 = await search("trimmer", { ps: "10", page: "2" });
    assert.equal(page1.erps.length, 10);
    assert.deepEqual(page1.erps, page1again.erps);
    assert.deepEqual(page2.erps, ["T1", "T2"]);
    assert.equal(new Set([...page1.erps, ...page2.erps]).size, 12);
  });
});

describe("robustness and filters (DB)", () => {
  it("handles missing description, brand and specs without crashing", async () => {
    const r = await search("perceuse 18v");
    assert.deepEqual(r.erps, ["AC1"]);
  });

  it("SQL-injection-style input neither crashes nor broadens the match", async () => {
    for (const q of [`' OR 1=1 --`, `" OR "1"="1`, `12v'; DROP TABLE product;--`, `)*(--`]) {
      const r = await search(q);
      assert.ok(r.total <= 14);
    }
    assert.ok((await prisma.product.count()) >= 14, "product table still intact");
  });

  it("combines with brand and price filters", async () => {
    const r = await search("trimmer", { brand: "esmara" });
    assert.equal(r.total, 0);
    const r2 = await search("trimmer", { brand: "parkside", minPrice: "28" });
    assert.deepEqual(r2.erps, ["T1"]);
  });

  it("reflects product updates and deletions immediately", async () => {
    await prisma.product.update({ where: { erpNumber: "T2" }, data: { title: "PARKSIDE saw 20V" } });
    const afterUpdate = await search("trimmer");
    assert.ok(afterUpdate.erps.includes("T1") && !afterUpdate.erps.includes("T2"));
    await prisma.product.update({ where: { erpNumber: "T2" }, data: { title: "PARKSIDE trimmer 20V" } });
    await prisma.listing.deleteMany({ where: { erpNumber: "T1" } });
    await prisma.product.delete({ where: { erpNumber: "T1" } });
    assert.deepEqual((await search("12V trimmer")).erps, []);
    const afterDelete = await search("trimmer");
    assert.ok(afterDelete.erps.includes("T2") && !afterDelete.erps.includes("T1"));
  });

  it("duplicate products each rank on their own text", async () => {
    await prisma.product.create({
      data: { erpNumber: "D1B", title: "SILVERCREST 12V drill (refurb)", brandName: "SILVERCREST", brandSlug: "silvercrest" },
    });
    await prisma.listing.create({
      data: { erpNumber: "D1B", countryCode: "DE", currentPrice: 40, currentPriceEur: 40, currency: "EUR", stockOk: true, online: true },
    });
    const r = await search("12v drill");
    assert.ok(r.erps.includes("D1") && r.erps.includes("D1B"));
  });
});

// ---------- unit-aware measurement normalization ----------

describe("measurement normalization (parsing)", () => {
  it("4Ah expands to 4000mAh equivalents", () => {
    const p = parseQuery("4Ah battery");
    const cap = p.terms.find((t) => t.kind === "measurement")!;
    assert.ok(cap);
    assert.ok(cap.variants.includes("4000mah"), `variants: ${cap.variants.join(",")}`);
    assert.ok(cap.variants.includes("4ah"));
  });

  it("4000mAh expands back to Ah equivalents", () => {
    const p = parseQuery("4000mAh battery");
    const cap = p.terms.find((t) => t.kind === "measurement")!;
    assert.ok(cap);
    assert.ok(cap.variants.includes("4ah"));
    assert.ok(cap.variants.includes("4000mah"));
  });

  it("1.5kW expands to 1500W", () => {
    const p = parseQuery("1.5kW angle grinder");
    const power = p.terms.find((t) => t.kind === "measurement")!;
    assert.ok(power);
    assert.ok(power.variants.includes("1500w"), `variants: ${power.variants.join(",")}`);
  });

  it("1500W expands to 1.5kW", () => {
    const p = parseQuery("1500W");
    const power = p.terms.find((t) => t.kind === "measurement")!;
    assert.ok(power);
    assert.ok(power.variants.includes("1.5kw"), `variants: ${power.variants.join(",")}`);
  });

  it("model-number-like tokens are not converted", () => {
    const p = parseQuery("PWS 12-1500W");
    const power = p.terms.find((t) => t.kind === "measurement");
    assert.ok(power);
    assert.ok(power.variants.includes("1500w"));
  });

  it("different capacities never merge (4Ah vs 2Ah)", () => {
    const p = parseQuery("4Ah 2Ah");
    const caps = p.terms.filter((t) => t.kind === "measurement");
    assert.equal(caps.length, 2);
  });
});

describe("measurement search matching (DB)", () => {
  before(async () => {
    await prisma.product.create({
      data: { erpNumber: "CAP1", title: "PARKSIDE 4Ah battery PAP 20", brandName: "PARKSIDE", brandSlug: "parkside" },
    });
    await prisma.listing.create({
      data: { erpNumber: "CAP1", countryCode: "DE", currentPrice: 20, currentPriceEur: 20, currency: "EUR", stockOk: true, online: true },
    });
  });

  it("searching 4000mAh finds the 4Ah product", async () => {
    const r = await search("4000mAh battery");
    assert.ok(r.erps.includes("CAP1"), `got: ${r.erps.join(",")}`);
  });

  it("searching 4Ah finds it directly", async () => {
    const r = await search("4Ah battery");
    assert.ok(r.erps.includes("CAP1"));
  });

  it("attributes search: value text matches structured attributes", async () => {
    const def = await prisma.attributeDefinition.create({
      data: { name: "protection rating", slug: "protection-rating", dataType: "text", filterable: true, searchable: true },
    });
    await prisma.productAttribute.create({
      data: { erpNumber: "S1", attributeId: def.id, valueText: "IPX4" },
    });
    const r = await search("IPX4");
    assert.ok(r.erps.includes("S1"), `got: ${r.erps.join(",")}`);
  });
});
