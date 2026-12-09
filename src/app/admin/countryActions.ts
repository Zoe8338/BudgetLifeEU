"use server";

import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/db";
import { guardAdmin } from "@/lib/admin";
import { recordAudit } from "@/lib/audit";
import { COUNTRIES } from "@/lib/lidl/catalog";
import { setFlash } from "./flash";

// ---- Country / storefront management (operations) ----------------------------
//
// Enabling/disabling is stored in the DB (Country.enabled) and read by the
// crawler, scheduler and leaflet fetchers, so it takes effect without a
// restart. Already-crawled data stays visible on the public site.

export async function adminToggleCountry(formData: FormData) {
  const admin = await guardAdmin("countries");
  try {
    const cc = String(formData.get("cc") || "").trim().toUpperCase();
    const meta = COUNTRIES.find((c) => c.code === cc);
    if (!meta) throw new Error("Unknown country code");
    const enable = formData.get("enabled") === "on";
    if (!enable && formData.get("confirm") !== "on") {
      throw new Error("Disabling a storefront stops all crawling for it — tick the confirmation box");
    }
    const impact = await Promise.all([
      prisma.listing.count({ where: { countryCode: cc } }),
      prisma.leaflet.count({ where: { countryCode: cc } }),
    ]);
    await prisma.country.upsert({
      where: { code: cc },
      create: { code: cc, name: meta.name, host: meta.host, locale: meta.locale, assortment: meta.assortment, currency: meta.currency, enabled: enable },
      update: { enabled: enable },
    });
    await recordAudit({
      actor: admin.email,
      action: enable ? "country.enable" : "country.disable",
      target: cc,
      detail: `${impact[0]} listing(s), ${impact[1]} leaflet(s) remain in the database`,
    });
    setFlash(`${enable ? "Enabled" : "Disabled"} storefront ${cc} (${meta.name}). ${enable ? "The next scheduler tick will crawl it." : "Scheduled crawls and leaflet fetches skip it now; existing data stays on the site."}`);
  } catch (err) {
    setFlash(err instanceof Error ? err.message : String(err), false);
  }
  revalidatePath("/admin");
}
