import Link from "next/link";
import type { CSSProperties } from "react";
import fs from "node:fs";
import path from "node:path";
import { redirect } from "next/navigation";
import { notFound } from "next/navigation";
import { currentUser } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { currentAdmin, roleCan, adminRole, type AdminRole } from "@/lib/admin";
import { COUNTRIES } from "@/lib/lidl/catalog";
import { enabledCountries } from "@/lib/countries";
import { UI_LANGUAGES, uiLanguageLabel } from "@/lib/langs";
import { countryFlag, fmtDate, fmtDateTime, fmtArchiveStamp } from "@/lib/format";
import { pagedJobRuns, recentJobRuns } from "@/lib/jobs";
import {
  adminCancelJob,
  adminCancelNotification,
  adminCleanOrphans,
  adminCreateLeaflet,
  adminDeleteLeaflet,
  adminDeleteMedia,
  adminRetryNotification,
  adminRunJob,
  adminSaveLeaflet,
  adminSetLeafletPdf,
} from "./actions";
import { adminCheckDb, adminSendTestEmail } from "./systemActions";
import { adminRevokeSessions, adminDeleteUser, adminRetentionCleanup } from "./userActions";
import { adminToggleCountry } from "./countryActions";
import { adminCreateApiKey, adminDeleteApiKey, adminRevokeApiKey } from "./apikeyActions";
import { readKeyOnce } from "./keyonce";
import { readJobStatus } from "./job";
import { consumeFlash } from "./flash";
import {
  adminDeleteProduct,
  adminRefetchDetails,
  adminResetTranslations,
  adminTestProductTranslation,
  adminSaveProduct,
  adminSaveSpecs,
} from "./productActions";
import { adminImportParkPrice, adminMergeProducts, adminMergeSuggestion } from "./mergeActions";
import {
  adminArchiveCrawl,
  adminArchiveProduct,
  adminCleanArchiveOrphans,
  adminDeleteArchive,
  adminRecrawlStale,
  adminRetryArchive,
  adminRetryArchiveFailures,
} from "./archiveActions";
import { archiveStorageBytes } from "@/lib/archives";
import { CatalogPanel } from "./CatalogPanel";
import { findMergeSuggestions } from "@/lib/merge";
import { ToastStack, type ToastItem } from "@/components/Toast";
import { AutoRefresh } from "@/components/AutoRefresh";
import { PageNumbers } from "@/components/Pager";
import HealthPanel from "./HealthPanel";
import { Overview } from "./OverviewPanel";
import { JobRunsTable } from "./JobRunsTable";
import { CrawlLivePanel } from "./CrawlLivePanel";
import { dictFor, type TranslationKey } from "@/lib/i18n/dictionaries";
import { displayLang } from "@/lib/display";

export const dynamic = "force-dynamic";

export const metadata = { title: "Admin — BudgetLife.eu", robots: { index: false, follow: false } };

// Grouped admin navigation. Each tab carries the capability its server
// actions enforce; tabs are filtered by the signed-in admin's role. Labels
// come from the UI dictionaries — the admin panel follows the visitor's
// website language like the rest of the site.
const TAB_GROUPS: { label: TranslationKey; tabs: readonly (readonly [string, TranslationKey, string])[] }[] = [
  { label: "admin.dashboard", tabs: [["overview", "admin.tab.overview", "view"], ["audit", "admin.tab.audit", "audit"]] },
  {
    label: "admin.catalogue",
    tabs: [
      ["products", "admin.tab.products", "products"],
      ["catalog", "admin.tab.catalog", "quality"],
      ["quality", "admin.tab.quality", "quality"],
      ["prices", "admin.tab.prices", "prices"],
      ["leaflets", "admin.tab.leaflets", "leaflets"],
      ["media", "admin.tab.media", "media"],
      ["archives", "admin.tab.archives", "media"],
    ],
  },
  {
    label: "admin.operations",
    tabs: [["jobs", "admin.tab.jobs", "jobs"], ["countries", "admin.tab.countries", "countries"], ["notifications", "admin.tab.notifications", "notifications"]],
  },
  { label: "admin.users", tabs: [["users", "admin.users", "users"]] },
  { label: "admin.system", tabs: [["api", "admin.tab.api", "api"], ["system", "admin.tab.system", "system"]] },
];

const TABS = TAB_GROUPS.flatMap((g) => g.tabs);


async function Tabs({ active, role }: { active: string; role: AdminRole }) {
  const tr = dictFor(await displayLang());
  return (
    <nav className="admin-tabs" style={{ flexWrap: "wrap", rowGap: 6 }}>
      {TAB_GROUPS.map((grp) => {
        const tabs = grp.tabs.filter(([, , cap]) => roleCan(role, cap));
        if (!tabs.length) return null;
        return (
          <span key={grp.label} style={{ display: "inline-flex", gap: 4, alignItems: "center" }}>
            <span className="meta" style={{ padding: "0 2px" }}>{tr(grp.label)}</span>
            {tabs.map(([id, labelKey]) => (
              <Link
                key={id}
                href={`/admin?tab=${id}`}
                className="admin-tab"
                style={
                  active === id
                    ? { background: "var(--accent)", color: "var(--on-accent, #fff)", borderColor: "transparent" }
                    : undefined
                }
              >
                {tr(labelKey)}
              </Link>
            ))}
          </span>
        );
      })}
    </nav>
  );
}

// Action results + background-job status as toasts at the top of the site,
// each disappearing by itself after 10 seconds.
// A page load is not a notification event: only a just-consumed flash
// message (set by an action the admin just performed) or a job that is
// running / finished within the last 2 minutes produces a toast. Older
// finished/failed jobs are visible in the Jobs tab history instead of
// replaying on every admin navigation.
const JOB_TOAST_WINDOW_MS = 2 * 60 * 1000;

async function AdminToasts() {
  const items: ToastItem[] = [];
  const flash = consumeFlash();
  if (flash) {
    items.push({ id: "flash", ok: flash.ok, title: flash.ok ? "✓ Done" : "✗ Failed", detail: flash.message });
  }
  const job = await readJobStatus();
  if (job) {
    const running = job.status === "running" || job.status === "cancelling";
    const finishedRecently =
      !running &&
      job.finishedAt !== null &&
      Date.now() - job.finishedAt.getTime() < JOB_TOAST_WINDOW_MS;
    if (running || finishedRecently) {
      items.push({
        id: `job:${job.id}`,
        ok: running ? true : job.status === "succeeded",
        title: running ? `Running: ${job.name}` : job.status === "succeeded" ? `Finished: ${job.name}` : `Failed: ${job.name}`,
        detail: [
          job.detail || job.error,
          running ? `started ${fmtDate(job.startedAt)} — refresh for updates` : job.finishedAt ? `finished ${fmtDate(job.finishedAt)}` : null,
        ]
          .filter(Boolean)
          .join("\n"),
      });
    }
  }
  return <ToastStack items={items} />;
}

async function Jobs({ page }: { page: number }) {
  const [{ runs, total, page: current, totalPages }, enabled] = await Promise.all([pagedJobRuns(page, 8), enabledCountries()]);
  const countrySelect = (
    <select name="cc" defaultValue={enabled[0]?.code ?? "PT"} className="input">
      {enabled.map((c) => (
        <option key={c.code} value={c.code}>{countryFlag(c.code)} {c.code}</option>
      ))}
    </select>
  );
  const limitInput = (placeholder: string) => (
    <input className="input" name="max" type="number" placeholder={placeholder} min={1} />
  );
  // distinct source languages across the enabled storefronts (for the
  // translate-everything language scope)
  const langNames = new Intl.DisplayNames(["en"], { type: "language" });
  const langOptions = [...new Map(enabled.map((c) => [c.locale.split("_")[0], c.code])).entries()]
    .map(([lang, sampleCc]) => ({ code: lang, label: `${langNames.of(lang) ?? lang} (${lang})`, sampleCc }))
    .sort((a, b) => a.label.localeCompare(b.label));
  const confirmBox = (
    <label className="check">
      <input type="checkbox" name="confirm" required />
      I understand this job touches every enabled country
    </label>
  );
  // live product-level crawl progress: the newest running crawl job reports a
  // structured state snapshot (persisted, so a page refresh keeps it)
  const runningCrawl = runs.find((r) => r.type === "crawl" && (r.status === "running" || r.status === "cancelling") && r.crawlState);
  return (
    <>
    {runningCrawl ? <CrawlLivePanel job={runningCrawl} crawlState={runningCrawl.crawlState} /> : null}
    <div className="grid" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(260px, 1fr))" }}>
      <form action={adminRunJob} className="card" style={{ padding: 14, display: "grid", gap: 8 }}>
        <input type="hidden" name="job" value="crawl-all" />
        <strong>Crawl all storefronts</strong>
        <span className="meta">Syncs Lidl listings from the Lidlr API and crawls the other retailer catalogs. It never visits product pages; run the separate archive crawl from the Archives tab for page snapshots.</span>
        {confirmBox}
        <button className="button" type="submit">Start crawl (all)</button>
      </form>
      <form action={adminRunJob} className="card" style={{ padding: 14, display: "grid", gap: 8 }}>
        <input type="hidden" name="job" value="crawl-country" />
        <strong>Crawl one country</strong>
        {countrySelect}
        <button className="button" type="submit">Start crawl</button>
      </form>
      <form action={adminRunJob} className="card" style={{ padding: 14, display: "grid", gap: 8 }}>
        <input type="hidden" name="job" value="leaflets-all" />
        <strong>Fetch leaflets — all countries</strong>
        <span className="meta">Discover + archive new leaflet PDFs for every storefront.</span>
        {confirmBox}
        <button className="button" type="submit">Fetch leaflets (all)</button>
      </form>
      <form action={adminRunJob} className="card" style={{ padding: 14, display: "grid", gap: 8 }}>
        <input type="hidden" name="job" value="leaflets-country" />
        <strong>Fetch leaflets — one country</strong>
        {countrySelect}
        <button className="button" type="submit">Fetch leaflets</button>
      </form>
      <form action={adminRunJob} className="card" style={{ padding: 14, display: "grid", gap: 8 }}>
        <input type="hidden" name="job" value="tr-pair-test" />
        <strong>Translation pair test</strong>
        <span className="meta">
          On-demand diagnostic: runs a REAL inference for one source → target
          pair (following its direct model or English-pivot route) and reports
          the result. The catalogue is translated on demand while visitors
          browse — there is deliberately no bulk pre-translation job.
        </span>
        <div style={{ display: "grid", gap: 8, gridTemplateColumns: "1fr 1fr" }}>
          <label className="meta">from (storefront language)
            <select name="from" defaultValue={langOptions[0]?.code ?? "de"} className="input">
              {langOptions.map((l) => (
                <option key={l.code} value={l.code}>{l.label}</option>
              ))}
            </select>
          </label>
          <label className="meta">to (website language)
            <select name="to" defaultValue="en" className="input">
              {UI_LANGUAGES.map((l) => (
                <option key={l.code} value={l.code}>{uiLanguageLabel(l.code)}</option>
              ))}
            </select>
          </label>
        </div>
        <button className="button" type="submit">Run pair test</button>
      </form>
      <form action={adminRunJob} className="card" style={{ padding: 14, display: "grid", gap: 8 }}>
        <input type="hidden" name="job" value="manuals" />
        <strong>Manuals + descriptions</strong>
        {limitInput("limit (default 150)")}
        <button className="button" type="submit">Run manuals pass</button>
      </form>
      <form action={adminRunJob} className="card" style={{ padding: 14, display: "grid", gap: 8 }}>
        <input type="hidden" name="job" value="images" />
        <strong>Archive images</strong>
        {limitInput("limit (default 400)")}
        <button className="button" type="submit">Run image pass</button>
      </form>
      <form action={adminRunJob} className="card" style={{ padding: 14, display: "grid", gap: 8 }}>
        <input type="hidden" name="job" value="offers-eval" />
        <strong>Re-evaluate leaflet offers</strong>
        <span className="meta">Match stored leaflet offers against tracked products and queue notifications.</span>
        <button className="button" type="submit">Evaluate offers</button>
      </form>
      <form action={adminRunJob} className="card" style={{ padding: 14, display: "grid", gap: 8 }}>
        <input type="hidden" name="job" value="parkprice" />
        <strong>Import from ParkPrice</strong>
        <span className="meta">
          Match ParkPrice&apos;s English titles, descriptions, images and manual links onto crawled products
          (via IAN numbers, so run a crawl first). Polite: 3 s between requests, resumes from
          cached progress. Limit = pages to process this run. For specific products only,
          use the targeted import on the Products tab.
        </span>
        {limitInput("limit (default 300)")}
        <label className="check">
          <input type="checkbox" name="createMissing" />
          create missing products (shells keyed <code>IAN-&lt;ian&gt;</code>)
        </label>
        <label className="check">
          <input type="checkbox" name="refetch" />
          re-fetch pages already processed (only this bulk import caches pages —
          the specific-products import always re-fetches)
        </label>
        {confirmBox}
        <button className="button" type="submit">Start ParkPrice import</button>
      </form>
    </div>
    <h2 style={{ marginTop: 24 }}>Job history</h2>
    <p className="meta">Durable record of every admin job run — survives restarts. Scheduled crawls are recorded per country on the Overview tab.</p>
    <JobRunsTable runs={runs} />
    <div className="pager">
      <PageNumbers page={current} totalPages={totalPages} href={(n) => `/admin?tab=jobs&jpage=${n}`} />
      <span style={{ alignSelf: "center", color: "var(--muted)", fontSize: 13 }}>
        {total} run{total === 1 ? "" : "s"} · page {current} / {totalPages}
      </span>
    </div>
    </>
  );
}

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

