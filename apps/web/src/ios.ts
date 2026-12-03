/* iPhone and iPad: which browser this is, and one thing Safari leaves behind after typing. */

export function isIos(nav: Pick<Navigator, "userAgent" | "platform" | "maxTouchPoints"> = navigator): boolean {
  return /iPad|iPhone|iPod/.test(nav.userAgent || "") || isIpadAsMac(nav);
}

/** iPadOS Safari says it is a Mac; no Mac has a touch screen. */
function isIpadAsMac(nav: Pick<Navigator, "platform" | "maxTouchPoints">): boolean {
  return nav.platform === "MacIntel" && nav.maxTouchPoints > 1;
}

export type IosBrowser =
  | { kind: "safari"; version: number; pad: boolean }
  | { kind: "chrome" }
  /** Firefox, Edge, Opera, DuckDuckGo */
  | { kind: "other" }
  /** A page opened inside another app, which has no "Add to Home Screen". */
  | { kind: "in-app" };

/**
 * The browser in use, for the "Add to Home Screen" steps. Since iOS 26 the user agent's iOS number
 * stands still, so the Safari version comes from "Version/27.0".
 */
export function iosBrowser(nav: Pick<Navigator, "userAgent" | "platform" | "maxTouchPoints"> = navigator): IosBrowser {
  const ua = nav.userAgent || "";
  if (/FBAN|FBAV|FB_IAB|Instagram|Snapchat|TikTok|musical_ly|Bytedance|LinkedInApp|Pinterest|Twitter|\bLine\//i.test(ua)) return { kind: "in-app" };
  if (/CriOS\//.test(ua)) return { kind: "chrome" };
  if (/FxiOS\/|EdgiOS\/|OPiOS\/|OPT\/|OPX\/|DuckDuckGo\/|Ddg\/|GSA\//.test(ua)) return { kind: "other" };
  // Another app's web view leaves out the "Safari/" that every browser sends
  if (!/Safari\//.test(ua)) return { kind: "in-app" };
  return { kind: "safari", version: Number(/Version\/(\d+)/.exec(ua)?.[1] ?? 0), pad: /iPad/.test(ua) || isIpadAsMac(nav) };
}

const TYPES_TEXT = "input:not([type=checkbox]):not([type=radio]):not([type=file]), textarea, select, [contenteditable=plaintext-only]";

/**
 * iOS scrolls the page to keep the focused field above the keyboard and, when the keyboard closes,
 * can leave it past its end or with the fixed bars out of place (WebKit 297779, 292603). Scrolling to
 * where the page is, kept inside its real length, makes Safari lay it out again.
 */
export function settlePageAfterKeyboard(): void {
  if (typeof window === "undefined" || !window.CSS?.supports?.("-webkit-touch-callout", "none")) return;
  document.addEventListener("focusout", () => {
    window.setTimeout(() => {
      // Moved on to another field: the keyboard is still open
      if (document.activeElement?.matches(TYPES_TEXT)) return;
      const end = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
      window.scrollTo(0, Math.min(window.scrollY, end));
    }, 150);
  });
}
