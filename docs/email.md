# Email design system

All outgoing BudgetLife.eu emails (login/verification codes, product alerts, admin
test emails) are rendered from one shared, email-client-safe design system in
`src/lib/email/`. No email anywhere sends HTML-only: every template returns
subject + plain text + HTML and all three are delivered.

## Layout of the code

| File | Purpose |
| --- | --- |
| `src/lib/email/tokens.ts` | Colour palette (mirrors the site's `--accent` and semantic colours), web-safe font stacks, layout metrics. |
| `src/lib/email/i18n.ts` | Translation dictionaries (en, pt, de, fr, es, it, nl, pl), `t()`, locale-aware `formatMoney`, `formatEmailDate`, `countryName`. Unknown languages fall back to English. |
| `src/lib/email/components.ts` | Reusable blocks: `emailHtml` (table layout, MSO conditional, mobile media queries), `emailHeader`, `emailFooter`, `emailButton`, `emailCodeBlock`, `emailAlertBadge`, `emailPriceComparison`, `emailProductCard`, `emailDivider`, `esc`. |
| `src/lib/email/templates.ts` | Concrete messages: `loginCodeEmail`, `productAlertEmail` (price drop / price up / restock / on offer / generic), `testEmail`, `testCodeEmail`, `testProductAlertEmail`. |
| `src/lib/mail.ts` | Delivery (SMTP first, Resend fallback). `sendMail` accepts optional `{ headers, replyTo }`. |
| `src/lib/notify.ts` | Notification delivery: re-derives structured product data (prices, country, brand, image) from the notification + product row and renders the product-card alert in the recipient's language. |
| `tests/email.test.ts` | Unit tests: no OTP in subjects, escaping, plain-text completeness, dictionary completeness, locale formatting. |

## Design rules baked into the components

- 600 px centred table layout, white cards on a light grey page, 12 px radius,
  MSO conditional for Outlook, mobile media queries at 620 px.
- Inline styles only, no JavaScript, no flex/grid, Arial/Helvetica stack,
  monospace code block.
- Explicit `color-scheme: light` so dark-mode clients keep the designed light
  rendering (all colours are set explicitly).
- Product images: absolute HTTPS URLs only (archived copy served by the app,
  falling back to the original Lidl URL); explicit dimensions, ALT text,
  aspect ratio preserved, grey initial-letter placeholder when there is no
  image. Verification/security emails never depend on images.
- Price drops use green with a "N% cheaper" badge; increases use amber with a
  "N% more expensive" badge — the badge text means information never relies
  on colour alone.
- Every product alert links to the BudgetLife.eu product page and to the notification
  preferences page (`/alerts`), with a "why am I getting this" line.
- Footer (all emails): tagline, Visit / Manage notifications / Privacy /
  Terms / Support links, reason line, price-accuracy disclaimer, copyright.
  Transactional emails have no unsubscribe footer link; notification emails
  carry a `List-Unsubscribe` header pointing at `/alerts`.

## Security behaviour

- The login code never appears in the subject line (subjects get indexed and
  logged); the email states the same 10-minute expiry as
  `CODE_TTL_MINUTES` in `src/lib/auth.ts`.
- All database-sourced strings are escaped in the components.
- Test emails (`/admin` → Notifications) use sample data only and never touch
  login tokens, notifications or product state.
- No OTPs, tokens or credentials are logged by the mail layer; delivery
  failures are logged with provider status only.

## Language preference

Users pick an email language in **Tracking → Notification settings**
(stored as `User.language`, default English). The column is added by
`prisma db push` at container start — no migration file needed.

## Optional env vars

- `SUPPORT_EMAIL` — adds a Contact/Support `mailto:` link in the footer.
- `MAIL_REPLY_TO` — default Reply-To for all outgoing mail.

Both fall back to `MAIL_FROM` / nothing when unset. Deliverability (SPF,
DKIM, DMARC) is configured at the DNS/provider level for your SMTP or Resend
domain; the app sends from `MAIL_FROM` with a single consistent identity.

## Adding a language

Add a dictionary object to `DICTS` in `src/lib/email/i18n.ts` and include the
code in `EMAIL_LANGS`; it automatically appears in the settings selector.
Anything missing falls back to English key-by-key.
