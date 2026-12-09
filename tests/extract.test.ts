import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseProductJsonLd, parseOgMeta, parseProductIdentity, parseDetails, parseBreadcrumb, stripHtml } from "../src/lib/lidl/details.ts";

// Product-page structured-data extraction: JSON-LD, Open Graph meta and the
// HTML fallback must tolerate missing fields, malformed blocks and localised
// Lidl page variants. Nothing here may invent data that is not on the page.

const PAGE = `
<!doctype html>
<html lang="de">
<head>
  <meta property="og:title" content="PARKSIDE Akku-Bohrer PBSA 20">
  <meta property="og:description" content="20-V-Akku-Bohrer mit zwei Gängen">
  <meta property="og:image" content="https://i.lidl.de/product/main.jpg">
  <meta property="product:price:amount" content="39.99">
  <meta property="product:price:currency" content="EUR">
  <script type="application/ld+json">
  {
    "@context": "https://schema.org",
    "@type": "Product",
    "name": "PARKSIDE Akku-Bohrer PBSA 20",
    "brand": { "@type": "Brand", "name": "PARKSIDE" },
    "gtin13": "4056234000000",
    "sku": "5712345",
    "mpn": "PBSA20-A1",
    "description": "Kompakter Akku-Bohrer",
    "image": ["https://i.lidl.de/product/1.jpg", "https://i.lidl.de/product/2.jpg"],
    "additionalProperty": [
      { "@type": "PropertyValue", "name": "Spannung", "value": "20 V" },
      { "@type": "PropertyValue", "name": "Gewicht", "value": "1,2 kg" }
    ]
  }
  </script>
  <script type="application/ld+json">
  {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    "itemListElement": [
      { "name": "Startseite" },
      { "name": "Werkzeug" },
      { "name": "Bohrer" }
    ]
  }
  </script>
</head>
<body>
  <article class="content-tabs__description">
    <p>Kompakter 20-V-Akku-Bohrer für Heimwerker.</p>
  </article>
</body>
</html>`;

describe("JSON-LD product extraction", () => {
  const ld = parseProductJsonLd(PAGE);

  it("extracts identity fields", () => {
    assert.equal(ld.title, "PARKSIDE Akku-Bohrer PBSA 20");
    assert.equal(ld.brand, "PARKSIDE");
    assert.equal(ld.gtin, "4056234000000");
    assert.equal(ld.sku, "5712345");
    assert.equal(ld.mpn, "PBSA20-A1");
  });

  it("extracts gallery images in order, https only", () => {
    assert.deepEqual(ld.images, ["https://i.lidl.de/product/1.jpg", "https://i.lidl.de/product/2.jpg"]);
  });

  it("extracts additionalProperty rows as spec pairs, values untouched", () => {
    assert.deepEqual(ld.specs, [
      { k: "Spannung", v: "20 V" },
      { k: "Gewicht", v: "1,2 kg" },
    ]);
  });

  it("extracts description", () => {
    assert.equal(ld.description, "Kompakter Akku-Bohrer");
  });

  it("tolerates malformed and missing JSON-LD blocks", () => {
    const empty = parseProductJsonLd("<html><body>nothing</body></html>");
    assert.deepEqual(empty.images, []);
    assert.deepEqual(empty.specs, []);
    const broken = parseProductJsonLd('<script type="application/ld+json">{broken json</script>');
    assert.deepEqual(broken.images, []);
  });

  it("finds products nested inside @graph arrays", () => {
    const page = `<script type="application/ld+json">{"@graph":[{"@type":"Organization","name":"Lidl"},{"@type":"Product","name":"X","image":"https://x/1.jpg"}]}</script>`;
    const ld2 = parseProductJsonLd(page);
    assert.equal(ld2.title, "X");
    assert.deepEqual(ld2.images, ["https://x/1.jpg"]);
  });
});

describe("Open Graph meta extraction", () => {
  it("extracts title, description, image and price", () => {
    const og = parseOgMeta(PAGE);
    assert.equal(og.title, "PARKSIDE Akku-Bohrer PBSA 20");
    assert.equal(og.description, "20-V-Akku-Bohrer mit zwei Gängen");
    assert.equal(og.image, "https://i.lidl.de/product/main.jpg");
    assert.equal(og.price, "39.99");
    assert.equal(og.currency, "EUR");
  });

  it("rejects non-https images and missing tags", () => {
    const og = parseOgMeta('<meta property="og:image" content="http://insecure/x.jpg">');
    assert.equal(og.image, undefined);
    assert.equal(parseOgMeta("<p>no meta</p>").title, undefined);
  });
});

describe("parseProductIdentity", () => {
  it("combines JSON-LD and OG data, OG image first", () => {
    const id = parseProductIdentity(PAGE);
    assert.equal(id.brand, "PARKSIDE");
    assert.equal(id.images[0], "https://i.lidl.de/product/main.jpg");
    assert.ok(id.images.includes("https://i.lidl.de/product/1.jpg"));
  });
});

describe("HTML fallback + structured merge in parseDetails", () => {
  it("uses the rendered description when present and merges JSON-LD specs", () => {
    const d = parseDetails(PAGE);
    assert.ok(d.description?.includes("Akku-Bohrer"));
    assert.ok(d.specs?.some((s) => s.k === "Spannung" && s.v === "20 V"));
  });

  it("falls back to og:description when the HTML body has no description", () => {
    const minimal = PAGE.slice(0, PAGE.indexOf("<body>")) + "</html>";
    const d = parseDetails(minimal);
    assert.equal(d.description, "20-V-Akku-Bohrer mit zwei Gängen");
  });

  it("never replaces an HTML-extracted description with structured data", () => {
    const d = parseDetails(PAGE);
    assert.notEqual(d.description, "Kompakter Akku-Bohrer");
  });

  it("parses short-description strong/value pairs into specs", () => {
    const html = `<div class="short-description__description"><strong>Akku</strong>: 20 V, 4 Ah</div>`;
    const d = parseDetails(html);
    assert.ok(d.specs?.some((s) => s.k === "Akku"));
  });
});

describe("breadcrumb parsing", () => {
  it("reads the JSON-LD BreadcrumbList and drops localised home roots", () => {
    assert.deepEqual(parseBreadcrumb(PAGE), ["Werkzeug", "Bohrer"]);
  });

  it("returns [] for pages without breadcrumbs", () => {
    assert.deepEqual(parseBreadcrumb("<html><body>x</body></html>"), []);
  });
});

describe("stripHtml", () => {
  it("decodes common entities and drops tags", () => {
    assert.equal(stripHtml("<p>Gr&ouml;&szlig;e &amp; Form</p>"), "Größe & Form");
  });
});
