import Link from "next/link";
import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { prisma } from "@/lib/db";
import { BackButton } from "@/components/BackButton";
import { countryFlag, fmtDate, fmtArchiveStamp } from "@/lib/format";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Archived store pages — BudgetLife.eu",
  description: "Preserved copies of the original Lidl product pages, stored by BudgetLife.eu.",
  robots: { index: false, follow: false },
};

export default async function ArchiveHistoryPage({ params }: { params: Promise<{ erp: string }> }) {
  const { erp } = await params;
  const product = await prisma.product.findUnique({
    where: { erpNumber: erp },
    select: { erpNumber: true, title: true, titleEn: true },
  });
  if (!product) notFound();

  const snapshots = await prisma.pageArchive.findMany({
    where: { erpNumber: erp, status: "success" },
    orderBy: { capturedAt: "desc" },
    take: 100,
  });

  const title = product.titleEn || product.title;

  return (
    <div style={{ padding: "24px 0" }}>
      <div className="page-back">
        <BackButton fallback={`/products/${erp}`} label="Back to product" />
      </div>
      <h1 style={{ margin: "0 0 6px", fontSize: 24 }}>Archived store pages</h1>
      <p style={{ color: "var(--muted)", marginTop: 0 }}>
        {title} · ERP {erp}
      </p>
      <p className="meta" style={{ maxWidth: 720 }}>
        BudgetLife.eu keeps preserved copies of the original Lidl product page so the information stays available even after
        Lidl removes or changes it. Each snapshot below was captured from the live page at the date shown.
      </p>
      {snapshots.length === 0 ? (
        <div className="empty">No archived copies of this page exist yet.</div>
      ) : (
        <div className="table-scroll">
          <table className="prices">
            <thead>
              <tr>
                <th>Captured</th>
                <th>Country</th>
                <th>Page title</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {snapshots.map((s) => (
                <tr key={s.id}>
                  <td>{fmtArchiveStamp(s.capturedAt)}</td>
                  <td>
                    {countryFlag(s.countryCode)} {s.countryCode}
                  </td>
                  <td>{s.title ?? "—"}</td>
                  <td style={{ whiteSpace: "nowrap" }}>
                    <Link href={`/archives/${erp}/${s.id}`}>View snapshot</Link>
                    {" "}
                    <a href={s.url} target="_blank" rel="noreferrer">
                      Original ↗
                    </a>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="meta" style={{ marginTop: 10 }}>
        Newest snapshot: {snapshots[0] ? fmtArchiveStamp(snapshots[0].capturedAt) : "—"}
      </p>
    </div>
  );
}
