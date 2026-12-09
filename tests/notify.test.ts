import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import { PrismaClient } from "@prisma/client";

// Notification delivery tests: the independent worker semantics — per-channel
// email/WhatsApp delivery states, retry bookkeeping with exponential backoff,
// atomic claims (no duplicate sends under concurrency) and legacy-row pickup —
// run against a throwaway SQLite database (test.db, reset by `npm run test:db`)
// with both senders and the clock replaced by mocks. No country crawl is
// involved: delivery must work with the crawler entirely out of the picture.

// Block ALL outbound network for the whole process: the delivery pipeline must
// be driven exclusively by the injected sender mocks.
const realFetch = globalThis.fetch;
(globalThis as { fetch: typeof fetch }).fetch = (async (input: RequestInfo | URL) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
  if (url.startsWith("http://127.0.0.1") || url.startsWith("http://localhost")) return realFetch(input);
  throw new Error("network disabled in notify tests");
}) as typeof fetch;

// Keep auth self-contained (no data/auth-secret file writes) in tests.
process.env.AUTH_SECRET = "notify-test-secret";

import { deliverPendingNotifications, type DeliveryDeps } from "../src/lib/notify.ts";
import { runNotificationDeliveryPass } from "../src/lib/scheduler.ts";
import { encryptSecret } from "../src/lib/auth.ts";

const prisma = new PrismaClient();
const EMAIL_PREFIX = "notify-test-";
const NOISE_RETRY = new Date("2099-01-01T00:00:00Z");
let userSeq = 0;

type EmailCall = { to: string; subject: string };
type WaCall = { phone: string; key: string; text: string };

function harness(opts?: {
  emailResult?: () => { ok: boolean; error?: string };
  whatsappResult?: () => { ok: boolean; error?: string };
  emailDelayMs?: number;
}) {
  const emailCalls: EmailCall[] = [];
  const waCalls: WaCall[] = [];
  let clock = new Date("2026-02-03T12:00:00Z");
  const deps: DeliveryDeps = {
    now: () => new Date(clock.getTime()),
    sendEmail: async (to, subject) => {
      if (opts?.emailDelayMs) await new Promise((r) => setTimeout(r, opts.emailDelayMs));
      emailCalls.push({ to, subject });
      return opts?.emailResult ? opts.emailResult() : { ok: true };
    },
    sendWhatsapp: async (phone, key, text) => {
      waCalls.push({ phone, key, text });
      return opts?.whatsappResult ? opts.whatsappResult() : { ok: true };
    },
  };
  return {
    deps,
    emailCalls,
    waCalls,
    advance: (ms: number) => { clock = new Date(clock.getTime() + ms); },
    time: () => new Date(clock.getTime()),
  };
}

// Each test gets its own user; leftover rows from earlier tests are pushed out
// of the selection window so every test observes exactly its own notification.
async function setup(opts?: { whatsapp?: boolean }) {
  await prisma.notification.updateMany({
    where: {},
    data: { emailNextRetryAt: NOISE_RETRY, whatsappNextRetryAt: NOISE_RETRY },
  });
  userSeq++;
  const email = `${EMAIL_PREFIX}${userSeq}@example.com`;
  const user = await prisma.user.create({
    data: {
      email,
      notifyEmail: true,
      notifyWhatsapp: !!opts?.whatsapp,
      ...(opts?.whatsapp ? { whatsappPhone: "+1555000111", whatsappKey: encryptSecret("wa-test-key") } : {}),
    },
  });
  return { user };
}

async function makeNotification(userId: number, data: Partial<{ viaEmail: boolean; viaWhatsapp: boolean; title: string; message: string }>) {
  return prisma.notification.create({
    data: {
      userId,
      title: data.title ?? "Parkside drill",
      message: data.message ?? "Price drop in DE: 39.99 → 19.99 EUR",
      viaEmail: data.viaEmail ?? true,
      viaWhatsapp: data.viaWhatsapp ?? false,
    },
  });
}

before(async () => {
  await prisma.notification.deleteMany({ where: { user: { email: { startsWith: EMAIL_PREFIX } } } });
  await prisma.user.deleteMany({ where: { email: { startsWith: EMAIL_PREFIX } } });
});

after(async () => {
  await prisma.notification.deleteMany({ where: { user: { email: { startsWith: EMAIL_PREFIX } } } });
  await prisma.user.deleteMany({ where: { email: { startsWith: EMAIL_PREFIX } } });
  await prisma.$disconnect();
});

