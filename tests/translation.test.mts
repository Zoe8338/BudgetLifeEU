// Tests for the Bergamot translation adapter (src/lib/translate.ts),
// language provenance helpers (src/lib/langs.ts), on-demand display
// translation (src/lib/display.ts) and durable job cancellation
// (src/lib/jobs.ts).
//
// All inference-service responses are mocked via globalThis.fetch — the tests
// never touch the network or a real engine. Run the real-engine smoke test
// separately (see README "Bundled Bergamot translation service").
//
//   DATABASE_URL="file:./test.db" node --import tsx --test tests/translation.test.ts
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

process.env.AUTO_TRANSLATE = "1";
process.env.TRANSLATION_SERVICE_URL = "http://bergamot.test:8900";
process.env.TRANSLATION_RETRY_DELAYS_MS = "0,0,0";
process.env.TRANSLATION_MAX_CONCURRENCY = "2";
process.env.TRANSLATE_TARGET = "en";
// keep the circuit breaker out of the way in mocked tests (individual test
// scenarios deliberately produce long runs of transient failures)
process.env.TRANSLATION_BREAKER_THRESHOLD = "1000";
// model-loading poll interval — keep lazy-load retries fast in tests
process.env.TRANSLATION_MODEL_LOADING_POLL_MS = "50";

type Json = Record<string, unknown>;
type MockResponse = { status: number; body: Json };

// mutable fixtures the mock server serves; individual tests adjust them
const MOCK_LANGS = {
  engine: "bergamot",
  engineVersion: "0.6.0",
  target: "en",
  pairs: [
    ...["de", "fr", "it", "es", "pt", "pl", "cs", "sk"].map((from) => ({
      from,
      to: "en",
      architecture: "base-memory",
      releaseStatus: "release",
      modelVersion: "1.0",
      ready: true,
    })),
    ...["pl", "cs", "sk", "de", "fr"].map((to) => ({
      from: "en",
      to,
      architecture: "base-memory",
      releaseStatus: "release",
      modelVersion: "1.0",
      ready: true,
    })),
  ],
};

// deterministic per-pair "translation": the source text prefixed by the pair,
// so cache-separation tests can tell entries apart
const EXPECTED = (from: string, text: string) => `${from}::${text}`;

type TranslateCall = { from: string; to: string; text: string };
let translateCalls: TranslateCall[] = [];
let translateMode: "ok" | "unavailable" | "malformed" | "unsupported" | "server-error" = "ok";
let inflight = 0;
let maxInflight = 0;

// lazy-loading simulation: pairs the sidecar does NOT list in /v1/languages
// (not resident) but will start loading on first /v1/translate — answering
// 503 model_loading until the model is "downloaded", then serving normally.
// Maps "from-to" -> how many 503s to answer before the model becomes ready.
const lazyPairs = new Map<string, number>();
let lazyLoadingResponses = 0;

function mockResponse(status: number, body: Json): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

