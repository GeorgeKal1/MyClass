import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { Check, ChevronDown, ChevronLeft, ChevronRight, RefreshCw, Search } from "lucide-react";
import type { FacultyChoice, FacultyNode, FacultyTree, Lang, Me, UniversitySummary } from "@myclass/shared";
import { api } from "./api";
import { t } from "./i18n";

/* ------------------------------------------------------------------ */
/* Search that ignores case, accents and the alphabet                  */
/* ------------------------------------------------------------------ */

/** Lowercase, accents off, final sigma as sigma: "Πάντειο" and "παντειο" are the same. */
export function fold(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/ς/g, "σ");
}

const GREEKLISH: Record<string, string> = {
  α: "a", β: "v", γ: "g", δ: "d", ε: "e", ζ: "z", η: "i", θ: "th", ι: "i", κ: "k", λ: "l", μ: "m", ν: "n",
  ξ: "x", ο: "o", π: "p", ρ: "r", σ: "s", τ: "t", υ: "y", φ: "f", χ: "ch", ψ: "ps", ω: "o",
};

/** Greek written in Latin letters ("Πειραιώς" -> "peiraios"), so "panepistimio" finds "Πανεπιστήμιο". */
export function greeklish(s: string): string {
  return [...fold(s)].map((c) => GREEKLISH[c] ?? c).join("");
}

/** True when every word of `query` appears in one of `fields` (Greek, English or Greeklish). */
export function matchesSearch(query: string, fields: Array<string | undefined>): boolean {
  const words = fold(query).split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const hay = fields
    .filter((f): f is string => Boolean(f))
    .flatMap((f) => [fold(f), greeklish(f)])
    .join(" ");
  return words.every((w) => hay.includes(w) || hay.includes(greeklish(w)));
}

/* ------------------------------------------------------------------ */
/* University picker (login screen)                                    */
/* ------------------------------------------------------------------ */

export const LAST_UNIVERSITY_KEY = "myclass.universityId";

export function rememberedUniversity(): string | null {
  try {
    return localStorage.getItem(LAST_UNIVERSITY_KEY);
  } catch {
    return null;
  }
}

export function rememberUniversity(id: string) {
  try {
    localStorage.setItem(LAST_UNIVERSITY_KEY, id);
  } catch {
    /* private mode: nothing to remember */
  }
}

const uniName = (u: UniversitySummary, lang: Lang) => (lang === "el" ? u.name : u.nameEn);
const uniShort = (u: UniversitySummary, lang: Lang) => (lang === "el" ? u.shortName : u.shortNameEn) ?? u.shortName;

/**
 * A searchable list of universities above the username field: Greek or English, accents and
 * alphabet ignored. Universities myClass cannot sign in to yet are shown but cannot be picked.
 */
