import Link from "next/link";
import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { prisma } from "@/lib/db";
import { BackButton } from "@/components/BackButton";
import { countryFlag, fmtArchiveStamp } from "@/lib/format";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Archived page history — BudgetLife.eu",
  robots: { index: false, follow: false },
};

// Snapshot history for ONE archived URL — including Lidl pages that have no
// product ERP association (info pages, manuals, link-discovered pages).
export default async function ArchivedUrlHistoryPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) notFound();
  const url = await prisma.archivedUrl.findUnique({
    where: { id },
    select: { url: true, kind: true, source: true, countryCode: true, erpNumber: true, notFound: true, lastSuccessAt: true },
  });
  if (!url) notFound();
  const snapshots = await prisma.pageArchive.findMany({
    where: { urlId: id, status: "success" },
    orderBy: { capturedAt: "desc" },
    take: 100,
  });

  return (
    <div style={{ padding: "24px 0" }}>
      <div className="page-back">
        <BackButton fallback="/admin?tab=archives" label="Back" />
      </div>
      <h1 style={{ margin: "0 0 6px", fontSize: 24 }}>Archived page history</h1>
      <p className="meta" style={{ maxWidth: 760, overflowWrap: "anywhere" }}>
        <code>{url.url}</code>
        <br />
        {url.kind} · discovered via {url.source} {url.countryCode ? `· ${countryFlag(url.countryCode)} ${url.countryCode}` : ""}
        {url.erpNumber ? (
          <>
            {" · "}
            <Link href={`/products/${url.erpNumber}`}>product {url.erpNumber}</Link>
          </>
        ) : null}
        {url.notFound ? " · returned 404 at the last attempt" : ""}
      </p>
      {snapshots.length === 0 ? (
        <div className="empty">No successful snapshot of this page exists yet.</div>
      ) : (
        <div className="table-scroll">
          <table className="prices">
            <thead>
              <tr>
                <th>Archived</th>
                <th>Page title</th>
                <th>Size</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {snapshots.map((s) => (
                <tr key={s.id}>
                  <td>{fmtArchiveStamp(s.capturedAt)}</td>
                  <td>{s.title ?? "—"}</td>
                  <td>{s.bytes != null ? `${(s.bytes / 1024).toFixed(0)} kB` : ""}</td>
                  <td style={{ whiteSpace: "nowrap" }}>
                    {s.erpNumber ? <Link href={`/archives/${s.erpNumber}/${s.id}`}>View snapshot</Link> : <a href={`/api/archives/${s.id}/page`} target="_blank" rel="noreferrer">View snapshot</a>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="meta" style={{ marginTop: 10 }}>
        Snapshots are never overwritten: each capture of a changed page adds a new dated version.
      </p>
    </div>
  );
}
