import { NextResponse } from "next/server";
import { currentAdmin, canAccess } from "@/lib/admin";
import { prisma } from "@/lib/db";

// GDPR data export for one user: returns their account data as JSON.
// Admin-only (support capability or super), fails closed with 404, and never
// includes secrets (WhatsApp gateway key, session/login-token hashes).
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const admin = await currentAdmin();
  if (!admin || !canAccess(admin.email, "users")) return new NextResponse(null, { status: 404 });
  const id = Number((await params).id);
  if (!Number.isInteger(id) || id <= 0) return new NextResponse(null, { status: 404 });
  const user = await prisma.user.findUnique({
    where: { id },
    select: {
      id: true,
      email: true,
      notifyEmail: true,
      notifyWhatsapp: true,
      whatsappPhone: true,
      createdAt: true,
      trackings: { select: { erpNumber: true, countryCode: true, maxPrice: true, offerOnly: true, onlineOnly: true, notifyEmail: true, notifyWhatsapp: true, createdAt: true } },
      notifications: { select: { erpNumber: true, title: true, message: true, viaEmail: true, viaWhatsapp: true, emailed: true, whatsapp: true, createdAt: true }, orderBy: { createdAt: "desc" }, take: 500 },
      sessions: { select: { createdAt: true, lastSeenAt: true, expiresAt: true, revokedAt: true }, take: 100 },
    },
  }).catch(() => null);
  if (!user) return new NextResponse(null, { status: 404 });
  const body = {
    exportedAt: new Date().toISOString(),
    exportedBy: `admin:${admin.id}`,
    account: {
      id: user.id,
      email: user.email,
      notifyEmail: user.notifyEmail,
      notifyWhatsapp: user.notifyWhatsapp,
      whatsappPhone: user.whatsappPhone ? `${user.whatsappPhone.slice(0, 4)}…` : null,
      createdAt: user.createdAt,
    },
    trackings: user.trackings,
    notifications: user.notifications,
    sessions: user.sessions,
  };
  return new NextResponse(JSON.stringify(body, null, 2), {
    headers: {
      "content-type": "application/json; charset=utf-8",
      "content-disposition": `attachment; filename="budgetlife-user-${id}.json"`,
      "cache-control": "no-store",
    },
  });
}
