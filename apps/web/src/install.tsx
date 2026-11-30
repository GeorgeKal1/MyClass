import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Check, Copy, Ellipsis, EllipsisVertical, Share, SquarePlus, X } from "lucide-react";
import type { Lang } from "@myclass/shared";
import { iosBrowser, isIos, type IosBrowser } from "./ios";

/** Browsers offer "Install" through this event (Chrome, Edge, Android); kept so it can be used later. */
export interface InstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

let deferredInstall: InstallPromptEvent | null = null;
const listeners = new Set<() => void>();
if (typeof window !== "undefined") {
  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    deferredInstall = e as InstallPromptEvent;
    listeners.forEach((fn) => fn());
  });
  window.addEventListener("appinstalled", () => {
    deferredInstall = null;
    listeners.forEach((fn) => fn());
  });
}

export function isInstalledApp(): boolean {
  return (
    window.matchMedia("(display-mode: standalone)").matches ||
    (navigator as unknown as { standalone?: boolean }).standalone === true
  );
}

/** True while the browser can show its own install dialog; re-renders when that changes. */
export function useCanInstall(): boolean {
  const [can, setCan] = useState(() => Boolean(deferredInstall));
  useEffect(() => {
    const update = () => setCan(Boolean(deferredInstall));
    listeners.add(update);
    update();
    return () => void listeners.delete(update);
  }, []);
  return can;
}

/** Opens the browser's install dialog. Resolves true when the student accepted. */
export async function promptInstall(): Promise<boolean> {
  const ev = deferredInstall;
  if (!ev) return false;
  deferredInstall = null;
  listeners.forEach((fn) => fn());
  await ev.prompt();
  const choice = await ev.userChoice.catch(() => ({ outcome: "dismissed" as const }));
  return choice.outcome === "accepted";
}

const SNOOZE_KEY = "myclass.installPrompt.snoozedUntil";
const SNOOZE_MS = 7 * 24 * 60 * 60 * 1000;

function snoozed(): boolean {
  try {
    return Number(localStorage.getItem(SNOOZE_KEY) ?? 0) > Date.now();
  } catch {
    return false;
  }
}

function snooze() {
  try {
    localStorage.setItem(SNOOZE_KEY, String(Date.now() + SNOOZE_MS));
  } catch {
    /* private mode: it just shows again next visit */
  }
}

type Platform = "ios" | "android" | "other";

function platform(): Platform {
  if (isIos()) return "ios";
  if (/Android/.test(navigator.userAgent || "")) return "android";
  return "other";
}

/* ------------------------------------------------------------------ */
/* iPhone and iPad: no page can install itself there (Safari has no     */
/* beforeinstallprompt, and a share sheet opened by the page has no     */
/* "Add to Home Screen"), so the student gets the exact steps for the   */
/* browser they are in.                                                 */
/* ------------------------------------------------------------------ */

/** A button of the phone, named the way the phone names it. */
function PhoneButton({ icon: Icon, children }: { icon?: typeof Share; children: React.ReactNode }) {
  return (
    <span className="font-semibold text-[var(--text)]">
      {Icon && <Icon className="inline w-4 h-4 -mt-0.5 mr-1" aria-hidden />}
      {children}
    </span>
  );
}

interface Step {
  text: React.ReactNode;
  /** When the phone does not show what the step says. */
  note?: React.ReactNode;
}

