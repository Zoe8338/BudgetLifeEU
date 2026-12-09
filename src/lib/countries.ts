// Country/storefront enablement backed by the database (Country.enabled), so
// disabling a country in the admin UI immediately affects the crawler, the
// scheduler and the leaflet fetchers. Falls back to the static catalog when
// the DB has no rows yet (fresh deployment) or is unreachable.
import { prisma } from "./db";
import { COUNTRIES, type CountryConfig } from "./lidl/catalog";

export async function enabledCountries(): Promise<CountryConfig[]> {
  try {
    const rows = await prisma.country.findMany({ select: { code: true, enabled: true } });
    if (!rows.length) return COUNTRIES.filter((c) => c.enabled);
    const codes = new Set(rows.filter((r) => r.enabled).map((r) => r.code));
    return COUNTRIES.filter((c) => codes.has(c.code));
  } catch {
    return COUNTRIES.filter((c) => c.enabled);
  }
}