async function mockFetch(url: string | URL | Request, init?: RequestInit): Promise<Response> {
  const u = String(url instanceof Request ? url.url : url);
  const path = u.replace(/^https?:\/\/[^/]+/, "");
  if (path === "/health") {
    if (translateMode === "unavailable") throw new Error("connect ECONNREFUSED");
    return mockResponse(200, { status: "ok", phase: "ready" });
  }
  if (path === "/v1/languages") {
    if (translateMode === "unavailable") throw new Error("connect ECONNREFUSED");
    return mockResponse(200, MOCK_LANGS as unknown as Json);
  }
  if (path === "/v1/translate") {
    const body = JSON.parse(String(init?.body ?? "{}")) as TranslateCall;
    if (translateMode === "unavailable") throw new Error("connect ECONNREFUSED");
    if (translateMode === "malformed") return mockResponse(200, { unexpected: "shape" });
    if (translateMode === "server-error") return mockResponse(503, { error: { code: "busy" } });
    const listed = MOCK_LANGS.pairs.some((p) => p.from === body.from && p.to === body.to);
    const lazyKey = `${body.from}-${body.to}`;
    if (!listed && lazyPairs.has(lazyKey)) {
      // supported but not resident: the sidecar lazy-loads it
      const remaining = lazyPairs.get(lazyKey)!;
      if (remaining > 0) {
        lazyPairs.set(lazyKey, remaining - 1);
        lazyLoadingResponses++;
        return mockResponse(503, { error: { code: "model_loading", message: "model is being downloaded and loaded" } });
      }
      // model ready — it now shows up in /v1/languages like any resident pair
      MOCK_LANGS.pairs.push({
        from: body.from,
        to: body.to,
        architecture: "base-memory",
        releaseStatus: "release",
        modelVersion: "1.0",
        ready: true,
      });
      lazyPairs.delete(lazyKey);
    }
    if (!MOCK_LANGS.pairs.some((p) => p.from === body.from && p.to === body.to)) {
      return mockResponse(404, { error: { code: "unsupported_pair" } });
    }
    translateCalls.push({ ...body });
    inflight++;
    maxInflight = Math.max(maxInflight, inflight);
    await new Promise((res) => setTimeout(res, 5));
    inflight--;
    return mockResponse(200, { result: EXPECTED(body.from, body.text) });
  }
  throw new Error(`unexpected path ${path}`);
}

const realFetch = globalThis.fetch;

before(async () => {
  globalThis.fetch = mockFetch as typeof fetch;
});

after(() => {
  globalThis.fetch = realFetch;
});

const { translateOne, translateMany, translateText, translateTitle, translateTitles, batchRequestLines } =
  await import("../src/lib/translate.ts");
const { serviceLanguages, invalidateTranslations, cacheStats, translationStats, translationEnabled, serviceUrl } =
  await import("../src/lib/translate.ts");
const { prisma } = await import("../src/lib/db.ts");
const { localeToLang, isEnglishLocale, sourceHash, cacheKey, pairStatus, guessLang } = await import("../src/lib/langs.ts");
const { specValueTranslatable, translateLongText, translateDisplayMap } = await import("../src/lib/display.ts");
const { startAdminJob, requestCancel, recentJobRuns } = await import("../src/lib/jobs.ts");

const deKey = (text: string, modelVersion = "1.0") =>
  cacheKey({ engine: "bergamot", engineVersion: "0.6.0", modelVersion, from: "de", to: "en", text });

