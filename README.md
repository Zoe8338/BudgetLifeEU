# Lidlr — European retailer price tracker

Lidlr keeps its original Lidl catalogue and adds public catalogue tracking for
**Action in 16 countries**, **Continente Casa e Jardim**, **Leroy Merlin's
official markets** (including Dexter, Artens, Luxens and its other own-brand
ranges), and **Kaufland in its eight store countries**. Kaufland's tools and
home/furniture ranges are PARKSIDE and LIVARNO. Retailer and country filters,
product pages, price history, watchlists, alerts, deals, images, and archived
product pages work across the shared catalogue.

The non-Lidl crawlers start from published sitemaps or public category pages,
read each shop's `robots.txt`, and skip URLs disallowed there. They are
rate-limited and resume through per-store cursors. The Action markets are NL,
BE, DE, FR, LU, AT, PL, CZ, IT, ES, SK, PT, CH, RO, HR and SI. Kaufland's
retail markets are DE, PL, CZ, RO, SK, BG, HR and MD. Leroy Merlin connectors
use official storefronts for PT, FR, ES, IT, PL, RO, GR, CY and UA. The chain
has no local storefront in Belgium or Hungary, so those two requested codes
are not fabricated as crawl sources.

Run a bounded crawl with `npm run crawl -- --countries=PT,NL --max=100
--retailer-max=100`. The first number limits Lidl's products per brand; the
retailer limit applies per retailer market. Set `RETAILER_CRAWL_DELAY_MS`,
`RETAILER_MAX_ITEMS_PER_STORE`, and `RETAILER_MAX_CATEGORY_PAGES` to tune the
polite crawl limits.

Some original Lidl-only utilities (leaflets, Lidl manual downloads and
Lidl-specific catalogue imports) remain Lidl-specific. Product manuals are
only fetched from Lidl listings; generic product descriptions and specs are
captured from all supported retailer pages.

Not affiliated with Lidl, Action, Continente, Leroy Merlin, or Kaufland. Prices
and availability can change at any time and are snapshots from public online
catalogues. Kaufland's product pages and offers vary by country; the connector
uses each market's public brand and offer pages and only stores PARKSIDE and
LIVARNO items.

---

## Original Lidl catalogue details

A ParkPrice-style tracker for Lidl's own brands across Europe: **Parkside & Parkside Performance, Esmara &
Esmara Men, Crivit, Livery/Livergy, Cien, SilverCrest (incl. SilverCrest Personal Care and SilverCrest Kitchen
Tools), Dentalux and all things Livarno (Livarno, Livarno Lux, Livarno Home)**.

It crawls Lidl's public online shops, records prices over time, shows weekly promotions and newly launched items,
compares prices between EU countries, and sends notifications (email or WhatsApp) when a tracked product drops
in price, comes back in stock, or goes on sale.

Not affiliated with Lidl. Data comes from Lidl's own public website; respect their terms, keep the built-in
politeness delay in place, and don't hammer the shops.

## Stack

- Next.js 15 (App Router) + TypeScript, React 19
- Prisma + SQLite (single-file DB, swap to Postgres by changing `prisma/schema.prisma` datasource)
- Crawler uses Lidl's public storefront search API (`/q/api/search`) with a per-country assortment/locale —
  no private APIs, no scraping of disallowed paths (robots.txt is respected; search HTML pages are never hit)
- Built-in scheduler (in-process): **daily crawl per country at that shop's local 05:00**
  (staggered, no cron dependency), plus a full pass and leaflet fetch at container start;
  notification evaluation + delivery after every crawl, leaflet offers once a day

## Currency comparison

Lidl prices come in 10 different currencies across the tracked shops. Using the
free ECB reference-rate API (frankfurter.dev, no key, pegged BGN supported),
**EUR is always the primary price**: product cards and the per-country price
table show the EUR equivalent first, with the local shop currency underneath
(formatted the local way, e.g. «2 999,00 zł» / «4999 Ft»). Cheapest-country,
sorting, min/max filters and the deals "biggest discount %" sort all operate
on the EUR value, so PLN and EUR listings are compared fairly. The price-
history chart follows the same scheme with an **EUR / Local toggle**: EUR mode
plots every country on one shared axis using the **rate stored on each
snapshot** (the crawler records the ECB reference rate at crawl time, so old
points convert at their original rate); Local mode shows each line in its own
currency — the raw snapshot values, one chart per currency when they differ.

## Product images

The crawler stores up to 4 images per product from Lidl's `imageList`; the
product page shows a click-to-swap gallery and cards show the main image.
Images of products already in the DB are backfilled on their next crawl.

Images are also **archived inside the app**: every product image is copied
(sha256-deduped by URL) into `data/images/` and served from your own server
(`/api/images/...`), so product cards, galleries and deals keep working even
after Lidl deletes or renames the original. Until a product's images are
archived, pages serve them through `/api/img?u=...`, which lazily stores the
image on first view and falls back to the original URL. The archive pass runs
after every crawl (400 products per run by default, `IMAGE_FETCH_PER_RUN`),
manually with `npm run images`, and as part of `npm run repair`.

## Docker deployment (default host port 3005)

```bash
docker compose up -d --build
```

That's it: builds the image, syncs the SQLite schema, starts the app on
http://localhost:3005 with the built-in scheduler running (boot crawl pass,
then daily 05:00-local crawls per country), and keeps the database in the
`lidlr-data` volume (survives rebuilds and restarts).

Seed some data from the container:

```bash
docker compose exec lidlr npm run crawl -- --countries=DE,FR --max=200
```

## Server-side updates, one command

```bash
./update.sh
```

Pulls the newest commit from this repo, rebuilds the image, restarts the
container and prunes the old image. The database and session secret live in the
`lidlr-data` volume, so nothing is lost on update.

## Command reference

All maintenance commands run inside the container (prefix with
`docker compose exec lidlr`) unless noted. `.env` flags: `AUTO_TRANSLATE=1`
(default on in docker-compose) enables translations, `SCHEDULER_DISABLED=1`
stops the built-in scheduler.

