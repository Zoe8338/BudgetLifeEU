import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export const dynamic = "force-dynamic";

// Serves the pdf.js web worker from node_modules so /view/pdf can render
// leaflet/manual PDFs on mobile browsers (iOS Safari / Android Chrome have no
// inline PDF viewer). Version-pinned to the installed pdfjs-dist; the ETag
// keeps browsers from mixing an old cached worker with a newer pdf.js build.
let cached: { body: Buffer; etag: string } | null = null;

export async function GET(req: Request) {
  if (!cached) {
    try {
      const body = fs.readFileSync(
        path.join(process.cwd(), "node_modules", "pdfjs-dist", "legacy", "build", "pdf.worker.min.mjs"),
      );
      cached = {
        body,
        etag: `"${createHash("sha256").update(body).digest("hex").slice(0, 32)}"`,
      };
    } catch {
      return new Response("PDF worker not available", {
        status: 404,
        headers: { "content-type": "text/plain; charset=utf-8" },
      });
    }
  }
  if (req.headers.get("if-none-match") === cached.etag) {
    return new Response(null, { status: 304, headers: { etag: cached.etag } });
  }
  return new Response(new Uint8Array(cached.body), {
    headers: {
      "content-type": "text/javascript; charset=utf-8",
      "cache-control": "no-cache",
      etag: cached.etag,
    },
  });
}
