import { prisma } from "./db.ts";
import { getFxRates } from "./fx.ts";

// Backfill Listing.currentPriceEur/oldPriceEur from the raw local price using
// the current ECB reference rates. EUR rows are copied as-is. Rows whose
// conversion is impossible (unknown currency/rate) are left null and reported,
// never written as zero. Idempotent — safe to re-run.
export async function backfillListingEur(batchSize = 500): Promise<{ updated: number; unconvertible: number; missingPrice: number }> {
  const fx = await getFxRates();
  const rates = fx?.rates ?? {};
  let updated = 0;
  let unconvertible = 0;
  let missingPrice = 0;

  for (;;) {
    const rows = await prisma.listing.findMany({
      where: { currentPriceEur: null },
      select: { id: true, currentPrice: true, oldPrice: true, currency: true },
      take: batchSize,
    });
    if (!rows.length) break;
    for (const l of rows) {
      if (l.currentPrice == null) {
        missingPrice++;
        continue;
      }
      const cur = l.currency || "EUR";
      const rate = cur === "EUR" ? 1 : rates[cur];
      if (!rate) {
        unconvertible++;
        continue;
      }
      const scale = (v: number | null) => (v == null ? null : v / rate);
      await prisma.listing.update({
        where: { id: l.id },
        data: { currentPriceEur: l.currentPrice / rate, oldPriceEur: scale(l.oldPrice) },
      });
      updated++;
    }
    // when nothing was convertible in this batch we must not loop forever
    if (updated === 0) break;
  }
  return { updated, unconvertible, missingPrice };
}
