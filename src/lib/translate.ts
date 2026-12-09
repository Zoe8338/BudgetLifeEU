// Translation via the bundled, fully self-hosted Bergamot sidecar (Mozilla
// Firefox Translations engine — docker-compose "bergamot" service): no
// external requests, no API keys, no rate limits. Models come from Mozilla's
// official model registry, are checksum-verified and persist in a Docker
// volume.
//
// The documented /v1/translate contract takes exactly ONE text per request
// ({ from, to, text } -> { result }); multi-text workloads are fanned out
// here with bounded concurrency. "auto" source detection is never used —
// every call passes an explicit source AND target language.
//
// Language pairs are directional and resolved at request time via
// translationRoute(): a direct registry pair when one exists, otherwise a
// controlled pivot through English (only when BOTH legs exist). Where no
// route exists the caller gets the original text back — original Lidl content
// is always kept and never replaced.
//
// Successful translations are cached persistently (TranslationCache table)
// under an identity covering engine + model version + language pair + source
// text hash; pivot legs are cached per leg, so the intermediate English text
// and both model versions stay in provenance. Failures are never cached —
// originals are kept and retried by later requests.
import { prisma } from "./db.ts";
import { cacheKey, sourceHash, TARGET_LANG, translationRoute } from "./langs.ts";

const SERVICE_URL = process.env.TRANSLATION_SERVICE_URL?.trim().replace(/\/$/, "") || "";
const ENGINE = "bergamot";
const ENGINE_VERSION = "0.6.0";
// Legacy default target — existing bulk/backfill callers and emails keep
// translating to English. Visitor-facing on-demand translation passes its own
// target language explicitly.
const TARGET = TARGET_LANG;
// parallel in-flight requests to the sidecar (each maps to one CPU-bound
// inference inside one resident worker per language pair)
const MAX_CONCURRENCY = Math.max(1, Number(process.env.TRANSLATION_MAX_CONCURRENCY || 4));
const TIMEOUT_MS = Math.max(2000, Number(process.env.TRANSLATION_TIMEOUT_MS || 30000));
const RETRY_DELAYS_MS = (process.env.TRANSLATION_RETRY_DELAYS_MS || "2000,8000,30000")
  .split(",")
  .map((s) => Number(s.trim()))
  .filter((n) => Number.isFinite(n) && n >= 0)
  .slice(0, 5);
const MAX_TEXT = 5000;
// Page renders must never wait minutes for a model download/load. Render-path
// translations get a short overall budget and fall back to the original text
// when it expires (nothing is cached, the next request retries).
const RENDER_DEADLINE_MS = Math.max(
  500,
  Number(process.env.TRANSLATION_RENDER_DEADLINE_MS || 3000),
);

const sleep = (ms: number) => new Promise((res) => setTimeout(res, ms));

// ---- status + error surfacing ----------------------------------------------

export type TranslateStatus =
  | "ok"
  | "cache"
  | "unchanged"
  | "empty"
  | "unsupported"
  | "no_route"
  | "failed"
  | "timeout"
  | "disabled";

export type TranslateOutcome = {
  result: string | null;
  status: TranslateStatus;
  from: string;
  to: string;
  // how the translation was produced: direct pair, en pivot, or null
  route?: "direct" | "pivot" | null;
  // pivot diagnostics: per-leg statuses in order (source→en, en→target)
  legs?: TranslateStatus[];
};

let lastError: string | null = null;
// sticky variant: never auto-cleared by a later success, so a batch report at
// the end of a run can still name the error that failed its earlier rows
let lastStickyError: string | null = null;
let lastErrorAt: number | null = null;
let lastSuccessAt: number | null = null;
let consecutiveTransientFails = 0;
let suspendedUntil = 0;