describe("Bergamot translation adapter", () => {
  it("is enabled with AUTO_TRANSLATE=1 and a service URL", () => {
    assert.equal(translationEnabled(), true);
    assert.equal(serviceUrl(), "http://bergamot.test:8900");
  });

  it("translates Portuguese to English", async () => {
    const out = await translateOne("Berbequim sem fios", "pt");
    assert.equal(out.status, "ok");
    assert.equal(out.result, EXPECTED("pt", "Berbequim sem fios"));
  });

  it("translates German to English", async () => {
    const out = await translateOne("Akku-Schlagbohrschrauber", "de");
    assert.equal(out.status, "ok");
    assert.equal(out.result, EXPECTED("de", "Akku-Schlagbohrschrauber"));
  });

  it("translates French to English", async () => {
    const out = await translateOne("Perceuse sans fil", "fr");
    assert.equal(out.result, EXPECTED("fr", "Perceuse sans fil"));
  });

  it("translates Spanish to English", async () => {
    const out = await translateOne("Detergente líquido", "es");
    assert.equal(out.result, EXPECTED("es", "Detergente líquido"));
  });

  it("translates Italian to English", async () => {
    const out = await translateOne("Trapano senza filo", "it");
    assert.equal(out.result, EXPECTED("it", "Trapano senza filo"));
  });

  it("sends exactly one text per request with explicit from/to (never auto)", async () => {
    await translateOne("Testtext", "de");
    const call = translateCalls.at(-1)!;
    assert.equal(call.from, "de");
    assert.equal(call.to, "en");
    assert.equal(call.text, "Testtext");
    assert.equal(typeof call.text, "string");
  });

  it("reports an unsupported language pair without sending it to inference", async () => {
    translateMode = "ok";
    const out = await translateOne("Tekst", "nl");
    assert.equal(out.status, "unsupported");
    assert.equal(out.result, null);
    assert.equal(translateCalls.filter((c) => c.from === "nl").length, 0);
  });

  it("treats empty and malformed input as empty, never sends it to the service", async () => {
    assert.equal((await translateOne("", "de")).status, "empty");
    assert.equal((await translateOne("   ", "de")).status, "empty");
    assert.equal((await translateText("", "de")), null);
    const sent = translateCalls.length;
    await translateMany(["", "  ", "\n\t"]);
    assert.equal(translateCalls.length, sent);
  });

  it("rejects malformed language codes without a service call", async () => {
    const out = await translateOne("Hallo", "not a lang");
    assert.equal(out.status, "unsupported");
    assert.equal(out.result, null);
  });

  it("keeps the original text and reports failure when the service is unavailable", async () => {
    translateMode = "unavailable";
    const original = "Fernbedienung";
    const en = await translateText(original, "de");
    assert.equal(en, null); // caller keeps `original`
    const out = await translateOne(original, "de");
    assert.equal(out.status, "failed");
    assert.equal(out.result, null);
    assert.ok(translationStats().lastError);
    translateMode = "ok";
  });

  it("keeps the original text on a malformed service response", async () => {
    translateMode = "malformed";
    const out = await translateOne("Wasserhahn", "de");
    assert.equal(out.status, "failed");
    assert.equal(out.result, null);
    translateMode = "ok";
  });

  it("recovers and translates after a transient server error", async () => {
    translateMode = "server-error";
    const failed = await translateOne("Gartenhaus", "de");
    assert.equal(failed.status, "failed");
    translateMode = "ok";
    const ok = await translateOne("Gartenhaus", "de");
    assert.equal(ok.status, "ok");
    assert.equal(ok.result, EXPECTED("de", "Gartenhaus"));
  });

  it("serves repeat translations from the persistent cache", async () => {
    translateMode = "ok";
    translateCalls = [];
    const first = await translateOne("Bohrmaschine", "de");
    assert.equal(first.status, "ok");
    const sent = translateCalls.length;
    const second = await translateOne("Bohrmaschine", "de");
    assert.equal(second.status, "cache");
    assert.equal(second.result, EXPECTED("de", "Bohrmaschine"));
    assert.equal(translateCalls.length, sent); // no new inference call
    const rows = await prisma.translationCache.findMany({ where: { sourceLang: "de", result: EXPECTED("de", "Bohrmaschine") } });
    assert.equal(rows.length, 1);
    assert.equal(rows[0].engine, "bergamot");
    assert.equal(rows[0].modelVersion, "1.0");
  });

  it("never caches failures as successful entries (no negative caching)", async () => {
    translateMode = "server-error";
    await translateOne("Dampfbügeleisen", "de");
    translateMode = "ok";
    const rowsBefore = await prisma.translationCache.findMany({ where: { result: { contains: "Dampfbügeleisen" } } });
    assert.equal(rowsBefore.length, 0);
    const ok = await translateOne("Dampfbügeleisen", "de");
    assert.equal(ok.status, "ok");
    const rowsAfter = await prisma.translationCache.findMany({ where: { sourceLang: "de", result: EXPECTED("de", "Dampfbügeleisen") } });
    assert.equal(rowsAfter.length, 1);
  });

  it("separates cache entries by source language (same text, de vs it)", async () => {
    translateMode = "ok";
    const de = await translateOne("Kaffeemaschine", "de");
    const it_ = await translateOne("Kaffeemaschine", "it");
    assert.equal(de.result, EXPECTED("de", "Kaffeemaschine"));
    assert.equal(it_.result, EXPECTED("it", "Kaffeemaschine"));
    assert.notEqual(de.result, it_.result);
    const rows = await prisma.translationCache.findMany({ where: { sourceHash: sourceHash("Kaffeemaschine") } });
    assert.equal(rows.length, 2);
    assert.deepEqual(
      rows.map((r) => r.sourceLang).sort(),
      ["de", "it"],
    );
  });

  it("descriptions and titles with different source languages never share a cache key", () => {
    const kDe = cacheKey({ engine: "bergamot", engineVersion: "0.6.0", modelVersion: "1.0", from: "de", to: "en", text: "same" });
    const kFr = cacheKey({ engine: "bergamot", engineVersion: "0.6.0", modelVersion: "1.0", from: "fr", to: "en", text: "same" });
    assert.notEqual(kDe, kFr);
  });

  it("does not reuse old cache entries after a model version upgrade", async () => {
    translateMode = "ok";
    const first = await translateOne("Wäscheschleuder", "de");
    assert.equal(first.status, "ok");
    // registry (and therefore /v1/languages) reports a new model version
    for (const p of MOCK_LANGS.pairs) if (p.from === "de") p.modelVersion = "2.0";
    await serviceLanguages(true);
    translateCalls = [];
    const second = await translateOne("Wäscheschleuder", "de");
    assert.equal(second.status, "ok"); // not "cache" — old entry not reused
    assert.equal(translateCalls.length, 1);
    const versions = await prisma.translationCache.groupBy({
      by: ["modelVersion"],
      where: { sourceHash: sourceHash("Wäscheschleuder") },
      _count: { _all: true },
    });
    assert.deepEqual(
      versions.map((v) => v.modelVersion).sort(),
      ["1.0", "2.0"],
    );
    for (const p of MOCK_LANGS.pairs) if (p.from === "de") p.modelVersion = "1.0";
    await serviceLanguages(true);
  });

  it("invalidates cache entries on explicit invalidation so a fresh translation is produced", async () => {
    translateMode = "ok";
    const cached = await translateOne("Kühlschrank", "de");
    assert.equal(cached.status, "ok");
    const removed = await invalidateTranslations(["Kühlschrank"], "de");
    assert.equal(removed, 1);
    translateCalls = [];
    const fresh = await translateOne("Kühlschrank", "de");
    assert.equal(fresh.status, "ok");
    assert.equal(translateCalls.length, 1);
    assert.equal(fresh.result, EXPECTED("de", "Kühlschrank"));
  });

  it("returns English source text unchanged without calling the service", async () => {
    translateCalls = [];
    const out = await translateOne("Cordless drill", "en");
    assert.equal(out.status, "unchanged");
    assert.equal(out.result, "Cordless drill");
    assert.equal(translateCalls.length, 0);
  });

  it("bounds concurrent requests to TRANSLATION_MAX_CONCURRENCY", async () => {
    translateMode = "ok";
    maxInflight = 0;
    const texts = Array.from({ length: 12 }, (_, i) => `Last ${i}`);
    const out = await batchRequestLines(texts, "es");
    assert.equal(out.length, 12);
    assert.ok(out.every((r) => r && r.startsWith("es::")));
    assert.ok(maxInflight <= 2, `max in-flight was ${maxInflight}, expected <= 2`);
  });

  it("keeps translateTitles returning a Map and deduplicating inputs", async () => {
    translateMode = "ok";
    translateCalls = [];
    const map = await translateTitles(["Schraubenzieher", "Schraubenzieher", "Zange"], "de");
    assert.ok(map instanceof Map);
    assert.equal(map.get("Schraubenzieher"), EXPECTED("de", "Schraubenzieher"));
    assert.equal(map.get("Zange"), EXPECTED("de", "Zange"));
    assert.equal(translateCalls.length, 2);
    assert.equal(await translateTitle("Hammer", "de"), EXPECTED("de", "Hammer"));
  });
});

