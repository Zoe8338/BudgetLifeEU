// API keys for machine-to-machine access to ingestion endpoints (/api/crawl).
// Keys are random 256-bit values shown exactly once at creation; only their
// SHA-256 hash is stored. Scopes bound what a key may call, expiry and
// revocation bound how long.
import { createHash, randomBytes } from "node:crypto";
import { prisma } from "./db";

export function hashApiKey(raw: string): string {
  return createHash("sha256").update(raw).digest("hex");
}

// Creates a key and returns the raw secret exactly once — callers must show
// it immediately; it is never retrievable afterwards.
export async function createApiKey(name: string, scopes: string[], expiresInDays: number | null): Promise<{ id: number; raw: string }> {
  const raw = `budgetlife_${randomBytes(32).toString("base64url")}`;
  const row = await prisma.apiKey.create({
    data: {
      name: name.slice(0, 100),
      keyHash: hashApiKey(raw),
      prefix: raw.slice(0, 12),
      scopes: scopes.filter((s) => /^[a-z]+$/.test(s)).join(",") || "crawl",
      ...(expiresInDays ? { expiresAt: new Date(Date.now() + expiresInDays * 86400_000) } : {}),
    },
  });
  return { id: row.id, raw };
}

export async function verifyApiKey(raw: string, scope: string) {
  if (!raw || raw.length < 20 || raw.length > 200) return null;
  const key = await prisma.apiKey.findUnique({ where: { keyHash: hashApiKey(raw) } }).catch(() => null);
  if (!key) return null;
  if (key.revokedAt) return null;
  if (key.expiresAt && key.expiresAt.getTime() < Date.now()) return null;
  if (!key.scopes.split(",").includes(scope)) return null;
  await prisma.apiKey.update({ where: { id: key.id }, data: { lastUsedAt: new Date() } }).catch(() => null);
  return key;
}