const g = globalThis as unknown as {
  __budgetlifeTrStats?: {
    ok: number;
    cacheHits: number;
    failures: number;
    unsupported: number;
    noRoute: number;
    timeouts: number;
    charsIn: number;
    // per-pair counters for the admin pair table: "from>to" -> counters
    pairs: Map<
      string,
      { ok: number; cache: number; failures: number; unsupported: number; lastSuccessAt: number | null; lastError: string | null }
    >;
    // bounded rolling log of recent requests (diagnostics feed)
    recent: { at: number; from: string; to: string; chars: number; status: TranslateStatus; ms: number }[];
  };
};
const stats = (g.__budgetlifeTrStats ??= {
  ok: 0,
  cacheHits: 0,
  failures: 0,
  unsupported: 0,
  noRoute: 0,
  timeouts: 0,
  charsIn: 0,
  pairs: new Map(),
  recent: [] as { at: number; from: string; to: string; chars: number; status: TranslateStatus; ms: number }[],
});
const RECENT_MAX = 200;

function pairStats(from: string, to: string) {
  const k = `${from}>${to}`;
  let p = stats.pairs.get(k);
  if (!p) {
    p = { ok: 0, cache: 0, failures: 0, unsupported: 0, lastSuccessAt: null, lastError: null };
    stats.pairs.set(k, p);
  }
  return p;
}

export function translationEnabled(): boolean {
  return process.env.AUTO_TRANSLATE === "1" && Boolean(SERVICE_URL);
}

export function serviceUrl(): string {
  return SERVICE_URL;
}

// last reason a service request failed — survives later successes so
// batch-job reports can name the error even when later rows hit the cache
export function lastServiceError(): string | null {
  return lastStickyError ?? lastError;
}

export function translationStats() {
  return {
    ok: stats.ok,
    cacheHits: stats.cacheHits,
    failures: stats.failures,
    unsupported: stats.unsupported,
    noRoute: stats.noRoute,
    timeouts: stats.timeouts,
    charsIn: stats.charsIn,
    pairStats: Object.fromEntries([...stats.pairs.entries()]),
    recent: stats.recent.slice(-RECENT_MAX).map((r) => ({ ...r })),
    lastSuccessAt: lastSuccessAt ? new Date(lastSuccessAt) : null,
    lastFailureAt: lastErrorAt ? new Date(lastErrorAt) : null,
    lastError,
    breakerSuspendedUntil: suspendedUntil ? new Date(suspendedUntil) : null,
  };
}

function noteFailure(message: string, from: string, to: string) {
  const msg = message.slice(0, 300);
  lastError = msg;
  lastStickyError = msg;
  lastErrorAt = Date.now();
  stats.failures++;
  const p = pairStats(from, to);
  p.failures++;
  p.lastError = msg;
}

function noteSuccess(from: string, to: string) {
  lastError = null;
  lastSuccessAt = Date.now();
  consecutiveTransientFails = 0;
  pairStats(from, to).ok++;
  pairStats(from, to).lastSuccessAt = Date.now();
}

function noteRequest(from: string, to: string, chars: number, status: TranslateStatus, ms: number) {
  stats.recent.push({ at: Date.now(), from, to, chars, status, ms });
  if (stats.recent.length > RECENT_MAX) stats.recent.splice(0, stats.recent.length - RECENT_MAX);
  if (status === "ok" || status === "cache") stats.charsIn += chars;
}

// ---- persisted activity log (admin dashboard metrics over time) -------------
// One small row per finished translation item. Canonical event vocabulary
// (mirrored in prisma/schema.prisma): "translated" = fresh successful
// inference, "cache" = cache hit, "unchanged" = source already in target
// language, "failed" / "timeout" = unsuccessful (never cached),
// "unsupported" / "no_route" = pair cannot be served. Only "translated" and
// "cache" count as successful translations.
// Fire-and-forget: a log failure must never break a translation or a page.
type EventStatus =
  | "translated"
  | "cache"
  | "unchanged"
  | "failed"
  | "timeout"
  | "unsupported"
  | "no_route";

function logEvent(from: string, to: string, status: EventStatus, chars: number, ms: number) {
  void prisma.translationEvent
    .create({
      data: { sourceLang: from, targetLang: to, status, chars, durationMs: Math.round(ms) },
    })
    .catch(() => null);
}

// ---- language metadata (/v1/languages) --------------------------------------

export type PairInfo = {
  from: string;
  to: string;
  architecture: string | null;
  releaseStatus: string | null;
  modelVersion: string;
  ready: boolean;
};

