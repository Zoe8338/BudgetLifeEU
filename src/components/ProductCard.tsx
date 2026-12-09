import Link from "next/link";
import { convert, fmtEur, fmtLocal, getFxRates, type FxRates } from "@/lib/fx";
import { countryFlag } from "@/lib/format";
import { dictFor } from "@/lib/i18n/dictionaries";
import { displayLang } from "@/lib/display";
import { RETAILER_LABELS } from "@/lib/retailers/catalog";

export type CardProduct = {
  erpNumber: string;
  title: string;
  titleEn?: string | null;
  imageUrl?: string | null;
  brandName?: string | null;
  // archived/app-proxied image URLs take precedence over imageUrl
  imageSrcs?: string[];
};

export type CardListing = {
  retailerCode?: string;
  countryCode: string;
  currentPrice: number | null;
  // EUR-normalised copies written at crawl/backfill time; conversion via the
  // current fx rates is only a fallback for rows written before these existed
  currentPriceEur?: number | null;
  oldPrice?: number | null;
  oldPriceEur?: number | null;
  currency?: string | null;
  online?: boolean | null;
  stockOk: boolean;
  promo?: string | null;
  promoEn?: string | null;
};

async function eurValues(listing?: CardListing): Promise<{ eur: number | null; eurWas: number | null; local: number | null }> {
  const local = listing?.currentPrice ?? null;
  if (local == null) return { eur: null, eurWas: null, local };
  const eur =
    listing?.currentPriceEur != null
      ? listing.currentPriceEur
      : listing?.currency && listing.currency !== "EUR"
        ? convert(local, listing.currency, "EUR", (await getFxRates()) as FxRates)
        : local;
  const wasLocal = listing?.oldPrice ?? null;
  const eurWas =
    wasLocal == null
      ? null
      : listing?.oldPriceEur != null
        ? listing.oldPriceEur
        : listing?.currency && listing.currency !== "EUR"
          ? convert(wasLocal, listing.currency, "EUR", (await getFxRates()) as FxRates)
          : wasLocal;
  return { eur, eurWas, local };
}

const PLACEHOLDER = (label: string) => (
  <span className="pcard-placeholder" aria-hidden>
    <svg width="34" height="34" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <circle cx="9" cy="9.5" r="1.6" />
      <path d="m5 18 4.5-5 3 3.4L15.5 13l3.5 5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
    {label}
  </span>
);

export async function ProductCard({
  product,
  listing,
  // on-demand display translations produced by the page (batched per request);
  // absent/failed translations fall back to the original Lidl text
  titleDisplay,
  promoDisplay,
}: {
  product: CardProduct;
  listing?: CardListing;
  titleDisplay?: string | null;
  promoDisplay?: string | null;
}) {
  const lang = await displayLang();
  const tr = dictFor(lang);
  const { eur, eurWas, local } = await eurValues(listing);
  const img = product.imageSrcs?.[0] ?? product.imageUrl ?? null;
  const discount =
    eur != null && eurWas != null && eurWas > eur && eurWas > 0 ? Math.round(((eurWas - eur) / eurWas) * 100) : null;
  const promoText = promoDisplay ?? listing?.promo ?? null;
  const title = titleDisplay ?? product.title;
  const retailer = listing?.retailerCode && listing.retailerCode in RETAILER_LABELS
    ? RETAILER_LABELS[listing.retailerCode as keyof typeof RETAILER_LABELS]
    : "Lidl";
  const translated = title !== product.title;

  return (
    <Link href={`/products/${product.erpNumber}`} className="card product-card">
      {discount != null ? <span className="pcard-disc">-{discount}%</span> : null}
      <span className="pcard-img">{img ? <img src={img} alt={title} loading="lazy" /> : PLACEHOLDER(tr("card.noImage"))}</span>
      <span className="pcard-body">
        {product.brandName ? <span className="pcard-brand">{product.brandName}</span> : null}
        <span className="pcard-title">
          {title}
          {translated ? <span className="pcard-orig">{product.title}</span> : null}
        </span>
        <span className="pcard-code">ERP {product.erpNumber}</span>
        <span className="pcard-pricing">
          {listing && local != null ? (
            <span className="pcard-price-row">
              <span className="pcard-price">{eur != null ? fmtEur(eur) : `${local.toFixed(2)} ${listing.currency ?? ""}`}</span>
              {eurWas != null && eurWas > (eur ?? 0) ? <span className="pcard-old">{fmtEur(eurWas)}</span> : null}
            </span>
          ) : listing ? (
            <span className="pcard-price-row">
              <span className="pcard-price" style={{ fontSize: "var(--fs-md)", color: "var(--muted)" }}>
                {tr("card.priceNa")}
              </span>
            </span>
          ) : null}
          {listing && listing.currency && listing.currency !== "EUR" && local != null ? (
            <span className="pcard-local">
                {fmtLocal(local, listing.currency)} · {retailer} · {countryFlag(listing.countryCode)} {listing.countryCode}
            </span>
          ) : null}
        </span>
        <span className="pcard-foot">
          {listing ? (
            <span className={`badge ${!listing.stockOk ? "out" : listing.online === false ? "" : "ok"}`}>
              {listing.stockOk
                ? `${retailer} · ${countryFlag(listing.countryCode)} ${listing.countryCode}${listing.online ? ` · ${tr("card.online")}` : ""}`
                : `${tr("card.outOfStock")} · ${retailer} · ${countryFlag(listing.countryCode)} ${listing.countryCode}`}
            </span>
          ) : null}
          {promoText ? <span className="pcard-promo">{promoText}</span> : null}
        </span>
      </span>
    </Link>
  );
}
