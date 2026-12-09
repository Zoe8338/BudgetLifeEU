import type { Metadata, Viewport } from "next";
import Link from "next/link";
import { currentUser } from "@/lib/auth";
import { isAdminEmail } from "@/lib/admin";
import { logout } from "@/app/actions";
import { getLocale, uiLanguageOptions } from "@/lib/i18n/locale";
import { dictFor } from "@/lib/i18n/dictionaries";
import { ThemeToggle } from "@/components/ThemeToggle";
import { SiteNav } from "@/components/SiteNav";
import { LanguagePicker } from "@/components/LanguagePicker";
import "./globals.css";

export const metadata: Metadata = {
  metadataBase: new URL(process.env.SITE_URL || "http://localhost:3000"),
  title: {
    default: "BudgetLife.eu — Lidl EU price tracker (Parkside, Crivit, SilverCrest, Livarno…)",
    template: "%s",
  },
  description:
    "Track prices, new items and weekly in-store deals for Parkside, Esmara, Crivit, Cien, SilverCrest (Personal Care & Kitchen Tools), Livarno, Livery and Dentalux across every EU Lidl online shop — with EUR-converted prices, leaflet archive and product manuals.",
  keywords: [
    "lidl price tracker",
    "parkside price tracker",
    "lidl deals",
    "lidl leaflet archive",
    "crivit catalog",
    "silvercrest price history",
    "livarno",
    "ultimate speed",
    "lidl eu price comparison",
  ],
  openGraph: { siteName: "BudgetLife.eu", type: "website" },
  appleWebApp: { capable: true, title: "BudgetLife.eu", statusBarStyle: "default" },
  icons: {
    icon: [
      { url: "/icon-192.png", sizes: "192x192", type: "image/png" },
      { url: "/icon-512.png", sizes: "512x512", type: "image/png" },
    ],
    apple: [{ url: "/icon-180.png", sizes: "180x180", type: "image/png" }],
  },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f0f4f9" },
    { media: "(prefers-color-scheme: dark)", color: "#101318" },
  ],
};

const THEME_SCRIPT = `(function(){try{var t=localStorage.getItem("budgetlife_theme");if(t!=="light"&&t!=="dark"){t=window.matchMedia("(prefers-color-scheme: dark)").matches?"dark":"light";}document.documentElement.dataset.theme=t;}catch(e){}})()`;

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const [user, locale] = await Promise.all([currentUser(), getLocale()]);
  const tr = dictFor(locale);
  const langOptions = uiLanguageOptions();
  return (
    <html lang={locale} data-theme="light">
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
      </head>
      <body>
        <header className="site">
          <div className="container inner">
            <Link href="/" className="logo">
              BUDGETLIFE
            </Link>
            <SiteNav
              labels={{
                products: tr("nav.products"),
                deals: tr("nav.deals"),
                new: tr("nav.new"),
                archive: tr("nav.archive"),
                tracking: tr("nav.tracking"),
              }}
            />
            <form className="header-search" action="/products" role="search">
              <input
                type="search"
                name="q"
                placeholder={tr("header.searchPlaceholder")}
                aria-label={tr("header.search")}
                maxLength={120}
              />
              <button type="submit" aria-label={tr("header.search")}>
                <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden>
                  <path d="M11.7 10.3a6 6 0 1 0-1.4 1.4l3.5 3.5 1.4-1.4zM6.5 10.5a4 4 0 1 1 0-8 4 4 0 0 1 0 8" />
                </svg>
              </button>
            </form>
            <div className="spacer" />
            <LanguagePicker current={locale} options={langOptions} label={tr("header.language")} />
            <ThemeToggle />
            {user ? (
              <div className="userbar">
                {/* For admins the email chip itself is the way into /admin —
                    no separate nav link, so the dashboard stays unlisted. */}
                {isAdminEmail(user.email) ? (
                  <Link className="userchip" href="/admin" title={tr("header.admin")}>
                    {user.email}
                  </Link>
                ) : (
                  <span className="userchip" title={user.email}>
                    {user.email}
                  </span>
                )}
                <form action={logout}>
                  <button className="button ghost" type="submit">
                    {tr("header.signOut")}
                  </button>
                </form>
              </div>
            ) : (
              <Link className="button login-cta" href="/login">
                {tr("header.signIn")}
              </Link>
            )}
          </div>
        </header>
        <main className="container">
          {children}
        </main>
        <footer className="site container">
          <div className="footer-links">
            <Link href="/privacy">{tr("footer.privacy")}</Link>
            <span>·</span>
            <Link href="/cookies">{tr("footer.cookies")}</Link>
            <span>·</span>
            <Link href="/terms">{tr("footer.terms")}</Link>
          </div>
          <p>{tr("footer.disclaimer")}</p>
        </footer>
      </body>
    </html>
  );
}
