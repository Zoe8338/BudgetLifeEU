// BudgetLife.eu translation sidecar — Mozilla Firefox Translations (Bergamot) engine.
//
// A small dependency-free Node HTTP wrapper around the pinned native bergamot
// translator (translate-service/worker_main.cpp, built from mozilla/translations
// inference sources, bergamot v0.6.0). One worker process per loaded language
// pair keeps its model resident; requests are serialised per pair (bounded
// CPU use) and fanned out across pairs up to TRANSLATION_MAX_CONCURRENCY.
//
// Models come from Mozilla's official model registry JSON
// (https://storage.googleapis.com/moz-fx-translations-data--303e-prod-translations-data/db/models.json),
// are downloaded once into the persistent volume, gzip-validated and
// SHA-256-checked against the registry. Only the configured languages are
// downloaded. A cached manifest lets the service restart offline without
// re-downloading.
//
// Endpoints (internal Docker network only — never published):
//   GET  /health          liveness: process + downloader state
//   GET  /ready           readiness: all required language pairs inferencing
//   GET  /v1/languages    engine/model metadata + supported pairs
//   POST /v1/translate    { from, to, text } -> { result }
//
// Env:
//   PORT                     listen port (default 8900, internal)
//   TRANSLATION_LANGS        source languages to preload, comma separated
//   TRANSLATION_MAX_PAIRS    cap on resident pairs; pairs beyond it stay
//                            unavailable (default 25)
//   TRANSLATION_LAZY_LOAD    "off" disables on-demand downloads for pairs
//                            outside TRANSLATION_LANGS (default: on)
//   TRANSLATE_TARGET         target language (default "en")
//   TRANSLATION_WORKERS      parallel in-flight translations (default 4)
//   TRANSLATION_MODEL_VERSION  optional registry revision pin (informational)
//   MODEL_DIR                model volume (default /models)
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import http from "node:http";
import zlib from "node:zlib";
import { spawn } from "node:child_process";
import { isServiceReady } from "./readiness.mjs";

const PORT = Number(process.env.PORT || 8900);
const MODEL_DIR = path.resolve(process.env.MODEL_DIR || "/models");
const WORKER_BIN = process.env.WORKER_BIN || "/usr/local/bin/worker-cli";
const TARGET = (process.env.TRANSLATE_TARGET || "en").toLowerCase();
const WORKERS = Math.max(1, Number(process.env.TRANSLATION_WORKERS || 4));
const REGISTRY_URL =
  process.env.TRANSLATION_REGISTRY_URL ||
  "https://storage.googleapis.com/moz-fx-translations-data--303e-prod-translations-data/db/models.json";
const REGISTRY_REVISION = process.env.TRANSLATION_MODEL_VERSION || "";
const ENGINE = "bergamot";
const ENGINE_VERSION = "0.6.0";
// mozilla/translations inference/ + bergamot architecture preference for a
// CPU server: quality-optimised "base-memory" beats "base" beats "tiny".
// Overridable for low-RAM servers: TRANSLATION_ARCH=tiny (~30MB/pair instead
// of ~100-200MB, at some quality cost).
const ARCH_PREFERENCE = (process.env.TRANSLATION_ARCH || "base-memory,base,tiny")
  .split(",")
  .map((s) => s.trim().toLowerCase())
  .filter(Boolean);
const DOWNLOAD_TIMEOUT_MS = 120000;
const TRANSLATE_TIMEOUT_MS = 30000;
const MAX_TEXT = 5000;
const WORKER_RESTART_MS = 1000;
// one worker's model gets this long to map in before the next pair starts —
// staggered loading keeps peak startup memory at roughly one model, which
// matters on small servers (concurrent loading trips the OOM killer)
const WORKER_SETTLE_MS = Math.max(1000, Number(process.env.TRANSLATION_WORKER_SETTLE_MS || 8000));

const langs = (process.env.TRANSLATION_LANGS || "")
  .split(",")
  .map((s) => s.trim().toLowerCase())
  .filter((s) => /^[a-z]{2,3}(-[a-z0-9]{2,8})?$/.test(s));

