import { createHash } from "node:crypto";
import { IMAGE_HOST_SUFFIXES } from "./net.ts";

// Pure helpers for the Lidl product-page archive (no database, no network):
// URL validation, HTML sanitizing and capture validation. Kept dependency-free
// and side-effect-free so they can be unit-tested offline (the sandbox gets
// 401 from lidl.* and cannot run live captures).

// Product pages live on the national Lidl storefronts only — narrower than the
// image allowlist (no ParkPrice re-hosts, no manual CDN).
export const ARCHIVE_HOST_SUFFIXES: readonly string[] = IMAGE_HOST_SUFFIXES.filter(
  (s) => s !== "park-price.com" && s !== "sit-connect.com",
).concat(["action.com", "leroymerlin.pt", "leroymerlin.fr", "leroymerlin.es", "leroymerlin.it", "leroymerlin.pl", "leroymerlin.ro", "leroymerlin.gr", "leroymerlin.com.cy", "leroymerlin.ua", "kaufland.de", "kaufland.pl", "kaufland.cz", "kaufland.ro", "kaufland.sk", "kaufland.bg", "kaufland.hr", "kaufland.md"]);

// Max decompressed HTML kept per snapshot.
export const ARCHIVE_MAX_HTML_BYTES = 20 * 1024 * 1024;

export class ArchiveUrlError extends Error {}

// Validates a product-page URL for capture: HTTPS, no credentials, default
// port, and an allowlisted Lidl storefront host. Redirect targets are
// re-validated hop by hop by safeFetch with the same suffix list.
export function validateArchiveUrl(raw: string): URL {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    throw new ArchiveUrlError("Invalid URL");
  }
  if (u.protocol !== "https:") throw new ArchiveUrlError("Only HTTPS URLs can be archived");
  if (u.username || u.password) throw new ArchiveUrlError("Credentials in URL are not allowed");
  if (u.port && u.port !== "443") throw new ArchiveUrlError("Unexpected port");
  if (u.hostname.includes("\\") || u.hostname.startsWith("[")) throw new ArchiveUrlError("Invalid host");
  if (!hostAllowed(u.hostname)) throw new ArchiveUrlError("Host is not an approved retailer storefront domain");
  return u;
}

export function hostAllowed(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/\.$/, "");
  return ARCHIVE_HOST_SUFFIXES.some((s) => h === s || h.endsWith(`.${s}`));
}

export function safeErp(erp: string): string {
  return erp.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 80) || "unknown";
}

// Storage path relative to DATA_DIR; the snapshot id is a UUID generated here,
// so concurrent/late captures never overwrite each other.
export function archiveRelPath(erp: string, snapshotId: string): string {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(snapshotId)) {
    throw new Error("Invalid snapshot id");
  }
  return `archives/${safeErp(erp)}/${snapshotId}/index.html.gz`;
}

// Defensive check before reading a stored path back from the database: it must
// be a plain archives/<erp>/<id>/index.html.gz path inside DATA_DIR.
export function isSafeArchiveRelPath(rel: string): boolean {
  const parts = rel.split("/");
  if (parts.length !== 4) return false;
  if (parts.some((p) => p === "." || p === ".." || p === "")) return false;
  return parts[0] === "archives" && parts[3] === "index.html.gz";
}

export function contentSha256(html: string): string {
  return createHash("sha256").update(html, "utf8").digest("hex");
}

const REMOVED_BLOCKS =
  /<noscript\b[^>]*>[\s\S]*?<\/noscript\s*>|<iframe\b[^>]*>[\s\S]*?<\/iframe\s*>|<iframe\b[^>]*\/?>|<\/iframe\s*>|<object\b[^>]*>[\s\S]*?<\/object\s*>|<object\b[^>]*\/?>|<embed\b[^>]*\/?>|<applet\b[^>]*>[\s\S]*?<\/applet\s*>|<form\b[^>]*>[\s\S]*?<\/form\s*>|<form\b[^>]*\/?>|<base\b[^>]*\/?>/gi;

