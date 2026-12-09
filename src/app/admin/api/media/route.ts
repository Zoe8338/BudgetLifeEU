import fs from "node:fs";
import path from "node:path";
import { NextResponse } from "next/server";
import { currentAdmin, canAccess } from "@/lib/admin";

// Serves any stored media file (product images, leaflet PDFs, manual PDFs) to
// signed-in admins with the "media" capability. Used by the Media tab's
// previews and the in-app PDF viewer, including for files no database row
// claims. Fails closed with 404; the rel path is validated against a root
// allowlist (images/leaflets/manuals) and resolved inside DATA_DIR.
const MAX_MEDIA_BYTES = 80 * 1024 * 1024;
const ROOTS = new Set(["images", "leaflets", "manuals"]);
const MIME: Record<string, string> = {
  pdf: "application/pdf",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  gif: "image/gif",
  avif: "image/avif",
};

export async function GET(req: Request) {
  const admin = await currentAdmin();
  if (!admin || !canAccess(admin.email, "media")) return new NextResponse(null, { status: 404 });
  const rel = new URL(req.url).searchParams.get("file") || "";
  const segs = rel.split("/");
  const [root] = segs;
  if (!ROOTS.has(root) || segs.length < 2 || segs.some((s) => !s || s === "." || s === "..")) {
    return new NextResponse(null, { status: 404 });
  }
  const type = MIME[path.extname(rel).slice(1).toLowerCase()];
  if (!type) return new NextResponse(null, { status: 404 });
  const dataRoot = path.resolve(process.env.DATA_DIR || "data");
  const p = path.resolve(dataRoot, rel);
  if (!p.startsWith(dataRoot + path.sep)) return new NextResponse(null, { status: 404 });
  let st: fs.Stats;
  try {
    st = fs.statSync(p);
  } catch {
    return new NextResponse(null, { status: 404 });
  }
  if (!st.isFile() || st.size > MAX_MEDIA_BYTES) return new NextResponse(null, { status: 404 });
  const body = new Uint8Array(fs.readFileSync(p));
  return new Response(body as unknown as BodyInit, {
    headers: {
      "content-type": type,
      "content-disposition": `inline; filename="${path.basename(p)}"`,
      "cache-control": "private, max-age=300",
    },
  });
}
