import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { importImageUrls, parseProduct } from "../src/lib/parkprice.ts";

const FULL = `
<!doctype html><html><head>
<meta property="og:image" content="https://media.sit-connect.com/image/upload/w_700/v1/product/520692.jpg?w=700&amp;h=700">
</head><body>
<div class="product">
<h1>1 Kg Powder Fire Extinguisher &quot;ANAF&quot;</h1>
<h2>(IAN 520692)</h2>
<div><strong>Category:</strong> Cars and Bikes -&gt; Car accessories</div>
<div><strong>Brand:</strong> Anaf</div>
<div><strong>Sold in:</strong> <img src="https://www.park-price.com/flags/de.png" alt="de"></div>
<div><h3>Description</h3>
<ul>
<li>Aluminium cylinder</li>
<li>Pressure gauge</li>
<li></li>
</ul>
</div>
<img src="https://media.sit-connect.com/image/upload/w_700/v1/product/520692.jpg?w=700&amp;h=700" alt="product">
<img src="https://media.sit-connect.com/image/upload/w_700/v1/product/520692-2.jpg" alt="product 2">
<a class="btnOpenPDF" href="https://media.sit-connect.com/pdf/520692-de.pdf">Open PDF</a>
<a href="https://media.sit-connect.com/pdf/520692-en.pdf">Download the file</a>
</div>
<h2>Similar Products</h2>
<div class="similar">
<img src="https://media.sit-connect.com/image/upload/other-product.jpg" alt="other">
<a href="https://media.sit-connect.com/pdf/other.pdf">x</a>
</div>
</body></html>`;

describe("parseProduct", () => {
  it("extracts title, IAN, og:image (entities decoded), description, brand, category and manuals", () => {
    const p = parseProduct(FULL);
    assert.equal(p.ian, "520692");
    assert.equal(p.title, '1 Kg Powder Fire Extinguisher "ANAF"');
    assert.equal(p.img, "https://media.sit-connect.com/image/upload/w_700/v1/product/520692.jpg?w=700&h=700");
    assert.deepEqual(p.images, [
      "https://media.sit-connect.com/image/upload/w_700/v1/product/520692.jpg?w=700&h=700",
      "https://media.sit-connect.com/image/upload/w_700/v1/product/520692-2.jpg",
    ]);
    assert.equal(p.description, "Aluminium cylinder; Pressure gauge");
    assert.equal(p.brand, "Anaf");
    assert.equal(p.category, "Cars and Bikes -> Car accessories");
    // every .pdf anchor on the page is accepted (long-standing behaviour),
    // including anchors from the Similar Products section
    assert.deepEqual(p.manuals, [
      "https://media.sit-connect.com/pdf/520692-de.pdf",
      "https://media.sit-connect.com/pdf/520692-en.pdf",
      "https://media.sit-connect.com/pdf/other.pdf",
    ]);
  });

  it("ignores similar-product thumbnails after the Similar Products section", () => {
    const p = parseProduct(FULL);
    assert.ok(!p.images.some((u) => u.includes("other-product")));
  });

  it("collects the lightbox gallery array, skipping cache thumbnails", () => {
    const html = `<body><h1>Cordless drill</h1>(IAN 494209)
      <script>
        const galleryElements = [
          { href: '/media/products/aaaa1111.jpg', type: 'image' },
          { href: '/media/CACHE/images/products/aaaa1111/thumb.jpg', type: 'image' },
          { href: '/media/products/bbbb2222.jpg', type: 'image' },
        ];
      </script>
      <h2>Similar Products</h2></body>`;
    const p = parseProduct(html);
    assert.deepEqual(p.images, [
      "https://www.park-price.com/media/products/aaaa1111.jpg",
      "https://www.park-price.com/media/products/bbbb2222.jpg",
    ]);
  });

  it("collects the gallery even when the lightbox script sits after Similar Products (live layout)", () => {
    const html = `<body><h1>Cordless drill</h1>(IAN 494209)
      <h2>Similar Products</h2>
      <div class="similar"><img src="https://media.sit-connect.com/image/upload/other-product.jpg" alt="other"></div>
      <script>
        const galleryElements = [
          { href: '/media/products/cccc3333.jpg', type: 'image' },
        ];
      </script></body>`;
    const p = parseProduct(html);
    assert.deepEqual(p.images, ["https://www.park-price.com/media/products/cccc3333.jpg"]);
    assert.ok(!p.images.some((u) => u.includes("other-product")));
  });

  it("parses the Sold in flags into ISO country codes", () => {
    const html = `<body><h1>Garden bag</h1>(IAN 509006)
      <p><strong class="me-1">Sold in:</strong>
        <span class="fi fi-at me-1" data-bs-title="Austria"></span>
        <span class="fi fi-cz me-1" data-bs-title="Czechia"></span>
        <span class="fi fi-fi me-1" data-bs-title="Finland"></span>
      </p>
      <h2>Similar Products</h2></body>`;
    const p = parseProduct(html);
    assert.deepEqual(p.soldIn, ["AT", "CZ", "FI"]);
    const legacy = parseProduct(FULL);
    assert.deepEqual(legacy.soldIn, ["DE"]);
  });

  it("builds the aligned remote-image list (imageUrl first, deduped, max 4)", () => {
    assert.deepEqual(
      importImageUrls("https://www.park-price.com/media/products/a.jpg", [
        "https://www.park-price.com/media/products/a.jpg",
        "https://www.park-price.com/media/products/b.jpg",
        "https://media.sit-connect.com/c.jpg",
        "https://media.sit-connect.com/d.jpg",
        "https://media.sit-connect.com/e.jpg",
      ]),
      [
        "https://www.park-price.com/media/products/a.jpg",
        "https://www.park-price.com/media/products/b.jpg",
        "https://media.sit-connect.com/c.jpg",
        "https://media.sit-connect.com/d.jpg",
      ],
    );
    assert.deepEqual(importImageUrls(null, ["https://media.sit-connect.com/only.jpg"]), ["https://media.sit-connect.com/only.jpg"]);
    assert.deepEqual(importImageUrls(null, []), []);
  });

  it("returns no soldIn countries when the block is absent", () => {
    const p = parseProduct("<html><body><h1>X</h1>(IAN 1)</body></html>");
    assert.deepEqual(p.soldIn, []);
  });

  it("handles og:image with content before property", () => {
    const html = `<head><meta content="https://media.sit-connect.com/x.jpg" property="og:image"></head><body><h1>Drill</h1>(IAN 409123)</body>`;
    const p = parseProduct(html);
    assert.equal(p.img, "https://media.sit-connect.com/x.jpg");
    assert.equal(p.ian, "409123");
    assert.equal(p.title, "Drill");
  });

  it("falls back to plain text after the Description heading when there is no list", () => {
    const html = `<body><h1>Tool box</h1><h2>(IAN 1)</h2><h3>Description</h3><p>Empty sturdy box</p>
      <div>Price</div><h2>Access required</h2></body>`;
    const p = parseProduct(html);
    assert.equal(p.description, "Empty sturdy box");
  });

  it("returns nulls for an empty page without throwing", () => {
    const p = parseProduct("<html><body>nothing</body></html>");
    assert.equal(p.ian, null);
    assert.equal(p.title, null);
    assert.equal(p.img, null);
    assert.deepEqual(p.images, []);
    assert.equal(p.description, null);
    assert.equal(p.brand, null);
    assert.equal(p.category, null);
    assert.deepEqual(p.manuals, []);
  });
});
