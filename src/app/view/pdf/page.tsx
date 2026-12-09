import Link from "next/link";
import { BackButton } from "@/components/BackButton";
import { PdfViewer } from "@/components/PdfViewer";

export const metadata = { title: "PDF viewer" };

export default async function PdfViewPage({
  searchParams,
}: {
  searchParams: Promise<{ url?: string; title?: string }>;
}) {
  const { url, title } = await searchParams;
  const sameOrigin = !!url && url.startsWith("/") && !url.startsWith("//");
  const src = sameOrigin ? url : null;

  return (
    <div className="pdf-viewer">
      <div className="pdf-bar">
        <BackButton fallback="/" label="Back" />
        <div className="pdf-title">{title || "PDF"}</div>
        {src ? (
          <a className="button ghost pdf-open" href={src} target="_blank" rel="noreferrer">
            Open in new tab &nearr;
          </a>
        ) : null}
      </div>
      {src ? (
        <PdfViewer src={src} title={title || "PDF"} />
      ) : (
        <div className="empty">
          No PDF specified. <Link href="/">Go home</Link>
        </div>
      )}
    </div>
  );
}
