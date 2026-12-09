import Link from "next/link";
import { prisma } from "@/lib/db";
import { COUNTRIES } from "@/lib/lidl/catalog";
import { currentAdmin } from "@/lib/admin";
import { fetchLeafletsAction } from "@/app/actions";
import { countryFlag, fmtDate } from "@/lib/format";

export const dynamic = "force-dynamic";

export const metadata = { title: "Archive — BudgetLife.eu" };

export default async function ArchivePage() {
  const [grouped, admin] = await Promise.all([
    prisma.leaflet.groupBy({
      by: ["countryCode"],
      _count: { _all: true },
      _max: { validFrom: true },
    }),
    currentAdmin(),
  ]);
  const stats = new Map(grouped.map((g) => [g.countryCode, g]));
  const countries = COUNTRIES.filter((c) => c.enabled && stats.has(c.code)).sort((a, b) =>
    a.name.localeCompare(b.name),
  );

  return (
    <div>
      <div style={{ display: "flex", alignItems: "center", gap: 14, flexWrap: "wrap", margin: "24px 0 4px" }}>
        <h1 style={{ margin: 0 }}>Leaflet archive</h1>
        {admin ? (
          <form action={fetchLeafletsAction}>
            <button className="button ghost" type="submit">
              Fetch latest leaflets
            </button>
          </form>
        ) : null}
      </div>
      <p className="notice">
        Every week&apos;s national leaflet (&ldquo;folder / prospectus / folleto&rdquo;) for each country BudgetLife.eu
        covers is archived here: the cover, validity dates and a full PDF copy stored on this server, so old deals
        stay readable even after Lidl removes them from their site.
      </p>

      {countries.length === 0 ? (
        <div className="empty">No leaflets archived yet — please check back soon.</div>
      ) : null}

      <div className="grid">
        {countries.map((c) => {
          const g = stats.get(c.code)!;
          const latest = g._max.validFrom;
          return (
            <Link key={c.code} href={`/archive/${c.code}`} className="card country-card">
              <div className="title">
                {countryFlag(c.code)} {c.name} <span className="badge">{c.code}</span>
              </div>
              <div className="meta">
                {g._count._all} leaflet{g._count._all === 1 ? "" : "s"}
                {latest ? ` · latest ${fmtDate(latest)}` : ""}
              </div>
            </Link>
          );
        })}
      </div>
    </div>
  );
}
