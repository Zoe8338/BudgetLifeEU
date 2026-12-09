// System health checks for the admin Overview: database, storage, the
// translation sidecar, email delivery config and background-job state.
// Every check reports one of four states — "unknown" is deliberately
// distinguishable from "ok" (unknown is not healthy).
import fs from "node:fs";
import path from "node:path";
import { prisma } from "./db";
import { emailConfigured } from "./mail";
import { translationEnabled, serviceUrl, serviceLanguages } from "./translate";
import { translationRoute, localeToLang } from "./langs";
import { COUNTRIES } from "./lidl/catalog";
import { readJobStatus, JOB_STALE_MS } from "./jobs";

export type HealthState = "ok" | "warn" | "fail" | "unknown";
export type HealthCheck = { key: string; label: string; state: HealthState; detail: string };

const DATA_DIR = () => path.resolve(process.env.DATA_DIR || "data");

const fsp = fs.promises;

// Bounded walk: gives up after MAX_FILES entries so a huge data dir can never
// dominate a page render. Async (readdir/stat via promises, stat in batches)
// so it doesn't block the event loop, and cached for STORAGE_TTL_MS because
// exact file counts are not time-critical.
const MAX_FILES = 20000;
const STORAGE_TTL_MS = 10 * 60 * 1000;
const gStorage = globalThis as unknown as { __budgetlifeStorageHealth?: { at: number; check: HealthCheck } };

