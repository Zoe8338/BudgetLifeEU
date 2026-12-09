import Link from "next/link";
import { prisma } from "@/lib/db";
import { currentUser } from "@/lib/auth";
import { toggleTrack, saveTarget, saveNotifSettings } from "@/app/actions";
import { ProductCard } from "@/components/ProductCard";
import { DeleteAccountButton } from "@/components/DeleteAccountButton";
import { BackButton } from "@/components/BackButton";
import { fmtDate, fmtDateTime } from "@/lib/format";
import { convert, fmtEur, getFxRates } from "@/lib/fx";
import { EMAIL_LANGS } from "@/lib/email/i18n";

export const dynamic = "force-dynamic";

export default async function TrackingPage() {
  const user = await currentUser();

  if (!user) {
    return (
      <div>
        <div className="page-back">
          <BackButton fallback="/" label="Back" />
        </div>
        <h1 style={{ margin: "24px 0 8px" }}>Tracking</h1>
        <p className="notice">
          Save any product with one click and get notified by email or WhatsApp when its price drops, it becomes
          available online again, or it goes on sale. <Link href="/login">Sign in with your email</Link> — we’ll
          send you a one-time code; you don’t need to create or remember a password.
        </p>
      </div>
    );
  }

  const tracked = await prisma.tracking.findMany({
    where: { userId: user.id },
    include: { product: { include: { listings: true } } },
    orderBy: { createdAt: "desc" },
    take: 120,
  });

  const notifications = await prisma.notification.findMany({
    where: { userId: user.id },
    orderBy: { createdAt: "desc" },
    take: 60,
  });

  const whatsappReady = !!user.whatsappPhone && !!user.whatsappKey;
  const fx = await getFxRates();

  // "Lowest seen" must compare EUR-normalised values: snapshots store raw
  // local-currency prices, so the plain minimum across countries is meaningless
  // when a product is tracked in e.g. both Poland and France.
  const lows = tracked.length
    ? await prisma.snapshot.groupBy({
        by: ["erpNumber", "countryCode"],
        _min: { price: true },
        where: { erpNumber: { in: tracked.map((t) => t.erpNumber) }, price: { not: null } },
      })
    : [];
  const currencyByPair = new Map<string, string | null>();
  for (const t of tracked) {
    for (const l of t.product.listings) currencyByPair.set(`${l.erpNumber}:${l.countryCode}`, l.currency);
  }
  const lowByErp = new Map<string, number>();
  for (const g of lows) {
    if (g._min.price == null) continue;
    const cur = currencyByPair.get(`${g.erpNumber}:${g.countryCode}`) ?? "EUR";
    const eur = cur === "EUR" ? g._min.price : fx ? convert(g._min.price, cur, "EUR", fx) : null;
    if (eur == null) continue;
    const prev = lowByErp.get(g.erpNumber);
    if (prev == null || eur < prev) lowByErp.set(g.erpNumber, eur);
  }
  // "Best now" likewise: compare currentPriceEur (crawl-time normalised) with a
  // live-conversion fallback, never the raw local amounts.
  const bestByErp = new Map<string, { price: number; cc: string }>();
  for (const t of tracked) {
    const best = t.product.listings
      .filter((l) => l.currentPrice != null)
      .map((l) => ({
        l,
        eur:
          l.currentPriceEur ??
          (l.currency && fx ? convert(l.currentPrice!, l.currency, "EUR", fx) : l.currentPrice),
      }))
      .sort((a, b) => (a.eur ?? Infinity) - (b.eur ?? Infinity))[0];
    if (best?.eur != null) bestByErp.set(t.erpNumber, { price: best.eur, cc: best.l.countryCode });
  }
  const sentCount = notifications.filter((n) => n.emailed || n.whatsapp).length;

  return (
    <div>
      <div className="page-back">
        <BackButton fallback="/" label="Back" />
      </div>
      <h1 style={{ margin: "24px 0 4px" }}>My tracking</h1>
      <div className="statrow">
        <div className="stat">
          <span className="num">{tracked.length}</span>
          <span className="lbl">products tracked</span>
        </div>
        <div className="stat">
          <span className="num">{notifications.length}</span>
          <span className="lbl">notifications (latest 60)</span>
        </div>
        <div className="stat">
          <span className="num">{sentCount}</span>
          <span className="lbl">delivered</span>
        </div>
      </div>
      <p className="notice">
        You&apos;ll be notified whenever a tracked product{" "}
        <strong>drops in price</strong>, <strong>becomes available online again</strong>, or <strong>goes on
        sale</strong> in any country BudgetLife.eu covers. Optionally set a <strong>target price</strong> per product and
        you&apos;ll only hear about it when the price falls to that level. Track more products from any{" "}
        <Link href="/products">product page</Link>. You can change these settings or stop alerts at any time.
      </p>

      <h2 className="section">Tracked products ({tracked.length})</h2>
      {tracked.length === 0 ? (
        <div className="empty">
          Nothing tracked yet — open any <Link href="/products">product</Link> and hit &ldquo;Track this
          product&rdquo;.
        </div>
      ) : (
        <div className="grid track-grid">
          {tracked.map((t) => {
            const p = t.product;
            const l = p.listings.find((x) => x.currentPrice != null) ?? p.listings[0];
            return (
              <div key={t.id} style={{ position: "relative" }}>
                <ProductCard product={p} listing={l} />
                <form action={toggleTrack} style={{ position: "absolute", top: 8, right: 8 }}>
                  <input type="hidden" name="erp" value={t.erpNumber} />
                  <button className="button danger" type="submit" title="Stop tracking">
                    ✕
                  </button>
                </form>
                <div className="track-info">
                  Tracked since {fmtDate(t.createdAt)}
                  {bestByErp.get(t.erpNumber)
                    ? ` · best now ${fmtEur(bestByErp.get(t.erpNumber)!.price)} (${bestByErp.get(t.erpNumber)!.cc})`
                    : ""}
                  {lowByErp.get(t.erpNumber) != null ? ` · lowest seen ${fmtEur(lowByErp.get(t.erpNumber)!)}` : ""}
                  {t.maxPrice != null ? ` · target ≤ ${t.maxPrice}` : ""}
                </div>
                <form action={saveTarget} className="target-form">
                  <input type="hidden" name="erp" value={t.erpNumber} />
                  <input
                    name="maxPrice"
                    type="number"
                    step="0.01"
                    min="0"
                    defaultValue={t.maxPrice ?? ""}
                    placeholder="notify only if ≤ (any drop if empty)"
                  />
                  <button type="submit" className="button ghost">
                    Save
                  </button>
                </form>
              </div>
            );
          })}
        </div>
      )}

      <h2 className="section">Notifications</h2>
      {notifications.length === 0 ? (
        <div className="empty">No notifications yet — we’ll add one here when we spot a change in a product you follow.</div>
      ) : (
        <div className="table-scroll">
          <table className="prices">
          <thead>
            <tr>
              <th>When</th>
              <th>What</th>
              <th>Delivery</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {notifications.map((n) => (
              <tr key={n.id}>
                <td>{fmtDateTime(n.createdAt)}</td>
                <td>
                  {n.message}
                </td>
                <td className={`badge ${n.emailed || n.whatsapp ? "" : "out"}`}>
                  {n.emailed && n.whatsapp ? "sent" : n.emailed ? "emailed" : n.whatsapp ? "whatsapp" : "pending"}
                </td>
                <td>
                  {n.erpNumber ? (
                    <Link href={`/products/${n.erpNumber}`}>view ↗</Link>
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
          </table>
        </div>
      )}

      <h2 className="section">Notification settings</h2>
      <div className="card" style={{ maxWidth: 560 }}>
        <form action={saveNotifSettings} className="inline" style={{ display: "grid", gap: 12 }}>
          <label style={{ display: "flex", gap: 8, alignItems: "center" }}>
            <input type="checkbox" name="notifyEmail" defaultChecked={user.notifyEmail} />
            <span>Email me notifications ({user.email})</span>
          </label>

          <div>
            <strong>WhatsApp</strong> (optional; free via{" "}
            <a href="https://www.callmebot.com/blog/free-api-for-whatsapp-messages/" target="_blank" rel="noreferrer">
              CallMeBot
            </a>
            ) — to get alerts on WhatsApp, message their bot once to get your personal setup key, then paste it
            here. The key is used only to send your own notifications and is never shown to other users.
          </div>
          <label>
            <div style={{ color: "var(--muted)", fontSize: 13, marginBottom: 4 }}>
              Email language
            </div>
            <select name="language" defaultValue={user.language ?? "en"}>
              {EMAIL_LANGS.map((l) => (
                <option key={l} value={l}>{l.toUpperCase()}</option>
              ))}
            </select>
          </label>
          <label>
            <div style={{ color: "var(--muted)", fontSize: 13, marginBottom: 4 }}>
              WhatsApp number (with country code, e.g. +351912345678)
            </div>
            <input name="whatsappPhone" defaultValue={user.whatsappPhone ?? ""} placeholder="+351912345678" />
          </label>
          <label>
            <div style={{ color: "var(--muted)", fontSize: 13, marginBottom: 4 }}>
              WhatsApp notification setup key
            </div>
            <input
              name="whatsappKey"
              type="password"
              defaultValue=""
              placeholder={user.whatsappKey ? "••••• (saved — leave empty to keep)" : "paste your key"}
            />
          </label>
          <label style={{ display: "flex", gap: 8, alignItems: "center" }}>
            <input
              type="checkbox"
              name="notifyWhatsapp"
              defaultChecked={user.notifyWhatsapp}
              disabled={!whatsappReady}
            />
            <span>Send notifications to WhatsApp{whatsappReady ? "" : " (add number + key first)"}</span>
          </label>

          <div>
            <button type="submit">Save settings</button>
          </div>
          <div style={{ color: "var(--muted)", fontSize: 12.5 }}>
            The WhatsApp setup key is stored only to send your own notifications. You can turn WhatsApp off or
            clear the key at any time; email alerts keep working on their own.
          </div>
        </form>
      </div>

      <h2 className="section">Account</h2>
      <div className="card" style={{ maxWidth: 560 }}>
        <div style={{ marginBottom: 12 }}>
          Signed in as <strong>{user.email}</strong> — since {fmtDate(user.createdAt)}.
        </div>
        <DeleteAccountButton />
      </div>
    </div>
  );
}