export type ServiceLanguages = {
  engine: string;
  engineVersion: string;
  target: string;
  phase: string | null;
  pairs: PairInfo[];
  // pairs whose lazy load permanently failed (no registry model, resident
  // limit reached, …) — these are genuinely unsupported right now, unlike
  // pairs that are simply not loaded yet
  unavailable?: { pair: string; reason: string; at: number }[];
};

type LangCache = { at: number; info: ServiceLanguages | null };
const gLang = globalThis as unknown as { __budgetlifeTrLangs?: LangCache };
const LANG_TTL_MS = 60_000;

async function serviceFetch(path: string, init: RequestInit | undefined, timeoutMs: number): Promise<Response> {
  return fetch(`${SERVICE_URL}${path}`, { ...init, signal: AbortSignal.timeout(timeoutMs) });
}

export async function serviceLanguages(force = false): Promise<ServiceLanguages | null> {
  if (!SERVICE_URL) return null;
  const cached = gLang.__budgetlifeTrLangs;
  if (!force && cached && Date.now() - cached.at < LANG_TTL_MS) return cached.info;
  try {
    const [langsRes, healthRes] = await Promise.all([
      serviceFetch("/v1/languages", undefined, 4000),
      serviceFetch("/health", undefined, 4000).catch(() => null),
    ]);
    if (!langsRes.ok) throw new Error(`HTTP ${langsRes.status} from /v1/languages`);
    const info = (await langsRes.json()) as ServiceLanguages;
    let phase: string | null = null;
    if (healthRes?.ok) {
      try {
        phase = ((await healthRes.json()) as { phase?: string }).phase ?? null;
      } catch {
        phase = null;
      }
    }
    const out = { ...info, phase };
    gLang.__budgetlifeTrLangs = { at: Date.now(), info: out };
    return out;
  } catch (e) {
    lastError = `translation service unreachable (${e instanceof Error ? e.message : e}) — is the budgetlife-translate container up?`;
    lastStickyError = lastError;
    gLang.__budgetlifeTrLangs = { at: Date.now(), info: null };
    return null;
  }
}

function modelVersionFor(langs: ServiceLanguages | null, from: string, to: string): string | null {
  const pair = langs?.pairs.find((p) => p.from === from && p.to === to);
  return pair?.modelVersion ?? null;
}

// ---- bounded concurrency ----------------------------------------------------

let inFlight = 0;
const waiters: (() => void)[] = [];
async function acquireSlot() {
  if (inFlight < MAX_CONCURRENCY) {
    inFlight++;
    return;
  }
  await new Promise<void>((resolve) => waiters.push(resolve));
  inFlight++;
}
function releaseSlot() {
  inFlight--;
  waiters.shift()?.();
}

// ---- single request with retries -------------------------------------------

type RawResult = { result: string | null; code: "ok" | "unsupported" | "failed" | "timeout" };

// one /v1/translate call, with retry/backoff for transient errors only.
// unsupported_pair (404) is a permanent answer for this pair and is returned
// as such — the caller keeps the original text and the pair shows up in
// diagnostics instead of being retried forever.
// a 503 model_loading (sidecar downloading/spawning a pair — startup or lazy
// load) gets its own patient window: booting a sidecar takes minutes, and the
// normal 2/8/30 s retry budget would give up long before the model is ready.
// `deadlineMs` short-circuits the retry budget for interactive callers: page
// renders fall back to the original text instead of waiting out the schedule.
const MODEL_LOADING_WAIT_MS = Math.max(
  60_000,
  Number(process.env.TRANSLATION_MODEL_LOADING_WAIT_MS || 5 * 60_000),
);
const MODEL_LOADING_POLL_MS = Math.max(
  50,
  Number(process.env.TRANSLATION_MODEL_LOADING_POLL_MS || 10_000),
);

