import { fmtDateTime } from "@/lib/format";
import type { CrawlState, CrawlEvent } from "@/lib/lidl/crawler";

// Live product-level crawl progress for the admin Jobs tab. Renders the
// structured CrawlState JSON the crawler reports while it runs (persisted in
// JobRun.crawlState, so refreshing the page cannot lose it): current
// operation, discovery/ingestion/archive counters and a chronological recent
// activity feed.
function isCrawlState(v: unknown): v is CrawlState {
  if (!v || typeof v !== "object") return false;
  const s = v as CrawlState;
  return !!s.current && !!s.discovery && !!s.ingestion && !!s.archive && Array.isArray(s.recent);
}

function Counter({ label, value }: { label: string; value: string | number }) {
  return (
    <div>
      <div style={{ fontSize: 15, fontWeight: 700, fontVariantNumeric: "tabular-nums" }}>{value}</div>
      <div className="meta">{label}</div>
    </div>
  );
}

const STATUS_COLOR: Record<string, string> = {
  created: "#1a7f37",
  updated: "#1a7f37",
  captured: "#1a7f37",
  reused: "#6b7280",
  ok: "#1a7f37",
  info: "#6b7280",
  pending: "#b58105",
  skipped: "#6b7280",
  "no-url": "#b58105",
  failed: "crimson",
  error: "crimson",
  "not-found": "#b58105",
};

function EventRow({ e }: { e: CrawlEvent }) {
  const time = e.at ? new Date(e.at).toLocaleTimeString() : "";
  return (
    <tr>
      <td style={{ whiteSpace: "nowrap", fontVariantNumeric: "tabular-nums" }}>{time}</td>
      <td>{e.cc || "—"}</td>
      <td>{e.erp ? <code>ERP {e.erp}</code> : <span className="meta">—</span>}</td>
      <td>{e.op}</td>
      <td style={{ color: STATUS_COLOR[e.status] ?? undefined, fontWeight: e.status === "failed" || e.status === "error" ? 700 : undefined }}>
        {e.status}
      </td>
      <td className="meta" style={{ maxWidth: 420, overflowWrap: "anywhere" }}>{e.detail ?? ""}</td>
    </tr>
  );
}

export function CrawlLivePanel({ job, crawlState }: { job: { name: string; startedAt: Date }; crawlState: string | null }) {
  let state: CrawlState | null = null;
  try {
    const parsed: unknown = crawlState ? JSON.parse(crawlState) : null;
    if (isCrawlState(parsed)) state = parsed;
  } catch {
    state = null;
  }

  return (
    <div className="card" style={{ padding: "12px 16px", marginBottom: 16 }}>
      <div style={{ display: "flex", gap: 12, alignItems: "baseline", flexWrap: "wrap" }}>
        <strong>{job.name}</strong>
        <span className="badge">running</span>
        <span className="meta">started {fmtDateTime(job.startedAt)}</span>
        {state ? <span className="meta">elapsed {Math.round(state.elapsedMs / 1000)}s</span> : null}
      </div>

      {!state ? (
        <p className="meta" style={{ marginTop: 8 }}>
          Waiting for the first progress report…
        </p>
      ) : (
        <>
          <p style={{ margin: "10px 0 4px", fontWeight: 600, fontSize: 14 }}>{state.current.operation}</p>
          {state.current.erp ? (
            <p className="meta" style={{ margin: 0 }}>
              current: <code>ERP {state.current.erp}</code>
              {state.current.title ? ` — ${state.current.title.slice(0, 90)}` : ""}
              {state.current.url ? (
                <>
                  {" · "}
                  <span style={{ overflowWrap: "anywhere" }}>{state.current.url}</span>
                </>
              ) : null}
              {state.current.archiveStatus ? ` · archive: ${state.current.archiveStatus}` : ""}
            </p>
          ) : null}

          {state.truncated.length ? (
            <p className="meta" style={{ margin: "8px 0 0", color: "#b58105" }}>
              ⚠ {state.truncated.length} quer{state.truncated.length === 1 ? "y" : "ies"} truncated — the crawl did NOT reach every result:{" "}
              {state.truncated.map((t) => `${t.cc}/${t.brand} "${t.query}" ${t.fetched}/${t.numFound}`).join("; ")} (raise CRAWL_MAX_PER_BRAND)
            </p>
          ) : null}

          <div style={{ display: "grid", gap: 16, gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", margin: "12px 0" }}>
            <div className="card" style={{ padding: 10 }}>
              <div className="meta" style={{ fontWeight: 700 }}>Discovery</div>
              <div style={{ display: "flex", gap: 18, flexWrap: "wrap", marginTop: 6 }}>
                <Counter label="countries done" value={`${state.discovery.countriesDone}/${state.discovery.countriesTotal}`} />
                <Counter label="brands done (cc)" value={state.discovery.brandsDone} />
                <Counter label="search pages" value={state.discovery.pagesFetched} />
                <Counter label="products fetched" value={state.discovery.productsFetched} />
              </div>
            </div>
            <div className="card" style={{ padding: 10 }}>
              <div className="meta" style={{ fontWeight: 700 }}>Product ingestion</div>
              <div style={{ display: "flex", gap: 18, flexWrap: "wrap", marginTop: 6 }}>
                <Counter label="processed" value={state.ingestion.processed} />
                <Counter label="new products" value={state.ingestion.created} />
                <Counter label="updated products" value={state.ingestion.updated} />
                <Counter label="new listings" value={state.ingestion.newListings} />
                <Counter label="updated listings" value={state.ingestion.updatedListings} />
                <Counter label="price changes" value={state.ingestion.priceChanges} />
                <Counter label="skipped" value={state.ingestion.skipped} />
                <Counter label="failures" value={state.ingestion.failures} />
              </div>
            </div>
            <div className="card" style={{ padding: 10 }}>
              <div className="meta" style={{ fontWeight: 700 }}>Archiving</div>
              <div style={{ display: "flex", gap: 18, flexWrap: "wrap", marginTop: 6 }}>
                <Counter label="attempts" value={state.archive.attempts} />
                <Counter label="captured" value={state.archive.captured} />
                <Counter label="reused" value={state.archive.reused} />
                <Counter label="failed" value={state.archive.failed} />
                <Counter label="not found" value={state.archive.notFound} />
                <Counter label="pending (budget)" value={state.archive.pending} />
                <Counter label="no url" value={state.archive.noUrl} />
                <Counter label="budget left" value={state.archive.budgetLeft} />
              </div>
            </div>
          </div>

          <div className="meta" style={{ fontWeight: 700, marginBottom: 4 }}>Recent activity (newest first)</div>
          <div style={{ maxHeight: 320, overflow: "auto" }}>
            <table style={{ width: "100%", fontSize: 13, borderCollapse: "collapse" }}>
              <thead>
                <tr className="meta" style={{ textAlign: "left" }}>
                  <th>Time</th>
                  <th>CC</th>
                  <th>Product</th>
                  <th>Operation</th>
                  <th>Status</th>
                  <th>Detail</th>
                </tr>
              </thead>
              <tbody>
                {state.recent.map((e, i) => (
                  <EventRow key={`${e.at}-${i}`} e={e} />
                ))}
              </tbody>
            </table>
          </div>
          <p className="meta" style={{ marginTop: 6 }}>
            Pending archive URLs stay registered and are captured by the next archive-only job (Archives tab → Start archive crawl).
          </p>
        </>
      )}
    </div>
  );
}
