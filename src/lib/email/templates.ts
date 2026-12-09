// Concrete email templates, composed from the shared components.
// Each template returns the full message (subject + plain text + HTML) so
// senders only ever deal with one object per email. Plain-text versions are
// mandatory: every send must carry both parts.
import { emailHtml, emailHeader, emailFooter, emailCodeBlock, emailDivider, emailProductCard, emailAlertBadge, esc, type ProductCardData } from "./components.ts";
import { t, formatMoney, resolveLang } from "./i18n.ts";
import { COLORS, FONT_BODY } from "./tokens.ts";

export type EmailMessage = { subject: string; text: string; html: string };

type TemplateOpts = {
  lang: string | null | undefined;
  siteUrl: string;
  manageUrl?: string;
  supportEmail?: string | null;
};

function wrap(kind: "default" | "security", opts: TemplateOpts, title: string, preheader: string, inner: string): string {
  const lang = resolveLang(opts.lang);
  const manageUrl = opts.manageUrl || `${opts.siteUrl}/alerts`;
  const body = `
  ${emailHeader(opts.siteUrl)}
  <tr>
    <td>
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${COLORS.cardBg}" class="budgetlife-card" style="border-radius:12px; border:1px solid ${COLORS.border};">
        <tr>
          <td class="budgetlife-pad" style="padding:28px 32px 32px 32px; font-family:${FONT_BODY}; color:${COLORS.text};">
            ${inner}
          </td>
        </tr>
      </table>
    </td>
  </tr>
  ${emailFooter({ lang, siteUrl: opts.siteUrl, manageUrl, supportEmail: opts.supportEmail })}`;
  return emailHtml({ lang, title, preheader, bodyHtml: body });
}

function h1(text: string): string {
  return `<h1 style="font-family:${FONT_BODY}; font-size:22px; line-height:30px; font-weight:bold; color:${COLORS.text}; margin:0 0 10px 0;">${esc(text)}</h1>`;
}

function p(html: string, extra = ""): string {
  return `<p style="font-family:${FONT_BODY}; font-size:15px; line-height:24px; color:${COLORS.text}; margin:0 0 14px 0; ${extra}">${html}</p>`;
}

function muted(html: string): string {
  return `<p style="font-family:${FONT_BODY}; font-size:12.5px; line-height:20px; color:${COLORS.textFaint}; margin:0 0 12px 0;">${html}</p>`;
}

// ------------------------------------------------------ verification code ---

export function loginCodeEmail(code: string, ttlMinutes: number, opts: TemplateOpts): EmailMessage {
  const lang = resolveLang(opts.lang);
  const subject = t(lang, "verify.subject");
  const inner = `
    ${h1(t(lang, "verify.heading"))}
    ${p(esc(t(lang, "verify.intro")))}
    ${emailCodeBlock(code, t(lang, "verify.label"))}
    ${muted(`${esc(t(lang, "verify.expires", { minutes: ttlMinutes }))}<br>${esc(t(lang, "verify.ignore"))}`)}`;
  const text = [
    t(lang, "verify.heading"),
    "",
    t(lang, "verify.intro"),
    "",
    `${t(lang, "verify.label")}: ${code}`,
    "",
    t(lang, "verify.expires", { minutes: ttlMinutes }),
    t(lang, "verify.ignore"),
    "",
    `${t(lang, "footer.visit")}: ${opts.siteUrl}/`,
  ].join("\n");
  return { subject, text, html: wrap("security", opts, subject, `${t(lang, "verify.label")}: ${code}`, inner) };
}

// ------------------------------------------------------------ product alerts ---

export type ProductAlertKind = "price_drop" | "restock" | "on_sale" | "generic";

