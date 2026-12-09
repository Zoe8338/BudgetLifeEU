import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { cookies } from "next/headers";
import { prisma } from "./db.ts";

const COOKIE = "budgetlife_session";
// Idle + absolute expiry (guide baseline: 24h idle / 7d absolute), tunable.
const SESSION_IDLE_MS = Number(process.env.SESSION_IDLE_HOURS || 24) * 3600 * 1000;
const SESSION_ABS_MS = Number(process.env.SESSION_ABS_DAYS || 7) * 24 * 3600 * 1000;
const CODE_TTL_MS = 10 * 60 * 1000;
const MAX_CODE_ATTEMPTS = 5;
const CODE_LENGTH = 8;
// Exported so the login-code email can state the real expiry without
// duplicating the constant (keep in sync with CODE_TTL_MS above).
export const CODE_TTL_MINUTES = CODE_TTL_MS / 60000;

function secureSessionCookie(): boolean {
  if (process.env.FORCE_INSECURE_COOKIES === "1") return false;
  // The app is also commonly deployed directly on its configured HTTP port.
  // A Secure cookie is silently discarded by browsers on HTTP, which makes
  // every successful sign-in look like a login loop. Use the canonical site
  // scheme when configured; HTTPS deployments still get Secure cookies.
  if (process.env.SITE_URL) {
    try {
      return new URL(process.env.SITE_URL).protocol === "https:";
    } catch {}
  }
  return process.env.NODE_ENV === "production";
}

let cachedSecret: Buffer | null = null;

function secret(): Buffer {
  if (cachedSecret) return cachedSecret;
  const fromEnv = process.env.AUTH_SECRET;
  if (fromEnv) {
    cachedSecret = Buffer.from(fromEnv, "utf8");
    return cachedSecret;
  }
  const dataDir = path.resolve(process.env.DATA_DIR || "data");
  fs.mkdirSync(dataDir, { recursive: true });
  const file = path.join(dataDir, "auth-secret");
  if (fs.existsSync(file)) {
    cachedSecret = Buffer.from(fs.readFileSync(file, "utf8"), "utf8");
    return cachedSecret;
  }
  const generated = randomBytes(32).toString("hex");
  fs.writeFileSync(file, generated, { mode: 0o600 });
  cachedSecret = Buffer.from(generated, "utf8");
  return cachedSecret;
}

export function hashCode(code: string): string {
  return createHmac("sha256", secret()).update(code.toUpperCase().trim()).digest("hex");
}

export function generateCode(): string {
  return String(randomInt(0, 10 ** CODE_LENGTH)).padStart(CODE_LENGTH, "0");
}

export async function issueLoginCode(email: string): Promise<string> {
  const user = await prisma.user.upsert({ where: { email }, update: {}, create: { email } });
  await prisma.loginToken.deleteMany({ where: { userId: user.id, usedAt: null } });
  await prisma.loginToken.deleteMany({ where: { expiresAt: { lt: new Date() } } });
  const code = generateCode();
  await prisma.loginToken.create({
    data: { userId: user.id, codeHash: hashCode(code), expiresAt: new Date(Date.now() + CODE_TTL_MS) },
  });
  return code;
}

// Verifies an OTP: enforces the per-challenge guess limit, records failed
// attempts, and consumes the challenge with a conditional update so concurrent
// requests cannot reuse the same code. Returns the user id, or null on any
// failure (callers show a generic message either way).
export async function verifyLoginCode(email: string, code: string): Promise<number | null> {
  const user = await prisma.user.findUnique({ where: { email } });
  if (!user) return null;
  const token = await prisma.loginToken.findFirst({
    where: { userId: user.id, usedAt: null, expiresAt: { gt: new Date() } },
    orderBy: { id: "desc" },
  });
  if (!token || token.attempts >= MAX_CODE_ATTEMPTS) return null;
  const expected = Buffer.from(token.codeHash, "hex");
  const given = Buffer.from(hashCode(code), "hex");
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) {
    await prisma.loginToken.updateMany({
      where: { id: token.id, usedAt: null },
      data: { attempts: { increment: 1 } },
    });
    return null;
  }
  const consumed = await prisma.loginToken.updateMany({
    where: { id: token.id, usedAt: null, attempts: { lt: MAX_CODE_ATTEMPTS } },
    data: { usedAt: new Date() },
  });
  if (consumed.count === 0) return null;
  return user.id;
}