async function requestOnce(text: string, from: string, to: string, deadlineMs?: number): Promise<RawResult> {
  const startedAt = Date.now();
  const expired = () => deadlineMs != null && Date.now() - startedAt >= deadlineMs;
  let lastCode: RawResult["code"] = "failed";
  let modelLoadingMs = 0;
  for (let attempt = 0; attempt <= RETRY_DELAYS_MS.length; attempt++) {
    if (expired() || Date.now() < suspendedUntil) {
      if (expired()) stats.timeouts++;
      return { result: null, code: expired() ? "timeout" : "failed" };
    }
    let r: Response;
    try {
      r = await serviceFetch(
        "/v1/translate",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ from, to, text }),
        },
        TIMEOUT_MS,
      );
    } catch (e) {
      lastCode = "failed";
      noteFailure(`translation service request failed (${e instanceof Error ? e.message : e})`, from, to);
      consecutiveTransientFails++;
      if (tripBreaker()) return { result: null, code: lastCode };
      if (expired()) return { result: null, code: "timeout" };
      if (attempt < RETRY_DELAYS_MS.length) {
        await sleep(RETRY_DELAYS_MS[attempt]);
        continue;
      }
      return { result: null, code: lastCode };
    }
    if (r.ok) {
      const j = (await r.json().catch(() => null)) as { result?: unknown } | null;
      const result = typeof j?.result === "string" ? j.result.trim() : null;
      if (result) {
        noteSuccess(from, to);
        return { result, code: "ok" };
      }
      noteFailure("translation service returned an unexpected response shape", from, to);
      return { result: null, code: "failed" };
    }
    if (r.status === 404) {
      const j = (await r.json().catch(() => null)) as { error?: { code?: string } } | null;
      if (j?.error?.code === "unsupported_pair") {
        stats.unsupported++;
        pairStats(from, to).unsupported++;
        return { result: null, code: "unsupported" };
      }
    }
    // 5xx/429 = transient (sidecar busy or still loading); other 4xx = permanent
    if (r.status >= 500 || r.status === 429) {
      const j = (await r.json().catch(() => null)) as { error?: { code?: string } } | null;
      // model_loading: the pair is supported but its model is being downloaded
      // and loaded (lazy load); model_not_ready: the model is resident but its
      // worker is still starting. Both get the patient window — an unloaded
      // model is NEVER treated as an unsupported pair.
      const modelWaiting = j?.error?.code === "model_loading" || j?.error?.code === "model_not_ready";
      lastCode = "failed";
      noteFailure(`HTTP ${r.status} from translation service${modelWaiting ? " (model loading — keeping retrying)" : ""}`, from, to);
      if (modelWaiting && modelLoadingMs < MODEL_LOADING_WAIT_MS) {
        if (expired()) return { result: null, code: "timeout" };
        // expected during sidecar boot / lazy loads — do not trip the breaker
        modelLoadingMs += MODEL_LOADING_POLL_MS;
        await sleep(MODEL_LOADING_POLL_MS);
        attempt--;
        continue;
      }
      if (!modelWaiting) {
        consecutiveTransientFails++;
        if (tripBreaker()) return { result: null, code: lastCode };
      }
      if (expired()) return { result: null, code: "timeout" };
      if (attempt < RETRY_DELAYS_MS.length) {
        await sleep(RETRY_DELAYS_MS[attempt]);
        continue;
      }
      return { result: null, code: lastCode };
    }
    noteFailure(`HTTP ${r.status} from translation service`, from, to);
    return { result: null, code: "failed" };
  }
  return { result: null, code: lastCode };
}

function tripBreaker(): boolean {
  const threshold = Math.max(1, Number(process.env.TRANSLATION_BREAKER_THRESHOLD || 8));
  if (consecutiveTransientFails >= threshold) {
    const suspendMs = Math.max(1000, Number(process.env.TRANSLATION_BREAKER_SUSPEND_MS || 10 * 60 * 1000));
    suspendedUntil = Date.now() + suspendMs;
    console.warn(
      "[translate] translation service unavailable — suspending requests for 10 min; originals are kept and retried by later requests.",
    );
    return true;
  }
  return false;
}

// ---- cache ------------------------------------------------------------------

async function cacheGet(key: string): Promise<string | null> {
  try {
    const hit = await prisma.translationCache.findUnique({ where: { key }, select: { result: true } });
    return hit?.result ?? null;
  } catch {
    return null;
  }
}

