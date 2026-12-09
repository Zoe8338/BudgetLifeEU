"use client";

import { useEffect } from "react";
import "./globals.css";

// Last-resort boundary: rendered when the root layout itself fails, so it
// must draw its own <html>/<body> and cannot rely on the site chrome.
export default function GlobalError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    console.error(error);
  }, [error]);

  return (
    <html lang="en" data-theme="light">
      <body>
        <main
          style={{
            minHeight: "80vh",
            display: "grid",
            placeItems: "center",
            padding: 24,
            fontFamily: "system-ui, -apple-system, sans-serif",
          }}
        >
          <div style={{ maxWidth: 520, textAlign: "center" }}>
            <div style={{ fontSize: 48, fontWeight: 800, color: "var(--accent)", lineHeight: 1 }}>!</div>
            <h1 style={{ fontSize: 24, margin: "14px 0 10px" }}>Something went wrong on our side</h1>
            <p style={{ color: "var(--muted)", lineHeight: 1.65, marginBottom: 22 }}>
              BudgetLife.eu hit an unexpected error while loading. A reload usually fixes it.
            </p>
            <button
              type="button"
              onClick={reset}
              style={{
                background: "var(--accent)",
                color: "#fff",
                border: "none",
                borderRadius: 999,
                padding: "10px 22px",
                fontSize: 14,
                fontWeight: 600,
                cursor: "pointer",
              }}
            >
              Reload BudgetLife.eu
            </button>
            {error.digest ? (
              <div style={{ color: "var(--muted)", fontSize: 12, marginTop: 18 }}>Reference: {error.digest}</div>
            ) : null}
          </div>
        </main>
      </body>
    </html>
  );
}
