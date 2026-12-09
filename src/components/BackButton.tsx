"use client";

import { useRouter } from "next/navigation";

export function BackButton({ fallback = "/", label = "Back" }: { fallback?: string; label?: string }) {
  const router = useRouter();
  return (
    <button
      type="button"
      className="button ghost back-btn"
      onClick={() => {
        let sameOrigin = false;
        try {
          sameOrigin = !!document.referrer && new URL(document.referrer).origin === window.location.origin;
        } catch {}
        if (sameOrigin && window.history.length > 1) window.history.back();
        else router.push(fallback);
      }}
    >
      &larr; {label}
    </button>
  );
}
