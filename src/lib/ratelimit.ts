// Shared server-side rate limiter (sliding window).
// Single-process in-memory store: adequate for this single-instance SQLite
// deployment; switch to Redis if the app is ever scaled to multiple instances.

type Bucket = number[];

const buckets = new Map<string, Bucket>();
let lastSweep = Date.now();

function sweep(now: number) {
  if (now - lastSweep < 60_000) return;
  lastSweep = now;
  for (const [key, times] of buckets) {
    const kept = times.filter((t) => now - t < 3_600_000);
    if (kept.length) buckets.set(key, kept);
    else buckets.delete(key);
  }
}

export type RateResult = { ok: boolean; retryAfterSec: number };

export function hit(key: string, limit: number, windowMs: number): RateResult {
  const now = Date.now();
  sweep(now);
  const times = (buckets.get(key) ?? []).filter((t) => now - t < windowMs);
  if (times.length >= limit) {
    const retryAfterSec = Math.max(1, Math.ceil((windowMs - (now - times[0])) / 1000));
    buckets.set(key, times);
    return { ok: false, retryAfterSec };
  }
  times.push(now);
  buckets.set(key, times);
  return { ok: true, retryAfterSec: 0 };
}

// Client IP for rate limiting. Only trust X-Forwarded-For when the deployment
// runs behind a trusted reverse proxy that overwrites the header
// (TRUST_PROXY=1); otherwise every caller shares one bucket, which still caps
// total load without letting clients forge per-IP identities.
export function clientIpFromHeaders(h: Headers): string {
  if (process.env.TRUST_PROXY === "1") {
    const fwd = h.get("x-forwarded-for");
    const first = fwd?.split(",")[0]?.trim();
    if (first) return first.slice(0, 64);
  }
  return "direct";
}

export function limited429(result: RateResult): Response {
  return new Response(JSON.stringify({ error: "Too many requests" }), {
    status: 429,
    headers: { "content-type": "application/json", "retry-after": String(result.retryAfterSec) },
  });
}
