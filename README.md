# BudgetLife.eu

A self-hosted European price tracker for selected own-brand products from Lidl,
Action, Continente, Leroy Merlin, and Kaufland. BudgetLife.eu collects public
product listings by market, keeps price snapshots, and provides a searchable
catalog with product details, offers, and price history.

## Retailers and markets

| Retailer | Markets configured | Product scope |
| --- | --- | --- |
| Lidl | European Lidl storefronts configured in the app | Supported Lidl own-brand catalog, including Parkside, Livarno, SilverCrest, Crivit, Esmara, Cien, and others |
| Action | Netherlands, Belgium, Germany, France, Luxembourg, Austria, Poland, Czechia, Italy, Spain, Slovakia, Portugal, Switzerland, Romania, Croatia, Slovenia | Public online catalog across all 16 requested markets |
| Continente | Portugal | Casa e Jardim non-food products only |
| Leroy Merlin | Portugal, France, Spain, Italy, Poland, Romania, Greece, Cyprus, Ukraine | Leroy Merlin own-brand products, including Dexter and other recognized house brands |
| Kaufland | Germany, Poland, Czechia, Romania, Slovakia, Bulgaria, Croatia, Moldova | PARKSIDE tools and LIVARNO home/furniture products |

Leroy Merlin has no official local storefront configured here for Belgium or
Hungary, so those requested markets are not represented by invented URLs.
Kaufland coverage follows its eight online retail markets listed above.

## Features

- One catalog with retailer and country filters, search, product pages, and
  product detail information.
- Price snapshots and country-by-country price history for supported listings.
- Offer and deal views, product watchlists, price-drop/restock/promotion alerts,
  email delivery, and optional WhatsApp delivery.
- User accounts with passwordless email sign-in; admin tools for crawl runs,
  catalog maintenance, health, and job status.
- Localized product text, archived product images, and responsive mobile/PWA UI.
- Lidl-specific leaflet and manual archive tools. These sources remain Lidl-only;
  the shared product catalog and core price tracking support the other retailers.
- Lidl listings and prices are synced from the public product API at
  `https://lidlr.unifiedberets.com`. Because that feed omits images and product
  links, missing media and canonical URLs are filled from Lidl's public JSON
  search API; product webpages are not requested. Other retailer crawlers read
  public product data, image metadata, and store-page URLs, obey each site's
  `robots.txt`, apply request pacing, and resume through per-store progress. Action products are read from public, locale-specific category listing cards; disallowed product pages
  are not requested or queued for archiving. Continente discovery stays inside Casa
  e Jardim, excludes food, and never falls back to the full grocery sitemap. Food
  products are excluded from all retailer crawls and Lidl API imports.
  Separate markets crawl concurrently with a configurable worker limit. No
  login or CAPTCHA bypass is used.
- Storefront syncs never visit or archive product webpages. Use Admin → Archives
  → Start archive crawl to capture registered product pages as a separate
  job.

## Install as an app

Open BudgetLife.eu over HTTPS and use the **Install app** button or your browser's
Install / Add to Home Screen menu. On iPhone or iPad, use Safari's Share menu and
choose **Add to Home Screen**. The app includes a lightweight offline screen; live
catalog and account features need an internet connection.

Crawling depends on each retailer's public site structure and availability.
Retailer listings and prices can change, and some products or markets may not
be exposed by a store's online catalog. The crawler stores snapshots; it does
not guarantee live in-store stock or checkout availability.

## Deploy on the VM

This setup targets `/compose/BudgetLife` and host port `3005`:

```bash
git clone https://github.com/Zoe8338/BudgetLifeEU.git /compose/BudgetLife
cd /compose/BudgetLife
cp .env.example .env
```

Edit `.env` before starting. Set `ADMIN_EMAILS` to the same email address you
will use to sign in, configure `RESEND_API_KEY` or SMTP for sign-in codes, and
set `SITE_URL` to the URL you will use to access the app. The example uses
`http://localhost:3005` and `BUDGETLIFE_PORT=3005`. Session cookies follow the
`SITE_URL` scheme: HTTPS URLs use Secure cookies, while direct HTTP access can
complete sign-in without the browser discarding the session cookie. Use HTTPS
when exposing the app publicly.

