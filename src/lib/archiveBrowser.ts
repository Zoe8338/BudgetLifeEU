import type { Browser, HTTPRequest } from "puppeteer-core";
import { ARCHIVE_HOST_SUFFIXES } from "./archiveSanitize.ts";

// Headless-Chromium rendering for product-page captures. The Lidl product
// page's gallery, image lazy-loading and most of its markup are built by
// JavaScript — a plain HTML fetch cannot see them, so when a browser is
// available (ARCHIVE_BROWSER=1 + chromium installed) the capture renders the
// page and stores the resulting DOM instead.
//
// Safety: the browser only ever navigates to allowlisted Lidl storefront
// URLs, and request interception aborts every request to non-Lidl hosts
// (trackers, ads, analytics) before it leaves the process. The rendered DOM
// is sanitized and served exactly like the fetch-based capture — the browser
// is a capture tool, never a serving component.
//
// Everything here degrades gracefully: if puppeteer-core or chromium is
// missing, or launch/navigation fails, callers fall back to the SSR capture.

// hosts the capture browser may talk to (page + its own CDN)
const BROWSER_HOST_SUFFIXES = [...ARCHIVE_HOST_SUFFIXES, "sit-connect.com"];

const NAV_TIMEOUT_MS = 45_000;
const SCROLL_STEPS = 14;
const SCROLL_WAIT_MS = 180;
const SETTLE_WAIT_MS = 700;

type GlobalState = { __budgetlifeBrowser?: Promise<Browser | null>; __budgetlifeBrowserBusy?: Promise<unknown> };
const g = globalThis as unknown as GlobalState;

async function getBrowser(): Promise<Browser | null> {
  g.__budgetlifeBrowser ??= (async () => {
    try {
      const { default: puppeteer } = await import("puppeteer-core");
      return await puppeteer.launch({
        executablePath: process.env.CHROMIUM_PATH || undefined,
        headless: true,
        args: [
          "--no-sandbox",
          "--disable-setuid-sandbox",
          "--disable-dev-shm-usage",
          "--disable-gpu",
          "--disable-extensions",
          "--no-first-run",
          "--no-default-browser-check",
          "--mute-audio",
          "--disable-background-networking",
        ],
      });
    } catch {
      return null;
    }
  })();
  return g.__budgetlifeBrowser;
}

// Serialized in-process: one browser capture at a time (captures are already
// bounded per pass, and one chromium tab keeps memory predictable).
function withBrowserLock<T>(fn: () => Promise<T>): Promise<T> {
  const run = (g.__budgetlifeBrowserBusy ?? Promise.resolve()).then(fn, fn);
  g.__budgetlifeBrowserBusy = run.catch(() => null);
  return run;
}

export type RenderedCapture = {
  html: string;
  screenshot: Buffer | null;
  finalUrl: string;
  // main-frame HTTP status (null when unknown) — lets the caller recognize
  // dead pages (404/410) even though the browser happily renders the body
  status: number | null;
};

function hostAllowedForCapture(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/\.$/, "");
  return BROWSER_HOST_SUFFIXES.some((s) => h === s || h.endsWith(`.${s}`));
}

export function browserCaptureEnabled(): boolean {
  return process.env.ARCHIVE_BROWSER === "1";
}

// Renders the page in headless chromium and returns the serialized DOM plus a
// fallback screenshot. Returns null when no browser is available or anything
// goes wrong — callers then use the plain SSR fetch instead.
export function captureRenderedPage(url: string): Promise<RenderedCapture | null> {
  if (!browserCaptureEnabled()) return Promise.resolve(null);
  return withBrowserLock(() => renderOnce(url));
}

async function renderOnce(rawUrl: string): Promise<RenderedCapture | null> {
  const browser = await getBrowser();
  if (!browser) return null;
  const page = await browser.newPage();
  try {
    await page.setViewport({ width: 1280, height: 1800, deviceScaleFactor: 1 });
    await page.setUserAgent(
      "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36",
    );
    await page.setRequestInterception(true);
    page.on("request", (req: HTTPRequest) => {
      try {
        const u = new URL(req.url());
        if (u.protocol === "https:" && hostAllowedForCapture(u.hostname)) void req.continue();
        else void req.abort();
      } catch {
        void req.abort();
      }
    });
    const response = await page.goto(rawUrl, { waitUntil: "networkidle2", timeout: NAV_TIMEOUT_MS });

    const finalUrl = page.url();
    const host = (() => {
      try {
        return new URL(finalUrl).hostname;
      } catch {
        return "";
      }
    })();
    if (!host || !hostAllowedForCapture(host)) return null;

    // walk the page so lazy-loaded galleries/images are actually requested
    for (let i = 1; i <= SCROLL_STEPS; i++) {
      await page.evaluate((y) => window.scrollTo(0, y), i * 1200).catch(() => {});
      await new Promise((r) => setTimeout(r, SCROLL_WAIT_MS));
    }
    await page.evaluate(() => window.scrollTo(0, 0)).catch(() => {});
    await new Promise((r) => setTimeout(r, SETTLE_WAIT_MS));

    const html = await page.content();
    if (!html || html.length < 1000) return null;

    let screenshot: Buffer | null = null;
    try {
      screenshot = (await page.screenshot({ type: "jpeg", quality: 70 })) as Buffer;
    } catch {
      // screenshot is a fallback aid, never worth failing the capture
    }
    return { html, screenshot, finalUrl, status: response?.status() ?? null };
  } catch {
    return null;
  } finally {
    await page.close().catch(() => {});
  }
}