function dataDir(): string {
  return path.resolve(process.env.DATA_DIR || "data");
}

function isoDate(d: Date | null): string {
  return d ? d.toISOString().slice(0, 10) : "";
}

function isoDateTime(d: Date | null): string {
  return d ? d.toISOString().slice(0, 16) : "";
}

function fmtSize(bytes: number | null): string {
  return bytes ? ` · ${(bytes / 1024 / 1024).toFixed(1)} MB` : "";
}

type LeafletRow = Awaited<ReturnType<typeof prisma.leaflet.findMany>>[number];

const fieldGrid: CSSProperties = { display: "grid", gap: 10, gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))" };

function LeafletFields({ l, countryCode }: { l?: LeafletRow; countryCode: string }) {
  return (
    <div style={fieldGrid}>
      <label className="meta">country
        <select className="input" name="countryCode" defaultValue={l?.countryCode ?? countryCode} style={{ width: "100%" }}>
          {COUNTRIES.filter((c) => c.enabled).map((c) => <option key={c.code} value={c.code}>{countryFlag(c.code)} {c.code} — {c.name}</option>)}
        </select>
      </label>
      <label className="meta">name * (shown in lists)
        <input className="input" name="name" defaultValue={l?.name ?? ""} required style={{ width: "100%" }} />
      </label>
      <label className="meta">title (e.g. Natal / Christmas)
        <input className="input" name="title" defaultValue={l?.title ?? ""} style={{ width: "100%" }} />
      </label>
      <label className="meta">flyer ID {l ? "(moving the archived PDF follows this)" : "(blank = auto-generate)"}
        <input className="input" name="flyerId" defaultValue={l?.flyerId ?? ""} style={{ width: "100%" }} />
      </label>
      <label className="meta">valid from
        <input className="input" name="validFrom" type="date" defaultValue={isoDate(l?.validFrom ?? null)} style={{ width: "100%" }} />
      </label>
      <label className="meta">valid until
        <input className="input" name="validUntil" type="date" defaultValue={isoDate(l?.validUntil ?? null)} style={{ width: "100%" }} />
      </label>
      <label className="meta">cover image URL
        <input className="input" name="coverUrl" defaultValue={l?.coverUrl ?? ""} style={{ width: "100%" }} />
      </label>
      <label className="meta">source PDF URL
        <input className="input" name="pdfUrl" defaultValue={l?.pdfUrl ?? ""} style={{ width: "100%" }} />
      </label>
      <label className="meta">view URL (Lidl flyer page)
        <input className="input" name="viewUrl" defaultValue={l?.viewUrl ?? ""} style={{ width: "100%" }} />
      </label>
      <label className="meta">pages
        <input className="input" name="pages" type="number" min={0} defaultValue={l?.pages ?? ""} style={{ width: "100%" }} />
      </label>
      <label className="meta">size (bytes)
        <input className="input" name="sizeBytes" type="number" min={0} defaultValue={l?.sizeBytes ?? ""} style={{ width: "100%" }} />
      </label>
      <label className="meta">sha256 (blank = recompute on PDF change)
        <input className="input" name="sha256" defaultValue={l?.sha256 ?? ""} style={{ width: "100%" }} />
      </label>
      <label className="meta">fetched at
        <input className="input" name="fetchedAt" type="datetime-local" defaultValue={isoDateTime(l?.fetchedAt ?? null)} style={{ width: "100%" }} />
      </label>
      <label className="meta">archived at
        <input className="input" name="archivedAt" type="datetime-local" defaultValue={isoDateTime(l?.archivedAt ?? null)} style={{ width: "100%" }} />
      </label>
      <label className="check">
        <input type="checkbox" name="pdfStored" defaultChecked={l?.pdfStored ?? false} />
        PDF archived on server
      </label>
    </div>
  );
}

