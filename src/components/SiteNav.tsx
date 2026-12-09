"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

const ICONS = {
  products: (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden>
      <path d="M3 6h18M3 12h18M3 18h18" strokeLinecap="round" />
    </svg>
  ),
  deals: (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden>
      <path d="M20.6 13.4 12 22l-9-9V4a1 1 0 0 1 1-1h8l8.6 8.6a2 2 0 0 1 0 1.8Z" strokeLinejoin="round" />
      <circle cx="7.5" cy="7.5" r="1.4" fill="currentColor" stroke="none" />
    </svg>
  ),
  new: (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden>
      <path d="M12 5v14M5 12h14" strokeLinecap="round" />
    </svg>
  ),
  archive: (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden>
      <rect x="3" y="4" width="18" height="4" rx="1" />
      <path d="M5 8v10a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8M10 12h4" strokeLinecap="round" />
    </svg>
  ),
  tracking: (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden>
      <path d="M18 8a6 6 0 1 0-12 0c0 7-3 8-3 8h18s-3-1-3-8" strokeLinejoin="round" />
      <path d="M10 20a2 2 0 0 0 4 0" strokeLinecap="round" />
    </svg>
  ),
};

// Desktop header links + fixed mobile bottom bar share one item list so the
// navigation never diverges between breakpoints. Labels come from the active
// UI dictionary (passed down from the server layout).
export function SiteNav({ labels }: { labels: Record<string, string> }) {
  const pathname = usePathname() || "/";
  const items = [
    { href: "/products", label: labels.products, icon: ICONS.products },
    { href: "/deals", label: labels.deals, icon: ICONS.deals },
    { href: "/new", label: labels.new, icon: ICONS.new },
    { href: "/archive", label: labels.archive, icon: ICONS.archive },
    { href: "/alerts", label: labels.tracking, icon: ICONS.tracking },
  ];
  const isActive = (href: string) => {
    if (href === "/products")
      return pathname === "/products" || pathname.startsWith("/products/") || pathname.startsWith("/brand/") || pathname.startsWith("/category/");
    return pathname === href || pathname.startsWith(`${href}/`);
  };
  return (
    <>
      <nav className="main" aria-label="Main">
        {items.map((item) => (
          <Link key={item.href} href={item.href} className={isActive(item.href) ? "active" : ""}>
            {item.label}
          </Link>
        ))}
      </nav>
      <nav className="bottom-nav" aria-label="Mobile navigation">
        {items.map((item) => (
          <Link key={item.href} href={item.href} className={isActive(item.href) ? "active" : ""}>
            {item.icon}
            <span>{item.label}</span>
          </Link>
        ))}
      </nav>
    </>
  );
}
