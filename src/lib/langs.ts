// Language helpers for the Bergamot (Mozilla Firefox Translations) engine.
//
// The Mozilla model registry is the source of truth for which source
// languages can be translated to English. The list below mirrors the current
// registry (models.json, verified against it): every EU storefront language
// Lidl operates in has an xx->en model — hr (Croatian) is Nightly-only, all
// other pairs ship as Release models.
import { createHash } from "node:crypto";
import { COUNTRIES } from "./lidl/catalog.ts";

export const TARGET_LANG = (process.env.TRANSLATE_TARGET || "en").toLowerCase().trim();

// ---- Website UI languages ---------------------------------------------------
//
// Languages the BudgetLife.eu interface itself can be displayed in. This is independent
// of the storefront source languages: a visitor may browse the German Lidl shop
// with a Polish UI. The default/source dictionary is English; every other entry
// needs a maintained dictionary in src/lib/i18n/dictionaries.ts.
//
// Each UI language must also be reachable as a translation TARGET for dynamic
// Lidl-originated content. Directional pairs are verified against the Mozilla
// model registry (verified 2026-12-03): every language below has a Release
// en->xx model, so any storefront source can reach it either directly
// (xx->yy where the registry has the pair) or via a controlled English pivot
// (xx->en plus en->yy). Routes are resolved at runtime from the sidecar's
// actual pair list — never assumed from a language code alone.
export type UiLanguage = {
  code: string;
  englishName: string;
  nativeName: string;
};

export const UI_LANGUAGES: readonly UiLanguage[] = [
  { code: "en", englishName: "English", nativeName: "English" },
  { code: "de", englishName: "German", nativeName: "Deutsch" },
  { code: "fr", englishName: "French", nativeName: "Français" },
  { code: "nl", englishName: "Dutch", nativeName: "Nederlands" },
  { code: "it", englishName: "Italian", nativeName: "Italiano" },
  { code: "es", englishName: "Spanish", nativeName: "Español" },
  { code: "pt", englishName: "Portuguese", nativeName: "Português" },
  { code: "pl", englishName: "Polish", nativeName: "Polski" },
  { code: "cs", englishName: "Czech", nativeName: "Čeština" },
  { code: "sk", englishName: "Slovak", nativeName: "Slovenčina" },
  { code: "hu", englishName: "Hungarian", nativeName: "Magyar" },
  { code: "bg", englishName: "Bulgarian", nativeName: "Български" },
];

const UI_LANG_CODES = new Set(UI_LANGUAGES.map((l) => l.code));

// Strict allowlist check — an untrusted locale string must never reach HTML
// (lang attribute), cookies, or translation-service requests.
export function isUiLanguage(lang: string | null | undefined): lang is string {
  return Boolean(lang) && UI_LANG_CODES.has((lang ?? "").toLowerCase().trim());
}

export function normalizeUiLanguage(lang: string | null | undefined): string | null {
  const c = (lang ?? "").toLowerCase().trim();
  return UI_LANG_CODES.has(c) ? c : null;
}

export function uiLanguageLabel(code: string): string {
  const l = UI_LANGUAGES.find((x) => x.code === code);
  return l ? `${l.nativeName} (${l.englishName})` : code;
}

// ---- Translation routes ------------------------------------------------------
//
// A pair is directional: de->en proves nothing about en->de or de->pl. Where a
// direct model is unavailable, a controlled pivot through English is used ONLY
// when both directional legs exist. The resolved route is recorded in the
// translation cache provenance (pivot legs keep their own cache entries), so
// diagnostics can always tell a direct translation from a pivoted one.
export type TranslationRoute =
  | { type: "direct"; legs: [string, string] }
  | { type: "pivot"; legs: [string, string, string, string] } // from->en, en->to
  | { type: "none"; legs: [] };

// Static snapshot of the Mozilla registry (verified 2026-12-03) covering the
// Lidl storefront source languages and the UI target languages above. Used to
// answer "which route exists" without a sidecar round-trip; the live pair list
// from the service always wins at request time. "*" = Nightly-only model.
const KNOWN_PAIRS: ReadonlySet<string> = new Set([
  // xx -> en
  "de-en", "fr-en", "it-en", "es-en", "pt-en", "nl-en", "pl-en", "cs-en",
  "hu-en", "bg-en", "sl-en", "fi-en", "et-en", "sk-en", "ro-en", "el-en",
  "sv-en", "da-en", "lt-en", "lv-en", "hr-en*",
  // en -> xx
  "en-de", "en-fr", "en-it", "en-es", "en-pt", "en-nl", "en-pl", "en-cs",
  "en-hu", "en-bg", "en-sl", "en-fi", "en-et", "en-sk", "en-ro", "en-el",
  "en-sv", "en-da", "en-lt", "en-lv",
]);