function tokenHash(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

// Revocable opaque session: the cookie holds a random 256-bit token, the
// database stores only its SHA-256 hash. Identity is always derived from the
// validated session row, never from a browser-supplied userId.
export async function startSession(userId: number) {
  const token = randomBytes(32).toString("hex");
  const now = Date.now();
  await prisma.session.deleteMany({
    where: { OR: [{ expiresAt: { lt: new Date(now) } }, { revokedAt: { lt: new Date(now - SESSION_ABS_MS) } }] },
  });
  await prisma.session.create({
    data: { userId, tokenHash: tokenHash(token), expiresAt: new Date(now + SESSION_ABS_MS) },
  });
  const jar = await cookies();
  jar.set(COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: secureSessionCookie(),
    maxAge: Math.floor(SESSION_ABS_MS / 1000),
    path: "/",
  });
}

export async function endSession() {
  const jar = await cookies();
  const token = jar.get(COOKIE)?.value;
  if (token) {
    await prisma.session.updateMany({
      where: { tokenHash: tokenHash(token) },
      data: { revokedAt: new Date() },
    });
  }
  jar.delete(COOKIE);
  jar.delete("budgetlife_consent");
  jar.delete("budgetlife_theme");
}

export async function revokeAllSessions(userId: number) {
  await prisma.session.updateMany({
    where: { userId, revokedAt: null },
    data: { revokedAt: new Date() },
  });
}

export async function currentUser() {
  const jar = await cookies();
  const token = jar.get(COOKIE)?.value;
  if (!token || !/^[a-f0-9]{64}$/.test(token)) return null;
  const session = await prisma.session.findUnique({
    where: { tokenHash: tokenHash(token) },
    include: { user: true },
  });
  const now = Date.now();
  if (!session || session.revokedAt) return null;
  if (session.expiresAt.getTime() < now) return null;
  if (now - session.lastSeenAt.getTime() > SESSION_IDLE_MS) return null;
  if (now - session.lastSeenAt.getTime() > 60_000) {
    try {
      await prisma.session.update({
        where: { id: session.id },
        data: { lastSeenAt: new Date(now) },
      });
    } catch {}
  }
  return session.user;
}

// Authenticated encryption (AES-256-GCM) for credentials stored at rest
// (e.g. the WhatsApp provider key). The key is derived from the server secret,
// which lives outside the database; ciphertext format: v1:<iv>:<tag>:<data>.
const encKey = () => createHash("sha256").update(secret()).update("budgetlife:enc:v1").digest();

export function encryptSecret(plain: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", encKey(), iv);
  const data = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return `v1:${iv.toString("base64")}:${cipher.getAuthTag().toString("base64")}:${data.toString("base64")}`;
}

// Legacy values (saved before encryption existed) are returned unchanged and
// re-encrypted the next time the user saves the settings form.
export function decryptSecret(stored: string | null | undefined): string | null {
  if (!stored) return null;
  if (!stored.startsWith("v1:")) return stored;
  // ciphertext layout matches encryptSecret: v1:<iv>:<tag>:<data>
  const [iv, tag, data] = stored.slice(3).split(":");
  if (!iv || !tag || !data) return null;
  try {
    const decipher = createDecipheriv("aes-256-gcm", encKey(), Buffer.from(iv, "base64"));
    decipher.setAuthTag(Buffer.from(tag, "base64"));
    return Buffer.concat([decipher.update(Buffer.from(data, "base64")), decipher.final()]).toString("utf8");
  } catch {
    return null;
  }
}

