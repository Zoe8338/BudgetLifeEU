import Link from "next/link";
import { confirmLogin, requestLogin } from "@/app/actions";

export const metadata = { title: "Enter code — BudgetLife.eu" };

export default async function VerifyPage({
  searchParams,
}: {
  searchParams: Promise<{ email?: string; next?: string; error?: string }>;
}) {
  const sp = await searchParams;
  const email = sp.email ?? "";
  const next = sp.next && sp.next.startsWith("/") && !sp.next.startsWith("//") ? sp.next : "";
  const invalid = sp.error === "invalid";

  return (
    <div style={{ maxWidth: 460, margin: "40px auto" }}>
      <h1>Enter your code</h1>
      <p style={{ color: "var(--muted)" }}>
        We emailed an 8-digit code{email ? ` for ${email}` : ""}. It is valid for 10 minutes.
      </p>

      {invalid ? (
        <p className="notice" role="alert">
          That code has expired or isn’t correct. Request a new code and try again.
        </p>
      ) : null}

      <form action={confirmLogin} className="inline" style={{ display: "grid", gap: 10, maxWidth: 420 }}>
        <input type="hidden" name="email" value={email} />
        <input type="hidden" name="next" value={next} />
        <input
          name="code"
          required
          inputMode="numeric"
          pattern="[0-9]*"
          maxLength={8}
          placeholder="8-digit code"
          style={{ letterSpacing: 6, fontSize: 20 }}
        />
        <button type="submit">Sign in</button>
      </form>

      <div style={{ marginTop: 16, display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
        <span>Didn’t get it?</span>
        <form action={requestLogin} style={{ display: "inline" }}>
          <input type="hidden" name="email" value={email} />
          <input type="hidden" name="next" value={next} />
          <button className="button ghost" type="submit">
            Send a new code
          </button>
        </form>
        <Link href="/login">change email</Link>.
      </div>
    </div>
  );
}
