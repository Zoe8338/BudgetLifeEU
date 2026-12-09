import Link from "next/link";
import { prisma } from "@/lib/db";
import { BRANDS, SUB_LINES } from "@/lib/lidl/catalog";
import { enabledCountries } from "@/lib/countries";
import { ProductCard } from "@/components/ProductCard";
import { productImageSrcs } from "@/lib/images";
import { displayLang, translateCardDisplay } from "@/lib/display";
import { countryFlag, fmtDate, fmtDateTime } from "@/lib/format";

export const dynamic = "force-dynamic";

// Brand shortcuts shown on the homepage: family base + named sub-lines,
// all derived from the tracked brand catalogue (no invented brands).
const BRAND_SHORTCUTS: { family: string; label: string; subline?: string }[] = [
  { family: "parkside", label: "Parkside" },
  { family: "parkside", label: "Parkside Performance", subline: "Parkside Performance" },
  { family: "esmara", label: "Esmara" },
  { family: "esmara", label: "Esmara Men", subline: "Esmara Men" },
  { family: "crivit", label: "Crivit" },
  { family: "livery", label: "Livergy" },
  { family: "cien", label: "Cien" },
  { family: "silvercrest", label: "Silvercrest" },
  { family: "silvercrest", label: "Silvercrest Personal Care", subline: "Silvercrest Personal Care" },
  { family: "silvercrest", label: "Silvercrest Kitchen Tools", subline: "Silvercrest Kitchen Tools" },
  { family: "dentalux", label: "Dentalux" },
  { family: "livarno", label: "Livarno" },
  { family: "ultimate-speed", label: "Ultimate Speed" },
];

function brandHref(s: { family: string; subline?: string }): string {
  const p = new URLSearchParams({ brand: s.family });
  if (s.subline && (SUB_LINES[s.family] ?? []).includes(s.subline)) p.set("subline", s.subline);
  return `/products?${p.toString()}`;
}

