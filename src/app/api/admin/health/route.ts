import { NextResponse } from "next/server";
import { guardAdmin } from "@/lib/admin";
import { systemHealth } from "@/lib/health";

export const dynamic = "force-dynamic";

// Runs the (potentially slow) system health checks off the page render, so the
// admin Overview can paint immediately and fill the boxes in as results land.
export async function GET() {
  try {
    await guardAdmin("view");
  } catch {
    return NextResponse.json({ error: "forbidden" }, { status: 404 });
  }
  const checks = await systemHealth();
  return NextResponse.json({ checks });
}