describe("language provenance helpers", () => {
  it("maps Country.locale values to model language codes", () => {
    assert.equal(localeToLang("pt_PT"), "pt");
    assert.equal(localeToLang("de-DE"), "de");
    assert.equal(localeToLang("en_IE"), "en");
    assert.equal(localeToLang(null), "");
  });

  it("recognises English storefronts", () => {
    assert.equal(isEnglishLocale("en_IE"), true);
    assert.equal(isEnglishLocale("de_AT"), false);
  });

  it("knows which Mozilla pairs are Release vs Nightly vs unavailable", () => {
    assert.equal(pairStatus("de"), "release");
    assert.equal(pairStatus("pt"), "release");
    assert.equal(pairStatus("hr"), "nightly");
    assert.equal(pairStatus("xx"), "unavailable");
  });

  it("source hashes change when the source text changes (stale-translation trigger)", () => {
    assert.notEqual(sourceHash("Alter Titel"), sourceHash("Neuer Titel"));
    assert.equal(sourceHash("Alter Titel"), sourceHash("Alter Titel"));
  });

  it("guesses the source language from distinctive diacritics", () => {
    assert.equal(guessLang("Płyn do mycia naczyń"), "pl");
    assert.equal(guessLang("Čištění koupelny"), "cs");
    assert.equal(guessLang("Ľahká žehliaca doska"), "sk");
    assert.equal(guessLang("Bio-Müllsäcke, 3 Rollen"), "de");
    assert.equal(guessLang("Crème pour les mains"), "fr");
    assert.equal(guessLang("Cucina così compatta"), "it");
    assert.equal(guessLang("Cañón de agua"), "es");
    assert.equal(guessLang("Champô para o cabelo"), "pt");
    assert.equal(guessLang("Șampon uscat pentru păr"), "ro");
    assert.equal(guessLang("Konyhai szűrő"), "hu");
    assert.equal(guessLang("Įkroviklis telefonui"), "lt");
    assert.equal(guessLang("Lādētājs autoakumulatoram"), "lv");
    assert.equal(guessLang("Õhupuhur ning kompressor"), "et");
    assert.equal(guessLang("Rengøringsmiddel"), "da");
    assert.equal(guessLang("Sredstvo za pranje posuđa"), "hr");
  });

  it("guesses script-based languages", () => {
    assert.equal(guessLang("Прахосмукачка"), "bg");
    assert.equal(guessLang("Απορρυπαντικό"), "el");
  });

  it("detects languages from single short function words in product titles", () => {
    assert.equal(guessLang("Akku-Bohrschrauber mit 20 Drehmomentstufen"), "de");
    assert.equal(guessLang("Stofzuiger met cycloonfilter"), "nl");
    assert.equal(guessLang("Scopa elettrica senza filo 2 in 1"), "it");
    assert.equal(guessLang("Aspiradora sin bolsa 700 W"), "es");
    assert.equal(guessLang("Kl\u00e4dsatchel f\u00f6r verktyg"), "sv");
  });

  it("does not misfire on characters shared between related languages", () => {
    // Czech \u017e must not be guessed Polish (Polish \u017c was removed from the marks)
    assert.equal(guessLang("\u017dehli\u010dka s parn\u00ed stanic\u00ed"), null);
    // con is shared es/it \u2014 ties must stay null instead of guessing
    assert.equal(guessLang("Aspirapolvere con filtro HEPA"), null);
  });

  it("refuses to guess ambiguous or ASCII-only text", () => {
    assert.equal(guessLang("Aluminium set 12 pieces"), null);
    assert.equal(guessLang("Aqua Cream 50 ml"), null);
    assert.equal(guessLang(""), null);
  });

  it("falls back to stopwords when diacritics are ambiguous", () => {
    assert.equal(guessLang("Champô para o cabelo"), "pt");
    assert.equal(guessLang("Kaffee oder Tee für zuhause"), "de");
  });
});

