import { test, describe, after } from "node:test";
import assert from "node:assert/strict";

// Mail-layer diagnostics tests: SMTP failures must produce an actionable
// error (without leaking credentials), and a configured Resend account must
// take over automatically when SMTP fails. The nodemailer transport factory
// and the Resend fetch are replaced with test doubles — no network, no keys.

const savedEnv = { ...process.env };
after(() => {
  process.env = savedEnv;
});

import { sendMailDetailed, type MailDeps } from "../src/lib/mail.ts";

const failingTransport = (error: Error) =>
  (() => ({
    sendMail: async () => {
      throw error;
    },
  })) as unknown as MailDeps["createTransport"];

describe("email provider diagnostics", () => {
  test("SMTP failure returns an actionable error without credentials", async () => {
    process.env.SMTP_HOST = "smtp.example.com";
    process.env.SMTP_PORT = "587";
    process.env.SMTP_USER = "secret-user";
    process.env.SMTP_PASS = "super-secret-pass";
    delete process.env.RESEND_API_KEY;
    const err = new Error("535 Authentication failed") as Error & { code: string; response: string };
    err.code = "EAUTH";
    err.response = "535-5.7.8 Username and Password not accepted";
    const deps: MailDeps = { createTransport: failingTransport(err) };
    const res = await sendMailDetailed("user@example.com", "S", "T", undefined, undefined, deps);
    assert.equal(res.ok, false);
    assert.equal(res.provider, "smtp");
    assert.ok(res.error?.includes("SMTP"), "error must name the provider");
    assert.ok(res.error?.includes("535"), "error must carry the server response");
    assert.ok(!res.error?.includes("super-secret-pass"), "must never leak the SMTP password");
    assert.ok(!res.error?.includes("secret-user"), "must never leak the SMTP user");
  });

  test("Resend fallback delivers when SMTP fails and Resend is configured", async () => {
    process.env.SMTP_HOST = "smtp.example.com";
    process.env.RESEND_API_KEY = "re_test_key";
    let resendCalls = 0;
    let authHeader = "";
    const resendFetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
      resendCalls++;
      authHeader = String((init?.headers as Record<string, string>)?.authorization ?? "");
      return new Response(JSON.stringify({ id: "r1" }), { status: 200 });
    }) as unknown as typeof fetch;
    const deps: MailDeps = {
      createTransport: failingTransport(new Error("connection refused")),
      resendFetch,
    };
    const res = await sendMailDetailed("user@example.com", "S", "T", "<p>T</p>", undefined, deps);
    assert.equal(res.ok, true);
    assert.equal(res.provider, "resend");
    assert.equal(resendCalls, 1);
    assert.equal(authHeader, "Bearer re_test_key");
  });

  test("when both providers fail, the error names both", async () => {
    process.env.SMTP_HOST = "smtp.example.com";
    process.env.RESEND_API_KEY = "re_test_key";
    const resendFetch = (async () => new Response("quota exceeded", { status: 429 })) as unknown as typeof fetch;
    const deps: MailDeps = {
      createTransport: failingTransport(new Error("connection refused")),
      resendFetch,
    };
    const res = await sendMailDetailed("user@example.com", "S", "T", undefined, undefined, deps);
    assert.equal(res.ok, false);
    assert.ok(res.error?.includes("SMTP"));
    assert.ok(res.error?.includes("Resend"));
    assert.ok(res.error?.includes("429"));
  });

  test("Resend-only configuration works and surfaces HTTP failures", async () => {
    delete process.env.SMTP_HOST;
    process.env.RESEND_API_KEY = "re_test_key";
    const ok = await sendMailDetailed("user@example.com", "S", "T", undefined, undefined, {
      resendFetch: (async () => new Response("{}", { status: 200 })) as unknown as typeof fetch,
    });
    assert.equal(ok.ok, true);
    assert.equal(ok.provider, "resend");

    const bad = await sendMailDetailed("user@example.com", "S", "T", undefined, undefined, {
      resendFetch: (async () => new Response("invalid from", { status: 422 })) as unknown as typeof fetch,
    });
    assert.equal(bad.ok, false);
    assert.ok(bad.error?.includes("422"));
  });

  test("no provider configured returns an actionable error", async () => {
    delete process.env.SMTP_HOST;
    delete process.env.RESEND_API_KEY;
    const res = await sendMailDetailed("user@example.com", "S", "T");
    assert.equal(res.ok, false);
    assert.ok(res.error?.includes("SMTP_HOST"));
    assert.ok(res.error?.includes("RESEND_API_KEY"));
  });
});
