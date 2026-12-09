// Shared design tokens for all outgoing BudgetLife.eu emails.
//
// Email HTML cannot use the site's CSS custom properties, so the website
// palette is mirrored here as plain constants. Everything is email-client
// safe: hex colours only, web-safe font stacks, no gradients.

export const COLORS = {
  // BudgetLife.eu brand (mirrors --accent in globals.css)
  primary: "#0b57d0",
  primaryDark: "#0842a0",
  onPrimary: "#ffffff",
  // Semantic
  success: "#1a7f37",
  successBg: "#e7f5ec",
  successBorder: "#bfe3cc",
  warning: "#b45309",
  warningBg: "#fdf3e0",
  warningBorder: "#f3ddb5",
  error: "#b3261e",
  errorBg: "#fdecea",
  errorBorder: "#f5c6c2",
  // Neutrals
  text: "#1f2937",
  textMuted: "#5b6675",
  textFaint: "#8a94a6",
  border: "#e3e8ee",
  // Surfaces
  pageBg: "#eef1f5",
  cardBg: "#ffffff",
  subtleBg: "#f5f7fa",
} as const;

// Web-safe stacks only: no web fonts in email.
export const FONT_BODY = "Arial, Helvetica, sans-serif";
export const FONT_MONO = "'Courier New', Courier, monospace";

export const LAYOUT = {
  maxWidth: 600,
  padCard: 32,
  radius: 12,
} as const;
