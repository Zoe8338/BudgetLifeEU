import Link from "next/link";

export const metadata = { title: "Cookies — BudgetLife.eu" };

const COOKIES: { name: string; life: string; purpose: string }[] = [
  {
    name: "budgetlife_session",
    life: "30 days",
    purpose:
      "Keeps you signed in after you verify a sign-in code. HMAC-signed, Secure, HttpOnly and SameSite — only readable by this site. Deleted when you sign out.",
  },
];

export default function CookiesPage() {
  return (
    <div style={{ maxWidth: 760, marginBottom: 40 }}>
      <h1 style={{ margin: "24px 0 8px" }}>Cookie policy</h1>
      <p>
        BudgetLife.eu uses <strong>only cookies needed to keep you signed in</strong> and provide the settings you request.
        There are no analytics cookies, no advertising cookies, no social-media embeds, and no cross-site tracking
        of any kind — so there is nothing to consent to and no cookie banner.
      </p>

      <h2 className="section">Cookies we set</h2>
      <table className="prices" style={{ marginTop: 18 }}>
        <thead>
          <tr>
            <th>Cookie</th>
            <th>Lifetime</th>
            <th>Purpose</th>
          </tr>
        </thead>
        <tbody>
          {COOKIES.map((c) => (
            <tr key={c.name}>
              <td><code>{c.name}</code></td>
              <td>{c.life}</td>
              <td>{c.purpose}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <h2 className="section">Local storage</h2>
      <p>
        Your light/dark theme choice is stored in your browser’s local storage under the key{" "}
        <code>budgetlife_theme</code>. It is not a cookie, it never leaves your browser, and it is not used to track
        you. You can clear it with your browser’s “clear site data” control.
      </p>

      <p style={{ marginTop: 18 }}>
        If non-essential cookies or similar technologies are ever introduced (for example analytics), we will ask
        for your consent first, with equal “accept” and “reject” choices, before anything non-essential is set —
        and this page will be updated. See also our <Link href="/privacy">privacy policy</Link> and{" "}
        <Link href="/terms">terms</Link>.
      </p>
    </div>
  );
}