describe("notification delivery worker", () => {
  test("1. pending email notification is delivered without a country crawl", async () => {
    const { user } = await setup();
    const n = await makeNotification(user.id, { viaEmail: true, viaWhatsapp: false });
    const h = harness();
    const res = await deliverPendingNotifications(h.deps);
    assert.equal(res.processed, 1);
    assert.equal(res.sent, 1);
    assert.equal(res.failed, 0);
    assert.equal(h.emailCalls.length, 1);
    assert.equal(h.emailCalls[0].to, user.email);
    const row = await prisma.notification.findUnique({ where: { id: n.id } });
    assert.equal(row?.emailed, true);
    assert.equal(row?.emailAttempts, 1);
    assert.equal(row?.lastEmailError, null);
    assert.equal(row?.emailNextRetryAt, null);
  });

  test("2. pending notification is delivered while a country crawl is running", async () => {
    const { user } = await setup();
    const n = await makeNotification(user.id, { viaEmail: true });
    let crawlDone = false;
    const slowCrawl = (async () => {
      await new Promise((r) => setTimeout(r, 2000));
      crawlDone = true;
    })();
    const h = harness();
    const res = await deliverPendingNotifications(h.deps);
    const deliveredWhileCrawlRunning = !crawlDone;
    await slowCrawl;
    assert.ok(deliveredWhileCrawlRunning, "delivery must complete while the crawl is still running");
    assert.equal(res.processed, 1);
    const row = await prisma.notification.findUnique({ where: { id: n.id } });
    assert.equal(row?.emailed, true);
  });

  test("3. email failure is recorded and retried with backoff (no rapid retries)", async () => {
    const { user } = await setup();
    const n = await makeNotification(user.id, { viaEmail: true });
    const h = harness({ emailResult: () => ({ ok: false, error: "SMTP: connection refused" }) });

    const first = await deliverPendingNotifications(h.deps);
    assert.equal(first.failed, 1);
    let row = await prisma.notification.findUnique({ where: { id: n.id } });
    assert.equal(row?.emailed, false);
    assert.equal(row?.emailAttempts, 1);
    assert.equal(row?.lastEmailError, "SMTP: connection refused");
    assert.ok(row?.lastEmailAttemptAt);
    const retryAt = row?.emailNextRetryAt?.getTime() ?? 0;
    assert.ok(retryAt > h.time().getTime(), "next retry must be in the future");

    h.advance(1000);
    const second = await deliverPendingNotifications(h.deps);
    assert.equal(second.processed, 0, "must not retry before the backoff elapses");
    assert.equal(h.emailCalls.length, 1);

    h.advance(10 * 60 * 1000);
    const third = await deliverPendingNotifications(h.deps);
    assert.equal(third.processed, 1);
    assert.equal(h.emailCalls.length, 2);
    row = await prisma.notification.findUnique({ where: { id: n.id } });
    assert.equal(row?.emailAttempts, 2);
  });

  test("5. successful email is not resent", async () => {
    const { user } = await setup();
    const n = await makeNotification(user.id, { viaEmail: true });
    const h = harness();
    await deliverPendingNotifications(h.deps);
    h.advance(60 * 60 * 1000);
    const again = await deliverPendingNotifications(h.deps);
    assert.equal(again.processed, 0);
    assert.equal(h.emailCalls.length, 1);
    const row = await prisma.notification.findUnique({ where: { id: n.id } });
    assert.equal(row?.emailed, true);
    assert.equal(row?.emailAttempts, 1);
  });

  test("6. failed WhatsApp is retried even when email succeeded", async () => {
    const { user } = await setup({ whatsapp: true });
    const n = await makeNotification(user.id, { viaEmail: true, viaWhatsapp: true });
    let waFail = true;
    const h = harness({
      whatsappResult: () => (waFail ? { ok: false, error: "CallMeBot: HTTP 500" } : { ok: true }),
    });
    const first = await deliverPendingNotifications(h.deps);
    assert.equal(first.sent, 1);
    assert.equal(first.failed, 1);
    let row = await prisma.notification.findUnique({ where: { id: n.id } });
    assert.equal(row?.emailed, true, "email success must not be blocked by WhatsApp failure");
    assert.equal(row?.whatsapp, false);
    assert.equal(row?.whatsappAttempts, 1);
    assert.equal(row?.lastWhatsappError, "CallMeBot: HTTP 500");

    h.advance(10 * 60 * 1000);
    waFail = false;
    const second = await deliverPendingNotifications(h.deps);
    assert.equal(second.processed, 1);
    assert.equal(h.emailCalls.length, 1, "email must not be resent on the retry pass");
    assert.equal(h.waCalls.length, 2);
    row = await prisma.notification.findUnique({ where: { id: n.id } });
    assert.equal(row?.whatsapp, true);
    assert.equal(row?.emailAttempts, 1, "email attempts unchanged");
  });

  test("7. failed email is retried even when WhatsApp succeeded", async () => {
    const { user } = await setup({ whatsapp: true });
    const n = await makeNotification(user.id, { viaEmail: true, viaWhatsapp: true });
    let emailFail = true;
    const h = harness({
      emailResult: () => (emailFail ? { ok: false, error: "SMTP: timeout" } : { ok: true }),
    });
    const first = await deliverPendingNotifications(h.deps);
    assert.equal(first.sent, 1);
    assert.equal(first.failed, 1);
    let row = await prisma.notification.findUnique({ where: { id: n.id } });
    assert.equal(row?.whatsapp, true, "WhatsApp success must not be blocked by email failure");
    assert.equal(row?.emailed, false);

    h.advance(10 * 60 * 1000);
    emailFail = false;
    const second = await deliverPendingNotifications(h.deps);
    assert.equal(second.processed, 1);
    assert.equal(h.waCalls.length, 1, "WhatsApp must not be resent on the retry pass");
    assert.equal(h.emailCalls.length, 2);
    row = await prisma.notification.findUnique({ where: { id: n.id } });
    assert.equal(row?.emailed, true);
    assert.equal(row?.whatsappAttempts, 1, "WhatsApp attempts unchanged");
  });

  test("8. both delivery channels succeed independently", async () => {
    const { user } = await setup({ whatsapp: true });
    const n = await makeNotification(user.id, { viaEmail: true, viaWhatsapp: true });
    const h = harness();
    const res = await deliverPendingNotifications(h.deps);
    assert.equal(res.sent, 2);
    assert.equal(res.failed, 0);
    const row = await prisma.notification.findUnique({ where: { id: n.id } });
    assert.equal(row?.emailed, true);
    assert.equal(row?.whatsapp, true);
    assert.equal(row?.emailAttempts, 1);
    assert.equal(row?.whatsappAttempts, 1);
    assert.equal(row?.lastEmailError, null);
    assert.equal(row?.lastWhatsappError, null);
  });

  test("9. multiple worker invocations cannot send the same notification concurrently", async () => {
    const { user } = await setup();
    const n = await makeNotification(user.id, { viaEmail: true });
    const h = harness({ emailDelayMs: 80 });

    const [a, b] = await Promise.all([
      deliverPendingNotifications(h.deps),
      deliverPendingNotifications(h.deps),
    ]);
    assert.equal(a.processed + b.processed, 1, "the second invocation must claim nothing");
    assert.equal(h.emailCalls.length, 1);
    const row = await prisma.notification.findUnique({ where: { id: n.id } });
    assert.equal(row?.emailed, true);
    assert.equal(row?.processing, false, "claim is released after the pass");
    assert.equal(row?.processingAt, null);
  });

  test("9b. scheduler-level delivery pass has its own lock", async () => {
    await setup();
    const h = harness({ emailDelayMs: 60 });
    // The scheduler wrapper only adds the overlap guard and pass logging; the
    // injected senders come from the notify layer. This exercises the guard:
    const first = runNotificationDeliveryPass();
    const second = await runNotificationDeliveryPass();
    assert.equal(second, null, "overlapping pass must be skipped");
    await first;
  });

  test("10. existing legacy pending notifications are processed after deployment", async () => {
    const { user } = await setup({ whatsapp: true });
    // Exact legacy shape produced by the crawler/leaflet jobs before this
    // change: only the channel flags are set, every retry column is at its
    // default (null/0) — these must be picked up without any data migration.
    const legacy = await prisma.notification.create({
      data: {
        userId: user.id,
        title: "SilverCrest kettle",
        message: "Price drop in FR: 29.99 → 14.99 EUR",
        viaEmail: true,
        viaWhatsapp: true,
      },
    });
    const h = harness();
    const res = await deliverPendingNotifications(h.deps);
    assert.ok(res.processed >= 1);
    const row = await prisma.notification.findUnique({ where: { id: legacy.id } });
    assert.equal(row?.emailed, true);
    assert.equal(row?.whatsapp, true);
    assert.equal(row?.processing, false);
  });

  test("10b. a channel that exhausts its attempts stops retrying (admin retry resets it)", async () => {
    const { user } = await setup();
    const n = await makeNotification(user.id, { viaEmail: true });
    const h = harness({ emailResult: () => ({ ok: false, error: "SMTP: mailbox unavailable" }) });
    let res = await deliverPendingNotifications(h.deps);
    assert.equal(res.failed, 1);
    for (let i = 0; i < 9; i++) {
      h.advance(2 * 60 * 60 * 1000);
      res = await deliverPendingNotifications(h.deps);
    }
    assert.equal(h.emailCalls.length, 10, "stops after the attempt cap");
    h.advance(24 * 60 * 60 * 1000);
    const idle = await deliverPendingNotifications(h.deps);
    assert.equal(idle.processed, 0, "no infinite retries");
    const row = await prisma.notification.findUnique({ where: { id: n.id } });
    assert.equal(row?.emailed, false);
    assert.equal(row?.emailAttempts, 10);

    // admin-style reset: clear the channel state and it becomes eligible again
    await prisma.notification.update({
      where: { id: n.id },
      data: { emailed: false, emailAttempts: 0, lastEmailError: null, emailNextRetryAt: null },
    });
    h.advance(60 * 1000);
    const afterReset = await deliverPendingNotifications(h.deps);
    assert.equal(afterReset.processed, 1);
    assert.equal(h.emailCalls.length, 11);
  });
});
