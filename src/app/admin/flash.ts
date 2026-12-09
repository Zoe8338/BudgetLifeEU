// Tiny one-shot flash message store for admin server actions: the action sets
// a result message and the next render of /admin shows it as a toast, which
// auto-dismisses after 10 s. Consumed on read — reloading the page does not
// bring it back. Kept on globalThis so it survives module reloads in dev.
export type AdminFlash = { ok: boolean; message: string; at: string } | null;

const g = globalThis as unknown as { __budgetlifeAdminFlash?: AdminFlash };

export function setFlash(message: string, ok = true): void {
  g.__budgetlifeAdminFlash = { ok, message, at: new Date().toISOString() };
}

export function consumeFlash(): AdminFlash {
  const f = g.__budgetlifeAdminFlash ?? null;
  g.__budgetlifeAdminFlash = null;
  return f;
}
