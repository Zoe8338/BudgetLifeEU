import nodemailer from "nodemailer";
import { siteUrl } from "./site.ts";
import { CODE_TTL_MINUTES } from "./auth.ts";
import { loginCodeEmail } from "./email/templates.ts";
import { resolveLang } from "./email/i18n.ts";

export function smtpConfigured(): boolean {
  return !!process.env.SMTP_HOST;
}

export function emailConfigured(): boolean {
  return smtpConfigured() || !!process.env.RESEND_API_KEY;
}

export type MailResult = {
  ok: boolean;
  provider: "smtp" | "resend" | "none";
  error?: string;
};

// Injectable I/O boundary for automated tests: tests replace the nodemailer
// transport factory and the Resend fetch so SMTP failures and the fallback
// path can be exercised without network or credentials.
export type MailDeps = {
  createTransport?: typeof nodemailer.createTransport;
  resendFetch?: typeof fetch;
};

function fromAddress(): string {
  return process.env.MAIL_FROM || process.env.ALERT_FROM_EMAIL || "budgetlife@localhost";
}

function replyToAddress(): string | undefined {
  return process.env.MAIL_REPLY_TO || undefined;
}

export type SendOpts = {
  headers?: Record<string, string>;
  replyTo?: string;
};

// Keeps the failure diagnostic actionable (what failed, why, server response)
// without ever logging credentials, API keys or recipient-specific secrets.
function smtpErrorDetail(e: unknown): string {
  if (e instanceof Error) {
    const parts = [e.message];
    const code = (e as NodeJS.ErrnoException).code;
    if (code) parts.push(`code=${code}`);
    const response = (e as { response?: string }).response;
    if (response) parts.push(`response=${response.slice(0, 200)}`);
    return parts.join(" ");
  }
  return String(e).slice(0, 300);
}

async function sendSmtp(to: string, subject: string, text: string, html?: string, opts?: SendOpts, deps?: MailDeps): Promise<MailResult> {
  const host = process.env.SMTP_HOST;
  if (!host) return { ok: false, provider: "smtp", error: "SMTP_HOST not set" };
  const createTransport = deps?.createTransport ?? nodemailer.createTransport;
  try {
    const port = Number(process.env.SMTP_PORT || 587);
    const transport = createTransport({
      host,
      port,
      secure: process.env.SMTP_SECURE === "1" || port === 465,
      auth:
        process.env.SMTP_USER && process.env.SMTP_PASS
          ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS }
          : undefined,
    });
    await transport.sendMail({
      from: fromAddress(),
      to,
      subject,
      text,
      ...(html ? { html } : {}),
      replyTo: opts?.replyTo ?? replyToAddress(),
      ...(opts?.headers ? { headers: opts.headers } : {}),
    });
    return { ok: true, provider: "smtp" };
  } catch (e) {
    const detail = smtpErrorDetail(e);
    console.error(`[mail] SMTP send failed (host=${host}):`, detail);
    return { ok: false, provider: "smtp", error: `SMTP: ${detail}` };
  }
}

async function sendResend(to: string, subject: string, text: string, html?: string, opts?: SendOpts, deps?: MailDeps): Promise<MailResult> {
  const key = process.env.RESEND_API_KEY;
  if (!key) return { ok: false, provider: "resend", error: "RESEND_API_KEY not set" };
  try {
    const from = fromAddress();
    const payload: Record<string, unknown> = { from, to, subject, text };
    if (html) payload.html = html;
    const replyTo = opts?.replyTo ?? replyToAddress();
    if (replyTo) payload.reply_to = replyTo;
    if (opts?.headers) payload.headers = opts.headers;
    const doFetch = deps?.resendFetch ?? fetch;
    const r = await doFetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (!r.ok) {
      const body = (await r.text()).slice(0, 300);
      console.error(`[mail] resend failed: ${r.status} ${body}`);
      return { ok: false, provider: "resend", error: `Resend: HTTP ${r.status} ${body}` };
    }
    return { ok: true, provider: "resend" };
  } catch (e) {
    const detail = e instanceof Error ? e.message : String(e);
    console.error("[mail] resend failed:", detail.slice(0, 300));
    return { ok: false, provider: "resend", error: `Resend: ${detail.slice(0, 300)}` };
  }
}

// Full-fidelity send used by the notification worker: SMTP first when
// configured, with an automatic Resend fallback when SMTP fails and Resend is
// configured. Returns an actionable error string on failure.
export async function sendMailDetailed(to: string, subject: string, text: string, html?: string, opts?: SendOpts, deps?: MailDeps): Promise<MailResult> {
  if (smtpConfigured()) {
    const smtp = await sendSmtp(to, subject, text, html, opts, deps);
    if (smtp.ok) return smtp;
    if (process.env.RESEND_API_KEY) {
      const resend = await sendResend(to, subject, text, html, opts, deps);
      if (resend.ok) {
        console.warn(`[mail] SMTP failed, delivered via Resend fallback (to=${maskAddress(to)})`);
        return resend;
      }
      return { ok: false, provider: "none", error: `${smtp.error}; ${resend.error}` };
    }
    return smtp;
  }
  if (process.env.RESEND_API_KEY) return sendResend(to, subject, text, html, opts, deps);
  return { ok: false, provider: "none", error: "no email provider configured (set SMTP_HOST or RESEND_API_KEY)" };
}

function maskAddress(to: string): string {
  const [local, domain] = to.split("@");
  if (!domain) return "***";
  return `${local.slice(0, 2)}***@${domain}`;
}

// Boolean wrapper kept for existing callers (login codes, admin test email).
export async function sendMail(to: string, subject: string, text: string, html?: string, opts?: SendOpts, deps?: MailDeps): Promise<boolean> {
  return (await sendMailDetailed(to, subject, text, html, opts, deps)).ok;
}

export async function sendLoginCode(to: string, code: string, lang?: string | null): Promise<boolean> {
  if (!emailConfigured()) {
    console.warn("[mail] no email provider configured; sign-in email not sent.");
    return false;
  }
  // The code must never appear in the subject line (subjects are logged by
  // MTAs, spam filters and mail-search indexes).
  const msg = loginCodeEmail(code, CODE_TTL_MINUTES, {
    lang: resolveLang(lang),
    siteUrl: siteUrl(),
    supportEmail: process.env.SUPPORT_EMAIL || fromAddress(),
  });
  return sendMail(to, msg.subject, msg.text, msg.html);
}