export function productAlertEmail(kind: ProductAlertKind, card: ProductCardData, opts: TemplateOpts): EmailMessage {
  const lang = resolveLang(opts.lang);
  const title = card.title || t(lang, "alert.generic.heading");
  const down = kind === "price_drop" && card.currentPrice != null && card.previousPrice != null && card.currentPrice < card.previousPrice;
  const pct = down && card.previousPrice ? Math.round(((card.previousPrice - card.currentPrice!) / card.previousPrice) * 100) : 0;

  const subjectKey = kind === "restock" ? "alert.restock.subject" : kind === "on_sale" ? "alert.onSale.subject" : down ? "alert.priceDrop.subject" : "alert.priceUp.subject";
  const subject = t(lang, subjectKey, { title: title.slice(0, 80) });
  const headingKey = kind === "restock" ? "alert.restock.heading" : kind === "on_sale" ? "alert.onSale.heading" : down ? "alert.priceDrop.heading" : "alert.priceUp.heading";
  const introKey = kind === "restock" ? "alert.restock.intro" : kind === "on_sale" ? "alert.onSale.intro" : down ? "alert.priceDrop.intro" : "alert.priceUp.intro";
  const ctaLabel = kind === "restock" ? t(lang, "alert.restock.cta") : t(lang, "alert.priceDrop.cta");
  const reason = t(lang, kind === "restock" ? "alert.reason.restock" : down || kind === "price_drop" || kind === "on_sale" ? "alert.reason.price" : "alert.reason.generic");
  const ctaUrl = card.erpNumber ? `${opts.siteUrl}/products/${encodeURIComponent(card.erpNumber)}` : `${opts.siteUrl}/`;

  // Savings line under the card (price-drop emails only)
  const savedLine = down
    ? p(esc(card.previousPrice! > card.currentPrice!
      ? t(lang, "alert.priceDrop.saved", { amount: formatMoney(card.previousPrice! - card.currentPrice!, card.currency, lang) })
      : t(lang, "alert.priceUp.increase", { amount: formatMoney(card.currentPrice! - card.previousPrice!, card.currency, lang) })))
    : "";

  const badge = kind === "restock"
    ? emailAlertBadge("success", t(lang, "alert.restock.badge"))
    : kind === "on_sale"
      ? emailAlertBadge("warning", t(lang, "alert.onSale.badge"))
      : down
        ? emailAlertBadge("success", t(lang, "alert.priceDrop.badge", { pct }))
        : card.currentPrice != null && card.previousPrice != null && card.currentPrice > card.previousPrice
          ? emailAlertBadge("warning", t(lang, "alert.priceUp.badge", { pct: Math.round(((card.currentPrice - card.previousPrice) / card.previousPrice) * 100) }))
          : "";

  const inner = `
    ${h1(t(lang, headingKey))}
    ${p(esc(t(lang, introKey)))}
    ${emailProductCard({ ...card, availability: card.availability ?? (kind === "restock" ? "available" : null) }, { lang, siteUrl: opts.siteUrl, ctaUrl, ctaLabel, badge })}
    ${savedLine}
    ${emailDivider()}
    ${muted(`${esc(reason)} <a href="${esc(opts.manageUrl || `${opts.siteUrl}/alerts`)}" style="color:${COLORS.primary};">${esc(t(lang, "alert.manage"))}</a>`)}`;

  const lines = [
    t(lang, headingKey),
    "",
    t(lang, introKey),
    "",
    `${title}${card.brand ? ` (${card.brand})` : ""}`,
  ];
  if (card.currentPrice != null) {
    lines.push(`${t(lang, "product.priceLabel")}: ${formatMoney(card.currentPrice, card.currency, lang)}`);
  }
  if (card.previousPrice != null) {
    lines.push(`${t(lang, "product.priceWas")}: ${formatMoney(card.previousPrice, card.currency, lang)}`);
  }
  if (down) {
    lines.push(t(lang, "alert.priceDrop.saved", { amount: formatMoney(card.previousPrice! - card.currentPrice!, card.currency, lang) }));
  }
  if (card.promo) lines.push(`${t(lang, "product.promo")}: ${card.promo}`);
  if (card.country) lines.push(`${opts.siteUrl} · ${card.country}`);
  lines.push("", ctaLabel, ctaUrl, "", reason, `${t(lang, "alert.manage")}: ${opts.manageUrl || `${opts.siteUrl}/alerts`}`);
  const text = lines.join("\n");

  return { subject, text, html: wrap("default", opts, subject, title.slice(0, 100), inner) };
}

// ------------------------------------------------------------ admin test ---

export function testEmail(opts: TemplateOpts): EmailMessage {
  const lang = resolveLang(opts.lang);
  const subject = t(lang, "test.subject");
  const inner = `
    ${h1(t(lang, "test.heading"))}
    ${p(esc(t(lang, "test.intro")))}`;
  const text = [t(lang, "test.heading"), "", t(lang, "test.intro")].join("\n");
  return { subject, text, html: wrap("default", opts, subject, t(lang, "test.intro"), inner) };
}

// Sample verification-code email for admin previews/tests — the code is a
// dummy value, never stored or sent alongside any real challenge.
export function testCodeEmail(sampleCode: string, opts: TemplateOpts): EmailMessage {
  const lang = resolveLang(opts.lang);
  const msg = loginCodeEmail(sampleCode, 10, opts);
  return { ...msg, subject: `${t(lang, "test.subject")} — ${t(lang, "verify.subject")}` };
}

// Sample product alert for admin previews/tests — fake data only, never a
// real product or a real notification state change.
export function testProductAlertEmail(kind: ProductAlertKind, opts: TemplateOpts): EmailMessage {
  return productAlertEmail(kind, {
    erpNumber: "000000",
    title: "Parkside Performance Cordless Drill 20V",
    brand: "Parkside Performance",
    imageUrl: null,
    country: "PT",
    currency: "EUR",
    currentPrice: kind === "price_drop" ? 69.99 : 89.99,
    previousPrice: kind === "price_drop" ? 89.99 : null,
    availability: kind === "restock" ? "available" : null,
    promo: kind === "on_sale" ? "Set de ferramentas com 2 baterias" : null,
    lastChecked: new Date(),
  }, opts);
}