```bash
docker compose up -d --build
```

Open `http://<vm-address>:3005` (or use your reverse proxy). The database,
archived media, and translation models persist in Docker volumes. To view logs
or run a bounded crawl:

```bash
docker compose logs -f budgetlife
docker compose exec budgetlife npm run crawl -- --countries=PT,NL --max=100 --retailer-max=100

# Preview and then purge Continente crawl data; products listed by another retailer are retained
docker compose exec budgetlife npm run purge:continente
docker compose exec budgetlife npm run purge:continente -- --apply

# Run only Continente PT from Casa e Jardim, without Lidl or other retailer jobs
docker compose exec budgetlife npm run crawl:retailer -- --retailer=continente --countries=PT --max=5000

# Preview food products found in the database; hard-delete only after reviewing
docker compose exec budgetlife npm run clean:food
docker compose exec budgetlife npm run clean:food -- --apply
```

For later updates from the repository:

```bash
cd /compose/BudgetLife
./update.sh
```

`update.sh` pulls the current branch, rebuilds the containers, and keeps the
persistent volumes. If port 3005 is already occupied, choose another host port
in `.env` by changing `BUDGETLIFE_PORT`.

## Local development

Requirements: Node.js 22+, npm, and Docker Compose for the bundled translation
service.

```bash
npm ci
cp .env.example .env
npm run db:push
npm run dev
```

The development server listens on port 3000. You can run a limited crawl with:

```bash
npm run crawl -- --countries=PT,NL --max=100 --retailer-max=100
```

The `--max` option limits Lidl items per brand query; `--retailer-max` limits
items per retailer market. Crawl delays and per-market limits can be adjusted
with `RETAILER_CRAWL_DELAY_MS`, `RETAILER_MAX_ITEMS_PER_STORE`, and
`RETAILER_MAX_CATEGORY_PAGES`.

## Configuration

Copy `.env.example` to `.env`. Common settings:

- `BUDGETLIFE_PORT`: host port exposed by Compose (default `3005`).
- `SITE_URL`: URL used in links, messages, and to choose HTTPS-only session
  cookies. Set it to the app's public HTTPS URL when using a TLS reverse proxy.
- `LIDLR_API_BASE_URL`: public Lidl catalog API endpoint used for Lidl listing
  syncs (default: `https://lidlr.unifiedberets.com/api/products`).
- `LIDLR_API_DELAY_MS`: minimum wait between paginated API requests (default
  `750` ms; the public API is rate-limited).
- `RETAILER_CRAWL_CONCURRENCY`: simultaneous storefront markets (default `4`,
  maximum `12`). Lower this if a VM or retailer site needs less parallel load.
- `ADMIN_EMAILS`: comma-separated admin email allowlist.
- `RESEND_API_KEY` or `SMTP_HOST`, `SMTP_USER`, `SMTP_PASS`, `MAIL_FROM`:
  email sign-in and notification delivery.
- `AUTH_SECRET`: optional persistent session signing secret; when unset, one is
  generated and stored in the persistent data volume.
- `SCHEDULER_DISABLED=1`: disable automatic crawl and maintenance scheduling.
- `CRAWL_SECRET`: protect the crawl API when triggering crawls remotely.
- `AUTO_TRANSLATE=1`: enable the bundled local translation service.

Keep `.env` private and do not commit it. The repository includes only
`.env.example` with placeholder values.

## Project commands

```bash
npm run build       # production build
npm run start       # production server
npm run crawl -- --countries=DE,FR --max=100 --retailer-max=100
npm run leaflets -- --countries=PT,DE
npm run db:push     # update the local Prisma database schema
```

The Next.js app is in `src/app`, retailer catalogs and crawlers are in
`src/lib/retailers`, Lidl-specific crawler code remains in `src/lib/lidl`, and
the Prisma schema is in `prisma/schema.prisma`.

## Notes

BudgetLife.eu is an independent project and is not affiliated with Lidl,
Action, Continente, Leroy Merlin, or Kaufland. Store names and trademarks belong
to their respective owners. Use the crawler responsibly and follow the source
sites' terms and applicable laws.
