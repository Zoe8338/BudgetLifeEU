// Durable background-job runner for the admin dashboard.
//
// Every job gets a JobRun row in the database (status, timestamps, summary,
// safe error) and execution is gated by a small set of JobLock lease rows
// (one per slot), so the "max N concurrent jobs" rule survives container
// restarts and holds across multiple app replicas — unlike the previous
// process-local globalThis status.
//
// Cancellation is cooperative first: cancelling sets cancelRequestedAt on the
// JobRun row and flips an in-process flag that job functions poll through
// their shouldStop checkpoints (per country / product / chunk loops). The
// job stops at the next checkpoint, the partial result is kept as the run
// detail and the status becomes "cancelled".
//
// Because a checkpoint can be a long way off (or never arrive when a job is
// hung inside a slow fetch), every cancel escalates to a FORCE cancel: if the
// run is still "running" FORCE_CANCEL_MS after the request, the row is
// hard-closed, its slot lease is released and the late-completing zombie job
// can no longer overwrite the row (its completion writes only apply while the
// row is still "running").
import { randomUUID } from "node:crypto";
import { prisma } from "./db";

export const JOB_STALE_MS = 6 * 3600 * 1000;
export const MAX_CONCURRENT_JOBS = Math.max(1, Number(process.env.MAX_CONCURRENT_JOBS || 4));
const MAX_TEXT = 4000;
// live progress lines shown next to the cancel button while a job runs
const PROGRESS_LINES = 6;
const PROGRESS_WRITE_MS = 1500;

const g = globalThis as unknown as {
  __budgetlifeJobCancels?: Map<string, { cancelled: boolean }>;
  __budgetlifeForceCancels?: Map<string, ReturnType<typeof setTimeout>>;
};
const cancels: Map<string, { cancelled: boolean }> = (g.__budgetlifeJobCancels ??= new Map());
const forceTimers: Map<string, ReturnType<typeof setTimeout>> = (g.__budgetlifeForceCancels ??= new Map());

// grace period a cancelled job gets to reach its next checkpoint before it is
// force-closed; healthy jobs stop well inside it
export const FORCE_CANCEL_MS = 30_000;

export type JobHandle = {
  cancelled: () => boolean;
  // appends a line to the run's live progress (last few lines are shown in
  // the admin UI while the job runs); silently ignored after completion
  progress: (line: string) => void;
  // structured live state for crawl jobs (counters, current operation, recent
  // activity): JSON-serialised throttled into JobRun.crawlState so the admin
  // Jobs tab can render product-level progress that survives page refreshes
  progressState: (state: Record<string, unknown>) => void;
};

export type JobStatus = {
  id: string;
  name: string;
  type: string;
  scope: string | null;
  requestedBy: string | null;
  status: "running" | "cancelling" | "succeeded" | "failed" | "cancelled";
  startedAt: Date;
  finishedAt: Date | null;
  detail: string | null;
  error: string | null;
  progress: string | null;
  // JSON snapshot of structured crawl state (crawler jobs only)
  crawlState: string | null;
  stale: boolean;
};

function clip(s: string | null | undefined, max = MAX_TEXT): string | null {
  const t = (s ?? "").trim();
  return t ? t.slice(0, max) : null;
}

// Runs older than JOB_STALE_MS with no completion are from a crashed/replaced
// process — mark them failed so the locks can be taken again and the UI doesn't
// show an eternal "running" job. Runs whose cancel request is older than the
// force-cancel grace period are hard-closed for the same reason. Either way,
// slot leases pointing at runs that are no longer "running" are released.
export async function recoverStaleRuns(): Promise<void> {
  const cutoff = new Date(Date.now() - JOB_STALE_MS);
  const cancelCutoff = new Date(Date.now() - FORCE_CANCEL_MS);
  await prisma.jobRun.updateMany({
    where: { status: "running", cancelRequestedAt: { lt: cancelCutoff } },
    data: {
      status: "cancelled",
      finishedAt: new Date(),
      error: `force-cancelled — the job ignored its cancel checkpoint for ${Math.round(FORCE_CANCEL_MS / 1000)}s`,
    },
  }).catch(() => null);
  await prisma.jobRun.updateMany({
    where: { status: "running", cancelRequestedAt: null, startedAt: { lt: cutoff } },
    data: {
      status: "failed",
      finishedAt: new Date(),
      error: "stale run recovered — the process restarted or the job crashed before finishing",
    },
  }).catch(() => null);
  const alive = await prisma.jobRun.findMany({ where: { status: "running" }, select: { id: true } });
  await prisma.jobLock.updateMany({
    where: { runId: { not: null, notIn: alive.map((r) => r.id) } },
    data: { runId: null, takenAt: null },
  }).catch(() => null);
}

export function jobRunningInProcess(): boolean {
  return cancels.size > 0;
}

// In-memory progress ring buffer per running job + throttled flushes to the
// JobRun.progress column, so the admin UI can show what a job is doing right
// now without the job functions having to manage persistence themselves.
type ProgressBuf = { lines: string[]; lastWrite: number; timer: ReturnType<typeof setTimeout> | null };
const g2 = globalThis as unknown as { __budgetlifeJobProgress?: Map<string, ProgressBuf> };
const progressBufs: Map<string, ProgressBuf> = (g2.__budgetlifeJobProgress ??= new Map());