| Command | What it does |
| --- | --- |
| `npm run crawl -- --countries=DE,FR,PT --max=100` | Crawl named countries (all `≤ max` items per brand), upsert products/prices. Add `--brands=crivit,parkside` to narrow, `--notify` to also evaluate + send notifications, `--leaflets` / `--manuals=<n>` to include those passes, `--no-manuals` to skip the automatic manual+description pass. |
| `npm run refresh -- --countries=DE,AT,FR,IT,ES,NL,BE,PL,PT --max=100` | **One command: crawl + ParkPrice import.** Flags go to the crawl; `--pp-\*` flags go to the import (`--pp-max=500`, `--pp-delay=5000`, `--pp-offset`, `--pp-refetch`, `--pp-dry-run`); `--no-parkprice` for crawl only. |
| `npm run parkprice -- --max=500` | Import ParkPrice product metadata only (English titles, IAN match, images **and manual PDF links**) for products we also track. Polite: single-threaded, 3 s between requests, resumable via `data/parkprice-progress.json`; `--probe=20` samples without writes, `--dry-run` parses without writing. |
| `npm run repair` | **Check every product and fix what's missing:** reports foreign rows, then backfills missing English titles, missing descriptions/specs, missing manuals and missing image archives in one pass. `-- --limit=500` caps per-phase count, `-- --prune` additionally **deletes** the foreign products (dry report by default); repeat runs (or a cron) drain the rest — everything is idempotent. Translation runs on the bundled LibreTranslate sidecar with growing backoff, so a hiccup just slows the run, it doesn't end it. |
| `npm run translate -- --limit=200` | Backfill English titles only (`-- --dry-run` previews). Also used by `refresh`/`repair`. |
| `npm run reconcile -- --limit=400` | **Translation double-check** (also runs automatically every 24 h): re-translates a rotating batch through the LibreTranslate sidecar and fixes stored titles/descriptions/specs that are empty, untranslated, or mismatched. `-- --dry-run` previews, `-- --limit` caps the batch. |
| `npm run prune` | List products whose brand/title is not a tracked Lidl own-brand (sponsored search results that slipped in before brand filtering). `-- --apply` deletes them **and** their listings/snapshots/trackings/manuals. Dry run by default. |
| `npm run manuals -- --countries=DE --max=50` | Manual + description pass only: visits product pages, archives manual PDFs (sha256-deduped) and captures description/specs. |
| `npm run images -- --max=400` | Image-archive pass only: copies product images into `data/images/` (sha256-deduped) and switches the app to serve them from `/api/images/...`. Runs automatically after crawls; `-- --max` caps products per run. |
| `npm run leaflets -- --countries=PT,DE` | Fetch current leaflets (add `--nopdf` for metadata-only). |
| `npm run icons` | Regenerate the PWA icons (`public/icon-*.png`). |
| `npm run db:push` | Sync `prisma/schema.prisma` to the database (the Docker entrypoint already does this at start). |
| `npm run dev` / `build` / `start` | Develop / production build / serve (all standard Next.js). |

Quick database stats from the host:

```bash
docker compose exec lidlr node -e "const{PrismaClient}=require('@prisma/client');const p=new PrismaClient();(async()=>{console.log('products:',await p.product.count());console.log('listings:',await p.listing.count());console.log('snapshots:',await p.snapshot.count());console.log('manuals:',await p.manual.count());process.exit(0)})()"
```

## Automated crawl schedule

The in-app scheduler (disable with `SCHEDULER_DISABLED=1`) runs inside the web
process — no external cron needed:

- **Boot pass** — ~60 s after the container starts: full crawl of every enabled
  country × brand, then tracking evaluation → leaflet fetch → leaflet-offer
  evaluation → manuals + descriptions pass.
- **Every 10 minutes** it checks each enabled country's **local time**; once a
  shop's local clock has passed 05:00 (`CRAWL_HOUR`, default 5) and it wasn't
  crawled in the last 22 h, that country is crawled — countries stay due until
  they've actually been crawled, so a heavy night (13+ countries share CET)
  drains over successive ticks (max 4 per tick, ~70 min) instead of being
  skipped. After each country's crawl: tracking evaluation + a capped manuals
  pass. So every country gets a fresh **daily** crawl at 05:00 *its* time
  (covering the Monday and Friday drops).
- **Notification delivery** runs on its **own** worker, independent of the
  crawl tick: one pass ~15 s after startup, then every 5 minutes
  (`NOTIFICATION_DELIVERY_INTERVAL_MS`, minimum 30 s). Email and WhatsApp have
  fully independent delivery states — a failure on one channel never blocks or
  resends the other. Failed channels retry with exponential backoff (2 min →
  1 h cap, `NOTIFICATION_RETRY_BASE_MS` / `NOTIFICATION_RETRY_MAX_MS`, at most
  `NOTIFICATION_MAX_ATTEMPTS` = 10 tries) and are always visible on the admin
  Notifications tab with per-channel retry buttons. A slow or failing crawl
  never delays notification delivery.
- **Leaflets** are refreshed per country **right after that country's crawl**
  (at most every 12 h, `LEAFLET_INTERVAL_MS`), so a new weekly flyer is in the
  archive within a few hours of appearing; a global fallback refresh runs every
  12 h too. Leaflet offers and in-leaflet notifications are re-evaluated right
  after every leaflet fetch.

Stagger detail: at most 4 countries are crawled per 10-minute tick, so even a
fully-synchronized clock edge crawls at most 4 shops at once.

## Product details (description & specs)

The manual pass also parses each visited Lidl product page for its marketing
description and short highlight/spec lines (e.g. "Gewicht: 2 kg"):

- `Product.description` keeps the original text, `Product.descriptionEn` and
  `Product.specsEn` the **English translations**, `Product.specs` the original
  spec pairs (JSON).
- Product pages show a ParkPrice-style **description block** next to a spec
  table; long descriptions are clamped with a **Read more / Show less** toggle
  and the original-language text underneath in smaller print.
- Backfill: any product without a description is fetched on the next manuals
  pass (`npm run repair` walks all of them).

## Passwordless accounts & tracking

- Users sign in at `/login` with just their **email**: they receive a one-time
  8-digit code (valid 10 minutes, max 5 attempts, delivered via your own SMTP or Resend). **No credentials are
  stored server-side** — login codes are kept only as an HMAC hash and are
  deleted after use, and sessions are revocable database-backed sessions
  (random 256-bit token in an httpOnly cookie, only its SHA-256 hash stored,
  24h idle / 7-day absolute expiry, revoked on logout).
- Signed-in users **track products** from any product page with one click.
  Tracking is ParkPrice-style: it watches for **price drops**, **restocks**
  (online-shop availability going back to true) and **new promotions**, and
  creates a notification when a crawl detects a change.
