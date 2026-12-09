// Reusable building blocks for all outgoing BudgetLife.eu emails.
//
// Everything renders to email-client-safe HTML: table-based layout, inline
// styles only, no JavaScript, no flex/grid, web-safe fonts. Strings that
// come from the database (titles, promo texts, shop names) are escaped
// here — callers may pass raw values.
import { COLORS, FONT_BODY, FONT_MONO, LAYOUT } from "./tokens.ts";
import { t, formatMoney, formatEmailDate, countryName } from "./i18n.ts";

export function esc(s: string | null | undefined): string {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function absUrl(url: string | null | undefined): string {
  const u = String(url || "").trim();
  if (/^https:\/\//i.test(u)) return u;
  return "";
}

// ---------------------------------------------------------------- layout ---

export function emailHtml(opts: {
  lang: string;
  title: string;
  preheader?: string;
  bodyHtml: string;
}): string {
  const lang = esc(opts.lang);
  const preheader = esc(opts.preheader ?? "");
  return `<!DOCTYPE html>
<html lang="${lang}" xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="X-UA-Compatible" content="IE=edge">
<meta name="color-scheme" content="light">
<meta name="supported-color-schemes" content="light">
<title>${esc(opts.title)}</title>
<style>
  body, table, td, a { -webkit-text-size-adjust: 100%; -ms-text-size-adjust: 100%; }
  table, td { mso-table-lspace: 0pt; mso-table-rspace: 0pt; }
  img { -ms-interpolation-mode: bicubic; border: 0; outline: none; text-decoration: none; }
  a { text-decoration: none; }
  @media only screen and (max-width: 620px) {
    .budgetlife-card { border-radius: 0 !important; }
    .budgetlife-pad { padding-left: 20px !important; padding-right: 20px !important; }
    .budgetlife-px { padding-left: 12px !important; padding-right: 12px !important; }
    .budgetlife-code { font-size: 28px !important; letter-spacing: 6px !important; }
  }
</style>
</head>
<body style="margin:0; padding:0; background-color:${COLORS.pageBg};">
<div style="display:none; max-height:0; overflow:hidden; mso-hide:all;">${preheader}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:${COLORS.pageBg};">
  <tr>
    <td align="center" style="padding:24px 12px;">
<!--[if mso]><table role="presentation" width="${LAYOUT.maxWidth}" cellpadding="0" cellspacing="0" border="0" align="center"><tr><td><![endif]-->
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" class="budgetlife-px" style="max-width:${LAYOUT.maxWidth}px; width:100%;">
        ${opts.bodyHtml}
      </table>
<!--[if mso]></td></tr></table><![endif]-->
    </td>
  </tr>
</table>
</body>
</html>`;
}

// ---------------------------------------------------------------- header ---

// White header card with the BudgetLife.eu mark. The icon and the wordmark are
// separate: if the image is blocked, the wordmark (plain text) still
// identifies the sender.
export function emailHeader(siteUrl: string): string {
  const logo = absUrl(`${siteUrl}/icon-192.png`);
  const icon = logo
    ? `<img src="${esc(logo)}" width="36" height="36" alt="BudgetLife.eu" style="display:block; width:36px; height:36px; border-radius:8px;">`
    : "";
  return `
  <tr>
    <td style="padding:0 0 12px 0;">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${COLORS.cardBg}" class="budgetlife-card" style="border-radius:${LAYOUT.radius}px; border:1px solid ${COLORS.border};">
        <tr>
          <td class="budgetlife-pad" style="padding:22px ${LAYOUT.padCard}px 18px ${LAYOUT.padCard}px;">
            <table role="presentation" cellpadding="0" cellspacing="0" border="0">
              <tr>
                <td style="vertical-align:middle; padding-right:10px;">${icon}</td>
                <td style="vertical-align:middle;">
                  <a href="${esc(siteUrl)}/" style="font-family:${FONT_BODY}; font-size:20px; font-weight:bold; letter-spacing:2px; color:${COLORS.primary};">BUDGETLIFE</a>
                </td>
              </tr>
            </table>
          </td>
        </tr>
        <tr><td style="border-top:1px solid ${COLORS.border}; font-size:0; line-height:0;">&nbsp;</td></tr>
      </table>
    </td>
  </tr>`;
}

// ---------------------------------------------------------------- footer ---

export function emailFooter(opts: {
  lang: string;
  siteUrl: string;
  manageUrl: string;
  supportEmail?: string | null;
}): string {
  const { siteUrl, manageUrl, lang } = opts;
  const year = new Date().getFullYear();
  const links: Array<[string, string]> = [
    [t(lang, "footer.visit"), `${siteUrl}/`],
    [t(lang, "footer.manage"), manageUrl],
    [t(lang, "footer.privacy"), `${siteUrl}/privacy`],
    [t(lang, "footer.terms"), `${siteUrl}/terms`],
  ];
  const support = opts.supportEmail && /^[^@\s]+@[^@\s]+\.[^@\s]{2,}$/.test(opts.supportEmail)
    ? [[t(lang, "footer.support"), `mailto:${opts.supportEmail}`]] as Array<[string, string]>
    : [];
  const all = [...links, ...support];
  const sep = `&nbsp;&middot;&nbsp;`;
  const linkHtml = all
    .map(([label, href], i) => `${i > 0 ? `<span style="color:${COLORS.textFaint};">${sep}</span>` : ""}<a href="${esc(href)}" style="color:${COLORS.textMuted}; text-decoration:underline;">${esc(label)}</a>`)
    .join("");
  return `
  <tr>
    <td class="budgetlife-pad" style="padding:16px ${LAYOUT.padCard}px 4px ${LAYOUT.padCard}px; text-align:center;">
      <div style="font-family:${FONT_BODY}; font-size:13px; font-weight:bold; color:${COLORS.textFaint}; letter-spacing:1px;">BUDGETLIFE</div>
      <div style="font-family:${FONT_BODY}; font-size:12px; color:${COLORS.textFaint}; padding-top:4px;">${esc(t(lang, "footer.tagline"))}</div>
      <div style="font-family:${FONT_BODY}; font-size:12px; color:${COLORS.textFaint}; padding-top:10px; line-height:20px;">${linkHtml}</div>
      <div style="font-family:${FONT_BODY}; font-size:11px; color:${COLORS.textFaint}; padding-top:10px; line-height:17px;">
        ${esc(t(lang, "footer.reason"))}<br>
        ${esc(t(lang, "footer.productNotice"))}<br>
        &copy; ${year} BudgetLife.eu
      </div>
    </td>
  </tr>`;
}

// ---------------------------------------------------------------- button ---

// Bulletproof padded-td button (no VML needed; renders as a plain coloured
// box in Outlook, which is fine).
export function emailButton(label: string, url: string): string {
  return `
      <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:0;">
        <tr>
          <td bgcolor="${COLORS.primary}" style="border-radius:8px; mso-padding-alt:12px 28px;">
            <a href="${esc(url)}" style="display:inline-block; padding:12px 28px; font-family:${FONT_BODY}; font-size:15px; font-weight:bold; color:${COLORS.onPrimary}; text-decoration:none; border-radius:8px;">${esc(label)}</a>
          </td>
        </tr>
      </table>`;
}

// ------------------------------------------------------------ code block ---

// Large monospace verification code on its own subtle panel.
export function emailCodeBlock(code: string, label: string): string {
  const grouped = code.replace(/(\d{4})(?=\d)/g, "$1 ");
  return `
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
        <tr>
          <td align="center" style="padding:6px 0 2px 0;">
            <div style="font-family:${FONT_BODY}; font-size:13px; color:${COLORS.textMuted}; padding-bottom:12px;">${esc(label)}</div>
            <table role="presentation" cellpadding="0" cellspacing="0" border="0" align="center" bgcolor="${COLORS.subtleBg}" style="border:1px solid ${COLORS.border}; border-radius:10px;">
              <tr>
                <td class="budgetlife-code" style="padding:18px 36px; font-family:${FONT_MONO}; font-size:34px; line-height:1; font-weight:bold; letter-spacing:8px; color:${COLORS.text}; white-space:nowrap;">${esc(grouped)}</td>
              </tr>
            </table>
          </td>
        </tr>
      </table>`;
}

// ---------------------------------------------------------------- badge ---

export function emailAlertBadge(
  kind: "success" | "warning" | "error",
  text: string,
): string {
  const color = kind === "success" ? COLORS.success : kind === "warning" ? COLORS.warning : COLORS.error;
  const bg = kind === "success" ? COLORS.successBg : kind === "warning" ? COLORS.warningBg : COLORS.errorBg;
  const border = kind === "success" ? COLORS.successBorder : kind === "warning" ? COLORS.warningBorder : COLORS.errorBorder;
  return `
            <table role="presentation" cellpadding="0" cellspacing="0" border="0" align="left" style="margin:2px 0 8px 0;">
              <tr>
                <td bgcolor="${bg}" style="border:1px solid ${border}; border-radius:999px; padding:5px 14px; font-family:${FONT_BODY}; font-size:13px; font-weight:bold; color:${color};">${esc(text)}</td>
              </tr>
            </table>`;
}

// ---------------------------------------------------------------- divider ---

export function emailDivider(): string {
  return `<div style="border-top:1px solid ${COLORS.border}; font-size:0; line-height:0; margin:20px 0;">&nbsp;</div>`;
}

// ---------------------------------------------------------- price block ---

export function emailPriceComparison(opts: {
  lang: string;
  currentPrice: number;
  currency?: string | null;
  previousPrice?: number | null;
}): string {
  const cur = formatMoney(opts.currentPrice, opts.currency, opts.lang);
  const now = `
            <div style="font-family:${FONT_BODY}; font-size:26px; font-weight:bold; color:${COLORS.text}; padding:2px 0;">${esc(cur)}</div>`;
  if (opts.previousPrice == null || !Number.isFinite(opts.previousPrice)) return now;
  const was = formatMoney(opts.previousPrice, opts.currency, opts.lang);
  return `
            <div style="font-family:${FONT_BODY}; font-size:13px; color:${COLORS.textFaint}; padding-top:4px;">
              ${esc(t(opts.lang, "product.priceWas"))}: <span style="text-decoration:line-through;">${esc(was)}</span>
            </div>
            <div style="font-family:${FONT_BODY}; font-size:13px; color:${COLORS.textMuted};">${esc(t(opts.lang, "product.priceNow"))}:</div>${now}`;
}

// ---------------------------------------------------------- product card ---

export type ProductCardData = {
  erpNumber?: string | null;
  title: string;
  brand?: string | null;
  imageUrl?: string | null;
  country?: string | null;
  currency?: string | null;
  currentPrice?: number | null;
  previousPrice?: number | null;
  availability?: "available" | "unavailable" | null;
  promo?: string | null;
  lastChecked?: Date | string | null;
};

function imageCell(data: ProductCardData, lang: string): string {
  const src = absUrl(data.imageUrl);
  const alt = esc(data.title);
  if (src) {
    return `<img src="${esc(src)}" width="180" height="180" alt="${alt}" style="display:block; width:180px; height:auto; max-height:220px; object-fit:contain; border-radius:10px; margin:0 auto;">`;
  }
  const initial = esc((data.title || "L").trim().charAt(0).toUpperCase());
  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" align="center" bgcolor="${COLORS.subtleBg}" style="border-radius:10px;"><tr><td align="center" width="180" height="140" style="width:180px; height:140px; font-family:${FONT_BODY}; font-size:44px; font-weight:bold; color:${COLORS.textFaint}; text-align:center; vertical-align:middle;">${initial}</td></tr></table>`;
}

// The shared product card used by price alerts, restock and offer emails.
export function emailProductCard(data: ProductCardData, opts: { lang: string; siteUrl: string; ctaUrl: string; ctaLabel: string; badge?: string }): string {
  const lang = opts.lang;
  const country = data.country ? countryName(data.country, lang) : "";
  const meta: string[] = [];
  if (data.brand) meta.push(esc(data.brand));
  if (country) meta.push(esc(country));
  if (data.lastChecked) meta.push(esc(t(lang, "product.lastChecked", { time: formatEmailDate(data.lastChecked, lang) })));

  const avail = data.availability
    ? `<div style="font-family:${FONT_BODY}; font-size:13px; padding-top:6px;">
         <span style="font-weight:bold; color:${data.availability === "available" ? COLORS.success : COLORS.warning};">${data.availability === "available" ? "&#9679;" : "&#9675;"}</span>
         <span style="color:${COLORS.textMuted};">${esc(t(lang, "product.availability"))}: ${esc(t(lang, data.availability === "available" ? "product.available" : "product.unavailable"))}</span>
       </div>`
    : "";

  const promo = data.promo
    ? `<div style="font-family:${FONT_BODY}; font-size:13px; color:${COLORS.textMuted}; padding-top:6px;">${esc(t(lang, "product.promo"))}: &ldquo;${esc(data.promo)}&rdquo;</div>`
    : "";

  const priceBlock = data.currentPrice != null && Number.isFinite(data.currentPrice)
    ? emailPriceComparison({ lang, currentPrice: data.currentPrice, currency: data.currency, previousPrice: data.previousPrice })
    : "";

  const productUrl = data.erpNumber
    ? `${opts.siteUrl}/products/${encodeURIComponent(data.erpNumber)}`
    : opts.ctaUrl;

  return `
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${COLORS.subtleBg}" style="border:1px solid ${COLORS.border}; border-radius:10px; margin:4px 0 18px 0;">
        <tr>
          <td class="budgetlife-pad" style="padding:24px 24px 20px 24px;">
            ${imageCell(data, lang)}
            <div style="font-family:${FONT_BODY}; font-size:16px; font-weight:bold; color:${COLORS.text}; padding-top:14px; line-height:22px;">${esc(data.title)}</div>
            <div style="font-family:${FONT_BODY}; font-size:12.5px; color:${COLORS.textMuted}; padding-top:4px;">${meta.join(" &nbsp;&middot;&nbsp; ")}</div>
            ${avail}
            ${promo}
            ${opts.badge ?? ""}
            ${priceBlock}
            <div style="padding-top:16px;">${emailButton(opts.ctaLabel, productUrl)}</div>
          </td>
        </tr>
      </table>`;
}