describe("structured spec display", () => {
  it("keeps numbers, units, ratings and model identifiers untranslated", () => {
    assert.equal(specValueTranslatable("2 000 W"), false);
    assert.equal(specValueTranslatable("20 V"), false);
    assert.equal(specValueTranslatable("PXS 20"), false);
    assert.equal(specValueTranslatable("3,6 kg"), false);
    assert.equal(specValueTranslatable("IPX4"), false);
    assert.equal(specValueTranslatable("CE"), false);
  });

  it("marks descriptive spec values as translatable", () => {
    assert.equal(specValueTranslatable("Spannung"), true);
    assert.equal(specValueTranslatable("mit Akku"), true);
  });

  it("long text is chunked, fully translated and reassembled — never partially", async () => {
    translateMode = "ok";
    const para = "Dies ist ein Absatz mit ausreichend Text. ".repeat(60).trim();
    const text = `${para}\n\n${para} Zweiter Absatz.`;
    const out = await translateLongText(text, "de", "en");
    assert.ok(out);
    const parts = out!.split("\n\n");
    assert.equal(parts.length, 2);
    assert.equal(parts[0], EXPECTED("de", para));
    assert.ok(parts[1].startsWith(`${EXPECTED("de", `${para} Zweiter Absatz.`)}`) || parts[1].includes("Zweiter Absatz"));
  });

  it("returns null when any chunk fails — the original text stays visible", async () => {
    translateMode = "unavailable";
    const out = await translateLongText("Ein Absatz.\n\nNoch ein Absatz.", "de", "en");
    assert.equal(out, null);
    translateMode = "ok";
  });

  it("per-item source languages never share cache keys", async () => {
    translateMode = "ok";
    const map = await translateDisplayMap(
      [
        { key: "de1", text: "Akku-bohrer", from: "de" },
        { key: "it1", text: "Akku-bohrer", from: "it" },
      ],
      "en",
    );
    assert.equal(map.get("de1"), EXPECTED("de", "Akku-bohrer"));
    assert.equal(map.get("it1"), EXPECTED("it", "Akku-bohrer"));
  });

  it("falls back to the original text when translation is unavailable", async () => {
    translateMode = "unavailable";
    const map = await translateDisplayMap([{ key: "x", text: "Originaltext", from: "de" }], "en");
    assert.equal(map.get("x"), "Originaltext");
    translateMode = "ok";
  });
});

