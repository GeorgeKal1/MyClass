import React, { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import type { Lang } from "@myclass/shared";

/**
 * Touch press-and-hold. Fires once after `ms` if the finger stays put (a scroll or swipe cancels
 * it), and swallows the click that follows so the row doesn't also open. Mouse is left alone.
 */
export function useLongPress(onLongPress: () => void, ms = 450) {
  const timer = useRef<number | null>(null);
  const origin = useRef<{ x: number; y: number } | null>(null);
  const fired = useRef(false);
  const touch = useRef(false);
  const clear = () => {
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = null;
    origin.current = null;
  };
  useEffect(() => clear, []);
  return {
    onPointerDown: (e: React.PointerEvent) => {
      touch.current = e.pointerType !== "mouse";
      fired.current = false;
      if (!touch.current) return;
      origin.current = { x: e.clientX, y: e.clientY };
      timer.current = window.setTimeout(() => {
        fired.current = true;
        timer.current = null;
        navigator.vibrate?.(10);
        onLongPress();
      }, ms);
    },
    onPointerMove: (e: React.PointerEvent) => {
      const o = origin.current;
      if (o && Math.hypot(e.clientX - o.x, e.clientY - o.y) > 10) clear();
    },
    onPointerUp: clear,
    onPointerCancel: clear,
    onPointerLeave: clear,
    // Android opens its own menu on a long touch; the app's menu replaces it
    onContextMenu: (e: React.MouseEvent) => {
      if (touch.current) e.preventDefault();
    },
    onClickCapture: (e: React.MouseEvent) => {
      if (fired.current) {
        e.preventDefault();
        e.stopPropagation();
        fired.current = false;
      }
    },
  };
}

export interface SheetAction {
  label: string;
  icon: React.ReactNode;
  onSelect: () => void;
  danger?: boolean;
}

/** The menu a long press opens on a phone: a sheet from the bottom with the row's actions. */
export function ActionSheet({
  lang,
  title,
  subtitle,
  actions,
  onClose,
}: {
  lang: Lang;
  title: string;
  subtitle?: React.ReactNode;
  actions: SheetAction[];
  onClose: () => void;
}) {
  const firstRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    firstRef.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  const item =
    "w-full flex items-center gap-3 px-4 min-h-12 py-2 rounded-xl text-[0.9375rem] text-left cursor-pointer hover:bg-[var(--surface-2)] active:bg-[var(--surface-2)]";
  return createPortal(
    <div
      className="overlay-in fixed inset-0 z-[70] flex items-end bg-black/55"
      onTouchStart={(e) => e.stopPropagation()}
      onTouchMove={(e) => e.stopPropagation()}
      onTouchEnd={(e) => e.stopPropagation()}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="action-sheet-title"
        className="sheet-up w-full rounded-t-2xl border-t border-[var(--border)] bg-[var(--surface)] px-2 pt-2 pb-[calc(0.5rem+env(safe-area-inset-bottom))]"
      >
        <div aria-hidden className="mx-auto mb-2 h-1 w-10 rounded-full bg-[var(--border)]" />
        <div className="px-4 pb-3 mb-1 border-b border-[var(--border)]">
          <h2 id="action-sheet-title" className="text-base leading-snug line-clamp-2 break-words">
            {title}
          </h2>
          {subtitle && <p className="text-xs text-[var(--muted)] mt-0.5 truncate">{subtitle}</p>}
        </div>
        {actions.map((a, i) => (
          <button
            key={a.label}
            ref={i === 0 ? firstRef : undefined}
            type="button"
            onClick={() => {
              onClose();
              a.onSelect();
            }}
            className={`${item} ${a.danger ? "text-[var(--danger)]" : ""}`}
          >
            <span className={a.danger ? "" : "text-[var(--muted)]"}>{a.icon}</span>
            {a.label}
          </button>
        ))}
        <button type="button" onClick={onClose} className={`${item} justify-center mt-1 font-medium text-[var(--muted)]`}>
          {lang === "el" ? "Άκυρο" : "Cancel"}
        </button>
      </div>
    </div>,
    document.body,
  );
}
