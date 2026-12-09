import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { loginCodeEmail, productAlertEmail, testEmail, testCodeEmail } from "../src/lib/email/templates.ts";
import { t, resolveLang, formatMoney, formatEmailDate, countryName, EMAIL_LANGS, DICTS } from "../src/lib/email/i18n.ts";
import { esc, emailHtml, emailHeader, emailFooter, emailButton, emailCodeBlock, emailProductCard } from "../src/lib/email/components.ts";

const OPTS = { lang: "en", siteUrl: "https://budgetlife.example.com", manageUrl: "https://budgetlife.example.com/alerts", supportEmail: null };

describe("email i18n", () => {
  it("falls back to English for unknown languages", () => {
    assert.equal(resolveLang("xx"), "en");
    assert.equal(resolveLang(null), "en");
    assert.equal(t("xx", "verify.subject"), "Your BudgetLife.eu verification code");
    assert.equal(t("pt", "verify.subject"), "O seu código de verificação BudgetLife.eu");
  });

  it("interpolates variables", () => {
    assert.equal(t("en", "verify.expires", { minutes: 10 }), "This code expires in 10 minutes.");
    assert.equal(t("de", "verify.expires", { minutes: 10 }), "Dieser Code läuft in 10 Minuten ab.");
  });

  it("has a complete dictionary for every advertised language", () => {
    const keys = Object.keys(DICTS.en);
    assert.ok(keys.length > 30);
    for (const lang of EMAIL_LANGS) {
      for (const k of keys) assert.ok(DICTS[lang][k], `${lang} missing key ${k}`);
    }
  });

  it("formats money per locale", () => {
    assert.ok(formatMoney(69.99, "EUR", "pt").includes("69,99"));
    assert.ok(formatMoney(69.99, "EUR", "en").includes("69.99"));
    assert.equal(formatMoney(10, "???", "en"), "10.00 ???");
  });

  it("formats dates per locale and localises country names", () => {
    const d = new Date("2026-02-03T14:30:00Z");
    assert.ok(formatEmailDate(d, "en").length > 0);
    assert.equal(countryName("PT", "en"), "Portugal");
    assert.notEqual(countryName("PT", "pt"), "PT");
  });

});

describe("email HTML components", () => {
  it("escapes dynamic values", () => {
    assert.equal(esc("<script>&\"'"), "&lt;script&gt;&amp;&quot;&#39;");
    const html = emailProductCard({ title: '<img src=x onerror=alert(1)>', erpNumber: "123" }, { lang: "en", siteUrl: "https://x.example", ctaUrl: "https://x.example", ctaLabel: "View" });
    assert.ok(!html.includes("<img src=x"));
    assert.ok(html.includes("&lt;img src=x"));
  });

  it("layout is table-based with no script, max-width 600, light color-scheme", () => {
    const html = emailHtml({ lang: "en", title: "T", preheader: "p", bodyHtml: "<tr><td>x</td></tr>" });
    assert.ok(html.includes('max-width:600px'));
    assert.ok(html.includes('name="color-scheme" content="light"'));
    assert.ok(!/<script/i.test(html));
    assert.ok(html.includes("<table"));
    assert.ok(html.includes('lang="en"'));
  });

  it("header links to the site and carries a text fallback", () => {
    const html = emailHeader("https://budgetlife.example.com");
    assert.ok(html.includes('href="https://budgetlife.example.com/"'));
    assert.ok(html.includes('alt="BudgetLife.eu"'));
    assert.ok(html.includes("BUDGETLIFE"));
  });

  it("header drops non-https logo URLs", () => {
    const html = emailHeader("http://localhost:3000");
    assert.ok(!html.includes("<img"));
  });

  it("button points at the given URL", () => {
    const html = emailButton("View product", "https://budgetlife.example.com/products/1");
    assert.ok(html.includes('href="https://budgetlife.example.com/products/1"'));
    assert.ok(html.includes("View product"));
  });

  it("code block groups digits and renders the code once, in text", () => {
    const html = emailCodeBlock("48291316", "code");
    assert.ok(html.includes("4829 1316"));
  });
});

