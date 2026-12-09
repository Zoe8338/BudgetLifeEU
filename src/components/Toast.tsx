"use client";

import { useEffect, useState } from "react";

export type ToastItem = { id: string; ok: boolean; title: string; detail?: string | null };

const TOAST_MS = 10_000;
const MAX_VISIBLE = 4;

// Toast-style notifications; each one disappears by itself after 10 seconds
// (or immediately via the × button). A thin progress bar mirrors the countdown.
// Duplicate ids are dropped (one event = one notification) and at most
// MAX_VISIBLE toasts are shown at once.
export function ToastStack({ items }: { items: ToastItem[] }) {
  const [visible, setVisible] = useState<ToastItem[]>(() => dedupe(items));

  useEffect(() => {
    const next = dedupe(items);
    setVisible(next);
    const timers = next.map((t) =>
      setTimeout(() => setVisible((v) => v.filter((x) => x.id !== t.id)), TOAST_MS),
    );
    return () => timers.forEach(clearTimeout);
    // items is a fresh array on every server render; resetting on it is intended
  }, [items]);

  if (!visible.length) return null;
  return (
    <div className="toast-stack" role="status" aria-live="polite">
      {visible.map((t) => (
        <div key={t.id} className={t.ok ? "toast" : "toast err"}>
          <span className="toast-icon" aria-hidden="true">{t.ok ? "✓" : "✕"}</span>
          <div className="toast-body">
            <strong>{t.title}</strong>
            {t.detail ? <span>{t.detail}</span> : null}
          </div>
          <button type="button" className="toast-close" aria-label="Dismiss" onClick={() => setVisible((v) => v.filter((x) => x.id !== t.id))}>
            ×
          </button>
          <div className="toast-progress" style={{ animationDuration: `${TOAST_MS}ms` }} aria-hidden="true" />
        </div>
      ))}
    </div>
  );
}

function dedupe(items: ToastItem[]): ToastItem[] {
  const seen = new Set<string>();
  const out: ToastItem[] = [];
  for (const t of items) {
    if (seen.has(t.id)) continue;
    seen.add(t.id);
    out.push(t);
  }
  return out.slice(0, MAX_VISIBLE);
}