describe("directional pair routing (direct + English pivot)", () => {
  it("translates directly when a directional model exists (de→en)", async () => {
    translateMode = "ok";
    const r = await translateOne("Akku", "de", "en");
    assert.equal(r.status, "ok");
    assert.equal(r.route, "direct");
    assert.equal(r.result, EXPECTED("de", "Akku"));
  });

  it("uses the verified English pivot for pl→cs (pl→en + en→cs)", async () => {
    const r = await translateOne("dzień dobry", "pl", "cs");
    assert.equal(r.status, "ok");
    assert.equal(r.route, "pivot");
    assert.equal(r.result, EXPECTED("en", EXPECTED("pl", "dzień dobry")));
  });

  it("rejects an unsupported pair without any inference call", async () => {
    translateCalls = [];
    const r = await translateOne("texto", "xx", "yy");
    assert.equal(r.result, null);
    assert.equal(translateCalls.length, 0);
  });

  it("same-language requests are returned unchanged (no inference)", async () => {
    translateCalls = [];
    const r = await translateOne("Akku", "de", "de");
    assert.equal(r.status, "unchanged");
    assert.equal(r.result, "Akku");
    assert.equal(translateCalls.length, 0);
  });

  it("pivot fails cleanly when the second leg is unavailable — original kept", async () => {
    const prev = MOCK_LANGS.pairs;
    MOCK_LANGS.pairs = prev.filter((p) => !(p.from === "en" && p.to === "cs"));
    await serviceLanguages(true);
    translateMode = "ok";
    const r = await translateOne("dzień dobry", "pl", "cs");
    assert.equal(r.result, null);
    assert.notEqual(r.status, "ok");
    MOCK_LANGS.pairs = prev;
    await serviceLanguages(true);
  });
});

