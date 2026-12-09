import Link from "next/link";
import { prisma } from "@/lib/db";
import { COUNTRIES } from "@/lib/lidl/catalog";
import { countryFlag, fmtDate, fmtDateTime } from "@/lib/format";
import { recentJobRuns } from "@/lib/jobs";
import { recentTranslationActivity, pairHealthMatrix } from "@/lib/trdiag";
import { summarizeTranslationEvents, growthByDay } from "@/lib/trstats";
import { UI_LANGUAGES, uiLanguageLabel } from "@/lib/langs";
import { dictFor } from "@/lib/i18n/dictionaries";
import { displayLang } from "@/lib/display";
import HealthPanel from "./HealthPanel";
import { JobRunsTable } from "./JobRunsTable";

export const metadata = { title: "Admin — BudgetLife.eu", robots: { index: false, follow: false } };

const RANGES = [7, 30, 90] as const;

function pct(part: number, total: number): string {
  if (total <= 0) return "—";
  return `${Math.round((part / total) * 100)}%`;
}

function Kpi({ label, value, sub, warn, href }: { label: string; value: string | number; sub?: string; warn?: boolean; href?: string }) {
  const body = (
    <div className="card" style={{ padding: 14, height: "100%" }}>
      <div className="meta">{label}</div>
      <div style={{ fontSize: 24, fontWeight: 700, color: warn ? "crimson" : undefined }}>{value}</div>
      {sub ? <div className="meta">{sub}</div> : null}
    </div>
  );
  return href ? <Link href={href} style={{ color: "inherit", textDecoration: "none" }}>{body}</Link> : body;
}

// Dependency-free bar chart for daily aggregates. Bars scale to the max value;
// the x axis is sparse-labelled so long ranges stay readable.
function DailyBars({ data, color, label }: { data: { d: string; n: number }[]; color: string; label: string }) {
  if (!data.length) return <div className="meta">No data in this period yet.</div>;
  const max = Math.max(...data.map((x) => x.n), 1);
  return (
    <div>
      <div className="meta" style={{ marginBottom: 6 }}>{label}</div>
      <div style={{ display: "flex", alignItems: "flex-end", gap: 2, height: 120 }} role="img" aria-label={label}>
        {data.map((x) => (
          <div
            key={x.d}
            title={`${x.d}: ${x.n}`}
            style={{
              flex: 1,
              minWidth: 3,
              height: `${Math.max((x.n / max) * 100, x.n > 0 ? 4 : 1)}%`,
              background: color,
              borderRadius: 2,
            }}
          />
        ))}
      </div>
      <div className="meta" style={{ display: "flex", justifyContent: "space-between", marginTop: 4 }}>
        <span>{fmtDate(data[0]?.d ? new Date(data[0].d) : new Date())}</span>
        <span>{fmtDate(data[data.length - 1]?.d ? new Date(data[data.length - 1].d) : new Date())}</span>
      </div>
    </div>
  );
}

function dayBuckets(rows: { d: string; n: number }[], since: Date): { d: string; n: number }[] {
  const map = new Map(rows.map((r) => [r.d, r.n]));
  const out: { d: string; n: number }[] = [];
  const days = Math.ceil((Date.now() - since.getTime()) / 86400000);
  for (let i = days; i >= 0; i--) {
    const d = new Date(Date.now() - i * 86400000).toISOString().slice(0, 10);
    out.push({ d, n: map.get(d) ?? 0 });
  }
  return out;
}

function Section({ title, children, id }: { title: string; children: React.ReactNode; id: string }) {
  return (
    <section id={id} style={{ marginTop: 28 }}>
      <h2>{title}</h2>
      {children}
    </section>
  );
}