const SCRIPT_BLOCKS = /<script\b[^>]*>[\s\S]*?<\/script\s*>|<script\b[^>]*\/?>|<\/script\s*>/gi;

// Sanitizes a captured product page for long-term storage and safe serving:
// - every script/iframe/object/embed/form and the original <base> are removed
//   (archived JavaScript must never execute, in any origin)
// - event-handler attributes and javascript:/vbscript: URLs are stripped
// - http-equiv refresh redirects are dropped (no malicious redirects)
// - a <base href> pins the stored markup to the captured URL so relative
//   images/stylesheets keep resolving against the original CDN
// - a small banner marks the page as an archived copy
export function sanitizeArchivedHtml(
  html: string,
  capturedUrl: string,
  opts: { keepScripts?: boolean } = {},
): string {
  let out = html.slice(0, ARCHIVE_MAX_HTML_BYTES);

  out = out.replace(REMOVED_BLOCKS, "");
  if (!opts.keepScripts) out = out.replace(SCRIPT_BLOCKS, "");
  out = out.replace(/<meta[^>]+http-equiv\s*=\s*["']?refresh["'][^>]*>/gi, "");
  out = out.replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]*)/gi, "");
  out = out.replace(/(href|src|action|formaction|poster)\s*=\s*("|')\s*(javascript|vbscript|data(?!:image\/)):?[^"']*\2/gi, '$1="#"');
  out = out.replace(/<a\b([^>]*)\bhref\s*=\s*("|')\s*(javascript|vbscript):[^"']*\2/gi, '<a$1href="#"');
  // navigation stays inside the archive: Lidl links go through the lookup
  // route (archived copy when available, explicit "unavailable" otherwise),
  // external links are dead — nothing inside the frame can leave the archive
  out = rewriteArchiveLinks(out, capturedUrl);

  const base = `<base href="${escapeHtmlAttr(capturedUrl)}">`;
  const bannerText = opts.keepScripts
    ? "Basketwise archived copy &mdash; captured from a retailer product page. Runs in an isolated offline sandbox: no purchases, no sign-in; links open other archived pages when available."
    : "Basketwise archived copy &mdash; captured from a retailer product page. Scripts are removed; links open other archived pages when available. This is not the live website.";
  const banner = `<div style="background:#0e62c4;color:#fff;font:13px/1.4 system-ui,sans-serif;padding:8px 14px">${bannerText}</div>`;
  const head = `<meta name="robots" content="noindex">${base}${banner}`;
  if (/<head[^>]*>/i.test(out)) {
    out = out.replace(/<head([^>]*)>/i, `<head$1>${head}`);
  } else {
    out = `<!doctype html><html><head>${head}</head><body>${out}</body></html>`;
  }
  return out;
}

function escapeHtmlAttr(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

// <img> URLs (absolute https, allowlisted Lidl hosts) for capture-time
// inlining, deduped and capped. Pure, unit-testable.
export function extractImageUrls(html: string, baseUrl: string, cap = 20): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const m of html.matchAll(/<img\b[^>]*>/gi)) {
    const tag = m[0];
    const src = tag.match(/\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
    const raw = src?.[1] ?? src?.[2] ?? src?.[3];
    if (!raw || raw.startsWith("data:")) continue;
    try {
      const u = new URL(raw, baseUrl);
      if (u.protocol !== "https:" || !hostAllowed(u.hostname)) continue;
      const abs = u.toString();
      if (seen.has(abs)) continue;
      seen.add(abs);
      out.push(abs);
    } catch {
      // unresolvable image reference — left as-is
    }
    if (out.length >= cap) break;
  }
  return out;
}

// Stylesheet <link> tags whose resolved target is an allowlisted HTTPS Lidl
// host — candidates for inlining at capture time so the page keeps its look
// even after Lidl removes the CSS from their CDN. Pure, unit-testable.
const MAX_STYLESHEETS = 12;

export function extractStylesheetLinks(html: string, baseUrl: string): { tag: string; url: string }[] {
  const out: { tag: string; url: string }[] = [];
  const seen = new Set<string>();
  for (const tag of html.match(/<link\b[^>]*>/gi) ?? []) {
    if (!/rel\s*=\s*["']?stylesheet/i.test(tag)) continue;
    const href = tag.match(/href\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
    const raw = href?.[1] ?? href?.[2] ?? href?.[3];
    if (!raw) continue;
    try {
      const u = new URL(raw, baseUrl);
      if (u.protocol !== "https:" || !hostAllowed(u.hostname)) continue;
      const abs = u.toString();
      if (seen.has(abs)) continue;
      seen.add(abs);
      out.push({ tag, url: abs });
    } catch {
      // unresolvable stylesheet reference — leave the tag untouched
    }
    if (out.length >= MAX_STYLESHEETS) break;
  }
  return out;
}

export function extractPageTitle(html: string): string | null {
  const m = html.match(/<title[^>]*>([\s\S]{0,500}?)<\/title\s*>/i);
  if (!m) return null;
  const t = m[1]
    .replace(/<[^>]*>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/\s+/g, " ")
    .trim();
  return t ? t.slice(0, 300) : null;
}

// A capture that passes this check counts as meaningful content. Guards
// against empty bodies, bot walls and error shells that would otherwise be
// stored as (worthless) "successful" archives.
export function isMeaningfulCapture(html: string): { ok: boolean; reason: string | null } {
  if (!html || html.length < 500) return { ok: false, reason: "Page was nearly empty" };
  const text = html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, " ")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style\s*>/gi, " ")
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (text.length < 300) return { ok: false, reason: `Visible page text was too short (${text.length} characters)` };
  if (
    text.length < 1200 &&
    /\b(access denied|robot check|are you a human|captcha|enable javascript|blocked|forbidden|bot verification|just a moment)\b/i.test(
      text,
    )
  ) {
    return { ok: false, reason: "Page looked like a bot wall or error page, not a product page" };
  }
  return { ok: true, reason: null };
}

// ---- URL registry + link discovery (pure) ----

// Query parameters stripped from URLs before they enter the archive registry:
// the same page with different tracking noise must be ONE archived identity.
const STRIP_PARAM_RE = /^(utm_|mtm_|gclid|fbclid|msclkid|igshid|_ga|ref$|referrer$)/i;

// Canonical identity for an archived URL: HTTPS allowlisted Lidl host, lower-
// cased host, no hash, no tracking params, default port, capped length.
// Returns null for anything that must not be archived. Pure, unit-testable.
export function canonicalizeUrl(raw: string): string | null {
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    return null;
  }
  if (u.protocol !== "https:" || u.username || u.password) return null;
  if (u.port && u.port !== "443") return null;
  if (!hostAllowed(u.hostname)) return null;
  u.hostname = u.hostname.toLowerCase();
  u.hash = "";
  const keep: [string, string][] = [];
  for (const [k, v] of u.searchParams) {
    if (!STRIP_PARAM_RE.test(k)) keep.push([k, v]);
  }
  u.search = "";
  for (const [k, v] of keep) u.searchParams.append(k, v);
  const out = u.toString();
  return out.length <= 2000 ? out : null;
}

// Assets that are meaningless as standalone archive targets.
const ASSET_EXT_RE = /\.(css|m?js|png|jpe?g|webp|gif|svg|ico|bmp|avif|woff2?|ttf|otf|eot|mp4|webm|mp3|json|xml|txt|pdf|zip)(\?|$)/i;
// Commercial/account paths are never worth archiving (and archiving a
// checkout would be pointless — archived pages cannot submit anything).
const NAV_DENYLIST_RE = /\/(cart|basket|checkout|payment|pay|login|signin|register|account|wishlist|my-account|logout|search|newsletter|subscribe|jobs|career|impressum|datenschutz|privacy|cookie)(\/|\?|$|\b)/i;

// Internal Lidl pages linked from an archived page — candidates for the
// discovery queue. Only allowlisted hosts, only real pages (no assets, no
// cart/account paths), deduped, capped. Pure, unit-testable.
export function extractArchiveLinks(html: string, baseUrl: string, cap = 12): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const m of html.matchAll(/<a\b[^>]*>/gi)) {
    const href = m[0].match(/\bhref\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
    const raw = href?.[1] ?? href?.[2];
    if (!raw) continue;
    let u: URL;
    try {
      u = new URL(raw, baseUrl);
    } catch {
      continue;
    }
    u.hash = "";
    if (u.protocol !== "https:" || !hostAllowed(u.hostname)) continue;
    if (ASSET_EXT_RE.test(u.pathname)) continue;
    if (NAV_DENYLIST_RE.test(u.pathname)) continue;
    // canonical identity: tracking params stripped so the registry keeps one
    // row per page, not one per link variant
    const abs = canonicalizeUrl(u.toString()) ?? u.toString();
    if (seen.has(abs)) continue;
    seen.add(abs);
    out.push(abs);
    if (out.length >= cap) break;
  }
  return out;
}

// Backoff before a temporarily-failed URL (timeout, 429, 5xx) is retried:
// doubled per consecutive failure, 5 min → max 24 h. Pure, unit-testable.
export function archiveBackoffMs(failCount: number): number {
  return Math.min(5 * 60_000 * 2 ** Math.max(0, failCount), 24 * 3_600_000);
}

// CSP for served snapshots. Passive resources (styles, images, fonts) may come
// from any HTTPS host so the archived page still resolves its CDN assets;
// ACTIVE capabilities (scripts, fetch/XHR) are restricted to allowlisted Lidl
// hosts only, and the sandbox stays opaque-origin with forms/popups/top
// navigation disabled — archived pages can never purchase, sign in, leave the
// archive viewer or talk to third-party servers. Pure, unit-testable.
export function buildArchiveCsp(interactive: boolean): string {
  const lidlHosts = ARCHIVE_HOST_SUFFIXES.flatMap((s) => [`https://${s}`, `https://*.${s}`]).join(" ");
  const passive = `img-src https: data:; style-src https: data: 'unsafe-inline'; font-src https: data:; media-src https: data:; form-action 'none'`;
  if (!interactive) return `sandbox; default-src 'none'; ${passive}`;
  return `sandbox allow-scripts; default-src 'none'; script-src ${lidlHosts} data:; connect-src ${lidlHosts}; ${passive}; frame-ancestors *`;
}

// Rewrites <a href> inside a stored snapshot so navigation stays inside the
// archive: allowlisted Lidl links point at the BudgetLife.eu lookup route (which
// serves the archived copy of the target when one exists, or an explicit
// "unavailable" page), everything external becomes inert. Pure, unit-testable.
export function rewriteArchiveLinks(html: string, capturedUrl: string): string {
  return html.replace(
    /<a\b([^>]*)\bhref\s*=\s*("|')([^"']*)\2([^>]*)>/gi,
    (m, pre: string, _q: string, href: string, post: string) => {
      const trimmed = href.trim();
      if (!trimmed || trimmed === "#") return m;
      let resolved: URL;
      try {
        resolved = new URL(trimmed, capturedUrl);
      } catch {
        return m.replace(/\bhref\s*=\s*("|')[^"']*\1/i, 'href="#"');
      }
      if (resolved.protocol === "https:" && hostAllowed(resolved.hostname)) {
        const lookup = `/api/archives/lookup?u=${encodeURIComponent(resolved.toString())}`;
        return `<a${pre}href="${lookup}"${post}>`;
      }
      return m.replace(/\bhref\s*=\s*("|')[^"']*\1/i, 'href="#"');
    },
  );
}
