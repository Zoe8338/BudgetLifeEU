"use client";

import { useRef } from "react";
import { setLanguage } from "@/app/actions";

// Website language selector — independent from the Lidl country selector.
// Renders as a compact form; the choice is submitted on change when JS is
// available and via the arrow button otherwise. The current path is preserved
// (validated server-side) so changing language never loses the page state.
export function LanguagePicker({
  current,
  options,
  label,
}: {
  current: string;
  options: { code: string; label: string }[];
  label: string;
}) {
  const formRef = useRef<HTMLFormElement>(null);
  return (
    <form ref={formRef} action={setLanguage} className="lang-picker" aria-label={label}>
      <select
        name="lang"
        defaultValue={current}
        aria-label={label}
        onChange={() => formRef.current?.requestSubmit()}
      >
        {options.map((o) => (
          <option key={o.code} value={o.code}>
            {o.label}
          </option>
        ))}
      </select>
      <noscript>
        <button type="submit" className="lang-go" aria-label={label}>
          →
        </button>
      </noscript>
    </form>
  );
}