// Read-only operational dashboard. Every number comes from the database or
// live service state — nothing is sampled, invented, or triggered by viewing
// this page.
//
// Every statistics group loads independently: a rejection in one query (or in
// the translation diagnostics) degrades only its own section, is logged with
// context, and is surfaced in a banner — it can never blank the whole
// dashboard.
export async function Overview({ range }: { range: number }) {
  const tr = dictFor(await displayLang());
  const days = RANGES.includes(range as (typeof RANGES)[number]) ? range : 30;
  const since = new Date(Date.now() - days * 86400000);
  const prevSince = new Date(since.getTime() - days * 86400000);

  const failedSections = new Set<string>();
  const settled = async <T,>(section: string, promise: Promise<T>, fallback: T): Promise<T> => {
    try {
      return await promise;
    } catch (e) {
      console.warn(`[admin/overview] statistics for "${section}" failed:`, e instanceof Error ? e.message : e);
      failedSections.add(section);
      return fallback;
    }
  };

  // ---- catalog ------------------------------------------------------------
  const [products, listings, addedNow, addedPrev, updatedNow, updatedPrev, removedNow, growthRows] = await Promise.all([
    settled("catalog", prisma.product.count(), 0),
    settled("catalog", prisma.listing.count(), 0),
    settled("catalog", prisma.product.count({ where: { firstSeen: { gte: since } } }), 0),
    settled("catalog", prisma.product.count({ where: { firstSeen: { gte: prevSince, lt: since } } }), 0),
    settled("catalog", prisma.product.count({ where: { lastSeen: { gte: since } } }), 0),
    settled("catalog", prisma.product.count({ where: { lastSeen: { gte: prevSince, lt: since } } }), 0),
    settled("catalog", prisma.product.count({ where: { removed: true } }), 0),
    settled(
      "catalog",
      prisma.$queryRaw<{ d: string; n: bigint }[]>`
        SELECT date(firstSeen / 1000, 'unixepoch') AS d, CAST(COUNT(*) AS INTEGER) AS n
        FROM Product WHERE firstSeen >= ${since.getTime()} GROUP BY d ORDER BY d`,
      [],
    ),
  ]);
  const growth = growthByDay(growthRows);

  // ---- crawling -----------------------------------------------------------
  const [crawlRuns, crawlAgg, lastGoodCrawl] = await Promise.all([
    settled("crawling", prisma.crawlRun.findMany({ where: { startedAt: { gte: since } }, orderBy: { startedAt: "desc" }, take: 10 }), []),
    settled(
      "crawling",
      prisma.crawlRun.aggregate({
        where: { startedAt: { gte: since } },
        _count: true,
        _sum: { newItems: true, priceChanges: true, errors: true },
      }),
      { _count: 0, _sum: { newItems: null, priceChanges: null, errors: null } },
    ),
    settled(
      "crawling",
      prisma.crawlRun.findFirst({ where: { finishedAt: { not: null }, errors: 0 }, orderBy: { finishedAt: "desc" }, select: { finishedAt: true } }),
      null,
    ),
  ]);

  // ---- translation --------------------------------------------------------
  const [trByStatus, trRecentPairs, pairMatrix, trLive] = await Promise.all([
    settled(
      "translation",
      prisma.translationEvent.groupBy({ by: ["status"], where: { at: { gte: since } }, _count: true, _sum: { chars: true, durationMs: true } }),
      [],
    ),
    settled(
      "translation",
      prisma.translationEvent.groupBy({
        by: ["sourceLang", "targetLang"],
        where: { at: { gte: since } },
        _count: true,
        orderBy: [{ _count: { sourceLang: "desc" } }],
        take: 8,
      }),
      [],
    ),
    settled("translation", pairHealthMatrix(), []),
    settled("translation", Promise.resolve(recentTranslationActivity()), null),
  ]);
  const trSummary = summarizeTranslationEvents(trByStatus);

  // ---- coverage / completeness / system -----------------------------------
  const [listingsByCountry, countries, manualsProducts, jobsRunning, jobsFailed, runs, users, trackings, leaflets, completeness] = await Promise.all([
    settled("coverage", prisma.listing.groupBy({ by: ["countryCode"], _count: true }), []),
    settled("coverage", prisma.country.findMany({ select: { code: true, lastCrawledAt: true, lastLeafletAt: true } }), []),
    settled("completeness", prisma.manual.groupBy({ by: ["erpNumber"], _count: true }), []),
    settled("jobs", prisma.jobRun.count({ where: { status: "running" } }), 0),
    settled("jobs", prisma.jobRun.count({ where: { status: "failed", startedAt: { gte: since } } }), 0),
    settled("jobs", recentJobRuns(8), []),
    settled("users", prisma.user.count(), 0),
    settled("users", prisma.tracking.count(), 0),
    settled("catalog", prisma.leaflet.count(), 0),
    settled(
      "completeness",
      Promise.all([
        prisma.product.count({ where: { description: { not: null } } }),
        prisma.product.count({ where: { specs: { not: null } } }),
        prisma.product.count({ where: { storedImages: { not: null } } }),
        prisma.product.count({ where: { brandId: { not: null } } }),
        prisma.product.count({ where: { categories: { some: {} } } }),
        prisma.product.count({ where: { ians: { not: null } } }),
      ]),
      [0, 0, 0, 0, 0, 0],
    ),
  ]);
  const [withDesc, withSpecs, withImages, withBrand, withCategory, withIans] = completeness;

  const listingsByCode = new Map(listingsByCountry.map((r) => [r.countryCode, r._count]));
  const stateByCode = new Map(countries.map((c) => [c.code, c]));

  // compact per-target pair availability (full per-pair detail: pair test in the Jobs tab)
  const targets = ["en", ...UI_LANGUAGES.map((l) => l.code).filter((c) => c !== "en")];
  const pairRows = targets.map((to) => {
    const rows = pairMatrix.filter((p) => p.to === to);
    return {
      to,
      direct: rows.filter((r) => r.route === "direct" && r.state === "ready").length,
      pivot: rows.filter((r) => r.route === "pivot" && r.state === "ready").length,
      notLoaded: rows.filter((r) => r.state === "not_loaded" || r.state === "loading").length,
      noRoute: rows.filter((r) => r.state === "no_route" || r.state === "unsupported").length,
      sources: rows.length,
    };
  });
  const recentPairKey = new Set(trRecentPairs.map((p) => `${p.sourceLang}>${p.targetLang}`));

  return (
    <>
      {failedSections.size > 0 ? (
        <div className="card" style={{ padding: "10px 14px", marginBottom: 12, borderColor: "#b58105" }}>
          <span style={{ color: "#b58105" }}>⚠</span>{" "}
          <span className="meta">{tr("admin.statsUnavailable", { sections: [...failedSections].join(", ") })}</span>
        </div>
      ) : null}

      <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", marginBottom: 12 }}>
        <span className="meta">{tr("admin.period")}:</span>
        {RANGES.map((r) => (
          <Link
            key={r}
            href={`/admin?tab=overview&range=${r}`}
            className="badge"
            style={r === days ? { background: "var(--accent)", color: "var(--on-accent, #fff)" } : undefined}
          >
            {tr("admin.lastDays", { days: r })}
          </Link>
        ))}
        <span className="meta">· {tr("admin.readonly")}</span>
      </div>

      <div className="grid" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(150px, 1fr))" }}>
        <Kpi label={tr("admin.kpi.products")} value={products} sub={`${removedNow} removed`} href="/admin?tab=products" />
        <Kpi label={tr("admin.kpi.listings")} value={listings} sub="product × country rows" />
        <Kpi label={tr("admin.kpi.newProducts")} value={addedNow} sub={tr("admin.prevPeriod", { n: addedPrev })} />
        <Kpi label={tr("admin.kpi.updatedProducts")} value={updatedNow} sub={tr("admin.prevPeriod", { n: updatedPrev })} />
        <Kpi label={tr("admin.kpi.crawlRuns")} value={crawlAgg._count} sub={`${crawlAgg._sum.errors ?? 0} page errors`} href="/admin?tab=jobs" />
        <Kpi
          label={tr("admin.kpi.trRequests")}
          value={trSummary.total}
          sub={`${trSummary.successful} ok · ${trSummary.failed} failed · ${trSummary.unsupported} unsupported`}
          warn={trSummary.failed > 0 && trSummary.successful === 0 && trSummary.total > 0}
          href="/admin?tab=system"
        />
        <Kpi label={tr("admin.kpi.cacheHits")} value={trSummary.counts.cache} sub={trSummary.cacheHitRatePct != null ? `hit rate ${trSummary.cacheHitRatePct}%` : undefined} />
        <Kpi label={tr("admin.kpi.failedJobs")} value={jobsFailed} sub={`${jobsRunning} running now`} warn={jobsFailed > 0} href="/admin?tab=jobs" />
        <Kpi label={tr("admin.users")} value={users} href="/admin?tab=users" />
        <Kpi label={tr("admin.kpi.trackings")} value={trackings} />
        <Kpi label={tr("admin.kpi.leaflets")} value={leaflets} href="/admin?tab=leaflets" />
      </div>

      <Section title={tr("admin.sectionGrowth")} id="growth">
        <div className="card" style={{ padding: 14 }}>
          <DailyBars data={dayBuckets(growth, since)} color="var(--accent, #2563eb)" label={`New products per day (last ${days} days, total ${growth.reduce((a, r) => a + r.n, 0)})`} />
        </div>
      </Section>

      <Section title={tr("admin.sectionCrawling")} id="crawling">
        <div className="card" style={{ padding: 14, marginBottom: 10 }}>
          <DailyBars
            data={dayBuckets(
              Object.entries(
                crawlRuns.reduce<Record<string, number>>((acc, r) => {
                  const d = new Date(r.startedAt).toISOString().slice(0, 10);
                  acc[d] = (acc[d] ?? 0) + 1;
                  return acc;
                }, {}),
              ).map(([d, n]) => ({ d, n })),
              since,
            )}
            color="#1a7f37"
            label={`Crawl runs per day (last ${days} days, from the 10 most recent)`}
          />
        </div>
        <div className="grid" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(200px, 1fr))" }}>
          <Kpi label="New items found" value={crawlAgg._sum.newItems ?? 0} sub={`in ${crawlAgg._count} runs`} />
          <Kpi label="Price changes" value={crawlAgg._sum.priceChanges ?? 0} sub={`in ${crawlAgg._count} runs`} />
          <Kpi label="Page errors" value={crawlAgg._sum.errors ?? 0} warn={(crawlAgg._sum.errors ?? 0) > 0} />
          <Kpi label="Last clean crawl" value={lastGoodCrawl?.finishedAt ? fmtDateTime(lastGoodCrawl.finishedAt) : "—"} />
        </div>
        {crawlRuns.length ? (
          <div style={{ display: "grid", gap: 6, marginTop: 10 }}>
            {crawlRuns.slice(0, 5).map((r) => (
              <div key={r.id} className="card" style={{ padding: "8px 12px", display: "flex", gap: 10, flexWrap: "wrap", alignItems: "baseline" }}>
                <span className="meta">{fmtDateTime(r.startedAt)}</span>
                <strong>{r.countries} countr{r.countries === 1 ? "y" : "ies"}</strong>
                <span className="meta">{r.source}</span>
                <span className="badge" style={{ color: r.errors ? "crimson" : "#1a7f37" }}>{r.errors ? `${r.errors} errors` : "ok"}</span>
                <span className="meta">+{r.newItems} new · {r.priceChanges} price changes</span>
                {r.notes ? <code className="meta" style={{ wordBreak: "break-all" }}>{r.notes.slice(0, 200)}</code> : null}
              </div>
            ))}
          </div>
        ) : (
          <p className="meta">No crawl runs recorded in this period.</p>
        )}
      </Section>

      <Section title={tr("admin.sectionTranslation")} id="translation">
        <div className="grid" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(180px, 1fr))" }}>
          <Kpi label="Requests (period)" value={trSummary.total} sub={`${trSummary.charsTranslated} chars translated`} />
          <Kpi label="Successful" value={trSummary.successful} sub={trSummary.avgSuccessfulMs != null ? `avg ${trSummary.avgSuccessfulMs}ms` : undefined} />
          <Kpi label="Cache hits" value={trSummary.counts.cache} sub={trSummary.cacheHitRatePct != null ? `${trSummary.cacheHitRatePct}% hit rate` : undefined} />
          <Kpi label="Failed / timeout" value={trSummary.failed} warn={trSummary.failed > 0} />
          <Kpi label="Unsupported pairs" value={trSummary.unsupported} warn={trSummary.unsupported > 0} />
          <Kpi
            label="Session stats (since restart)"
            value={trLive ? trLive.ok + trLive.cacheHits : "—"}
            sub={trLive ? `${trLive.cacheHits} cache · ${trLive.failures} failed · ${trLive.noRoute} no route` : "translation diagnostics unavailable"}
          />
        </div>
        {trRecentPairs.length ? (
          <>
            <h3 style={{ margin: "14px 0 6px" }}>Most used pairs</h3>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              {trRecentPairs.map((p) => (
                <span key={`${p.sourceLang}>${p.targetLang}`} className="badge">
                  {p.sourceLang} → {p.targetLang}: {p._count}
                </span>
              ))}
            </div>
          </>
        ) : (
          <p className="meta" style={{ marginTop: 8 }}>No translation requests in this period — visitors see original text until content is translated on demand.</p>
        )}
        {trLive?.lastError ? <p className="meta" style={{ color: "crimson", marginTop: 8 }}>Last service error: {trLive.lastError}</p> : null}
        <h3 style={{ margin: "18px 0 6px" }}>Pair availability (source storefronts → website languages)</h3>
        <p className="meta">
          “Direct”/“Pivot” count source languages whose route is ready for inference right now. “Not loaded” pairs are supported but their model is not resident yet — the sidecar loads it on first use, so they are not failures. Detail and real inference tests: Jobs tab → Translation pair test.
        </p>
        <div style={{ overflowX: "auto" }}>
          <table style={{ width: "100%", borderCollapse: "collapse", minWidth: 560 }}>
            <thead>
              <tr className="meta" style={{ textAlign: "left" }}>
                <th style={{ padding: 6 }}>Website language</th>
                <th style={{ padding: 6 }}>Direct ready</th>
                <th style={{ padding: 6 }}>Pivot ready</th>
                <th style={{ padding: 6 }}>Supported, not loaded</th>
                <th style={{ padding: 6 }}>No route / unsupported</th>
                <th style={{ padding: 6 }}>Recently used</th>
              </tr>
            </thead>
            <tbody>
              {pairRows.map((r) => (
                <tr key={r.to} style={{ borderTop: "1px solid var(--border, #ddd)" }}>
                  <td style={{ padding: 6 }}>{uiLanguageLabel(r.to)}</td>
                  <td style={{ padding: 6 }}>{r.direct}/{r.sources}</td>
                  <td style={{ padding: 6 }}>{r.pivot}</td>
                  <td style={{ padding: 6 }}>{r.notLoaded}</td>
                  <td style={{ padding: 6, color: r.noRoute ? "crimson" : undefined }}>{r.noRoute}</td>
                  <td style={{ padding: 6 }}>{[...recentPairKey].some((k) => k.endsWith(`>${r.to}`)) ? "yes" : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Section>

      <Section title={tr("admin.sectionCoverage")} id="coverage">
        <div style={{ overflowX: "auto" }}>
          <table style={{ width: "100%", borderCollapse: "collapse", minWidth: 420 }}>
            <thead>
              <tr className="meta" style={{ textAlign: "left" }}>
                <th style={{ padding: 6 }}>Country</th>
                <th style={{ padding: 6 }}>Listings</th>
                <th style={{ padding: 6 }}>Last crawl</th>
                <th style={{ padding: 6 }}>Last leaflets</th>
              </tr>
            </thead>
            <tbody>
              {COUNTRIES.filter((c) => c.enabled).map((c) => {
                const s = stateByCode.get(c.code);
                return (
                  <tr key={c.code} style={{ borderTop: "1px solid var(--border, #ddd)" }}>
                    <td style={{ padding: 6 }}>{countryFlag(c.code)} {c.name} <span className="badge">{c.code}</span></td>
                    <td style={{ padding: 6 }}>{listingsByCode.get(c.code) ?? 0}</td>
                    <td style={{ padding: 6 }}>{s?.lastCrawledAt ? fmtDate(s.lastCrawledAt) : "never"}</td>
                    <td style={{ padding: 6 }}>{s?.lastLeafletAt ? fmtDate(s.lastLeafletAt) : "never"}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Section>

      <Section title={tr("admin.sectionCompleteness")} id="completeness">
        <p className="meta" style={{ marginBottom: 8 }}>
          Original source-field coverage only — untranslated products are not a defect, text is translated on demand.
        </p>
        <div className="grid" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(170px, 1fr))" }}>
          <Kpi label="Description" value={`${pct(withDesc, products)}`} sub={`${withDesc}/${products}`} />
          <Kpi label="Specifications" value={`${pct(withSpecs, products)}`} sub={`${withSpecs}/${products}`} />
          <Kpi label="Images archived" value={`${pct(withImages, products)}`} sub={`${withImages}/${products}`} />
          <Kpi label="Brand linked" value={`${pct(withBrand, products)}`} sub={`${withBrand}/${products}`} />
          <Kpi label="Categorised" value={`${pct(withCategory, products)}`} sub={`${withCategory}/${products}`} />
          <Kpi label="IAN numbers" value={`${pct(withIans, products)}`} sub={`${withIans}/${products}`} />
          <Kpi label="With manuals" value={`${manualsProducts.length}`} sub={`distinct products`} />
        </div>
      </Section>

      <Section title={tr("admin.sectionHealth")} id="health">
        <HealthPanel
          labels={{
            db: tr("admin.health.db"),
            storage: tr("admin.health.storage"),
            translate: tr("admin.health.translate"),
            mail: tr("admin.health.mail"),
            jobs: tr("admin.health.jobs"),
            refresh: tr("admin.health.refresh"),
            checking: tr("admin.health.checking"),
          }}
        />
      </Section>

      <Section title={tr("admin.sectionJobs")} id="jobs">
        <JobRunsTable runs={runs} />
      </Section>
    </>
  );
}
