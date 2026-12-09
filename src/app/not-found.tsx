import Link from "next/link";
import { BackButton } from "@/components/BackButton";

export const metadata = { title: "Page not found — BudgetLife.eu", robots: { index: false, follow: false } };

export default function NotFound() {
  return (
    <div className="error-page">
      <div className="error-code">404</div>
      <h1>We couldn&rsquo;t find that page</h1>
      <p>
        The link may be outdated, or what it pointed to may have been removed.
        Everything that&rsquo;s still here is one click away.
      </p>
      <div className="error-actions">
        <Link className="button" href="/">
          Go to the homepage
        </Link>
        <Link className="button ghost" href="/products">
          Browse products
        </Link>
        <Link className="button ghost" href="/deals">
          This week&rsquo;s deals
        </Link>
        <BackButton label="Go back" />
      </div>
    </div>
  );
}