function knownPair(from: string, to: string): boolean {
  return KNOWN_PAIRS.has(`${from}-${to}`);
}

// Resolve how source-language content can reach a UI target language.
// Never guesses: if neither a direct pair nor both pivot legs are known,
// the route is "none" and the caller must show the original text.
export function translationRoute(from: string, to: string): TranslationRoute {
  const src = (from ?? "").toLowerCase().trim();
  const dst = (to ?? "").toLowerCase().trim();
  if (!src || !dst) return { type: "none", legs: [] };
  if (src === dst) return { type: "direct", legs: [src, dst] };
  if (knownPair(src, dst)) return { type: "direct", legs: [src, dst] };
  if (src !== "en" && dst !== "en" && knownPair(src, "en") && knownPair("en", dst)) {
    return { type: "pivot", legs: [src, "en", "en", dst] };
  }
  return { type: "none", legs: [] };
}

// locale "pt_PT" / "pt-PT" -> "pt"
export function localeToLang(locale: string | null | undefined): string {
  return (locale || "").split(/[-_]/)[0].toLowerCase();
}

// authoritative language for a storefront country code (via Country.locale)
export function langForCountry(code: string | null | undefined): string | null {
  if (!code) return null;
  const c = COUNTRIES.find((c) => c.code === code.toUpperCase());
  return c ? localeToLang(c.locale) : null;
}

// Every language BudgetLife.eu can meaningfully operate in: registry pair endpoints,
// UI languages, and the language part of every configured country locale.
const KNOWN_LANGS: ReadonlySet<string> = new Set([
  ...[...KNOWN_PAIRS].flatMap((p) => p.replace("*", "").split("-")),
  ...UI_LANGUAGES.map((l) => l.code),
  ...COUNTRIES.map((c) => localeToLang(c.locale)),
]);

// Centralised resolution of a stored provenance value into a SOURCE LANGUAGE.
// Callers pass values of mixed nature: country codes ("AT"), locales
// ("de_AT"), or plain language codes ("de"). Order matters:
//   1. a Lidl country code resolves through the country configuration first
//      (AT -> de, BE -> fr, GR -> el, IE/CY/MT -> en, LU -> de, SI -> sl, …)
//   2. a locale identifier converts to its language part (pt-PT -> pt)
//   3. an existing known language code is preserved as-is
// Returns null for anything else — an unknown value must never silently
// become a wrong language (a bogus source would pipe text through the wrong
// model and produce garbage). Callers keep the original text when null.
export function resolveSourceLang(value: string | null | undefined): string | null {
  const v = (value ?? "").trim();
  if (!v) return null;
  const viaCountry = langForCountry(v);
  if (viaCountry) return viaCountry;
  const lang = localeToLang(v);
  if (KNOWN_LANGS.has(lang) && (lang === v.toLowerCase() || /[-_]/.test(v))) return lang;
  return null;
}

export function isEnglishLang(lang: string | null | undefined): boolean {
  return (lang || "").toLowerCase() === "en";
}

export function isEnglishLocale(locale: string | null | undefined): boolean {
  return isEnglishLang(localeToLang(locale));
}