async function cachePut(
  key: string,
  modelVersion: string,
  from: string,
  to: string,
  text: string,
  result: string,
): Promise<void> {
  try {
    await prisma.translationCache
      .create({
        data: {
          key,
          engine: ENGINE,
          engineVersion: ENGINE_VERSION,
          modelVersion,
          sourceLang: from,
          targetLang: to,
          sourceHash: sourceHash(text),
          result,
        },
      })
      .catch(() => null);
  } catch {
    // cache write failure must not break translation
  }
}

// ---- single text, one language pair -----------------------------------------

// Concurrent identical requests are coalesced: multiple visitors asking for
// the same (text, pair) share one inference instead of triggering duplicate
// work or a retry storm against a lazily loading model.
const gInFlight = globalThis as unknown as {
  __budgetlifeTrInFlight?: Map<string, Promise<TranslateOutcome>>;
};
const inFlightMap = (gInFlight.__budgetlifeTrInFlight ??= new Map());

async function translateOneOnPairUncached(
  text: string,
  from: string,
  to: string,
  opts: { deadlineMs?: number } = {},
): Promise<TranslateOutcome> {
  const startedAt = Date.now();
  const langs = await serviceLanguages();
  if (!langs) {
    // service unreachable — /v1/translate would fail the same way; keep the
    // original text and let the circuit breaker back the service off
    const ms = Date.now() - startedAt;
    noteRequest(from, to, text.length, "failed", ms);
    return { result: null, status: "failed", from, to, route: "direct" };
  }
  // The pair list only contains RESIDENT pairs. A pair missing from it may
  // still be supported — the sidecar lazy-loads it on first /v1/translate —
  // so the decision is left to the translate endpoint: 404 unsupported_pair
  // is definitive, 503 model_loading / model_not_ready gets a patient retry.
  // Never classify a not-yet-loaded model as unsupported.
  const modelVersion = modelVersionFor(langs, from, to);
  const key = modelVersion ? cacheKey({ engine: ENGINE, engineVersion: ENGINE_VERSION, modelVersion, from, to, text }) : null;
  if (key) {
    const cached = await cacheGet(key);
    if (cached) {
      stats.cacheHits++;
      pairStats(from, to).cache++;
      const ms = Date.now() - startedAt;
      noteRequest(from, to, text.length, "cache", ms);
      logEvent(from, to, "cache", text.length, ms);
      return { result: cached, status: "cache", from, to, route: "direct" };
    }
  }

  const raw = await requestOnce(text.slice(0, MAX_TEXT), from, to, opts.deadlineMs);
  const ms = Date.now() - startedAt;
  if (raw.code === "ok" && raw.result) {
    // A lazily loaded pair had no model version before this request. Refresh
    // the pair list once so the result is cached under its real model version;
    // without provenance the result is not cached at all (a model upgrade must
    // never silently reuse stale output).
    let version = modelVersion;
    if (!version) {
      const refreshed = await serviceLanguages(true);
      version = modelVersionFor(refreshed, from, to);
      if (version) {
        await cachePut(cacheKey({ engine: ENGINE, engineVersion: ENGINE_VERSION, modelVersion: version, from, to, text }), version, from, to, text, raw.result);
      }
    } else {
      await cachePut(key!, version, from, to, text, raw.result);
    }
    stats.ok++;
    noteRequest(from, to, text.length, "ok", ms);
    logEvent(from, to, "translated", text.length, ms);
    return { result: raw.result, status: "ok", from, to, route: "direct" };
  }
  const status: TranslateStatus =
    raw.code === "unsupported" ? "unsupported" : raw.code === "timeout" ? "timeout" : "failed";
  noteRequest(from, to, text.length, status, ms);
  if (status === "failed" || status === "unsupported" || status === "timeout") {
    logEvent(from, to, status === "unsupported" ? "unsupported" : status === "timeout" ? "timeout" : "failed", text.length, ms);
  }
  return { result: null, status, from, to, route: "direct" };
}

async function translateOneOnPair(
  text: string,
  from: string,
  to: string,
  opts: { deadlineMs?: number } = {},
): Promise<TranslateOutcome> {
  const dedupeKey = `${from}\u0000${to}\u0000${sourceHash(text)}`;
  const existing = inFlightMap.get(dedupeKey);
  if (existing) return existing;
  const p = translateOneOnPairUncached(text, from, to, opts).finally(() => inFlightMap.delete(dedupeKey));
  inFlightMap.set(dedupeKey, p);
  return p;
}

