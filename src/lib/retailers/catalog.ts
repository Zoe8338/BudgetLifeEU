import type { CountryConfig } from "../lidl/catalog.ts";

export type RetailerCode = "lidl" | "action" | "continente" | "leroy-merlin" | "kaufland";
export type RetailerMarket = CountryConfig & {
  siteUrl?: string;
  brandRoots?: string[];
  productPrefix?: string;
};

export type RetailerDefinition = {
  code: RetailerCode;
  name: string;
  homeUrl: string;
  stores: RetailerMarket[];
  sitemap?: string | ((store: CountryConfig) => string);
};

const actionMarkets: [string, string, string, string][] = [
  ["NL", "Netherlands", "nl-nl", "EUR"], ["BE", "Belgium", "nl-be", "EUR"],
  ["DE", "Germany", "de-de", "EUR"], ["FR", "France", "fr-fr", "EUR"],
  ["LU", "Luxembourg", "fr-lu", "EUR"], ["AT", "Austria", "de-at", "EUR"],
  ["PL", "Poland", "pl-pl", "PLN"], ["CZ", "Czechia", "cs-cz", "CZK"],
  ["IT", "Italy", "it-it", "EUR"], ["ES", "Spain", "es-es", "EUR"],
  ["SK", "Slovakia", "sk-sk", "EUR"], ["PT", "Portugal", "pt-pt", "EUR"],
  ["CH", "Switzerland", "de-ch", "CHF"], ["RO", "Romania", "ro-ro", "RON"],
  ["HR", "Croatia", "hr-hr", "EUR"], ["SI", "Slovenia", "sl-si", "EUR"],
];

const actionStores: RetailerMarket[] = actionMarkets.map(([code, name, locale]) => ({
  code, name, host: "www.action.com", locale, assortment: locale,
  currency: actionMarkets.find((x) => x[0] === code)![3], enabled: true,
}));

const portugal: RetailerMarket = {
  code: "PT", name: "Portugal", host: "www.continente.pt", locale: "pt_PT", assortment: "PT", currency: "EUR", enabled: true,
};

export const LEROY_OWN_BRANDS = [
  "Axton", "Artens", "Delinia", "Dexter", "Equation", "Geolia", "Inspire", "Isoxa", "Lexman",
  "Luxens", "Naterial", "Sensea", "Spaceo", "Standers", "Sterwins",
] as const;

const leroyMarkets: [string, string, string, string, string, string][] = [
  ["PT", "Portugal", "www.leroymerlin.pt", "pt_PT", "EUR", "/produtos/"],
  ["FR", "France", "www.leroymerlin.fr", "fr_FR", "EUR", "/produits/"],
  ["ES", "Spain", "www.leroymerlin.es", "es_ES", "EUR", "/productos/"],
  ["IT", "Italy", "www.leroymerlin.it", "it_IT", "EUR", "/prodotti/"],
  ["PL", "Poland", "www.leroymerlin.pl", "pl_PL", "PLN", "/produkty/"],
  ["RO", "Romania", "www.leroymerlin.ro", "ro_RO", "RON", "/produse/"],
  ["GR", "Greece", "www.leroymerlin.gr", "el_GR", "EUR", "/products/"],
  ["CY", "Cyprus", "www.leroymerlin.com.cy", "el_CY", "EUR", "/products/"],
  ["UA", "Ukraine", "www.leroymerlin.ua", "uk_UA", "UAH", "/"],
];

const leroyStores: RetailerMarket[] = leroyMarkets.map(([code, name, host, locale, currency, productPrefix]) => ({
  code, name, host, locale, assortment: code, currency, enabled: true, siteUrl: `https://${host}/`, productPrefix,
}));

// Kaufland's physical retail markets. PARKSIDE is its tool and DIY brand;
// LIVARNO covers furniture, home and garden. Each root is a public brand or
// assortment page on Kaufland's local consumer site.
const kauflandMarkets: [string, string, string, string, string, string[]][] = [
  ["DE", "Germany", "filiale.kaufland.de", "de_DE", "EUR", [
    "https://filiale.kaufland.de/sortiment/marken/parkside.html", "https://filiale.kaufland.de/sortiment/marken/livarno.html",
  ]],
  ["PL", "Poland", "sklep.kaufland.pl", "pl_PL", "PLN", [
    "https://sklep.kaufland.pl/asortyment/inne-marki/parkside.html", "https://sklep.kaufland.pl/asortyment/inne-marki/livarno.html",
  ]],
  ["CZ", "Czechia", "prodejny.kaufland.cz", "cs_CZ", "CZK", ["https://prodejny.kaufland.cz/sortiment/partnerske-znacky.html"]],
  ["RO", "Romania", "www.kaufland.ro", "ro_RO", "RON", ["https://www.kaufland.ro/brands.html"]],
  ["SK", "Slovakia", "predajne.kaufland.sk", "sk_SK", "EUR", ["https://predajne.kaufland.sk/sortiment/dalsie-znacky.html"]],
  ["BG", "Bulgaria", "www.kaufland.bg", "bg_BG", "EUR", ["https://www.kaufland.bg/asortiment/drugi-marki.html"]],
  ["HR", "Croatia", "www.kaufland.hr", "hr_HR", "EUR", ["https://www.kaufland.hr/ponuda/pregled.html"]],
  ["MD", "Moldova", "www.kaufland.md", "ro_MD", "MDL", ["https://www.kaufland.md/ro/sortiment/noile-branduri.html"]],
];

const kauflandStores: RetailerMarket[] = kauflandMarkets.map(([code, name, host, locale, currency, brandRoots]) => ({
  code, name, host, locale, assortment: code, currency, enabled: true, brandRoots,
}));

export const KAUFLAND_OWN_BRANDS = ["PARKSIDE", "LIVARNO"] as const;

export const RETAILERS: RetailerDefinition[] = [
  { code: "action", name: "Action", homeUrl: "https://www.action.com", stores: actionStores,
    sitemap: (store) => `https://www.action.com/${store.locale}/language-sitemap.xml` },
  { code: "continente", name: "Continente", homeUrl: "https://www.continente.pt", stores: [portugal],
    sitemap: "https://www.continente.pt/sitemap_index.xml" },
  { code: "leroy-merlin", name: "Leroy Merlin", homeUrl: "https://www.leroymerlin.pt", stores: leroyStores,
    sitemap: (store) => `https://${store.host}/sitemap-index.xml` },
  { code: "kaufland", name: "Kaufland", homeUrl: "https://filiale.kaufland.de", stores: kauflandStores },
];

export function retailerByCode(code: string): RetailerDefinition | undefined {
  return RETAILERS.find((retailer) => retailer.code === code);
}

export const RETAILER_LABELS: Record<RetailerCode, string> = {
  lidl: "Lidl", action: "Action", continente: "Continente", "leroy-merlin": "Leroy Merlin", kaufland: "Kaufland",
};
