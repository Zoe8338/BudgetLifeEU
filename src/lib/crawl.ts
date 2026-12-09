import { syncLidlFromApi } from "./lidl/apiSync.ts";
import type { CrawlOptions } from "./lidl/crawler.ts";
import { runRetailerCrawl, type RetailerCrawlResult } from "./retailers/crawler.ts";
import type { RetailerCode } from "./retailers/catalog.ts";

export type AllCrawlOptions = CrawlOptions & {
  retailers?: RetailerCode[];
  maxItemsPerStore?: number;
};

export async function runAllCrawls(options: AllCrawlOptions = {}): Promise<{
  lidl: Awaited<ReturnType<typeof syncLidlFromApi>>;
  retailers: RetailerCrawlResult;
}> {
  const { retailers, maxItemsPerStore, maxItemsPerBrand, ...lidlOptions } = options;
  let lidl: Awaited<ReturnType<typeof syncLidlFromApi>>;
  const lidlSync = syncLidlFromApi({
      ...lidlOptions,
      maxItemsPerCountry: maxItemsPerStore ?? maxItemsPerBrand,
    }).catch((error) => {
    // Keep the other storefront crawls usable if the optional Lidl API is
    // temporarily unavailable or misconfigured. Never fall back to Lidl pages.
    console.error("Lidlr API sync failed:", error instanceof Error ? error.message : error);
    return { runId: 0, countries: 0, newItems: 0, priceChanges: 0, errors: 1, items: 0 };
  });
  const retailerSync = runRetailerCrawl({
    retailers,
    countries: lidlOptions.countries,
    maxItemsPerStore,
    shouldStop: lidlOptions.shouldStop,
    onProgress: lidlOptions.onProgress,
  });
  const [lidlResult, retailerCrawl] = await Promise.all([lidlSync, retailerSync]);
  lidl = lidlResult;
  return { lidl, retailers: retailerCrawl };
}
