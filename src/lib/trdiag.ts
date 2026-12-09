// Translation pair diagnostics for the admin panel: real inference tests per
// language pair, availability from the sidecar's registry-backed pair list,
// and route resolution. Replaces the old catalogue-wide "translate everything"
// workflow with cheap, targeted checks — no product records are modified.
import { prisma } from "./db";
import { serviceLanguages, translateOne, translationStats, lastServiceError } from "./translate";
import { translationRoute, UI_LANGUAGES, localeToLang } from "./langs";
import { COUNTRIES } from "./lidl/catalog";

// Fixed, safe test phrase — never user or product text.
const TEST_PHRASE = "Batteries are not included.";
const TEST_CACHE_PROBE = "BudgetLife.eu pair probe 7f3a";

// Pair lifecycle states (lazy model loading aware — an unloaded model is NOT
// unsupported):
//   ready        — model resident, worker live, usable right now
//   loading      — model downloaded and registered, worker still starting
//   not_loaded   — route exists, model not resident yet; the sidecar lazy-loads
//                  it on first use, so later requests may still succeed
//   unsupported  — the service permanently refused this pair (no registry
//                  model, resident pair limit, failed download)
//   no_route     — no direct model and no valid English pivot exists
export type PairState = "ready" | "loading" | "not_loaded" | "unsupported" | "no_route";

export type PairHealth = {
  from: string;
  to: string;
  route: "direct" | "pivot" | "none";
  directModel: boolean;
  pivotLegs: boolean;
  ready: boolean;
  // model downloaded + registered on the sidecar (worker may still be starting)
  loaded: boolean;
  state: PairState;
  modelVersion: string | null;
  lastTest: {
    at: string;
    ok: boolean;
    route: "direct" | "pivot" | null;
    status: string;
    durationMs: number;
    result: string | null;
  } | null;
};

type TestCache = Map<string, PairHealth["lastTest"]>;
const g = globalThis as unknown as { __budgetlifePairTests?: TestCache; __budgetlifePairTestsCleared?: number };
const tests = (g.__budgetlifePairTests ??= new Map());
const TEST_TTL_MS = 10 * 60 * 1000;

function usable(key: string): PairHealth["lastTest"] | null {
  const t = tests.get(key);
  return t && Date.now() - new Date(t.at).getTime() < TEST_TTL_MS ? t : null;
}

// Run a REAL inference test for one pair (following its actual route,
// including an English pivot when that is the only path). Diagnostics only —
// no product/listing data is read or written.
export async function testTranslationPair(from: string, to: string): Promise<PairHealth["lastTest"]> {
  const key = `${from}>${to}`;
  const cached = usable(key);
  if (cached) return cached;
  const startedAt = Date.now();
  // force a fresh inference for the probe phrase so the test exercises the
  // engine, not the cache
  await prisma.translationCache
    .deleteMany({ where: { sourceHash: { not: "" }, sourceLang: from, targetLang: to, result: TEST_CACHE_PROBE } })
    .catch(() => null);
  const outcome = await translateOne(TEST_PHRASE, from, to, { deadlineMs: 60_000 });
  const record = {
    at: new Date().toISOString(),
    ok: Boolean(outcome.result) && (outcome.status === "ok" || outcome.status === "cache" || outcome.status === "unchanged"),
    route: outcome.route ?? null,
    status: outcome.status,
    durationMs: Date.now() - startedAt,
    result: outcome.result,
  };
  tests.set(key, record);
  if (tests.size > 100) tests.delete(tests.keys().next().value as string);
  return record;
}

// Availability + health of the configured storefront→UI-language pairs.
// "Ready" reflects a resident worker on the sidecar, "working" (lastTest.ok)
// reflects a real inference test — never just a worker process existing.
// Pairs absent from the sidecar's resident list are "not_loaded" (lazy-load
// candidates), not unsupported; only the service's permanent-failure list or
// a missing route makes a pair unsupported.
export async function pairHealthMatrix(): Promise<PairHealth[]> {
  const langs = await serviceLanguages();
  const permanentlyUnavailable = new Set((langs?.unavailable ?? []).map((u) => u.pair));
  const sourceLangs = [...new Set(COUNTRIES.filter((c) => c.enabled).map((c) => localeToLang(c.locale)))].sort();
  const targets = ["en", ...UI_LANGUAGES.map((l) => l.code).filter((c) => c !== "en")];
  const out: PairHealth[] = [];
  for (const to of targets) {
    for (const from of sourceLangs) {
      const route = translationRoute(from, to);
      const resident = (f: string, t: string) => langs?.pairs.find((p) => p.from === f && p.to === t);
      const direct = route.type === "direct" && from !== to ? resident(from, to) : undefined;
      const leg1 = route.type === "pivot" ? resident(from, "en") : undefined;
      const leg2 = route.type === "pivot" ? resident("en", to) : undefined;
      const directModel = Boolean(direct);
      const pivotLegs = Boolean(leg1 && leg2);
      const loaded = route.type === "direct" && from !== to ? directModel : route.type === "pivot" ? pivotLegs : from === to;
      const ready =
        route.type === "direct" && from !== to
          ? Boolean(direct?.ready)
          : route.type === "pivot"
            ? Boolean(leg1?.ready && leg2?.ready)
            : from === to;
      const blocked =
        route.type === "direct" && from !== to
          ? permanentlyUnavailable.has(`${from}-${to}`)
          : route.type === "pivot"
            ? permanentlyUnavailable.has(`${from}-en`) || permanentlyUnavailable.has(`en-${to}`)
            : false;
      const state: PairState =
        route.type === "none"
          ? "no_route"
          : blocked
            ? "unsupported"
            : ready
              ? "ready"
              : loaded
                ? "loading"
                : "not_loaded";
      const key = `${from}>${to}`;
      out.push({
        from,
        to,
        route: route.type,
        directModel: route.type === "direct" && from !== to ? directModel : from === to,
        pivotLegs,
        ready,
        loaded,
        state,
        modelVersion: langs?.pairs.find((p) => p.from === from && p.to === to)?.modelVersion ?? null,
        lastTest: usable(key),
      });
    }
  }
  return out;
}

export function recentTranslationActivity() {
  const s = translationStats();
  return {
    ...s,
    lastError: lastServiceError(),
  };
}
