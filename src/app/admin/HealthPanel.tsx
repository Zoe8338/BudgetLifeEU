"use client";

import { useCallback, useEffect, useState } from "react";
import type { HealthCheck, HealthState } from "@/lib/health";

const COLORS: Record<HealthState, string> = {
  ok: "#1a7f37",
  warn: "#b58105",
  fail: "crimson",
  unknown: "#6b7280",
};

// Labels come from the server (UI dictionaries — the admin panel follows the
// website language); defaults keep the component usable standalone.
export type HealthLabels = { db: string; storage: string; translate: string; mail: string; jobs: string; refresh: string; checking: string };

const EN_LABELS: HealthLabels = {
  db: "Database",
  storage: "Storage",
  translate: "Translation service (Bergamot)",
  mail: "Email delivery",
  jobs: "Background jobs",
  refresh: "Refresh",
  checking: "checking…",
};

// Boxes shown while the checks run — mirrors the keys systemHealth() returns.
function pendingBoxes(l: HealthLabels) {
  return [
    { key: "db", label: l.db },
    { key: "storage", label: l.storage },
    { key: "translate", label: l.translate },
    { key: "mail", label: l.mail },
    { key: "jobs", label: l.jobs },
  ];
}

export default function HealthPanel({ labels }: { labels?: Partial<HealthLabels> }) {
  const l = { ...EN_LABELS, ...labels };
  const [checks, setChecks] = useState<HealthCheck[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(true);

  const load = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await fetch("/api/admin/health", { cache: "no-store" });
      if (!r.ok) throw new Error(r.status === 404 ? "not authorised" : `HTTP ${r.status}`);
      const data = (await r.json()) as { checks?: HealthCheck[] };
      if (!data.checks) throw new Error("unexpected response");
      setChecks(data.checks);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  return (
    <div>
      <div style={{ display: "flex", justifyContent: "flex-end", marginBottom: 8 }}>
        <button className="button ghost" type="button" onClick={load} disabled={busy} style={{ padding: "4px 12px", fontSize: 12 }}>
          {busy ? l.checking : l.refresh}
        </button>
      </div>
      <div className="grid" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(240px, 1fr))" }}>
        {error
          ? pendingBoxes(l).map((p) => (
              <div key={p.key} className="card" style={{ padding: 14 }}>
                <div className="title">
                  <span style={{ color: COLORS.fail }}>●</span> {p.label}
                </div>
                <div className="meta">error</div>
                <div className="meta">
                  could not run checks ({error}) —{" "}
                  <button type="button" onClick={load} style={{ color: "var(--accent)", background: "none", border: "none", padding: 0, font: "inherit", cursor: "pointer", textDecoration: "underline" }}>
                    retry
                  </button>
                </div>
              </div>
            ))
          : (checks ?? pendingBoxes(l).map((p) => ({ key: p.key, label: p.label, state: "unknown" as HealthState, detail: l.checking }))).map((c) => {
              const pending = !checks;
              return (
                <div key={c.key} className="card" style={{ padding: 14 }}>
                  <div className="title">
                    {pending ? (
                      <span className="health-spinner" aria-label={l.checking} />
                    ) : (
                      <span style={{ color: COLORS[c.state] }}>●</span>
                    )}{" "}
                    {c.label}
                  </div>
                  <div className="meta" style={{ textTransform: "capitalize" }}>
                    {pending ? l.checking : c.state}
                  </div>
                  <div className="meta">{c.detail}</div>
                </div>
              );
            })}
      </div>
    </div>
  );
}
