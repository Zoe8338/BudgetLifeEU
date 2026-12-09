import { isIP } from "node:net";
import { lookup } from "node:dns/promises";

// Outbound fetches for user- or metadata-influenced URLs (image proxy, leaflet
// and manual PDF downloads, admin "fetch by link"). Centralizes the SSRF
// controls: explicit host allowlist, HTTPS only, no credentials in the URL,
// DNS resolution checked against private/internal ranges, redirects revalidated
// hop by hop, short timeout and a streaming byte cap.

export const IMAGE_HOST_SUFFIXES = [
  "lidl.de", "lidl.at", "lidl.fr", "lidl.it", "lidl.es", "lidl.pt", "lidl.nl",
  "lidl.be", "lidl.pl", "lidl.cz", "lidl.sk", "lidl.hu", "lidl.ro", "lidl.bg",
  "lidl.gr", "lidl.ie", "lidl.hr", "lidl.si", "lidl.fi", "lidl.se", "lidl.dk",
  "lidl.lt", "lidl.lv", "lidl.ee", "lidl.cy", "lidl.lu", "lidl.com.mt",
  "lidl.ch", "lidl.co.uk", "sit-connect.com",
  "asset.action.com", "continente.pt", "media.adeo.com",
  "leroymerlin.pt", "leroymerlin.fr", "leroymerlin.es", "leroymerlin.it", "leroymerlin.pl", "leroymerlin.ro", "leroymerlin.gr", "leroymerlin.com.cy", "leroymerlin.ua",
  "kaufland.de", "kaufland.pl", "kaufland.cz", "kaufland.ro", "kaufland.sk", "kaufland.bg", "kaufland.hr", "kaufland.md",
  // ParkPrice re-hosts product images under /media/ on its own domain —
  // many imported products have no Lidl-CDN image at all
  "park-price.com",
];

export function hostAllowed(hostname: string, suffixes: readonly string[]): boolean {
  const h = hostname.toLowerCase().replace(/\.$/, "");
  return suffixes.some((s) => h === s || h.endsWith(`.${s}`));
}

export function isPrivateIp(ip: string): boolean {
  if (isIP(ip) === 4) {
    const parts = ip.split(".").map(Number);
    if (parts[0] === 10 || parts[0] === 127 || parts[0] === 0) return true;
    if (parts[0] === 169 && parts[1] === 254) return true; // link-local (incl. cloud metadata)
    if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
    if (parts[0] === 192 && parts[1] === 168) return true;
    if (parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127) return true; // CGNAT
    return false;
  }
  if (isIP(ip) === 6) {
    const low = ip.toLowerCase();
    if (low === "::" || low === "::1") return true;
    if (low.startsWith("fe80") || low.startsWith("fc") || low.startsWith("fd")) return true;
    if (low.startsWith("::ffff:")) return isPrivateIp(low.slice(7));
    return false;
  }
  return true;
}

// Resolves the hostname and rejects loopback/private/link-local/metadata
// targets (mitigates SSRF; combined with the allowlist this also constrains
// DNS rebinding to attacker-controlled public zones).
async function assertPublicHost(hostname: string): Promise<void> {
  let records: { address: string }[];
  try {
    records = await lookup(hostname, { all: true, verbatim: true });
  } catch {
    throw new Error("Host could not be resolved");
  }
  if (!records.length || records.some((r) => isPrivateIp(r.address))) {
    throw new Error("Host resolves to a forbidden address");
  }
}

export type SafeFetchOptions = {
  headers?: Record<string, string>;
  timeoutMs?: number;
  maxBytes?: number;
  maxRedirects?: number;
  hostSuffixes: readonly string[];
};

export type SafeFetchResult = { body: Buffer; contentType: string | null; finalUrl: string };

export class SafeFetchError extends Error {}

function parseUrl(raw: string, suffixes: readonly string[]): URL {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new SafeFetchError("Invalid URL");
  }
  if (u.protocol !== "https:") throw new SafeFetchError("Only HTTPS URLs are allowed");
  if (u.username || u.password) throw new SafeFetchError("Credentials in URL are not allowed");
  if (u.port && u.port !== "443") throw new SafeFetchError("Unexpected port");
  if (u.hostname.includes("\\") || u.hostname.startsWith("[")) throw new SafeFetchError("Invalid host");
  if (!hostAllowed(u.hostname, suffixes)) throw new SafeFetchError("Host is not allowed");
  return u;
}

async function readCapped(res: Response, maxBytes: number): Promise<Buffer> {
  if (!res.body) return Buffer.alloc(0);
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      throw new SafeFetchError("Response too large");
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks.map((c) => Buffer.from(c)));
}

// Fetch with every SSRF control applied. Throws SafeFetchError on any policy
// violation; network failures surface as SafeFetchError too (callers treat
// them as "download failed" either way).
export async function safeFetch(rawUrl: string, opts: SafeFetchOptions): Promise<SafeFetchResult> {
  const maxRedirects = opts.maxRedirects ?? 3;
  const maxBytes = opts.maxBytes ?? 25 * 1024 * 1024;
  let current = parseUrl(rawUrl, opts.hostSuffixes);
  for (let hop = 0; ; hop++) {
    await assertPublicHost(current.hostname);
    let res: Response;
    try {
      res = await fetch(current, {
        headers: opts.headers,
        redirect: "manual",
        signal: AbortSignal.timeout(opts.timeoutMs ?? 30_000),
      });
    } catch {
      throw new SafeFetchError("Could not reach the URL");
    }
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get("location");
      res.body?.cancel().catch(() => {});
      if (!loc) throw new SafeFetchError("Redirect without a target");
      if (hop >= maxRedirects) throw new SafeFetchError("Too many redirects");
      let next: URL;
      try {
        next = new URL(loc, current);
      } catch {
        throw new SafeFetchError("Invalid redirect target");
      }
      current = parseUrl(next.toString(), opts.hostSuffixes);
      continue;
    }
    if (!res.ok) {
      res.body?.cancel().catch(() => {});
      throw new SafeFetchError(`HTTP ${res.status}`);
    }
    const body = await readCapped(res, maxBytes);
    return { body, contentType: res.headers.get("content-type"), finalUrl: current.toString() };
  }
}
