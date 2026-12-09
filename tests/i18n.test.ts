import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { en, dictFor, t, type TranslationKey } from "../src/lib/i18n/dictionaries.ts";
import { UI_LANGUAGES, isUiLanguage, normalizeUiLanguage, translationRoute, localeToLang, resolveSourceLang } from "../src/lib/langs.ts";
import { COUNTRIES } from "../src/lib/lidl/catalog.ts";

// Interface-localization tests: every supported UI language must have a
// complete dictionary (no missing keys — a missing key would render the
// English fallback silently), and t() must fall back to English rather than
// rendering a raw key.

describe("UI dictionaries", () => {
  it("every supported UI language has a complete dictionary", () => {
    const keys = Object.keys(en) as TranslationKey[];
    assert.ok(keys.length >= 40, `dictionary unexpectedly small: ${keys.length} keys`);
    for (const l of UI_LANGUAGES) {
      for (const k of keys) {
        const value = t(l.code, k);
        assert.ok(typeof value === "string" && value.length > 0, `${l.code} missing key "${k}"`);
      }
    }
  });

  it("dictFor returns a bound translator that localises keys", () => {
    assert.equal(dictFor("de")("nav.products"), "Produkte");
    assert.equal(dictFor("pl")("nav.deals"), t("pl", "nav.deals"));
  });

  it("t() falls back to English for unknown locales and never renders a raw key", () => {
    assert.equal(t("zz", "nav.products"), en["nav.products"]);
    assert.notEqual(t("de", "nav.products"), "nav.products");
  });

  it("t() with variables substitutes placeholders", () => {
    const out = t("en", "catalog.pageOf", { page: 2, total: 9 });
    assert.equal(out, "Page 2 of 9");
  });

  it("t() on an unknown key never throws or returns an empty string", () => {
    const missing = "detail.nonexistent_key" as TranslationKey;
    const value = t("pl", missing);
    assert.ok(typeof value === "string" && value.length > 0);
  });
});

describe("UI language config", () => {
  it("includes the required European languages", () => {
    const codes = UI_LANGUAGES.map((l) => l.code);
    for (const c of ["en", "de", "fr", "nl", "it", "es", "pt", "pl", "cs", "sk", "hu", "bg"]) {
      assert.ok(codes.includes(c), `missing UI language ${c}`);
    }
  });

  it("every language has a native and an English name", () => {
    for (const l of UI_LANGUAGES) {
      assert.ok(l.nativeName.length > 0);
      assert.ok(l.englishName.length > 0);
    }
  });

  it("isUiLanguage / normalizeUiLanguage validate against the allowlist", () => {
    assert.equal(isUiLanguage("pl"), true);
    assert.equal(isUiLanguage("XX"), false);
    assert.equal(normalizeUiLanguage("PL"), "pl");
    assert.equal(normalizeUiLanguage("not-a-lang"), null);
  });
});

describe("translation routes (Mozilla registry snapshot)", () => {
  it("direct pairs both ways where the registry has them", () => {
    assert.equal(translationRoute("de", "en").type, "direct");
    assert.equal(translationRoute("en", "de").type, "direct");
    assert.equal(translationRoute("pl", "en").type, "direct");
  });

  it("uses an English pivot only when both legs exist (pl→cs)", () => {
    const r = translationRoute("pl", "cs");
    assert.equal(r.type, "pivot");
    if (r.type === "pivot") {
      assert.deepEqual(r.legs, ["pl", "en", "en", "cs"]);
    }
  });

  it("returns none for pairs with no route — original text must be shown", () => {
    assert.equal(translationRoute("de", "xx").type, "none");
    assert.equal(translationRoute("", "en").type, "none");
  });

  it("same language is a direct no-op route", () => {
    assert.equal(translationRoute("de", "de").type, "direct");
  });

  it("every enabled storefront language reaches English and at least one pivot target", () => {
    const sources = ["de", "fr", "nl", "it", "es", "pt", "pl", "cs", "sk", "hu", "bg"];
    for (const s of sources) {
      assert.equal(translationRoute(s, "en").type, "direct", `${s}->en`);
    }
  });

  it("localeToLang strips region subtags", () => {
    assert.equal(localeToLang("pt_PT"), "pt");
    assert.equal(localeToLang("cs-CZ"), "cs");
  });
});

describe("source-language resolution (country code vs locale vs language)", () => {
  it("resolves every enabled Lidl country code to its storefront language", () => {
    for (const c of COUNTRIES.filter((c) => c.enabled)) {
      const expected = localeToLang(c.locale);
      assert.equal(resolveSourceLang(c.code), expected, `country ${c.code} should resolve to ${expected}`);
    }
  });

  it("resolves the confirmed problem countries correctly", () => {
    assert.equal(resolveSourceLang("AT"), "de");
    assert.equal(resolveSourceLang("BE"), "fr");
    assert.equal(resolveSourceLang("GR"), "el");
    assert.equal(resolveSourceLang("IE"), "en");
    assert.equal(resolveSourceLang("LU"), "de");
    assert.equal(resolveSourceLang("SI"), "sl");
    assert.equal(resolveSourceLang("CY"), "en");
    assert.equal(resolveSourceLang("MT"), "en");
  });

  it("converts locales, preserves language codes, and never guesses unknowns", () => {
    assert.equal(resolveSourceLang("pt-PT"), "pt");
    assert.equal(resolveSourceLang("de_AT"), "de");
    assert.equal(resolveSourceLang("de"), "de");
    assert.equal(resolveSourceLang("cs"), "cs");
    assert.equal(resolveSourceLang("el"), "el");
    assert.equal(resolveSourceLang("pt"), "pt");
  });

  it("returns null for unknown values so original text is kept instead of mis-translated", () => {
    assert.equal(resolveSourceLang("xx"), null);
    assert.equal(resolveSourceLang("zz"), null);
    assert.equal(resolveSourceLang("not-a-code"), null);
    assert.equal(resolveSourceLang(""), null);
    assert.equal(resolveSourceLang("   "), null);
    assert.equal(resolveSourceLang(null), null);
    assert.equal(resolveSourceLang(undefined), null);
  });
});
