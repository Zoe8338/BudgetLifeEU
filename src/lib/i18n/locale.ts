// Server-side website-locale resolution.
//
// The BudgetLife.eu website language is fully independent of the Lidl country being
// browsed and of the email-language preference (User.language — that one
// governs outgoing email templates only).
//
// Precedence for the effective website language:
//   1. explicit choice — the `budgetlife_lang` cookie set by the language selector
//   2. the signed-in user's saved website preference (User.websiteLanguage)
//   3. first-visit suggestion from the browser's Accept-Language header
//   4. English (the source dictionary language)
// A browser suggestion never overwrites an explicit choice: the cookie is
// only written when the visitor actually picks a language.
import { cookies, headers } from "next/headers";
import { normalizeUiLanguage, UI_LANGUAGES } from "../langs.ts";
import { prisma } from "@/lib/db";
import { currentUser } from "@/lib/auth";

export const LOCALE_COOKIE = "budgetlife_lang";
const YEAR_S = 365 * 24 * 3600;

export type Locale = string;

// Effective website language for the current request.
export async function getLocale(): Promise<Locale> {
  try {
    const jar = await cookies();
    const fromCookie = normalizeUiLanguage(jar.get(LOCALE_COOKIE)?.value);
    if (fromCookie) return fromCookie;
  } catch {
    // no request context (e.g. cron) — fall through
  }
  try {
    const user = await currentUser();
    const saved = normalizeUiLanguage(user?.websiteLanguage);
    if (saved) return saved;
  } catch {
    // no database / no session — fall through
  }
  const suggested = await suggestedLocale();
  return suggested ?? "en";
}

// First-visit suggestion from the browser's Accept-Language header. Only used
// when the visitor has made no explicit choice yet.
export async function suggestedLocale(): Promise<Locale | null> {
  try {
    const h = await headers();
    const accept = h.get("accept-language") ?? "";
    for (const part of accept.split(",")) {
      const code = part.split(";")[0]?.trim().toLowerCase();
      if (!code) continue;
      const exact = normalizeUiLanguage(code);
      if (exact) return exact;
      const base = normalizeUiLanguage(code.split("-")[0]);
      if (base) return base;
    }
  } catch {
    // no request context
  }
  return null;
}

// Persist an explicit language choice. The path is revalidated as a
// same-origin relative URL by the caller (setLanguage server action) before
// reaching here. Authenticated users also save the preference on their account
// so it follows them across devices; anonymous visitors keep it in the cookie.
export async function saveLocale(lang: string): Promise<void> {
  const normalized = normalizeUiLanguage(lang);
  if (!normalized) return;
  const jar = await cookies();
  jar.set(LOCALE_COOKIE, normalized, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: YEAR_S,
  });
  try {
    const user = await currentUser();
    if (user) {
      await prisma.user.update({ where: { id: user.id }, data: { websiteLanguage: normalized } });
    }
  } catch {
    // cookie already set — the preference update is best-effort
  }
}

export function uiLanguageOptions(): { code: string; label: string }[] {
  const names = new Intl.DisplayNames(["en"], { type: "language" });
  return UI_LANGUAGES.map((l) => ({
    code: l.code,
    label: l.nativeName === l.englishName ? l.nativeName : `${l.nativeName} · ${names.of(l.code) ?? l.englishName}`,
  }));
}