// translate one text from `from` to `to`, resolving direct/pivot routes.
// Same-language requests are returned unchanged (status "unchanged").
export async function translateOne(
  text: string,
  from: string,
  to: string = TARGET,
  opts: { deadlineMs?: number } = {},
): Promise<TranslateOutcome> {
  const trimmed = (text ?? "").trim();
  const src = (from ?? "").toLowerCase().trim();
  const dst = (to ?? "").toLowerCase().trim();
  if (!trimmed) return { result: null, status: "empty", from: src, to: dst };
  if (!translationEnabled()) return { result: null, status: "disabled", from: src, to: dst };
  if (src === dst) return { result: trimmed, status: "unchanged", from: src, to: dst };
  if (!/^[a-z]{2,3}(-[a-z0-9]{2,8})?$/.test(src) || !/^[a-z]{2,3}(-[a-z0-9]{2,8})?$/.test(dst)) {
    return { result: null, status: "unsupported", from: src, to: dst };
  }

  const route = translationRoute(src, dst);
  if (route.type === "none") {
    stats.noRoute++;
    noteRequest(src, dst, trimmed.length, "unsupported", 0);
    logEvent(src, dst, "no_route", trimmed.length, 0);
    return { result: null, status: "no_route", from: src, to: dst, route: null };
  }

  if (route.type === "direct") {
    const [f, t] = route.legs;
    return translateOneOnPair(trimmed, f, t, opts);
  }

  // pivot through English: both legs must succeed or the whole translation
  // fails — the original text is kept, never a half-translated result. The
  // deadline is shared across BOTH legs so a slow first leg cannot let the
  // second leg blow the caller's interactive budget.
  const [s, mid, , d] = route.legs;
  const pivotStarted = Date.now();
  const legDeadline = () => {
    if (opts.deadlineMs == null) return undefined;
    return Math.max(0, opts.deadlineMs - (Date.now() - pivotStarted));
  };
  const leg1 = await translateOneOnPair(trimmed, s, mid, { ...opts, deadlineMs: legDeadline() });
  if (!leg1.result) return { result: null, status: leg1.status, from: src, to: dst, route: "pivot", legs: [leg1.status] };
  const leg2 = await translateOneOnPair(leg1.result, mid, d, { ...opts, deadlineMs: legDeadline() });
  if (!leg2.result) return { result: null, status: leg2.status, from: src, to: dst, route: "pivot", legs: [leg1.status, leg2.status] };
  return {
    result: leg2.result,
    status: leg1.status === "cache" && leg2.status === "cache" ? "cache" : "ok",
    from: src,
    to: dst,
    route: "pivot",
    legs: [leg1.status, leg2.status],
  };
}

// translate a list of { text, from } items into `to`; results are order-aligned.
// Identical (text, from) pairs are translated once.
export async function translateMany(
  items: { text: string; from: string }[],
  to: string = TARGET,
  opts: { deadlineMs?: number } = {},
): Promise<(string | null)[]> {
  const results: (string | null)[] = new Array(items.length).fill(null);
  const byKey = new Map<string, number[]>();
  items.forEach((item, i) => {
    const k = `${(item.from ?? "").toLowerCase()}\u0000${(item.text ?? "").trim()}`;
    const bucket = byKey.get(k);
    if (bucket) bucket.push(i);
    else byKey.set(k, [i]);
  });

  const queue = [...byKey.entries()];
  let cursor = 0;
  const worker = async () => {
    while (cursor < queue.length) {
      const idx = cursor++;
      const [k, targets] = queue[idx];
      const sep = k.indexOf("\u0000");
      const from = k.slice(0, sep);
      const text = k.slice(sep + 1);
      const out = await translateOne(text, from, to, opts);
      for (const t of targets) results[t] = out.result;
    }
  };
  const lanes = Math.min(MAX_CONCURRENCY, queue.length);
  await Promise.all(Array.from({ length: lanes }, () => worker()));
  return results;
}