- Notifications are delivered by **email** (your own SMTP server via `SMTP_HOST`,
  or Resend with `RESEND_API_KEY` as fallback) and/or **WhatsApp** via the
  free [CallMeBot](https://www.callmebot.com/blog/free-api-for-whatsapp-messages/)
  gateway (user pastes their number + personal key on the Tracking page).
- ParkPrice-style **target price per product**: optional, means "notify only if
  price < target" (ParkPrice's filter semantics). Empty = notify on any drop.
  Delivery is deduplicated (same message per product within 7 days is skipped).
- Everything is managed on `/alerts`: tracked products, the notification feed
  with delivery status, notification settings, and a self-serve
  "Delete account & all my data" button.
- Without `AUTH_SECRET`, a random secret is generated and persisted in
  `data/auth-secret`. Set `AUTH_SECRET` in the compose env if you run multiple
  replicas.

## Theme & cookies

- Light/dark theme selector in the header; the choice is saved in the
  `lidlr_theme` cookie (1 year) and applied server-side via `data-theme` on
  `<html>` so there's no flash of the wrong theme.
- First visit shows a **cookie consent banner** — Lidlr sets only strictly
  necessary cookies (session, theme, consent, and a transient dev-only login
  code when no email provider is configured). No analytics or ad cookies, ever.
- Legal pages: `/privacy`, `/cookies`, `/terms` — they document collected data,
  third parties, cookies and GDPR-style self-serve deletion.

## Auto-translated names

Set `AUTO_TRANSLATE=1` (default in docker-compose) and every newly crawled
product title is translated to `TRANSLATE_TARGET` (default `en`) by the
**bundled LibreTranslate sidecar** — a fully local machine-translation engine
running on your own box. No API keys, no external requests, no rate limits.

What gets translated:

- product titles (`Product.titleEn`),
- descriptions and spec tables (`descriptionEn`, `specsEn`),
- the price-table texts per country — stock status and promo labels
  (`Listing.stockTextEn`, `Listing.promoEn`),
- leaflet-offer titles for current and upcoming leaflets (`LeafletOffer.titleEn`).

The **"Translate everything" job on the admin dashboard** fills every missing
English text in one idempotent pass — only untranslated rows are touched, so
you can re-run it as often as you like. It also runs automatically over
time (crawls translate new rows, and a 24-hour double-check re-translates a
rotating batch (`RECONCILE_LIMIT`, default 400) to fix anything stale).

Translations are:

- stored in `Product.titleEn` etc., persisted in the `TranslationCache` table
  (keyed by source hash + source language + engine/model version, so a model
  upgrade never silently reuses old translations),
- shown on product cards (original underneath) and product pages,
- backfilled on the next crawl for products already in the DB (one-time),
- backfillable for old/off-catalog products without a full crawl:
  `docker compose exec lidlr npm run translate` (or `-- --limit=200`, `-- --dry-run`),
- optionally enriched with ParkPrice's English titles via the importer below.

Failures degrade silently — the original name is kept and retried next run.
Manually edited translations in the admin Products tab are protected: they are
marked `manual` and only replaced when you tick "replace manual translations".

### Bundled Bergamot translation service (Mozilla Firefox Translations)

docker-compose builds the `translate-service/` image (`bergamot` service,
container `lidlr-translate`, internal port 8900, **no host port**) as the only
translation engine: native Bergamot/Marian NMT inference on CPU using Mozilla's
currently published model registry. On **first start it downloads the models
for the configured language pairs (~5 minutes, model files persist in the
`bergamot-models` volume; SHA-256 checksums are verified)** — until a pair is
ready, translations for it simply fail and keep the original text; they're
retried automatically by later passes, so nothing breaks. Model downloads are
skipped on restarts.

- `TRANSLATION_LANGS` in `.env` selects the `xx-en` pairs preloaded at boot
  (default: `de,fr,nl,it,es,pt,pl,cs,hu,bg`); each resident pair costs roughly
  100–200 MB RAM with the default base-memory models. Note: `hr-en` exists
  only as a Nightly (unverified) model in Mozilla's registry, so it is not
  loaded by default. On a small server, trim the list to the pairs you
  actually use, and/or set `TRANSLATION_ARCH=tiny` (~30 MB per pair, at some
  quality cost). Models load one worker at a time at startup, so booting
  never spikes past one model's memory.
- Pairs outside `TRANSLATION_LANGS` load on demand: the first translation
  request for such a pair starts a background download (worker spawn is
  staggered) and answers a transient 503 that the app retries; the pair is
  resident from then on. This is capped by `TRANSLATION_MAX_PAIRS` (default
  25) and can be disabled with `TRANSLATION_LAZY_LOAD=off`.
- CPU: one worker process per pair; `TRANSLATION_WORKERS` bounds how many
  translate concurrently. The app additionally caps in-flight requests with
  `TRANSLATION_MAX_CONCURRENCY`.
- Point the app at an external instance instead: set `TRANSLATION_SERVICE_URL`
  in `.env` (compose default `http://bergamot:8900`). The service exposes only
  `/health`, `/ready`, `/v1/languages` and `POST /v1/translate`.
- Disable translation entirely: set `AUTO_TRANSLATE=` (empty).
- Health: the admin System tab shows the engine version, loaded pairs, model
  versions and cache statistics; the health panel reports model readiness, not
  just port availability.

Migrating from the old LibreTranslate sidecar: nothing to do for data — the
SQLite DB and all translated fields are kept. After verifying the new stack,
remove the leftover model volume with
`docker volume rm lidlr_lt-models` (it is no longer mounted by any service).

### ParkPrice catalog import (optional)

`npm run parkprice` walks park-price.com's sitemaps (politely: single-threaded,
3 s between requests, resumable) and imports **product metadata only** — English
titles, IAN article numbers, images. Any PDF manuals linked on a matched
ParkPrice page (any PDF link) are imported as manual records — they link
to Lidl's own media host (Official link only; archived copies are made by our
own fetcher). Lidl IANs map ParkPrice pages to our ERP numbers, so an exact
match is only recorded when the IAN is known (crawls fill `Product.ians`);
everything else is skipped. Price/sales history is not imported (anonymous
ParkPrice data is geo-scoped).

```bash
# crawl + ParkPrice import in one command (flags go to the crawl,
# pp-* flags go to the import)
docker compose exec lidlr npm run refresh -- --countries=DE,AT,FR,IT,ES,NL,BE,PL,PT --max=100

# inside the container, import only
docker compose exec lidlr npm run parkprice -- --max=500

# dry run / probe a few pages / full pass
npm run parkprice -- --dry-run
npm run parkprice -- --probe=20
npm run parkprice

# targeted: import specific pages only (URLs, slugs or IANs), optionally
# creating shell products for IANs not yet in the catalog
npm run parkprice -- --targets=521608,https://www.park-price.com/en/product/... --create-missing
```

Quick database stats (product/listing counts) from the host:

```bash
docker compose exec lidlr node -e "const{PrismaClient}=require('@prisma/client');const p=new PrismaClient();(async()=>{console.log('products:',await p.product.count());console.log('listings:',await p.listing.count());console.log('snapshots:',await p.snapshot.count());process.exit(0)})()"
```

Progress is stored in `data/parkprice-progress.json`, so an interrupted run
resumes where it stopped. Re-run after new crawls to pick up newly matched IANs
(and their manuals). The same import can be started from the admin dashboard:
**/admin → Jobs → Import from ParkPrice** (background job with live log tail;
products it matches need their IANs, so run a crawl first), and the Products
tab has a **targeted import** for specific URLs/IANs with an optional
**create-missing** mode: pages whose IAN matches nothing become shell products
keyed `IAN-<ian>` (English title, image, manuals), which later surface as
**merge suggestions** if a crawl finds the real ERP product.

Optional env vars (put them in a `.env` next to `docker-compose.yml`, plain
shell file format): `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `MAIL_FROM`, `MAIL_REPLY_TO`, `SUPPORT_EMAIL`,
`RESEND_API_KEY`, `SITE_URL`,
`CRAWL_SECRET`, `SCHEDULER_DISABLED`, `ADMIN_EMAILS`, `TRUST_PROXY` (set to `1`
only behind a reverse proxy that overwrites `X-Forwarded-For`),
`EXTRA_PDF_HOSTS` (comma-separated extra hostnames the PDF downloader may
fetch from), `ENABLE_HSTS` (send HSTS once HTTPS is fully deployed),
`SESSION_IDLE_HOURS` (24) and `SESSION_ABS_DAYS` (7).

### Admin dashboard

Set `ADMIN_EMAILS="you@example.com"` (comma-separated for more than one) in
`.env` and rebuild (`sudo docker compose up -d --build`). After signing in with
a login code sent to one of those addresses your **email chip in the header
becomes the entry point**: click your own email to open the dashboard at
`/admin` (the chip looks the same and there is no separate "Admin" nav link,
so the dashboard stays unlisted). It has six tabs:

- **Overview** — catalog stats (products, missing translations, leaflets,
  users, trackings) and per-country crawler state (last crawl / last leaflet
  fetch), plus the status of the last background job.
- **Jobs** — start crawls (all storefronts or one country), leaflet fetches,
  and maintenance passes: **Translate everything** (titles, descriptions, spec tables, price-table stock/promo texts, and leaflet-offer titles in one idempotent pass), manuals + descriptions,
  image archiving, translation double-check (reconcile), offer re-evaluation,
  and **Import from ParkPrice** (walks park-price.com politely, matches its
  pages to our products via Lidl IAN, fills English titles/images and imports
  manual PDFs — resumable, default 300 pages per run, custom limit allowed).
  Up to **4 background jobs run concurrently** (`MAX_CONCURRENT_JOBS`), each
  holding one of the per-slot DB leases; a 5th start is rejected until a slot
  frees up. Running jobs can be **cancelled** from the Jobs tab (or the
  Overview's job list) — cancellation is cooperative, so the job stops at its
  next per-country/per-product/per-chunk checkpoint and its partial result is
  kept in the run's detail. Jobs run in the background and keep running after
  you close the page.
- **Leaflets** — country buttons (like the public archive page), then the
  chosen country's leaflets grouped by year → month. Every field is editable
  (name, title, flyer ID, country, validity dates, cover/PDF/view URLs, pages,
  size, sha256, archived/fetched timestamps). Each leaflet has one combined
  document control: **upload a PDF file, pick any PDF already on the server, or
  paste a PDF link — the server downloads it itself** (files in use by another
  leaflet get copied, unclaimed ones get adopted; a pasted link is fetched with
  the same browser-like request the leaflet crawler uses, so multi-MB flyers
  never have to pass through your browser).
  You can also add a brand-new leaflet (with auto-generated flyer ID) or delete
  one (removes its archived PDF and offers too). Moving a leaflet to another
  country or flyer ID moves its archived PDF with it. The public archive's
  "Archived PDF" button links to a content-versioned URL, so a replaced
  document shows up immediately instead of coming from the browser cache.
- **Products** — search by ERP number/title/brand, edit any product field
  (titles, brand, description — original and English), mark a product as
  removed, force an immediate re-translation, clear stored translations so
  the backfill pass retries them, re-fetch description + manuals from Lidl, or
  delete the product entirely (FK-safe, like `npm run prune`). Each product
  also has an **info-table editor**: add or remove label/value rows (the
  spec list shown next to the description on the product page), up to three
  new rows per save. The Products tab additionally has **targeted ParkPrice
  import** (paste ParkPrice URLs/slugs/IANs, optionally creating shell
  products for items the crawler never found) and **merge duplicates**:
  suggested pairs (same IAN or same title words — e.g. a crawled product vs
  an IAN-keyed shell) are shown side by side with listings/snapshot/manual
  counts and a one-click merge; you can also merge any two ERP numbers
  manually. Merging moves listings, snapshots, trackings, notifications,
  manuals and leaflet offers onto the kept product, fills empty fields from
  the other, unions the IAN/image lists, and deletes the duplicate.
- **Media** — browse every stored file on the server: product images, leaflet
  PDFs and manuals (counts + total GB per kind), 50 per page, each showing
  which product/leaflet uses it. Files nothing claims are flagged red and can
  be deleted right there — the database is kept in sync (a deleted leaflet PDF
  is marked not-stored, a deleted manual loses its archived copy, empty
  product folders are cleaned up).

The public product page shows the **English description only** — the
original-language text appears only as a fallback while no English version
exists yet. The specs/info table likewise always renders the English rows
(both `specs` and `specsEn` columns are written by the admin editor).

Security notes: admin status is evaluated server-side on every request from
the `ADMIN_EMAILS` allowlist — nothing is stored in the database or in the
cookie, so a stolen/normal user session never grants admin rights. With the
allowlist empty (default) `/admin` returns 404 to everyone, including signed-in
users, and the "Fetch latest leaflets" button on the Archive page is hidden.
Sign-in itself stays passwordless: an 8-digit code is emailed to the address,
so possessing the mailbox is what proves identity — the same trust model as
the rest of the app, with no extra password to leak.

Without Docker Compose (e.g. on a NAS or single Docker host):

```bash
docker build -t lidlr .
docker run -d --name lidlr -p 3000:3000 -v lidlr-data:/app/data --restart unless-stopped lidlr
```

## Setup

```bash
npm install
npm run db:push      # create dev.db from the Prisma schema
npm run dev          # http://localhost:3000
```

Seed the database:

```bash
npm run crawl -- --countries=DE,FR,ES --brands=parkside,livarno --max=200
```

Flags: `--countries=DE,FR,ES`, `--brands=parkside,crivit,livarno`, `--max=200` (max items per brand query per
country), `--notify` (also evaluate tracked products and deliver notifications afterwards),
`--leaflets` (also archive the countries' leaflets + their extracted offers).

Fetch the leaflet archive (PDFs into `data/leaflets/`):

```bash
npm run leaflets -- --countries=DE,PT   # add --nopdf for covers/metadata only, --notify to alert leaflet matches
```

Trigger programmatically:

```bash
curl -X POST http://localhost:3000/api/crawl \
  -H 'content-type: application/json' \
  -H 'x-crawl-secret: YOUR_SECRET' \
  -d '{"countries":["ES"],"brands":["cien"],"maxItemsPerBrand":300}'
