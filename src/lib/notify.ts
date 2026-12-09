import { prisma } from "./db.ts";
import { decryptSecret } from "./auth.ts";
import { sendMailDetailed } from "./mail.ts";
import { siteUrl } from "./site.ts";
import { productAlertEmail, type ProductAlertKind } from "./email/templates.ts";
import { resolveLang } from "./email/i18n.ts";
import { productImageSrcs } from "./images.ts";
import { COUNTRIES } from "./lidl/catalog.ts";
import type { Prisma } from "@prisma/client";

type ChannelResult = { ok: boolean; error?: string };

// Injectable I/O boundary for automated tests: tests swap the email and
// WhatsApp senders (and the clock) so delivery, retries and backoff can be
// driven deterministically without network access.
export type DeliveryDeps = {
  sendEmail?: (to: string, subject: string, text: string, html: string, headers?: Record<string, string>) => Promise<ChannelResult>;
  sendWhatsapp?: (phone: string, key: string, text: string) => Promise<ChannelResult>;
  now?: () => Date;
};

// Retry policy: exponential backoff per channel, capped, with a hard attempt
// limit so a permanently broken channel stops retrying (admin retry resets it).
const MAX_DELIVERY_ATTEMPTS = Number(process.env.NOTIFICATION_MAX_ATTEMPTS || 10);
const RETRY_BASE_MS = Number(process.env.NOTIFICATION_RETRY_BASE_MS || 2 * 60 * 1000);
const RETRY_MAX_MS = Number(process.env.NOTIFICATION_RETRY_MAX_MS || 60 * 60 * 1000);
// A claimed row older than this is considered abandoned (worker crashed
// mid-pass) and may be reclaimed by a later pass.
const CLAIM_STALE_MS = 10 * 60 * 1000;
const BATCH = 50;

const CC_SET = new Set(COUNTRIES.map((c) => c.code));
const CURRENCY_RE = /\b(EUR|PLN|CZK|HUF|RON|BGN|SEK|DKK|NOK|CHF|GBP)\b/;
const PRICE_PAIR_RE = /([0-9]+[.,][0-9]{2})\s*→\s*([0-9]+[.,][0-9]{2})/;

function parseMoney(s: string): number | null {
  const n = Number(s.replace(",", "."));
  return Number.isFinite(n) ? n : null;
}

// The crawler/leaflet jobs write human-readable English messages; the email
// layer re-derives structured data from them (and from the product row) so
// alerts can render as product cards without changing the notification model.
function kindOf(message: string): ProductAlertKind {
  if (message.startsWith("Price drop")) return "price_drop";
  if (message.startsWith("Back in stock")) return "restock";
  if (message.startsWith("In the leaflet") || message.startsWith("New promo")) return "on_sale";
  return "generic";
}

function countryOf(message: string): string | null {
  const m = message.match(/\bin ([A-Z]{2})\b/);
  return m && CC_SET.has(m[1]) ? m[1] : null;
}

function pricesOf(message: string): { previous: number | null; current: number | null } {
  const pair = message.match(PRICE_PAIR_RE);
  if (pair) return { previous: parseMoney(pair[1]), current: parseMoney(pair[2]) };
  const single = message.match(/at ([0-9]+[.,][0-9]{2})/);
  return { previous: null, current: single ? parseMoney(single[1]) : null };
}

function currencyOf(message: string): string | null {
  return message.match(CURRENCY_RE)?.[1] ?? null;
}

// Prefer the app-served archived copy (absolute URL on the public site);
// fall back to the original Lidl HTTPS URL. Never expose internal paths.
function emailImageUrl(p: {
  imageUrl?: string | null;
  images?: string | null;
  storedImages?: string | null;
}): string | null {
  const [src] = productImageSrcs(p);
  if (!src) {
    return p.imageUrl && /^https:\/\//i.test(p.imageUrl) ? p.imageUrl : null;
  }
  return `${siteUrl()}${src}`;
}

function nextRetryAt(attempts: number, now: Date): Date {
  const delay = Math.min(RETRY_BASE_MS * 2 ** Math.max(0, attempts - 1), RETRY_MAX_MS);
  return new Date(now.getTime() + delay);
}

type NotifWithRefs = Prisma.NotificationGetPayload<{ include: { user: true; product: true } }>;

