import { buildArchiveCsp } from "@/lib/archiveSanitize";
import { loadArchivedPage } from "@/lib/archives";
import { hit, limited429, clientIpFromHeaders } from "@/lib/ratelimit";

export const dynamic = "force-dynamic";

// Serves one archived Lidl page (sanitized snapshot HTML).
//
// Isolation model: the response carries `Content-Security-Policy: sandbox`
// WITHOUT allow-same-origin, so even though this route lives on the BudgetLife.eu
// origin, the browser renders the document with an opaque origin. Archived
// content therefore cannot touch BudgetLife.eu cookies, sessions or APIs. The viewer
// iframes add sandbox="" (or sandbox="allow-scripts") on top.
//
// ARCHIVE_INTERACTIVE=1: snapshots keep the page's own scripts so galleries
// work like the live site. The sandbox stays opaque-origin; scripts and
// fetch/XHR are restricted to allowlisted Lidl hosts, forms and popups are
// disabled — archived pages can never purchase, sign in, navigate outside
// the archive or talk to third-party servers (buildArchiveCsp). Snapshots
// captured with scripts stay inert when served with ARCHIVE_INTERACTIVE off:
// the strict sandbox denies script execution regardless of stored markup.
const INTERACTIVE = process.env.ARCHIVE_INTERACTIVE === "1";
const CSP = buildArchiveCsp(INTERACTIVE);

export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const limit = hit(`archives:${clientIpFromHeaders(req.headers)}`, 120, 60_000);
  if (!limit.ok) return limited429(limit);

  const { id } = await params;
  const page = await loadArchivedPage(id);
  if (!page) {
    return new Response("Archive not available", {
      status: 404,
      headers: { "content-type": "text/plain; charset=utf-8", "x-robots-tag": "noindex" },
    });
  }

  return new Response(page.html, {
    headers: {
      "content-type": "text/html; charset=utf-8",
      "content-security-policy": CSP,
      "cache-control": "public, max-age=3600",
      "x-content-type-options": "nosniff",
      "content-disposition": "inline",
      "x-robots-tag": "noindex",
    },
  });
}
