"use client";

import { useEffect, useRef, useState } from "react";
import type { PDFDocumentProxy } from "pdfjs-dist";

// Client-side PDF renderer used by /view/pdf (leaflets, manuals, media
// files). Mobile browsers and installed-PWA webviews have no inline PDF
// viewer, so the document is rendered onto a canvas with pdf.js — one page
// at a time. Everything loads lazily: the pdf.js bundle is only fetched when
// this component mounts, so the rest of the app never pays for it.
//
// Desktop (>= 769px): "reading" default — a balanced scale between Fit Page
// (whole page visible, often too small to read) and Fit Width (wide, lots of
// scrolling). The reading scale is min(width-fit, READING_FACTOR × height-fit):
// it always respects the available width and renders a page roughly 135% of
// the viewer height, so ~75% of the leaflet page is immediately visible and
// readable with a short scroll for the rest. Fit Page, Fit Width and manual
// zoom (50%–300% of the fit-page scale) remain available in the toolbar.
//
// The viewing area's height is plain CSS (72vh on the scroll container) — no
// JS height measurement. The previous measured-height chain (window.innerHeight
// − top − 8 with a Math.max(300, …) floor) proved layout-timing dependent in
// real desktop conditions and collapsed to its floor, leaving a ~250px box.
//
// Mobile (<= 768px): the original fit-width experience from commit 3dd8752 is
// preserved — scale = (availableWidth / pageWidth) * zoom with zoom 100%–300%,
// the scroll area grows with the page (min-height 70vh, natural page
// scrolling), the canvas clamps to the container width, and the toolbar shows
// only prev/next + zoom buttons exactly as before. No desktop height
// measurements or fixed-height viewer apply on mobile.
const MAX_DPR = 2;
const ZOOM_STEP = 0.25;
const DESKTOP_MQ = "(min-width: 769px)";
// Desktop custom-zoom range, relative to the fit-page scale.
const ZOOM_MIN = 0.5;
const ZOOM_MAX = 3;
// Desktop "reading" mode: the height-fit ratio is multiplied by this factor
// (capped by the width-fit), so the rendered page is ~135% of the viewer
// height — about 75% of the page visible on open, per the "70–80% immediately
// visible" intent. Dynamic: derived from the actual page and viewer sizes.
const READING_FACTOR = 1.35;
// Restored mobile zoom range (multiplier over fit-width), from 3dd8752.
const MOBILE_ZOOM_MIN = 1;
const MOBILE_ZOOM_MAX = 3;

type FitMode = "reading" | "page" | "width" | "custom";

const clamp = (z: number, min: number, max: number) =>
  Math.min(max, Math.max(min, Number(z.toFixed(2))));