// Builds the localised product-card email for a notification (unchanged
// templates; structured data re-derived from the stored message + listing).
async function buildEmailMessage(n: NotifWithRefs): Promise<{ subject: string; text: string; html: string; headers: Record<string, string> }> {
  const link = n.erpNumber ? `${siteUrl()}/products/${n.erpNumber}` : siteUrl();
  const lang = resolveLang(n.user.language);
  const kind = kindOf(n.message);
  const country = countryOf(n.message);
  const parsed = pricesOf(n.message);

  const card = {
    erpNumber: n.erpNumber,
    title: n.product ? (n.product.titleEn || n.product.title) : n.title,
    brand: n.product?.brandName ?? null,
    imageUrl: n.product ? emailImageUrl(n.product) : null,
    country,
    currency: currencyOf(n.message),
    currentPrice: parsed.current,
    previousPrice: parsed.previous,
    availability: kind === "restock" ? ("available" as const) : null,
    promo: kind === "on_sale" ? n.message.replace(/^New promo in [A-Z]{2}: /, "") : null,
    lastChecked: n.product?.lastSeen ?? n.createdAt,
  };

  // Enrich from the listing when we can pin the storefront: its currency
  // and current price are authoritative over the parsed message text.
  if (n.product && country) {
    const listing = await prisma.listing.findFirst({
      where: { erpNumber: n.product.erpNumber, countryCode: country },
      select: { currentPrice: true, currency: true, oldPrice: true, stockTextEn: true, stockText: true },
    });
    if (listing) {
      if (listing.currentPrice != null) card.currentPrice = listing.currentPrice;
      if (listing.oldPrice != null && card.previousPrice == null) card.previousPrice = listing.oldPrice;
      card.currency = listing.currency ?? card.currency;
    }
  }

  const msg = productAlertEmail(kind, card, {
    lang,
    siteUrl: siteUrl(),
    manageUrl: `${siteUrl()}/alerts`,
    supportEmail: process.env.SUPPORT_EMAIL || process.env.MAIL_FROM || process.env.ALERT_FROM_EMAIL || null,
  });
  return { subject: msg.subject, text: msg.text, html: msg.html, headers: { "List-Unsubscribe": `<${link}>` } };
}

// WhatsApp delivery via CallMeBot's free personal gateway.
// Each user registers their number once with @CallMeBot to get a personal key.
async function sendWhatsapp(phone: string, key: string, text: string): Promise<ChannelResult> {
  try {
    const u = `https://api.callmebot.com/whatsapp.php?phone=${encodeURIComponent(phone)}&apikey=${encodeURIComponent(key)}&text=${encodeURIComponent(text.slice(0, 900))}`;
    const r = await fetch(u, { method: "GET", signal: AbortSignal.timeout(10000) });
    if (r.ok) return { ok: true };
    return { ok: false, error: `CallMeBot: HTTP ${r.status}` };
  } catch (e) {
    return { ok: false, error: `CallMeBot: ${e instanceof Error ? e.message : String(e)}`.slice(0, 300) };
  }
}