function flushProgress(runId: string): void {
  const buf = progressBufs.get(runId);
  if (!buf) return;
  buf.lastWrite = Date.now();
  buf.timer = null;
  const text = buf.lines.length ? buf.lines.join("\n") : null;
  void prisma.jobRun.update({ where: { id: runId }, data: { progress: text } }).catch(() => null);
}

function makeProgress(runId: string): (line: string) => void {
  const buf: ProgressBuf = { lines: [], lastWrite: 0, timer: null };
  progressBufs.set(runId, buf);
  return (line: string) => {
    const t = line.trim();
    if (!t) return;
    buf.lines.push(t.slice(0, 200));
    while (buf.lines.length > PROGRESS_LINES) buf.lines.shift();
    if (buf.timer) return;
    const wait = Math.max(0, PROGRESS_WRITE_MS - (Date.now() - buf.lastWrite));
    buf.timer = setTimeout(() => flushProgress(runId), wait);
  };
}

function stopProgress(runId: string): void {
  const buf = progressBufs.get(runId);
  if (buf?.timer) clearTimeout(buf.timer);
  progressBufs.delete(runId);
  const sbuf = stateBufs.get(runId);
  if (sbuf?.timer) clearTimeout(sbuf.timer);
  stateBufs.delete(runId);
  // final flush clears the live lines; the finished run shows detail/error
  void prisma.jobRun.update({ where: { id: runId }, data: { progress: null, crawlState: null } }).catch(() => null);
}

// Throttled structured-state persistence: the crawler reports a full state
// snapshot (counters + recent activity); it is stored as JSON in
// JobRun.crawlState, refreshed at most every PROGRESS_WRITE_MS so a
// product-per-second crawl does not turn into a DB write storm.
type StateBuf = { last: string; lastWrite: number; timer: ReturnType<typeof setTimeout> | null };
const g3 = globalThis as unknown as { __budgetlifeJobState?: Map<string, StateBuf> };
const stateBufs: Map<string, StateBuf> = (g3.__budgetlifeJobState ??= new Map());

function flushState(runId: string): void {
  const buf = stateBufs.get(runId);
  if (!buf) return;
  buf.lastWrite = Date.now();
  buf.timer = null;
  void prisma.jobRun.update({ where: { id: runId }, data: { crawlState: buf.last } }).catch(() => null);
}

function makeProgressState(runId: string): (state: Record<string, unknown>) => void {
  const buf: StateBuf = { last: "", lastWrite: 0, timer: null };
  stateBufs.set(runId, buf);
  return (state) => {
    try {
      buf.last = JSON.stringify(state);
    } catch {
      return; // non-serialisable state must never break the job
    }
    if (buf.timer) return;
    const wait = Math.max(0, PROGRESS_WRITE_MS - (Date.now() - buf.lastWrite));
    buf.timer = setTimeout(() => flushState(runId), wait);
  };
}

// Tries to take one of the job-slot leases. Returns null when all slots are
// busy; otherwise the caller must run the job and finish with the returned
// release function.
async function acquireJobSlot(runId: string): Promise<(() => Promise<void>) | null> {
  for (let i = 0; i < MAX_CONCURRENT_JOBS; i++) {
    const key = `admin-${i}`;
    await prisma.jobLock.upsert({ where: { key }, create: { key }, update: {} }).catch(() => null);
    const taken = await prisma.jobLock.updateMany({
      where: { key, runId: null },
      data: { runId, takenAt: new Date() },
    });
    if (taken.count > 0) {
      return async () => {
        await prisma.jobLock.updateMany({ where: { key, runId }, data: { runId: null, takenAt: null } }).catch(() => null);
      };
    }
  }
  return null;
}

// Hard-closes a still-running row: cancelled + slot lease released. Safe to
// call repeatedly — it only applies while the row is still "running", so a
// job that finished (or was already closed) in the meantime is untouched.
export async function forceCancel(runId: string): Promise<void> {
  const res = await prisma.jobRun
    .updateMany({
      where: { id: runId, status: "running" },
      data: {
        status: "cancelled",
        finishedAt: new Date(),
        error: `force-cancelled — the job did not reach a cancel checkpoint within ${Math.round(FORCE_CANCEL_MS / 1000)}s; its slot was released`,
      },
    })
    .catch(() => null);
  if (res && res.count > 0) {
    await prisma.jobLock.updateMany({ where: { runId }, data: { runId: null, takenAt: null } }).catch(() => null);
  }
  cancels.delete(runId);
}

function scheduleForceCancel(runId: string): void {
  if (forceTimers.has(runId)) return;
  const t = setTimeout(() => {
    forceTimers.delete(runId);
    void forceCancel(runId);
  }, FORCE_CANCEL_MS);
  t.unref?.();
  forceTimers.set(runId, t);
}

