/// <reference types="vite/client" />
import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Lock, Maximize, Minus, Plus, RefreshCw } from "lucide-react";
import type { Lang } from "@myclass/shared";
import type { PDFDocumentProxy, PDFPageProxy, RenderTask } from "pdfjs-dist/legacy/build/pdf.mjs";
import workerUrl from "pdfjs-dist/legacy/build/pdf.worker.min.mjs?url";

/* ================================================================== */
/* PDFs drawn by the app itself (pdf.js), so every PDF shows the same  */
/* way on every browser: phones without a PDF viewer, iPhones that only */
/* show a framed PDF's first page, files eClass sends with a wrong type. */
/* ================================================================== */

type PdfJs = typeof import("pdfjs-dist/legacy/build/pdf.mjs");

let pdfjsLoading: Promise<PdfJs> | null = null;
/** pdf.js is large: it is loaded the first time a PDF opens. */
export function loadPdfJs(): Promise<PdfJs> {
  pdfjsLoading ??= import("pdfjs-dist/legacy/build/pdf.mjs").then((lib) => {
    lib.GlobalWorkerOptions.workerSrc = workerUrl;
    return lib;
  });
  pdfjsLoading.catch(() => (pdfjsLoading = null));
  return pdfjsLoading;
}

const asset = (dir: string) => new URL(`/pdfjs/${dir}/`, window.location.href).href;

/** Opens a PDF's bytes; `password` for a locked one. */
export async function openPdf(data: ArrayBuffer, password?: string): Promise<PDFDocumentProxy> {
  const lib = await loadPdfJs();
  return lib.getDocument({
    // A copy: the worker takes the buffer it is given
    data: new Uint8Array(data.slice(0)),
    password,
    cMapUrl: asset("cmaps"),
    cMapPacked: true,
    standardFontDataUrl: asset("standard_fonts"),
    wasmUrl: asset("wasm"),
    iccUrl: asset("iccs"),
    // The app's Content Security Policy allows no eval
    isEvalSupported: false,
  }).promise;
}

/** The text of every page (the assistant reads PDFs from the device this way). */
export async function pdfText(data: ArrayBuffer, maxChars: number): Promise<string> {
  const doc = await openPdf(data);
  try {
    let out = "";
    for (let i = 1; i <= doc.numPages && out.length < maxChars; i++) {
      const page = await doc.getPage(i);
      const content = await page.getTextContent();
      let line = "";
      for (const item of content.items) {
        if (!("str" in item)) continue;
        line += item.str;
        if (item.hasEOL) {
          out += `${line}\n`;
          line = "";
        }
      }
      out += `${line}\n\n`;
      page.cleanup();
    }
    return out.trim();
  } finally {
    void doc.destroy();
  }
}

const MIN_ZOOM = 0.5;
const MAX_ZOOM = 4;
const GAP = 12;
/** Canvases bigger than this are drawn at a lower resolution (phones run out of memory). */
const MAX_CANVAS_PIXELS = 12_000_000;

type Size = { w: number; h: number };