// One delivery pass over pending notifications. Email and WhatsApp are fully
// independent: each channel is attempted when requested, not yet delivered and
// its retry timer has expired — a success on one channel never blocks or
// suppresses the other, and a delivered channel is never resent.
//
// Rows are claimed atomically (processing flag) so overlapping passes — or
// multiple app replicas — can never send the same notification concurrently.
// Stale claims (worker crashed mid-pass) are reclaimed after CLAIM_STALE_MS.
//
// Injectable deps let tests swap senders and the clock; production callers
// pass nothing and get the real senders.
export async function deliverPendingNotifications(deps?: DeliveryDeps): Promise<{ processed: number; sent: number; failed: number }> {
  const now = deps?.now ? deps.now() : new Date();
  const staleBefore = new Date(now.getTime() - CLAIM_STALE_MS);

  // A channel is eligible when requested, not yet delivered, under the attempt
  // limit and past its next-retry time. Legacy rows (all retry columns null)
  // are eligible immediately after deployment.
  const emailPending = {
    viaEmail: true,
    emailed: false,
    emailAttempts: { lt: MAX_DELIVERY_ATTEMPTS },
    OR: [{ emailNextRetryAt: null }, { emailNextRetryAt: { lte: now } }],
  };
  const whatsappPending = {
    viaWhatsapp: true,
    whatsapp: false,
    whatsappAttempts: { lt: MAX_DELIVERY_ATTEMPTS },
    OR: [{ whatsappNextRetryAt: null }, { whatsappNextRetryAt: { lte: now } }],
  };

  const candidates = await prisma.notification.findMany({
    where: {
      AND: [
        { OR: [emailPending, whatsappPending] },
        { OR: [{ processing: false }, { processingAt: { lt: staleBefore } }] },
      ],
    },
    include: { user: true, product: true },
    orderBy: { createdAt: "asc" },
    take: BATCH,
  });
  if (candidates.length === 0) return { processed: 0, sent: 0, failed: 0 };

  const ids = candidates.map((n) => n.id);
  const claimAt = new Date(now.getTime());
  const claimed = await prisma.notification.updateMany({
    where: { id: { in: ids }, OR: [{ processing: false }, { processingAt: { lt: staleBefore } }] },
    data: { processing: true, processingAt: claimAt },
  });
  if (claimed.count === 0) return { processed: 0, sent: 0, failed: 0 };

  const events = await prisma.notification.findMany({
    where: { id: { in: ids }, processingAt: claimAt },
    include: { user: true, product: true },
    orderBy: { createdAt: "asc" },
  });

  let sent = 0;
  let failed = 0;

  for (const n of events) {
    const defaultEmail = async (to: string, subject: string, text: string, html: string, headers?: Record<string, string>): Promise<ChannelResult> => {
      const r = await sendMailDetailed(to, subject, text, html, { headers });
      return { ok: r.ok, error: r.error };
    };
    const sendEmail = deps?.sendEmail ?? defaultEmail;
    const sendWa = deps?.sendWhatsapp ?? sendWhatsapp;

    if (n.viaEmail && !n.emailed) {
      const attempts = n.emailAttempts + 1;
      let result: ChannelResult;
      try {
        const msg = await buildEmailMessage(n);
        result = await sendEmail(n.user.email, msg.subject, msg.text, msg.html, msg.headers);
      } catch (e) {
        result = { ok: false, error: `email build/send threw: ${e instanceof Error ? e.message : String(e)}`.slice(0, 300) };
      }
      await prisma.notification.update({
        where: { id: n.id },
        data: {
          emailed: result.ok,
          emailAttempts: attempts,
          lastEmailAttemptAt: now,
          lastEmailError: result.ok ? null : (result.error ?? "email delivery failed").slice(0, 500),
          emailNextRetryAt: result.ok ? null : nextRetryAt(attempts, now),
        },
      });
      result.ok ? sent++ : failed++;
    } else if (!n.emailed && !n.viaEmail) {
      // Channel not requested: mark satisfied so status queries stay correct.
      await prisma.notification.update({ where: { id: n.id }, data: { emailed: true } });
    }

    if (n.viaWhatsapp && !n.whatsapp) {
      const attempts = n.whatsappAttempts + 1;
      const whatsappKey = decryptSecret(n.user.whatsappKey);
      let result: ChannelResult;
      if (!n.user.notifyWhatsapp || !n.user.whatsappPhone || !whatsappKey) {
        result = { ok: false, error: "WhatsApp not configured for this user (needs notifyWhatsapp, a phone number and a CallMeBot key)" };
      } else {
        try {
          result = await sendWa(n.user.whatsappPhone, whatsappKey, `BudgetLife.eu: ${n.title}\n${n.message}`);
        } catch (e) {
          result = { ok: false, error: `WhatsApp send threw: ${e instanceof Error ? e.message : String(e)}`.slice(0, 300) };
        }
      }
      await prisma.notification.update({
        where: { id: n.id },
        data: {
          whatsapp: result.ok,
          whatsappAttempts: attempts,
          lastWhatsappAttemptAt: now,
          lastWhatsappError: result.ok ? null : (result.error ?? "WhatsApp delivery failed").slice(0, 500),
          whatsappNextRetryAt: result.ok ? null : nextRetryAt(attempts, now),
        },
      });
      result.ok ? sent++ : failed++;
    } else if (!n.whatsapp && !n.viaWhatsapp) {
      await prisma.notification.update({ where: { id: n.id }, data: { whatsapp: true } });
    }

    await prisma.notification.update({
      where: { id: n.id },
      data: { processing: false, processingAt: null },
    });
  }

  return { processed: events.length, sent, failed };
}
