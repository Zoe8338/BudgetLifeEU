import Link from "next/link";
import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { prisma } from "@/lib/db";
import { loadArchivedPage } from "@/lib/archives";
import { BackButton } from "@/components/BackButton";
import { countryFlag, fmtDate, fmtArchiveStamp } from "@/lib/format";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Archived store page — BudgetLife.eu",
  robots: { index: false, follow: false },
};

export default async function ArchiveSnapshotPage({
  params,
}: {
  params: Promise<{ erp: string; snapId: string }>;
}) {
  const { erp, snapId } = await params;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(snapId)) notFound();
  const snap = await prisma.pageArchive.findUnique({ where: { id: snapId } });
  if (!snap || snap.status !== "success" || (snap.erpNumber && snap.erpNumber !== erp)) notFound();
  const product = await prisma.product.findUnique({
    where: { erpNumber: erp },
    select: { title: true, titleEn: true },
  });

  const title = product?.titleEn || product?.title || snap.title || `ERP ${erp}`;
  const interactive = process.env.ARCHIVE_INTERACTIVE === "1";
  // When the stored HTML cannot be served (file lost, storage change), the
  // capture-time screenshot — when one exists — keeps the snapshot readable
  // instead of showing a broken frame.
  const html = await loadArchivedPage(snap.id);
  const screenshot = html || !snap.screenshotPath ? null : `/api/archives/${snap.id}/screenshot`;

  return (
    <div className="pdf-viewer">
      <div className="pdf-bar">
        <BackButton fallback={`/archives/${erp}`} label="Back" />
        <div className="pdf-title">
          <strong>Archived store page</strong> · {title}
        </div>
        <a className="button ghost" href={`/api/archives/${snap.id}/page`} target="_blank" rel="noreferrer">
          Open in new tab ↗
        </a>
      </div>
      <div className="archive-viewer-banner">
        <span>
          Archived copy — not the live Lidl website. Archived: {fmtArchiveStamp(snap.capturedAt)} ·{" "}
          {countryFlag(snap.countryCode)} {snap.countryCode} · Original: <code>{snap.url}</code>
        </span>
        <Link href={`/archives/${erp}`}>All snapshots</Link>
      </div>
      {screenshot ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          className="archive-viewer-frame"
          src={screenshot}
          alt={`Screenshot of the archived Lidl page captured ${fmtDate(snap.capturedAt)}`}
        />
      ) : !html ? (
        <p className="meta" style={{ margin: "16px 0" }}>
          The stored snapshot file is no longer available. It may have been removed during storage maintenance — try
          another snapshot from the list.
        </p>
      ) : (
        <iframe
          key={snap.id}
          className="archive-viewer-frame"
          src={`/api/archives/${snap.id}/page`}
          title={`Archived copy captured ${fmtDate(snap.capturedAt)}`}
          sandbox={interactive ? "allow-scripts" : ""}
          referrerPolicy="no-referrer"
        />
      )}
      <p className="meta" style={{ margin: "10px 0 16px" }}>
        {interactive
          ? "The preserved page keeps its original layout and gallery. It runs inside an isolated sandbox with no access to BudgetLife.eu — purchases, sign-in and cookies are impossible."
          : "The preserved page keeps its original layout. Scripts were removed when the snapshot was taken, so interactive elements of the original page are disabled. If images or styles are missing, Lidl removed them from its own servers after the capture."}
      </p>
    </div>
  );
}