// Cancels a running job: cooperatively first (the job stops at its next
// checkpoint), and force-closed after the grace period if it never reaches one.
// Returns false when the run is not in a cancellable state.
export async function requestCancel(runId: string): Promise<boolean> {
  const run = await prisma.jobRun.findUnique({ where: { id: runId } }).catch(() => null);
  if (!run || run.status !== "running") return false;
  const entry = cancels.get(runId);
  if (entry) entry.cancelled = true;
  await prisma.jobRun.update({ where: { id: runId }, data: { cancelRequestedAt: new Date() } }).catch(() => null);
  scheduleForceCancel(runId);
  return true;
}

// Starts a job durably: records it in the DB, runs it in the background and
// updates the row on completion. Returns false (without starting anything)
// when every job slot is busy.
export async function startAdminJob(opts: {
  name: string;
  type: string;
  scope?: string | null;
  requestedBy?: string | null;
  fn: (job: JobHandle) => Promise<string>;
}): Promise<boolean> {
  const runId = randomUUID();
  await recoverStaleRuns();
  const release = await acquireJobSlot(runId);
  if (!release) return false;
  const entry = { cancelled: false };
  cancels.set(runId, entry);
  const report = makeProgress(runId);
  const reportState = makeProgressState(runId);
  await prisma.jobRun.create({
    data: {
      id: runId,
      type: opts.type,
      name: opts.name,
      scope: opts.scope ?? null,
      requestedBy: opts.requestedBy ?? null,
      status: "running",
    },
  }).catch(async () => {
    await release();
    cancels.delete(runId);
    throw new Error("Could not record the job run in the database");
  });
  void (async () => {
    try {
      const detail = clip(await opts.fn({ cancelled: () => entry.cancelled, progress: report, progressState: reportState }));
      // a cross-replica cancel would not flip the process-local flag, so
      // re-read the row once at completion
      const row = await prisma.jobRun.findUnique({ where: { id: runId }, select: { cancelRequestedAt: true } }).catch(() => null);
      const wasCancelled = entry.cancelled || !!row?.cancelRequestedAt;
      // guarded: only applies while the row is still "running", so a
      // force-closed zombie cannot resurrect its JobRun row
      await prisma.jobRun.updateMany({
        where: { id: runId, status: "running" },
        data: {
          status: wasCancelled ? "cancelled" : "succeeded",
          finishedAt: new Date(),
          detail: wasCancelled && detail ? `${detail}\n(cancelled — partial result)` : detail,
        },
      }).catch(() => null);
    } catch (err) {
      const row = await prisma.jobRun.findUnique({ where: { id: runId }, select: { cancelRequestedAt: true } }).catch(() => null);
      const wasCancelled = entry.cancelled || !!row?.cancelRequestedAt;
      // guarded: only applies while the row is still "running", so a
      // force-closed zombie cannot resurrect its JobRun row
      await prisma.jobRun.updateMany({
        where: { id: runId, status: "running" },
        data: {
          status: wasCancelled ? "cancelled" : "failed",
          finishedAt: new Date(),
          error: wasCancelled
            ? "cancelled"
            : clip(err instanceof Error ? err.message : String(err), 1000),
        },
      }).catch(() => null);
    } finally {
      stopProgress(runId);
      await release();
      cancels.delete(runId);
    }
  })();
  return true;
}

function toStatus(r: {
  id: string;
  type: string;
  name: string;
  scope: string | null;
  requestedBy: string | null;
  status: string;
  cancelRequestedAt: Date | null;
  startedAt: Date;
  finishedAt: Date | null;
  detail: string | null;
  error: string | null;
  progress?: string | null;
  crawlState?: string | null;
}): JobStatus {
  const running = r.status === "running";
  return {
    ...r,
    status: r.status === "succeeded" ? "succeeded" : r.status === "failed" ? "failed" : r.status === "cancelled" ? "cancelled" : running && r.cancelRequestedAt ? "cancelling" : "running",
    progress: r.progress ?? null,
    crawlState: r.crawlState ?? null,
    stale: running && Date.now() - r.startedAt.getTime() > JOB_STALE_MS,
  };
}

export async function readJobStatus(): Promise<JobStatus | null> {
  const run = await prisma.jobRun.findFirst({ orderBy: { startedAt: "desc" } }).catch(() => null);
  return run ? toStatus(run) : null;
}

export async function recentJobRuns(limit = 10): Promise<JobStatus[]> {
  const rows = await prisma.jobRun.findMany({ orderBy: { startedAt: "desc" }, take: Math.min(limit, 50) }).catch(() => []);
  return rows.map(toStatus);
}

// Numbered-pages history for the admin Jobs tab: newest runs first, one page
// of `pageSize` runs at a time.
export async function pagedJobRuns(
  page: number,
  pageSize: number,
): Promise<{ runs: JobStatus[]; total: number; page: number; totalPages: number }> {
  const total = await prisma.jobRun.count().catch(() => 0);
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const current = Math.min(Math.max(1, page), totalPages);
  const rows =
    total === 0
      ? []
      : await prisma.jobRun
          .findMany({ orderBy: { startedAt: "desc" }, skip: (current - 1) * pageSize, take: pageSize })
          .catch(() => []);
  return { runs: rows.map(toStatus), total, page: current, totalPages };
}