```

(Protect with `CRAWL_SECRET` in `.env` (min 16 chars); without it, the
endpoint **refuses to run** — ingestion is fail-closed.)

## Pages

| Route | What it shows |
|---|---|
| `/` | Overview: tracked counts, brand families, latest deals, new arrivals |
| `/products` | ParkPrice-style catalog: **cards grid by default** (table view via the view toggle), **Filter modal** (code, name, brand, sub-line — adapted to the brand and greyed out when not applicable — price with `<`/`>` operators, offer yes/no, online yes/no, country), **Sort modal** (column + asc/desc), page size 24/50/100/200/All, numbered pagination (10 page numbers, ±5 around current). Multi-word search requires **every** term to match (AND across title/brand/description/specs, EN/DE/FR/ES/IT/PT synonyms stay inside their term), voltage normalization (`12 V`/`12 volt`/`12v` are one term, `12V 20V` stays two), brand/sub-brand phrases from the crawler catalog, quoted phrases, conservative typo suggestions ("did you mean"), accent folding, and relevance ranking (exact title > all terms in title > brand > category > specs > description) with user sort overrides — see `docs/search.md` |
| `/products/[erp]` | Product detail: gallery, per-country price table (EUR primary, local secondary), cheapest-country highlight, multi-country price-history chart (EUR/local toggle), tracking popup (ParkPrice-style, editable), manuals & downloads with archived copies |
| `/deals` | Sales page with **This Week / Next Week / All current** toggle: this week's leaflet sales and price drops; Next Week shows announced offers scanned from next week's leaflets; Filter/Sort modals (price `<`/`>` operators, offer/online tri-state), page size, view toggle |
| `/new` | Items first seen within the last 7/14/30/90 days |
| `/archive` | Weekly leaflet (flyer) archive per country: covers, validity dates and stored PDFs |
| `/alerts` | Passwordless sign-in flow, tracked products, notification feed, email/WhatsApp settings |
| `/privacy`, `/cookies`, `/terms` | Legal pages: privacy policy, cookie policy, terms of use |

## Catalog UI (ParkPrice-style)

The products and sales pages mirror ParkPrice's UX: a compact control bar
(search + Filter button with an active-filters badge + Sort button + view
toggle + page-size selector), filtering and sorting open in modals and are
fully URL-driven (shareable/bookmarkable queries). **Cards grid is the default
view** with a one-click switch to the table. The price column supports
ParkPrice's operator syntax (`<100`, `>50`, `20-80`), the country is a
standalone filter, and Brand → Sub-line is one combined adaptive filter
(e.g. Parkside → Performance; Livarno → Home — greyed out when the selected
brand has no sub-lines). Pagination is numbered: up to 10 page buttons with
±5 pages around the current one, on top of Previous/Next. Week boundaries on
the sales page are Monday-based.

Only the requested own-brand families are crawled and kept: Parkside (incl.
Performance), Esmara (incl. Men), Crivit (incl. sub-lines), Livery/Livergy,
Cien (incl. Cien Men), Silvercrest (incl. Personal Care & Kitchen Tools),
Dentalux and all Livarno lines — sponsored results that Lidl's search API
injects for other brands are dropped at crawl time (`inFamily` filter), and
`npm run prune` removes anything foreign from the database.

## Canonical taxonomy & filter engine

Filtering runs entirely in the database through one shared engine
(`src/lib/filters.ts`) used by `/products`, the dedicated `/brand/[slug]` and
`/category/[slug]` pages and `/api/products`. Country + price + availability
are always evaluated against the **same** Listing row (so Portugal + ≤€100 can
never match through a cheaper German listing), within a filter group selections
are OR, between groups AND, and facet counts are distinct products computed
over the whole filtered set.

Canonical brands (with sub-brands), a hierarchical category tree and
category-scoped technical attribute definitions live in new tables and are
managed on the admin **Taxonomy** tab. The seed is applied automatically at
every server start (idempotent, existing rows untouched) and the crawler
creates missing Brand rows for known slugs on demand, so brand and category
facets fill themselves: crawls link products to canonical brands, dictionary
labels are alias-mapped and canonical categories assigned at ingest time, and
approving a mapping in the admin applies it to all linked products
immediately. For databases imported before this feature, the
**Backfill brands & categories (all steps)** button on the Taxonomy tab runs
the whole chain (seed → link brands → alias-map → assign categories →
re-classify) in idempotent batches — repeat until the counters report 0.
After deploying an older release manually: **Seed taxonomy**, **Link
products → canonical brands**, then **Backfill EUR prices** repeatedly until
it reports 0 updated (crawls write `currentPriceEur`/`oldPriceEur` from then
on automatically).

Products whose crawler brand label is unknown land in the review queues on the
same tab and keep their original label until an admin classifies them.

## Title-based classification

`src/lib/classify.ts` derives brand/sub-brand, product type, category, power
source (battery / mains / petrol / diesel / pneumatic / manual / unknown) and
typed technical attributes (voltage, power W, battery capacity, torque, RPM,
disc/cutting diameter, battery platform, motor type) from product titles in
EN/DE/FR/ES/IT/PT/NL — word-boundary, longest-phrase matching on normalised
text; the original title is never modified and nothing is fabricated when
evidence is missing. It runs automatically in the crawler for new products and
changed titles; **Seed taxonomy** also creates the seeded attribute
definitions, and **Re-classify (next 500)** on the Taxonomy tab backfills
existing products in batches. Attribute values an admin saves via
"Correct a product attribute value" are marked `verified` and are never
overwritten by re-classification; conflicting evidence (e.g. battery + mains
words in one title) puts the product in the needs-review queue.

## Source categories & European category mapping

The Lidl search API only exposes a localised flat category name per product
(no IDs, no hierarchy), so Lidlr stores the original labels per country in
`SourceCategory` (identity = country + name, never translated or rewritten)
with `ProductSourceCategory` links, and captures real category hierarchies
(breadcrumbs) from product pages during the details/manuals job — no extra
requests. Canonical categories come from the admin-editable tree; source
categories are mapped to it via `CategoryMapping` (methods: manual / exact /
alias / auto; statuses: approved / pending / rejected / disabled). A curated
multilingual alias dictionary (`CATEGORY_ALIAS_SEED`) proposes automatic
mappings for exact dictionary matches only — everything else stays in the
admin review queue, and approved manual mappings always win. Canonical
category names carry per-language `CategoryTranslation` rows (seeded DE/FR/
ES/IT/PT/NL, editable in the admin panel); the UI itself stays English.

Product category assignment priority: admin-verified assignment → approved
source-category mappings → title-based classification → unclassified. The
pipeline runs itself: ingest maps dictionary labels and assigns canonical
categories at crawl time, the admin batch passes (**Auto-map from alias
dictionary**, **Assign categories (next 500)**) and the one-click
**Backfill brands & categories** button cover anything accumulated before
that, and uncertain labels stay unmapped in the review queue.

## Automated tests

`npm test` resets a dedicated SQLite test database, seeds fixtures with
multi-country listings (including the per-country price trap) and runs the
filter-engine regression suite plus parser unit tests via the built-in
node:test runner.

## Search & SEO

Search tokenizes every word (AND across tokens) and expands tokens through a
multilingual synonym vocabulary (e.g. `screwdriver` ↔ *Akkuschrauber/Schrauber/*
*parafusadeira/atornillador/visseuse/avvitatore*), matching against the original
title, the auto-translated English title and the brand name — so shoppers can
search in any of the languages Lidl titles arrive in. Plural/singular endings are
forgiven and brand aliases (`livergy` → livery, sub-brand names → families) map
to the right family filter.

For external SEO: `robots.txt` and a dynamic `sitemap.xml` (all product pages)
are generated, every product page emits per-product `<title>`/description/Open
Graph metadata, and `SITE_URL` sets the canonical base URL.

## Mobile & PWA

The stylesheet is mobile-first at ≤720px: 2-column product grid, horizontally
scrollable nav and tables, full-width filter fields, compact hero/stats, and
scroll-safe modals. No layout is desktop-only.

Lidlr is also **installable as a web app (PWA)**: it serves a web manifest
(`/manifest.webmanifest`) and generated app icons (192/512 px + maskable and
Apple touch icon). Visit the site in a mobile browser and use *Add to Home
Screen* (iOS Safari) or the install prompt (Chrome/Android) to get a
standalone, app-icon launch of Lidlr.

## Tracking & notifications

Tracking is ParkPrice-style: click **Track this product** on a product page, and a popup
(like ParkPrice's) lets you narrow the watch: **country** (or any), **Price ≤** target, **on
offer** (unknown / yes / no), **online-only** (unknown / yes / no) and which channels to notify
(email / WhatsApp). Tracking is editable any time from the same popup, and tracked products are
listed on `/alerts`. Signals detected by comparing the two
newest snapshots of each country listing:

- **price drop** — newest price is lower than the previous one
- **restock** — availability flips from out-of-stock to in-stock (this is what Lidl's public
  data exposes; per-store shelf stock is only inside the Lidl Plus app and is not crawled)
- **on sale** — a new promotion ribbon appears (deal of the day, flash sale, % discount, …)
- **in leaflet** — your product turns up in a current or upcoming country leaflet (ParkPrice's
  "in store" alert)

Delivery:

- **Email**: preferred is your **own SMTP server** — set `SMTP_HOST`, `SMTP_PORT`
  (587), `SMTP_USER`, `SMTP_PASS`, `SECURE` (1 for port 465), `MAIL_FROM`.
  `SMTP_PASS` is the mailbox's real password in plain text (it never leaves your
  server). **Gmail does not accept your normal login password** — enable 2FA on
  the Google account, then create a 16-character **App Password**
  (myaccount.google.com → Security → App passwords) and put that in `SMTP_PASS`;
  Google shows it with spaces but it works with or without them. Without SMTP,
  Resend (`RESEND_API_KEY`) is used;
  either provider also delivers the login codes. `SITE_URL` builds the links.
- **WhatsApp** via the free [CallMeBot](https://www.callmebot.com/blog/free-api-for-whatsapp-messages/)
  gateway: each user gets their own key from the bot and enters it on the Tracking page
- Without email configured, login codes are shown in the UI (dev fallback) and
  notifications stay in the `pending` feed on `/alerts`

Cartesian dedupe: identical messages for the same product are suppressed for 7 days, and a
single crawl run creates at most 200 notifications.

## Leaflet archive (`/archive`)

The archive is browsable: `/archive` shows a **card per country**; each country page (`/archive/DE`) lists
**years with months as bullets**; clicking a month shows that month's weekly leaflets (cover, validity,
archived PDF, original). Leaflets spanning a month boundary appear under both months.

Every week each Lidl country site publishes national leaflets (folder / prospekt / folleto / volantino). Lidlr
snapshots them into an **archive**:

- Discovery uses Lidl's public leaflet widget API (`esi.leaflets.schwarz/overview`) + flyer JSON API
  (`endpoints.leaflets.schwarz/v4/flyer`) — the same public endpoints the country sites themselves use.
- With `ARCHIVE_LEAFLET_PDF=1` (default) it also **downloads the PDF into `data/leaflets/<CC>/`** (sha256-deduped,
  so unchanged or regional-duplicate files are stored once). PDFs are served from your server at
  `/api/leaflets/<id>/pdf`, so archived flyers remain readable after Lidl deletes them from their site.
  They open in `/view/pdf`, which **renders PDFs itself with pdf.js** (`pdfjs-dist`, lazy-loaded only
  on that page; the worker is served from `/api/pdf-worker`) — so leaflets and manuals also display
  on mobile browsers and installed-PWA webviews, which have no inline PDF viewer of their own.
- **Everything on offer is archived**: `LEAFLET_MAX_PER_COUNTRY` defaults to 0 (no cap), and leaflets
  that merely share a name (e.g. five distinct "Folheto Especial" seasonal editions) are all kept —
  dedup is by flyer ID, not name. Set a positive number only if you genuinely want a cap. Seasonal
  catalogs that span ~2 months are kept too — tune `LEAFLET_MAX_VALIDITY_DAYS` (default 45) upward
  if long-validity catalogs should be skipped instead.
- Runs automatically after the weekly crawl (same scheduler), one-command manually with
  `npm run leaflets -- --countries=PT,DE` (add `--nopdf` for metadata-only) or via
  `POST /api/leaflets` (`{"countries":["PT"],"downloadPdf":true}`, protected by `CRAWL_SECRET`)
  or the "Fetch latest leaflets" button on `/archive`.

PDFs live in the `lidlr-data` volume (~5–20 MB per leaflet), so they survive updates; set
`ARCHIVE_LEAFLET_PDF=0` if you only want the covers and metadata.

### Leaflet offers

Where Lidl publishes structured product data for a flyer, Lidlr also extracts **each individual
offer** via the same flyer API (`include=products`): title, brand, price, currency and image, and
links it to your catalog through the offer's ERP number. Where a country's flyers carry **no
structured products** (e.g. Portugal), Lidlr falls back to extracting offers from each page's
OCR text: offers whose IAN matches a tracked own-brand product are kept — with the leaflet page
as their image — while groceries and other brands are dropped, keeping the site own-brands only.
Tracked products that appear in a **current or upcoming** leaflet fire an in-leaflet notification
(7-day dedupe, same caps), so you know your item is in this week's paper before you walk in.

The Sales page merges these leaflet offers into **This Week** and **All current** alongside the
storefront price drops (an offer that duplicates a storefront promo for the same product + country
collapses into the storefront row, which carries the price history), and **Next Week** lists
announced offers — all tabs filtered to tracked own-brands.

## Product manuals

Many products (mostly tools: Parkside, Silvercrest, …) have official manuals on their Lidl product
page ("Anleitungen & Downloads", served from `manuals.sit-connect.com`). Lidlr archives them:

- The pass **runs automatically after every crawl** (i.e. daily, right after the 05:00-local
  per-country crawls), visiting unchecked products' pages, extracting every PDF download with
  its language, and storing a **sha256-deduped copy in `data/manuals/`** (max
  `MANUAL_MAX_PER_PRODUCT` per product, `MANUAL_MAX_PDF_MB` cap). `MANUAL_FETCH_PER_RUN`
  (default 150) products are checked per run; everything drains over a few runs. Skip it with
  `--no-manuals`, resize with `--manuals=<n>`, or run standalone with
  `npm run manuals -- --countries=DE --max=50`.
- Extraction covers all current page variants: the SSR `__NUXT_DATA__` `pdfManuals` list, the
  older `downloads__body` table, and any `manuals.sit-connect.com` PDF link. Lidl sites with
  oversized response headers (e.g. `.pl`) are fetched with a raised header limit (set in the
  Docker image; otherwise an automatic `node:https` fallback retries the request).
- The same product-page fetch also captures the **description and specs** (see
  [Product details](#product-details-description--specs)) — one network visit serves both.
- **ParkPrice fallback**: `npm run parkprice` imports the manual PDFs linked on ParkPrice's
  product pages (both its `btnOpenPDF` button and `Download the file` table rows) — also Lidl's
  own `media.sit-connect.com` hosts. Own-crawl archives come first; run ParkPrice as the
  supplementary source for products our crawler visited while Lidl served no manual.
- The product page lists every manual with the **Official ↗** link plus an **Archived copy**
  link (`/api/manuals/<id>`) served from your volume — the PDF stays available even if Lidl
  or SIT takes the original down.
- Products whose page fetch **failed** (network, bot wall) are retried on the next pass —
  only pages that were actually fetched and contain no manuals are marked as checked.

## Lidl website archive ("Archived version")

Wayback Machine-style snapshots of **Lidl pages** (product pages first, plus discovered related
pages), stored and served by Lidlr so product information survives Lidl removing, changing or
disabling a page (discontinued products, old specifications, references):

- Product pages show two separate actions per country in the store-page column: **Official page ↗**
  (the live Lidl page, new tab) and **Archived version** (opens Lidlr's preserved copy in a
  leaflet-viewer-style pop-up, with the exact capture stamp — e.g. `03 December 2026 · 17:42:18
  UTC` — and a snapshot selector when several versions exist). No archive link is shown until a
  snapshot exists; `/archives/<erp>` lists all snapshots of a product,
  `/archives/<erp>/<snapshotId>` is a standalone viewer, and `/archives/u/<urlId>` shows the full
  snapshot history of one archived URL.
- **URL registry** (`ArchivedUrl` table): every eligible Lidl URL has one canonical identity
  (normalised: HTTPS, allowlisted Lidl storefront host, tracking params and fragments stripped)
  with any number of `PageArchive` snapshots attached. Rows carry `kind` (product / info / manual
  / linked), `source` (crawl / discovery / admin), country, optional ERP link, and per-URL capture
  state: `lastAttemptAt`, `lastSuccessAt`, `lastError`, `failCount` and a `notFound` flag. Existing
  snapshots keep working — legacy rows are linked to registry entries lazily by a throttled
  reconcile pass, and deleting a product keeps its historical snapshots (`onDelete: SetNull`).
- **Capture method (1:1)**: with `ARCHIVE_BROWSER=1` (default in docker-compose; chromium is bundled
  in the image) each page is first **rendered in headless chromium** — Lidl's gallery and most of
  its markup are built by JavaScript, which a plain HTML fetch never sees. The browser walks the
  page (auto-scroll) so lazy-loaded images load, request-intercepts everything on non-Lidl hosts
  (trackers/ads are aborted before they leave the process), re-validates the final URL host, and
  stores the rendered DOM plus a fallback screenshot. If the browser is missing or a render fails,
  capture falls back to the SSR response via the SSRF-hardened fetcher (HTTPS-only, Lidl-storefront
  host allowlist, redirect re-validation, private-IP blocking, byte + time caps). Everything is
  then **sanitized before storage**: inline event handlers, iframes, forms, embeds and
  `http-equiv` refreshes are always removed, a `<base href>` pins relative assets to the captured
  URL, and scripts are only kept when `ARCHIVE_INTERACTIVE=1` (see serving isolation below).
- **Storage**: gzip-compressed HTML under `data/archives/<erp>/<snapshotId>/index.html.gz` in the
  `lidlr-data` volume, one directory per snapshot — snapshots are **never overwritten or silently
  replaced**, identical content is deduplicated (sha256) instead, and a per-URL cap
  (`ARCHIVE_MAX_SNAPSHOTS`, default 100, range 10–1000) only refuses *new* captures. Metadata
  (status, dates, sizes, checksum, capture errors) lives in the `PageArchive` table; failed
  captures are recorded as `status = failed` rows for diagnostics only and are **never served**.
- **Serving isolation** (`ARCHIVE_INTERACTIVE`, default `1` in docker-compose): interactive mode
  keeps the page's own scripts in the snapshot so the archived page **looks and behaves like the
  live one** (working gallery, scrolling through images). It is a deliberate deviation from the
  original "never execute archived JS" rule, made safe by double sandboxing: the serving route's
  CSP keeps the document in an **opaque origin** (`sandbox allow-scripts` *without*
  `allow-same-origin`) with `form-action 'none'` and no `allow-forms`/`allow-popups`/
  `allow-top-navigation`, and both viewer iframes add `sandbox="allow-scripts"` on top. Archived
  pages therefore have **no access to Lidlr cookies, sessions or APIs, cannot submit forms or
  open windows — purchasing or signing in through an archive is impossible**. Snapshots captured
  in interactive mode stay inert if you later run with `ARCHIVE_INTERACTIVE=0` (the strict CSP
  denies script execution regardless of the stored markup). With `ARCHIVE_INTERACTIVE=0` the
  stored HTML is script-free and served with `Content-Security-Policy: sandbox` — a fully static
  rendition. The screenshot route (`/api/archives/<id>/screenshot`, a JPEG produced by Lidlr
  itself) backs up the standalone viewer when the stored HTML can no longer be read. The page
  endpoint is rate-limited.
- **Active requests stay allowlisted**: in interactive mode `script-src`/`connect-src` are
  restricted to the Lidl storefront hosts (images/styles/fonts/media may still come from Lidl's
  CDNs so the page renders faithfully), so archived JavaScript can never phone home to third
  parties.
- **Internal navigation inside the archive**: links in a stored snapshot are rewritten at capture
  time — allowlisted Lidl links point at `/api/archives/lookup?u=…`, which 302s to the newest
  snapshot of that URL when one exists and otherwise serves an explicit "not in the archive"
  page (never the live site). External and non-Lidl links become inert. The lookup route
  re-validates the canonical form and is rate-limited.
- **Integrated into every crawl — archive follows the item**: the crawler queues each discovered
  product's official Lidl URL for archival the moment its listing is saved (non-blocking; a
  failure never breaks product ingestion — failed URLs stay in the registry and are retried with
  exponential backoff), and **also queues the same item's store page in every other country it
  is already listed in**, so archiving covers the whole item, not just the storefront that
  happened to crawl it. After each country's crawl finishes, `runCrawl` archives a bounded batch
  (`ARCHIVE_PER_CRAWL`, default 2000 pages, `0` disables) driven by the items just crawled: each
  item's page is captured **in every Lidl shop it shows in** (language, price and availability
  differ per storefront), never-archived pages first; any leftover budget drains that country's
  remaining unarchived registry URLs (older catalog entries).
- **Bulk archival crawl** (Admin → Catalogue → Archives): runs as a background job over the URL
  registry, `ARCHIVE_CRAWL_PAGES` pages per run (default **2000**, hard max 50 000) with a worker
  pool (`ARCHIVE_CONCURRENCY`, default 2, max 6) and polite `ARCHIVE_DELAY_MS` pacing. Priority:
  **never-archived URLs first**, recrawls only afterwards; known **404/410 URLs are skipped**
  outside explicit retries; temporary failures (timeouts, 429, 5xx) back off exponentially
  (5 min doubling to a 24 h ceiling) and stay retryable. Jobs are resumable — the work list is
  derived from the database, so cancelling a job and starting a new one continues where it left
  off — and progress is reported through the shared job system. Admin "recrawl stale" schedules
  fresh historical snapshots for URLs older than N days (`ARCHIVE_REARCHIVE_DAYS` does the same
  for per-crawl pairs); unchanged pages still dedupe by sha256.
- **The look (and gallery) are preserved**: at capture time the page's own stylesheets
  (allowlisted Lidl hosts, max 12 files) and up to 48 images (≤3 MB each, 24 MB total,
  `srcset`/`sizes` dropped on inlined tags) are **inlined into the stored HTML as data URIs**;
  `url(...)` references inside inlined CSS pull in a further 30 font/icon/SVG/CSS assets
  (≤1.5 MB each, 8 MB total), so typography and icons survive Lidl's CDN too. Relative URLs keep
  resolving against the pinned `<base href>`. With `ARCHIVE_INTERACTIVE=1` the page's own scripts
  hydrate the rendered DOM, so the gallery is scrollable exactly like the live site, just without
  any purchase path.
- **Admin controls** (Admin → Catalogue → Archives): start a bulk crawl (confirmation checkbox),
  recrawl stale URLs, retry temporary failures (clears backoff so the next run re-attempts them),
  request a capture for one product, view capture dates/statuses/errors, delete individual
  snapshots, clean orphaned files, and see a stat row (snapshots stored, known URLs, covered,
  pending, 404s, temp failures, last successful capture, running archive jobs) plus the **URL
  registry table** (kind, source, status badge, snapshot count, last attempt — each row links to
  the per-URL history page). Public browsing never triggers outbound fetches.
- **Legality/robots**: captures use the same public product URLs and polite pacing as the existing
  crawler, fetch nothing behind CAPTCHAs or logins, and do not bypass anti-bot measures. Snapshots
  are for personal, non-redistributed preservation via your own instance.

## Crawler mechanics (`src/lib/lidl/`)

- `catalog.ts` — country registry (host, locale, assortment, currency) and the brand taxonomy. EU shops are
  enabled by default; CH/GB are included but disabled.
- `client.ts` — HTTP client with polite delay between page fetches, retries/backoff on 401/429, pagination to
  `fetchsize` limits, and mapping of Lidl's gridbox items into `LidlItem` (price, was-price, stock badges,
  ribbons/promos, images). Search results report their total (`numFound`) so truncation is visible.
- `crawler.ts` — per run: for each enabled country × brand query, page through results (up to
  `CRAWL_MAX_PER_BRAND` items per brand query, default 3000), upsert products and
  country listings, write a `Snapshot` per listing per crawl, count new items and price changes, and record a
  `CrawlRun` (whose notes count any queries truncated by the cap — if a crawl summary shows
  `truncated > 0`, raise `CRAWL_MAX_PER_BRAND`). Note: products whose titles lack the brand
  keywords are unreachable by keyword search — those come in via the ParkPrice import.

The scheduler (see [Automated crawl schedule](#automated-crawl-schedule)) runs everything in-process;
disable it with `SCHEDULER_DISABLED=1` and drive crawls yourself via `/api/crawl` from external cron.