export default async function Home() {
  const [productCount, listingCount, activeRun, countries, promoListings, fresh, latestLeaflets, lastUpdate] =
    await Promise.all([
      prisma.product.count({ where: { removed: false } }),
      prisma.listing.count(),
      prisma.crawlRun.findFirst({ where: { finishedAt: null }, orderBy: { startedAt: "desc" } }),
      enabledCountries(),
      // Current promotions with a known before/after price — ranked by the
      // biggest EUR discount so the section shows genuinely attractive deals.
      prisma.listing.findMany({
        where: { currentPrice: { not: null }, stockOk: true, OR: [{ promo: { not: null } }, { oldPrice: { not: null } }] },
        include: { product: true },
        orderBy: { priceUpdatedAt: "desc" },
        take: 60,
      }),
      prisma.product.findMany({
        where: { removed: false },
        orderBy: { firstSeen: "desc" },
        take: 8,
        include: { listings: true },
      }),
      prisma.leaflet.findMany({
        where: { coverUrl: { not: null } },
        orderBy: [{ validFrom: "desc" }, { id: "desc" }],
        take: 4,
      }),
      prisma.listing.findFirst({ orderBy: { priceUpdatedAt: "desc" }, select: { priceUpdatedAt: true } }),
    ]);

  const countryRows = await prisma.country.findMany();
  const stateByCode = new Map(countryRows.map((c) => [c.code, c]));
  const crawledCountries = countries.filter((c) => stateByCode.get(c.code)?.lastCrawledAt).length;
  const lastCrawl = countryRows
    .map((c) => c.lastCrawledAt)
    .filter((d): d is Date => !!d)
    .sort((a, b) => b.getTime() - a.getTime())[0];

  const deals = promoListings
    .map((l) => {
      const eur = l.currentPriceEur ?? l.currentPrice!;
      const was = l.oldPriceEur ?? l.oldPrice;
      return { l, discount: was && was > eur && was > 0 ? (was - eur) / was : 0 };
    })
    .filter((d) => d.discount > 0)
    .sort((a, b) => b.discount - a.discount)
    .slice(0, 8)
    .map((d) => d.l);

  const familyCount = [...new Map(BRANDS.map((b) => [b.family, b])).values()].length;

  // on-demand display translation for the visible cards (batched, cached)
  const lang = await displayLang();
  const [dealsDisplay, freshDisplay] = await Promise.all([
    translateCardDisplay(deals.map((l) => ({ erpNumber: l.erpNumber, title: l.product.title, listing: l })), lang),
    translateCardDisplay(fresh.map((p) => ({ erpNumber: p.erpNumber, title: p.title, listing: p.listings.find((x) => x.currentPrice != null) ?? p.listings[0] ?? null })), lang),
  ]);

  return (
    <div>
      <section className="hero">
        <h1>
          Compare everyday products across Europe — <span style={{ color: "var(--yellow)" }}>tracked.</span>
        </h1>
        <p>
          Compare Lidl, Action, Continente and Leroy Merlin own-brand prices, explore new arrivals, and track your
          favourite products for price-drop, restock and sale alerts.
        </p>
        <form className="hero-search" action="/products" role="search">
          <input
            type="search"
            name="q"
            placeholder="Search products, brands, ERP or IAN…"
            aria-label="Search products"
            maxLength={120}
          />
          <button type="submit">Search</button>
        </form>
        <div className="hero-cta">
          <Link className="button" href="/products">
            Browse products
          </Link>
          <Link className="button ghost" href="/deals">
            Explore current deals
          </Link>
        </div>
      </section>

      <div className="statrow">
        <div className="stat">
          <span className="num">{productCount.toLocaleString("en")}</span>
          <span className="lbl">products</span>
        </div>
        <div className="stat">
          <span className="num">{listingCount.toLocaleString("en")}</span>
          <span className="lbl">country listings</span>
        </div>
        <div className="stat">
          <span className="num">{countries.length}</span>
          <span className="lbl">Lidl markets covered</span>
        </div>
        <div className="stat">
          <span className="num">{familyCount}</span>
          <span className="lbl">brand families</span>
        </div>
      </div>

      <section className="section">
        <div className="section-head">
          <h2 className="section">Trending deals</h2>
          <Link className="more" href="/deals">
            All deals →
          </Link>
        </div>
        {deals.length === 0 ? (
          <div className="empty">No deals captured yet — please check back soon.</div>
        ) : (
          <div className="grid">
            {deals.map((l) => (
              <ProductCard
                key={l.id}
                product={{ ...l.product, imageSrcs: productImageSrcs(l.product) }}
                listing={l}
                titleDisplay={dealsDisplay.get(l.erpNumber)?.title}
                promoDisplay={dealsDisplay.get(l.erpNumber)?.promo}
              />
            ))}
          </div>
        )}
      </section>

      <section className="section">
        <div className="section-head">
          <h2 className="section">Newly discovered</h2>
          <Link className="more" href="/new">
            All new items →
          </Link>
        </div>
        {fresh.length === 0 ? (
          <div className="empty">No product information yet — please check back soon.</div>
        ) : (
          <div className="grid">
            {fresh.map((p) => {
              const l = p.listings.find((x) => x.currentPrice != null) ?? p.listings[0];
              return (
                <ProductCard
                  key={p.erpNumber}
                  product={{ ...p, imageSrcs: productImageSrcs(p) }}
                  listing={l}
                  titleDisplay={freshDisplay.get(p.erpNumber)?.title}
                  promoDisplay={freshDisplay.get(p.erpNumber)?.promo}
                />
              );
            })}
          </div>
        )}
      </section>

      <section className="section">
        <div className="section-head">
          <h2 className="section">Popular brands</h2>
        </div>
        <div className="brand-chips">
          {BRAND_SHORTCUTS.map((s) => (
            <Link key={s.label} className="brand-chip" href={brandHref(s)}>
              {s.label}
              {s.subline ? <small>sub-line</small> : null}
            </Link>
          ))}
        </div>
      </section>

      {latestLeaflets.length ? (
        <section className="section">
          <div className="section-head">
            <h2 className="section">Latest leaflets</h2>
            <Link className="more" href="/archive">
              Leaflet archive →
            </Link>
          </div>
          <div className="leaflet-strip">
            {latestLeaflets.map((lf) => (
              <Link key={lf.id} className="card leaflet-tile" href={`/archive/${lf.countryCode}`}>
                {lf.coverUrl ? (
                  <img className="leaflet-cover" src={lf.coverUrl} alt={lf.name} loading="lazy" />
                ) : null}
                <span className="name">
                  {countryFlag(lf.countryCode)} {lf.name}
                </span>
                <span className="meta">
                  {lf.validFrom ? fmtDate(lf.validFrom) : fmtDate(lf.fetchedAt)}
                  {lf.validUntil ? ` – ${fmtDate(lf.validUntil)}` : ""}
                </span>
              </Link>
            ))}
          </div>
        </section>
      ) : null}

      <div className="fresh-strip">
        <span className={`fresh-dot ${activeRun ? "busy" : ""}`} aria-hidden />
        {activeRun ? (
          <span>
            <strong>Updating now</strong> — product information is being refreshed; some prices may change while it runs.
          </span>
        ) : (
          <>
            <span>
              Last crawl: <strong>{lastCrawl ? fmtDateTime(lastCrawl) : "pending"}</strong>
            </span>
            <span>
              Countries updated: <strong>{crawledCountries}/{countries.length}</strong>
            </span>
            <span>
              Latest price update: <strong>{lastUpdate?.priceUpdatedAt ? fmtDateTime(lastUpdate.priceUpdatedAt) : "—"}</strong>
            </span>
          </>
        )}
        <span>
          Daily crawl at each shop&apos;s local 05:00.
        </span>
      </div>

      <p className="notice" style={{ marginTop: 24 }}>
        Create a free account and track products — we&apos;ll email or WhatsApp you on price drops, restocks and
        sales.
      </p>
    </div>
  );
}
