// Append-only audit trail for destructive / high-impact admin actions
// (deletes, merges). Records actor, action, target, outcome and a short
// redacted summary — never secrets, tokens or full personal data.
import { prisma } from "./db";

export async function recordAudit(e: {
  actor: string;
  action: string;
  target: string;
  outcome?: "ok" | "failed";
  detail?: string | null;
}): Promise<void> {
  await prisma.auditEvent
    .create({
      data: {
        actor: e.actor.slice(0, 200),
        action: e.action.slice(0, 100),
        target: e.target.slice(0, 300),
        outcome: e.outcome === "failed" ? "failed" : "ok",
        detail: (e.detail ?? "").trim().slice(0, 1000) || null,
      },
    })
    .catch(() => null);
}
