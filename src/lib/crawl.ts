import { runCrawl, type CrawlOptions } from "./lidl/crawler.ts";
import { runRetailerCrawl, type RetailerCrawlResult } from "./retailers/crawler.ts";
import type { RetailerCode } from "./retailers/catalog.ts";

export type AllCrawlOptions = CrawlOptions & {
  retailers?: RetailerCode[];
  maxItemsPerStore?: number;
};

export async function runAllCrawls(options: AllCrawlOptions = {}): Promise<{
  lidl: Awaited<ReturnType<typeof runCrawl>>;
  retailers: RetailerCrawlResult;
}> {
  const { retailers, maxItemsPerStore, ...lidlOptions } = options;
  const lidl = await runCrawl(lidlOptions);
  const retailerCrawl = await runRetailerCrawl({
    retailers,
    countries: lidlOptions.countries,
    maxItemsPerStore,
    shouldStop: lidlOptions.shouldStop,
    onProgress: lidlOptions.onProgress,
  });
  return { lidl, retailers: retailerCrawl };
}
