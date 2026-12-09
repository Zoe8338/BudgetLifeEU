import { createHash, timingSafeEqual } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { fetchLeaflets } from "@/lib/leaflets";

const SECRET = process.env.CRAWL_SECRET;

// Fail closed, same policy as /api/crawl: without a configured CRAWL_SECRET
// this ingestion endpoint refuses to run.
function authorized(req: NextRequest): boolean {
  if (!SECRET || SECRET.length < 16) return false;
  const given = req.headers.get("x-crawl-secret");
  if (!given) return false;
  const a = createHash("sha256").update(SECRET).digest();
  const b = createHash("sha256").update(given).digest();
  return timingSafeEqual(a, b);
}

export async function POST(req: NextRequest) {
  if (!authorized(req)) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  let body: { countries?: string[]; downloadPdf?: boolean } = {};
  try {
    body = await req.json();
  } catch {}
  try {
    const summary = await fetchLeaflets(body);
    return NextResponse.json({ ok: true, summary });
  } catch (e) {
    return NextResponse.json({ ok: false, error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }
}
