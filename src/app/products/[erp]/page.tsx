import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { prisma } from "@/lib/db";
import { currentUser } from "@/lib/auth";
import { COUNTRIES } from "@/lib/lidl/catalog";
import { PriceChart } from "@/components/PriceChart";
import { Gallery } from "@/components/Gallery";
import { TrackDialog } from "@/components/TrackDialog";
import { DescriptionBox } from "@/components/DescriptionBox";
import { BackButton } from "@/components/BackButton";
import { convert, fmtEur, fmtLocal, getFxRates } from "@/lib/fx";
import { emailConfigured } from "@/lib/mail";
import { countryFlag, fmtDate } from "@/lib/format";
import { productImageSrcs } from "@/lib/images";
import { ArchiveLink, type ArchiveSnapshot } from "@/components/ArchiveLink";
import { displayLang, translateDisplayMap, translateLongText, specValueTranslatable } from "@/lib/display";
import { dictFor } from "@/lib/i18n/dictionaries";
import { resolveSourceLang } from "@/lib/langs";
import { RETAILERS, RETAILER_LABELS } from "@/lib/retailers/catalog";

export const dynamic = "force-dynamic";

export async function generateMetadata({ params }: { params: Promise<{ erp: string }> }): Promise<Metadata> {
  const { erp } = await params;
  const product = await prisma.product.findUnique({ where: { erpNumber: erp } });
  if (!product) return { title: "Product not found — BudgetLife.eu" };
  // Metadata/SEO stays on the canonical stored source text — machine-translated
  // display output is never baked into the page metadata.
  const title = product.title;
  return {
    title: `${title} — European price tracker`,
    description: `Track ${product.brandName ?? "retailer brand"} ${title} (ERP ${erp}): current prices by country and retailer in EUR, price history and availability alerts.`,
    alternates: { canonical: `/products/${erp}` },
    openGraph: {
      title: `${title} — price tracker`,
      description: "Prices by retailer and country in EUR, price history charts and restock/deal alerts.",
      images: product.imageUrl ? [product.imageUrl] : undefined,
    },
  };
}

