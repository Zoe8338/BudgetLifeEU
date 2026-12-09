"use client";

import { useState } from "react";
import { convert, fmtEur, fmtLocal, type FxRates } from "@/lib/fx";
import { fmtDate } from "@/lib/format";

export type ChartPoint = { t: Date; price: number; fxRate?: number | null };
export type ChartSeries = { cc: string; currency: string; color: string; points: ChartPoint[] };

function ChartSvg({
  series,
  fx,
  mode,
  height = 220,
}: {
  series: ChartSeries[];
  fx: FxRates | null;
  mode: "eur" | "local";
  height?: number;
}) {
  const w = 720;
  const h = height;
  const padL = 52;
  const pad = 28;
  const toVal = (price: number, currency: string, fxRate?: number | null): number | null => {
    if (mode === "local") return price;
    // historical ECB rate stored on the snapshot, when the crawler captured one
    if (fxRate && fxRate > 0) return price / fxRate;
    if (!currency) return null;
    return fx ? convert(price, currency, "EUR", fx) : currency === "EUR" ? price : null;
  };
  const batches = series.map((s) => ({
    s,
    pts: s.points
      .map((p) => ({ t: p.t, v: toVal(p.price, s.currency, p.fxRate) }))
      .filter((p): p is { t: Date; v: number } => p.v != null),
  }));
  const usable = batches.filter((b) => b.pts.length >= 1);
  if (!usable.length) return null;
  const all = usable.flatMap((b) => b.pts.map((p) => p.v));
  const dataMin = Math.min(...all);
  const dataMax = Math.max(...all);
  // Never auto-scale a (near-)flat series to the full chart height: a tiny
  // wobble (e.g. same-day snapshots differing only by the FX rate) would
  // render as a full-scale spike and every axis label would round to the
  // same value. Pad the domain around the data instead.
  const padY = Math.max((dataMax - dataMin) * 0.15, Math.abs(dataMax) * 0.05, 0.01);
  const min = Math.max(0, dataMin - padY);
  const max = dataMax + padY;
  const span = max - min || 1;
  let t0 = Math.min(...usable.map((b) => b.pts[0].t.getTime()));
  let t1 = Math.max(...usable.map((b) => b.pts[b.pts.length - 1].t.getTime()));
  if (t1 - t0 < 6 * 86400000) {
    const mid = (t0 + t1) / 2;
    t0 = mid - 3 * 86400000;
    t1 = mid + 3 * 86400000;
  }
  const spanT = t1 - t0 || 1;
  const x = (t: number) => padL + ((t - t0) / spanT) * (w - padL - pad);
  const y = (p: number) => h - pad - ((p - min) / span) * (h - 2 * pad);
  const fmtY = (v: number) =>
    mode === "eur"
      ? fmtEur(v)
      : (() => {
          const c = series.find((s) => s.currency)?.currency;
          return c ? fmtLocal(v, c) || v.toFixed(2) : v.toFixed(2);
        })();

  const gridYs = [0, 0.25, 0.5, 0.75, 1].map((f) => min + f * span);

  return (
    <div style={{ marginBottom: 12 }}>
      <svg
        viewBox={`0 0 ${w} ${h}`}
        width="100%"
        style={{ background: "var(--surface)", borderRadius: 10, border: "1px solid var(--border)" }}
      >
        {gridYs.map((v, i) => (
          <g key={i}>
            <line x1={padL} x2={w - pad} y1={y(v)} y2={y(v)} stroke="var(--border)" strokeWidth="1" />
            <text x={padL - 6} y={y(v) + 3.5} fill="var(--muted)" fontSize="10" textAnchor="end">
              {fmtY(v)}
            </text>
          </g>
        ))}
        {usable.map(({ s, pts }) => (
          <g key={s.cc}>
            {pts.length >= 2 ? (
              <polyline
                points={pts.map((p) => `${x(p.t.getTime()).toFixed(1)},${y(p.v).toFixed(1)}`).join(" ")}
                fill="none"
                stroke={s.color}
                strokeWidth="2"
                strokeLinejoin="round"
              />
            ) : null}
            {pts.map((p, i) => (
              <circle key={i} cx={x(p.t.getTime())} cy={y(p.v)} r={2.6} fill={s.color} />
            ))}
          </g>
        ))}
        <text x={padL} y={12} fill="var(--muted)" fontSize="11">
          {fmtDate(t0)} → {fmtDate(t1)}
        </text>
      </svg>
      <div className="chart-legend">
        {usable.map(({ s }) => (
          <span key={s.cc} className="chart-key">
            <i style={{ background: s.color }} /> {s.cc}
            {s.currency !== "EUR" && mode === "eur" ? " (conv.)" : ""}
          </span>
        ))}
      </div>
    </div>
  );
}

export function PriceChart({
  series,
  fx,
  height = 220,
}: {
  series: ChartSeries[];
  fx: FxRates | null;
  height?: number;
}) {
  const [mode, setMode] = useState<"eur" | "local">("eur");
  const usable = series.filter((s) => s.points.length >= 1);
  if (!usable.length) {
    return <div className="empty">Not enough price history yet — prices are collected as BudgetLife.eu checks products regularly.</div>;
  }
  const currencies = [...new Set(usable.map((s) => s.currency))];
  const groups =
    mode === "eur" || currencies.length <= 1
      ? [usable]
      : currencies.map((c) => usable.filter((s) => s.currency === c));

  return (
    <div>
      <div className="chart-toggle">
        <button type="button" className={mode === "eur" ? "active" : ""} onClick={() => setMode("eur")}>
          EUR
        </button>
        <button type="button" className={mode === "local" ? "active" : ""} onClick={() => setMode("local")}>
          {currencies.length <= 1 ? currencies[0] || "Local" : "Local (per country)"}
        </button>
      </div>
      {groups.map((g, i) => (
        <ChartSvg key={i} series={g} fx={fx} mode={mode} height={height} />
      ))}
      {mode === "eur" ? (
        <p style={{ color: "var(--muted)", fontSize: 12, margin: "4px 0 0" }}>
          Lines are converted to EUR using the European Central Bank reference rate stored with each price check;
          older records without a stored rate fall back to today’s rate. Switch to “Local” to see each country in
          its own currency.
        </p>
      ) : null}
    </div>
  );
}
