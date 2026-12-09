"use client";

import { useEffect, useState } from "react";

export function setStoredTheme(theme: "light" | "dark") {
  document.documentElement.dataset.theme = theme;
  try {
    localStorage.setItem("budgetlife_theme", theme);
  } catch {
    // storage unavailable (private mode etc.) — theme still applies for this visit
  }
}

export function ThemeToggle() {
  const [theme, setTheme] = useState<"light" | "dark">("light");

  useEffect(() => {
    const current = document.documentElement.dataset.theme === "dark" ? "dark" : "light";
    setTheme(current);
  }, []);

  const toggle = () => {
    const next = theme === "dark" ? "light" : "dark";
    setTheme(next);
    setStoredTheme(next);
  };

  return (
    <button type="button" className="button ghost theme-toggle" onClick={toggle} title="Toggle light/dark theme">
      {theme === "dark" ? "☀ Light" : "🌙 Dark"}
    </button>
  );
}
