import Link from "next/link";
import { requestLogin } from "@/app/actions";

export const metadata = { title: "Sign in — BudgetLife.eu" };

const ERRORS: Record<string, string> = {
  email: "Please enter a valid email address.",
  rate: "You’ve requested codes too many times. Please wait a little before trying again.",
  send:
    "We couldn’t send your sign-in email right now. Please try again later. If the problem continues, contact us — see the privacy policy for how to reach us.",
};

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; next?: string }>;
}) {
  const sp = await searchParams;
  const next = sp.next && sp.next.startsWith("/") && !sp.next.startsWith("//") ? sp.next : "";
  const error = sp.error ? ERRORS[sp.error] : undefined;

  return (
    <div style={{ maxWidth: 460, margin: "40px auto" }}>
      <h1>Sign in to BudgetLife.eu</h1>
      <p style={{ color: "var(--muted)", lineHeight: 1.6 }}>
        Enter your email address and we’ll send you a one-time sign-in code. You can use the code to access your
        saved products and notification settings. We use your email to provide these features and send the alerts
        you choose.
      </p>

      {error ? (
        <p className="notice" role="alert">
          {error}
        </p>
      ) : null}

      <form action={requestLogin} className="inline" style={{ display: "grid", gap: 10, maxWidth: 420 }}>
        <input type="hidden" name="next" value={next} />
        <label style={{ display: "grid", gap: 6 }}>
          <span style={{ color: "var(--muted)", fontSize: 13 }}>Email address</span>
          <input name="email" type="email" required maxLength={254} placeholder="you@example.com" />
        </label>
        <button type="submit">Send me a sign-in code</button>
      </form>

      <p style={{ color: "var(--muted)", fontSize: 13, marginTop: 16 }}>
        By signing in, you agree to our <Link href="/terms">Terms of Use</Link>. Read our{" "}
        <Link href="/privacy">Privacy Policy</Link> to learn how we use your information. You don’t need to create
        or remember a password.
      </p>
    </div>
  );
}