export function PdfView({
  lang,
  data,
  name,
  onFail,
}: {
  lang: Lang;
  data: ArrayBuffer;
  name: string;
  /** pdf.js could not read the file: the caller offers Open and Download instead. */
  onFail: (message: string) => void;
}) {
  const el = lang === "el";
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null);
  const [sizes, setSizes] = useState<Size[]>([]);
  const [needsPassword, setNeedsPassword] = useState<"ask" | "wrong" | null>(null);
  const [password, setPassword] = useState("");
  const [zoom, setZoom] = useState(1);
  const [width, setWidth] = useState(0);
  const [pageNow, setPageNow] = useState(1);
  const scrollRef = useRef<HTMLDivElement>(null);
  const pagesRef = useRef<HTMLDivElement>(null);
  const onFailRef = useRef(onFail);
  onFailRef.current = onFail;

  /* ---- Opening ---- */
  const open = (pw?: string) => {
    let cancelled = false;
    let opened: PDFDocumentProxy | null = null;
    openPdf(data, pw)
      .then(async (d) => {
        if (cancelled) return void d.destroy();
        opened = d;
        const first = (await d.getPage(1)).getViewport({ scale: 1 });
        if (cancelled) return;
        const guess = { w: first.width, h: first.height };
        setNeedsPassword(null);
        setSizes(Array.from({ length: d.numPages }, () => guess));
        setDoc(d);
        // Every page's own size, in the background (papers mix portrait and landscape pages)
        for (let i = 2; i <= d.numPages && !cancelled; i++) {
          const v = (await d.getPage(i)).getViewport({ scale: 1 });
          if (cancelled) return;
          if (Math.abs(v.width - guess.w) > 0.5 || Math.abs(v.height - guess.h) > 0.5) {
            setSizes((prev) => prev.map((s, k) => (k === i - 1 ? { w: v.width, h: v.height } : s)));
          }
        }
      })
      .catch((err: Error & { name?: string; code?: number }) => {
        if (cancelled) return;
        if (err?.name === "PasswordException") {
          setNeedsPassword(err.code === 2 ? "wrong" : "ask");
          return;
        }
        onFailRef.current(
          err?.name === "InvalidPDFException"
            ? el
              ? "Το αρχείο δεν είναι έγκυρο PDF ή είναι κατεστραμμένο."
              : "The file is not a valid PDF, or it is damaged."
            : el
              ? "Το PDF δεν άνοιξε."
              : "The PDF did not open.",
        );
      });
    return () => {
      cancelled = true;
      void opened?.destroy();
    };
  };

  useEffect(() => open(), [data]); // eslint-disable-line react-hooks/exhaustive-deps

  /* ---- Width, zoom and the page in view ---- */
  useLayoutEffect(() => {
    const box = scrollRef.current;
    if (!box) return;
    const measure = () => setWidth(box.clientWidth);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(box);
    return () => ro.disconnect();
  }, [Boolean(doc)]); // eslint-disable-line react-hooks/exhaustive-deps

  const pad = width < 640 ? 8 : 24;
  /** Zoom 1 fits the widest page to the window (but never draws a page larger than 1.6× its size). */
  const widest = sizes.reduce((m, s) => Math.max(m, s.w), 1);
  const fit = width ? Math.min((width - pad * 2) / widest, 1.6) : 1;
  const scale = fit * zoom;

  // Zooming keeps the same place of the document in view
  const lastScale = useRef(scale);
  useLayoutEffect(() => {
    const box = scrollRef.current;
    const was = lastScale.current;
    lastScale.current = scale;
    if (!box || !was || was === scale) return;
    const k = scale / was;
    box.scrollTop = (box.scrollTop + box.clientHeight / 2) * k - box.clientHeight / 2;
    box.scrollLeft = (box.scrollLeft + box.clientWidth / 2) * k - box.clientWidth / 2;
  }, [scale]);

  const onScroll = () => {
    const box = scrollRef.current;
    const pages = pagesRef.current;
    if (!box || !pages) return;
    const mid = box.scrollTop + box.clientHeight * 0.4;
    let n = 1;
    for (const child of Array.from(pages.children) as HTMLElement[]) {
      if (child.offsetTop <= mid) n = Number(child.dataset.page) || n;
      else break;
    }
    setPageNow(n);
  };

  const zoomTo = (z: number) => setZoom(Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Math.round(z * 100) / 100)));

  // Ctrl + wheel (and a trackpad pinch) zooms the document, not the app
  useEffect(() => {
    const box = scrollRef.current;
    if (!box) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey) return;
      e.preventDefault();
      setZoom((z) => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z * Math.exp(-e.deltaY / 300))));
    };
    box.addEventListener("wheel", onWheel, { passive: false });
    return () => box.removeEventListener("wheel", onWheel);
  }, [Boolean(doc)]); // eslint-disable-line react-hooks/exhaustive-deps

  // Two fingers zoom: the pages follow the pinch, and are drawn anew at the new size when it ends
  const pinch = useRef<{ d0: number; z0: number; k: number } | null>(null);
  const touchDistance = (t: React.TouchList) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
  const onTouchStart = (e: React.TouchEvent) => {
    if (e.touches.length === 2) pinch.current = { d0: touchDistance(e.touches), z0: zoom, k: 1 };
  };
  const onTouchMove = (e: React.TouchEvent) => {
    const p = pinch.current;
    if (!p || e.touches.length !== 2) return;
    const z = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, (p.z0 * touchDistance(e.touches)) / p.d0));
    p.k = z / p.z0;
    if (pagesRef.current) pagesRef.current.style.transform = `scale(${p.k})`;
  };
  const onTouchEnd = (e: React.TouchEvent) => {
    const p = pinch.current;
    if (!p || e.touches.length > 1) return;
    pinch.current = null;
    if (pagesRef.current) pagesRef.current.style.transform = "";
    zoomTo(p.z0 * p.k);
  };

  if (needsPassword) {
    return (
      <div className="h-full flex items-center justify-center p-6">
        <form
          className="w-full max-w-xs space-y-3 text-center"
          onSubmit={(e) => {
            e.preventDefault();
            if (password) open(password);
          }}
        >
          <Lock className="w-7 h-7 mx-auto text-[var(--muted)]" aria-hidden />
          <p className="text-sm text-[var(--muted)]">
            {needsPassword === "wrong"
              ? el
                ? "Λάθος κωδικός. Δοκίμασε ξανά."
                : "Wrong password. Try again."
              : el
                ? "Αυτό το PDF κλειδώνει με κωδικό (τον δίνει ο διδάσκων)."
                : "This PDF is locked with a password (the teacher gives it)."}
          </p>
          <input
            type="password"
            autoFocus
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            aria-label={el ? "Κωδικός PDF" : "PDF password"}
            className={`w-full h-10 px-3 rounded-xl text-sm border bg-[var(--surface)] outline-none focus:border-[var(--accent)] ${
              needsPassword === "wrong" ? "border-[var(--danger)]" : "border-[var(--border)]"
            }`}
          />
          <button
            type="submit"
            disabled={!password}
            className="w-full h-10 rounded-xl text-sm font-medium bg-[var(--accent)] text-[var(--on-accent)] hover:bg-[var(--accent-hover)] disabled:opacity-50 cursor-pointer"
          >
            {el ? "Άνοιγμα" : "Open"}
          </button>
        </form>
      </div>
    );
  }

  if (!doc) {
    return (
      <div className="h-full flex items-center justify-center gap-2 text-sm text-[var(--muted)]">
        <RefreshCw className="w-4 h-4 animate-spin" />
        {el ? "Άνοιγμα αρχείου…" : "Opening the file…"}
      </div>
    );
  }

  return (
    <div className="relative h-full">
      <div
        ref={scrollRef}
        onScroll={onScroll}
        onTouchStart={onTouchStart}
        onTouchMove={onTouchMove}
        onTouchEnd={onTouchEnd}
        onTouchCancel={onTouchEnd}
        onDoubleClick={(e) => {
          if ((e.target as HTMLElement).closest(".textLayer span")) return;
          zoomTo(zoom > 1.05 ? 1 : 2);
        }}
        // Its own scrolling and zooming: a swipe in here neither switches the tab nor closes the window
        data-no-swipe="true"
        role="document"
        aria-label={name}
        className="pdf-view scroll-inside h-full overflow-auto bg-[var(--surface-2)]"
        style={{ touchAction: "pan-x pan-y" }}
      >
        <div
          ref={pagesRef}
          className="mx-auto flex flex-col items-center origin-top"
          style={{ padding: `${pad}px ${pad}px 5rem`, gap: GAP, width: "max-content", minWidth: "100%" }}
        >
          {sizes.map((s, i) => (
            <PdfPage key={i} doc={doc} n={i + 1} size={s} scale={scale} label={el ? `Σελίδα ${i + 1}` : `Page ${i + 1}`} />
          ))}
        </div>
      </div>

      {/* Page and zoom, over the bottom of the document */}
      <div className="pointer-events-none absolute inset-x-0 bottom-[calc(0.75rem+env(safe-area-inset-bottom))] flex justify-center">
        <div className="pointer-events-auto flex items-center gap-0.5 h-10 px-1 rounded-full border border-[var(--border)] bg-[var(--surface)]/95 backdrop-blur-md shadow-lg shadow-black/10 text-sm">
          <span className="num px-2.5 text-[var(--muted)]" aria-live="polite">
            {pageNow} / {doc.numPages}
          </span>
          <span aria-hidden className="h-5 w-px bg-[var(--border)]" />
          <ZoomButton label={el ? "Σμίκρυνση" : "Zoom out"} disabled={zoom <= MIN_ZOOM} onClick={() => zoomTo(zoom / 1.25)}>
            <Minus className="w-4 h-4" />
          </ZoomButton>
          <button
            type="button"
            onClick={() => zoomTo(1)}
            title={el ? "Προσαρμογή στο πλάτος" : "Fit to width"}
            aria-label={el ? "Προσαρμογή στο πλάτος" : "Fit to width"}
            className="num min-w-14 h-8 px-2 rounded-full inline-flex items-center justify-center gap-1 hover:bg-[var(--surface-2)] cursor-pointer"
          >
            {Math.abs(zoom - 1) < 0.01 ? <Maximize className="w-3.5 h-3.5 text-[var(--muted)]" /> : `${Math.round(zoom * 100)}%`}
          </button>
          <ZoomButton label={el ? "Μεγέθυνση" : "Zoom in"} disabled={zoom >= MAX_ZOOM} onClick={() => zoomTo(zoom * 1.25)}>
            <Plus className="w-4 h-4" />
          </ZoomButton>
        </div>
      </div>
    </div>
  );
}

