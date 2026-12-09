import Link from "next/link";

export const metadata = { title: "Terms — BudgetLife.eu" };

function contactAddress(): string | null {
  return process.env.PRIVACY_CONTACT_EMAIL || process.env.ALERT_FROM_EMAIL || null;
}

export default function TermsPage() {
  const contact = contactAddress();
  return (
    <div style={{ maxWidth: 760, marginBottom: 40 }}>
      <h1 style={{ margin: "24px 0 8px" }}>Terms of use</h1>

      <h2 className="section">What BudgetLife.eu is</h2>
      <p>
        BudgetLife.eu is an independent, non-commercial price tracker for own-brand products sold in Lidl&apos;s public
        online shops. It is <strong>not affiliated with, endorsed by, or connected to Lidl</strong>. Product names
        and trademarks belong to their owners.
      </p>

      <h2 className="section">Accuracy &amp; availability</h2>
      <p>
        Prices, promotions and availability come from Lidl&apos;s public online shops and are checked periodically.
        They may be outdated, incomplete or wrong; final prices and availability are the ones shown at Lidl&apos;s
        checkout and in your local shop. When we say a product is &ldquo;available online&rdquo;, that reflects
        Lidl&apos;s online shop at the time we last checked — this information may be delayed and does not confirm
        availability on your local store&apos;s shelves. BudgetLife.eu makes no warranty about data accuracy and notifies
        you on a best-effort basis.
      </p>

      <h2 className="section">Your account</h2>
      <p>
        Accounts are passwordless: you sign in with a one-time code sent to your email address. Do not sign in
        with an email address you don&apos;t control. You can manage or stop alerts and delete your account and
        saved products at any time from the <Link href="/alerts">tracking page</Link>.
      </p>

      <h2 className="section">Acceptable use</h2>
      <p>
        Don&apos;t abuse the service: no attempts to disrupt or overload it, to circumvent rate limits, or to copy
        substantial parts of it in bulk. The operator may limit or block misuse.
      </p>

      <h2 className="section">Liability</h2>
      <p>
        The service is provided in good faith, but the operator cannot guarantee uninterrupted availability,
        accurate data, or delivery of notifications, and is not liable for missed notifications or price
        differences. Nothing in these terms excludes or limits liability where that is not permitted by law, and
        nothing in them affects rights you have under mandatory consumer protection or data protection law.
      </p>

      <h2 className="section">Contact</h2>
      <p>
        Questions, deletion requests or complaints:{" "}
        {contact ? <a href={`mailto:${contact}`}>{contact}</a> : "the operator — see the privacy policy"}. See also
        the <Link href="/privacy">privacy policy</Link> and <Link href="/cookies">cookie policy</Link>.
      </p>
    </div>
  );
}
