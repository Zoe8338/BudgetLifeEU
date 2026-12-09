// Run a retailer crawl without starting the Lidl API sync or the other jobs.
//   npm run crawl:retailer -- --retailer=continente --countries=PT --max=5000
import { disconnectRetailerCrawler, runRetailerCrawl } from "../src/lib/retailers/crawler.ts";
import { RETAILERS } from "../src/lib/retailers/catalog.ts";

const args = Object.fromEntries(process.argv.slice(2).filter((arg) => arg.startsWith("--")).map((arg) => {
  const [key, value] = arg.slice(2).split("=");
  return [key, value ?? true];
}));
const retailer = String(args.retailer ?? "continente");
if (!RETAILERS.some((entry) => entry.code === retailer)) throw new Error(`Unknown retailer: ${retailer}`);
const countries = args.countries ? String(args.countries).split(",").map((code) => code.trim().toUpperCase()) : undefined;
const maxItemsPerStore = args.max ? Number(args.max) : 5000;
if (!Number.isInteger(maxItemsPerStore) || maxItemsPerStore < 1) throw new Error("--max must be a positive whole number");

try {
  const result = await runRetailerCrawl({
    retailers: [retailer], countries, maxItemsPerStore,
    onProgress: (line) => console.log(line),
  });
  console.log("RETAILER CRAWL SUMMARY", JSON.stringify(result));
} finally {
  await disconnectRetailerCrawler();
}