export function UniversityPicker({
  lang,
  universities,
  value,
  onChange,
  invalid,
  failed,
  onRetry,
}: {
  lang: Lang;
  universities: UniversitySummary[];
  value: string | null;
  onChange: (id: string) => void;
  invalid?: boolean;
  /** The list did not load (it is retried on its own); `onRetry` tries again now. */
  failed?: boolean;
  onRetry?: () => void;
}) {
  const listId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const selected = universities.find((u) => u.id === value);

  const sorted = useMemo(
    () => [...universities].sort((a, b) => uniName(a, lang).localeCompare(uniName(b, lang), lang)),
    [universities, lang],
  );
  const shown = useMemo(() => {
    const q = fold(query.trim());
    const qLatin = greeklish(q);
    // Short names first ("εκπα" is ΕΚΠΑ, not "…Εκπαίδευσης"), then names that start with the query
    const rank = (u: UniversitySummary) => {
      const shorts = [u.shortName, u.shortNameEn].filter((s): s is string => Boolean(s)).flatMap((s) => [fold(s), greeklish(s)]);
      if (!q) return 0;
      if (shorts.some((s) => s === q || s === qLatin)) return 0;
      if (shorts.some((s) => s.startsWith(q) || s.startsWith(qLatin))) return 1;
      const words = [u.name, u.nameEn].flatMap((n) => fold(n).split(/\s+/).concat(greeklish(n).split(/\s+/)));
      return words.some((w) => w.startsWith(q) || w.startsWith(qLatin)) ? 2 : 3;
    };
    return sorted
      .filter((u) => matchesSearch(query, [u.name, u.nameEn, u.shortName, u.shortNameEn, ...u.hosts]))
      .map((u, i) => ({ u, i, r: rank(u) }))
      .sort((a, b) => a.r - b.r || a.i - b.i)
      .map((x) => x.u);
  }, [sorted, query]);
  const pickable = (u: UniversitySummary | undefined) => Boolean(u && !u.unsupportedReason);

  useEffect(() => {
    if (!open) return;
    const firstPickable = shown.findIndex((u) => pickable(u));
    setActive(firstPickable === -1 ? 0 : firstPickable);
  }, [open, query, shown]);

  useEffect(() => {
    if (!open) return;
    listRef.current?.querySelector<HTMLElement>(`[data-index="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [active, open]);

  const choose = (u: UniversitySummary) => {
    if (!pickable(u)) return;
    onChange(u.id);
    setOpen(false);
    setQuery("");
  };

  const move = (step: 1 | -1) => {
    if (shown.length === 0) return;
    let i = active;
    for (let n = 0; n < shown.length; n++) {
      i = (i + step + shown.length) % shown.length;
      if (pickable(shown[i])) break;
    }
    setActive(i);
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (!open) setOpen(true);
      else move(e.key === "ArrowDown" ? 1 : -1);
    } else if (e.key === "Enter" && open) {
      e.preventDefault();
      if (shown[active]) choose(shown[active]);
    } else if (e.key === "Escape" && open) {
      e.preventDefault();
      setOpen(false);
      setQuery("");
    }
  };

  return (
    <div className="relative">
      <label htmlFor={`${listId}-input`} className="block text-xs font-medium mb-1.5">
        {t(lang, "universityLabel")}
      </label>
      <div className="relative">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--muted)]" aria-hidden />
        <input
          ref={inputRef}
          id={`${listId}-input`}
          role="combobox"
          aria-expanded={open}
          aria-controls={`${listId}-list`}
          aria-autocomplete="list"
          aria-activedescendant={open && shown[active] ? `${listId}-opt-${shown[active].id}` : undefined}
          aria-invalid={invalid || undefined}
          autoComplete="off"
          spellCheck={false}
          placeholder={selected ? uniName(selected, lang) : t(lang, "universityPlaceholder")}
          value={open ? query : selected ? uniName(selected, lang) : ""}
          onChange={(e) => {
            setQuery(e.target.value);
            setOpen(true);
          }}
          onFocus={() => setOpen(true)}
          onClick={() => setOpen(true)}
          onBlur={() => {
            setOpen(false);
            setQuery("");
          }}
          onKeyDown={onKeyDown}
          className={`w-full pl-9 pr-9 py-2.5 rounded-xl text-sm border bg-[var(--surface-2)] text-[var(--text)] placeholder:text-[var(--muted)] focus:outline-none truncate ${
            invalid ? "border-[var(--danger)]" : "border-[var(--border)] focus:border-[var(--accent)]"
          }`}
        />
        <ChevronDown
          className={`pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--muted)] transition-transform duration-200 ${open ? "rotate-180" : ""}`}
          aria-hidden
        />
      </div>

      {open && (
        <ul
          ref={listRef}
          id={`${listId}-list`}
          role="listbox"
          aria-label={t(lang, "universityLabel")}
          className="enter origin-top absolute z-30 mt-1.5 w-full max-h-72 overflow-auto overscroll-contain rounded-xl border border-[var(--border)] bg-[var(--surface)] p-1 shadow-xl shadow-black/15"
        >
          {shown.length === 0 && (
            <li className="flex items-center gap-2 px-3 py-2.5 text-sm text-[var(--muted)]">
              {universities.length > 0 ? (
                t(lang, "universityNone")
              ) : failed ? (
                <>
                  <span className="min-w-0 flex-1">{t(lang, "universityLoadFailed")}</span>
                  {onRetry && (
                    <button
                      type="button"
                      // Keep the focus in the field, like the options
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={onRetry}
                      className="shrink-0 rounded-lg border border-[var(--border)] px-2.5 py-1 text-xs text-[var(--text)] hover:bg-[var(--surface-2)] cursor-pointer"
                    >
                      {t(lang, "deptPickRetry")}
                    </button>
                  )}
                </>
              ) : (
                <>
                  <RefreshCw className="h-3.5 w-3.5 animate-spin" aria-hidden />
                  {t(lang, "universityLoading")}
                </>
              )}
            </li>
          )}
          {shown.map((u, i) => {
            const disabled = !pickable(u);
            const isActive = i === active;
            const short = uniShort(u, lang);
            return (
              <li
                key={u.id}
                id={`${listId}-opt-${u.id}`}
                data-index={i}
                role="option"
                aria-selected={u.id === value}
                aria-disabled={disabled || undefined}
                // Keep the focus in the field: the click must not blur it before choosing
                onMouseDown={(e) => e.preventDefault()}
                onMouseEnter={() => !disabled && setActive(i)}
                onClick={() => choose(u)}
                className={`flex items-start gap-2.5 rounded-lg px-2.5 py-2 text-sm ${
                  disabled ? "cursor-default opacity-60" : "cursor-pointer"
                } ${isActive && !disabled ? "bg-[var(--surface-2)]" : ""}`}
              >
                <span className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center text-[var(--accent)]">
                  {u.id === value && <Check className="h-4 w-4" aria-hidden />}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate">{uniName(u, lang)}</span>
                  <span className="block truncate text-xs text-[var(--muted)]">
                    {disabled
                      ? t(lang, "universityUnsupported")
                      : [short, u.hosts[0]].filter(Boolean).join(" · ")}
                  </span>
                </span>
              </li>
            );
          })}
        </ul>
      )}

      {selected && !open && (
        <p className="mt-1.5 flex items-center gap-2 text-xs text-[var(--muted)]">
          <span className="min-w-0 truncate">
            {t(lang, "signInWith")}: {selected.signInHint ? selected.signInHint[lang] : selected.hosts[0]}
          </span>
        </p>
      )}
    </div>
  );
}

/**
 * Loads the picker's list; remembers nothing until the student signs in. A failed load (the server
 * restarting, or waking up on free hosting) is retried on its own, 1 s, 2 s, 4 s … up to 30 s apart.
 */
export function useUniversities() {
  const [list, setList] = useState<UniversitySummary[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let alive = true;
    let timer: number | undefined;
    api
      .universities()
      .then((r) => {
        if (!alive) return;
        setList(r.universities);
        setFailed(false);
      })
      .catch(() => {
        if (!alive) return;
        setFailed(true);
        timer = window.setTimeout(() => setAttempt((n) => n + 1), Math.min(30_000, 1000 * 2 ** Math.min(attempt, 5)));
      });
    return () => {
      alive = false;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [attempt]);
  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  return { universities: list, failed: failed && !list, retry };
}

/* ------------------------------------------------------------------ */
/* Department step (second step of the sign-in page)                   */
/* ------------------------------------------------------------------ */

interface Level {
  fc?: number;
  tree?: FacultyTree;
  error?: boolean;
}

const DEPT_PICK_DISMISSED_KEY = "myclass.deptPickDismissed";

/** The student answered "Later" in this browser session: the app opens without asking again. */
export function departmentSkipped(): boolean {
  try {
    return Boolean(sessionStorage.getItem(DEPT_PICK_DISMISSED_KEY));
  } catch {
    return false;
  }
}

export function setDepartmentSkipped(skipped: boolean) {
  try {
    if (skipped) sessionStorage.setItem(DEPT_PICK_DISMISSED_KEY, "1");
    else sessionStorage.removeItem(DEPT_PICK_DISMISSED_KEY);
  } catch {
    /* private mode: it just asks again */
  }
}

/**
 * Universities whose usernames don't say the department: walks the live faculty tree of the
 * student's eClass (school -> department -> …) and saves the folder they pick as their department.
 * Each level slides in from the side it was reached from.
 */
export function DepartmentStep({
  lang,
  me,
  onLater,
  onChosen,
}: {
  lang: Lang;
  me: Me;
  onLater: () => void;
  onChosen: (me: Me) => void;
}) {
  const titleRef = useRef<HTMLHeadingElement>(null);
  const [portals, setPortals] = useState<Array<{ id: string; label: string }>>([]);
  const [portalId, setPortalId] = useState<string | undefined>(me.settings.faculty?.portalId);
  const [stack, setStack] = useState<Level[]>([{}]);
  const [direction, setDirection] = useState<"forward" | "back">("forward");
  const [query, setQuery] = useState("");
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [suggested, setSuggested] = useState<Omit<FacultyChoice, "universityId"> | undefined>();
  const level = stack[stack.length - 1];

  /** Loads one level into `depth` of the stack (answers that arrive after the student moved on are dropped). */
  const load = useCallback(async (portal: string | undefined, fc: number | undefined, depth: number) => {
    try {
      const res = await api.faculties(portal, fc);
      setPortals(res.portals);
      setPortalId((cur) => cur ?? res.tree.portalId);
      if (fc === undefined && res.suggested) setSuggested(res.suggested);
      setStack((s) => s.map((l, i) => (i === depth && l.fc === fc ? { fc, tree: res.tree } : l)));
    } catch {
      setStack((s) => s.map((l, i) => (i === depth && l.fc === fc ? { fc, error: true } : l)));
    }
  }, []);

  useEffect(() => {
    titleRef.current?.focus();
    void load(portalId, undefined, 0);
    // The top level once; switching portal loads its own top level
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const open = (node: FacultyNode) => {
    setDirection("forward");
    setQuery("");
    setStack((s) => [...s, { fc: node.fc }]);
    void load(portalId, node.fc, stack.length);
  };

  const back = () => {
    setDirection("back");
    setQuery("");
    setStack((s) => (s.length > 1 ? s.slice(0, -1) : s));
  };

  const save = async (faculty: Omit<FacultyChoice, "universityId" | "detected">) => {
    setSaving(true);
    setSaveError(null);
    try {
      const res = await api.patchSettings({ faculty });
      onChosen(res.me);
    } catch (err) {
      setSaveError((err as Error).message);
      setSaving(false);
    }
  };

  const choose = () => {
    const tree = level.tree;
    if (!tree || tree.fc === undefined || !portalId) return;
    const name = tree.name || stack.map((l) => l.tree?.name).filter(Boolean).pop() || `#${tree.fc}`;
    void save({ portalId, fc: tree.fc, name, path: tree.path.map((p) => p.name).slice(0, 10) });
  };

  const nodes = (level.tree?.nodes ?? []).filter((n) => matchesSearch(query, [n.name, n.code]));
  const heading = level.tree?.name ?? (lang === "el" ? me.universityName : (me.universityNameEn ?? me.universityName));
  const crumbs = level.tree?.path.map((p) => p.name) ?? [];
  // The top folder is the whole university: only a portal without sub-folders is picked there
  const canChoose = level.tree?.fc !== undefined && (stack.length > 1 || level.tree.nodes.length === 0);
  const showSuggestion = stack.length === 1 && !query && Boolean(level.tree) && suggested?.portalId === portalId;

  return (
    <div className="animate-slide-left max-w-md w-full mx-auto my-8 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-6 sm:p-8">
      <h1 ref={titleRef} tabIndex={-1} className="text-xl font-semibold tracking-tight focus:outline-none">
        {t(lang, "deptPickTitle")}
      </h1>
      <p className="text-sm text-[var(--muted)] mt-1">{t(lang, "deptPickSubtitle")}</p>

      {portals.length > 1 && (
        <div className="flex flex-wrap gap-1.5 mt-4">
          {portals.map((p) => (
            <button
              key={p.id}
              type="button"
              aria-pressed={p.id === portalId}
              onClick={() => {
                if (p.id === portalId) return;
                setDirection("forward");
                setQuery("");
                setStack([{}]);
                setPortalId(p.id);
                void load(p.id, undefined, 0);
              }}
              className={`rounded-lg border px-2.5 py-1 text-xs cursor-pointer ${
                p.id === portalId ? "border-[var(--accent)] text-[var(--text)]" : "border-[var(--border)] text-[var(--muted)] hover:text-[var(--text)]"
              }`}
            >
              {p.label}
            </button>
          ))}
        </div>
      )}

      <div className="flex items-center gap-2 mt-5">
        {stack.length > 1 && (
          <button
            type="button"
            onClick={back}
            aria-label={t(lang, "deptPickBack")}
            className="-ml-1.5 rounded-lg p-1.5 text-[var(--muted)] hover:bg-[var(--surface-2)] hover:text-[var(--text)] cursor-pointer"
          >
            <ChevronLeft className="h-4 w-4" />
          </button>
        )}
        <div className="min-w-0 flex-1">
          {crumbs.length > 0 && <p className="truncate text-xs text-[var(--muted)]">{crumbs.join(" / ")}</p>}
          <p className="truncate text-sm font-medium">{heading}</p>
        </div>
      </div>

      <div className="relative mt-3">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--muted)]" aria-hidden />
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={t(lang, "deptPickSearch")}
          aria-label={t(lang, "deptPickSearch")}
          className="w-full pl-9 pr-3 py-2.5 rounded-xl text-sm border border-[var(--border)] bg-[var(--surface-2)] text-[var(--text)] focus:outline-none focus:border-[var(--accent)]"
        />
      </div>

      <div className="mt-2 -mx-2.5 h-64 overflow-hidden">
        <div
          key={`${portalId ?? ""}-${stack.length}-${level.fc ?? "root"}`}
          className={`h-full overflow-auto overscroll-contain ${direction === "forward" ? "animate-slide-left" : "animate-slide-right"}`}
        >
          {!level.tree && !level.error && (
            <div className="flex items-center gap-2 px-2.5 py-6 text-sm text-[var(--muted)]">
              <RefreshCw className="h-4 w-4 animate-spin" aria-hidden />
            </div>
          )}
          {level.error && (
            <div className="space-y-2 px-2.5 py-6 text-sm">
              <p className="text-[var(--muted)]">{t(lang, "deptPickFailed")}</p>
              <button
                type="button"
                onClick={() => {
                  setStack((s) => s.map((l, i) => (i === s.length - 1 ? { fc: l.fc } : l)));
                  void load(portalId, level.fc, stack.length - 1);
                }}
                className="rounded-lg border border-[var(--border)] px-2.5 py-1 text-xs cursor-pointer hover:bg-[var(--surface-2)]"
              >
                {t(lang, "deptPickRetry")}
              </button>
            </div>
          )}
          {showSuggestion && suggested && (
            <div className="mx-2.5 mb-2 flex items-center gap-3 rounded-xl border border-[var(--border)] bg-[var(--surface-2)] px-3 py-2.5">
              <div className="min-w-0 flex-1">
                <p className="text-xs text-[var(--muted)]">{t(lang, "deptPickSuggested")}</p>
                <p className="text-sm font-medium">{suggested.name}</p>
              </div>
              <button
                type="button"
                disabled={saving}
                onClick={() => void save({ portalId: suggested.portalId, fc: suggested.fc, name: suggested.name, path: suggested.path })}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-[var(--accent)] px-3 py-1.5 text-sm font-medium text-[var(--on-accent)] hover:bg-[var(--accent-hover)] cursor-pointer disabled:opacity-50 disabled:cursor-default"
              >
                <Check className="h-3.5 w-3.5" aria-hidden />
                {t(lang, "deptPickSuggestedChoose")}
              </button>
            </div>
          )}
          {level.tree && (
            <ul className="space-y-0.5">
              {nodes.map((n) => (
                <li key={n.fc}>
                  <button
                    type="button"
                    onClick={() => open(n)}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2.5 text-left text-sm hover:bg-[var(--surface-2)] cursor-pointer"
                  >
                    <span className="min-w-0 flex-1">{n.name}</span>
                    {n.code && <span className="shrink-0 text-xs text-[var(--muted)]">{n.code}</span>}
                    <ChevronRight className="h-4 w-4 shrink-0 text-[var(--muted)]" aria-hidden />
                  </button>
                </li>
              ))}
              {nodes.length === 0 && <li className="px-2.5 py-4 text-sm text-[var(--muted)]">{t(lang, "deptPickEmpty")}</li>}
            </ul>
          )}
        </div>
      </div>

      {saveError && (
        <div role="alert" className="mt-4 p-3 rounded-xl bg-[var(--danger-soft)] text-[var(--danger)] text-sm">
          {saveError}
        </div>
      )}

      <button
        type="button"
        disabled={!canChoose || saving}
        onClick={choose}
        className="mt-4 w-full py-3 rounded-xl bg-[var(--accent)] text-[var(--on-accent)] font-medium text-sm hover:bg-[var(--accent-hover)] cursor-pointer disabled:opacity-50 disabled:cursor-default"
      >
        {t(lang, "deptPickThis")}
        {canChoose && level.tree && level.tree.courseCount > 0 && (
          <span className="ml-1 opacity-80">
            ({level.tree.courseCount} {t(lang, "deptPickCourses")})
          </span>
        )}
      </button>
      <button
        type="button"
        onClick={onLater}
        className="mt-1 w-full py-2.5 rounded-xl text-sm text-[var(--muted)] hover:text-[var(--text)] cursor-pointer"
      >
        {t(lang, "deptPickLater")}
      </button>
    </div>
  );
}
