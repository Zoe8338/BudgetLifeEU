import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ArchiveUrlError,
  archiveBackoffMs,
  archiveRelPath,
  buildArchiveCsp,
  canonicalizeUrl,
  contentSha256,
  extractArchiveLinks,
  extractImageUrls,
  extractPageTitle,
  extractStylesheetLinks,
  hostAllowed,
  isMeaningfulCapture,
  isSafeArchiveRelPath,
  rewriteArchiveLinks,
  safeErp,
  sanitizeArchivedHtml,
  validateArchiveUrl,
} from "../src/lib/archiveSanitize.ts";

test("validateArchiveUrl accepts Lidl storefront URLs", () => {
  const u = validateArchiveUrl("https://www.lidl.de/p/parkside-akku-rasentrimmer/p100251345");
  assert.equal(u.hostname, "www.lidl.de");
  assert.equal(validateArchiveUrl("https://lidl.pt/p/x/p1001").hostname, "lidl.pt");
  assert.equal(validateArchiveUrl("https://www.lidl.com.mt/p/x").hostname, "www.lidl.com.mt");
});

test("validateArchiveUrl rejects invalid and unauthorized URLs", () => {
  for (const bad of [
    "not a url",
    "http://www.lidl.de/p/x",
    "ftp://www.lidl.de/p/x",
    "https://www.lidl.de:8443/p/x",
    "https://user:pass@www.lidl.de/p/x",
    "https://evil.com/p/x",
    "https://www.lidl.de.evil.com/p/x",
    "https://lidl.de@evil.com/p/x",
    "https://localhost/p/x",
  ]) {
    assert.throws(() => validateArchiveUrl(bad), ArchiveUrlError, bad);
  }
});

test("hostAllowed matches suffixes exactly, not look-alikes", () => {
  assert.equal(hostAllowed("www.lidl.de"), true);
  assert.equal(hostAllowed("lidl.co.uk"), true);
  assert.equal(hostAllowed("lidl.de.evil.com"), false);
  assert.equal(hostAllowed("notlidl.de"), false);
});

test("sanitizeArchivedHtml removes scripts, frames, forms and handlers", () => {
  const html = `<!doctype html><html><head><title>Nu</title>
    <base href="https://www.lidl.de/">
    <meta http-equiv="refresh" content="0;url=https://evil.example/">
    <script>alert(1)</script><script src="https://cdn.evil.example/x.js"></script>
    </head><body onload="pwn()" onclick='x()'>
    <iframe src="https://evil.example"></iframe>
    <form action="https://evil.example"><input name="q"></form>
    <object data="x.swf"></object><embed src="x.swf">
    <a href="javascript:alert(1)">bad</a>
    <a href="/p/other">good</a>
    <img src="/img/a.jpg" onerror="fetch('https://evil.example')">
    <p>Parkside Akku-Grastrimmer 20V</p>
    </body></html>`;
  const out = sanitizeArchivedHtml(html, "https://www.lidl.de/p/x");
  assert.equal(/<script/i.test(out), false);
  assert.equal(/<iframe/i.test(out), false);
  assert.equal(/<form/i.test(out), false);
  assert.equal(/<object/i.test(out), false);
  assert.equal(/<embed/i.test(out), false);
  assert.equal((out.match(/<base\b[^>]*>/g) ?? []).length, 1);
  assert.equal(/http-equiv="refresh"/i.test(out), false);
  assert.equal(/\son[a-z]+=/i.test(out), false);
  assert.equal(/javascript:/i.test(out), false);
  assert.equal(out.includes("Parkside Akku-Grastrimmer 20V"), true);
  // base pinned to the captured URL so relative assets keep resolving
  assert.equal(out.includes('<base href="https://www.lidl.de/p/x">'), true);
  // marked as an archived copy inside the stored document itself
  assert.equal(/BudgetLife.eu archived copy/.test(out), true);
});