function ZoomButton({ label, disabled, onClick, children }: { label: string; disabled?: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
      className="w-8 h-8 rounded-full inline-flex items-center justify-center text-[var(--muted)] hover:text-[var(--text)] hover:bg-[var(--surface-2)] disabled:opacity-40 cursor-pointer disabled:cursor-default"
    >
      {children}
    </button>
  );
}

/** One page: drawn while it is near the window, its text selectable over the drawing. */
function PdfPage({ doc, n, size, scale, label }: { doc: PDFDocumentProxy; n: number; size: Size; scale: number; label: string }) {
  const boxRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const textRef = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(false);
  const [drawn, setDrawn] = useState(false);

  useEffect(() => {
    const box = boxRef.current;
    if (!box) return;
    const io = new IntersectionObserver(([e]) => setNear(e.isIntersecting), { root: box.closest(".pdf-view"), rootMargin: "150% 0px" });
    io.observe(box);
    return () => io.disconnect();
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    const text = textRef.current;
    if (!canvas || !text) return;
    if (!near) {
      // Far away: the drawing is let go (a long PDF would use up a phone's memory)
      canvas.width = 0;
      canvas.height = 0;
      text.replaceChildren();
      setDrawn(false);
      return;
    }
    let cancelled = false;
    let task: RenderTask | null = null;
    let textLayer: { cancel: () => void } | null = null;
    const timer = window.setTimeout(async () => {
      let page: PDFPageProxy;
      try {
        page = await doc.getPage(n);
      } catch {
        return;
      }
      if (cancelled) return;
      const viewport = page.getViewport({ scale });
      const dpr = window.devicePixelRatio || 1;
      const k = Math.min(dpr, Math.sqrt(MAX_CANVAS_PIXELS / Math.max(1, viewport.width * viewport.height)));
      const drawAt = page.getViewport({ scale: scale * k });
      // Drawn off-screen first, so the old drawing stays until the new one is ready
      const fresh = document.createElement("canvas");
      fresh.width = Math.floor(drawAt.width);
      fresh.height = Math.floor(drawAt.height);
      task = page.render({ canvas: fresh, canvasContext: fresh.getContext("2d")!, viewport: drawAt });
      try {
        await task.promise;
      } catch {
        return;
      }
      if (cancelled) return;
      canvas.width = fresh.width;
      canvas.height = fresh.height;
      canvas.getContext("2d")!.drawImage(fresh, 0, 0);
      fresh.width = 0;
      setDrawn(true);

      const lib = await loadPdfJs();
      if (cancelled) return;
      const layer = new lib.TextLayer({ textContentSource: page.streamTextContent(), container: text, viewport });
      textLayer = layer;
      text.replaceChildren();
      try {
        await layer.render();
      } catch {
        /* cancelled, or a page with no text */
      }
    }, 30);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      task?.cancel();
      textLayer?.cancel();
    };
  }, [doc, n, scale, near]);

  const w = Math.floor(size.w * scale);
  const h = Math.floor(size.h * scale);
  return (
    <div
      ref={boxRef}
      data-page={n}
      aria-label={label}
      role="group"
      className="relative shrink-0 bg-white shadow-sm shadow-black/15 rounded-[2px] overflow-hidden"
      style={{ width: w, height: h, ["--total-scale-factor" as string]: String(scale), ["--scale-factor" as string]: String(scale) }}
    >
      <canvas ref={canvasRef} aria-hidden className="absolute inset-0 w-full h-full" />
      {!drawn && near && (
        <span className="absolute inset-0 flex items-center justify-center">
          <RefreshCw className="w-4 h-4 animate-spin text-neutral-400" aria-hidden />
        </span>
      )}
      <div ref={textRef} className="textLayer" />
    </div>
  );
}