// sha256 of the exact source text — identifies the content a stored English
// value was derived from, so stale translations can be detected without
// re-translating everything every day
export function sourceHash(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

// cache identity: engine + model version + language pair + source text hash.
// Identical text in two languages never shares an entry; a model upgrade
// never silently reuses an older model's output.
export function cacheKey(opts: {
  engine: string;
  engineVersion: string;
  modelVersion: string;
  from: string;
  to: string;
  text: string;
}): string {
  return createHash("sha256")
    .update(
      [opts.engine, opts.engineVersion, opts.modelVersion, opts.from, opts.to, sourceHash(opts.text)].join("\u0000"),
      "utf8",
    )
    .digest("hex");
}

// xx->en pairs in the current official Mozilla registry. "nightly" pairs have
// no Release model yet — the sidecar reports the actual status per pair.
// Verified against models.json (generated 2026-12-02).
export const MOZILLA_PAIR_STATUS: Record<string, "release" | "nightly"> = {
  de: "release", fr: "release", it: "release", es: "release", pt: "release",
  nl: "release", pl: "release", cs: "release", hu: "release", bg: "release",
  sl: "release", fi: "release", et: "release", sk: "release", ro: "release",
  el: "release", sv: "release", da: "release", lt: "release", lv: "release",
  hr: "nightly",
};

export function pairStatus(lang: string): "release" | "nightly" | "unavailable" {
  return MOZILLA_PAIR_STATUS[lang.toLowerCase()] ?? "unavailable";
}

// Last-resort source-language guess for legacy rows whose storefronts cannot
// resolve a language (no listings, or a tie vote). Deliberately conservative —
// a wrong guess produces a wrong translation, so it only answers when the text
// carries distinctive evidence (script, unique diacritics, or enough
// stopword mass).
// Never returns "en": ASCII-only text is indistinguishable from several
// languages and translating English through an xx->en model would fail anyway.
const LANG_MARKS: Record<string, string[]> = {
  // ż is deliberately absent: Czech and Slovak use ž just as often, so it
  // would misfire Czech/Slovak titles as Polish
  pl: ["ł", "ś", "ź", "ń"],
  lt: ["ė", "į", "ų"],
  lv: ["ā", "ē", "ģ", "ķ", "ļ", "ņ", "ū"],
  cs: ["ě", "ř", "ů", "ť", "ž"],
  sk: ["ľ", "ĺ", "ŕ", "ô", "ž"],
  hu: ["ő", "ű"],
  ro: ["ă", "ș", "ş", "ț", "ţ", "â", "î"],
  hr: ["đ", "ć"],
  et: ["õ"],
  da: ["æ", "ø", "å"],
  sv: ["å", "ä", "ö"],
  fi: ["ä", "ö"],
  de: ["ß", "ä", "ö", "ü"],
  es: ["ñ", "¿", "¡"],
  pt: ["ã", "õ", "â", "ê", "ô"],
  fr: ["ç", "è", "ê", "ë", "ï", "ù", "û", "ô", "à"],
  it: ["è", "à", "ì", "ò"],
};

const LANG_STOPWORDS: Record<string, string[]> = {
  de: ["der", "die", "das", "und", "mit", "für", "oder", "von"],
  nl: ["het", "een", "van", "voor", "met"],
  fr: ["les", "des", "avec", "pour", "dans", "sous"],
  it: ["della", "delle", "dello", "nel", "con", "per", "che", "senza", "di"],
  es: ["con", "del", "una", "uno", "por", "donde", "sin"],
  pt: ["para", "não", "em", "até", "você", "também", "com"],
  pl: ["oraz", "dla", "nie", "jest", "się"],
  cs: ["pro", "nebo", "ale", "který"],
  sk: ["pre", "alebo", "ktorý", "bolo"],
  hr: ["za", "nije", "svaki"],
  sl: ["in", "za", "kot"],
  ro: ["pentru", "din", "este", "si", "cu"],
  hu: ["és", "egy", "nincs"],
  fi: ["ja", "sekä", "kanssa"],
  sv: ["och", "för", "är"],
  da: ["og", "til", "er"],
  et: ["ning", "on", "ei"],
  lv: ["un", "ir", "nav"],
  lt: ["ir", "su", "yra"],
};

export function guessLang(text: string): string | null {
  const s = (text || "").toLowerCase();
  if (!s) return null;
  if (/[\u0400-\u04FF]/.test(s)) return "bg";
  if (/[\u0370-\u03FF]/.test(s)) return "el";
  const scores = new Map<string, number>();
  for (const [lang, marks] of Object.entries(LANG_MARKS)) {
    let n = 0;
    for (const m of marks) n += s.split(m).length - 1;
    if (n) scores.set(lang, n);
  }
  const sorted = [...scores.entries()].sort((a, b) => b[1] - a[1]);
  if (sorted.length === 1) return sorted[0][0];
  if (sorted.length > 1 && sorted[0][1] > sorted[1][1]) return sorted[0][0];
  const words = new Set(s.split(/[^a-z\u00e0-\u017f]+/).filter(Boolean));
  const stop = new Map<string, number>();
  for (const [lang, list] of Object.entries(LANG_STOPWORDS)) {
    let n = 0;
    for (const w of list) if (words.has(w)) n += w.length;
    if (n) stop.set(lang, n);
  }
  // length-weighted: a single 3+ letter stopword can decide (product titles
  // are short — "Stofzuiger met cycloonfilter" has only "met"), and words
  // shared between two candidate lists (con es/it, za hr/sl) tie out to null
  const byStop = [...stop.entries()].sort((a, b) => b[1] - a[1]);
  if (byStop.length && byStop[0][1] >= 3 && (byStop.length === 1 || byStop[0][1] > byStop[1][1])) return byStop[0][0];
  return null;
}