// Render-path batch: on-demand translation for visitor-visible content.
// Bounded by a short deadline — items that cannot be translated in time keep
// their ORIGINAL text (never a blank, never a failure string) and are retried
// by the next request. Used at the data/presentation boundary by pages and
// shared card components.
export async function translateForDisplay(
  items: { text: string; from: string }[],
  to: string,
): Promise<(string | null)[]> {
  if (!items.length) return [];
  return translateMany(items, to, { deadlineMs: RENDER_DEADLINE_MS });
}

// Batch helper kept for existing callers: translate N same-language lines,
// returns order-aligned results (null where translation failed).
export async function batchRequestLines(lines: string[], from: string, to: string = TARGET): Promise<(string | null)[]> {
  return translateMany(lines.map((t) => ({ text: t, from })), to);
}

// dedup -> map helper for title-like fields
export async function translateTitles(
  titles: string[],
  from: string,
  to: string = TARGET,
): Promise<Map<string, string | null>> {
  const unique = [...new Set(titles.map((t) => (t ?? "").trim()).filter(Boolean))];
  const out = await translateMany(unique.map((t) => ({ text: t, from })), to);
  const map = new Map<string, string | null>();
  unique.forEach((t, i) => map.set(t, out[i]));
  return map;
}

export async function translateTitle(raw: string, from: string, to: string = TARGET): Promise<string | null> {
  const m = await translateTitles([raw], from, to);
  return m.get((raw ?? "").trim()) ?? null;
}

export async function translateText(text: string, from: string, to: string = TARGET): Promise<string | null> {
  const out = await translateMany([{ text, from }], to);
  return out[0] ?? null;
}

// remove cached results for these source texts + language pair, so the next
// request produces a genuinely fresh translation (admin cache invalidation)
export async function invalidateTranslations(
  texts: string[],
  from: string,
  to: string = TARGET,
): Promise<number> {
  const hashes = texts.map((t) => (t ?? "").trim()).filter(Boolean).map((t) => sourceHash(t));
  if (!hashes.length) return 0;
  try {
    const res = await prisma.translationCache.deleteMany({
      where: { sourceLang: from.toLowerCase(), targetLang: to.toLowerCase(), sourceHash: { in: hashes } },
    });
    return res.count;
  } catch {
    return 0;
  }
}

export async function cacheStats(): Promise<{
  entries: number;
  byPair: { sourceLang: string; targetLang: string; count: number }[];
  byModelVersion: { modelVersion: string; count: number }[];
}> {
  const [entries, byPair, byModelVersion] = await Promise.all([
    prisma.translationCache.count(),
    prisma.translationCache.groupBy({ by: ["sourceLang", "targetLang"], _count: { _all: true } }),
    prisma.translationCache.groupBy({ by: ["modelVersion"], _count: { _all: true } }),
  ]);
  return {
    entries,
    byPair: byPair.map((g) => ({ sourceLang: g.sourceLang, targetLang: g.targetLang, count: g._count._all })),
    byModelVersion: byModelVersion.map((g) => ({ modelVersion: g.modelVersion, count: g._count._all })),
  };
}

// aggregate diagnostics for the admin dashboard (never includes secrets)
export async function translationDiagnostics() {
  const langs = await serviceLanguages(true);
  const cache = await cacheStats().catch(() => ({ entries: 0, byPair: [], byModelVersion: [] }));
  const statsNow = translationStats();
  return {
    engine: langs?.engine ?? ENGINE,
    engineVersion: langs?.engineVersion ?? ENGINE_VERSION,
    serviceConfigured: Boolean(SERVICE_URL),
    configured: translationEnabled(),
    target: TARGET,
    phase: langs?.phase ?? null,
    pairs: langs?.pairs ?? [],
    cache,
    live: {
      ok: statsNow.ok,
      cacheHits: statsNow.cacheHits,
      failures: statsNow.failures,
      unsupported: statsNow.unsupported,
      noRoute: statsNow.noRoute,
      timeouts: statsNow.timeouts,
      charsIn: statsNow.charsIn,
      pairStats: statsNow.pairStats,
      recent: statsNow.recent.slice(-25),
    },
    lastSuccessAt: statsNow.lastSuccessAt,
    lastFailureAt: statsNow.lastFailureAt,
    lastError: statsNow.lastError,
  };
}
