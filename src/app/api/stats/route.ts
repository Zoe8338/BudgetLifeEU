import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { clientIpFromHeaders, hit, limited429 } from "@/lib/ratelimit";

export async function GET(req: NextRequest) {
  const limit = hit(`api:stats:${clientIpFromHeaders(req.headers)}`, 120, 60_000);
  if (!limit.ok) return limited429(limit);
  const [products, listings, snapshots, trackings, notifications, runs] = await Promise.all([
    prisma.product.count(),
    prisma.listing.count(),
    prisma.snapshot.count(),
    prisma.tracking.count(),
    prisma.notification.count(),
    prisma.crawlRun.findMany({ orderBy: { startedAt: "desc" }, take: 5 }),
  ]);
  return NextResponse.json({ products, listings, snapshots, trackings, notifications, recentRuns: runs });
}
