// One command that checks every product and repairs whatever is missing:
//   - missing description/specs    -> product-page fetch + parse
//   - missing manuals              -> product-page crawl + PDF archive
//   - missing archived images      -> data/images/ copies of every product image
//   - foreign (non-own-brand) rows -> report only; add --prune to delete them
//
//   npm run repair                 full pass over everything missing
//   npm run repair -- --limit=500  cap the per-phase product count
//   npm run repair -- --prune      also delete foreign products (and their listings/snapshots)
import spawn from "node:child_process";
import { fileURLToPath } from "node:url";
import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();
const args = Object.fromEntries(
  process.argv.slice(2).filter((a) => a.startsWith("--")).map((a) => {
    const [k, v] = a.slice(2).split("=");
    return [k, v === undefined ? true : v];
  })
);
const LIMIT = args.limit ? Number(args.limit) : 1e9;
const PRUNE = Boolean(args.prune);
const here = fileURLToPath(new URL("../", import.meta.url));
const run = (s, a) =>
  new Promise((resolve) => {
    const r = spawn.spawnSync("node", [s, ...a], { cwd: here, stdio: "inherit", env: process.env });
    resolve(r.status);
  });

console.log("=== repair: 1/4 foreign rows (report only; add --prune to delete) ===");
await run("scripts/prune.mjs", PRUNE ? ["--apply"] : []);

console.log("\n=== repair: 2/4 missing manuals, descriptions, specs ===");
// older crawls stored raw CSS from Lidl's embedded <style> blocks inside the
// description/specs — reset those rows so the pass below re-fetches them clean
const POISON = ["width:100%", "td{", "nth-child", "padding-right"];
const poisonWhere = {
  OR: POISON.flatMap((f) => [
    { description: { contains: f } },
    { descriptionEn: { contains: f } },
    { specs: { contains: f } },
    { specsEn: { contains: f } },
  ]),
};
const poisoned = await prisma.product.count({ where: poisonWhere });
if (poisoned) {
  console.log(`scrubbing ${poisoned} products with CSS artifacts in description/specs — re-fetched below`);
  await prisma.product.updateMany({
    where: poisonWhere,
    data: { description: null, descriptionEn: null, specs: null, specsEn: null },
  });
}
const noDesc = await prisma.product.count({ where: { description: null } });
const noManual = await prisma.product.count({ where: { manualCheckedAt: null } });
console.log(`products without description: ${noDesc}, without manual check: ${noManual}`);
if (noDesc || noManual) {
  process.env.MANUAL_FETCH_PER_RUN = String(Number.isFinite(LIMIT) ? Math.min(noDesc + noManual, LIMIT) : 1e9);
  await run("scripts/manuals.mjs", []);
}

console.log("\n=== repair: 3/4 missing image archive ===");
const noImages = await prisma.product.count({ where: { storedImages: null } });
console.log(`products without archived images: ${noImages}`);
if (noImages) {
  process.env.IMAGE_FETCH_PER_RUN = String(Number.isFinite(LIMIT) ? Math.min(noImages, LIMIT) : 1e9);
  await run("scripts/images.mjs", []);
}

console.log("\n=== repair: 4/4 summary ===");
const after = {
  products: await prisma.product.count(),
  descriptions: await prisma.product.count({ where: { description: { not: null } } }),
  imageArchived: await prisma.product.count({ where: { NOT: { storedImages: null } } }),
  manuals: await prisma.manual.count(),
};
console.log(JSON.stringify(after, null, 2));
console.log("without description:", after.products - after.descriptions);
await prisma.$disconnect();
process.exit(0);