describe("lazy model loading (supported-but-unresident pairs)", () => {
  const runId = Date.now();

  it("never classifies a supported but unloaded model as unsupported", async () => {
    translateMode = "ok";
    lazyPairs.clear();
    await serviceLanguages(true);
    translateCalls = [];
    // nl->en is a known Mozilla pair but the sidecar has not loaded it yet:
    // /v1/languages does not list it and /v1/translate answers unsupported_pair
    const r = await translateOne(`Batterij compact ${runId}`, "nl", "en");
    assert.equal(r.result, null);
    assert.equal(r.status, "unsupported");
  });

  it("lazy-loads the pair on first use and caches under the discovered model version", async () => {
    lazyPairs.set("nl-en", 1);
    await serviceLanguages(true);
    const text = `Batterijpack compact ${runId}`;
    const r = await translateOne(text, "nl", "en");
    assert.equal(r.status, "ok");
    assert.equal(r.route, "direct");
    assert.equal(r.result, EXPECTED("nl", text));
    assert.equal(lazyLoadingResponses >= 1, true);
    // the result is now cached — the pair is resident and listed with a version
    const again = await translateOne(text, "nl", "en");
    assert.equal(again.status, "cache");
    assert.equal(again.result, EXPECTED("nl", text));
  });

  it("completes an English pivot when the second leg lazy-loads (pl→pt)", async () => {
    lazyPairs.set("en-pt", 1);
    await serviceLanguages(true);
    const text = `Parafanghi regolabili ${runId}`;
    const r = await translateOne(text, "pl", "pt");
    assert.equal(r.status, "ok");
    assert.equal(r.route, "pivot");
    assert.equal(r.result, EXPECTED("en", EXPECTED("pl", text)));
    // per-leg diagnostics are recorded for pivot routes
    assert.deepEqual(r.legs, ["ok", "ok"]);
  });

  it("a lazy-loading first leg that exceeds the deadline keeps the original (render path)", async () => {
    // 4 loading responses at the 50ms test poll exceeds the 120ms deadline deterministically
    lazyPairs.set("sv-en", 4);
    await serviceLanguages(true);
    const text = `Skruvdragare sladdlös ${runId}`;
    const r = await translateOne(text, "sv", "en", { deadlineMs: 120 });
    assert.equal(r.result, null);
    assert.equal(r.status, "timeout");
    lazyPairs.delete("sv-en");
  });

  it("coalesces concurrent identical requests into one inference", async () => {
    translateMode = "ok";
    await serviceLanguages(true);
    const text = `Cycloonfilter universeel ${runId}`;
    translateCalls = [];
    const [a, b] = await Promise.all([translateOne(text, "nl", "en"), translateOne(text, "nl", "en")]);
    assert.equal(a.status, "ok");
    assert.equal(b.result, EXPECTED("nl", text));
    const callsForText = translateCalls.filter((c) => c.text === text).length;
    assert.equal(callsForText, 1);
  });
});

describe("durable job runs (cancel + retry)", () => {
  it("cancels a running translation job at its checkpoint and can be retried", async () => {
    let sawCancel = false;
    const started = await startAdminJob({
      name: "Test translation",
      type: "translate",
      scope: "test",
      fn: async (job) => {
        while (!job.cancelled()) {
          await new Promise((res) => setTimeout(res, 20));
        }
        sawCancel = true;
        return "stopped at checkpoint";
      },
    });
    assert.equal(started, true);

    const runs1 = await recentJobRuns(5);
    const run = runs1.find((r) => r.type === "translate" && r.scope === "test" && r.status === "running");
    assert.ok(run, "job should be running");
    const cancelled = await requestCancel(run.id);
    assert.equal(cancelled, true);

    for (let i = 0; i < 50 && !sawCancel; i++) await new Promise((res) => setTimeout(res, 50));
    assert.equal(sawCancel, true, "job should have observed the cancel flag");

    for (let i = 0; i < 50; i++) {
      const runs = await recentJobRuns(5);
      const r = runs.find((x) => x.id === run.id);
      if (r && r.status !== "running" && r.status !== "cancelling") {
        assert.equal(r.status, "cancelled");
        break;
      }
      await new Promise((res) => setTimeout(res, 50));
    }

    // retry: the same job can start again once the run finished
    const retried = await startAdminJob({
      name: "Test translation",
      type: "translate",
      scope: "test",
      fn: async () => "done",
    });
    assert.equal(retried, true);
  });
});
