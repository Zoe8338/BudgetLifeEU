"use client";

import { useState } from "react";

// ParkPrice-style description box: clamped to a few lines with a fade,
// expanding to the full text. When a translation is shown, the original Lidl
// wording stays reachable through an explicit "Show original" toggle — the
// original is never hidden or overwritten.
export function DescriptionBox({
  primary,
  original,
  labels,
}: {
  primary?: string | null;
  original?: string | null;
  labels: { showOriginal: string; showTranslation: string; readMore: string; readLess: string };}) {
  const [open, setOpen] = useState(false);
  const [showOriginal, setShowOriginal] = useState(false);
  const translated = primary || original;
  if (!translated) return null;
  const canToggle = Boolean(original && primary && original !== primary);
  const text = canToggle && showOriginal ? original! : translated;
  return (
    <div className="descbox">
      <p className={open ? "descbox-text open" : "descbox-text"}>{text}</p>
      <div className="descbox-actions">
        {canToggle ? (
          <button type="button" className="descbox-toggle" onClick={() => setShowOriginal(!showOriginal)} aria-pressed={showOriginal}>
            {showOriginal ? labels.showTranslation : labels.showOriginal}
          </button>
        ) : null}
        <button type="button" className="descbox-more" onClick={() => setOpen(!open)} aria-expanded={open}>
          {open ? labels.readLess : labels.readMore}
        </button>
      </div>
    </div>
  );
}