/** Wording from Apple's iPhone User Guide, Greek and English, for iOS 26 and 27. */
function iosSteps(b: IosBrowser, el: boolean): Step[] {
  const share = <PhoneButton icon={Share}>{el ? "Κοινή χρήση" : "Share"}</PhoneButton>;
  const add: Step = {
    text: (
      <>
        {el ? "Διάλεξε " : "Choose "}
        <PhoneButton icon={SquarePlus}>{el ? "Προσθήκη στην οθόνη Αφετηρίας" : "Add to Home Screen"}</PhoneButton>.
      </>
    ),
    note: el
      ? "Δεν τη βλέπεις; Άνοιξε τις υπόλοιπες επιλογές ή κύλησε τη λίστα ως κάτω. Αν λείπει κι από εκεί, πάτα «Επεξεργασία ενεργειών» στο τέλος της και πρόσθεσέ την."
      : "Not there? Tap View More or scroll the list to the end. If it is still missing, tap Edit Actions at the end and add it.",
  };
  const confirm: Step = { text: <>{el ? "Πάτα " : "Tap "}<PhoneButton>{el ? "Προσθήκη" : "Add"}</PhoneButton>.</> };

  if (b.kind === "safari") {
    const confirmAsApp: Step = {
      text: (
        <>
          {el ? "Άφησε ανοιχτό το " : "Leave "}
          <PhoneButton>{el ? "Άνοιγμα ως εφαρμογής Ιστού" : "Open as Web App"}</PhoneButton>
          {el ? " και πάτα " : " on and tap "}
          <PhoneButton>{el ? "Προσθήκη" : "Add"}</PhoneButton>.
        </>
      ),
    };
    if (b.pad) {
      return [
        { text: <>{el ? "Πάτα " : "Tap "}{share}{el ? " πάνω δεξιά." : " at the top right."}</> },
        add,
        b.version >= 26 ? confirmAsApp : confirm,
      ];
    }
    if (b.version < 26) {
      return [{ text: <>{el ? "Πάτα " : "Tap "}{share}{el ? " στη γραμμή του Safari." : " in Safari's toolbar."}</> }, add, confirm];
    }
    // iOS 26 put Share in the "More" button; iOS 27 moved it to the page menu
    const menu =
      b.version >= 27
        ? {
            text: (
              <>
                {el ? "Πάτα το " : "Tap the "}
                <PhoneButton>{el ? "Μενού σελίδας" : "Page Menu"}</PhoneButton>
                {el ? ", το κουμπί αριστερά στη γραμμή διεύθυνσης." : ", the button at the left of the address bar."}
              </>
            ),
          }
        : {
            text: (
              <>
                {el ? "Πάτα " : "Tap "}
                <PhoneButton icon={Ellipsis}>{el ? "Περισσότερα" : "More"}</PhoneButton>
                {el ? ", δίπλα στη γραμμή διεύθυνσης." : ", next to the address bar."}
              </>
            ),
          };
    return [
      {
        ...menu,
        note: (
          <>
            {el ? "Αν το κουμπί " : "If you already see "}
            <Share className="inline w-3.5 h-3.5 -mt-0.5" aria-label={el ? "Κοινή χρήση" : "Share"} />
            {el ? " φαίνεται ήδη στην οθόνη, πάτα το και πήγαινε στο βήμα 3." : " on screen, tap it and go to step 3."}
          </>
        ),
      },
      { text: <>{el ? "Διάλεξε " : "Choose "}{share}.</> },
      add,
      confirmAsApp,
    ];
  }

  if (b.kind === "chrome") {
    return [{ text: <>{el ? "Πάτα " : "Tap "}{share}{el ? " στη γραμμή διεύθυνσης." : " in the address bar."}</> }, add, confirm];
  }

  if (b.kind === "other") {
    return [
      {
        text: <>{el ? "Άνοιξε το μενού του browser και πάτα " : "Open the browser's menu and tap "}{share}.</>,
        note: el ? "Αν δεν το έχει, άνοιξε το myClass στο Safari." : "If it has none, open myClass in Safari.",
      },
      add,
      confirm,
    ];
  }

  // Inside another app (Instagram, Messenger...): its browser cannot add to the Home Screen
  return [
    { text: el ? "Αντίγραψε τον σύνδεσμο από κάτω." : "Copy the link below." },
    { text: el ? "Άνοιξε το Safari και επικόλλησέ τον στη γραμμή διεύθυνσης." : "Open Safari and paste it in the address bar." },
    {
      text: (
        <>
          {el ? "Από εκεί πάτα πάλι " : "From there, tap "}
          <PhoneButton>{el ? "Δες τα βήματα" : "Show me how"}</PhoneButton>
          {el ? "." : " again."}
        </>
      ),
    },
  ];
}