async function Leaflets({ cc }: { cc: string | null }) {
  // Country buttons first (like the public archive page), then the chosen
  // country's leaflets grouped by year → month.
  if (!cc) {
    const grouped = await prisma.leaflet.groupBy({ by: ["countryCode"], _count: { _all: true } });
    const counts = new Map(grouped.map((g) => [g.countryCode, g._count._all]));
    const enabled = await enabledCountries();
    return (
      <>
        <p className="meta">Pick a storefront to manage its archived leaflets.</p>
        <div className="grid" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(170px, 1fr))" }}>
          {enabled.map((c) => {
            const n = counts.get(c.code) ?? 0;
            return (
              <Link
                key={c.code}
                href={`/admin?tab=leaflets&cc=${c.code}`}
                className="card country-card"
                style={n === 0 ? { opacity: 0.55 } : undefined}
              >
                <div className="title">
                  {countryFlag(c.code)} {c.name} <span className="badge">{c.code}</span>
                </div>
                <div className="meta">{n} leaflet{n === 1 ? "" : "s"}{n === 0 ? " — nothing archived yet" : ""}</div>
              </Link>
            );
          })}
        </div>
      </>
    );
  }

  const country = COUNTRIES.find((c) => c.code === cc);
  const leaflets = await prisma.leaflet.findMany({
    where: { countryCode: cc },
    orderBy: [{ validFrom: "desc" }, { fetchedAt: "desc" }],
  });

  // Every PDF sitting in the country's folder, with its claimant (if any) —
  // all of them are selectable when adding or replacing a leaflet's document.
  const dir = path.join(dataDir(), "leaflets", cc);
  const claimByFile = new Map<string, number>(leaflets.filter((l) => l.pdfStored).map((l) => [`${l.flyerId}.pdf`, l.id] as const));
  const serverPdfs = fs.existsSync(dir)
    ? fs.readdirSync(dir)
        .filter((f) => f.endsWith(".pdf"))
        .sort()
        .map((f) => ({ name: f, claimedBy: claimByFile.get(f) ?? null, size: fs.statSync(path.join(dir, f)).size }))
    : [];

  // Group by the month each leaflet starts in (year → month), newest first —
  // mirrors the public archive page's structure.
  const years = new Map<number, Map<number, LeafletRow[]>>();
  for (const l of leaflets) {
    const anchor = l.validFrom ?? l.validUntil ?? l.fetchedAt;
    const y = anchor.getFullYear();
    const m = anchor.getMonth();
    if (!years.has(y)) years.set(y, new Map());
    const months = years.get(y)!;
    if (!months.has(m)) months.set(m, []);
    months.get(m)!.push(l);
  }
  const sortedYears = [...years.keys()].sort((a, b) => b - a);
  const serverPdfSelect = () => (
    <label className="meta">
      PDFs already on the server
      <select className="input" name="src" style={{ width: "100%" }}>
        <option value="">— choose a PDF on the server —</option>
        {serverPdfs.map((f) => (
          <option key={f.name} value={f.name}>
            {f.name}
            {f.claimedBy ? ` (in use by #${f.claimedBy} — gets copied)` : " (unclaimed)"}
            {` · ${(f.size / 1024 / 1024).toFixed(1)} MB`}
          </option>
        ))}
      </select>
    </label>
  );
  const unclaimed = serverPdfs.filter((f) => !f.claimedBy).length;

  return (
    <>
      <p style={{ display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap" }}>
        <Link href="/admin?tab=leaflets" className="button ghost">← All countries</Link>
        <strong>{country?.name ?? cc}</strong>
        <span className="meta">
          {leaflets.length} leaflet{leaflets.length === 1 ? "" : "s"} · {serverPdfs.length} PDF(s) on the server
          {unclaimed ? ` (${unclaimed} unclaimed)` : ""}
        </span>
      </p>

      <h2>Add a leaflet</h2>
      <form action={adminCreateLeaflet} className="card" style={{ padding: 16, display: "grid", gap: 10 }}>
        <LeafletFields countryCode={cc} />
        <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "end" }}>
          {serverPdfs.length ? serverPdfSelect() : null}
          <label className="meta">…and/or upload a PDF now
            <input className="input" type="file" name="pdf" accept="application/pdf" />
          </label>
          <label className="meta" style={{ flex: "1 1 240px", minWidth: 0, maxWidth: 420 }}>or paste a PDF link (server downloads it)
            <input className="input" type="url" name="url" placeholder="https://…/flyer.pdf" style={{ width: "100%" }} />
          </label>
          <button className="button" type="submit">Create leaflet</button>
        </div>
      </form>

      {sortedYears.map((y) => (
        <div key={y}>
          <h2 style={{ marginTop: 24 }}>{y}</h2>
          {[...years.get(y)!.keys()].sort((a, b) => b - a).map((m) => (
            <div key={m} style={{ marginTop: 12 }}>
              <h3 style={{ margin: "0 0 8px", fontSize: 15 }}>{MONTHS[m]}</h3>
              <div style={{ display: "grid", gap: 14 }}>
                {years.get(y)!.get(m)!.map((l) => (
                  <div key={l.id} className="card" style={{ padding: 16, display: "grid", gap: 10 }}>
                    <div style={{ display: "flex", gap: 10, alignItems: "baseline", flexWrap: "wrap" }}>
                      <strong>#{l.id}</strong>
                      <span>{l.name}{l.title ? ` — ${l.title}` : ""}</span>
                      <span className="meta">
                        {l.validFrom && l.validUntil ? `${fmtDate(l.validFrom)} – ${fmtDate(l.validUntil)}` : "undated"}
                        {fmtSize(l.sizeBytes)}
                        {l.pdfStored ? (fs.existsSync(path.join(dir, `${l.flyerId}.pdf`)) ? " · PDF on server ✓" : " · PDF MISSING on server") : " · no archived PDF"}
                      </span>
                      {l.pdfStored ? (
                        <a className="meta" href={`/api/leaflets/${l.id}/pdf?v=${(l.sha256 ?? l.archivedAt?.toISOString() ?? String(l.fetchedAt)).slice(0, 12)}`} target="_blank">view PDF ↗</a>
                      ) : null}
                    </div>
                    <form action={adminSaveLeaflet} style={{ display: "grid", gap: 10 }}>
                      <input type="hidden" name="id" value={l.id} />
                      <LeafletFields l={l} countryCode={cc} />
                      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                        <button className="button" type="submit">Save all fields</button>
                        <button className="button ghost" type="submit" formAction={adminDeleteLeaflet} style={{ color: "crimson", borderColor: "crimson" }}>Delete leaflet</button>
                      </div>
                    </form>
                    <div style={{ borderTop: "1px solid var(--border)", paddingTop: 10 }}>
                      {/* One control, one button: upload a file, choose a PDF
                          from the server list, or paste a link — whichever you
                          filled in wins (file > server list > link). */}
                      <form action={adminSetLeafletPdf} style={{ display: "grid", gap: 8 }}>
                        <input type="hidden" name="id" value={l.id} />
                        <div style={{ display: "flex", gap: 12, flexWrap: "wrap", alignItems: "end" }}>
                          <label className="meta">archived PDF — upload a file
                            <input className="input" type="file" name="pdf" accept="application/pdf" />
                          </label>
                          {serverPdfs.length ? serverPdfSelect() : null}
                          <label className="meta" style={{ flex: "1 1 240px", minWidth: 0, maxWidth: 420 }}>or paste a PDF link (server downloads it)
                            <input className="input" type="url" name="url" placeholder="https://…/flyer.pdf" style={{ width: "100%" }} />
                          </label>
                        </div>
                        <div>
                          <button className="button ghost" type="submit">Save PDF (upload / server selection / link)</button>
                        </div>
                      </form>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      ))}
      {leaflets.length === 0 ? <div className="empty">Nothing archived for {cc} yet — use the form above to add one, or run a leaflet fetch from the Jobs tab.</div> : null}
    </>
  );
}

function InfoTableEditor({ erp, specsRaw }: { erp: string; specsRaw: string | null }) {
  let rows: { k: string; v: string }[] = [];
  try {
    const parsed = specsRaw ? (JSON.parse(specsRaw) as { k: string; v: string }[]) : [];
    if (Array.isArray(parsed)) rows = parsed.filter((r) => r && typeof r.k === "string");
  } catch {
    // unparseable stored JSON — start clean rather than crash
  }
  return (
    <details style={{ borderTop: "1px solid var(--border)", paddingTop: 10, marginTop: 8 }}>
      <summary style={{ cursor: "pointer", fontWeight: 700 }}>
        Info table (the label/value list shown next to the description) — {rows.length} row{rows.length === 1 ? "" : "s"}
      </summary>
      <form action={adminSaveSpecs} style={{ display: "grid", gap: 10, marginTop: 10 }}>
        <input type="hidden" name="erp" value={erp} />
        <input type="hidden" name="specCount" value={rows.length} />
        {rows.map((r, i) => (
          <div key={i} className="spec-row">
            <input className="input" name={`specK${i}`} defaultValue={r.k} placeholder="label" />
            <input className="input" name={`specV${i}`} defaultValue={r.v} placeholder="value" />
            <label className="check" style={{ margin: 0 }}>
              <input type="checkbox" name={`specDel${i}`} /> remove
            </label>
          </div>
        ))}
        <div className="meta">Add up to three new rows (label → value) per save:</div>
        {[0, 1, 2].map((i) => (
          <div key={i} className="spec-row-new">
            <input className="input" name={`newK${i}`} placeholder="new label" />
            <input className="input" name={`newV${i}`} placeholder="new value" />
          </div>
        ))}
        <div>
          <button className="button" type="submit">Save info table</button>
        </div>
      </form>
    </details>
  );
}

// ---- Products tab: ParkPrice import + merge panels --------------------------

async function MergeSuggestions() {
  const suggestions = await findMergeSuggestions(10);
  if (!suggestions.length) {
    return (
      <div className="meta" style={{ marginTop: 12 }}>
        No duplicate candidates right now. Suggestions appear here automatically when two
        products share an IAN number or the same title words — e.g. a crawled product vs an
        IAN-keyed shell created by the ParkPrice import.
      </div>
    );
  }
  const erps = [...new Set(suggestions.flatMap((s) => [s.keep, s.drop]))];
  const rows = await prisma.product.findMany({
    where: { erpNumber: { in: erps } },
    select: {
      erpNumber: true,
      title: true,
      titleEn: true,
      brandName: true,
      ians: true,
      removed: true,
      firstSeen: true,
      _count: { select: { listings: true, manuals: true, trackings: true, snapshots: true } },
    },
  });
  const byErp = new Map(rows.map((p) => [p.erpNumber, p]));
  return (
    <div style={{ display: "grid", gap: 12, marginTop: 12 }}>
      {suggestions.map((s, i) => {
        const a = byErp.get(s.keep);
        const b = byErp.get(s.drop);
        if (!a || !b) return null;
        const mini = (p: NonNullable<typeof a>) => (
          <div style={{ flex: "1 1 260px", minWidth: 0 }}>
            <div style={{ display: "flex", gap: 8, alignItems: "baseline", flexWrap: "wrap" }}>
              <strong>{p.erpNumber}</strong>
              {p.erpNumber.startsWith("IAN-") ? <span className="meta">(ParkPrice shell)</span> : null}
              {p.removed ? <span className="meta">(removed)</span> : null}
            </div>
            <div>{p.titleEn || p.title}</div>
            {p.titleEn && p.title !== p.titleEn ? <div className="meta">{p.title}</div> : null}
            <div className="meta">
              {p.brandName ?? "no brand"} · {p._count.listings} listing{p._count.listings === 1 ? "" : "s"} ·{" "}
              {p._count.snapshots} snapshot{p._count.snapshots === 1 ? "" : "s"} · {p._count.manuals} manual
              {p._count.manuals === 1 ? "" : "s"} · {p._count.trackings} tracking{p._count.trackings === 1 ? "" : "s"}
            </div>
            <div className="meta">IANs: {p.ians ? p.ians : "—"}</div>
            <div className="meta">first seen {fmtDate(p.firstSeen)}</div>
          </div>
        );
        return (
          <form key={`${s.keep}|${s.drop}`} action={adminMergeSuggestion} className="card" style={{ padding: 14 }}>
            <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
              {mini(a)}
              {mini(b)}
            </div>
            <div className="meta" style={{ marginTop: 6 }}>
              Why: {s.reasons.join(" + ")}
            </div>
            <input type="hidden" name="erpA" value={s.keep} />
            <input type="hidden" name="erpB" value={s.drop} />
            <div style={{ display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap", marginTop: 8 }}>
              <label className="check">
                <input type="radio" name="keep" value="a" defaultChecked /> keep {s.keep}
              </label>
              <label className="check">
                <input type="radio" name="keep" value="b" /> keep {s.drop}
              </label>
              <button className="button" type="submit">Merge these duplicates</button>
            </div>
          </form>
        );
      })}
    </div>
  );
}

const PRODUCT_FILTERS: readonly (readonly [string, string, object])[] = [
  ["", "All", {}],
  ["removed", "Removed", { removed: true }],
  ["noEn", "Missing English title", { titleEn: null, removed: false }],
  ["noImage", "Missing image", { imageUrl: null, removed: false }],
  ["noIans", "Missing IANs", { ians: null, removed: false }],
];

const PRODUCTS_PAGE = 20;

async function MergePreview({ keep, drop }: { keep: string; drop: string }) {
  const rows = await prisma.product.findMany({
    where: { erpNumber: { in: [keep, drop] } },
    include: { _count: { select: { listings: true, manuals: true, trackings: true, snapshots: true, notifications: true } } },
  });
  const a = rows.find((r) => r.erpNumber === keep);
  const b = rows.find((r) => r.erpNumber === drop);
  if (!a || !b) {
    return <div className="empty" style={{ marginTop: 12 }}>Both ERP numbers must exist in the catalog to preview a merge.</div>;
  }
  const cmp: [string, string | null, string | null][] = [
    ["title", a.title, b.title],
    ["title EN", a.titleEn, b.titleEn],
    ["brand", a.brandName, b.brandName],
    ["IANs", a.ians, b.ians],
    ["image", a.imageUrl, b.imageUrl],
    ["listings", String(a._count.listings), String(b._count.listings)],
    ["snapshots", String(a._count.snapshots), String(b._count.snapshots)],
    ["trackings", String(a._count.trackings), String(b._count.trackings)],
    ["notifications", String(a._count.notifications), String(b._count.notifications)],
    ["manuals", String(a._count.manuals), String(b._count.manuals)],
    ["first seen", fmtDate(a.firstSeen), fmtDate(b.firstSeen)],
    ["last seen", fmtDate(a.lastSeen), fmtDate(b.lastSeen)],
  ];
  return (
    <div className="card" style={{ padding: 16, marginTop: 12, borderColor: "var(--accent)" }}>
      <strong>Merge preview</strong>
      <p className="meta" style={{ marginTop: 4 }}>
        <strong>{keep}</strong> survives; <strong>{drop}</strong> is deleted and everything moves onto {keep}.
        Empty fields on {keep} are filled from {drop}. Merging is transactional and audited; it cannot be undone.
      </p>
      <div style={{ overflowX: "auto", marginTop: 8 }}>
        <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
          <thead>
            <tr>
              <th className="meta" style={{ textAlign: "left", padding: 4 }}>field</th>
              <th className="meta" style={{ textAlign: "left", padding: 4 }}>keep: {keep}</th>
              <th className="meta" style={{ textAlign: "left", padding: 4 }}>drop: {drop}</th>
            </tr>
          </thead>
          <tbody>
            {cmp.map(([k, va, vb]) => (
              <tr key={k} style={{ borderTop: "1px solid var(--border, #ddd)" }}>
                <td className="meta" style={{ padding: 4 }}>{k}</td>
                <td style={{ padding: 4, overflowWrap: "anywhere" }}>{va || "—"}</td>
                <td style={{ padding: 4, overflowWrap: "anywhere" }}>{vb || "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <form action={adminMergeProducts} style={{ display: "grid", gap: 8, marginTop: 12 }}>
        <input type="hidden" name="keep" value={keep} />
        <input type="hidden" name="drop" value={drop} />
        <label className="check">
          <input type="checkbox" name="confirm" required />
          I have reviewed the comparison and want to merge {drop} into {keep}
        </label>
        <div><button className="button" type="submit" style={{ color: "crimson", borderColor: "crimson" }}>Merge now</button></div>
      </form>
    </div>
  );
}

async function Products({ q, filter, page, keep, drop }: { q: string; filter: string; page: number; keep: string; drop: string }) {
  const filterDef = PRODUCT_FILTERS.find(([id]) => id === filter);
  const where = { ...(filterDef ? filterDef[2] : {}), ...(q ? { OR: [
    { erpNumber: { contains: q } },
    { title: { contains: q } },
    { titleEn: { contains: q } },
    { brandName: { contains: q } },
  ] } : {}) };
  const [total, results] = await Promise.all([
    q || filter ? prisma.product.count({ where }) : Promise.resolve(0),
    q || filter
      ? prisma.product.findMany({ where, orderBy: { lastSeen: "desc" }, skip: (page - 1) * PRODUCTS_PAGE, take: PRODUCTS_PAGE })
      : Promise.resolve([]),
  ]);
  const pageCount = Math.max(1, Math.ceil(total / PRODUCTS_PAGE));
  const baseQs = (p: number) => `/admin?tab=products&q=${encodeURIComponent(q)}&filter=${encodeURIComponent(filter)}&ppage=${p}`;
  return (
    <>
      <form method="get" action="/admin" style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
        <input type="hidden" name="tab" value="products" />
        <input className="input" type="search" name="q" defaultValue={q} placeholder="Search by ERP, IAN, title or brand…" style={{ flex: "1 1 320px" }} />
        <select className="input" name="filter" defaultValue={filter} style={{ maxWidth: 220 }}>
          {PRODUCT_FILTERS.map(([id, label]) => (
            <option key={id} value={id}>{label}</option>
          ))}
        </select>
        <button className="button" type="submit">Search</button>
      </form>
      {(q || filter) && results.length === 0 ? <div className="empty">No products match.</div> : null}
      {keep && drop ? <MergePreview keep={keep} drop={drop} /> : null}
      {pageCount > 1 ? (
        <div style={{ display: "flex", gap: 8, marginTop: 12, flexWrap: "wrap" }}>
          {page > 1 ? <Link className="button ghost" href={baseQs(page - 1)}>← Prev</Link> : null}
          <span className="meta">{total} product(s) · page {page}/{pageCount}</span>
          {page < pageCount ? <Link className="button ghost" href={baseQs(page + 1)}>Next →</Link> : null}
        </div>
      ) : null}

      <details className="card" style={{ padding: 14, marginTop: 16 }} open={!q}>
        <summary><strong>Import from ParkPrice (specific products)</strong></summary>
        <form action={adminImportParkPrice} style={{ display: "grid", gap: 10, marginTop: 10 }}>
          <span className="meta">
            Paste ParkPrice product URLs, URL slugs or IAN numbers — one per line, max 25.
            Matched products get ParkPrice&apos;s English title, description, images and manual links
            (fields that are still empty). Run a crawl first so crawled products carry IANs.
            These pages are always re-fetched — cached bulk-import progress is ignored here.
          </span>
          <textarea
            className="input"
            name="targets"
            rows={4}
            placeholder={"521608\nhttps://www.park-price.com/en/product/…"}
            style={{ width: "100%" }}
          />
          <label className="check">
            <input type="checkbox" name="createMissing" />
            create missing products (shell keyed <code>IAN-&lt;ian&gt;</code> with English title,
            image and manuals — merge it with the real product later if one turns up)
          </label>
          <label className="check">
            <input type="checkbox" name="dryRun" /> dry run (report what would happen, write nothing)
          </label>
          <div>
            <button className="button" type="submit">Import these</button>
          </div>
        </form>
      </details>

      <details className="card" style={{ padding: 14, marginTop: 12 }} open={!q}>
        <summary><strong>Merge duplicate products</strong></summary>
        <div style={{ display: "grid", gap: 10, marginTop: 10 }}>
          <form method="get" action="/admin" style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
            <input type="hidden" name="tab" value="products" />
            <input className="input" name="keep" placeholder="keep ERP…" style={{ flex: "1 1 150px", minWidth: 0, maxWidth: 220 }} />
            <input className="input" name="drop" placeholder="merge (delete) ERP…" style={{ flex: "1 1 150px", minWidth: 0, maxWidth: 220 }} />
            <button className="button" type="submit">Preview merge</button>
          </form>
          <span className="meta">
            Previewing shows a field-by-field comparison and dependency counts first; merging
            moves all listings, snapshots, trackings, notifications, manuals and leaflet
            offers onto the kept product, fills its empty fields from the other, and deletes
            the duplicate.
          </span>
          <strong style={{ marginTop: 4 }}>Suggested duplicates</strong>
          <MergeSuggestions />
        </div>
      </details>
      <div style={{ display: "grid", gap: 16, marginTop: 16 }}>
        {results.map((p) => (
          <div key={p.erpNumber} className="card" style={{ padding: 16 }}>
            <div style={{ display: "flex", gap: 10, alignItems: "baseline", flexWrap: "wrap" }}>
              <strong>{p.erpNumber}</strong>
              <Link href={`/products/${p.erpNumber}`} className="meta">open product page ↗</Link>
            </div>
            <form action={adminSaveProduct} style={{ display: "grid", gap: 10, marginTop: 10 }}>
              <input type="hidden" name="erp" value={p.erpNumber} />
              <div style={{ display: "grid", gap: 10, gridTemplateColumns: "repeat(auto-fit, minmax(230px, 1fr))" }}>
                <label className="meta">title (original)
                  <input className="input" name="title" defaultValue={p.title} style={{ width: "100%" }} />
                </label>
                <label className="meta">title (English)
                  <input className="input" name="titleEn" defaultValue={p.titleEn ?? ""} style={{ width: "100%" }} />
                </label>
              </div>
              <label className="meta">brand
                <input className="input" name="brandName" defaultValue={p.brandName ?? ""} style={{ width: "100%" }} />
              </label>
              <label className="meta">description (original)
                <textarea className="input" name="description" defaultValue={p.description ?? ""} rows={3} style={{ width: "100%" }} />
              </label>
              <label className="meta">description (English)
                <textarea className="input" name="descriptionEn" defaultValue={p.descriptionEn ?? ""} rows={3} style={{ width: "100%" }} />
              </label>
              <label className="check">
                <input type="checkbox" name="removed" defaultChecked={p.removed} />
                mark as removed (hides it from the catalog without deleting history)
              </label>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
                <button className="button" type="submit">Save fields</button>
                <label className="meta" style={{ display: "inline-flex", gap: 6, alignItems: "center" }}>
                  test translation into
                  <select name="to" defaultValue="en" className="input" style={{ width: "auto" }}>
                    {UI_LANGUAGES.map((l) => (
                      <option key={l.code} value={l.code}>{l.code}</option>
                    ))}
                  </select>
                </label>
                <button className="button ghost" type="submit" formAction={adminTestProductTranslation}>Run diagnostic (no data changes)</button>
                <button className="button ghost" type="submit" formAction={adminResetTranslations}>Invalidate translation cache</button>
                <button className="button ghost" type="submit" formAction={adminRefetchDetails}>Re-fetch description + manuals from Lidl</button>
              </div>
            </form>
            <InfoTableEditor erp={p.erpNumber} specsRaw={p.specsEn ?? p.specs} />
            <form action={adminDeleteProduct} style={{ marginTop: 8 }}>
              <input type="hidden" name="erp" value={p.erpNumber} />
              <button className="button ghost" type="submit" style={{ color: "crimson", borderColor: "crimson" }}>
                Delete product entirely
              </button>
            </form>
          </div>
        ))}
      </div>
    </>
  );
}

// ---- Audit tab --------------------------------------------------------------

const AUDIT_PAGE_SIZE = 50;

async function Audit({ page }: { page: number }) {
  const total = await prisma.auditEvent.count();
  const events = await prisma.auditEvent.findMany({
    orderBy: { createdAt: "desc" },
    skip: (page - 1) * AUDIT_PAGE_SIZE,
    take: AUDIT_PAGE_SIZE,
  });
  const pageCount = Math.max(1, Math.ceil(total / AUDIT_PAGE_SIZE));
  return (
    <>
      <p className="meta">
        Append-only trail of destructive and high-impact admin actions (deletes, merges).
        {total ? ` ${total} event${total === 1 ? "" : "s"} recorded.` : " Nothing recorded yet."}
      </p>
      <div style={{ display: "grid", gap: 8 }}>
        {events.map((e) => (
          <div key={e.id} className="card" style={{ padding: "10px 14px", display: "flex", gap: 12, alignItems: "baseline", flexWrap: "wrap" }}>
            <span className="meta">{fmtDateTime(e.createdAt)}</span>
            <strong>{e.action}</strong>
            <code className="meta" style={{ wordBreak: "break-all" }}>{e.target}</code>
            <span className="badge" style={{ color: e.outcome === "failed" ? "crimson" : "#1a7f37" }}>{e.outcome}</span>
            <span className="meta">by {e.actor}</span>
            {e.detail ? (
              <code className="meta" style={{ flex: "1 1 100%", wordBreak: "break-all" }}>{e.detail}</code>
            ) : null}
          </div>
        ))}
        {events.length === 0 ? <div className="empty">No audit events yet.</div> : null}
      </div>
      {pageCount > 1 ? (
        <div style={{ display: "flex", gap: 8, marginTop: 12, flexWrap: "wrap" }}>
          {page > 1 ? <Link className="button ghost" href={`/admin?tab=audit&page=${page - 1}`}>← Prev</Link> : null}
          <span className="meta">page {page}/{pageCount}</span>
          {page < pageCount ? <Link className="button ghost" href={`/admin?tab=audit&page=${page + 1}`}>Next →</Link> : null}
        </div>
      ) : null}
    </>
  );
}

// ---- Notifications tab (Phase 1: notification centre) -----------------------

const NOTIF_PAGE = 50;

async function Notifications({ page }: { page: number }) {
  const [pending, failedCount, total] = await Promise.all([
    prisma.notification.count({
      where: { OR: [{ viaEmail: true, emailed: false }, { viaWhatsapp: true, whatsapp: false }] },
    }),
    prisma.notification.count({
      where: {
        AND: [
          { OR: [{ viaEmail: true, emailed: false }, { viaWhatsapp: true, whatsapp: false }] },
          { OR: [{ emailAttempts: { gt: 0 } }, { whatsappAttempts: { gt: 0 } }] },
        ],
      },
    }),
    prisma.notification.count(),
  ]);
  const delivered = total - pending;
  const pageCount = Math.max(1, Math.ceil(total / NOTIF_PAGE));
  const rows = await prisma.notification.findMany({
    orderBy: { createdAt: "desc" },
    skip: (page - 1) * NOTIF_PAGE,
    take: NOTIF_PAGE,
    include: { user: { select: { email: true } } },
  });
  return (
    <>
      <div className="grid" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(160px, 1fr))" }}>
        {[
          ["Pending delivery", pending],
          ["Failed (retrying)", failedCount],
          ["Delivered", delivered],
          ["Total", total],
        ].map(([label, n]) => (
          <div key={String(label)} className="card" style={{ padding: 14 }}>
            <div className="meta">{label}</div>
            <div style={{ fontSize: 24, fontWeight: 700 }}>{n as number}</div>
          </div>
        ))}
      </div>
      <p className="meta" style={{ marginTop: 12 }}>
        Email and WhatsApp are delivered independently by a dedicated worker (default every 5 min),
        with exponential backoff per failed channel. Retrying one channel never resends a channel
        that was already delivered.
      </p>
      <form action={adminSendTestEmail} style={{ margin: "8px 0 16px", display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
        <select name="template" defaultValue="generic" style={{ maxWidth: 220 }}>
          <option value="generic">Simple test</option>
          <option value="code">Verification code (sample)</option>
          <option value="price-drop">Price-drop alert (sample)</option>
          <option value="restock">Back-in-stock alert (sample)</option>
          <option value="offer">Leaflet-offer alert (sample)</option>
        </select>
        <button className="button ghost" type="submit">Send test email to me</button>
      </form>
      <div style={{ display: "grid", gap: 8 }}>
        {rows.map((n) => {
          const emailDone = n.emailed || !n.viaEmail;
          const waDone = n.whatsapp || !n.viaWhatsapp;
          const deliveredRow = emailDone && waDone;
          const attempted = n.emailAttempts > 0 || n.whatsappAttempts > 0;
          const status = n.processing ? "processing" : deliveredRow ? "delivered" : attempted ? "failed" : "waiting";
          const statusColor = status === "delivered" ? "#1a7f37" : status === "failed" ? "crimson" : status === "processing" ? "#0969da" : "#b58105";
          const channelChip = (on: boolean, done: boolean, attempts: number, error: string | null, nextRetry: Date | null, processing: boolean, label: string) => {
            if (!on) return <span className="meta">{label}: off</span>;
            if (done) return <span className="meta" style={{ color: "#1a7f37" }}>{label}: delivered</span>;
            if (processing) return <span className="meta" style={{ color: "#0969da" }}>{label}: sending…</span>;
            if (attempts > 0) {
              return (
                <span className="meta" style={{ color: "crimson" }}>
                  {label}: failed ×{attempts}{nextRetry ? ` · retry ${fmtDateTime(nextRetry)}` : " · gave up"}
                </span>
              );
            }
            return <span className="meta">{label}: waiting{error ? " (blocked)" : ""}</span>;
          };
          return (
            <div key={n.id} className="card" style={{ padding: "10px 14px", display: "flex", flexDirection: "column", gap: 6 }}>
              <div style={{ display: "flex", gap: 12, alignItems: "baseline", flexWrap: "wrap" }}>
                <span className="meta">{fmtDateTime(n.createdAt)}</span>
                <span className="badge" style={{ color: statusColor }}>{status}</span>
                <strong style={{ flex: "1 1 240px", minWidth: 0, overflowWrap: "anywhere" }}>{n.title}</strong>
                <span className="meta">to {n.user?.email ?? `user #${n.userId}`}</span>
              </div>
              <div style={{ display: "flex", gap: 14, flexWrap: "wrap" }}>
                {channelChip(n.viaEmail, n.emailed, n.emailAttempts, n.lastEmailError, n.emailNextRetryAt, n.processing, "email")}
                {channelChip(n.viaWhatsapp, n.whatsapp, n.whatsappAttempts, n.lastWhatsappError, n.whatsappNextRetryAt, n.processing, "whatsapp")}
              </div>
              {n.emailAttempts > 0 || n.whatsappAttempts > 0 ? (
                <div className="meta" style={{ overflowWrap: "anywhere" }}>
                  {[
                    n.emailAttempts > 0 && (n.lastEmailError || "attempted") ? `email (${n.emailAttempts}×, last ${fmtDateTime(n.lastEmailAttemptAt ?? n.createdAt)}): ${n.lastEmailError ?? "no error recorded"}` : null,
                    n.whatsappAttempts > 0 && (n.lastWhatsappError || "attempted") ? `whatsapp (${n.whatsappAttempts}×, last ${fmtDateTime(n.lastWhatsappAttemptAt ?? n.createdAt)}): ${n.lastWhatsappError ?? "no error recorded"}` : null,
                  ].filter(Boolean).join(" — ")}
                </div>
              ) : null}
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                {n.viaEmail && !n.emailed ? (
                  <form action={adminRetryNotification}>
                    <input type="hidden" name="id" value={n.id} />
                    <input type="hidden" name="channel" value="email" />
                    <button className="button ghost" type="submit">Retry email</button>
                  </form>
                ) : null}
                {n.viaWhatsapp && !n.whatsapp ? (
                  <form action={adminRetryNotification}>
                    <input type="hidden" name="id" value={n.id} />
                    <input type="hidden" name="channel" value="whatsapp" />
                    <button className="button ghost" type="submit">Retry WhatsApp</button>
                  </form>
                ) : null}
                {!deliveredRow ? (
                  <form action={adminCancelNotification}>
                    <input type="hidden" name="id" value={n.id} />
                    <button className="button ghost" type="submit" style={{ color: "crimson", borderColor: "crimson" }}>Cancel</button>
                  </form>
                ) : null}
              </div>
            </div>
          );
        })}
        {rows.length === 0 ? <div className="empty">No notifications yet.</div> : null}
      </div>
      {pageCount > 1 ? (
        <div style={{ display: "flex", gap: 8, marginTop: 12, flexWrap: "wrap" }}>
          {page > 1 ? <Link className="button ghost" href={`/admin?tab=notifications&page=${page - 1}`}>← Prev</Link> : null}
          <span className="meta">page {page}/{pageCount}</span>
          {page < pageCount ? <Link className="button ghost" href={`/admin?tab=notifications&page=${page + 1}`}>Next →</Link> : null}
        </div>
      ) : null}
    </>
  );
}

// ---- Users tab (Phase 1: user support, Phase 4: privacy ops) -----------------

const USERS_PAGE = 20;

async function Users({ q, page }: { q: string; page: number }) {
  const where = q ? { email: { contains: q } } : {};
  const total = await prisma.user.count({ where });
  const pageCount = Math.max(1, Math.ceil(total / USERS_PAGE));
  const rows = await prisma.user.findMany({
    where,
    orderBy: { createdAt: "desc" },
    skip: (page - 1) * USERS_PAGE,
    take: USERS_PAGE,
    select: {
      id: true,
      email: true,
      notifyEmail: true,
      notifyWhatsapp: true,
      whatsappPhone: true,
      createdAt: true,
      _count: { select: { trackings: true, notifications: true, sessions: true } },
    },
  });
  const activeByUser = new Map(
    (
      await prisma.session.groupBy({
        by: ["userId"],
        where: { userId: { in: rows.map((r) => r.id) }, revokedAt: null, expiresAt: { gt: new Date() } },
        _count: { _all: true },
      })
    ).map((g) => [g.userId, g._count._all]),
  );
  return (
    <>
      <form method="get" action="/admin" style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", marginBottom: 12 }}>
        <input type="hidden" name="tab" value="users" />
        <input className="input" type="search" name="q" defaultValue={q} placeholder="Search by email…" style={{ flex: "1 1 280px" }} />
        <button className="button" type="submit">Search</button>
      </form>
      <details className="card" style={{ padding: 14, marginBottom: 16 }}>
        <summary><strong>Privacy retention cleanup</strong></summary>
        <form action={adminRetentionCleanup} style={{ display: "grid", gap: 8, marginTop: 10 }}>
          <span className="meta">Removes login codes and sessions that expired or were revoked more than 30 days ago. Idempotent and safe to run any time.</span>
          <label className="check">
            <input type="checkbox" name="confirm" required />
            run the cleanup now
          </label>
          <div><button className="button" type="submit">Run retention cleanup</button></div>
        </form>
      </details>
      <p className="meta" style={{ marginBottom: 12 }}>
        {total} user{total === 1 ? "" : "s"}. WhatsApp keys and session tokens are never shown here.
      </p>
      <div style={{ display: "grid", gap: 10 }}>
        {rows.map((u) => (
          <div key={u.id} className="card" style={{ padding: 14, display: "grid", gap: 8 }}>
            <div style={{ display: "flex", gap: 12, alignItems: "baseline", flexWrap: "wrap" }}>
              <strong>{u.email}</strong>
              <span className="meta">registered {fmtDate(u.createdAt)}</span>
              <span className="meta">{u._count.trackings} tracking(s)</span>
              <span className="meta">{u._count.notifications} notification(s)</span>
              <span className="meta">{activeByUser.get(u.id) ?? 0} active session(s)</span>
              <span className="meta">alerts: {[u.notifyEmail ? "email" : null, u.notifyWhatsapp ? "whatsapp" : null].filter(Boolean).join(" + ") || "none"}</span>
            </div>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <form action={adminRevokeSessions}>
                <input type="hidden" name="id" value={u.id} />
                <button className="button ghost" type="submit">Revoke sessions</button>
              </form>
              <a className="button ghost" href={`/admin/api/users/${u.id}/export`}>Export data (JSON)</a>
              <details>
                <summary className="button ghost" style={{ display: "inline-flex", alignItems: "center", color: "crimson", borderColor: "crimson" }}>Delete user…</summary>
                <form action={adminDeleteUser} style={{ display: "grid", gap: 8, marginTop: 8, padding: 12, border: "1px solid crimson", borderRadius: 8 }}>
                  <span className="meta">Permanently deletes this account with all trackings, notifications, sessions and login codes. Type the exact email to confirm.</span>
                  <input className="input" name="confirmEmail" placeholder={u.email} style={{ maxWidth: 320 }} />
                  <input type="hidden" name="id" value={u.id} />
                  <div><button className="button" type="submit" style={{ color: "crimson", borderColor: "crimson" }}>Delete permanently</button></div>
                </form>
              </details>
            </div>
          </div>
        ))}
        {rows.length === 0 ? <div className="empty">No users match “{q}”.</div> : null}
      </div>
      {pageCount > 1 ? (
        <div style={{ display: "flex", gap: 8, marginTop: 12, flexWrap: "wrap" }}>
          {page > 1 ? <Link className="button ghost" href={`/admin?tab=users&q=${encodeURIComponent(q)}&page=${page - 1}`}>← Prev</Link> : null}
          <span className="meta">page {page}/{pageCount}</span>
          {page < pageCount ? <Link className="button ghost" href={`/admin?tab=users&q=${encodeURIComponent(q)}&page=${page + 1}`}>Next →</Link> : null}
        </div>
      ) : null}
    </>
  );
}

// ---- Data quality tab (Phase 2) ----------------------------------------------

async function Quality() {
  const staleCutoff = new Date(Date.now() - 7 * 86400_000);
  const [noEn, noDesc, noImg, noIans, noPrice, stale, suspicious, missingPdf] = await Promise.all([
    prisma.product.count({ where: { titleEn: null, removed: false } }),
    prisma.product.count({ where: { description: null, removed: false } }),
    prisma.product.count({ where: { imageUrl: null, removed: false } }),
    prisma.product.count({ where: { ians: null, removed: false } }),
    prisma.listing.count({ where: { currentPrice: null } }),
    prisma.listing.count({ where: { OR: [{ priceUpdatedAt: null }, { priceUpdatedAt: { lt: staleCutoff } }] } }),
    prisma.listing.count({ where: { OR: [{ currentPrice: { lte: 0 } }, { currentPrice: { gt: 50000 } }] } }),
    prisma.leaflet.count({ where: { pdfStored: false } }),
  ]);
  const previews = await Promise.all([
    prisma.product.findMany({ where: { titleEn: null, removed: false }, select: { erpNumber: true }, take: 8, orderBy: { lastSeen: "desc" } }),
    prisma.product.findMany({ where: { description: null, removed: false }, select: { erpNumber: true }, take: 8, orderBy: { lastSeen: "desc" } }),
    prisma.product.findMany({ where: { imageUrl: null, removed: false }, select: { erpNumber: true }, take: 8, orderBy: { lastSeen: "desc" } }),
    prisma.product.findMany({ where: { ians: null, removed: false }, select: { erpNumber: true }, take: 8, orderBy: { lastSeen: "desc" } }),
  ]);
  const queues: [string, number, string, string[]][] = [
    ["Missing English title", noEn, "run the “Translate everything” job", previews[0].map((p) => p.erpNumber)],
    ["Missing description", noDesc, "run the “Manuals + descriptions” job", previews[1].map((p) => p.erpNumber)],
    ["Missing image", noImg, "run the “Archive images” job", previews[2].map((p) => p.erpNumber)],
    ["Missing IAN numbers", noIans, "run a crawl so products capture IANs", previews[3].map((p) => p.erpNumber)],
  ];
  return (
    <>
      <p className="meta">Completeness queues computed live from the catalogue. Fix suggestions point at the Jobs tab.</p>
      <div className="grid" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(300px, 1fr))", marginTop: 12 }}>
        {queues.map(([label, n, fix, erps]) => (
          <div key={label} className="card" style={{ padding: 14 }}>
            <div className="title">{label}</div>
            <div style={{ fontSize: 24, fontWeight: 700 }}>{n}</div>
            <div className="meta">{fix}</div>
            {erps.length ? (
              <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 8 }}>
                {erps.map((erp) => (
                  <Link key={erp} className="button ghost" href={`/admin?tab=products&q=${erp}`} style={{ fontSize: 12, padding: "2px 8px" }}>{erp}</Link>
                ))}
              </div>
            ) : null}
          </div>
        ))
        }
        <div className="card" style={{ padding: 14 }}>
          <div className="title">Listings without a price</div>
          <div style={{ fontSize: 24, fontWeight: 700 }}>{noPrice}</div>
          <div className="meta">usually fresh listings awaiting the next crawl</div>
        </div>
        <div className="card" style={{ padding: 14 }}>
          <div className="title">Stale listings (7+ days)</div>
          <div style={{ fontSize: 24, fontWeight: 700 }}>{stale}</div>
          <div className="meta">price not refreshed in a week — check crawler health for that country</div>
        </div>
        <div className="card" style={{ padding: 14 }}>
          <div className="title">Suspicious prices</div>
          <div style={{ fontSize: 24, fontWeight: 700 }}>{suspicious}</div>
          <div className="meta">zero, negative or implausibly high — review before trusting analytics</div>
        </div>
        <div className="card" style={{ padding: 14 }}>
          <div className="title">Leaflets without archived PDF</div>
          <div style={{ fontSize: 24, fontWeight: 700 }}>{missingPdf}</div>
          <div className="meta">manage them on the Leaflets tab</div>
        </div>
      </div>
      <p className="meta" style={{ marginTop: 12 }}>
        Duplicate products are handled by the merge suggestions on the Products tab.
      </p>
    </>
  );
}

// ---- Price monitoring tab (Phase 3) ------------------------------------------

function fmtPrice(n: number | null | undefined, cc?: string): string {
  if (n == null) return "—";
  return `${n.toFixed(2)}${cc ? ` (${cc})` : ""}`;
}

async function Prices() {
  const snaps = await prisma.snapshot.findMany({
    orderBy: { takenAt: "desc" },
    take: 500,
    include: {
      listing: { select: { countryCode: true } },
      product: { select: { titleEn: true, title: true } },
    },
  });
  type Change = { erp: string; title: string; cc: string; old: number | null; now: number | null; at: Date };
  const lastPrice = new Map<number, number | null>();
  const changes: Change[] = [];
  for (const s of snaps) {
    const prev = lastPrice.get(s.listingId);
    lastPrice.set(s.listingId, s.price);
    if (prev !== undefined && prev !== s.price) {
      changes.push({
        erp: s.erpNumber,
        title: s.product?.titleEn || s.product?.title || s.erpNumber,
        cc: s.listing?.countryCode ?? "?",
        old: prev,
        now: s.price,
        at: s.takenAt,
      });
    }
  }
  const recent = changes.slice(0, 30);
  const cutoff30 = Date.now() - 30 * 86400_000;
  const largest = changes
    .filter((c) => c.at.getTime() >= cutoff30 && c.old != null && c.now != null && c.old !== 0)
    .sort((a, b) => Math.abs(b.now! - b.old!) - Math.abs(a.now! - a.old!))
    .slice(0, 10);
  const staleCutoff = new Date(Date.now() - 3 * 86400_000);
  const [staleTotal, staleByCountry, coverage] = await Promise.all([
    prisma.listing.count({ where: { OR: [{ priceUpdatedAt: null }, { priceUpdatedAt: { lt: staleCutoff } }] } }),
    prisma.listing.groupBy({ by: ["countryCode"], where: { OR: [{ priceUpdatedAt: null }, { priceUpdatedAt: { lt: staleCutoff } }] }, _count: { _all: true }, orderBy: { _count: { countryCode: "desc" } } }),
    prisma.listing.groupBy({ by: ["countryCode"], _count: { _all: true, currentPrice: true } }),
  ]);
  const covByCc = new Map(coverage.map((g) => [g.countryCode, g._count]));
  return (
    <>
      <h2>Largest changes (30 days)</h2>
      <div style={{ display: "grid", gap: 8 }}>
        {largest.map((c, i) => (
          <div key={i} className="card" style={{ padding: "10px 14px", display: "flex", gap: 12, alignItems: "baseline", flexWrap: "wrap" }}>
            <span className="meta">{fmtDateTime(c.at)}</span>
            <strong>{c.title}</strong>
            <span className="badge">{countryFlag(c.cc)} {c.cc}</span>
            <span className="meta">{fmtPrice(c.old)} → <strong>{fmtPrice(c.now)}</strong></span>
            <Link className="meta" href={`/admin?tab=products&q=${c.erp}`}>{c.erp} ↗</Link>
          </div>
        ))}
        {largest.length === 0 ? <div className="empty">No price changes recorded in the last 30 days.</div> : null}
      </div>
      <h2 style={{ marginTop: 24 }}>Recent changes (newest {recent.length})</h2>
      <div style={{ display: "grid", gap: 6 }}>
        {recent.map((c, i) => (
          <div key={i} className="card" style={{ padding: "8px 14px", display: "flex", gap: 12, alignItems: "baseline", flexWrap: "wrap" }}>
            <span className="meta">{fmtDateTime(c.at)}</span>
            <span style={{ flex: "1 1 220px", minWidth: 0, overflowWrap: "anywhere" }}>{c.title}</span>
            <span className="meta">{countryFlag(c.cc)} {c.cc}</span>
            <span className="meta">{fmtPrice(c.old)} → {fmtPrice(c.now)}</span>
          </div>
        ))}
        {recent.length === 0 ? <div className="meta">No changes yet.</div> : null}
      </div>
      <h2 style={{ marginTop: 24 }}>Coverage &amp; freshness per country</h2>
      <div className="grid" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(220px, 1fr))" }}>
        {COUNTRIES.filter((c) => covByCc.has(c.code)).map((c) => {
          const cnt = covByCc.get(c.code)!;
          const staleN = staleByCountry.find((s) => s.countryCode === c.code)?._count._all ?? 0;
          return (
            <div key={c.code} className="card" style={{ padding: 14 }}>
              <div className="title">{countryFlag(c.code)} {c.name}</div>
              <div className="meta">{cnt.currentPrice} priced / {cnt._all} listing(s)</div>
              <div className="meta" style={{ color: staleN ? "#b58105" : undefined }}>{staleN} stale (3+ days)</div>
            </div>
          );
        })}
      </div>
      <p className="meta" style={{ marginTop: 12 }}>{staleTotal} stale listing(s) in total. Prices shown are online shop prices — not confirmed local shelf stock.</p>
    </>
  );
}

// ---- Countries tab (Phase 3: storefront management) ---------------------------

async function Countries() {
  const [rows, listingCounts, leafletCounts] = await Promise.all([
    prisma.country.findMany(),
    prisma.listing.groupBy({ by: ["countryCode"], _count: { _all: true } }),
    prisma.leaflet.groupBy({ by: ["countryCode"], _count: { _all: true } }),
  ]);
  const rowByCode = new Map(rows.map((r) => [r.code, r]));
  const listingsByCode = new Map(listingCounts.map((g) => [g.countryCode, g._count._all]));
  const leafletsByCode = new Map(leafletCounts.map((g) => [g.countryCode, g._count._all]));
  return (
    <>
      <p className="meta">
        Disabling a storefront stops scheduled and admin crawls + leaflet fetches for it
        (takes effect immediately, no restart). Already-crawled data stays visible on the
        public site.
      </p>
      <div className="grid" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(280px, 1fr))", marginTop: 12 }}>
        {COUNTRIES.map((c) => {
          const row = rowByCode.get(c.code);
          const enabled = row ? row.enabled : c.enabled;
          return (
            <form key={c.code} action={adminToggleCountry} className="card" style={{ padding: 14, display: "grid", gap: 8 }}>
              <div className="title">
                {countryFlag(c.code)} {c.name} <span className="badge">{c.code}</span>{" "}
                <span className="badge" style={{ color: enabled ? "#1a7f37" : "crimson" }}>{enabled ? "enabled" : "disabled"}</span>
              </div>
              <div className="meta">{c.host} · {c.locale} · {c.currency}</div>
              <div className="meta">
                last crawl: {row?.lastCrawledAt ? fmtDate(row.lastCrawledAt) : "never"} · last leaflets: {row?.lastLeafletAt ? fmtDate(row.lastLeafletAt) : "never"}
              </div>
              <div className="meta">{listingsByCode.get(c.code) ?? 0} listing(s) · {leafletsByCode.get(c.code) ?? 0} leaflet(s)</div>
              <input type="hidden" name="cc" value={c.code} />
              <label className="check">
                <input type="checkbox" name="enabled" defaultChecked={enabled} />
                enabled
              </label>
              {!enabled ? (
                <label className="check">
                  <input type="checkbox" name="confirm" />
                  I understand this stops all crawling for this storefront
                </label>
              ) : null}
              <div><button className="button ghost" type="submit">Save</button></div>
            </form>
          );
        })}
      </div>
    </>
  );
}

// ---- API keys tab (Phase 4) ---------------------------------------------------

async function Api() {
  const keys = await prisma.apiKey.findMany({ orderBy: { createdAt: "desc" }, take: 50 });
  const fresh = readKeyOnce();
  return (
    <>
      {fresh ? (
        <div className="card" style={{ padding: 16, marginBottom: 16, borderColor: "var(--accent)" }}>
          <strong>New API key “{fresh.name}” — shown only once</strong>
          <p className="meta" style={{ margin: "8px 0" }}>Copy it now; it cannot be retrieved again (only its SHA-256 hash is stored).</p>
          <code style={{ wordBreak: "break-all", fontSize: 13 }}>{fresh.raw}</code>
        </div>
      ) : null}
      <h2>Create a key</h2>
      <form action={adminCreateApiKey} className="card" style={{ padding: 14, display: "grid", gap: 8, maxWidth: 420 }}>
        <label className="meta">name
          <input className="input" name="name" placeholder="external cron crawler" style={{ width: "100%" }} />
        </label>
        <label className="meta">scope
          <select className="input" name="scope" style={{ width: "100%" }}>
            <option value="crawl">crawl — trigger POST /api/crawl</option>
          </select>
        </label>
        <label className="meta">expires in days (blank = never)
          <input className="input" name="expiresInDays" type="number" min={1} style={{ width: "100%" }} />
        </label>
        <div><button className="button" type="submit">Create API key</button></div>
      </form>
      <h2 style={{ marginTop: 24 }}>Existing keys</h2>
      <div style={{ display: "grid", gap: 8 }}>
        {keys.map((k) => (
          <div key={k.id} className="card" style={{ padding: "10px 14px", display: "flex", gap: 12, alignItems: "baseline", flexWrap: "wrap" }}>
            <strong>{k.name}</strong>
            <code className="meta">{k.prefix}…</code>
            <span className="badge">scope: {k.scopes}</span>
            {k.revokedAt ? (
              <span className="badge" style={{ color: "crimson" }}>revoked {fmtDate(k.revokedAt)}</span>
            ) : k.expiresAt && k.expiresAt.getTime() < Date.now() ? (
              <span className="badge" style={{ color: "#b58105" }}>expired</span>
            ) : (
              <span className="badge" style={{ color: "#1a7f37" }}>active</span>
            )}
            {k.expiresAt ? <span className="meta">expires {fmtDate(k.expiresAt)}</span> : <span className="meta">no expiry</span>}
            <span className="meta">last used: {k.lastUsedAt ? fmtDateTime(k.lastUsedAt) : "never"}</span>
            {!k.revokedAt ? (
              <form action={adminRevokeApiKey}>
                <input type="hidden" name="id" value={k.id} />
                <button className="button ghost" type="submit">Revoke</button>
              </form>
            ) : (
              <form action={adminDeleteApiKey}>
                <input type="hidden" name="id" value={k.id} />
                <button className="button ghost" type="submit" style={{ color: "crimson", borderColor: "crimson" }}>Delete</button>
              </form>
            )}
          </div>
        ))}
        {keys.length === 0 ? <div className="meta">No API keys yet. /api/crawl also accepts the CRAWL_SECRET header for machine-to-machine runs.</div> : null}
      </div>
    </>
  );
}

// ---- System tab (Phase 4: backups, config, diagnostics) -----------------------

function fmtBytes(n: number): string {
  if (n > 1024 * 1024 * 1024) return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
  if (n > 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024).toFixed(0)} KB`;
}

// Bergamot translation-service diagnostics: engine + model versions,
// supported pairs, cache statistics and last success/failure. Derived from
// the sidecar's public endpoints + the local TranslationCache — no secrets.
async function TranslationDiagnostics() {
  const { translationDiagnostics, serviceUrl } = await import("@/lib/translate");
  const d = await translationDiagnostics();
  const fmt = (t: Date | null) => (t ? fmtDate(t) : "never");
  const rows: [string, string][] = [
    ["Engine", `${d.engine} ${d.engineVersion}`],
    ["Service URL (internal)", serviceUrl() || "not configured"],
    ["Auto-translation", d.configured ? "enabled" : "disabled"],
    ["Target language", d.target],
    ["Service state", d.phase ?? "unknown"],
    ["Model storage", d.pairs.length ? `${d.pairs.length} pair(s) downloaded on the models volume` : "no models downloaded"],
    ["Model versions", [...new Set(d.pairs.map((p) => `${p.from}-${p.to}: ${p.modelVersion}`))].join(", ") || "none"],
    ["Supported language pairs", d.pairs.map((p) => `${p.from}-${p.to}${p.ready ? "" : " (not ready)"}`).join(", ") || "none loaded"],
    ["Translation cache", `${d.cache.entries} entries`],
    ["Last successful translation", fmt(d.lastSuccessAt)],
    ["Last translation failure", d.lastError ? `${fmt(d.lastFailureAt)} — ${d.lastError}` : "never"],
  ];
  return (
    <>
      <h2 style={{ marginTop: 24 }}>Translation engine</h2>
      <div className="card" style={{ padding: 14, display: "grid", gap: 6, maxWidth: 640 }}>
        {rows.map(([k, v]) => (
          <div key={k} style={{ display: "flex", gap: 12, justifyContent: "space-between", flexWrap: "wrap" }}>
            <span className="meta">{k}</span>
            <code style={{ textAlign: "right" }}>{v}</code>
          </div>
        ))}
      </div>
    </>
  );
}

async function System() {
  const dataDirPath = path.resolve(process.env.DATA_DIR || "data");
  const rawDb = process.env.DATABASE_URL || "";
  const dbFile = rawDb.startsWith("file:") ? path.resolve(rawDb.slice(5)) : "";
  let dbSize: string | null = null;
  try {
    if (dbFile && fs.existsSync(dbFile)) dbSize = fmtBytes(fs.statSync(dbFile).size);
  } catch {
    // informational only
  }
  const backupDir = process.env.BACKUP_DIR ? path.resolve(process.env.BACKUP_DIR) : null;
  let backups: { name: string; size: number; mtime: Date }[] = [];
  if (backupDir && fs.existsSync(backupDir)) {
    backups = fs
      .readdirSync(backupDir, { withFileTypes: true })
      .filter((e) => e.isFile())
      .map((e) => {
        const st = fs.statSync(path.join(backupDir!, e.name));
        return { name: e.name, size: st.size, mtime: st.mtime };
      })
      .sort((a, b) => b.mtime.getTime() - a.mtime.getTime())
      .slice(0, 20);
  }
  const config: [string, string][] = [
    ["Crawl hour (local shop time)", String(process.env.CRAWL_HOUR || 2)],
    ["Leaflet refresh interval", `${Math.round(Number(process.env.LEAFLET_INTERVAL_MS || 12 * 3600 * 1000) / 3600000)} h`],
    ["Translation reconcile interval", `${Math.round(Number(process.env.RECONCILE_INTERVAL_MS || 24 * 3600 * 1000) / 3600000)} h`],
    ["Max PDF size (uploads/links)", `${process.env.LEAFLET_MAX_PDF_MB || 60} MB`],
    ["Translation target language", process.env.TRANSLATE_TARGET || "en"],
    ["Auto-translate enabled", process.env.AUTO_TRANSLATE === "1" ? "yes" : "no"],
    ["Translation service", process.env.TRANSLATION_SERVICE_URL ? "configured" : "not configured"],
    ["Email provider", process.env.SMTP_HOST ? "SMTP" : process.env.RESEND_API_KEY ? "Resend" : "not configured"],
    ["Scheduler", process.env.SCHEDULER_DISABLED === "1" ? "disabled" : "enabled"],
    ["Data directory", dataDirPath],
  ];
  return (
    <>
      <h2>Configuration (read-only)</h2>
      <p className="meta">Non-secret runtime settings. Secrets live only in the server&apos;s environment, never here.</p>
      <div className="card" style={{ padding: 14, display: "grid", gap: 6, maxWidth: 560 }}>
        {config.map(([k, v]) => (
          <div key={k} style={{ display: "flex", gap: 12, justifyContent: "space-between", flexWrap: "wrap" }}>
            <span className="meta">{k}</span>
            <code>{v}</code>
          </div>
        ))}
      </div>
      <TranslationDiagnostics />
      <h2 style={{ marginTop: 24 }}>Database</h2>
      <div className="card" style={{ padding: 14, display: "grid", gap: 8, maxWidth: 560 }}>
        <div className="meta">size on disk: {dbSize ?? "unknown"}</div>
        <form action={adminCheckDb} style={{ display: "flex", gap: 8, alignItems: "center" }}>
          <button className="button ghost" type="submit">Run integrity check</button>
          <span className="meta">read-only SQLite integrity_check</span>
        </form>
      </div>
      <h2 style={{ marginTop: 24 }}>Backups</h2>
      <div className="card" style={{ padding: 14, display: "grid", gap: 8, maxWidth: 720 }}>
        {backupDir ? (
          backups.length ? (
            <div style={{ display: "grid", gap: 4 }}>
              {backups.map((b) => (
                <div key={b.name} style={{ display: "flex", gap: 12, justifyContent: "space-between", flexWrap: "wrap" }}>
                  <code style={{ wordBreak: "break-all" }}>{b.name}</code>
                  <span className="meta">{fmtBytes(b.size)} · {fmtDateTime(b.mtime)}</span>
                </div>
              ))}
            </div>
          ) : (
            <span className="meta">Backup directory is configured but empty.</span>
          )
        ) : (
          <span className="meta">
            No BACKUP_DIR configured. Backups come from the persistent <code>budgetlife-data</code> docker volume
            (SQLite DB, PDFs, manuals, images). Verify recoverability by restoring a copy into a scratch
            container and running the integrity check there before relying on it.
          </span>
        )}
      </div>
    </>
  );
}

// ---- Media tab -------------------------------------------------------------

type MediaFile = { name: string; rel: string; size: number; mtime: number };

function listMedia(root: string, relPrefix = ""): MediaFile[] {
  if (!fs.existsSync(root)) return [];
  const out: MediaFile[] = [];
  for (const e of fs.readdirSync(root, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const rel = relPrefix ? `${relPrefix}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...listMedia(path.join(root, e.name), rel));
    else if (e.isFile()) {
      try {
        const st = fs.statSync(path.join(root, e.name));
        out.push({ name: e.name, rel, size: st.size, mtime: st.mtimeMs });
      } catch {
        // vanished mid-listing — ignore
      }
    }
  }
  return out;
}

const MEDIA_PAGE = 50;

// Which database row(s) reference each stored file, resolved up front with
// three cheap queries so search/filter/sort/pagination can run in memory.
type Claim = { label: string; href?: string };
async function mediaClaims(): Promise<Map<string, Claim>> {
  const claims = new Map<string, Claim>();
  const products = await prisma.product.findMany({
    where: { storedImages: { not: null } },
    select: { erpNumber: true, storedImages: true },
  });
  const imageCount = new Map<string, { n: number; erp: string }>();
  for (const p of products) {
    try {
      const list = JSON.parse(p.storedImages!);
      if (!Array.isArray(list)) continue;
      for (const name of list) {
        if (typeof name !== "string") continue;
        const cur = imageCount.get(name);
        imageCount.set(name, { n: (cur?.n ?? 0) + 1, erp: cur?.erp ?? p.erpNumber });
      }
    } catch {
      // unparseable stored JSON — skip this product
    }
  }
  for (const [name, { n, erp }] of imageCount) {
    claims.set(`images/${name}`, { label: `${n} product${n === 1 ? "" : "s"}`, href: `/products/${erp}` });
  }
  const leaflets = await prisma.leaflet.findMany({
    where: { pdfStored: true },
    select: { id: true, flyerId: true, name: true, countryCode: true },
  });
  for (const l of leaflets) {
    claims.set(`leaflets/${l.countryCode}/${l.flyerId}.pdf`, {
      label: `leaflet #${l.id} (${l.countryCode} · ${l.name})`,
      href: `/admin?tab=leaflets&cc=${l.countryCode}`,
    });
  }
  const manuals = await prisma.manual.findMany({
    where: { storedPath: { not: null } },
    select: { erpNumber: true, title: true, storedPath: true },
  });
  for (const m of manuals) {
    if (!m.storedPath) continue;
    claims.set(m.storedPath, { label: `${m.erpNumber} — ${m.title.slice(0, 40)}`, href: `/products/${m.erpNumber}` });
  }
  return claims;
}

const MEDIA_FILTERS: readonly (readonly [string, string])[] = [
  ["", "All files"],
  ["unclaimed", "Unclaimed only"],
  ["used", "In use only"],
];

const MEDIA_SORTS: readonly (readonly [string, string])[] = [
  ["new", "Newest first"],
  ["name", "Name (A–Z)"],
  ["size", "Largest first"],
];

function fmtMediaSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

async function Media({ kind, page, q, filter, sort }: { kind: string; page: number; q: string; filter: string; sort: string }) {
  const dataDirPath = dataDir();
  const kinds = [
    { id: "images", label: "Product images", dir: "images" },
    { id: "leaflets", label: "Leaflet PDFs", dir: "leaflets" },
    { id: "manuals", label: "Manual PDFs", dir: "manuals" },
  ];
  const stats = kinds.map((k) => {
    const files = listMedia(path.join(dataDirPath, k.dir));
    return { ...k, files, total: files.reduce((s, f) => s + f.size, 0) };
  });
  const active = stats.find((s) => s.id === kind);

  let rows: { f: MediaFile; usedBy: Claim | null }[] = [];
  let pageCount = 1;
  let shownTotal = 0;
  if (active) {
    const claims = await mediaClaims();
    const needle = q.toLowerCase();
    rows = active.files
      .filter((f) => (needle ? f.rel.toLowerCase().includes(needle) : true))
      .filter((f) => {
        const used = claims.has(`${active.id}/${f.rel}`);
        return filter === "unclaimed" ? !used : filter === "used" ? used : true;
      })
      .sort((a, b) =>
        sort === "name"
          ? a.rel.localeCompare(b.rel)
          : sort === "size"
            ? b.size - a.size
            : b.mtime - a.mtime,
      )
      .map((f) => ({ f, usedBy: claims.get(`${active.id}/${f.rel}`) ?? null }));
    shownTotal = rows.length;
    pageCount = Math.max(1, Math.ceil(rows.length / MEDIA_PAGE));
    page = Math.min(page, pageCount);
    rows = rows.slice((page - 1) * MEDIA_PAGE, page * MEDIA_PAGE);
  }
  const mediaQs = (p: number) =>
    `/admin?tab=media&kind=${kind}&mq=${encodeURIComponent(q)}&mf=${encodeURIComponent(filter)}&ms=${encodeURIComponent(sort)}&page=${p}`;

  const mediaCard = (kindId: string, f: MediaFile, usedBy: Claim | null) => {
    // adminDeleteMedia expects: kind image|leaflet|manual; images and leaflets
    // take the bare file name (leaflets also the country code), manuals the
    // path relative to data/manuals.
    const actionKind = kindId === "images" ? "image" : kindId === "leaflets" ? "leaflet" : "manual";
    const actionFile = kindId === "manuals" ? f.rel : f.name;
    const deleteForm = (
      <details>
        <summary className="button ghost" style={{ display: "inline-flex", alignItems: "center", color: "var(--red)", borderColor: "#f0c9c9" }}>
          Delete…
        </summary>
        <form action={adminDeleteMedia} style={{ marginTop: 8 }}>
          {kindId === "leaflets" ? <input type="hidden" name="cc" value={f.rel.split("/")[0]} /> : null}
          <input type="hidden" name="kind" value={actionKind} />
          <input type="hidden" name="file" value={actionFile} />
          <button className="button danger" type="submit">Confirm delete</button>
        </form>
      </details>
    );
    const meta = (
      <div className="media-meta">
        <span className="badge">{fmtMediaSize(f.size)}</span>
        {usedBy ? (
          <span className="badge new">{usedBy.label}</span>
        ) : (
          <span className="badge out">unclaimed</span>
        )}
      </div>
    );
    if (kindId === "images") {
      return (
        <div key={f.rel} className={`card${usedBy ? "" : " media-unclaimed"}`}>
          <a href={`/api/images/${encodeURIComponent(f.name)}`} target="_blank" rel="noreferrer">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img className="media-thumb" src={`/api/images/${encodeURIComponent(f.name)}`} alt={f.name} loading="lazy" />
          </a>
          <div className="media-name" title={f.rel}>{f.name}</div>
          {meta}
          <div className="media-actions">
            {usedBy?.href ? <a className="button ghost" href={usedBy.href}>Open product ↗</a> : null}
            {deleteForm}
          </div>
        </div>
      );
    }
    const viewHref = `/view/pdf?url=${encodeURIComponent(`/admin/api/media?file=${encodeURIComponent(`${kindId}/${f.rel}`)}`)}&title=${encodeURIComponent(f.name)}`;
    return (
      <div key={f.rel} className={`card${usedBy ? "" : " media-unclaimed"}`}>
        <a className="media-pdf" href={viewHref}>
          <em>PDF</em>
          {fmtMediaSize(f.size)}
        </a>
        <div className="media-name" title={f.rel}>{f.name}</div>
        {meta}
        <div className="media-actions">
          <a className="button ghost" href={viewHref}>View</a>
          {usedBy?.href ? <a className="button ghost" href={usedBy.href}>Open ↗</a> : null}
          {deleteForm}
        </div>
      </div>
    );
  };

  return (
    <>
      <div className="grid" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(220px, 1fr))" }}>
        {stats.map((s) => (
          <Link
            key={s.id}
            href={`/admin?tab=media&kind=${s.id}`}
            className="card"
            style={s.id === kind ? { borderColor: "var(--accent)" } : undefined}
          >
            <div className="title">{s.label}</div>
            <div className="meta">
              {s.files.length} file{s.files.length === 1 ? "" : "s"} · {(s.total / 1024 / 1024 / 1024).toFixed(2)} GB
            </div>
            <div className="meta">browse &amp; manage →</div>
          </Link>
        ))}
      </div>

      {active ? (
        <>
          <form method="get" action="/admin" className="toolbar" style={{ marginTop: 20 }}>
            <input type="hidden" name="tab" value="media" />
            <input type="hidden" name="kind" value={active.id} />
            <input className="input" type="search" name="mq" defaultValue={q} placeholder="Search by file name…" style={{ flex: "1 1 200px" }} />
            <select className="input" name="mf" defaultValue={filter}>
              {MEDIA_FILTERS.map(([id, label]) => (
                <option key={id} value={id}>{label}</option>
              ))}
            </select>
            <select className="input" name="ms" defaultValue={sort}>
              {MEDIA_SORTS.map(([id, label]) => (
                <option key={id} value={id}>{label}</option>
              ))}
            </select>
            <button className="button" type="submit">Apply</button>
          </form>
          <p className="meta">
            {shownTotal} file{shownTotal === 1 ? "" : "s"} · page {page}/{pageCount}. “Unclaimed” files are not
            referenced by any product, leaflet or manual row. Deleting is safe: leaflets flip to “cover only”,
            manuals re-fetch on the next pass, products fall back to their other images.
          </p>
          {rows.length ? (
            <div className="media-grid">
              {rows.map(({ f, usedBy }) => mediaCard(active.id, f, usedBy))}
            </div>
          ) : (
            <div className="empty">
              {active.files.length === 0 ? "Nothing stored here yet." : "No files match the search/filter."}
            </div>
          )}
          {pageCount > 1 ? (
            <div style={{ display: "flex", gap: 8, marginTop: 12, flexWrap: "wrap" }}>
              {page > 1 ? <Link className="button ghost" href={mediaQs(page - 1)}>← Prev</Link> : null}
              {Array.from({ length: pageCount }, (_, i) => i + 1)
                .filter((n) => Math.abs(n - page) <= 3 || n === 1 || n === pageCount)
                .map((n) => (
                  <Link key={n} className="button ghost" href={mediaQs(n)} style={n === page ? { background: "var(--accent)", color: "var(--on-accent, #fff)", borderColor: "transparent" } : undefined}>
                    {n}
                  </Link>
                ))}
              {page < pageCount ? <Link className="button ghost" href={mediaQs(page + 1)}>Next →</Link> : null}
            </div>
          ) : null}
        </>
      ) : (
        <p className="meta" style={{ marginTop: 16 }}>Pick a category above to browse and manage the files stored on the server.</p>
      )}
    </>
  );
}


// Product-page archive snapshots: capture requests, history, diagnostics and
// storage use. Captures run as background jobs; results land here as toasts.
async function Archives() {
  const [rows, okCount, failedCount, unarchived, knownUrls, coveredUrls, notFoundUrls, failedUrls, lastCapture, urlRows, runningArchiveJobs] =
    await Promise.all([
      prisma.pageArchive.findMany({ orderBy: { capturedAt: "desc" }, take: 50 }),
      prisma.pageArchive.count({ where: { status: "success" } }),
      prisma.pageArchive.count({ where: { status: "failed" } }),
      prisma.product.count({
        where: { listings: { some: { url: { not: null } } }, pageArchives: { none: { status: "success" } } },
      }),
      prisma.archivedUrl.count(),
      prisma.archivedUrl.count({ where: { lastSuccessAt: { not: null } } }),
      prisma.archivedUrl.count({ where: { notFound: true } }),
      prisma.archivedUrl.count({ where: { notFound: false, failCount: { gt: 0 } } }),
      prisma.pageArchive.findFirst({
        where: { status: "success" },
        orderBy: { capturedAt: "desc" },
        select: { capturedAt: true },
      }),
      prisma.archivedUrl.findMany({
        orderBy: [{ lastAttemptAt: "desc" }, { addedAt: "desc" }],
        take: 25,
        include: { _count: { select: { snapshots: true } } },
      }),
      prisma.jobRun.findMany({
        where: { status: { in: ["running", "cancelling"] }, type: { startsWith: "archive" } },
        select: { name: true, startedAt: true, progress: true },
        orderBy: { startedAt: "desc" },
        take: 5,
      }),
    ]);
  const bytes = archiveStorageBytes();
  const pendingUrls = knownUrls - coveredUrls - notFoundUrls;
  const unarchivedSamples = unarchived
    ? await prisma.product.findMany({
        where: { listings: { some: { url: { not: null } } }, pageArchives: { none: { status: "success" } } },
        select: { erpNumber: true, title: true, titleEn: true },
        orderBy: { lastSeen: "desc" },
        take: 10,
      })
    : [];

  const urlStatus = (u: (typeof urlRows)[number]) =>
    u.notFound ? "404" : u.lastSuccessAt ? "archived" : u.lastError ? `failed ×${u.failCount}` : "queued";

  return (
    <>
      <div className="grid" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(200px, 1fr))" }}>
        <div className="card">
          <div className="title">Stored snapshots</div>
          <div className="meta">{okCount} successful · {failedCount} failed</div>
          <div className="meta">{(bytes / 1024 / 1024).toFixed(1)} MB on disk</div>
        </div>
        <div className="card">
          <div className="title">Known archive URLs</div>
          <div className="meta">{knownUrls} known · {coveredUrls} archived · {pendingUrls} never archived</div>
          <div className="meta">{notFoundUrls} known 404s · {failedUrls} temporary failures</div>
        </div>
        <div className="card">
          <div className="title">Last successful capture</div>
          <div className="meta">{lastCapture ? fmtArchiveStamp(lastCapture.capturedAt) : "—"}</div>
          <div className="meta">{runningArchiveJobs.length ? `${runningArchiveJobs.length} archive job(s) running` : "no archive job running"}</div>
        </div>
      </div>

      {runningArchiveJobs.length ? (
        <div className="card" style={{ padding: "10px 16px", marginTop: 12 }}>
          <div className="title">Running archive jobs</div>
          {runningArchiveJobs.map((j) => (
            <div key={j.name} className="meta">
              {j.name} (started {fmtDateTime(j.startedAt)}){j.progress ? ` — ${j.progress.split("\n").slice(-1)[0]}` : ""}
            </div>
          ))}
          <div className="meta">Cancel them from the Jobs tab; re-running resumes where they stopped.</div>
        </div>
      ) : null}

      <div style={{ display: "flex", gap: 16, flexWrap: "wrap", marginTop: 16 }}>
        <form action={adminArchiveProduct} className="card" style={{ padding: "12px 16px", flex: "1 1 280px", display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          <input className="input" name="erp" placeholder="ERP number, e.g. 5713000" style={{ flex: "1 1 140px" }} required />
          <button className="button" type="submit">Archive page in all its countries</button>
        </form>
        <form action={adminArchiveCrawl} className="card" style={{ padding: "12px 16px", flex: "1 1 320px", display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          <input className="input" type="number" name="max" min="1" max="50000" defaultValue={2000} style={{ width: 100 }} />
          <button className="button" type="submit">Start archive crawl</button>
          <label className="check" style={{ flexBasis: "100%" }}>
            <input type="checkbox" name="confirm" /> Confirm: fetches up to the limit of pages from Lidl (never-archived pages first)
          </label>
        </form>
        <form action={adminRecrawlStale} className="card" style={{ padding: "12px 16px", flex: "1 1 320px", display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          <input className="input" type="number" name="days" min="1" max="3650" defaultValue={30} style={{ width: 80 }} title="Recapture snapshots older than this" />
          <span className="meta">days old, max</span>
          <input className="input" type="number" name="max" min="1" max="50000" defaultValue={2000} style={{ width: 100 }} />
          <button className="button" type="submit">Schedule recrawl</button>
          <label className="check" style={{ flexBasis: "100%" }}>
            <input type="checkbox" name="confirm" /> Confirm: re-archives changed pages as new historical snapshots
          </label>
        </form>
        <form action={adminRetryArchiveFailures} className="card" style={{ padding: "12px 16px", display: "flex", alignItems: "center" }}>
          <button className="button ghost" type="submit">Retry temporary failures ({failedUrls})</button>
        </form>
        <form action={adminCleanArchiveOrphans} className="card" style={{ padding: "12px 16px", display: "flex", alignItems: "center" }}>
          <button className="button ghost" type="submit">Clean orphaned archive files</button>
        </form>
      </div>

      {unarchivedSamples.length ? (
        <p className="meta" style={{ marginTop: 12 }}>
          Recently seen without an archive:{" "}
          {unarchivedSamples.map((p, i) => (
            <span key={p.erpNumber}>
              {i > 0 ? ", " : ""}
              <Link href={`/products/${p.erpNumber}`}>{p.titleEn || p.title}</Link> ({p.erpNumber})
            </span>
          ))}
          {unarchived > unarchivedSamples.length ? ` … and ${unarchived - unarchivedSamples.length} more` : ""}
        </p>
      ) : null}

      <h2 className="section">Archive URL registry</h2>
      <p className="meta" style={{ margin: "0 0 8px" }}>
        One canonical row per known Lidl URL — product pages (discovered by the crawler) and non-product pages
        (discovered from links inside archived pages). Known 404 URLs are never retried by ordinary crawls; temporary
        failures retry automatically after a backoff window.
      </p>
      <div className="table-scroll">
        <table className="prices">
          <thead>
            <tr>
              <th>URL</th>
              <th>Kind</th>
              <th>Source</th>
              <th>Status</th>
              <th>Snapshots</th>
              <th>Last attempt</th>
            </tr>
          </thead>
          <tbody>
            {urlRows.length === 0 ? (
              <tr>
                <td colSpan={6} className="empty">No URLs registered yet — they appear as products are crawled.</td>
              </tr>
            ) : (
              urlRows.map((u) => {
                const st = urlStatus(u);
                return (
                  <tr key={u.id} className={st === "archived" ? "" : "media-unclaimed"}>
                    <td style={{ maxWidth: 340, overflowWrap: "anywhere" }}>
                      <Link href={`/archives/u/${u.id}`}>{u.url}</Link>
                      {u.erpNumber ? <span className="meta"> · <Link href={`/products/${u.erpNumber}`}>{u.erpNumber}</Link></span> : null}
                    </td>
                    <td>{u.kind}</td>
                    <td>{u.source}</td>
                    <td>
                      <span
                        className="badge"
                        style={{ color: st === "archived" ? "#1a7f37" : st === "404" || st.startsWith("failed") ? "crimson" : "var(--muted)" }}
                      >
                        {st}
                      </span>
                    </td>
                    <td>{u._count.snapshots}</td>
                    <td>{u.lastAttemptAt ? fmtDateTime(u.lastAttemptAt) : ""}</td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      <h2 className="section">Snapshots</h2>
      <div className="table-scroll">
        <table className="prices">
          <thead>
            <tr>
              <th>Product</th>
              <th>Country</th>
              <th>Captured</th>
              <th>Status</th>
              <th>Size</th>
              <th>Error</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 ? (
              <tr>
                <td colSpan={7} className="empty">No snapshots yet — request a capture above.</td>
              </tr>
            ) : (
              rows.map((a) => (
                <tr key={a.id} className={a.status !== "success" ? "media-unclaimed" : ""}>
                  <td>
                    {a.erpNumber ? (
                      <Link href={`/products/${a.erpNumber}`}>{a.erpNumber}</Link>
                    ) : (
                      <span className="meta">product deleted</span>
                    )}
                  </td>
                  <td>{countryFlag(a.countryCode)} {a.countryCode}</td>
                  <td>{fmtDateTime(a.capturedAt)}</td>
                  <td>
                    <span className="badge" style={{ color: a.status === "success" ? "#1a7f37" : "crimson" }}>
                      {a.status}
                    </span>
                  </td>
                  <td>{a.bytes != null ? `${(a.bytes / 1024).toFixed(0)} kB` : ""}</td>
                  <td className="meta" style={{ maxWidth: 260, overflowWrap: "anywhere" }}>{a.error ?? ""}</td>
                  <td style={{ whiteSpace: "nowrap" }}>
                    {a.status === "success" ? (
                      <>
                        <a href={a.erpNumber ? `/archives/${a.erpNumber}/${a.id}` : `/api/archives/${a.id}/page`}>View</a>{" "}
                        <details style={{ display: "inline-block" }}>
                          <summary className="button ghost" style={{ display: "inline-flex", color: "var(--red)", borderColor: "#f0c9c9", padding: "2px 8px" }}>
                            Delete…
                          </summary>
                          <form action={adminDeleteArchive} style={{ marginTop: 6 }}>
                            <input type="hidden" name="id" value={a.id} />
                            <button className="button danger" type="submit">Confirm delete</button>
                          </form>
                        </details>
                      </>
                    ) : (
                      a.erpNumber ? (
                        <form action={adminRetryArchive}>
                          <input type="hidden" name="id" value={a.id} />
                          <button className="button ghost" type="submit">Retry capture</button>
                        </form>
                      ) : (
                        <form action={adminDeleteArchive}>
                          <input type="hidden" name="id" value={a.id} />
                          <button className="button ghost" type="submit">Delete</button>
                        </form>
                      )
                    )}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
      <p className="meta" style={{ marginTop: 8 }}>
        Successful snapshots are shown on their product page (“Archived version”). Failed captures are kept only as
        diagnostics and are never served. Snapshots are never overwritten: each capture adds a new dated version.
      </p>
    </>
  );
}

export default async function AdminPage({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string; q?: string; cc?: string; kind?: string; page?: string; ppage?: string; jpage?: string; filter?: string; keep?: string; drop?: string; mq?: string; mf?: string; ms?: string; range?: string }>;
}) {
  const user = await currentUser();
  if (!user) redirect("/login?next=/admin");
  const admin = await currentAdmin();
  // Signed in but not on the admin allowlist: 404 so the dashboard's
  // existence isn't advertised to non-admins.
  if (!admin) notFound();

  const sp = await searchParams;
  const role = adminRole(admin.email);
  const allowedTabs = TABS.filter(([, , cap]) => roleCan(role, cap)).map(([id]) => id);
  const tab = allowedTabs.includes(sp.tab || "") ? sp.tab! : "overview";
  const q = (sp.q || "").trim().slice(0, 120);
  const cc = /^[A-Z]{2}$/.test(sp.cc || "") ? sp.cc! : null;
  const mediaKind = ["images", "leaflets", "manuals"].includes(sp.kind || "") ? sp.kind! : "";
  const page = Math.max(1, Number(sp.page) || 1);
  const ppage = Math.max(1, Number(sp.ppage) || 1);
  const jpage = Math.max(1, Number(sp.jpage) || 1);
  const filter = (sp.filter || "").trim().slice(0, 20);
  const keep = (sp.keep || "").trim().slice(0, 40);
  const drop = (sp.drop || "").trim().slice(0, 40);
  const mq = (sp.mq || "").trim().slice(0, 120);
  const mf = ["unclaimed", "used"].includes(sp.mf || "") ? sp.mf! : "";
  const ms = ["name", "size"].includes(sp.ms || "") ? sp.ms! : "new";
  const range = [7, 30, 90].includes(Number(sp.range)) ? Number(sp.range) : 30;

  return (
    <div>
      <h1 style={{ margin: "24px 0 4px" }}>Admin dashboard</h1>
      <p className="meta">
        Signed in as <strong>{admin.email}</strong>. Background jobs keep running on the server after
        you leave this page.
      </p>
      <Tabs active={tab} role={role} />
      <AdminToasts />
      {tab === "overview" ? <Overview range={range} /> : null}
      {tab === "audit" ? <Audit page={page} /> : null}
      {tab === "products" ? <Products q={q} filter={filter} page={ppage} keep={keep} drop={drop} /> : null}
      {tab === "catalog" ? <CatalogPanel /> : null}
      {tab === "quality" ? <Quality /> : null}
      {tab === "prices" ? <Prices /> : null}
      {tab === "leaflets" ? <Leaflets cc={cc} /> : null}
      {tab === "media" ? <Media kind={mediaKind} page={page} q={mq} filter={mf} sort={ms} /> : null}
      {tab === "archives" ? <Archives /> : null}
      {tab === "jobs" ? <Jobs page={jpage} /> : null}
      {tab === "countries" ? <Countries /> : null}
      {tab === "notifications" ? <Notifications page={page} /> : null}
      {tab === "users" ? <Users q={q} page={page} /> : null}
      {tab === "api" ? <Api /> : null}
      {tab === "system" ? <System /> : null}
    </div>
  );
}
