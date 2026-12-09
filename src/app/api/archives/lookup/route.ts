import { canonicalizeUrl } from "@/lib/archiveSanitize";
import { prisma } from "@/lib/db";
import { hit, limited429, clientIpFromHeaders } from "@/lib/ratelimit";

export const dynamic = "force-dynamic";

// Internal navigation inside archived pages: links rewritten at capture time
// point here (?u=<original Lidl URL>). If that URL exists in the archive the
// visitor is sent to its newest snapshot; otherwise an explicit "not
// archived" page is shown — never a silent redirect to the live Lidl site.
// The route (and the target page) always serve sandboxing CSPs, so this all
// happens inside the opaque-origin iframe.
function unavailablePage(): Response {
  const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="robots" content="noindex">
<style>body{font:15px/1.6 system-ui,sans-serif;color:#333;display:flex;min-height:70vh;align-items:center;justify-content:center;background:#fafafa}
.box{max-width:420px;text-align:center;padding:24px;border:1px solid #e3e3e3;border-radius:12px;background:#fff}
h1{font-size:17px;margin:0 0 8px}p{margin:0;color:#777}</style></head>
<body><div class="box"><h1>This page is not in the archive yet</h1>
<p>BudgetLife.eu has not captured an archived copy of this Lidl page. It has been queued and may appear in a future archival crawl.</p>
</div></body></html>`;
  return new Response(html, {
    status: 404,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "content-security-policy": "sandbox; default-src 'none'",
      "x-robots-tag": "noindex",
    },
  });
}

export async function GET(req: Request) {
  const limit = hit(`archives:${clientIpFromHeaders(req.headers)}`, 120, 60_000);
  if (!limit.ok) return limited429(limit);

  const raw = new URL(req.url).searchParams.get("u") ?? "";
  const canonical = canonicalizeUrl(raw);
  if (!canonical || canonical !== raw.trim()) {
    // only exact canonical URLs may pass — the lookup is not a fetch proxy
    return unavailablePage();
  }
  const urlRow = await prisma.archivedUrl.findUnique({ where: { url: canonical }, select: { id: true } });
  if (!urlRow) return unavailablePage();
  const snap = await prisma.pageArchive.findFirst({
    where: { urlId: urlRow.id, status: "success" },
    orderBy: { capturedAt: "desc" },
    select: { id: true },
  });
  if (!snap) return unavailablePage();
  return new Response(null, {
    status: 302,
    headers: {
      location: `/api/archives/${snap.id}/page`,
      "cache-control": "no-store",
      "x-robots-tag": "noindex",
    },
  });
}
