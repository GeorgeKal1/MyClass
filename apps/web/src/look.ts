import { useSyncExternalStore } from "react";

/**
 * The app's look: "balance" (black and grey surfaces, white primary buttons, pill buttons, rounder cards)
 * or "classic" (the original lavender look). Kept on this device; Settings > Appearance switches it.
 * The whole Balance look lives in look-balance.css under `html.look-balance`, so "classic" is the app
 * exactly as it was.
 */
export type Look = "balance" | "classic";

const KEY = "myclass.look";
const listeners = new Set<() => void>();

function read(): Look {
  try {
    return localStorage.getItem(KEY) === "classic" ? "classic" : "balance";
  } catch {
    return "balance";
  }
}

let current: Look = read();

/** The browser bar colour for the page background of the current look and theme. */
export function themeColor(isDark: boolean): string {
  if (current === "balance") return isDark ? "#000000" : "#f3f2f8";
  return isDark ? "#111216" : "#f6f6f8";
}

/** Puts the look's class on <html> and matches the browser bar to it. Runs before the first render too. */
export function applyLook(): void {
  const root = document.documentElement;
  root.classList.toggle("look-balance", current === "balance");
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", themeColor(root.classList.contains("dark")));
}

export function setLook(look: Look): void {
  if (look === current) return;
  current = look;
  try {
    localStorage.setItem(KEY, look);
  } catch {
    /* storage unavailable */
  }
  // No colour transitions while every surface changes at once
  const root = document.documentElement;
  root.classList.add("theme-switching");
  applyLook();
  // A timer, not animation frames: those never run in a background tab, and the class would stay
  setTimeout(() => root.classList.remove("theme-switching"), 60);
  for (const fn of listeners) fn();
}

export function useLook(): Look {
  return useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    () => current,
  );
}