export default async function ProductPage({ params }: { params: Promise<{ erp: string }> }) {
  const { erp } = await params;
  const user = await currentUser();
  const product = await prisma.product.findUnique({
    where: { erpNumber: erp },
    include: { listings: { include: { country: true }, orderBy: { countryCode: "asc" } } },
  });
  if (!product) notFound();
  const soldIn = (() => {
    try {
      return JSON.parse(product.soldIn ?? "[]") as string[];
    } catch {
      return [] as string[];
    }
  })();
  const galleryImages = productImageSrcs(product);

  const snapshots = await prisma.snapshot.findMany({
    where: { erpNumber: erp, price: { not: null } },
    orderBy: { takenAt: "asc" },
    take: 500,
    include: { listing: { select: { retailerCode: true, countryCode: true, currency: true } } },
  });

  // EUR-normalised price for a listing: prefer the crawl-time normalised copy,
  // fall back to live conversion with current rates.
  const eurOf = (l: (typeof product.listings)[number]): number | null => {
    if (l.currentPrice == null) return null;
    if (l.currentPriceEur != null) return l.currentPriceEur;
    if (l.currency && fx) return convert(l.currentPrice, l.currency, "EUR", fx);
    return l.currentPrice;
  };

  const fx = await getFxRates();

  const priced = product.listings.filter((l) => l.currentPrice != null);
  // Cross-currency comparison must happen in EUR, never on raw local amounts.
  const bestEntry = priced
    .map((l) => ({ l, eur: eurOf(l) }))
    .sort((a, b) => (a.eur ?? Infinity) - (b.eur ?? Infinity))[0];
  const best = bestEntry?.l ?? null;
  const bestEur = bestEntry?.eur ?? null;
  const bestWasEur =
    best && best.oldPrice != null
      ? best.oldPriceEur ??
        (best.currency && fx ? convert(best.oldPrice, best.currency, "EUR", fx) : best.oldPrice)
      : null;
  const bestDisc =
    bestEur != null && bestWasEur != null && bestWasEur > bestEur
      ? Math.round((1 - bestEur / bestWasEur) * 100)
      : null;
  const onlineOkCount = product.listings.filter((l) => l.stockOk).length;
  const promoCount = product.listings.filter((l) => (l.promo ?? "").trim() !== "").length;
  const tracked = user
    ? await prisma.tracking.findUnique({
        where: { userId_erpNumber: { userId: user.id, erpNumber: erp } },
      })
    : null;
  const historyByCountry = new Map<string, { t: Date; price: number; fxRate: number | null }[]>();
  for (const s of snapshots) {
    const key = `${s.listing.retailerCode}|${s.countryCode}`;
    const list = historyByCountry.get(key) ?? [];
    list.push({ t: s.takenAt, price: s.price!, fxRate: s.fxRate });
    historyByCountry.set(key, list);
  }
  const palette = ["#0e62c4", "#d97706", "#178a3e", "#8b5cf6", "#d43f3f", "#0891b2"];
  const chartSeries = [...historyByCountry.entries()]
    .filter(([, pts]) => pts.length >= 1)
    .sort((a, b) => b[1].length - a[1].length)
    .slice(0, palette.length)
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([market, pts], i) => {
      const [retailerCode, countryCode] = market.split("|");
      const listing = product.listings.find((l) => l.countryCode === countryCode && l.retailerCode === retailerCode);
      return {
      cc: `${RETAILER_LABELS[retailerCode as keyof typeof RETAILER_LABELS] ?? retailerCode} · ${countryCode}`,
      currency: listing?.currency ?? "EUR",
      color: palette[i % palette.length],
      points: pts.slice(-120),
    }; });
  const manuals = await prisma.manual.findMany({
    where: { erpNumber: erp },
    orderBy: { id: "asc" },
  });
  // Group manuals by language so the download list reads like a document library.
  const manualGroups = new Map<string, typeof manuals>();
  for (const m of manuals) {
    const lang = (m.language ?? "").trim() || "Other";
    const list = manualGroups.get(lang) ?? [];
    list.push(m);
    manualGroups.set(lang, list);
  }
  const manualLangs = [...manualGroups.keys()].sort((a, b) => {
    if (a === "Other") return 1;
    if (b === "Other") return -1;
    return a.localeCompare(b);
  });
  // Preserved copies of the original Lidl page, newest first, grouped per
  // country for the "Archived version" actions in the store-page column.
  const archives = await prisma.pageArchive.findMany({
    where: { erpNumber: erp, status: "success" },
    orderBy: { capturedAt: "desc" },
    take: 100,
  });
  const countryNames = new Map(product.listings.map((l) => [l.countryCode, l.country?.name ?? l.countryCode]));
  const archivesByCountry = new Map<string, ArchiveSnapshot[]>();
  for (const a of archives) {
    const list = archivesByCountry.get(a.countryCode) ?? [];
    list.push({
      id: a.id,
      label: fmtDate(a.capturedAt),
      cc: a.countryCode,
      countryLabel: countryNames.get(a.countryCode) ?? a.countryCode,
      capturedAt: a.capturedAt.toISOString(),
    });
    archivesByCountry.set(a.countryCode, list);
  }
  // Specs come from the canonical source-language JSON — English columns are
  // legacy data and are no longer preferred for display.
  let specs: [string, string][] = [];
  try {
    const parsed = product.specs ? (JSON.parse(product.specs) as { k: string; v: string }[]) : [];
    specs = parsed.map((s) => [s.k, s.v]);
  } catch {}

  // ---- on-demand display translation (batched for the whole page) ----------
  const tr = dictFor(await displayLang());
  const locale = await displayLang();
  const titleFrom =
    resolveSourceLang(product.titleLanguage) ?? resolveSourceLang(best?.countryCode ?? product.listings[0]?.countryCode) ?? "en";
  const descFrom = product.descriptionLanguage ?? titleFrom;
  const specsFrom = product.specsLanguage ?? descFrom;
  const descriptionDisplay = product.description ? await translateLongText(product.description, descFrom, locale) : null;
  const specItems = specs.flatMap(([k, v], i) => {
    const items = [{ key: `spec:k:${i}`, text: k, from: specsFrom }];
    if (specValueTranslatable(v)) items.push({ key: `spec:v:${i}`, text: v, from: specsFrom });
    return items;
  });
  const listingItems = product.listings.flatMap((l) => {
    const from = resolveSourceLang(l.countryCode) ?? "en";
    const items = [];
    if (l.stockText?.trim()) items.push({ key: `stock:${l.id}`, text: l.stockText, from });
    if (l.promo?.trim()) items.push({ key: `promo:${l.id}`, text: l.promo, from });
    return items;
  });
  const displayMap = await translateDisplayMap(
    [
      { key: "title", text: product.title, from: titleFrom },
      ...specItems,
      ...listingItems,
    ],
    locale,
  );
  const titleDisplay = displayMap.get("title") ?? product.title;
  const specDisplay: [string, string][] = specs.map(([k, v], i) => [
    displayMap.get(`spec:k:${i}`) ?? k,
    displayMap.get(`spec:v:${i}`) ?? v,
  ]);

  return (
    <div style={{ padding: "8px 0 24px" }}>
      <div className="page-back">
        <BackButton fallback="/products" label="Back to products" />
      </div>

      <div className="pd-top">
        <Gallery images={galleryImages} title={titleDisplay} />
        <div className="pd-info">
          <div>
            {product.brandName ? <p className="pd-brand">{product.brandName}</p> : null}
            <h1 className="pd-title">
              {titleDisplay}
              {titleDisplay !== product.title ? <span className="orig">{product.title}</span> : null}
            </h1>
            <p className="pd-meta">
              ERP {product.erpNumber} · First seen {fmtDate(product.firstSeen)}
              {soldIn.length ? ` · Sold in ${soldIn.length} countr${soldIn.length === 1 ? "y" : "ies"}` : ""}
            </p>
            {soldIn.length ? (
              <p className="pd-meta">
                {soldIn.map((cc) => (
                  <span key={cc} style={{ marginRight: 6 }}>{countryFlag(cc)} {cc}</span>
                ))}
              </p>
            ) : null}
          </div>

          {bestEur != null ? (
            <div className="pd-pricebox">
              <span className="cur">{fmtEur(bestEur)}</span>
              {bestWasEur != null && bestWasEur > bestEur ? <span className="was">{fmtEur(bestWasEur)}</span> : null}
              {bestDisc ? <span className="disc">−{bestDisc}%</span> : null}
              <span className="where">
                Best price across {priced.length} countr{priced.length === 1 ? "y" : "ies"} ·{" "}
                <strong>
                  {countryFlag(best!.countryCode)} {countryNames.get(best!.countryCode) ?? best!.countryCode}
                </strong>
              </span>
            </div>
          ) : null}

          {product.listings.length ? (
            <div className="pd-stock">
              {onlineOkCount > 0 ? (
                <span className="badge ok">Online in {onlineOkCount} countr{onlineOkCount === 1 ? "y" : "ies"}</span>
              ) : (
                <span className="badge out">Out of stock online</span>
              )}
              {promoCount > 0 ? <span className="badge deal">Promotion in {promoCount}</span> : null}
              {soldIn.length > product.listings.length ? (
                <span className="badge">Listed in {soldIn.length} countries</span>
              ) : null}
            </div>
          ) : null}

          <div className="pd-actions">
            <TrackDialog
              erp={erp}
              productTitle={titleDisplay}
              countries={[...new Map([
                ...COUNTRIES.filter((c) => c.enabled),
                ...RETAILERS.flatMap((r) => r.stores),
              ].map((c) => [c.code, { code: c.code, name: c.name }])).values()]}
              signedIn={!!user}
              whatsappReady={!!user?.notifyWhatsapp &&
                !!user?.whatsappPhone &&
                !!user?.whatsappKey}
              emailReady={emailConfigured()}
              existing={
                tracked
                  ? {
                      countryCode: tracked.countryCode,
                      maxPrice: tracked.maxPrice,
                      offerOnly: tracked.offerOnly,
                      onlineOnly: tracked.onlineOnly,
                      notifyEmail: tracked.notifyEmail,
                      notifyWhatsapp: tracked.notifyWhatsapp,
                    }
                  : null
              }
            />
          </div>
        </div>
      </div>

      {(product.description || specs.length) ? (
        <section className="pd-section details-block">
          <h2 className="section">Description &amp; specifications</h2>
          <div className="pd-cols">
            {product.description ? (
              <div style={{ flex: 2, minWidth: 260 }}>
                {/* On-demand translated description in the visitor's language;
                    the original Lidl wording stays reachable via the toggle. */}
                <DescriptionBox
                  primary={descriptionDisplay ?? product.description}
                  original={product.description}
                  labels={{
                    showOriginal: tr("detail.showOriginal"),
                    showTranslation: tr("detail.showTranslation"),
                    readMore: "Read more ▾",
                    readLess: "Show less ▴",
                  }}
                />
              </div>
            ) : (
              <p style={{ flex: 2, minWidth: 260, margin: 0, color: "var(--muted)" }}>
                No description available yet.
              </p>
            )}
            {specs.length ? (
              <table className="prices specs" style={{ flex: 1, minWidth: 220, alignSelf: "flex-start" }}>
                <tbody>
                  {specDisplay.map(([k, v]) => (
                    <tr key={k}>
                      <td style={{ color: "var(--muted)", whiteSpace: "nowrap" }}>{k}</td>
                      <td>{v}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : null}
          </div>
        </section>
      ) : null}

      <section className="pd-section">
        <h2 className="section">Prices by country</h2>
        <div className="table-scroll">
          <table className="prices">
            <thead>
              <tr>
                <th>Retailer</th>
                <th>Country</th>
                <th>Price (EUR)</th>
                <th>Local price</th>
                <th>Was (EUR)</th>
                <th>Stock</th>
                <th>Promo</th>
                <th>Updated</th>
                <th>Store page</th>
              </tr>
            </thead>
            <tbody>
              {product.listings.length === 0 ? (
                <tr>
                  <td colSpan={9} className="empty">
                    No price information for this product yet — please check back later, or try another product.
                  </td>
                </tr>
              ) : (
                product.listings.map((l) => {
                  const eur = eurOf(l);
                  const wasEur =
                    l.oldPrice != null
                      ? l.oldPriceEur ??
                        (l.currency && fx ? convert(l.oldPrice, l.currency, "EUR", fx) : l.oldPrice)
                      : null;
                  return (
                    <tr key={l.id} className={best && l.id === best.id ? "best" : ""}>
                      <td>{RETAILER_LABELS[l.retailerCode as keyof typeof RETAILER_LABELS] ?? l.retailerCode}</td>
                      <td>{countryFlag(l.countryCode)} {l.country?.name ?? l.countryCode}</td>
                      <td className="cell-eur">{eur != null ? fmtEur(eur) : "—"}</td>
                      <td className="cell-local">
                        {l.currentPrice != null && l.currency && l.currency !== "EUR" ? (
                          fmtLocal(l.currentPrice, l.currency)
                        ) : (
                          <span style={{ color: "var(--muted)" }}>same as EUR</span>
                        )}
                      </td>
                      <td>{wasEur != null ? fmtEur(wasEur) : ""}</td>
                      {/* On-demand translated listing text; original fallback */}
                      <td className={l.stockOk ? "stock-ok" : "stock-out"}>
                        {l.stockText
                          ? displayMap.get(`stock:${l.id}`) ?? l.stockText
                          : l.stockOk
                            ? tr("detail.availableOnline")
                            : tr("card.outOfStock")}
                      </td>
                      <td>{l.promo ? displayMap.get(`promo:${l.id}`) ?? l.promo : ""}</td>
                      <td>{l.priceUpdatedAt ? fmtDate(l.priceUpdatedAt) : ""}</td>
                      <td className="cell-store">
                        {l.url ? (
                          <a
                            href={l.url}
                            target="_blank"
                            rel="noreferrer"
                            title={`Official ${RETAILER_LABELS[l.retailerCode as keyof typeof RETAILER_LABELS] ?? l.retailerCode} page — opens in a new tab`}
                          >
                            {countryFlag(l.countryCode)} Official page ↗
                          </a>
                        ) : null}
                        {archivesByCountry.get(l.countryCode)?.length ? (
                          <ArchiveLink
                            productTitle={product.title}
                            snapshots={archivesByCountry.get(l.countryCode)!}
                            latestLabel={archivesByCountry.get(l.countryCode)![0].label}
                            interactive={process.env.ARCHIVE_INTERACTIVE === "1"}
                          />
                        ) : null}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
        <p style={{ color: "var(--muted)", fontSize: 12, marginTop: 8 }}>
          Basketwise checks public online retailer catalogues. Availability may be delayed and does not confirm stock on a local store
          shelf.
          {archives.length
            ? " “Archived version” opens a preserved copy of the retailer page captured by Basketwise, shown in a pop-up — useful when the retailer has since removed or changed the original."
            : " No archived copy of this store page exists yet — the archive link appears here once one has been captured."}
        </p>
      </section>

      <section className="pd-section">
        <h2 className="section">Price history by country</h2>
        <PriceChart series={chartSeries} fx={fx} />
      </section>

      {manuals.length ? (
        <section className="pd-section">
          <h2 className="section">Manuals &amp; downloads</h2>
          {manualLangs.map((lang) => (
            <div className="manual-group" key={lang}>
              <h3>{lang === "Other" ? "Other languages" : lang}</h3>
              <div className="manual-list">
                {manualGroups.get(lang)!.map((m) => (
                  <div className="manual-row" key={m.id}>
                    <div className="title">
                      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true" style={{ flex: "none", color: "var(--muted)" }}>
                        <path d="M6 2h9l4 4v16H6z" /><path d="M14 2v5h5" />
                      </svg>
                      <span title={m.title}>{m.title}</span>
                      {m.stored ? <span className="badge ok">Archived</span> : null}
                    </div>
                    <div className="actions">
                      {m.stored ? (
                        <a
                          href={`/view/pdf?url=${encodeURIComponent(`/api/manuals/${m.id}`)}&title=${encodeURIComponent(`${m.title}${m.language ? ` (${m.language})` : ""}`)}`}
                        >
                          View PDF
                        </a>
                      ) : null}
                      <a href={m.url} target="_blank" rel="noreferrer">
                        Official ↗
                      </a>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ))}
          <p style={{ color: "var(--muted)", fontSize: 12 }}>
            The archived copy is stored on this server and stays available even if Lidl removes the original.
          </p>
        </section>
      ) : null}
    </div>
  );
}
