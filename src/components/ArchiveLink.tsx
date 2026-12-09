"use client";

import { useEffect, useRef, useState } from "react";
import { countryFlag, fmtArchiveStamp } from "@/lib/format";

// "Archived version" trigger + in-page modal viewer for preserved Lidl product
// pages. Reuses the shared .modal-overlay/.modal-card styling (same pattern as
// the tracking dialog). The archived page itself is loaded from
// /api/archives/<id>/page, which serves the sanitized snapshot with a
// sandboxing CSP; the iframe adds sandbox="" on top, so the archived document
// has no access to BudgetLife.eu's origin. With interactive mode (ARCHIVE_INTERACTIVE=1)
// the sandbox is relaxed to allow-scripts — galleries work like the live page,
// but the opaque-origin sandbox still blocks cookies, forms and popups.
export type ArchiveSnapshot = {
  id: string;
  label: string;
  cc: string;
  countryLabel: string;
  capturedAt: string;
};

export function ArchiveLink({
  productTitle,
  snapshots,
  latestLabel,
  interactive = false,
}: {
  productTitle: string;
  snapshots: ArchiveSnapshot[];
  latestLabel: string;
  interactive?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState(snapshots[0]?.id ?? "");
  const closeRef = useRef<HTMLButtonElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const current = snapshots.find((s) => s.id === selected) ?? snapshots[0];

  useEffect(() => {
    if (!open) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = prevOverflow;
      document.removeEventListener("keydown", onKey);
      triggerRef.current?.focus();
    };
  }, [open]);

  if (!current) return null;

  return (
    <>
      <button
        ref={triggerRef}
        className="button ghost archive-link"
        type="button"
        title={`Archived version — captured ${latestLabel}`}
        onClick={() => {
          setSelected(snapshots[0]?.id ?? "");
          setOpen(true);
        }}
      >
        Archived version
      </button>
      {open ? (
        <div className="modal-overlay" role="presentation" onClick={() => setOpen(false)}>
          <div
            className="modal-card archive-modal"
            role="dialog"
            aria-modal="true"
            aria-label={`Archived copy of the Lidl page for ${productTitle}`}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="modal-head">
              <strong>Archived Lidl product page</strong>
              <button ref={closeRef} className="modal-close" type="button" aria-label="Close" onClick={() => setOpen(false)}>
                ×
              </button>
            </div>
            <div className="archive-modal-meta">
              <span className="archive-modal-title" title={productTitle}>
                {productTitle}
              </span>
              <span className="archive-modal-facts">
                {countryFlag(current.cc)} {current.countryLabel} · Archived:{" "}
                <select
                  className="archive-modal-select"
                  aria-label="Archived snapshot date"
                  value={current.id}
                  onChange={(e) => setSelected(e.target.value)}
                >
                  {snapshots.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.label}
                    </option>
                  ))}
                </select>
              </span>
              <span className="archive-modal-facts meta">Captured {fmtArchiveStamp(current.capturedAt)}</span>
            </div>
            <div className="archive-banner">
              {interactive
                ? "Archived copy — not the live Lidl website. Runs offline in an isolated sandbox: no purchases, no sign-in, no cookies."
                : "Archived copy — not the live Lidl website. Scripts removed, links disabled."}
            </div>
            <iframe
              key={current.id}
              className="archive-frame"
              src={`/api/archives/${current.id}/page`}
              title={`Archived copy (${current.label})`}
              sandbox={interactive ? "allow-scripts" : ""}
              referrerPolicy="no-referrer"
            />
            <p className="archive-modal-foot">
              Stored by BudgetLife.eu so the product information stays available even if Lidl removes the original page.
            </p>
          </div>
        </div>
      ) : null}
    </>
  );
}