export function PdfViewer({ src, title }: { src: string; title: string }) {
  const wrapRef = useRef<HTMLDivElement | null>(null); // .pdfjs-wrap
  const scrollRef = useRef<HTMLDivElement | null>(null); // .pdfjs-scroll
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const docRef = useRef<PDFDocumentProxy | null>(null);
  const renderTaskRef = useRef<{ cancel: () => void } | null>(null);
  const renderSeq = useRef(0);
  // Intrinsic (scale: 1) dimensions of the page currently rendered, so the
  // toolbar can seed "custom" zoom from the fit-page scale without re-querying.
  const baseRef = useRef<{ width: number; height: number } | null>(null);
  const lastScaleRef = useRef(0);
  // Mirrors isDesktop for callbacks registered before it can change.
  const desktopRef = useRef(true);
  const [isDesktop, setIsDesktop] = useState(true);
  const [numPages, setNumPages] = useState(0);
  const [page, setPage] = useState(1);
  const [mode, setMode] = useState<FitMode>("page");
  // Desktop custom zoom: multiplier over the fit-page scale.
  // Mobile zoom: multiplier over fit-width (restored 3dd8752 behaviour).
  const [zoom, setZoom] = useState(1);
  // Content-box size of the scrolling viewer area (padding excluded). On
  // mobile only the width is tracked — the old fit-width behaviour needs no
  // height measurement, and tracking height would re-render as the page grows.
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");

  // Desktop / mobile split at 768px, kept in sync with the CSS breakpoint.
  useEffect(() => {
    const mq = window.matchMedia(DESKTOP_MQ);
    const apply = () => setIsDesktop(mq.matches);
    apply();
    mq.addEventListener("change", apply);
    return () => mq.removeEventListener("change", apply);
  }, []);
  useEffect(() => {
    desktopRef.current = isDesktop;
  }, [isDesktop]);

  useEffect(() => {
    let cancelled = false;
    setStatus("loading");
    setNumPages(0);
    setPage(1);
    setMode("reading");
    setZoom(1);
    baseRef.current = null;
    (async () => {
      try {
        const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
        pdfjs.GlobalWorkerOptions.workerSrc = "/api/pdf-worker";
        const doc = await pdfjs.getDocument({ url: src }).promise;
        if (cancelled) {
          void doc.destroy();
          return;
        }
        docRef.current = doc;
        setNumPages(doc.numPages);
        setStatus("ready");
      } catch {
        if (!cancelled) setStatus("error");
      }
    })();
    return () => {
      cancelled = true;
      docRef.current?.destroy().catch(() => null);
      docRef.current = null;
    };
  }, [src]);

  // Track the viewing area: both width and height on desktop (fit-page needs
  // both), width only on mobile — exactly like the original implementation.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver((entries) => {
      const r = entries[0]?.contentRect;
      if (!r) return;
      const w = Math.floor(r.width);
      const h = Math.floor(r.height);
      setSize((prev) => {
        if (!desktopRef.current) return prev.w === w ? prev : { w, h: 0 };
        return prev.w === w && prev.h === h ? prev : { w, h };
      });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    const doc = docRef.current;
    const canvas = canvasRef.current;
    if (status !== "ready" || !doc || !canvas || !size.w) return;
    if (isDesktop && !size.h) return;
    const seq = ++renderSeq.current;
    let disposed = false;
    (async () => {
      try {
        const pdfPage = await doc.getPage(page);
        if (disposed || seq !== renderSeq.current) return;
        const base = pdfPage.getViewport({ scale: 1 });
        baseRef.current = { width: base.width, height: base.height };
        const dpr = Math.min(window.devicePixelRatio || 1, MAX_DPR);
        const fitPage = size.h ? Math.min(size.w / base.width, size.h / base.height) : size.w / base.width;
        let scale: number;
        if (!isDesktop) {
          // Restored mobile behaviour (3dd8752): fit width, zoom multiplier.
          scale = (size.w / base.width) * zoom;
        } else if (mode === "reading") {
          // Balanced default: never smaller than fit-page would be via the
          // width term, capped by the width-fit, enlarged to ~135% of the
          // height-fit so most of the page is readable without deep scrolling.
          scale = size.h
            ? Math.min(size.w / base.width, READING_FACTOR * (size.h / base.height))
            : size.w / base.width;
        } else if (mode === "width") {
          scale = size.w / base.width;
        } else if (mode === "custom") {
          scale = fitPage * zoom;
        } else {
          scale = fitPage;
        }
        const safeScale = Math.max(0.05, scale);
        lastScaleRef.current = safeScale;
        const viewport = pdfPage.getViewport({ scale: safeScale });
        canvas.width = Math.floor(viewport.width * dpr);
        canvas.height = Math.floor(viewport.height * dpr);
        if (isDesktop) {
          // Explicit CSS size: the bitmap is dpr-scaled, the layout size is
          // the CSS-pixel viewport size — no max-width clamping, so
          // larger-than-area renders overflow into the scroll container.
          canvas.style.width = `${Math.floor(viewport.width)}px`;
          canvas.style.height = `${Math.floor(viewport.height)}px`;
        } else {
          // Mobile: clear inline sizes so the restored CSS applies
          // (max-width: 100%, height: auto — the pre-redesign behaviour).
          canvas.style.width = "";
          canvas.style.height = "";
        }
        const ctx = canvas.getContext("2d");
        if (!ctx) return;
        // Cancel any render still in flight before starting a new one.
        renderTaskRef.current?.cancel();
        const task = pdfPage.render({
          canvasContext: ctx,
          viewport,
          transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined,
        });
        renderTaskRef.current = task;
        await task.promise;
      } catch (err) {
        // Cancelled renders (fast page flips / resizes / mode switches) are
        // expected noise; anything else would have set the error state at
        // document load, so stays silent here.
        const name = (err as { name?: string } | null)?.name;
        if (name !== "RenderingCancelledException" && !disposed) throw err;
      }
    })();
    return () => {
      disposed = true;
      renderTaskRef.current?.cancel();
    };
  }, [status, page, mode, zoom, size, isDesktop]);

  // Desktop: entering custom zoom from a fit mode keeps the current visual
  // size continuous (seeded from the last rendered scale vs fit-page).
  const fitPageRatio = () => {
    const base = baseRef.current;
    return base && size.w && size.h
      ? Math.min(size.w / base.width, size.h / base.height)
      : null;
  };
  const desktopStep = (dir: 1 | -1) => {
    const fitPage = fitPageRatio();
    let current: number;
    if (mode === "custom") current = zoom;
    else if (fitPage) current = (lastScaleRef.current || fitPage) / fitPage;
    else current = 1;
    setMode("custom");
    setZoom(clamp(current + dir * ZOOM_STEP, ZOOM_MIN, ZOOM_MAX));
  };
  const zoomOut = () => {
    if (!isDesktop) {
      setZoom((z) => clamp(z - ZOOM_STEP, MOBILE_ZOOM_MIN, MOBILE_ZOOM_MAX));
      return;
    }
    desktopStep(-1);
  };
  const zoomIn = () => {
    if (!isDesktop) {
      setZoom((z) => clamp(z + ZOOM_STEP, MOBILE_ZOOM_MIN, MOBILE_ZOOM_MAX));
      return;
    }
    desktopStep(1);
  };

  const atMinZoom = isDesktop
    ? mode === "custom" && zoom <= ZOOM_MIN
    : zoom <= MOBILE_ZOOM_MIN;
  const atMaxZoom = isDesktop
    ? mode === "custom" && zoom >= ZOOM_MAX
    : zoom >= MOBILE_ZOOM_MAX;
  const zoomLabel = !isDesktop
    ? `${Math.round(zoom * 100)}%`
    : mode === "custom"
      ? `${Math.round(zoom * 100)}%`
      : mode === "reading"
        ? "Reading"
        : mode === "page"
          ? "Fit page"
          : "Fit width";

  return (
    <div className="pdfjs-wrap" ref={wrapRef}>
      <div className="pdfjs-nav">
        <button
          className="button ghost"
          type="button"
          disabled={status !== "ready" || page <= 1}
          onClick={() => setPage((p) => Math.max(1, p - 1))}
        >
          ‹ Prev
        </button>
        <span className="pdfjs-pages">
          {status === "loading"
            ? "Loading PDF…"
            : status === "error"
              ? title || "PDF"
              : `Page ${page} of ${numPages}`}
        </span>
        <button
          className="button ghost"
          type="button"
          disabled={status !== "ready" || page >= numPages}
          onClick={() => setPage((p) => Math.min(numPages, p + 1))}
        >
          Next ›
        </button>
        <div className="pdfjs-modes" role="group" aria-label="Viewing mode">
          <button
            type="button"
            className={`pdfjs-mode ${mode === "reading" ? "active" : ""}`}
            aria-pressed={mode === "reading"}
            disabled={status !== "ready"}
            onClick={() => setMode("reading")}
          >
            Reading
          </button>
          <button
            type="button"
            className={`pdfjs-mode ${mode === "page" ? "active" : ""}`}
            aria-pressed={mode === "page"}
            disabled={status !== "ready"}
            onClick={() => setMode("page")}
          >
            Fit page
          </button>
          <button
            type="button"
            className={`pdfjs-mode ${mode === "width" ? "active" : ""}`}
            aria-pressed={mode === "width"}
            disabled={status !== "ready"}
            onClick={() => setMode("width")}
          >
            Fit width
          </button>
        </div>
        <span className="pdfjs-zoom">
          <button
            className="button ghost"
            type="button"
            aria-label="Zoom out"
            disabled={status !== "ready" || atMinZoom}
            onClick={zoomOut}
          >
            −
          </button>
          <span className="pdfjs-zoom-label" aria-live="polite">
            {status === "ready" ? zoomLabel : ""}
          </span>
          <button
            className="button ghost"
            type="button"
            aria-label="Zoom in"
            disabled={status !== "ready" || atMaxZoom}
            onClick={zoomIn}
          >
            +
          </button>
        </span>
      </div>
      <div ref={scrollRef} className="pdfjs-scroll">
        {status === "ready" ? (
          <canvas ref={canvasRef} className="pdfjs-canvas" aria-label={title || "PDF document"} />
        ) : null}
        {status === "loading" ? <div className="empty">Loading PDF…</div> : null}
        {status === "error" ? (
          <div className="empty">
            The PDF could not be displayed.{" "}
            <a href={src} target="_blank" rel="noreferrer">
              Open it directly ↗
            </a>
          </div>
        ) : null}
      </div>
    </div>
  );
}
