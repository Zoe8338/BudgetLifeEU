import { fmtDateTime } from "@/lib/format";
import { adminCancelJob } from "./actions";
import { type recentJobRuns } from "@/lib/jobs";
import { AutoRefresh } from "@/components/AutoRefresh";

const badgeColor = (r: Awaited<ReturnType<typeof recentJobRuns>>[number]) =>
  r.status === "failed" ? "crimson" : r.status === "succeeded" ? "#1a7f37" : r.status === "cancelled" ? "#6b7280" : r.status === "cancelling" ? "#b58105" : undefined;

export function JobRunsTable({ runs }: { runs: Awaited<ReturnType<typeof recentJobRuns>> }) {
  if (!runs.length) return <div className="meta">No jobs have run yet.</div>;
  const anyRunning = runs.some((r) => r.status === "running" || r.status === "cancelling");
  return (
    <div style={{ display: "grid", gap: 8 }}>
      {anyRunning ? <AutoRefresh seconds={5} /> : null}
      {runs.map((r) => (
        <div key={r.id} className="card" style={{ padding: "10px 14px", display: "flex", gap: 12, alignItems: "baseline", flexWrap: "wrap" }}>
          <strong>{r.name}</strong>
          <span className="badge" style={{ color: badgeColor(r) }}>
            {r.stale ? "stale" : r.status}
          </span>
          <span className="meta">by {r.requestedBy ?? "—"}</span>
          <span className="meta">started {fmtDateTime(r.startedAt)}</span>
          {r.finishedAt ? <span className="meta">finished {fmtDateTime(r.finishedAt)}</span> : <span className="meta">running…</span>}
          {r.status === "running" || r.status === "cancelling" ? (
            <form action={adminCancelJob}>
              <input type="hidden" name="runId" value={r.id} />
              <button className="button danger" type="submit" style={{ padding: "4px 12px", fontSize: 12 }}>
                {r.status === "cancelling" ? "Cancelling…" : "Cancel"}
              </button>
            </form>
          ) : null}
          {r.status === "running" || r.status === "cancelling" ? (
            <code className="job-live" aria-label="Live job progress">
              {(r.progress || "starting up — first progress lines appear here as the job works").split("\n").slice(-5).join("\n")}
            </code>
          ) : null}
          {r.detail || r.error ? (
            <code className="meta" style={{ flex: "1 1 100%", wordBreak: "break-all", whiteSpace: "pre-wrap" }}>
              {(r.detail || r.error)?.slice(0, 400)}
            </code>
          ) : null}
        </div>
      ))}
    </div>
  );
}
