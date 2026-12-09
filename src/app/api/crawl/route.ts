import { createHash, timingSafeEqual } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { hit } from "@/lib/ratelimit";
import { runAllCrawls } from "@/lib/crawl";
import { evaluateTrackings } from "@/lib/lidl/crawler";
import { deliverPendingNotifications } from "@/lib/notify";
import { fetchLeaflets, evaluateLeafletOffers } from "@/lib/leaflets";
import { fetchManuals } from "@/lib/manuals";

const SECRET = process.env.CRAWL_SECRET;

// Fail closed: machine-to-machine ingestion is disabled unless a strong
// CRAWL_SECRET is configured. Never run jobs on unauthenticated requests.
function authorized(req: NextRequest): boolean {
  if (!SECRET || SECRET.length < 16) return false;
  const given = req.headers.get("x-crawl-secret");
  if (!given) return false;
  const a = createHash("sha256").update(SECRET).digest();
  const b = createHash("sha256").update(given).digest();
  return timingSafeEqual(a, b);
}

// Alternative auth: an admin-created API key (Authorization: Bearer …) with the
// "crawl" scope. Verified by SHA-256 hash lookup; rate-limited per key.
async function apiKeyAuth(req: NextRequest): Promise<string | null> {
  const auth = req.headers.get("authorization") || "";
  const m = /^Bearer\s+(.+)$/i.exec(auth.trim());
  if (!m) return null;
  const { verifyApiKey } = await import("@/lib/apikeys");
  const key = await verifyApiKey(m[1].trim(), "crawl");
  return key ? `key:${key.id}` : null;
}

export async function POST(req: NextRequest) {
  const keyId = await apiKeyAuth(req);
  if (!authorized(req) && !keyId) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  if (keyId && !hit(keyId, 10, 60_000).ok) {
    return NextResponse.json({ error: "rate limited" }, { status: 429 });
  }
  let body: {
    countries?: string[];
    brands?: string[];
    maxItemsPerBrand?: number;
    maxItemsPerStore?: number;
    retailers?: ("action" | "continente" | "leroy-merlin" | "kaufland")[];
    alerts?: boolean;
    leaflets?: boolean;
    manuals?: boolean;
  } = {};
  try {
    body = await req.json();
  } catch {}
  try {
    const summary = await runAllCrawls(body);
    let notifications = 0;
    if (body.alerts !== false) {
      notifications = await evaluateTrackings();
      await deliverPendingNotifications();
    }
    let leafletSummary = null;
    let leafletNotifications = 0;
    if (body.leaflets === true) {
      leafletSummary = await fetchLeaflets({ countries: body.countries });
      leafletNotifications = await evaluateLeafletOffers();
      await deliverPendingNotifications();
    }
    let manualSummary = null;
    if (body.manuals === true) {
      manualSummary = await fetchManuals({ countries: body.countries });
    }
    return NextResponse.json({
      ok: true,
      summary,
      notifications,
      leaflets: leafletSummary,
      leafletNotifications,
      manuals: manualSummary,
    });
  } catch (e) {
    return NextResponse.json({ ok: false, error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }
}
