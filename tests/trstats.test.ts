import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { PrismaClient } from "@prisma/client";
import { summarizeTranslationEvents, growthByDay, type TranslationEventRow } from "../src/lib/trstats.ts";

// Admin-statistics helpers: the Overview must count successful translations
// with the CANONICAL event vocabulary ("translated"/"cache" — the old
// evCount("ok") always read 0) and must survive SQLite's BigInt COUNT(*)
// without crashing (Math.max over BigInt throws).

describe("summarizeTranslationEvents", () => {
  it("counts translated + cache as successful and never invents an 'ok' status", () => {
    const rows: TranslationEventRow[] = [
      { status: "translated", _count: 12n, _sum: { chars: 480n, durationMs: 2400n } },
      { status: "cache", _count: 8n, _sum: { chars: 320n, durationMs: 160n } },
      { status: "unchanged", _count: 3n },
      { status: "failed", _count: 2n },
      { status: "timeout", _count: 1n },
      { status: "unsupported", _count: 4n },
      { status: "no_route", _count: 1n },
    ];
    const s = summarizeTranslationEvents(rows);
    assert.equal(s.successful, 20);
    assert.equal(s.counts.translated, 12);
    assert.equal(s.counts.cache, 8);
    assert.equal(s.failed, 3);
    assert.equal(s.unsupported, 5);
    assert.equal(s.unchanged, 3);
    assert.equal(s.total, 31);
    assert.equal(s.charsTranslated, 800);
    assert.equal(s.avgSuccessfulMs, Math.round((2400 + 160) / 20));
    assert.equal(s.cacheHitRatePct, Math.round((8 / 31) * 100));
  });

  it("failed/timeout/unsupported work is excluded from chars and duration", () => {
    const rows: TranslationEventRow[] = [
      { status: "failed", _count: 5n, _sum: { chars: 999n, durationMs: 999n } },
      { status: "timeout", _count: 2n, _sum: { chars: 999n, durationMs: 999n } },
    ];
    const s = summarizeTranslationEvents(rows);
    assert.equal(s.successful, 0);
    assert.equal(s.failed, 7);
    assert.equal(s.charsTranslated, 0);
    assert.equal(s.avgSuccessfulMs, null);
  });

  it("empty period yields nulls instead of NaN/misleading 0%", () => {
    const s = summarizeTranslationEvents([]);
    assert.equal(s.total, 0);
    assert.equal(s.successful, 0);
    assert.equal(s.cacheHitRatePct, null);
    assert.equal(s.avgSuccessfulMs, null);
  });

  it("tolerates number rows and unknown statuses without crashing", () => {
    const s = summarizeTranslationEvents([
      { status: "translated", _count: 1, _sum: { chars: 10, durationMs: 5 } },
      { status: "mystery_status", _count: 7 },
    ]);
    assert.equal(s.successful, 1);
    assert.equal(s.total, 1);
  });
});

describe("growthByDay", () => {
  it("normalises BigInt counts to numbers and sorts chronologically", () => {
    const out = growthByDay([
      { d: "2026-12-03", n: 2n },
      { d: "2026-12-01", n: 5n },
      { d: "2026-12-02", n: 0n },
    ]);
    assert.deepEqual(out, [
      { d: "2026-12-01", n: 5 },
      { d: "2026-12-02", n: 0 },
      { d: "2026-12-03", n: 2 },
    ]);
  });

  it("drops malformed dates instead of charting them", () => {
    const out = growthByDay([
      { d: "not-a-date", n: 3 },
      { d: "2026-1-2", n: 1 },
      { d: "2026-12-01", n: 4n },
    ]);
    assert.deepEqual(out, [{ d: "2026-12-01", n: 4 }]);
  });
});

// Real-database check: Product.firstSeen is stored by Prisma/SQLite as an
// epoch-milliseconds INTEGER, so the Overview query's
// date(firstSeen / 1000, 'unixepoch') grouping is correct — verified here
// against the actual schema rather than assumed.
describe("growth SQL against the real SQLite schema", () => {
  const prisma = new PrismaClient();

  before(async () => {
    await prisma.product.deleteMany({ where: { erpNumber: { startsWith: "TRSTAT-" } } });
    const base = new Date("2026-11-28T10:00:00.000Z");
    for (let i = 0; i < 3; i++) {
      const firstSeen = new Date(base.getTime() + i * 24 * 60 * 60 * 1000);
      await prisma.product.create({
        data: {
          erpNumber: `TRSTAT-${i}`,
          title: `Growth probe ${i}`,
          titleLanguage: "en",
          firstSeen,
        },
      });
    }
  });

  after(async () => {
    await prisma.product.deleteMany({ where: { erpNumber: { startsWith: "TRSTAT-" } } });
    await prisma.$disconnect();
  });

  it("date(firstSeen / 1000, 'unixepoch') groups products by their actual first-seen date", async () => {
    const since = new Date("2026-11-01T00:00:00.000Z");
    const rows = await prisma.$queryRaw<{ d: string; n: bigint }[]>`
      SELECT date(firstSeen / 1000, 'unixepoch') AS d, CAST(COUNT(*) AS INTEGER) AS n
      FROM Product WHERE firstSeen >= ${since.getTime()} AND erpNumber LIKE 'TRSTAT-%'
      GROUP BY d ORDER BY d`;
    const growth = growthByDay(rows);
    assert.deepEqual(growth, [
      { d: "2026-11-28", n: 1 },
      { d: "2026-11-29", n: 1 },
      { d: "2026-11-30", n: 1 },
    ]);
  });

  it("the prisma-level create/read round-trip keeps firstSeen as an epoch-ms DateTime", async () => {
    const p = await prisma.product.findUniqueOrThrow({ where: { erpNumber: "TRSTAT-0" } });
    assert.equal(p.firstSeen.getTime(), new Date("2026-11-28T10:00:00.000Z").getTime());
  });
});
