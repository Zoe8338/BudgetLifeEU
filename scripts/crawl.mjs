import { runAllCrawls } from "../src/lib/crawl.ts";
import { evaluateTrackings } from "../src/lib/lidl/crawler.ts";
import { deliverPendingNotifications } from "../src/lib/notify.ts";
import { fetchLeaflets, evaluateLeafletOffers } from "../src/lib/leaflets.ts";
import { fetchManuals } from "../src/lib/manuals.ts";

const args = Object.fromEntries(
  process.argv.slice(2).filter((a) => a.startsWith("--")).map((a) => {
    const [k, v] = a.slice(2).split("=");
    return [k, v === undefined ? true : v];
  })
);

const countries = args.countries ? String(args.countries).split(",") : undefined;
const brands = args.brands ? String(args.brands).split(",") : undefined;
const maxItemsPerBrand = args.max ? Number(args.max) : undefined;
const maxItemsPerStore = args["retailer-max"] ? Number(args["retailer-max"]) : undefined;

const summary = await runAllCrawls({ countries, brands, source: "cli", maxItemsPerBrand, maxItemsPerStore });
console.log("CRAWL SUMMARY", summary.lidl);
console.log("RETAILER CRAWL SUMMARY", summary.retailers);
if (args.notify) {
  const notifications = await evaluateTrackings();
  const delivery = await deliverPendingNotifications();
  console.log("NOTIFICATIONS", { created: notifications, ...delivery });
}
if (!args["no-manuals"]) {
  const manuals = await fetchManuals({
    countries,
    maxPerRun: typeof args.manuals === "string" ? Number(args.manuals) : 150,
  });
  console.log("MANUAL SUMMARY", JSON.stringify(manuals));
}
if (!args["no-images"]) {
  const { fetchImages } = await import("../src/lib/images.ts");
  const images = await fetchImages({ maxPerRun: typeof args.images === "string" ? Number(args.images) : 400 });
  console.log("IMAGE SUMMARY", JSON.stringify(images));
}
if (args.leaflets) {
  const leaflets = await fetchLeaflets({ countries, downloadPdf: !args.nopdf });
  console.log("LEAFLET SUMMARY", JSON.stringify(leaflets));
  if (args.notify) {
    const n = await evaluateLeafletOffers();
    console.log("LEAFLET NOTIFICATIONS", n);
    await deliverPendingNotifications();
  }
}
process.exit(0);