async function dirStats(dir: string): Promise<{ files: number; bytes: number; truncated: boolean }> {
  const files: string[] = [];
  let truncated = false;
  const dirs = [dir];
  while (dirs.length) {
    if (files.length >= MAX_FILES) {
      truncated = true;
      break;
    }
    const d = dirs.pop()!;
    let entries: fs.Dirent[];
    try {
      entries = await fsp.readdir(d, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      if (files.length >= MAX_FILES) {
        truncated = true;
        break;
      }
      const p = path.join(d, e.name);
      if (e.isDirectory()) dirs.push(p);
      else if (e.isFile()) files.push(p);
    }
  }
  let bytes = 0;
  for (let i = 0; i < files.length; i += 200) {
    const sizes = await Promise.all(
      files.slice(i, i + 200).map((p) => fsp.stat(p).then((st) => st.size).catch(() => 0)),
    );
    bytes += sizes.reduce((a, b) => a + b, 0);
  }
  return { files: files.length, bytes, truncated };
}

function fmtGB(bytes: number): string {
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

// Node's fetch reports every connection-level failure as the generic
// "fetch failed"; the actual reason (DNS, refused, timeout) sits in
// error.cause. Surface it so the admin sees what to fix.
function fetchErrText(e: unknown): string {
  const parts: string[] = [];
  if (e instanceof Error) {
    parts.push(e.message);
    const cause = (e as Error & { cause?: unknown }).cause;
    if (cause instanceof Error) {
      parts.push(cause.message);
      const code = (cause as NodeJS.ErrnoException).code;
      if (code) parts.push(code);
    } else if (cause) {
      parts.push(String(cause));
    }
  }
  return (parts.filter(Boolean).join(" — ") || "unreachable").slice(0, 160);
}

async function dbCheck(): Promise<HealthCheck> {
  try {
    await prisma.$queryRaw`SELECT 1`;
    let size = "";
    const raw = process.env.DATABASE_URL || "";
    const file = raw.startsWith("file:") ? path.resolve(raw.slice(5)) : "";
    try {
      if (file && fs.existsSync(file)) size = ` · ${fmtGB(fs.statSync(file).size)}`;
    } catch {
      // size is informational only
    }
    return { key: "db", label: "Database", state: "ok", detail: `reachable${size}` };
  } catch (e) {
    return { key: "db", label: "Database", state: "fail", detail: e instanceof Error ? e.message : "unreachable" };
  }
}

async function storageCheck(): Promise<HealthCheck> {
  const cached = gStorage.__budgetlifeStorageHealth;
  if (cached && Date.now() - cached.at < STORAGE_TTL_MS) return cached.check;
  try {
    const subs = [
      ["images", "images"],
      ["leaflets", "leaflets"],
      ["manuals", "manuals"],
    ] as const;
    const stats = await Promise.all(subs.map(([, sub]) => dirStats(path.join(DATA_DIR(), sub))));
    const parts = subs.map(([label], i) => {
      const s = stats[i];
      return `${s.files} ${label} files · ${fmtGB(s.bytes)}${s.truncated ? "+" : ""}`;
    });
    const check: HealthCheck = { key: "storage", label: "Storage", state: "ok", detail: parts.join(" · ") };
    gStorage.__budgetlifeStorageHealth = { at: Date.now(), check };
    return check;
  } catch {
    return { key: "storage", label: "Storage", state: "unknown", detail: "data directory could not be read" };
  }
}

async function translateCheck(): Promise<HealthCheck> {
  const label = "Translation service (Bergamot)";
  if (!translationEnabled()) {
    return { key: "translate", label, state: "unknown", detail: "not configured (set AUTO_TRANSLATE=1 and TRANSLATION_SERVICE_URL)" };
  }
  const base = serviceUrl();
  // The languages endpoint aggregates /health + /v1/languages from the
  // sidecar. Health is pair-aware: models lazy-load per directional pair on
  // first use, so an unresident pair is normal, not a failure. Only the
  // routes storefront languages actually need (xx→en, or an English pivot)
  // are required to be available in the registry.
  const info = await serviceLanguages(true);
  if (!info) {
    return { key: "translate", label, state: "fail", detail: `${base} unreachable — is the budgetlife-translate container up?` };
  }
  const phase = info.phase;
  const ready = info.pairs.filter((p) => p.ready);
  const known = new Set(info.pairs.map((p) => `${p.from}>${p.to}`));
  if (phase && phase !== "ready") {
    return { key: "translate", label, state: "warn", detail: `service ${phase} — ${ready.length} pair(s) ready so far, others load on demand` };
  }
  if (!ready.length) {
    return { key: "translate", label, state: "warn", detail: "service answers but no pair is resident yet — pairs load on first use" };
  }
  const sourceLangs = [...new Set(COUNTRIES.filter((c) => c.enabled).map((c) => localeToLang(c.locale)))];
  const broken: string[] = [];
  for (const from of sourceLangs) {
    const route = translationRoute(from, "en");
    if (route.type === "none") {
      broken.push(`${from}>en (no route)`);
      continue;
    }
    const legs = route.type === "direct" ? route.legs : [[route.legs[0], route.legs[1]], [route.legs[2], route.legs[3]]].map((l) => l.join(">"));
    for (const leg of legs) {
      if (!known.has(leg)) broken.push(leg);
    }
  }
  if (broken.length) {
    return { key: "translate", label, state: "warn", detail: `degraded — route leg(s) missing from the model registry: ${[...new Set(broken)].join(", ")}` };
  }
  const engine = `${info.engine} ${info.engineVersion}`;
  return { key: "translate", label, state: "ok", detail: `operational — ${engine}, ${ready.length} pair(s) ready, others lazy-load on demand` };
}

async function mailCheck(): Promise<HealthCheck> {
  if (!emailConfigured()) {
    return { key: "mail", label: "Email delivery", state: "unknown", detail: "no provider configured (set SMTP_HOST or RESEND_API_KEY)" };
  }
  return { key: "mail", label: "Email delivery", state: "ok", detail: "provider configured (not test-sent)" };
}

async function jobsCheck(): Promise<HealthCheck> {
  const job = await readJobStatus();
  if (!job) return { key: "jobs", label: "Background jobs", state: "unknown", detail: "no job has run yet" };
  if (job.status === "running") {
    if (job.stale) {
      return { key: "jobs", label: "Background jobs", state: "fail", detail: `“${job.name}” appears stuck (running for over ${Math.round(JOB_STALE_MS / 3600000)} h)` };
    }
    return { key: "jobs", label: "Background jobs", state: "ok", detail: `running: ${job.name}` };
  }
  if (job.status === "failed") {
    return { key: "jobs", label: "Background jobs", state: "warn", detail: `last job “${job.name}” failed` };
  }
  if (job.status === "cancelled") {
    return { key: "jobs", label: "Background jobs", state: "warn", detail: `last job “${job.name}” was cancelled` };
  }
  return { key: "jobs", label: "Background jobs", state: "ok", detail: `last job “${job.name}” succeeded` };
}

export async function systemHealth(): Promise<HealthCheck[]> {
  return Promise.all([dbCheck(), storageCheck(), translateCheck(), mailCheck(), jobsCheck()]);
}
