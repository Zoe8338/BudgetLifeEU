import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { detectBrandSlug, inFamily, slugifyBrand } from "../src/lib/lidl/catalog.ts";

describe("detectBrandSlug (title-based sub-brand detection)", () => {
  it("title with a sub-line upgrades the base brand", () => {
    assert.equal(detectBrandSlug("PARKSIDE", "PARKSIDE PERFORMANCE PXC 20V"), "parkside-performance");
    assert.equal(detectBrandSlug("PARKSIDE", "Parkside Performance drill set"), "parkside-performance");
    assert.equal(detectBrandSlug("ESMARA", "ESMARA MEN T-Shirt"), "esmara-men");
    assert.equal(detectBrandSlug("SILVERCREST", "SILVERCREST KITCHEN TOOLS mixer"), "silvercrest-kitchen-tools");
    assert.equal(detectBrandSlug("SILVERCREST", "Silvercrest Personal Care hair dryer"), "silvercrest-personal-care");
    assert.equal(detectBrandSlug("LIVARNO", "LIVARNO LUX LED panel"), "livarno-lux");
    assert.equal(detectBrandSlug("LIVARNO", "Livarno Home ceiling lamp"), "livarno-home");
    assert.equal(detectBrandSlug("CIEN", "Cien Men deo spray"), "cien-men");
  });

  it("title with just the base brand stays the base brand", () => {
    assert.equal(detectBrandSlug("ESMARA", "Esmara Basic Shirt"), "esmara");
    assert.equal(detectBrandSlug("PARKSIDE", "Parkside cordless screwdriver"), "parkside");
    assert.equal(detectBrandSlug(null, "LIVERGY Badehose"), "livery");
  });

  it("brand label alone still works when the title has no brand mention", () => {
    assert.equal(detectBrandSlug("PARKSIDE", "Akku-Schrauber 20V"), "parkside");
    assert.equal(detectBrandSlug("ESMARA", "Damen Strickpullover"), "esmara");
  });

  it("never downgrades a sub-brand to its base", () => {
    assert.equal(detectBrandSlug("PARKSIDE PERFORMANCE", "Parkside"), "parkside-performance");
    assert.equal(detectBrandSlug("ESMARA MEN", "Esmara shirt"), "esmara-men");
  });

  it("sub-brand in the label wins over a generic title mention", () => {
    assert.equal(detectBrandSlug("PARKSIDE PERFORMANCE", "Parkside Performance accessory"), "parkside-performance");
  });

  it("unknown free text never fabricates a brand", () => {
    assert.equal(detectBrandSlug(null, "Akku Schrauber 20V"), undefined);
    assert.equal(detectBrandSlug(undefined, undefined), undefined);
  });

  it("brand family beats an unrelated title mention", () => {
    assert.equal(detectBrandSlug("ESMARA", "fits Parkside drill presses"), "esmara");
  });

  it("detects Ultimate Speed from label and title", () => {
    assert.equal(detectBrandSlug("ULTIMATE SPEED", "ULTIMATE SPEED compressor 12V"), "ultimate-speed");
    assert.equal(detectBrandSlug(null, "Ultimate Speed tyre inflator"), "ultimate-speed");
    assert.equal(slugifyBrand("Ultimate Speed"), "ultimate-speed");
  });

  it("inFamily matches the full multi-word family name", () => {
    assert.equal(inFamily("ultimate-speed", "ULTIMATE SPEED", "ULTIMATE SPEED tyre inflator"), true);
    assert.equal(inFamily("ultimate-speed", null, "Ultimate Speed battery charger"), true);
    assert.equal(inFamily("ultimate-speed", "PARKSIDE", "Parkside drill"), false);
    assert.equal(inFamily("ultimate-speed", null, "Ultimate guide to tools"), false);
  });
});