test("sanitizeArchivedHtml keeps data:image sources but blocks data:text/html", () => {
  const html = `<html><body><img src="data:image/png;base64,AAA"><a href="data:text/html;base64,AAA">x</a></body></html>`;
  const out = sanitizeArchivedHtml(html, "https://www.lidl.de/p/x");
  assert.equal(out.includes("data:image/png;base64,AAA"), true);
  assert.equal(/href="data:text\/html/i.test(out), false);
});

test("sanitizeArchivedHtml keepScripts keeps page scripts for interactive serving", () => {
  const html = `<html><head><script src="https://replay.lidl.de/static/app.js"></script><script>alert(1)</script></head>
    <body onload="pwn()"><iframe src="https://evil.example"></iframe><a href="javascript:alert(1)">bad</a></body></html>`;
  const out = sanitizeArchivedHtml(html, "https://www.lidl.de/p/x", { keepScripts: true });
  // the page's own scripts survive so the archived page hydrates like the live one
  assert.equal(out.includes("app.js"), true);
  // inline handlers, frames and javascript: URLs are still stripped even in interactive mode
  assert.equal(/\son[a-z]+=/i.test(out), false);
  assert.equal(/<iframe/i.test(out), false);
  assert.equal(/javascript:/i.test(out), false);
  // default stays fully static
  assert.equal(/<script/i.test(sanitizeArchivedHtml(html, "https://www.lidl.de/p/x")), false);
});

test("extractImageUrls resolves, dedupes and allowlists image sources", () => {
  const html = `<body>
    <img src="/img/relative.jpg">
    <img src="https://replay.lidl.de/pic/absolute.webp">
    <img src="https://replay.lidl.de/pic/absolute.webp">
    <img src="data:image/png;base64,AAA">
    <img src="http://www.lidl.de/insecure.jpg">
    <img src="https://evil.example/tracker.png">
    <img srcset="https://replay.lidl.de/hd.jpg 2x" src="https://replay.lidl.de/sd.jpg">
  </body>`;
  const urls = extractImageUrls(html, "https://www.lidl.de/p/x");
  assert.deepEqual(urls, [
    "https://www.lidl.de/img/relative.jpg",
    "https://replay.lidl.de/pic/absolute.webp",
    "https://replay.lidl.de/sd.jpg",
  ]);
  // cap is honored
  const many = Array.from({ length: 30 }, (_, i) => `<img src="/img/${i}.jpg">`).join("");
  assert.equal(extractImageUrls(many, "https://www.lidl.de/p/x", 5).length, 5);
});

test("canonicalizeUrl creates one identity per URL", () => {
  const base = canonicalizeUrl("https://www.lidl.de/p/parkside-20v/p100251345");
  assert.equal(base, "https://www.lidl.de/p/parkside-20v/p100251345");
  // tracking noise and fragments collapse to the same identity
  assert.equal(
    canonicalizeUrl("https://WWW.Lidl.de/p/parkside-20v/p100251345#details?utm_source=x&utm_campaign=y"),
    base,
  );
  assert.equal(
    canonicalizeUrl("https://www.lidl.de/p/parkside-20v/p100251345?gclid=abc"),
    base,
  );
  // real query params survive
  assert.equal(
    canonicalizeUrl("https://www.lidl.de/q/search?q=drill&page=2"),
    "https://www.lidl.de/q/search?q=drill&page=2",
  );
  // non-archivable URLs are rejected
  assert.equal(canonicalizeUrl("http://www.lidl.de/p/x"), null);
  assert.equal(canonicalizeUrl("https://evil.example/p/x"), null);
  assert.equal(canonicalizeUrl("not a url"), null);
});

test("extractArchiveLinks queues only real allowlisted Lidl pages", () => {
  const html = `<body>
    <a href="/p/other-product/p1001">product</a>
    <a href="https://replay.lidl.de/static/app.js">asset</a>
    <a href="https://www.lidl.de/cart">cart</a>
    <a href="https://www.lidl.de/login">login</a>
    <a href="https://www.lidl.de/p/another/p1002?utm_source=x#top">tracked</a>
    <a href="https://evil.example/page">external</a>
    <a href="mailto:info@lidl.de">mail</a>
    <a href="/p/other-product/p1001">dupe</a>
    <a href="/service/help-centre">info page</a>
  </body>`;
  const links = extractArchiveLinks(html, "https://www.lidl.de/p/x/p1000");
  assert.deepEqual(links, [
    "https://www.lidl.de/p/other-product/p1001",
    "https://www.lidl.de/p/another/p1002",
    "https://www.lidl.de/service/help-centre",
  ]);
  // cap honored
  const many = Array.from({ length: 30 }, (_, i) => `<a href="/p/p${i}/p200${i}">x</a>`).join("");
  assert.equal(extractArchiveLinks(many, "https://www.lidl.de/p/x/p1000", 5).length, 5);
});

test("rewriteArchiveLinks keeps navigation inside the archive", () => {
  const html = `<body>
    <a href="/p/other/p1001">internal</a>
    <a href="https://www.lidl.de/info">absolute internal</a>
    <a href="https://evil.example/x">external</a>
    <a href="javascript:void(0)">script</a>
  </body>`;
  const out = rewriteArchiveLinks(html, "https://www.lidl.de/p/x/p1000");
  assert.equal(
    out.includes(`href="/api/archives/lookup?u=${encodeURIComponent("https://www.lidl.de/p/other/p1001")}"`),
    true,
  );
  assert.equal(
    out.includes(`href="/api/archives/lookup?u=${encodeURIComponent("https://www.lidl.de/info")}"`),
    true,
  );
  assert.equal(/href="#"[^>]*>external/.test(out), true);
  // no live Lidl or external URL survives in any href
  assert.equal(/href="https?:\/\//.test(out), false);
  // sanitizeArchivedHtml applies the rewriting automatically (the pinned
  // <base href> legitimately keeps the captured URL; <a> links must not)
  const sanitized = sanitizeArchivedHtml(html, "https://www.lidl.de/p/x/p1000");
  assert.equal(sanitized.includes("/api/archives/lookup?u="), true);
  assert.equal(/<a\b[^>]*href="https?:\/\//.test(sanitized), false);
});

test("buildArchiveCsp keeps the sandbox opaque and blocks external active requests", () => {
  const interactive = buildArchiveCsp(true);
  const statc = buildArchiveCsp(false);
  for (const csp of [interactive, statc]) {
    assert.equal(csp.includes("allow-same-origin"), false);
    assert.equal(csp.includes("allow-forms"), false);
    assert.equal(csp.includes("allow-popups"), false);
    assert.equal(csp.includes("allow-top-navigation"), false);
    assert.equal(csp.startsWith("sandbox"), true);
    assert.equal(csp.includes("form-action 'none'"), true);
  }
  assert.equal(interactive.includes("allow-scripts"), true);
  const scriptSrc = interactive.split(";").find((d) => d.trim().startsWith("script-src")) ?? "";
  assert.equal(scriptSrc.includes("https://*.lidl.de"), true);
  const connectSrc = interactive.split(";").find((d) => d.trim().startsWith("connect-src")) ?? "";
  assert.equal(connectSrc.includes("https://*.lidl.de"), true);
  // active capabilities are allowlisted, never https:-wide (a bare https:
  // source would appear followed by whitespace or a directive terminator)
  assert.equal(/script-src https:([\s;])/.test(interactive), false);
  assert.equal(/connect-src https:([\s;])/.test(interactive), false);
  assert.equal(statc.includes("script-src"), false);
});

test("archiveBackoffMs doubles with a 24h ceiling", () => {
  assert.equal(archiveBackoffMs(0), 5 * 60_000);
  assert.equal(archiveBackoffMs(1), 10 * 60_000);
  assert.equal(archiveBackoffMs(2), 20 * 60_000);
  assert.equal(archiveBackoffMs(20), 24 * 3_600_000);
});

test("isMeaningfulCapture rejects empty and bot-walled pages", () => {
  assert.equal(isMeaningfulCapture("").ok, false);
  assert.equal(isMeaningfulCapture("<html><body>hi</body></html>").ok, false);
  const wall = `<html><body>${"<div>filler text for the access denied interstitial page. </div>".repeat(20)}Access Denied — our robot check blocked you. Please verify you are human.</body></html>`;
  const wallResult = isMeaningfulCapture(wall);
  assert.equal(wallResult.ok, false);
  const nuxt = `<html><head><title>Parkside 20V</title></head><body><script>window.__NUXT_DATA__=[]</script><div class="product">${"<p>Powerful cordless grass trimmer with 25 cm cutting width and 20 V battery, including charger and telescopic shaft. </p>".repeat(30)}</div></body></html>`;
  assert.equal(isMeaningfulCapture(nuxt).ok, true);
});

test("contentSha256 is a stable content fingerprint", () => {
  assert.equal(contentSha256("<html>a</html>"), contentSha256("<html>a</html>"));
  assert.notEqual(contentSha256("<html>a</html>"), contentSha256("<html>b</html>"));
  assert.match(contentSha256("x"), /^[0-9a-f]{64}$/);
});

test("archiveRelPath uses per-snapshot ids and never collides", () => {
  const a = archiveRelPath("5713000", "11111111-2222-3333-4444-555555555555");
  const b = archiveRelPath("5713000", "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee");
  assert.equal(a, "archives/5713000/11111111-2222-3333-4444-555555555555/index.html.gz");
  assert.notEqual(a, b);
  assert.throws(() => archiveRelPath("5713000", "../../etc/passwd"));
});

test("archiveRelPath sanitizes hostile ERP values", () => {
  const rel = archiveRelPath("../../etc", "11111111-2222-3333-4444-555555555555");
  assert.equal(rel.startsWith("archives/"), true);
  assert.equal(rel.includes(".."), false);
  assert.equal(safeErp("a/b\\c:d"), "a_b_c_d");
});

test("isSafeArchiveRelPath blocks traversal and unexpected shapes", () => {
  assert.equal(isSafeArchiveRelPath("archives/5713000/11111111-2222-3333-4444-555555555555/index.html.gz"), true);
  assert.equal(isSafeArchiveRelPath("archives/../secrets/index.html.gz"), false);
  assert.equal(isSafeArchiveRelPath("archives//x/index.html.gz"), false);
  assert.equal(isSafeArchiveRelPath("archives/x/11111111-2222-3333-4444-555555555555/../../etc/passwd"), false);
  assert.equal(isSafeArchiveRelPath("images/abc.jpg"), false);
});

test("extractPageTitle decodes entities and strips tags", () => {
  assert.equal(extractPageTitle("<title>Parkside &amp; Partner — 20 V</title>"), "Parkside & Partner — 20 V");
  assert.equal(extractPageTitle("<title><b>Nested</b> title</title>"), "Nested title");
  assert.equal(extractPageTitle("<html></html>"), null);
});


test("extractStylesheetLinks resolves relative hrefs and only allowlisted hosts", () => {
  const html = `<html><head>
    <link rel="stylesheet" href="/assets/main.css">
    <link rel="stylesheet" href="https://cdn.lidl.de/second.css">
    <link rel="preconnect" href="https://evil.example/x.css">
    <link rel="stylesheet" href="https://evil.example/y.css">
    <link rel="stylesheet" href="/assets/main.css">
    <link rel="stylesheet" href="https://www.lidl.de/fonts.css">
  </head></html>`;
  const links = extractStylesheetLinks(html, "https://www.lidl.de/p/x");
  assert.deepEqual(
    links.map((l) => l.url),
    [
      "https://www.lidl.de/assets/main.css",
      "https://cdn.lidl.de/second.css",
      "https://www.lidl.de/fonts.css",
    ],
  );
  // tags are kept so the capture pass can replace them in place
  assert.equal(links.every((l) => l.tag.startsWith("<link")), true);
});
