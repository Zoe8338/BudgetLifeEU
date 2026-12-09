// Pure aggregation helpers for the admin translation + growth statistics.
// Kept free of React and Prisma so the numbers the Overview displays can be
// unit-tested directly, including the raw-SQL shape quirks (SQLite COUNT(*)
// arrives as BigInt through Prisma $queryRaw).

// Canonical TranslationEvent status vocabulary (see src/lib/translate.ts).
const EVENT_STATUSES = [
  "translated",
  "cache",
  "unchanged",
  "failed",
  "timeout",
  "unsupported",
  "no_route",
] as const;

export type EventStatusCounts = Record<(typeof EVENT_STATUSES)[number], number> & { total: number };

export type TranslationEventRow = { status: string; _count?: number | bigint; _sum?: { chars?: number | bigint | null; durationMs?: number | bigint | null } };

// Aggregates a translationEvent.groupBy({ by: ["status"] }) result.
// Only "translated" and "cache" are successful translations; "unchanged"
// means the source was already in the target language (no inference needed).
export function summarizeTranslationEvents(rows: TranslationEventRow[]) {
  const counts = { ...Object.fromEntries(EVENT_STATUSES.map((s) => [s, 0])), total: 0 } as EventStatusCounts;
  let chars = 0;
  let successDurationMs = 0;
  for (const row of rows) {
    const n = Number(row._count ?? 0);
    if (!(row.status in counts)) continue;
    counts[row.status as keyof EventStatusCounts] += n;
    counts.total += n;
    if (row.status === "translated" || row.status === "cache") {
      chars += Number(row._sum?.chars ?? 0);
      successDurationMs += Number(row._sum?.durationMs ?? 0);
    }
  }
  const successful = counts.translated + counts.cache;
  const failed = counts.failed + counts.timeout;
  const unsupported = counts.unsupported + counts.no_route;
  return {
    counts,
    total: counts.total,
    successful,
    failed,
    unsupported,
    unchanged: counts.unchanged,
    // characters that actually went through the engine (fresh + cached hits)
    charsTranslated: chars,
    // mean duration of successful work (fresh + cached) across the period
    avgSuccessfulMs: successful > 0 ? Math.round(successDurationMs / successful) : null,
    cacheHitRatePct: counts.total > 0 ? Math.round((counts.cache / counts.total) * 100) : null,
  };
}

export type GrowthRow = { d: string; n: number | bigint };

// Normalises the raw growth query result: COUNT(*) arrives as BigInt and must
// never reach Math.max or arithmetic that only accepts number.
export function growthByDay(rows: GrowthRow[]): { d: string; n: number }[] {
  return rows
    .map((r) => ({ d: String(r.d), n: Number(r.n) }))
    .filter((r) => Number.isFinite(r.n) && /^\d{4}-\d{2}-\d{2}$/.test(r.d))
    .sort((a, b) => (a.d < b.d ? -1 : a.d > b.d ? 1 : 0));
}
