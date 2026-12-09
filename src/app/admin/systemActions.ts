"use server";

import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/db";
import { guardAdmin } from "@/lib/admin";
import { recordAudit } from "@/lib/audit";
import { sendMail } from "@/lib/mail";
import { siteUrl } from "@/lib/site";
import { testEmail, testCodeEmail, testProductAlertEmail } from "@/lib/email/templates";
import { setFlash } from "./flash";

// ---- System diagnostics (operations) -----------------------------------------

// Safe diagnostic check: SQLite integrity verification. No arbitrary SQL —
// this is a fixed, read-only pragma.
export async function adminCheckDb(formData: FormData) {
  const admin = await guardAdmin("system");
  try {
    const rows = (await prisma.$queryRawUnsafe("PRAGMA integrity_check")) as Array<{ integrity_check?: string }>;
    const result = rows[0]?.integrity_check ?? "unknown";
    await recordAudit({ actor: admin.email, action: "system.db.check", target: "database", detail: `integrity_check: ${result}` });
    setFlash(result === "ok" ? "Database integrity check passed (ok)." : `Database integrity check returned: ${result}`, result === "ok");
  } catch (err) {
    setFlash(`Integrity check failed: ${err instanceof Error ? err.message : String(err)}`, false);
  }
  revalidatePath("/admin");
}

// Sends a test email to the signed-in admin using the configured provider.
// Tests use sample data only: no login token is issued, no notification row
// is touched, and the sample code is never stored.
const TEST_TEMPLATES = new Set(["generic", "code", "price-drop", "restock", "offer"]);

export async function adminSendTestEmail(formData: FormData) {
  const admin = await guardAdmin("notifications");
  try {
    const templateRaw = String(formData.get("template") || "generic");
    const template = TEST_TEMPLATES.has(templateRaw) ? templateRaw : "generic";
    const opts = {
      lang: admin.language,
      siteUrl: siteUrl(),
      manageUrl: `${siteUrl()}/alerts`,
      supportEmail: process.env.SUPPORT_EMAIL || process.env.MAIL_FROM || null,
    };
    const msg =
      template === "code"
        ? testCodeEmail("0123 4567", opts)
        : template === "price-drop"
          ? testProductAlertEmail("price_drop", opts)
          : template === "restock"
            ? testProductAlertEmail("restock", opts)
            : template === "offer"
              ? testProductAlertEmail("on_sale", opts)
              : testEmail(opts);
    const ok = await sendMail(admin.email, msg.subject, msg.text, msg.html);
    setFlash(ok ? `Test email (${template}) sent to ${admin.email} — check the inbox (and spam folder).` : "Email send failed — check the provider configuration (SMTP_HOST/RESEND_API_KEY) in the server logs.", ok);
  } catch (err) {
    setFlash(`Test email failed: ${err instanceof Error ? err.message : String(err)}`, false);
  }
  revalidatePath("/admin");
}