/** The steps for adding myClass to the Home Screen of an iPhone or iPad. */
export function IosInstallSheet({ lang, onClose, onDone }: { lang: Lang; onClose: () => void; onDone?: () => void }) {
  const el = lang === "el";
  const browser = iosBrowser();
  const closeRef = useRef<HTMLButtonElement>(null);
  const [copied, setCopied] = useState(false);
  const link = `${window.location.origin}/`;

  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    closeRef.current?.focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      opener?.focus?.({ preventScroll: true });
    };
  }, [onClose]);

  const inApp = browser.kind === "in-app";
  return createPortal(
    <div
      className="overlay-in fixed inset-0 z-[90] flex items-end sm:items-center justify-center bg-black/55"
      // React passes portal events up to the page: a swipe in here must not also switch the page behind
      onTouchStart={(e) => e.stopPropagation()}
      onTouchMove={(e) => e.stopPropagation()}
      onTouchEnd={(e) => e.stopPropagation()}
      onClick={(e) => {
        e.stopPropagation();
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="ios-install-title"
        className="sheet-up scroll-inside relative w-full sm:max-w-md max-h-[88svh] overflow-y-auto rounded-t-2xl sm:rounded-2xl border-t sm:border border-[var(--border)] bg-[var(--surface)] px-5 pt-5 pb-[calc(1.25rem+env(safe-area-inset-bottom))] sm:pb-5 text-[var(--text)]"
      >
        <div className="flex items-start gap-3">
          <img src="/icon-192.png" alt="" className="w-11 h-11 rounded-xl shrink-0" />
          <div className="min-w-0 flex-1 pr-8">
            <h2 id="ios-install-title" className="text-base leading-snug">
              {el ? "Το myClass στην οθόνη Αφετηρίας" : "myClass on your Home Screen"}
            </h2>
            <p className="text-xs text-[var(--muted)] mt-1">
              {inApp
                ? el
                  ? "Η σελίδα άνοιξε μέσα σε άλλη εφαρμογή (π.χ. Instagram, Messenger), που δεν μπορεί να την προσθέσει. Χρειάζεται το Safari."
                  : "This page opened inside another app (like Instagram or Messenger), which cannot add it. It takes Safari."
                : el
                  ? "Το iPhone δεν αφήνει τις σελίδες να εγκατασταθούν μόνες τους. Το κάνεις εσύ, μία φορά:"
                  : "iPhone does not let pages install themselves. You do it once:"}
            </p>
          </div>
        </div>

        <ol className="mt-4 space-y-3.5">
          {iosSteps(browser, el).map((s, i) => (
            <li key={i} className="flex gap-3">
              <span
                aria-hidden
                className="shrink-0 w-6 h-6 rounded-full bg-[var(--accent-soft)] text-[var(--accent-text)] text-xs font-semibold tabular-nums flex items-center justify-center"
              >
                {i + 1}
              </span>
              <div className="min-w-0 text-sm">
                {s.text}
                {s.note && <p className="text-xs text-[var(--muted)] mt-1">{s.note}</p>}
              </div>
            </li>
          ))}
        </ol>

        {browser.kind !== "safari" && (
          <div className="mt-4 flex items-center gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface-2)] pl-3 pr-1.5 py-1.5">
            <span className="min-w-0 flex-1 truncate text-xs select-all">{link}</span>
            <button
              type="button"
              onClick={() => {
                // Refused (some in-app browsers): the link can still be held and copied by hand
                navigator.clipboard?.writeText(link).then(
                  () => setCopied(true),
                  () => setCopied(false),
                );
              }}
              className="shrink-0 inline-flex items-center gap-1.5 min-h-9 px-3 rounded-lg text-xs font-medium border border-[var(--border)] bg-[var(--surface)] cursor-pointer"
            >
              {copied ? <Check className="w-3.5 h-3.5 text-[var(--ok)]" aria-hidden /> : <Copy className="w-3.5 h-3.5" aria-hidden />}
              <span aria-live="polite">{copied ? (el ? "Αντιγράφηκε" : "Copied") : el ? "Αντιγραφή" : "Copy"}</span>
            </button>
          </div>
        )}

        {!inApp && (
          <p className="mt-4 text-xs text-[var(--muted)]">
            {el
              ? "Μετά άνοιξε το myClass από το εικονίδιο. Από εκεί ανάβουν και οι ειδοποιήσεις. Ίσως χρειαστεί να συνδεθείς ξανά."
              : "Then open myClass from its icon. Notifications can be turned on from there. You may have to sign in again."}
          </p>
        )}

        <button
          type="button"
          onClick={onDone ?? onClose}
          className="mt-4 w-full min-h-11 rounded-xl text-sm font-medium bg-[var(--accent)] text-[var(--on-accent)] cursor-pointer"
        >
          {el ? "Εντάξει" : "Got it"}
        </button>

        <button
          ref={closeRef}
          type="button"
          aria-label={el ? "Κλείσιμο" : "Close"}
          onClick={onClose}
          className="absolute top-3 right-3 w-10 h-10 inline-flex items-center justify-center rounded-lg text-[var(--muted)] cursor-pointer"
        >
          <X className="w-4 h-4" aria-hidden />
        </button>
      </div>
    </div>,
    document.body,
  );
}

/**
 * Card that asks the student to install myClass as an app. Shown on the sign-in screen and after
 * signing in, until the app is installed or the student taps "Not now" (then quiet for a week).
 * Where the browser has its own install dialog it opens that; on iPhone it opens the steps for the
 * browser in use, and on other Android browsers it says which menu to use.
 */
export function InstallAppPrompt({ lang, signedIn }: { lang: Lang; signedIn: boolean }) {
  const el = lang === "el";
  const canInstall = useCanInstall();
  const [hidden, setHidden] = useState(() => isInstalledApp() || snoozed());
  const [steps, setSteps] = useState(false);
  const closeSteps = useCallback(() => setSteps(false), []);
  const os = platform();

  if (hidden) return null;
  // On a computer only offer it when the browser can install directly; phones always get the steps
  if (!canInstall && os === "other") return null;

  const dismiss = () => {
    snooze();
    setHidden(true);
  };

  const title = el ? "Κατέβασε το myClass στο κινητό σου" : "Get the myClass app";
  let body: React.ReactNode;
  if (canInstall) {
    body = el
      ? "Ανοίγει από την αρχική οθόνη σαν εφαρμογή και σε ειδοποιεί για προθεσμίες και ανακοινώσεις."
      : "Open it from your home screen like an app, with alerts for deadlines and announcements.";
  } else if (os === "ios") {
    body = el
      ? "Βάλ' το στην οθόνη Αφετηρίας και ανοίγει σαν εφαρμογή. Στο iPhone οι ειδοποιήσεις για προθεσμίες δουλεύουν μόνο έτσι."
      : "Put it on your Home Screen and it opens like an app. On iPhone, deadline alerts only work this way.";
  } else {
    body = (
      <>
        {el ? "Από το μενού " : "Open the browser menu "}
        <EllipsisVertical className="inline w-3.5 h-3.5 -mt-0.5" aria-label={el ? "μενού" : "menu"} />
        {el ? " του browser διάλεξε " : " and choose "}
        <span className="font-medium text-[var(--text)]">
          {el ? "Εγκατάσταση εφαρμογής" : "Install app"}
        </span>
        {el ? " ή " : " or "}
        <span className="font-medium text-[var(--text)]">
          {el ? "Προσθήκη στην αρχική οθόνη" : "Add to Home screen"}
        </span>
        .
      </>
    );
  }

  return (
    <div
      role="dialog"
      aria-label={title}
      className={`enter fixed z-40 inset-x-3 md:inset-x-auto md:left-6 md:bottom-6 md:w-[380px] ${
        signedIn ? "bottom-[calc(4.75rem+env(safe-area-inset-bottom))]" : "bottom-[max(0.75rem,env(safe-area-inset-bottom))]"
      } rounded-2xl border border-[var(--border)] bg-[var(--surface)] shadow-lg shadow-black/15 p-4`}
    >
      <div className="flex items-start gap-3">
        <img src="/icon-192.png" alt="" className="w-10 h-10 rounded-xl shrink-0" />
        <div className="min-w-0 flex-1">
          <div className="text-sm font-semibold leading-snug pr-6">{title}</div>
          <p className="text-xs text-[var(--muted)] mt-1 leading-relaxed">{body}</p>
          <div className="flex items-center gap-2 mt-3">
            {canInstall || os === "ios" ? (
              <>
                <button
                  onClick={async () => {
                    if (!canInstall) setSteps(true);
                    else if (await promptInstall()) setHidden(true);
                  }}
                  className="px-3.5 py-1.5 rounded-lg text-xs font-medium bg-[var(--accent)] text-[var(--on-accent)] hover:bg-[var(--accent-hover)] cursor-pointer"
                >
                  {canInstall ? (el ? "Εγκατάσταση" : "Install") : el ? "Δες τα βήματα" : "Show me how"}
                </button>
                <button
                  onClick={dismiss}
                  className="px-3 py-1.5 rounded-lg text-xs font-medium text-[var(--muted)] hover:text-[var(--text)] cursor-pointer"
                >
                  {el ? "Όχι τώρα" : "Not now"}
                </button>
              </>
            ) : (
              <button
                onClick={dismiss}
                className="px-3.5 py-1.5 rounded-lg text-xs font-medium border border-[var(--border)] hover:bg-[var(--surface-2)] cursor-pointer"
              >
                {el ? "Εντάξει" : "Got it"}
              </button>
            )}
          </div>
        </div>
      </div>
      <button
        aria-label={el ? "Κλείσιμο" : "Close"}
        onClick={dismiss}
        className="absolute top-3 right-3 p-1 rounded-md text-[var(--muted)] hover:text-[var(--text)] cursor-pointer"
      >
        <X className="w-4 h-4" />
      </button>
      {steps && <IosInstallSheet lang={lang} onClose={closeSteps} onDone={dismiss} />}
    </div>
  );
}