// On-demand loading: a translation request for a pair outside TRANSLATION_LANGS
// starts a background download + worker spawn and answers 503 (transient — the
// app retries); once the model is resident the pair behaves like any other.
// Bounded by TRANSLATION_MAX_PAIRS so a stray language code cannot balloon
// memory; failures back off for LAZY_RETRY_MS before the next attempt.
const LAZY_LOAD = process.env.TRANSLATION_LAZY_LOAD !== "off";
const MAX_PAIRS = Math.max(1, Number(process.env.TRANSLATION_MAX_PAIRS || 25));
const LAZY_RETRY_MS = 10 * 60 * 1000;
let registryCache = null;
let registryError = null;
let lazyChain = Promise.resolve();
const lazyInFlight = new Set();
const lazyFailed = new Map(); // pair -> { at, reason }

async function getRegistry() {
  if (registryCache) return registryCache;
  try {
    const r = await fetchWithTimeout(REGISTRY_URL, DOWNLOAD_TIMEOUT_MS);
    registryCache = JSON.parse(await r.text());
    registryError = null;
    return registryCache;
  } catch (e) {
    registryError = e.message;
    return null;
  }
}

function splitPair(pair) {
  const idx = pair.indexOf("-");
  return idx > 0 ? [pair.slice(0, idx), pair.slice(idx + 1)] : [null, null];
}

// Why a lazy load for this pair cannot (or need not) start right now, or null
// when a load should proceed. Fast checks first; the registry probe only costs
// a request once cached, so doomed pairs (unknown language, full) are answered
// 404 immediately instead of burning one 503 retry cycle.
async function lazyBlockedReason(pair) {
  const f = lazyFailed.get(pair);
  if (f && Date.now() - f.at < LAZY_RETRY_MS) return f.reason;
  if (lazyInFlight.has(pair)) return null; // a load is already running — retry
  if (state.pairs.size >= MAX_PAIRS) {
    return `resident pair limit reached (TRANSLATION_MAX_PAIRS=${MAX_PAIRS})`;
  }
  const [from, to] = splitPair(pair);
  const registry = await getRegistry();
  if (!registry) return null; // cannot tell — let the background attempt retry
  return pickModel(registry, from, to) ? null : "no model for this pair in the Mozilla registry";
}

// Kick off a background load for one pair; serialized through lazyChain so
// worker spawns (and their memory) stay staggered like at startup.
function startLazyPair(pair, log) {
  if (lazyInFlight.has(pair)) return;
  lazyInFlight.add(pair);
  const [from, to] = splitPair(pair);
  lazyChain = lazyChain
    .then(async () => {
      if (state.pairs.has(pair)) return;
      const registry = await getRegistry();
      if (!registry) {
        lazyFailed.set(pair, { at: Date.now(), reason: `Mozilla registry unreachable (${registryError})` });
        return;
      }
      const registryModel = pickModel(registry, from, to);
      if (!registryModel) {
        lazyFailed.set(pair, { at: Date.now(), reason: "no model for this pair in the Mozilla registry" });
        return;
      }
      if (state.pairs.size >= MAX_PAIRS) {
        lazyFailed.set(pair, { at: Date.now(), reason: `resident pair limit reached (TRANSLATION_MAX_PAIRS=${MAX_PAIRS})` });
        return;
      }
      const dir = path.join(MODEL_DIR, pair);
      repairMisnamedGz(dir);
      let info = null;
      if (manifestUsable(dir, registryModel)) {
        info = JSON.parse(fs.readFileSync(manifestPath(dir), "utf8"));
      } else {
        const modelVersion = await downloadPair(from, to, registry, registryModel, log);
        info = { modelVersion, architecture: registryModel.architecture, releaseStatus: registryModel.releaseStatus };
      }
      registerPair(pair, info, log);
      spawnWorker(pair, log);
      await sleep(WORKER_SETTLE_MS);
      log(`lazy load complete: ${pair} ready`);
    })
    .catch((e) => {
      lazyFailed.set(pair, { at: Date.now(), reason: e.message });
      log(`lazy load failed for ${pair}: ${e.message}`);
    })
    .finally(() => lazyInFlight.delete(pair));
}

