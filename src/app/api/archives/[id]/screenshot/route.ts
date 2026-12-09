import { loadArchivedScreenshot } from "@/lib/archives";
import { hit, limited429, clientIpFromHeaders } from "@/lib/ratelimit";

export const dynamic = "force-dynamic";

// Serves the fallback screenshot taken during a headless-browser capture.
// Best-effort aid for the archive viewer when the stored HTML cannot be
// rendered; screenshots are images produced by BudgetLife.eu itself, never untrusted
// markup.
export async function GET(
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const limit = hit(`archives:${clientIpFromHeaders(req.headers)}`, 120, 60_000);
  if (!limit.ok) return limited429(limit);

  const { id } = await params;
  const shot = await loadArchivedScreenshot(id);
  if (!shot) {
    return new Response("Screenshot not available", {
      status: 404,
      headers: { "content-type": "text/plain; charset=utf-8", "x-robots-tag": "noindex" },
    });
  }

  return new Response(new Uint8Array(shot), {
    headers: {
      "content-type": "image/jpeg",
      "cache-control": "public, max-age=86400",
      "x-content-type-options": "nosniff",
      "x-robots-tag": "noindex",
    },
  });
}
