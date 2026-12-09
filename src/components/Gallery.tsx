"use client";

import { useState } from "react";

export function Gallery({ images, title }: { images: string[]; title: string }) {
  const [active, setActive] = useState(0);
  if (!images.length) {
    return (
      <div className="pd-gallery">
        <div className="pd-gallery-main pd-gallery-empty" role="img" aria-label={title}>
          <svg viewBox="0 0 24 24" width="56" height="56" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
            <rect x="3" y="4" width="18" height="16" rx="2" />
            <circle cx="9" cy="10" r="1.6" />
            <path d="M4 17l5-4 4 3 3-2 4 3" />
          </svg>
        </div>
      </div>
    );
  }
  const main = images[active] ?? images[0];
  return (
    <div className="pd-gallery">
      <img className="pd-gallery-main" src={main} alt={title} />
      {images.length > 1 ? (
        <div className="pd-thumbs">
          {images.map((src, i) => (
            <button
              key={src}
              type="button"
              onClick={() => setActive(i)}
              className={i === active ? "active" : ""}
              aria-label={`Show image ${i + 1} of ${images.length}`}
              aria-pressed={i === active}
            >
              <img src={src} alt="" loading="lazy" />
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