const state = {
  phase: "starting", // starting | downloading | loading | ready | degraded
  pairs: new Map(), // "from-to" -> { from,to,modelVersion,architecture,releaseStatus,worker,queue,busy,lastError }
  inFlight: 0,
  startedAt: Date.now(),
  lastError: null,
  translationsServed: 0,
  cacheHits: 0, // the sidecar itself does not cache; kept for contract parity
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function sha256(buf) {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

async function fetchWithTimeout(url, ms) {
  const r = await fetch(url, { signal: AbortSignal.timeout(ms) });
  if (!r.ok) throw new Error(`HTTP ${r.status} from registry`);
  return r;
}

// Best model for a pair: Release builds only, quality-optimised architecture
// first. Nightly models are used only when no Release exists (the registry is
// the source of truth; the choice is surfaced via /v1/languages).
function pickModel(registry, from, to) {
  const candidates = registry.models[`${from}-${to}`] || [];
  if (!candidates.length) return null;
  const released = candidates.filter((m) => m.releaseStatus === "Release");
  const pool = released.length ? released : candidates;
  for (const arch of ARCH_PREFERENCE) {
    const hit = pool.find((m) => m.architecture === arch);
    if (hit) return hit;
  }
  return pool[0];
}

function manifestPath(pair) {
  return path.join(MODEL_DIR, pair, "manifest.json");
}

// A downloaded pair is usable when its manifest is complete (model path,
// version and engine recorded) — an unchanged upstream model triggers no
// re-download; changed ones fail the registry-path check below.
// earlier builds gunzipped each download into a "<name>.gz" file (uncompressed
// bytes under a .gz name) while config.yml references the plain names — on a
// fresh volume every worker aborted with "Model file does not exist". Repair
// such volumes in place on startup.
function repairMisnamedGz(dir) {
  for (const n of ["model.bin", "vocab.spm", "lex.bin"]) {
    const wrong = path.join(dir, `${n}.gz`);
    const right = path.join(dir, n);
    try {
      if (fs.existsSync(wrong) && !fs.existsSync(right)) fs.renameSync(wrong, right);
    } catch {
      // best effort — the download path below is the fallback
    }
  }
}

function manifestUsable(dir, registryModel) {
  try {
    const m = JSON.parse(fs.readFileSync(manifestPath(dir), "utf8"));
    if (!m.modelPath || !m.modelVersion) return false;
    if (m.engineVersion !== ENGINE_VERSION) return false;
    if (registryModel && registryModel.files.model.path !== "*") {
      return m.modelPath === registryModel.files.model.path;
    }
    // registry unavailable: accept any complete manifest so restarts work offline
    return true;
  } catch {
    return false;
  }
}

async function downloadPair(from, to, registry, registryModel, log) {
  const pair = `${from}-${to}`;
  const dir = path.join(MODEL_DIR, pair);
  fs.mkdirSync(dir, { recursive: true });
  const base = registry.baseUrl;
  const files = {
    "model.bin": registryModel.files.model.path,
    "vocab.spm": registryModel.files.vocab.path,
    "lex.bin": registryModel.files.lexicalShortlist.path,
  };
  const hashes = { "model.bin": registryModel.files.model.uncompressedHash || null };
  for (const [name, urlPath] of Object.entries(files)) {
    const r = await fetchWithTimeout(`${base}/${urlPath}`, DOWNLOAD_TIMEOUT_MS);
    const buf = Buffer.from(await r.arrayBuffer());
    // gzip integrity: node's zlib throws on a truncated/corrupt stream
    const { gunzipSync } = zlib;
    const un = gunzipSync(buf);
    if (hashes[name] && sha256(un) !== hashes[name]) {
      throw new Error(`checksum mismatch for ${pair}/${name} — refusing to use the model`);
    }
    fs.writeFileSync(path.join(dir, name), un);
    log(`downloaded ${pair}/${name} (${Math.round(un.length / 1e6)} MB, checksum ok)`);
    await sleep(250); // gentle on the model bucket
  }
  const modelVersion = `${registryModel.architecture}@${registryModel.files.model.path}`;
  fs.writeFileSync(
    path.join(dir, "config.yml"),
    [
      `models:`,
      `  - ${path.join(dir, "model.bin")}`,
      `vocabs:`,
      `  - ${path.join(dir, "vocab.spm")}`,
      `  - ${path.join(dir, "vocab.spm")}`,
      `shortlist:`,
      `  - ${path.join(dir, "lex.bin")}`,
      `  - false`,
      `beam-size: 1`,
      `normalize: 1.0`,
      `word-penalty: 0`,
      `max-length-break: 128`,
      `mini-batch-words: 1024`,
      `workspace: 128`,
      `max-length-factor: 2.0`,
      `skip-cost: true`,
      `cpu-threads: 0`,
      `quiet: true`,
      `quiet-translation: true`,
      `gemm-precision: int8shiftAlphaAll`,
      "",
    ].join("\n"),
  );
  fs.writeFileSync(
    manifestPath(pair),
    JSON.stringify(
      {
        engine: ENGINE,
        engineVersion: ENGINE_VERSION,
        modelPath: registryModel.files.model.path,
        modelVersion,
        architecture: registryModel.architecture,
        releaseStatus: registryModel.releaseStatus,
        downloadedAt: new Date().toISOString(),
        registryRevision: REGISTRY_REVISION || registry.generated || null,
      },
      null,
      1,
    ),
  );
  return modelVersion;
}

// One resident worker process per pair. The worker is strictly sequential, so
// pair-level CPU load is bounded by construction; cross-pair fan-out is
// bounded by WORKERS.
function spawnWorker(pair, log) {
  const entry = state.pairs.get(pair);
  if (!entry) return;
  const cfg = path.join(MODEL_DIR, pair, "config.yml");
  const child = spawn(WORKER_BIN, ["--model-config-paths", cfg, "--log-level", "error"], {
    stdio: ["pipe", "pipe", "pipe"],
  });
  entry.worker = child;
  entry.buffer = Buffer.alloc(0);
  // requests racing a worker that just died would emit EPIPE on stdin —
  // the exit handler already fails their pending entries
  child.stdin.on("error", () => {});
  // a worker that stays up for a while proves the host is not thrashing —
  // reset the crash backoff
  if (entry.settleTimer) clearTimeout(entry.settleTimer);
  entry.settleTimer = setTimeout(() => {
    entry.exitStreak = 0;
  }, WORKER_SETTLE_MS * 8);
  child.stdout.on("data", (chunk) => {
    entry.buffer = Buffer.concat([entry.buffer, chunk]);
    let idx;
    while ((idx = entry.buffer.indexOf(0x0a)) >= 0) {
      const line = entry.buffer.slice(0, idx).toString("utf8").trim();
      entry.buffer = entry.buffer.slice(idx + 1);
      const resolve = entry.pending.shift();
      if (!resolve) continue;
      try {
        resolve(Buffer.from(line, "base64").toString("utf8"));
      } catch {
        resolve(null);
      }
    }
  });
  child.stderr.on("data", (chunk) => {
    const text = chunk.toString().trim();
    // the worker only emits fixed engine error markers (never source text) —
    // surface them in the container log, they are the crash reason
    if (text) {
      entry.lastError = text;
      log(`worker ${pair} stderr: ${text}`);
    }
  });
  child.on("error", (err) => {
    // spawn failures (binary missing/not executable): 'exit' never fires
    entry.worker = null;
    entry.lastError = `worker spawn failed: ${err.message}`;
    log(`worker ${pair} spawn failed: ${err.message}`);
  });
  child.on("exit", (code, signal) => {
    entry.worker = null;
    if (entry.settleTimer) clearTimeout(entry.settleTimer);
    for (const resolve of entry.pending.splice(0)) resolve(null);
    if (!entry.stopping) {
      const stderr = entry.lastError; // any engine error marker the worker printed
      entry.exitStreak = (entry.exitStreak || 0) + 1;
      entry.lastError = signal ? `worker killed by ${signal}` : `worker exited (code ${code})`;
      const delay = Math.min(WORKER_RESTART_MS * entry.exitStreak, 15000);
      let why = "";
      if (signal === "SIGKILL") why = " (out of memory — reduce TRANSLATION_LANGS, set TRANSLATION_ARCH=tiny, or add swap)";
      else if (signal) why = stderr ? ` (${signal}: ${stderr.slice(0, 300)})` : ` (${signal} — engine crashed, no stderr)`;
      log(`worker ${pair} ${entry.lastError} — restarting in ${delay}ms${why}`);
      setTimeout(() => spawnWorker(pair, log), delay);
    }
  });
  log(`worker ${pair} started`);
}

function registerPair(pair, info, log) {
  const [from, to] = splitPair(pair);
  state.pairs.set(pair, {
    from,
    to,
    modelVersion: info.modelVersion,
    architecture: info.architecture,
    releaseStatus: info.releaseStatus,
    worker: null,
    pending: [],
    buffer: Buffer.alloc(0),
    stopping: false,
    lastError: null,
    exitStreak: 0,
  });
  state.phase = state.phase === "starting" ? "loading" : state.phase;
  // spawned later, one pair at a time (see startWorkersSequentially)
}

// spawn one worker per registered pair, waiting for each model to settle
// before starting the next so peak startup memory stays at ~one model
async function startWorkersSequentially(pairs, log) {
  for (const pair of pairs) {
    if (!state.pairs.has(pair)) continue;
    spawnWorker(pair, log);
    await sleep(WORKER_SETTLE_MS);
  }
}

async function loadModels(log) {
  // Cached manifests first: an offline restart must not need the registry.
  const required = langs.map((l) => `${l}-${TARGET}`);
  const missing = [];
  const unavailable = new Set(); // no registry entry at all
  const registry = await getRegistry();
  if (!registry) {
    state.lastError = `registry unreachable (${registryError}) — using cached models only`;
    log(state.lastError);
  }

  for (const pair of required) {
    const dir = path.join(MODEL_DIR, pair);
    repairMisnamedGz(dir);
    const registryModel = registry ? pickModel(registry, pair.split("-")[0], TARGET) : null;
    if (!registryModel) {
      // no registry entry for this pair (or registry unreachable): fall back to
      // a complete cached manifest so offline restarts still work
      if (manifestUsable(dir, registry ? { files: { model: { path: "*" } } } : null)) {
        const m = JSON.parse(fs.readFileSync(manifestPath(dir), "utf8"));
        registerPair(pair, m, log);
        continue;
      }
      if (registry) unavailable.add(pair);
      missing.push(pair);
      continue;
    }
    if (manifestUsable(dir, registryModel)) {
      const m = JSON.parse(fs.readFileSync(manifestPath(dir), "utf8"));
      registerPair(pair, m, log);
      continue;
    }
    missing.push(pair);
  }

  if (missing.length && registry) {
    state.phase = "downloading";
    for (const pair of missing) {
      const from = pair.split("-")[0];
      const registryModel = pickModel(registry, from, TARGET);
      if (!registryModel) {
        log(`no model in the Mozilla registry for ${pair} — pair stays unavailable`);
        unavailable.add(pair);
        continue;
      }
      try {
        const modelVersion = await downloadPair(from, TARGET, registry, registryModel, log);
        registerPair(pair, {
          modelVersion,
          architecture: registryModel.architecture,
          releaseStatus: registryModel.releaseStatus,
        }, log);
      } catch (e) {
        state.lastError = `download failed for ${pair}: ${e.message}`;
        log(state.lastError);
      }
    }
  }

  state.phase = "loading";
  await startWorkersSequentially(required.filter((p) => state.pairs.has(p)), log);

  // readiness: every required pair either has a live worker or is permanently
  // unavailable (no registry entry / download failed). Workers load their model
  // asynchronously; give them up to 5 minutes. Lazily loaded pairs may also be
  // resident by now — readiness only judges the required set.
  const deadline = Date.now() + 300000;
  while (Date.now() < deadline) {
    const pending = required.filter((p) => {
      const e = state.pairs.get(p);
      return !e || (!e.worker && !unavailable.has(p) && !e.lastError);
    });
    if (!pending.length) break;
    await sleep(500);
  }
  const readyRequired = required.filter((p) => state.pairs.get(p)?.worker);
  state.phase = readyRequired.length === required.length ? "ready" : "degraded";
  log(
    `model loading complete: ${readyRequired.length}/${required.length} pairs ready` +
      (state.phase === "degraded" ? ` — unavailable: ${required.filter((p) => !readyRequired.includes(p)).join(", ")}` : ""),
  );
}

function translateOnPair(pair, text) {
  const entry = state.pairs.get(pair);
  if (!entry || !entry.worker) {
    return Promise.reject(Object.assign(new Error("pair not ready"), { code: "model_not_ready" }));
  }
  return new Promise((resolve, reject) => {
    let settled = false;
    const done = (result) => {
      if (settled) return;
      settled = true;
      if (result === null) reject(Object.assign(new Error("inference failed"), { code: "inference_failed" }));
      else resolve(result);
    };
    entry.pending.push(done);
    entry.worker.stdin.write(Buffer.from(text, "utf8").toString("base64") + "\n");
    setTimeout(() => {
      if (settled) return;
      settled = true;
      // keep the pending tombstone: the worker answers strictly in request
      // order, so its eventual line must be consumed by THIS slot — splicing
      // it would shift every later response onto the wrong request. Kill the
      // (wedged or over-slow) worker instead; the exit handler fails the
      // remaining pending requests and respawns a fresh one.
      entry.worker?.kill("SIGKILL");
      reject(Object.assign(new Error("translation timed out"), { code: "timeout" }));
    }, TRANSLATE_TIMEOUT_MS);
  });
}

let inFlight = 0;
const waiters = [];
async function acquireSlot() {
  if (inFlight < WORKERS) {
    inFlight++;
    return;
  }
  await new Promise((resolve) => waiters.push(resolve));
  inFlight++;
}
function releaseSlot() {
  inFlight--;
  waiters.shift()?.();
}

function send(res, status, body) {
  const data = JSON.stringify(body);
  res.writeHead(status, { "content-type": "application/json" });
  res.end(data);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (c) => {
      size += c.length;
      if (size > 100000) {
        reject(Object.assign(new Error("body too large"), { code: "malformed_request" }));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", () => reject(Object.assign(new Error("body read failed"), { code: "malformed_request" })));
  });
}

const httpServer = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://internal");
  try {
    if (req.method === "GET" && url.pathname === "/health") {
      return send(res, 200, {
        status: state.phase === "degraded" ? "degraded" : "ok",
        phase: state.phase,
        uptimeS: Math.round((Date.now() - state.startedAt) / 1000),
        lastError: state.lastError,
        engine: `${ENGINE} ${ENGINE_VERSION}`,
        requiredLanguages: langs,
        residentPairs: state.pairs.size,
        maxPairs: MAX_PAIRS,
        pairsReady: [...state.pairs.keys()].filter((p) => state.pairs.get(p).worker).length,
      });
    }

    if (req.method === "GET" && url.pathname === "/ready") {
      const required = langs.map((l) => `${l}-${TARGET}`);
      const readyPairs = [...state.pairs.keys()].filter((p) => state.pairs.get(p).worker);
      const missing = required.filter((p) => !state.pairs.get(p)?.worker);
      const allReady = isServiceReady(required, state.pairs);
      return send(res, allReady ? 200 : 503, {
        ready: allReady,
        phase: state.phase,
        readyPairs,
        missing,
      });
    }

    if (req.method === "GET" && url.pathname === "/v1/languages") {
      return send(res, 200, {
        engine: ENGINE,
        engineVersion: ENGINE_VERSION,
        registryRevision: REGISTRY_REVISION || null,
        target: TARGET,
        pairs: [...state.pairs.entries()].map(([pair, e]) => ({
          from: e.from,
          to: e.to,
          architecture: e.architecture,
          releaseStatus: e.releaseStatus,
          modelVersion: e.modelVersion,
          ready: Boolean(e.worker),
        })),
        // pairs whose on-demand load failed for a persistent reason (no model
        // in the registry, resident pair limit, download failure) — lets the
        // app distinguish "unsupported" from "supported but not loaded yet"
        unavailable: [...lazyFailed.entries()].map(([pair, f]) => ({
          pair,
          reason: f.reason,
          at: f.at,
        })),
      });
    }

    if (req.method === "POST" && url.pathname === "/v1/translate") {
      let body;
      try {
        body = JSON.parse(await readBody(req));
      } catch {
        return send(res, 400, { error: { code: "malformed_request", message: "body must be valid JSON" } });
      }
      const from = String(body.from ?? "").trim().toLowerCase();
      const to = String(body.to ?? TARGET).trim().toLowerCase();
      const text = typeof body.text === "string" ? body.text : "";
      if (!from || !to || !text.trim()) {
        return send(res, 400, {
          error: { code: "malformed_request", message: "from, to and a non-empty text are required" },
        });
      }
      if (from === to) {
        return send(res, 200, { result: text });
      }
      if (!/^[a-z]{2,3}(-[a-z0-9]{2,8})?$/.test(from) || !/^[a-z]{2,3}(-[a-z0-9]{2,8})?$/.test(to)) {
        return send(res, 400, { error: { code: "malformed_request", message: "invalid language code" } });
      }
      const pair = `${from}-${to}`;
      const entry = state.pairs.get(pair);
      if (!entry) {
        // pairs outside TRANSLATION_LANGS load on demand: start the background
        // download and answer transiently — the app's retry schedule picks the
        // pair up once the model is resident. Any directional pair the Mozilla
        // registry offers can be loaded this way (visitor-selected UI targets
        // are not limited to the configured default target).
        if (!LAZY_LOAD) {
          return send(res, 404, {
            error: { code: "unsupported_pair", message: `no model loaded for ${from}-${to}` },
          });
        }
        const blocked = await lazyBlockedReason(pair);
        if (blocked) {
          return send(res, 404, {
            error: { code: "unsupported_pair", message: `cannot load a model for ${from}-${to}: ${blocked}` },
          });
        }
        startLazyPair(pair, log);
        return send(res, 503, {
          error: {
            code: "model_loading",
            message: `model for ${from}-${to} is being downloaded and loaded — retry shortly`,
          },
        });
      }
      await acquireSlot();
      try {
        const result = await translateOnPair(pair, text.slice(0, MAX_TEXT));
        state.translationsServed++;
        return send(res, 200, { result });
      } catch (e) {
        return send(res, e.code === "model_not_ready" ? 503 : 500, {
          error: {
            code: e.code || "inference_failed",
            message:
              e.code === "timeout"
                ? "translation timed out — the worker was restarted"
                : state.pairs.get(pair)?.lastError || "the translation worker failed",
          },
        });
      } finally {
        releaseSlot();
      }
    }

    send(res, 404, { error: { code: "not_found", message: "unknown endpoint" } });
  } catch (e) {
    send(res, 500, { error: { code: "internal_error", message: "unexpected service error" } });
  }
});

const log = (line) => console.log(`[bergamot] ${line}`);
httpServer.listen(PORT, () => log(`listening on :${PORT} (internal only)`));
const boot = loadModels(log).catch((e) => {
  state.lastError = e.message;
  log(`model load failed: ${e.message}`);
  state.phase = "degraded";
});
// lazy loads queue behind startup so the pair cap sees the required pairs and
// a lazy worker spawn never overlaps a startup one
lazyChain = boot.then(() => {});
