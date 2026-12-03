import React from "react";
import { RefreshCw, TriangleAlert } from "lucide-react";
import type { Lang } from "@myclass/shared";
import { Logo } from "./Logo";

/* ================================================================== */
/* Loading placeholders and failed sections                            */
/* ================================================================== */

export function Skeleton({ className = "", style }: { className?: string; style?: React.CSSProperties }) {
  return <span aria-hidden className={`skeleton block ${className}`} style={style} />;
}

/** A section whose data did not arrive: says so and offers to try again. */
export function SectionError({ lang, onRetry, detail }: { lang: Lang; onRetry: () => void; detail?: string }) {
  return (
    <div role="alert" className="p-4 rounded-2xl border border-[var(--border)] bg-[var(--surface)] flex flex-wrap items-center gap-3">
      <TriangleAlert className="w-4 h-4 text-[var(--warn)] shrink-0" aria-hidden />
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium">{lang === "el" ? "Δεν φορτώθηκε" : "Didn't load"}</p>
        {detail && <p className="text-xs text-[var(--muted)] mt-0.5 line-clamp-2">{detail}</p>}
      </div>
      <button
        type="button"
        onClick={onRetry}
        className="inline-flex items-center gap-1.5 min-h-10 px-3.5 rounded-xl text-sm font-medium border border-[var(--border-strong)] hover:bg-[var(--surface-2)] cursor-pointer"
      >
        <RefreshCw className="w-4 h-4" aria-hidden />
        {lang === "el" ? "Δοκιμή ξανά" : "Try again"}
      </button>
    </div>
  );
}

/* ================================================================== */
/* Course identity: one colour per course                              */
/* ================================================================== */

const COURSE_HUES = [258, 205, 160, 32, 330, 12, 186, 92];

/** The same course always gets the same colour (Home announcements, Courses list). */
export function courseHue(code: string): number {
  let h = 0;
  for (let i = 0; i < code.length; i++) h = (h * 31 + code.charCodeAt(i)) >>> 0;
  return COURSE_HUES[h % COURSE_HUES.length];
}

export function courseColor(code: string): string {
  return `hsl(${courseHue(code)} var(--course-s) var(--course-l))`;
}

/* ================================================================== */
/* Icon button with a tooltip (mouse only)                             */
/* ================================================================== */

/** Shared tooltip timing: only the first tooltip waits; while one was shown recently, the next opens at once. */
const TOOLTIP_DELAY_MS = 500;
const TOOLTIP_WARM_MS = 600;
let tooltipWarmUntil = 0;

/** A tooltip shown on mouse hover (never on touch), with the shared timing. */
/** "bottom-start": below, lined up with the left edge (a button at the edge of the window). */
type TooltipSide = "top" | "bottom" | "bottom-start" | "left" | "right";

function useTooltip(label: string, side: TooltipSide) {
  const [tip, setTip] = React.useState<"hidden" | "delayed" | "instant">("hidden");
  const timer = React.useRef<number | null>(null);
  const clear = () => {
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = null;
  };
  React.useEffect(() => clear, []);

  const show = (e: React.PointerEvent) => {
    if (e.pointerType !== "mouse") return;
    clear();
    if (Date.now() < tooltipWarmUntil) setTip("instant");
    else timer.current = window.setTimeout(() => setTip("delayed"), TOOLTIP_DELAY_MS);
  };
  const hide = () => {
    clear();
    setTip((cur) => {
      if (cur !== "hidden") tooltipWarmUntil = Date.now() + TOOLTIP_WARM_MS;
      return "hidden";
    });
  };

  const tooltip = tip !== "hidden" && (
    <span
      role="tooltip"
      className={`tooltip ${
        side === "left"
          ? "right-full mr-1.5 top-1/2 -translate-y-1/2"
          : side === "right"
            ? "left-full ml-2 top-1/2 -translate-y-1/2"
            : side === "bottom-start"
              ? "left-0 top-full mt-2"
              : `left-1/2 -translate-x-1/2 ${side === "top" ? "bottom-full mb-2" : "top-full mt-2"}`
      }`}
      style={tip === "instant" ? { animation: "none" } : undefined}
    >
      {label}
    </span>
  );

  return { show, hide, tooltip };
}

export function IconButton({
  label,
  onClick,
  href,
  children,
  disabled,
  active,
  tone = "default",
  pressed,
  expanded,
  tooltipSide = "bottom",
}: {
  label: string;
  onClick?: () => void;
  /** A link instead of a button (file downloads). */
  href?: string;
  children: React.ReactNode;
  disabled?: boolean;
  active?: boolean;
  /** "danger": turns red on hover (leaving a course). */
  tone?: "default" | "danger";
  /** A toggle (pin): says whether it is on. */
  pressed?: boolean;
  /** Opens a menu: whether it is open. */
  expanded?: boolean;
  /** "left": beside the icon, for rows inside clipped cards. "right": the folded sidebar. */
  tooltipSide?: "top" | "bottom" | "left" | "right";
}) {
  const { show, hide, tooltip } = useTooltip(label, tooltipSide);

  // 40 x 40: a comfortable touch target everywhere
  const className = `relative inline-flex items-center justify-center w-10 h-10 shrink-0 rounded-lg transition-colors cursor-pointer disabled:opacity-60 disabled:cursor-default ${
    active
      ? "text-[var(--accent)] bg-[var(--accent-soft)]"
      : tone === "danger"
        ? "text-[var(--muted)] hover:text-[var(--danger)] hover:bg-[var(--danger-soft)]"
        : "text-[var(--muted)] hover:text-[var(--text)] hover:bg-[var(--surface-2)]"
  }`;
  if (href) {
    return (
      <a href={href} aria-label={label} onClick={hide} onPointerEnter={show} onPointerLeave={hide} className={className}>
        {children}
        {tooltip}
      </a>
    );
  }
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={pressed}
      aria-expanded={expanded}
      aria-haspopup={expanded !== undefined ? "menu" : undefined}
      onClick={() => {
        hide();
        onClick?.();
      }}
      onPointerEnter={show}
      onPointerLeave={hide}
      disabled={disabled}
      className={className}
    >
      {children}
      {tooltip}
    </button>
  );
}

/**
 * The app's logo that is also the sidebar's fold button: on hover (or keyboard focus) the logo
 * gives way to the fold icon, and a click folds or unfolds the sidebar.
 */
export function LogoToggle({
  label,
  icon,
  onClick,
  tooltipSide = "bottom",
}: {
  label: string;
  icon: React.ReactNode;
  onClick: () => void;
  tooltipSide?: TooltipSide;
}) {
  const { show, hide, tooltip } = useTooltip(label, tooltipSide);
  return (
    <button
      type="button"
      aria-label={label}
      onClick={() => {
        hide();
        onClick();
      }}
      onPointerEnter={show}
      onPointerLeave={hide}
      className="logo-toggle group relative shrink-0 inline-flex items-center justify-center w-[30px] h-[30px] rounded-xl cursor-pointer"
    >
      <Logo size={30} className="logo-toggle-logo" />
      <span aria-hidden className="logo-toggle-icon absolute inset-0 inline-flex items-center justify-center rounded-xl text-[var(--text)] bg-[var(--surface-2)]">
        {icon}
      </span>
      {tooltip}
    </button>
  );
}
