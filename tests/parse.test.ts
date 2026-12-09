import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseFilters, parseNum, isSortKey, isAvailability } from "../src/lib/filters.ts";
import { parsePriceOp } from "../src/lib/search.ts";

describe("parseFilters", () => {
  it("parses a full filter URL state", () => {
    const f = parseFilters({
      q: "drill",
      brand: "parkside,parkside-performance",
      category: "power-tools",
      country: "PT,de",
      match: "all",
      minPrice: "20",
      maxPrice: "150",
      offer: "yes",
      availability: "instock",
      sort: "price-asc",
      ps: "50",
      page: "3",
    });
    assert.equal(f.q, "drill");
    assert.deepEqual(f.brandSlugs, ["parkside", "parkside-performance"]);
    assert.deepEqual(f.categorySlugs, ["power-tools"]);
    assert.deepEqual(f.countries, ["PT", "DE"]);
    assert.equal(f.countryMode, "all");
    assert.equal(f.minPrice, 20);
    assert.equal(f.maxPrice, 150);
    assert.equal(f.offer, "yes");
    assert.equal(f.availability, "instock");
    assert.equal(f.sort, "price-asc");
    assert.equal(f.pageSize, 50);
    assert.equal(f.page, 3);
  });

  it("rejects invalid values instead of trusting them", () => {
    const f = parseFilters({ country: "XX,PT", minPrice: "abc", maxPrice: "-5", ps: "9999", page: "-2", sort: "hack", availability: "weird" });
    assert.deepEqual(f.countries, ["PT"], "unknown country codes are dropped");
    assert.equal(f.minPrice, undefined);
    assert.equal(f.maxPrice, undefined);
    assert.equal(f.pageSize, 24);
    assert.equal(f.page, 1);
    assert.equal(f.sort, "relevance");
    assert.equal(f.availability, "listed");
  });

  it("supports the legacy price syntax and sort columns", () => {
    const f = parseFilters({ price: "<100", sortcol: "price", sortdir: "asc" });
    assert.equal(f.maxPrice, 99.9999); // legacy < is exclusive
    assert.equal(f.sort, "price-asc");
  });

  it("parses attribute range/value/boolean inputs", () => {
    const f = parseFilters({ "amin-7": "12", "amax-7": "24", "aval-3": "yes", "aval-9": "cordless,brushless" });
    const byId = new Map(f.attributes.map((a) => [a.attributeId, a]));
    assert.deepEqual(byId.get(7), { attributeId: 7, min: 12, max: 24 });
    assert.deepEqual(byId.get(3), { attributeId: 3, equals: true });
    assert.deepEqual(byId.get(9), { attributeId: 9, values: ["cordless", "brushless"] });
  });

  it("caps array and list lengths (resource limits)", () => {
    const many = Array.from({ length: 60 }, (_, i) => `b${i}`).join(",");
    const f = parseFilters({ brand: many });
    assert.ok(f.brandSlugs.length <= 12);
  });
});

describe("helpers", () => {
  it("parseNum bounds", () => {
    assert.equal(parseNum("5"), 5);
    assert.equal(parseNum("5", 0, 4), undefined);
    assert.equal(parseNum(undefined), undefined);
  });
  it("sort/availability guards", () => {
    assert.equal(isSortKey("price-asc"), true);
    assert.equal(isSortKey("nope"), false);
    assert.equal(isAvailability("instock"), true);
    assert.equal(isAvailability(""), false);
  });
  it("ParkPrice price operator parsing", () => {
    assert.deepEqual(parsePriceOp("<=50"), { max: 50 });
    assert.deepEqual(parsePriceOp(">20"), { min: 20.0001 });
    assert.deepEqual(parsePriceOp("20-80"), { min: 20, max: 80 });
    assert.equal(parsePriceOp("abc"), undefined);
  });
});