describe("login code email", () => {
  const msg = loginCodeEmail("48291316", 10, OPTS);

  it("never exposes the code in the subject", () => {
    assert.ok(!msg.subject.includes("48291316"));
    assert.equal(msg.subject, "Your BudgetLife.eu verification code");
  });

  it("contains the code in body HTML and plain text", () => {
    assert.ok(msg.html.includes("4829 1316"));
    assert.ok(msg.text.includes("48291316"));
  });

  it("states the real expiry and ignore advice", () => {
    assert.ok(msg.text.includes("10 minutes"));
    assert.ok(msg.html.includes("10 minutes"));
    assert.ok(msg.text.toLowerCase().includes("ignore"));
  });

  it("has no CTA button (the code is the action)", () => {
    assert.ok(!msg.html.includes("padding:12px 28px"));
  });

  it("always includes a plain-text alternative with required details", () => {
    assert.ok(msg.text.length > 50);
    assert.ok(!msg.text.includes("<"));
  });

  it("localises the Portuguese version", () => {
    const pt = loginCodeEmail("48291316", 10, { ...OPTS, lang: "pt" });
    assert.ok(pt.html.includes("Verifique o seu endereço de email"));
    assert.ok(pt.text.includes("10 minutos"));
  });

  it("admin test code email is clearly marked as a test", () => {
    const test = testCodeEmail("01234567", OPTS);
    assert.ok(test.subject.toLowerCase().includes("test"));
    assert.ok(test.html.includes("0123 4567"));
    assert.ok(testEmail(OPTS).text.length > 0);
  });
});

describe("product alert emails", () => {
  const card = {
    erpNumber: "494209",
    title: "Parkside Performance Cordless Drill 20V",
    brand: "Parkside Performance",
    imageUrl: "https://budgetlife.example.com/api/images/abc.jpg",
    country: "PT",
    currency: "EUR",
    currentPrice: 69.99,
    previousPrice: 89.99,
  };
  const drop = productAlertEmail("price_drop", card, OPTS);

  it("price-drop shows old struck-through price, new price and savings", () => {
    assert.ok(drop.html.includes("89.99") || drop.html.includes("€89.99") || drop.html.includes("89,99"));
    assert.ok(drop.html.includes("line-through"));
    assert.ok(drop.html.includes("69.99") || drop.html.includes("€69.99") || drop.html.includes("69,99"));
    assert.ok(drop.html.includes("22% cheaper"));
    assert.ok(drop.html.includes("You saved €20.00") || drop.html.includes("You saved 20.00") || drop.html.includes("saved"));
  });

  it("links to the BudgetLife.eu product page, not the retailer", () => {
    assert.ok(drop.html.includes('href="https://budgetlife.example.com/products/494209"'));
    assert.ok(drop.text.includes("https://budgetlife.example.com/products/494209"));
  });

  it("subject is specific and code-free", () => {
    assert.equal(drop.subject, "Price drop: Parkside Performance Cordless Drill 20V");
  });

  it("includes the notification reason and a preferences link", () => {
    assert.ok(drop.html.includes("enabled price notifications"));
    assert.ok(drop.html.includes("https://budgetlife.example.com/alerts"));
    assert.ok(drop.text.includes("https://budgetlife.example.com/alerts"));
  });

  it("image is an absolute HTTPS URL with ALT text and explicit dimensions", () => {
    assert.ok(drop.html.includes('src="https://budgetlife.example.com/api/images/abc.jpg"'));
    assert.ok(drop.html.includes('alt="Parkside Performance Cordless Drill 20V"'));
    assert.ok(/width="180"/.test(drop.html));
  });

  it("price increase uses the warning palette, not green", () => {
    const up = productAlertEmail("price_drop", { ...card, currentPrice: 99.99, previousPrice: 69.99 }, OPTS);
    assert.ok(up.html.includes("#b45309"));
    assert.ok(up.html.includes("more expensive"));
    assert.ok(!up.html.includes("22% cheaper"));
  });

  it("restock alert shows availability and its own CTA", () => {
    const restock = productAlertEmail("restock", { ...card, currentPrice: null, previousPrice: null }, OPTS);
    assert.ok(restock.subject.startsWith("Back in stock:"));
    assert.ok(restock.html.includes("available"));
    assert.ok(restock.html.includes("View availability"));
  });

  it("localises product alerts (pt)", () => {
    const pt = productAlertEmail("price_drop", card, { ...OPTS, lang: "pt" });
    assert.ok(pt.subject.startsWith("Baixa de preço:"));
    assert.ok(pt.html.includes("mais barato"));
  });

  it("escapes hostile product titles and promos", () => {
    const evil = productAlertEmail("on_sale", { ...card, title: "<b>x</b>", promo: "<script>y</script>" }, OPTS);
    assert.ok(!evil.html.includes("<script>y</script>"));
    assert.ok(evil.html.includes("&lt;b&gt;x&lt;/b&gt;"));
  });

  it("works without a product image (fallback placeholder)", () => {
    const noImg = productAlertEmail("price_drop", { ...card, imageUrl: null }, OPTS);
    assert.ok(!noImg.html.includes('<img src=""'));
    assert.ok(noImg.html.includes("P</td>"));
  });
});
