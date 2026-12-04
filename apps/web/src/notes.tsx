import React, { useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  Bell,
  BellOff,
  BellRing,
  BookOpen,
  CalendarClock,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Ellipsis,
  FileText,
  Folder,
  FolderOpen,
  GraduationCap,
  Link2,
  ListChecks,
  Maximize2,
  MessageCircleQuestion,
  NotebookPen,
  PanelLeftClose,
  PanelLeftOpen,
  PenLine,
  Pin,
  PinOff,
  Plus,
  RefreshCw,
  ScrollText,
  Search,
  Star,
  TextQuote,
  Trash2,
  X,
} from "lucide-react";
import type {
  Assignment,
  Course,
  DocNode,
  Lang,
  Me,
  Note,
  NoteAiAction,
  NoteLink,
  NoteLinkKind,
  NotePatch,
  StarredFile,
} from "@myclass/shared";
import { api, ApiError } from "./api";
import { courseColor, IconButton, SectionError, Skeleton } from "./ui";
import { AiBot, setAiMood } from "./motion";
import { CloseButton, DocumentViewer, FilePreview, Modal } from "./docviewer";
import { drawingsOf, hasDrawing, maskDrawings, NoteText, stripDrawings, type NoteTextHandle } from "./sketch";
import { AiChat } from "./aichat";
import { relativeDue } from "./features";
import { motionReduced } from "./gestures";
import { ActionSheet, useLongPress } from "./press";
import { InlineText, RichText, splitMath } from "./richtext";

/* ================================================================== */
/* Notes: personal notes and notes on course files, deadlines and      */
/* courses, kept with the account. On a wide screen the note's file    */
/* opens beside it, so nothing has to be opened from Courses.          */
/* ================================================================== */

type FileLink = Extract<NoteLink, { kind: "file" }>;
type Filter = "all" | NoteLinkKind | "personal" | "reminders";

const localeOf = (lang: Lang) => (lang === "el" ? "el-GR" : "en-GB");

/* ------------------------------------------------------------------ */
/* Text helpers                                                        */
/* ------------------------------------------------------------------ */

/** Greek and Latin folded for matching: no accents, lower case, final sigma as sigma. */
export function foldText(s: string): string {
  return s
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLocaleLowerCase("el")
    .replace(/ς/g, "σ");
}

/** Where `query` occurs in `text` (accent- and case-blind), as [start, end) offsets into `text`. */
function findRanges(text: string, query: string): Array<[number, number]> {
  const needle = foldText(query.trim());
  if (!needle) return [];
  // Folded character by character, remembering where each folded character came from
  let folded = "";
  const from: number[] = [];
  for (let i = 0; i < text.length; i++) {
    const f = text[i]
      .normalize("NFD")
      .replace(/\p{Diacritic}/gu, "")
      .toLocaleLowerCase("el")
      .replace(/ς/g, "σ");
    for (let k = 0; k < f.length; k++) {
      folded += f[k];
      from.push(i);
    }
  }
  const out: Array<[number, number]> = [];
  for (let at = folded.indexOf(needle); at >= 0 && out.length < 1000; at = folded.indexOf(needle, at + needle.length)) {
    out.push([from[at], from[at + needle.length - 1] + 1]);
  }
  return out;
}

export function isEmptyNote(n: Note): boolean {
  return !n.title.trim() && !stripDrawings(n.body).trim() && !hasDrawing(n);
}

export function linkLabel(link: NoteLink): string {
  return link.kind === "file" ? link.name : link.kind === "deadline" ? link.title : link.courseTitle || link.courseCode;
}

/** What the list and search show as the note's name. */
export function noteTitle(n: Note, lang: Lang): string {
  const firstLine = stripDrawings(n.body).trim().split("\n")[0]?.trim().slice(0, 120);
  return (
    n.title.trim() ||
    firstLine ||
    (n.link ? linkLabel(n.link) : "") ||
    (hasDrawing(n) ? (lang === "el" ? "Σχέδιο" : "Sketch") : lang === "el" ? "Νέα σημείωση" : "New note")
  );
}

/** One line for the AI on what the note is about. */
function linkContext(link: NoteLink | undefined, lang: Lang): string | undefined {
  if (!link) return undefined;
  const el = lang === "el";
  const course = link.courseTitle || link.courseCode;
  if (link.kind === "file") return `${course} · ${el ? "αρχείο" : "file"} ${link.name}`;
  if (link.kind === "deadline") {
    const due = link.deadline
      ? `, ${el ? "προθεσμία" : "due"} ${new Date(link.deadline).toLocaleString(localeOf(lang), { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}`
      : "";
    return `${course} · ${el ? "εργασία" : "assignment"} ${link.title}${due}`;
  }
  return `${el ? "Μάθημα" : "Course"} ${course}`;
}

export function fileNode(link: FileLink): DocNode {
  return {
    path: link.path,
    name: link.name,
    isDir: false,
    size: link.size,
    date: link.date,
    downloadUrl: `/api/courses/${encodeURIComponent(link.courseCode)}/documents/file?path=${encodeURIComponent(link.path)}`,
  };
}

function editedAgo(iso: string, lang: Lang): string {
  const el = lang === "el";
  const min = Math.round((Date.now() - Date.parse(iso)) / 60_000);
  if (min < 1) return el ? "μόλις τώρα" : "just now";
  if (min < 60) return el ? `πριν ${min}′` : `${min} min ago`;
  const h = Math.round(min / 60);
  if (h < 24) return el ? `πριν ${h} ${h === 1 ? "ώρα" : "ώρες"}` : `${h} h ago`;
  const d = new Date(iso);
  return d.toLocaleDateString(localeOf(lang), {
    day: "numeric",
    month: "short",
    ...(d.getFullYear() !== new Date().getFullYear() ? { year: "numeric" } : {}),
  });
}

function newNoteId(): string {
  try {
    return crypto.randomUUID();
  } catch {
    // Pages served over plain http (the phone on the home network) have no randomUUID
    return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
  }
}

/** List, note and file side by side from this page width (the PC sidebar can fold, so it is measured). */
const ALL_PANES_MIN = 1400;

function useMedia(query: string): boolean {
  const [match, setMatch] = useState(() => typeof window !== "undefined" && window.matchMedia(query).matches);
  useEffect(() => {
    const mq = window.matchMedia(query);
    const on = () => setMatch(mq.matches);
    on();
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, [query]);
  return match;
}

/* ------------------------------------------------------------------ */
/* The notes store: changes show at once and are saved shortly after   */
/* ------------------------------------------------------------------ */

type LocalPatch = Omit<NotePatch, "createdAt">;
type SaveState = "saved" | "saving" | "error";

export interface NotesStore {
  /** Pinned first, then the most recently changed. */
  notes: Note[];
  loaded: boolean;
  loadError: string | null;
  saveError: string | null;
  saveState: (id: string) => SaveState;
  refresh: (force?: boolean) => Promise<void>;
  create: (init?: { title?: string; body?: string; link?: NoteLink }) => Note;
  update: (id: string, patch: LocalPatch) => void;
  remove: (id: string) => Note | undefined;
  /** Brings back a note that was just deleted. */
  restore: (note: Note) => void;
  /** A note left with nothing in it is not kept. */
  dropIfEmpty: (id: string | null | undefined) => void;
}

function applyPatch(n: Note, p: LocalPatch): Note {
  const next: Note = { ...n, updatedAt: new Date().toISOString() };
  if (p.title !== undefined) next.title = p.title;
  if (p.body !== undefined) next.body = p.body;
  if (p.link !== undefined) {
    if (p.link) next.link = p.link;
    else delete next.link;
  }
  if (p.sketch !== undefined) {
    if (p.sketch?.strokes.length) next.sketch = p.sketch;
    else delete next.sketch;
  }
  if (p.drawings !== undefined) {
    if (p.drawings?.length) next.drawings = p.drawings;
    else delete next.drawings;
  }
  if (p.pinned !== undefined) {
    if (p.pinned) next.pinned = true;
    else delete next.pinned;
  }
  if (p.remindAt !== undefined) {
    if (p.remindAt) next.remindAt = p.remindAt;
    else delete next.remindAt;
    delete next.reminded;
  }
  return next;
}

/** Typing pauses this long before a save; a long stretch of typing is still saved every few seconds. */
const SAVE_DELAY_MS = 900;
const SAVE_MAX_WAIT_MS = 5000;
const RETRY_MS = 8000;
const PERMANENT_ERRORS = new Set(["notes_full", "notes_storage_full", "note_too_large"]);

export function useNotes(): NotesStore {
  const [version, bump] = useReducer((n: number) => n + 1, 0);
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);

  const ops = useMemo(() => {
    const map = new Map<string, Note>();
    /** Changes the server does not have yet, per note (newer fields win when merged). */
    const pending = new Map<string, NotePatch>();
    const firstPendingAt = new Map<string, number>();
    const timers = new Map<string, number>();
    const inFlight = new Set<string>();
    const failed = new Set<string>();
    /** Made on this device and not saved yet: the server does not list them. */
    const local = new Set<string>();
    /** Deleted here: the server may list them until the delete lands. */
    const deleted = new Set<string>();
    let since: string | undefined;
    let lastRefresh = 0;
    let refreshing: Promise<void> | null = null;
    let active = true;

    const schedule = (id: string, ms: number) => {
      if (!active) return;
      window.clearTimeout(timers.get(id));
      const first = firstPendingAt.get(id) ?? Date.now();
      firstPendingAt.set(id, first);
      const wait = Math.max(0, Math.min(ms, first + SAVE_MAX_WAIT_MS - Date.now()));
      timers.set(
        id,
        window.setTimeout(() => void send(id), wait),
      );
    };

    const deleteOnServer = (id: string) => {
      // If it fails the next refresh shows the note again, so it does not vanish silently
      void api
        .deleteNote(id)
        .catch(() => {})
        .finally(() => deleted.delete(id));
    };

    const send = async (id: string) => {
      timers.delete(id);
      if (inFlight.has(id) || !active) return;
      const patch = pending.get(id);
      const note = map.get(id);
      if (!patch || !note) {
        pending.delete(id);
        firstPendingAt.delete(id);
        return;
      }
      // A new note reaches the server once something is in it
      if (local.has(id) && isEmptyNote(note)) return;
      pending.delete(id);
      firstPendingAt.delete(id);
      inFlight.add(id);
      bump();
      try {
        const { note: saved } = await api.saveNote(id, patch);
        local.delete(id);
        failed.delete(id);
        const cur = map.get(id);
        if (cur && !pending.has(id)) map.set(id, { ...cur, createdAt: saved.createdAt, updatedAt: saved.updatedAt });
        setSaveError(null);
      } catch (err) {
        pending.set(id, { ...patch, ...pending.get(id) });
        failed.add(id);
        setSaveError((err as Error).message);
        const permanent = err instanceof ApiError && PERMANENT_ERRORS.has(err.code ?? "");
        if (!permanent && !deleted.has(id)) schedule(id, RETRY_MS);
      } finally {
        inFlight.delete(id);
        if (deleted.has(id)) {
          pending.delete(id);
          window.clearTimeout(timers.get(id));
          timers.delete(id);
          deleteOnServer(id);
        } else if (pending.has(id) && !timers.has(id) && !failed.has(id)) {
          schedule(id, 300);
        }
        bump();
      }
    };

    const create = (init?: { title?: string; body?: string; link?: NoteLink }): Note => {
      const now = new Date().toISOString();
      const note: Note = {
        id: newNoteId(),
        title: init?.title ?? "",
        body: init?.body ?? "",
        ...(init?.link ? { link: init.link } : {}),
        createdAt: now,
        updatedAt: now,
      };
      map.set(note.id, note);
      local.add(note.id);
      pending.set(note.id, {
        title: note.title,
        body: note.body,
        ...(note.link ? { link: note.link } : {}),
        createdAt: now,
      });
      bump();
      schedule(note.id, SAVE_DELAY_MS);
      return note;
    };

    const update = (id: string, patch: LocalPatch) => {
      const cur = map.get(id);
      if (!cur) return;
      map.set(id, applyPatch(cur, patch));
      pending.set(id, { ...pending.get(id), ...patch });
      failed.delete(id);
      bump();
      // Pins, links and reminders are single taps: saved at once. Text waits for a pause in the typing
      schedule(id, patch.pinned !== undefined || patch.link !== undefined || patch.remindAt !== undefined ? 0 : SAVE_DELAY_MS);
    };

    const remove = (id: string): Note | undefined => {
      const n = map.get(id);
      if (!n) return undefined;
      map.delete(id);
      window.clearTimeout(timers.get(id));
      timers.delete(id);
      pending.delete(id);
      firstPendingAt.delete(id);
      failed.delete(id);
      bump();
      if (inFlight.has(id)) {
        // Deleted once its save comes back
        deleted.add(id);
      } else if (local.has(id)) {
        local.delete(id);
      } else {
        deleted.add(id);
        deleteOnServer(id);
      }
      return n;
    };

    const restore = (note: Note) => {
      const wasDeleting = deleted.delete(note.id);
      map.set(note.id, note);
      pending.set(note.id, {
        title: note.title,
        body: note.body,
        link: note.link ?? null,
        sketch: note.sketch ?? null,
        drawings: note.drawings ?? null,
        pinned: Boolean(note.pinned),
        remindAt: note.remindAt ?? null,
        createdAt: note.createdAt,
      });
      bump();
      // Give a delete that is still on its way time to land first
      schedule(note.id, wasDeleting ? 600 : 0);
    };

    const dropIfEmpty = (id: string | null | undefined) => {
      const n = id ? map.get(id) : undefined;
      if (n && isEmptyNote(n)) remove(n.id);
    };

    const refresh = (force = false): Promise<void> => {
      if (refreshing) return refreshing;
      if (!force && Date.now() - lastRefresh < 20_000) return Promise.resolve();
      lastRefresh = Date.now();
      refreshing = api
        .notes(since)
        .then((res) => {
          for (const n of res.notes) {
            if (deleted.has(n.id)) continue;
            const mine = pending.get(n.id);
            // Changes made here and not saved yet stay on top of what the server sends
            map.set(n.id, mine ? applyPatch(n, mine) : n);
          }
          const ids = new Set(res.ids);
          for (const id of [...map.keys()]) {
            if (!ids.has(id) && !local.has(id) && !pending.has(id) && !inFlight.has(id)) map.delete(id);
          }
          since = res.now;
          setLoaded(true);
          setLoadError(null);
          bump();
        })
        .catch((err: Error) => setLoadError(err.message))
        .finally(() => {
          refreshing = null;
        });
      return refreshing;
    };

    /** The page is being hidden or closed: send what is waiting with requests that outlive the page. */
    const flushKeepalive = () => {
      for (const [id, patch] of pending) {
        const note = map.get(id);
        if (!note || inFlight.has(id) || (local.has(id) && isEmptyNote(note))) continue;
        const body = JSON.stringify(patch);
        try {
          void fetch(`/api/notes/${encodeURIComponent(id)}`, {
            method: "PUT",
            keepalive: body.length < 60_000,
            credentials: "include",
            headers: { "Content-Type": "application/json", "X-Myclass-Client": "240" },
            body,
          }).catch(() => {});
          // It may be on the server now: deleting it later must tell the server
          local.delete(id);
        } catch {
          /* the page is going away */
        }
      }
    };

    const saveState = (id: string): SaveState => {
      const n = map.get(id);
      if (failed.has(id)) return "error";
      if (inFlight.has(id)) return "saving";
      if (pending.has(id) && !(n && local.has(id) && isEmptyNote(n))) return "saving";
      return "saved";
    };

    const activate = () => {
      active = true;
      for (const id of pending.keys()) schedule(id, 0);
    };
    const deactivate = () => {
      active = false;
      for (const t of timers.values()) window.clearTimeout(t);
      timers.clear();
    };

    return { map, create, update, remove, restore, dropIfEmpty, refresh, flushKeepalive, saveState, activate, deactivate };
  }, []);

  useEffect(() => {
    ops.activate();
    void ops.refresh(true);
    const onVisibility = () => {
      if (document.visibilityState === "visible") void ops.refresh();
      else ops.flushKeepalive();
    };
    const onFocus = () => void ops.refresh();
    const onHide = () => ops.flushKeepalive();
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("focus", onFocus);
    window.addEventListener("pagehide", onHide);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("pagehide", onHide);
      ops.flushKeepalive();
      ops.deactivate();
    };
  }, [ops]);

  const notes = useMemo(
    () =>
      [...ops.map.values()].sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) || b.updatedAt.localeCompare(a.updatedAt)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [ops, version],
  );

  return useMemo<NotesStore>(
    () => ({
      notes,
      loaded,
      loadError,
      saveError,
      saveState: ops.saveState,
      refresh: ops.refresh,
      create: ops.create,
      update: ops.update,
      remove: ops.remove,
      restore: ops.restore,
      dropIfEmpty: ops.dropIfEmpty,
    }),
    // The version is in the deps so saveState is read again after each save
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [notes, loaded, loadError, saveError, ops, version],
  );
}

/** Search text of a note, folded once per version of the note. */
const searchCache = new WeakMap<Note, string>();
function searchable(n: Note): string {
  let s = searchCache.get(n);
  if (s === undefined) {
    const l = n.link;
    s = foldText([n.title, stripDrawings(n.body), l ? linkLabel(l) : "", l?.courseTitle ?? "", l?.courseCode ?? ""].join("\n"));
    searchCache.set(n, s);
  }
  return s;
}

const kindOf = (n: Note): Filter => n.link?.kind ?? "personal";
/** A reminder still to come. */
const upcoming = (n: Note) => Boolean(n.remindAt && Date.parse(n.remindAt) > Date.now());

/* ------------------------------------------------------------------ */
/* The Notes page                                                      */
/* ------------------------------------------------------------------ */

export function NotesView({
  lang,
  store,
  courses,
  assignments,
  starredFiles,
  selectedId,
  onSelect,
  openSide,
  onSideOpened,
  onMeChanged,
  pushOn,
}: {
  lang: Lang;
  store: NotesStore;
  courses: Course[];
  assignments: Assignment[];
  starredFiles: StarredFile[];
  selectedId: string | null;
  /** `push`: a new history entry (phones, a note opened from the list), so Back closes the note. */
  onSelect: (id: string | null, push?: boolean) => void;
  /** Once: open the file or the chat beside the note ("Notes" in a course file's window). */
  openSide: "file" | "chat" | null;
  onSideOpened: () => void;
  onMeChanged: (m: Me) => void;
  /** Notifications reach this device when the app is closed (Settings). */
  pushOn: boolean;
}) {
  const el = lang === "el";
  /** List, note and file side by side from here; below it, one at a time like on a phone. */
  const desktop = useMedia("(min-width: 1024px)");
  const pageRef = useRef<HTMLDivElement>(null);
  /** Room for the list as well, with the note and its file open. */
  const roomForAll = () => (pageRef.current?.getBoundingClientRect().width ?? 0) >= ALL_PANES_MIN;
  const [wide, setWide] = useState(false);
  useLayoutEffect(() => {
    const el = pageRef.current;
    if (!el) return;
    const measure = () => setWide(el.getBoundingClientRect().width >= ALL_PANES_MIN);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [desktop]);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [side, setSide] = useState<"file" | "chat" | null>(null);
  const [listOpen, setListOpen] = useState(true);
  const [picker, setPicker] = useState<NoteLinkKind | null>(null);
  const [viewerOpen, setViewerOpen] = useState(false);
  const [chatSheet, setChatSheet] = useState(false);
  const [undo, setUndo] = useState<Note | null>(null);
  const openedByPush = useRef(false);
  const justCreated = useRef<string | null>(null);

  const note = selectedId ? store.notes.find((n) => n.id === selectedId) : undefined;
  const fileLink = note?.link?.kind === "file" ? note.link : null;

  // A fresh look at the server whenever Notes opens (at most every 20 s)
  useEffect(() => {
    void store.refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Notes left empty earlier (a new note never written in) are not kept
  useEffect(() => {
    for (const n of store.notes) if (n.id !== selectedId && isEmptyNote(n)) store.dropIfEmpty(n.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [store.loaded]);

  // Leaving a note that is still empty drops it (whichever way it was left: list, Back, another note)
  const prevSelected = useRef(selectedId);
  useEffect(() => {
    const prev = prevSelected.current;
    if (prev && prev !== selectedId) store.dropIfEmpty(prev);
    prevSelected.current = selectedId;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId]);

  // A note that is gone (deleted on another device, an old link) closes; on a wide screen the newest opens
  useEffect(() => {
    if (!store.loaded) return;
    if (selectedId && !note) onSelect(null);
    else if (!selectedId && desktop && store.notes.length) onSelect(store.notes[0].id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [store.loaded, selectedId, Boolean(note), desktop, store.notes.length]);

  useEffect(() => {
    if (!openSide) return;
    if (desktop) {
      setSide(openSide);
      if (!roomForAll()) setListOpen(false);
    }
    onSideOpened();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openSide]);

  // The page got narrower (window, sidebar): the list makes room for the file
  useEffect(() => {
    if (!wide && side && listOpen) setListOpen(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wide]);

  useEffect(() => {
    if (!undo) return;
    const t = window.setTimeout(() => setUndo(null), 7000);
    return () => window.clearTimeout(t);
  }, [undo]);

  const open = (id: string | null) => {
    const push = !desktop && id !== null;
    openedByPush.current = push;
    onSelect(id, push);
  };

  const back = () => {
    if (openedByPush.current) {
      openedByPush.current = false;
      window.history.back();
    } else {
      onSelect(null);
    }
  };

  const newNote = (link?: NoteLink) => {
    const n = store.create(link ? { link } : undefined);
    justCreated.current = n.id;
    setQuery("");
    setFilter("all");
    open(n.id);
    return n;
  };

  const showSide = (s: "file" | "chat") => {
    if (!desktop) {
      if (s === "chat") setChatSheet(true);
      else if (fileLink) setViewerOpen(true);
      else setPicker("file");
      return;
    }
    setSide((cur) => (cur === s ? null : s));
    if (!roomForAll()) setListOpen(false);
  };

  const toggleList = () => {
    setListOpen((o) => {
      if (!o && !roomForAll()) setSide(null);
      return !o;
    });
  };

  const deleteNote = (id: string) => {
    const gone = store.remove(id);
    if (!gone) return;
    if (!isEmptyNote(gone)) setUndo(gone);
    if (desktop) {
      const next = store.notes.find((n) => n.id !== id);
      onSelect(next?.id ?? null);
    } else {
      back();
    }
  };

  /** Delete from the list's long-press menu: the note open now closes as usual, another just leaves the list. */
  const deleteFromList = (id: string) => {
    if (id === selectedId) {
      deleteNote(id);
      return;
    }
    const gone = store.remove(id);
    if (gone && !isEmptyNote(gone)) setUndo(gone);
  };

  const pickLink = (link: NoteLink) => {
    setPicker(null);
    if (note) store.update(note.id, { link });
    else newNote(link);
    if (link.kind === "file" && desktop) {
      setSide("file");
      if (!roomForAll()) setListOpen(false);
    }
  };

  const insertIntoNote = (text: string) => {
    if (!note) return;
    store.update(note.id, { body: note.body.trim() ? `${note.body.trimEnd()}\n\n${text}` : text });
  };

  const counts = useMemo(() => {
    const c: Record<Filter, number> = { all: 0, file: 0, deadline: 0, course: 0, personal: 0, reminders: 0 };
    for (const n of store.notes) {
      c.all++;
      c[kindOf(n)]++;
      if (upcoming(n)) c.reminders++;
    }
    return c;
  }, [store.notes]);

  const visible = useMemo(() => {
    const needle = foldText(query.trim());
    const list = store.notes.filter(
      (n) => (filter === "all" || (filter === "reminders" ? upcoming(n) : kindOf(n) === filter)) && (!needle || searchable(n).includes(needle)),
    );
    // Reminders: the soonest first
    return filter === "reminders" ? [...list].sort((a, b) => a.remindAt!.localeCompare(b.remindAt!)) : list;
  }, [store.notes, filter, query]);

  const list = (
    <NoteList
      lang={lang}
      notes={visible}
      counts={counts}
      query={query}
      onQuery={setQuery}
      filter={filter}
      onFilter={setFilter}
      selectedId={selectedId}
      onOpen={open}
      onPin={(n) => store.update(n.id, { pinned: !n.pinned })}
      onClearReminder={(n) => store.update(n.id, { remindAt: null })}
      onDelete={(n) => deleteFromList(n.id)}
      onNew={() => newNote()}
      loaded={store.loaded}
      loadError={store.loadError}
      onRetry={() => void store.refresh(true)}
      scrollInside={desktop}
    />
  );

  const editor = note ? (
    <NoteEditor
      key={note.id}
      lang={lang}
      note={note}
      store={store}
      compact={!desktop}
      listOpen={listOpen}
      onToggleList={toggleList}
      side={side}
      onSide={showSide}
      findQuery={query}
      // A new note, or an empty one just opened from a course file: ready to type in
      autoFocusTitle={justCreated.current === note.id || (openSide !== null && isEmptyNote(note))}
      onBack={back}
      onDelete={() => deleteNote(note.id)}
      onPick={setPicker}
      onOpenFile={() => showSide("file")}
      pushOn={pushOn}
    />
  ) : null;

  const overlays = (
    <>
      {picker && (
        <LinkPicker
          lang={lang}
          kind={picker}
          onKind={setPicker}
          onPick={pickLink}
          onClose={() => setPicker(null)}
          courses={courses}
          assignments={assignments}
          starredFiles={starredFiles}
        />
      )}
      {viewerOpen && fileLink && (
        <DocumentViewer
          key={fileLink.path}
          lang={lang}
          courseCode={fileLink.courseCode}
          node={fileNode(fileLink)}
          onClose={() => setViewerOpen(false)}
          onMeChanged={onMeChanged}
        />
      )}
      {chatSheet && note && !desktop && (
        <Modal
          onClose={() => setChatSheet(false)}
          labelledBy="note-chat-title"
          className="h-full sm:h-[min(85vh,760px)] sm:max-w-lg"
          swipeDownToClose
        >
          <div aria-hidden className="sm:hidden mx-auto mt-2 h-1 w-10 rounded-full bg-[var(--border)]" />
          <header className="flex items-center gap-3 px-4 sm:px-5 pt-3 sm:pt-4 pb-3 border-b border-[var(--border)]">
            <AiBot className="w-5 h-5 text-[var(--muted)]" />
            <h2 id="note-chat-title" className="flex-1 min-w-0 text-base truncate">
              {el ? "Ρώτα το AI" : "Ask AI"}
            </h2>
            <CloseButton lang={lang} onClick={() => setChatSheet(false)} />
          </header>
          <NoteChat key={note.id} lang={lang} note={note} onInsert={insertIntoNote} />
        </Modal>
      )}
      {undo &&
        createPortal(
          <div className="fixed inset-x-0 bottom-[calc(6rem+env(safe-area-inset-bottom))] md:bottom-6 z-[80] flex justify-center pointer-events-none px-4">
            <div
              role="status"
              className="enter pointer-events-auto flex items-center gap-3 pl-4 pr-1.5 py-1.5 rounded-xl bg-[var(--surface-2)] border border-[var(--border)] shadow-lg shadow-black/10 text-sm"
            >
              <span>{el ? "Η σημείωση διαγράφηκε" : "Note deleted"}</span>
              <button
                type="button"
                onClick={() => {
                  store.restore(undo);
                  open(undo.id);
                  setUndo(null);
                }}
                className="h-8 px-3 rounded-lg font-medium text-[var(--accent-text)] hover:bg-[var(--surface)] cursor-pointer"
              >
                {el ? "Αναίρεση" : "Undo"}
              </button>
            </div>
          </div>,
          document.body,
        )}
    </>
  );

  if (!desktop) {
    return (
      <>
        {editor ?? list}
        {overlays}
      </>
    );
  }

  return (
    <div ref={pageRef} className="notes-page flex gap-4 min-h-0">
      {listOpen && <aside className="w-72 shrink-0 flex flex-col min-h-0">{list}</aside>}
      <section className="relative flex-1 min-w-0 flex flex-col min-h-0 rounded-2xl border border-[var(--border)] bg-[var(--surface)] overflow-hidden">
        {editor ?? (
          <div className="flex-1 flex flex-col items-center justify-center gap-3 p-8 text-center">
            {!listOpen && (
              <div className="absolute top-3 left-3">
                <IconButton label={el ? "Εμφάνιση λίστας" : "Show the list"} onClick={toggleList}>
                  <PanelLeftOpen className="w-4 h-4" />
                </IconButton>
              </div>
            )}
            <NotebookPen className="w-6 h-6 text-[var(--muted)]" aria-hidden />
            <p className="text-sm text-[var(--muted)] max-w-xs">
              {el ? "Διάλεξε μια σημείωση ή γράψε μια νέα." : "Pick a note or write a new one."}
            </p>
            <button
              type="button"
              onClick={() => newNote()}
              className="inline-flex items-center gap-1.5 h-10 px-4 rounded-xl text-sm font-medium bg-[var(--accent)] text-[var(--on-accent)] hover:bg-[var(--accent-hover)] cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              {el ? "Νέα σημείωση" : "New note"}
            </button>
          </div>
        )}
      </section>
      {side && note && (
        <SidePane
          lang={lang}
          note={note}
          side={side}
          onSide={setSide}
          onClose={() => setSide(null)}
          onOpenWindow={() => setViewerOpen(true)}
          onLinkFile={(link) => store.update(note.id, { link })}
          onInsert={insertIntoNote}
          courses={courses}
          starredFiles={starredFiles}
          beside={listOpen}
        />
      )}
      {overlays}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* The list: search, kinds, notes                                      */
/* ------------------------------------------------------------------ */

function NoteList({
  lang,
  notes,
  counts,
  query,
  onQuery,
  filter,
  onFilter,
  selectedId,
  onOpen,
  onPin,
  onClearReminder,
  onDelete,
  onNew,
  loaded,
  loadError,
  onRetry,
  scrollInside,
}: {
  lang: Lang;
  notes: Note[];
  counts: Record<Filter, number>;
  query: string;
  onQuery: (q: string) => void;
  filter: Filter;
  onFilter: (f: Filter) => void;
  selectedId: string | null;
  onOpen: (id: string) => void;
  onPin: (n: Note) => void;
  onClearReminder: (n: Note) => void;
  onDelete: (n: Note) => void;
  onNew: () => void;
  loaded: boolean;
  loadError: string | null;
  onRetry: () => void;
  scrollInside: boolean;
}) {
  const el = lang === "el";
  /** The note whose long-press menu is open (phones). */
  const [sheetNote, setSheetNote] = useState<Note | null>(null);
  const filters: Array<[Filter, string]> = [
    ["all", el ? "Όλες" : "All"],
    ["file", el ? "Αρχεία" : "Files"],
    ["deadline", el ? "Προθεσμίες" : "Deadlines"],
    ["course", el ? "Μαθήματα" : "Courses"],
    ["personal", el ? "Προσωπικές" : "Personal"],
    ...(counts.reminders > 0 || filter === "reminders" ? ([["reminders", el ? "Υπενθυμίσεις" : "Reminders"]] as Array<[Filter, string]>) : []),
  ];
  const searchRef = useRef<HTMLInputElement>(null);

  return (
    <div className={`flex flex-col ${scrollInside ? "h-full min-h-0" : ""}`}>
      <div className="flex items-center gap-2">
        <label className="relative flex-1 min-w-0">
          <span className="sr-only">{el ? "Αναζήτηση στις σημειώσεις" : "Search notes"}</span>
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-[var(--muted)] pointer-events-none" aria-hidden />
          <input
            ref={searchRef}
            type="search"
            value={query}
            onChange={(e) => onQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape" && query) {
                e.preventDefault();
                onQuery("");
              } else if (e.key === "Enter" && notes[0]) {
                e.preventDefault();
                onOpen(notes[0].id);
              }
            }}
            placeholder={el ? "Αναζήτηση" : "Search"}
            className="w-full h-10 pl-9 pr-3 rounded-xl border border-[var(--border)] bg-[var(--surface)] text-sm outline-none focus:border-[var(--accent)] [&::-webkit-search-cancel-button]:hidden"
          />
          {query && (
            <button
              type="button"
              onClick={() => {
                onQuery("");
                searchRef.current?.focus();
              }}
              aria-label={el ? "Καθαρισμός" : "Clear"}
              className="absolute right-1 top-1/2 -translate-y-1/2 w-8 h-8 rounded-lg inline-flex items-center justify-center text-[var(--muted)] hover:text-[var(--text)] cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </label>
        <button
          type="button"
          onClick={onNew}
          className="shrink-0 inline-flex items-center gap-1.5 h-10 px-3.5 rounded-xl text-sm font-medium bg-[var(--accent)] text-[var(--on-accent)] hover:bg-[var(--accent-hover)] cursor-pointer"
        >
          <Plus className="w-4 h-4" />
          {el ? "Νέα" : "New"}
        </button>
      </div>

      <div
        role="tablist"
        aria-label={el ? "Είδος σημείωσης" : "Kind of note"}
        className={`mt-3 -mx-1 px-1 flex gap-1 ${scrollInside ? "flex-wrap" : "overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"}`}
      >
        {filters.map(([key, label]) => (
          <button
            key={key}
            role="tab"
            aria-selected={filter === key}
            onClick={() => onFilter(key)}
            className={`shrink-0 inline-flex items-center gap-1.5 h-8 px-3 rounded-lg text-sm cursor-pointer ${
              filter === key
                ? "bg-[var(--accent-soft)] text-[var(--accent-text)] font-medium"
                : "text-[var(--muted)] hover:text-[var(--text)] hover:bg-[var(--surface-2)]"
            }`}
          >
            {label}
            {counts[key] > 0 && <span className="num text-xs opacity-70">{counts[key]}</span>}
          </button>
        ))}
      </div>

      <div className={`mt-3 ${scrollInside ? "flex-1 min-h-0 overflow-y-auto scroll-inside -mx-1 px-1 pb-4" : ""}`}>
        {!loaded && loadError ? (
          <SectionError lang={lang} onRetry={onRetry} detail={loadError} />
        ) : !loaded ? (
          <div className="space-y-2" aria-hidden>
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="px-3 py-3 space-y-2">
                <Skeleton className="h-4 w-2/3" />
                <Skeleton className="h-3 w-full" />
                <Skeleton className="h-3 w-1/3" />
              </div>
            ))}
          </div>
        ) : notes.length === 0 ? (
          <div className="px-3 py-10 text-center space-y-2">
            {query || filter !== "all" ? (
              <p className="text-sm text-[var(--muted)]">
                {query
                  ? el
                    ? `Καμία σημείωση για «${query.trim()}»`
                    : `No notes for “${query.trim()}”`
                  : el
                    ? "Καμία σημείωση εδώ ακόμα"
                    : "No notes here yet"}
              </p>
            ) : (
              <>
                <NotebookPen className="w-6 h-6 mx-auto text-[var(--muted)]" aria-hidden />
                <p className="text-sm font-medium">{el ? "Καμία σημείωση ακόμα" : "No notes yet"}</p>
                <p className="text-xs text-[var(--muted)] max-w-[16rem] mx-auto">
                  {el
                    ? "Μένουν στον λογαριασμό σου, σε κάθε συσκευή. Από ένα αρχείο μαθήματος, το κουμπί Σημειώσεις ανοίγει σημείωση δίπλα του."
                    : "They stay with your account, on every device. In a course file, the Notes button opens a note beside it."}
                </p>
              </>
            )}
          </div>
        ) : (
          <ul className="space-y-0.5">
            {notes.map((n) => (
              <li key={n.id}>
                <NoteRow
                  lang={lang}
                  note={n}
                  query={query}
                  active={n.id === selectedId}
                  onOpen={() => onOpen(n.id)}
                  onLongPress={() => setSheetNote(n)}
                />
              </li>
            ))}
          </ul>
        )}
      </div>
      {sheetNote && (
        <ActionSheet
          lang={lang}
          title={noteTitle(sheetNote, lang)}
          subtitle={editedAgo(sheetNote.updatedAt, lang)}
          onClose={() => setSheetNote(null)}
          actions={[
            { label: el ? "Άνοιγμα" : "Open", icon: <FolderOpen className="w-5 h-5" />, onSelect: () => onOpen(sheetNote.id) },
            {
              label: sheetNote.pinned ? (el ? "Ξεκαρφίτσωμα" : "Unpin") : el ? "Καρφίτσωμα στην κορυφή" : "Pin to the top",
              icon: sheetNote.pinned ? <PinOff className="w-5 h-5" /> : <Pin className="w-5 h-5" />,
              onSelect: () => onPin(sheetNote),
            },
            ...(upcoming(sheetNote)
              ? [
                  {
                    label: el ? "Κατάργηση υπενθύμισης" : "Remove the reminder",
                    icon: <BellOff className="w-5 h-5" />,
                    onSelect: () => onClearReminder(sheetNote),
                  },
                ]
              : []),
            { label: el ? "Διαγραφή" : "Delete", icon: <Trash2 className="w-5 h-5" />, onSelect: () => onDelete(sheetNote), danger: true },
          ]}
        />
      )}
    </div>
  );
}

function LinkIcon({ kind, className = "w-3.5 h-3.5" }: { kind: NoteLinkKind; className?: string }) {
  if (kind === "file") return <FileText className={className} aria-hidden />;
  if (kind === "deadline") return <CalendarClock className={className} aria-hidden />;
  return <BookOpen className={className} aria-hidden />;
}

/** Text with the parts matching `query` marked. */
function Highlighted({ text, query }: { text: string; query: string }) {
  const ranges = query.trim() ? findRanges(text, query).slice(0, 20) : [];
  if (!ranges.length) return <>{text}</>;
  const out: React.ReactNode[] = [];
  let at = 0;
  ranges.forEach(([s, e], i) => {
    if (s > at) out.push(text.slice(at, s));
    out.push(
      <mark key={i} className="find-hit rounded-sm text-inherit">
        {text.slice(s, e)}
      </mark>,
    );
    at = e;
  });
  out.push(text.slice(at));
  return <>{out}</>;
}

/** The start of a text, never cut inside a formula (a cut one would show as its LaTeX source). */
function clipKeepingMath(text: string, max: number): string {
  let at = 0;
  for (const p of splitMath(text)) {
    const len = p.kind === "math" ? p.raw.length : p.text.length;
    if (at + len > max) return p.kind === "math" && at + len <= max * 2 ? text.slice(0, at + len) : text.slice(0, p.kind === "math" ? at : max);
    at += len;
  }
  return text;
}

function NoteRow({
  lang,
  note,
  query,
  active,
  onOpen,
  onLongPress,
}: {
  lang: Lang;
  note: Note;
  query: string;
  active: boolean;
  onOpen: () => void;
  /** Press and hold on a phone: the note's menu (pin, delete). */
  onLongPress: () => void;
}) {
  const el = lang === "el";
  const press = useLongPress(onLongPress);
  const title = noteTitle(note, lang);
  // The snippet: around the first match while searching, otherwise the start of the text under the title
  const snippet = useMemo(() => {
    const body = stripDrawings(note.body).replace(/\s+/g, " ").trim();
    const rest = note.title.trim() ? body : body.slice(title.length).trim();
    if (query.trim()) {
      const hit = findRanges(rest, query)[0];
      if (hit) {
        const start = Math.max(0, hit[0] - 40);
        return `${start > 0 ? "…" : ""}${rest.slice(start, start + 160)}`;
      }
    }
    return clipKeepingMath(rest, 160);
  }, [note.body, note.title, title, query]);
  const link = note.link;
  const detail = link ? (link.kind === "course" ? link.courseCode : link.courseTitle || link.courseCode) : null;

  return (
    <button
      type="button"
      onClick={onOpen}
      {...press}
      aria-current={active ? "true" : undefined}
      className={`long-press w-full text-left px-3 py-2.5 rounded-xl cursor-pointer transition-colors ${
        active ? "bg-[var(--accent-soft)]" : "hover:bg-[var(--surface-2)]"
      }`}
    >
      <span className="flex items-center gap-2 min-w-0">
        <span className={`min-w-0 truncate text-sm font-medium ${active ? "text-[var(--accent-text)]" : ""}`}>
          <Highlighted text={title} query={query} />
        </span>
        {note.pinned && <Pin className="w-3.5 h-3.5 shrink-0 text-[var(--muted)]" aria-label={el ? "Καρφιτσωμένη" : "Pinned"} />}
        {upcoming(note) && (
          <span className="ml-auto shrink-0 inline-flex items-center gap-1 text-xs text-[var(--accent-text)]">
            <BellRing className="w-3.5 h-3.5" aria-hidden />
            <span className="sr-only">{el ? "Υπενθύμιση" : "Reminder"}</span>
            <time dateTime={note.remindAt}>{reminderShort(note.remindAt!, lang)}</time>
          </span>
        )}
      </span>
      {snippet ? (
        <span className="mt-0.5 text-xs text-[var(--muted)] line-clamp-2 break-words">
          {query.trim() ? <Highlighted text={snippet} query={query} /> : <InlineText text={snippet} />}
        </span>
      ) : hasDrawing(note) ? (
        <span className="block mt-0.5 text-xs text-[var(--muted)]">{el ? "Σχέδιο" : "Sketch"}</span>
      ) : null}
      <span className="mt-1.5 flex items-center gap-1.5 min-w-0 text-xs text-[var(--muted)]">
        {link ? (
          <>
            <span aria-hidden className="w-1.5 h-1.5 rounded-full shrink-0" style={{ background: courseColor(link.courseCode) }} />
            <LinkIcon kind={link.kind} className="w-3.5 h-3.5 shrink-0" />
            <span className="min-w-0 truncate">{link.kind === "course" ? linkLabel(link) : `${linkLabel(link)} · ${detail}`}</span>
          </>
        ) : (
          <span>{el ? "Προσωπική" : "Personal"}</span>
        )}
        <span aria-hidden>·</span>
        <time className="shrink-0" dateTime={note.updatedAt}>
          {editedAgo(note.updatedAt, lang)}
        </time>
      </span>
    </button>
  );
}

/* ------------------------------------------------------------------ */
/* One note                                                            */
/* ------------------------------------------------------------------ */

type AiState =
  | { action: NoteAiAction; busy: true }
  | { action: NoteAiAction; text: string; applied?: { label: string; before: string } }
  | { action: NoteAiAction; error: string };

function NoteEditor({
  lang,
  note,
  store,
  compact,
  listOpen,
  onToggleList,
  side,
  onSide,
  findQuery,
  autoFocusTitle,
  onBack,
  onDelete,
  onPick,
  onOpenFile,
  pushOn,
}: {
  lang: Lang;
  note: Note;
  store: NotesStore;
  /** Phones and narrow windows: the note is the whole page. */
  compact: boolean;
  listOpen: boolean;
  onToggleList: () => void;
  side: "file" | "chat" | null;
  onSide: (s: "file" | "chat") => void;
  /** What the list is searching for: found again inside the note. */
  findQuery: string;
  autoFocusTitle: boolean;
  onBack: () => void;
  onDelete: () => void;
  onPick: (kind: NoteLinkKind) => void;
  onOpenFile: () => void;
  pushOn: boolean;
}) {
  const el = lang === "el";
  const id = note.id;
  /** A drawing is selected: its tools show under the toolbar. */
  const [drawingOn, setDrawingOn] = useState(false);
  const [toolsHost, setToolsHost] = useState<HTMLDivElement | null>(null);
  const textRef = useRef<NoteTextHandle>(null);
  const [menu, setMenu] = useState<"ai" | "more" | null>(null);
  const [ai, setAi] = useState<AiState | null>(null);
  const [findOpen, setFindOpen] = useState(Boolean(findQuery.trim()));
  const [findTerm, setFindTerm] = useState(findQuery.trim());
  const [findIndex, setFindIndex] = useState(0);
  const titleRef = useRef<HTMLInputElement>(null);
  const findRef = useRef<HTMLInputElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const saveState = store.saveState(id);
  const fileLink = note.link?.kind === "file" ? note.link : null;
  const drawings = useMemo(() => drawingsOf(note), [note.drawings, note.sketch]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (autoFocusTitle) titleRef.current?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The list's search follows into the note
  useEffect(() => {
    const q = findQuery.trim();
    if (!q) return;
    setFindTerm(q);
    setFindOpen(true);
    setFindIndex(0);
  }, [findQuery]);

  const ranges = useMemo(() => (findOpen ? findRanges(maskDrawings(note.body), findTerm) : []), [findOpen, note.body, findTerm]);
  const current = ranges.length ? Math.min(findIndex, ranges.length - 1) : -1;

  // Menus close on a tap elsewhere or Escape
  useEffect(() => {
    if (!menu) return;
    const onDown = (e: PointerEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) setMenu(null);
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setMenu(null);
    document.addEventListener("pointerdown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [menu]);

  // An applied AI result offers Undo for a while, then folds away
  const applied = ai && "applied" in ai && ai.applied;
  useEffect(() => {
    if (!applied) return;
    const t = window.setTimeout(() => setAi(null), 8000);
    return () => window.clearTimeout(t);
  }, [applied]);

  const runAi = async (action: NoteAiAction) => {
    setMenu(null);
    setAi({ action, busy: true });
    setAiMood("thinking");
    try {
      const { text } = await api.noteAi({
        action,
        note: { title: note.title, body: stripDrawings(note.body), context: linkContext(note.link, lang) },
        ...(action === "fromFile" && fileLink ? { file: { courseCode: fileLink.courseCode, path: fileLink.path } } : {}),
      });
      setAi({ action, text });
      setAiMood("happy");
    } catch (err) {
      setAi({ action, error: (err as Error).message });
      setAiMood("idle");
    }
  };

  const apply = (how: "replace" | "top" | "end") => {
    if (!ai || !("text" in ai)) return;
    const before = note.body;
    const body =
      how === "replace"
        ? ai.text
        : how === "top"
          ? `${ai.text}\n\n${before.trimStart()}`.trim()
          : `${before.trimEnd()}\n\n${ai.text}`.trim();
    store.update(id, { body });
    setAi({
      ...ai,
      applied: {
        label:
          how === "replace" ? (el ? "Η σημείωση άλλαξε" : "The note was rewritten") : el ? "Προστέθηκε στη σημείωση" : "Added to the note",
        before,
      },
    });
  };

  const stepFind = (dir: 1 | -1) => {
    if (!ranges.length) return;
    setFindIndex((i) => (Math.min(i, ranges.length - 1) + dir + ranges.length) % ranges.length);
  };
  const openFind = () => {
    setFindOpen(true);
    requestAnimationFrame(() => findRef.current?.select());
  };

  const actionLabel: Record<NoteAiAction, string> = el
    ? { tidy: "Τακτοποίηση", summarize: "Σύνοψη", expand: "Ανάπτυξη", quiz: "Ερωτήσεις", fromFile: "Από το αρχείο", ask: "Ερώτηση" }
    : { tidy: "Tidy up", summarize: "Summary", expand: "Explain more", quiz: "Quiz me", fromFile: "From the file", ask: "Question" };
  const aiItems: Array<[NoteAiAction, React.ReactNode, string]> = [
    ["tidy", <ListChecks key="t" className="w-4 h-4" />, el ? "Ορθογραφία, τίτλοι, κουκκίδες" : "Spelling, headings, bullets"],
    ["summarize", <TextQuote key="s" className="w-4 h-4" />, el ? "Τα βασικά σε λίγες γραμμές" : "The key points in a few lines"],
    ["expand", <ScrollText key="e" className="w-4 h-4" />, el ? "Εξηγεί τα σύντομα σημεία" : "Explains the short points"],
    ["quiz", <GraduationCap key="q" className="w-4 h-4" />, el ? "5 ερωτήσεις με απαντήσεις" : "5 questions with answers"],
    ...(fileLink
      ? ([
          ["fromFile", <FileText key="f" className="w-4 h-4" />, el ? `Σημειώσεις από το ${fileLink.name}` : `Notes from ${fileLink.name}`],
        ] as Array<[NoteAiAction, React.ReactNode, string]>)
      : []),
  ];
  const noteIsEmpty = !stripDrawings(note.body).trim();

  const status =
    saveState === "saving"
      ? el
        ? "Αποθήκευση…"
        : "Saving…"
      : saveState === "error"
        ? el
          ? "Δεν αποθηκεύτηκε ακόμα"
          : "Not saved yet"
        : compact
          ? el
            ? "Αποθηκεύτηκε"
            : "Saved"
          : `${el ? "Αποθηκεύτηκε" : "Saved"} · ${editedAgo(note.updatedAt, lang)}`;

  const link = note.link;
  const linkDetail = link
    ? link.kind === "file"
      ? [link.courseTitle || link.courseCode, link.folder].filter(Boolean).join(" · ")
      : link.kind === "deadline"
        ? [link.courseTitle || link.courseCode, link.deadline ? relativeDue(link.deadline, lang) : ""].filter(Boolean).join(" · ")
        : link.courseCode
    : "";

  const toolbar = (
    <div
      className={
        compact
          ? "sticky top-[calc(3.75rem+1px+env(safe-area-inset-top))] md:top-0 z-[15] -mx-4 sm:-mx-5 md:-mx-8 -mt-4 md:-mt-5 bg-[var(--bg)]/90 backdrop-blur-md border-b border-[var(--border)]"
          : "relative z-20 shrink-0 border-b border-[var(--border)]"
      }
    >
      <div className="flex items-center gap-0.5 h-14 px-2 sm:px-3">
        {compact ? (
          <IconButton label={el ? "Όλες οι σημειώσεις" : "All notes"} onClick={onBack}>
            <ChevronLeft className="w-5 h-5" />
          </IconButton>
        ) : (
          <IconButton
            label={listOpen ? (el ? "Απόκρυψη λίστας" : "Hide the list") : el ? "Εμφάνιση λίστας" : "Show the list"}
            onClick={onToggleList}
          >
            {listOpen ? <PanelLeftClose className="w-4 h-4" /> : <PanelLeftOpen className="w-4 h-4" />}
          </IconButton>
        )}
        <span
          className={`min-w-0 flex-1 truncate px-1.5 text-xs ${saveState === "error" ? "text-[var(--danger)]" : "text-[var(--muted)]"}`}
          title={saveState === "error" ? (store.saveError ?? undefined) : undefined}
          aria-live="polite"
        >
          {status}
        </span>
        <div ref={menuRef} className="relative flex items-center gap-0.5">
          <IconButton
            label={el ? "Εύρεση στη σημείωση" : "Find in the note"}
            active={findOpen}
            onClick={() => (findOpen ? setFindOpen(false) : openFind())}
          >
            <Search className="w-4 h-4" />
          </IconButton>
          <IconButton label={el ? "Νέο σχέδιο" : "New drawing"} active={drawingOn} onClick={() => textRef.current?.addNew()}>
            <PenLine className="w-4 h-4" />
          </IconButton>
          <IconButton
            label={el ? "Εργαλεία AI" : "AI tools"}
            active={menu === "ai"}
            expanded={menu === "ai"}
            onClick={() => setMenu((m) => (m === "ai" ? null : "ai"))}
          >
            <AiBot className="w-4 h-4" />
          </IconButton>
          {!compact && (
            <IconButton
              label={note.pinned ? (el ? "Ξεκαρφίτσωμα" : "Unpin") : el ? "Καρφίτσωμα στην κορυφή" : "Pin to the top"}
              pressed={Boolean(note.pinned)}
              onClick={() => store.update(id, { pinned: !note.pinned })}
            >
              {note.pinned ? <PinOff className="w-4 h-4" /> : <Pin className="w-4 h-4" />}
            </IconButton>
          )}
          {!compact && (
            <IconButton label={el ? "Το αρχείο δίπλα" : "The file beside it"} active={side === "file"} onClick={() => onSide("file")}>
              <FileText className="w-4 h-4" />
            </IconButton>
          )}
          <IconButton label={el ? "Ρώτα το AI" : "Ask AI"} active={side === "chat"} onClick={() => onSide("chat")}>
            <MessageCircleQuestion className="w-4 h-4" />
          </IconButton>
          {compact ? (
            <IconButton
              label={el ? "Περισσότερα" : "More"}
              active={menu === "more"}
              expanded={menu === "more"}
              onClick={() => setMenu((m) => (m === "more" ? null : "more"))}
            >
              <Ellipsis className="w-4 h-4" />
            </IconButton>
          ) : (
            <IconButton label={el ? "Διαγραφή σημείωσης" : "Delete the note"} tone="danger" onClick={onDelete}>
              <Trash2 className="w-4 h-4" />
            </IconButton>
          )}

          {menu === "ai" && (
            <div
              role="menu"
              className="enter origin-top-right absolute right-0 top-full mt-1 z-30 w-72 max-w-[calc(100vw-2rem)] p-1.5 rounded-2xl border border-[var(--border)] bg-[var(--surface)] shadow-lg shadow-black/10"
            >
              {aiItems.map(([action, icon, hint]) => {
                const disabled = action !== "fromFile" && noteIsEmpty;
                return (
                  <button
                    key={action}
                    role="menuitem"
                    type="button"
                    disabled={disabled}
                    onClick={() => void runAi(action)}
                    className="w-full flex items-start gap-3 px-3 py-2 rounded-xl text-left hover:bg-[var(--surface-2)] cursor-pointer disabled:opacity-45 disabled:cursor-default disabled:hover:bg-transparent"
                  >
                    <span className="mt-0.5 text-[var(--muted)]">{icon}</span>
                    <span className="min-w-0">
                      <span className="block text-sm font-medium">{actionLabel[action]}</span>
                      <span className="block text-xs text-[var(--muted)] truncate">{hint}</span>
                    </span>
                  </button>
                );
              })}
              {noteIsEmpty && (
                <p className="px-3 pt-1.5 pb-1 text-xs text-[var(--muted)]">
                  {el ? "Γράψε κάτι πρώτα: τα εργαλεία δουλεύουν πάνω στο κείμενο." : "Write something first: the tools work on the text."}
                </p>
              )}
            </div>
          )}
          {menu === "more" && (
            <div
              role="menu"
              className="enter origin-top-right absolute right-0 top-full mt-1 z-30 w-56 p-1.5 rounded-2xl border border-[var(--border)] bg-[var(--surface)] shadow-lg shadow-black/10"
            >
              <button
                role="menuitem"
                type="button"
                onClick={() => {
                  setMenu(null);
                  store.update(id, { pinned: !note.pinned });
                }}
                className="w-full flex items-center gap-3 min-h-11 px-3 rounded-xl text-sm text-left hover:bg-[var(--surface-2)] cursor-pointer"
              >
                {note.pinned ? <PinOff className="w-4 h-4 text-[var(--muted)]" /> : <Pin className="w-4 h-4 text-[var(--muted)]" />}
                {note.pinned ? (el ? "Ξεκαρφίτσωμα" : "Unpin") : el ? "Καρφίτσωμα" : "Pin"}
              </button>
              <button
                role="menuitem"
                type="button"
                onClick={() => {
                  setMenu(null);
                  onDelete();
                }}
                className="w-full flex items-center gap-3 min-h-11 px-3 rounded-xl text-sm text-left text-[var(--danger)] hover:bg-[var(--danger-soft)] cursor-pointer"
              >
                <Trash2 className="w-4 h-4" />
                {el ? "Διαγραφή" : "Delete"}
              </button>
            </div>
          )}
        </div>
      </div>

      {findOpen && (
        <div className="flex items-center gap-1 h-12 px-2 sm:px-3 border-t border-[var(--border)]">
          <Search className="w-4 h-4 mx-2 text-[var(--muted)] shrink-0" aria-hidden />
          <input
            ref={findRef}
            autoFocus={!findQuery.trim()}
            value={findTerm}
            onChange={(e) => {
              setFindTerm(e.target.value);
              setFindIndex(0);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                stepFind(e.shiftKey ? -1 : 1);
              } else if (e.key === "Escape") {
                e.preventDefault();
                setFindOpen(false);
              }
            }}
            aria-label={el ? "Εύρεση στη σημείωση" : "Find in the note"}
            placeholder={el ? "Εύρεση στη σημείωση" : "Find in the note"}
            className="flex-1 min-w-0 h-9 bg-transparent text-sm outline-none placeholder:text-[var(--muted)]"
          />
          <span className="num shrink-0 px-1 text-xs text-[var(--muted)]" aria-live="polite">
            {findTerm.trim() ? (ranges.length ? `${current + 1} / ${ranges.length}` : el ? "Κανένα" : "None") : ""}
          </span>
          <IconButton
            label={el ? "Προηγούμενο (Shift+Enter)" : "Previous (Shift+Enter)"}
            disabled={ranges.length < 2}
            onClick={() => stepFind(-1)}
          >
            <ChevronUp className="w-4 h-4" />
          </IconButton>
          <IconButton label={el ? "Επόμενο (Enter)" : "Next (Enter)"} disabled={ranges.length < 2} onClick={() => stepFind(1)}>
            <ChevronDown className="w-4 h-4" />
          </IconButton>
          <IconButton label={el ? "Κλείσιμο εύρεσης" : "Close find"} onClick={() => setFindOpen(false)}>
            <X className="w-4 h-4" />
          </IconButton>
        </div>
      )}

      {/* The selected drawing's tools, over the top of the page (so nothing on it moves) */}
      <div ref={setToolsHost} className="absolute inset-x-0 top-full" />
    </div>
  );

  const page = (
    <div data-note-page className={compact ? "pt-5 pb-8" : "max-w-3xl mx-auto px-6 lg:px-10 pt-7 pb-16"}>
      <input
        ref={titleRef}
        value={note.title}
        maxLength={200}
        onChange={(e) => store.update(id, { title: e.target.value })}
        onKeyDown={(e) => {
          if (e.key === "Enter" || (e.key === "ArrowDown" && !e.shiftKey)) {
            e.preventDefault();
            textRef.current?.focusStart();
          }
        }}
        placeholder={el ? "Τίτλος" : "Title"}
        aria-label={el ? "Τίτλος σημείωσης" : "Note title"}
        className="note-title w-full bg-transparent outline-none placeholder:text-[var(--muted)]/70"
      />

      {link ? (
        <div className="mt-2 flex items-center gap-1 min-w-0">
          <button
            type="button"
            onClick={() => (link.kind === "file" ? onOpenFile() : onPick(link.kind))}
            title={link.kind === "file" ? (el ? "Άνοιγμα αρχείου" : "Open the file") : el ? "Αλλαγή" : "Change"}
            className="min-w-0 inline-flex items-center gap-2 h-8 pl-2.5 pr-3 rounded-lg border border-[var(--border)] text-sm hover:bg-[var(--surface-2)] cursor-pointer"
          >
            <span aria-hidden className="w-2 h-2 rounded-full shrink-0" style={{ background: courseColor(link.courseCode) }} />
            <LinkIcon kind={link.kind} className="w-4 h-4 shrink-0 text-[var(--muted)]" />
            <span className="min-w-0 truncate">{linkLabel(link)}</span>
            {linkDetail && <span className="hidden sm:inline min-w-0 truncate text-[var(--muted)]">· {linkDetail}</span>}
          </button>
          <button
            type="button"
            onClick={() => store.update(id, { link: null })}
            aria-label={el ? "Αφαίρεση σύνδεσης" : "Remove the link"}
            title={el ? "Αφαίρεση σύνδεσης" : "Remove the link"}
            className="shrink-0 w-8 h-8 rounded-lg inline-flex items-center justify-center text-[var(--muted)] hover:text-[var(--text)] hover:bg-[var(--surface-2)] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      ) : (
        <div className="mt-2 flex items-center flex-wrap gap-1 text-sm text-[var(--muted)]">
          <span className="inline-flex items-center gap-1.5 mr-1">
            <Link2 className="w-4 h-4" aria-hidden />
            {el ? "Σύνδεση με" : "Link to"}
          </span>
          {(["file", "deadline", "course"] as const).map((k) => (
            <button
              key={k}
              type="button"
              onClick={() => onPick(k)}
              className="inline-flex items-center gap-1.5 h-8 px-2.5 rounded-lg hover:text-[var(--text)] hover:bg-[var(--surface-2)] cursor-pointer"
            >
              <LinkIcon kind={k} className="w-4 h-4" />
              {k === "file" ? (el ? "Αρχείο" : "File") : k === "deadline" ? (el ? "Προθεσμία" : "Deadline") : el ? "Μάθημα" : "Course"}
            </button>
          ))}
        </div>
      )}

      <NoteReminder lang={lang} remindAt={note.remindAt} pushOn={pushOn} onChange={(remindAt) => store.update(id, { remindAt })} />

      {ai && (
        <AiResultCard
          lang={lang}
          state={ai}
          label={actionLabel[ai.action]}
          onApply={apply}
          onRetry={() => void runAi(ai.action)}
          onClose={() => setAi(null)}
          onUndo={(before) => {
            store.update(id, { body: before });
            setAi(null);
          }}
        />
      )}

      <div className="mt-5">
        <NoteText
          ref={textRef}
          lang={lang}
          body={note.body}
          drawings={drawings}
          // A note with the old single sketch moves to drawings with its first change
          onChange={(patch) =>
            store.update(id, {
              ...(patch.body !== undefined ? { body: patch.body } : {}),
              ...(patch.drawings
                ? { drawings: patch.drawings.length ? patch.drawings : null, ...(note.sketch ? { sketch: null } : {}) }
                : {}),
            })
          }
          ranges={ranges}
          current={current}
          onFind={openFind}
          toolsHost={toolsHost}
          compact={compact}
          onActiveChange={setDrawingOn}
        />
      </div>
    </div>
  );

  if (compact) {
    return (
      <div>
        {toolbar}
        {page}
      </div>
    );
  }
  return (
    <>
      {toolbar}
      <div className="flex-1 min-h-0 overflow-y-auto scroll-inside">{page}</div>
    </>
  );
}

function AiResultCard({
  lang,
  state,
  label,
  onApply,
  onRetry,
  onClose,
  onUndo,
}: {
  lang: Lang;
  state: AiState;
  label: string;
  onApply: (how: "replace" | "top" | "end") => void;
  onRetry: () => void;
  onClose: () => void;
  onUndo: (before: string) => void;
}) {
  const el = lang === "el";
  const busy = "busy" in state;
  const rewrites = state.action === "tidy" || state.action === "expand";

  if ("text" in state && state.applied) {
    const before = state.applied.before;
    return (
      <div
        role="status"
        className="enter mt-5 flex items-center gap-3 pl-4 pr-1.5 py-1.5 rounded-xl border border-[var(--border)] bg-[var(--surface-2)] text-sm"
      >
        <Check className="w-4 h-4 text-[var(--ok)] shrink-0" aria-hidden />
        <span className="flex-1 min-w-0 truncate">{state.applied.label}</span>
        <button
          type="button"
          onClick={() => onUndo(before)}
          className="h-8 px-3 rounded-lg font-medium text-[var(--accent-text)] hover:bg-[var(--surface)] cursor-pointer"
        >
          {el ? "Αναίρεση" : "Undo"}
        </button>
      </div>
    );
  }

  return (
    <section
      aria-label={label}
      aria-busy={busy}
      className="enter mt-5 rounded-2xl border border-[var(--border)] bg-[var(--surface-2)] overflow-hidden"
    >
      <header className="flex items-center gap-2 pl-4 pr-1.5 pt-1.5">
        <AiBot className="w-4 h-4 text-[var(--muted)]" />
        <span className="flex-1 text-sm font-medium">{label}</span>
        {busy && <RefreshCw className="w-4 h-4 animate-spin text-[var(--accent)]" aria-hidden />}
        <button
          type="button"
          onClick={onClose}
          aria-label={el ? "Κλείσιμο" : "Close"}
          className="w-8 h-8 rounded-lg inline-flex items-center justify-center text-[var(--muted)] hover:text-[var(--text)] hover:bg-[var(--surface)] cursor-pointer"
        >
          <X className="w-4 h-4" />
        </button>
      </header>
      <div className="px-4 pt-1 pb-3">
        {busy ? (
          <div className="space-y-2 py-1" aria-label={el ? "Το AI γράφει" : "The AI is writing"}>
            <Skeleton className="h-3.5 w-11/12" />
            <Skeleton className="h-3.5 w-4/5" />
            <Skeleton className="h-3.5 w-2/3" />
          </div>
        ) : "error" in state ? (
          <div className="flex flex-wrap items-center gap-3">
            <p className="flex-1 min-w-[12rem] text-sm text-[var(--danger)]">{state.error}</p>
            <button
              type="button"
              onClick={onRetry}
              className="h-9 px-3.5 rounded-xl text-sm font-medium border border-[var(--border-strong)] hover:bg-[var(--surface)] cursor-pointer"
            >
              {el ? "Δοκιμή ξανά" : "Try again"}
            </button>
          </div>
        ) : (
          <>
            <div className="scroll-inside max-h-80 overflow-y-auto text-sm leading-relaxed break-words">
              <RichText text={state.text} />
            </div>
            <div className="mt-3 flex flex-wrap gap-2">
              {rewrites && (
                <button
                  type="button"
                  onClick={() => onApply("replace")}
                  className="h-9 px-3.5 rounded-xl text-sm font-medium bg-[var(--accent)] text-[var(--on-accent)] hover:bg-[var(--accent-hover)] cursor-pointer"
                >
                  {el ? "Αντικατάσταση σημείωσης" : "Replace the note"}
                </button>
              )}
              <button
                type="button"
                onClick={() => onApply(state.action === "summarize" ? "top" : "end")}
                className={`h-9 px-3.5 rounded-xl text-sm font-medium cursor-pointer ${
                  rewrites
                    ? "border border-[var(--border-strong)] hover:bg-[var(--surface)]"
                    : "bg-[var(--accent)] text-[var(--on-accent)] hover:bg-[var(--accent-hover)]"
                }`}
              >
                {state.action === "summarize"
                  ? el
                    ? "Προσθήκη στην αρχή"
                    : "Add at the top"
                  : el
                    ? "Προσθήκη στο τέλος"
                    : "Add at the end"}
              </button>
              <button
                type="button"
                onClick={onClose}
                className="h-9 px-3 rounded-xl text-sm text-[var(--muted)] hover:text-[var(--text)] cursor-pointer"
              >
                {el ? "Απόρριψη" : "Discard"}
              </button>
            </div>
          </>
        )}
      </div>
    </section>
  );
}

/* ------------------------------------------------------------------ */
/* Beside the note (wide screens): its file, or the chat               */
/* ------------------------------------------------------------------ */

function SidePane({
  lang,
  note,
  side,
  onSide,
  onClose,
  onOpenWindow,
  onLinkFile,
  onInsert,
  courses,
  starredFiles,
  beside,
}: {
  lang: Lang;
  note: Note;
  side: "file" | "chat";
  onSide: (s: "file" | "chat") => void;
  onClose: () => void;
  onOpenWindow: () => void;
  onLinkFile: (link: FileLink) => void;
  onInsert: (text: string) => void;
  courses: Course[];
  starredFiles: StarredFile[];
  /** The list is open too: a little less room for the file. */
  beside: boolean;
}) {
  const el = lang === "el";
  const fileLink = note.link?.kind === "file" ? note.link : null;
  const [browsing, setBrowsing] = useState(false);
  useEffect(() => setBrowsing(false), [fileLink?.path, fileLink?.courseCode]);
  const tabs: Array<["file" | "chat", string, React.ReactNode]> = [
    ["file", el ? "Αρχείο" : "File", <FileText key="f" className="w-4 h-4" />],
    ["chat", el ? "Ρώτα το AI" : "Ask AI", <MessageCircleQuestion key="c" className="w-4 h-4" />],
  ];

  return (
    <aside
      aria-label={side === "file" ? (el ? "Αρχείο της σημείωσης" : "The note's file") : el ? "Ρώτα το AI" : "Ask AI"}
      className={`enter ${beside ? "w-[min(40%,640px)]" : "w-[min(48%,760px)]"} shrink-0 flex flex-col min-h-0 rounded-2xl border border-[var(--border)] bg-[var(--surface)] overflow-hidden`}
    >
      <div className="shrink-0 flex items-center gap-1 h-14 pl-3 pr-2 border-b border-[var(--border)]">
        <div role="tablist" className="flex items-stretch gap-1 h-full">
          {tabs.map(([key, label, icon]) => (
            <button
              key={key}
              role="tab"
              aria-selected={side === key}
              onClick={() => onSide(key)}
              className={`inline-flex items-center gap-2 px-2.5 -mb-px border-b-2 text-sm font-medium cursor-pointer ${
                side === key
                  ? "border-[var(--accent)] text-[var(--text)]"
                  : "border-transparent text-[var(--muted)] hover:text-[var(--text)]"
              }`}
            >
              {icon}
              {label}
            </button>
          ))}
        </div>
        <span className="flex-1" />
        {side === "file" && fileLink && !browsing && (
          <>
            <IconButton label={el ? "Άλλο αρχείο" : "Another file"} onClick={() => setBrowsing(true)}>
              <Link2 className="w-4 h-4" />
            </IconButton>
            <IconButton label={el ? "Σε παράθυρο, με σύνοψη και μελέτη" : "In a window, with summary and study"} onClick={onOpenWindow}>
              <Maximize2 className="w-4 h-4" />
            </IconButton>
          </>
        )}
        <IconButton label={el ? "Κλείσιμο" : "Close"} onClick={onClose}>
          <X className="w-4 h-4" />
        </IconButton>
      </div>

      {side === "chat" ? (
        <NoteChat key={note.id} lang={lang} note={note} onInsert={onInsert} />
      ) : fileLink && !browsing ? (
        <>
          <div className="shrink-0 px-4 py-2.5 border-b border-[var(--border)] min-w-0">
            <p className="text-sm font-medium truncate" title={fileLink.name}>
              {fileLink.name}
            </p>
            <p className="text-xs text-[var(--muted)] truncate">
              {[fileLink.courseTitle || fileLink.courseCode, fileLink.folder].filter(Boolean).join(" · ")}
            </p>
          </div>
          <div className="flex-1 min-h-0 relative bg-[var(--bg)]">
            <div className="absolute inset-0">
              <FilePreview
                key={`${fileLink.courseCode}|${fileLink.path}`}
                lang={lang}
                courseCode={fileLink.courseCode}
                node={fileNode(fileLink)}
              />
            </div>
          </div>
        </>
      ) : (
        <div className="flex-1 min-h-0 overflow-y-auto scroll-inside">
          <p className="px-4 pt-4 text-sm text-[var(--muted)]">
            {el
              ? "Διάλεξε το αρχείο αυτής της σημείωσης. Θα ανοίγει εδώ, δίπλα της."
              : "Pick this note's file. It opens here, beside the note."}
          </p>
          <FileBrowser
            lang={lang}
            courses={courses}
            starredFiles={starredFiles}
            onPick={(l) => {
              onLinkFile(l);
              setBrowsing(false);
            }}
            onCancel={fileLink ? () => setBrowsing(false) : undefined}
          />
        </div>
      )}
    </aside>
  );
}

/* ------------------------------------------------------------------ */
/* The note's chat                                                     */
/* ------------------------------------------------------------------ */

function NoteChat({ lang, note, onInsert }: { lang: Lang; note: Note; onInsert: (text: string) => void }) {
  const el = lang === "el";
  const [withFile, setWithFile] = useState(true);
  const [added, setAdded] = useState<Set<string>>(new Set());
  const noteRef = useRef(note);
  noteRef.current = note;
  const fileLink = note.link?.kind === "file" ? note.link : null;

  return (
    <AiChat
      lang={lang}
      memoryKey={note.id}
      ask={async (question, history) => {
        const n = noteRef.current;
        const file = n.link?.kind === "file" && withFile ? { courseCode: n.link.courseCode, path: n.link.path } : undefined;
        const { text } = await api.noteAi({
          action: "ask",
          question,
          note: { title: n.title, body: stripDrawings(n.body), context: linkContext(n.link, lang) },
          history,
          ...(file ? { file } : {}),
        });
        return text;
      }}
      title={el ? "Ρώτα για τη σημείωση" : "Ask about this note"}
      intro={
        fileLink
          ? el
            ? `Διαβάζει τη σημείωση και το ${fileLink.name}. Οι απαντήσεις μπαίνουν στη σημείωση με ένα πάτημα.`
            : `It reads the note and ${fileLink.name}. Answers go into the note with one tap.`
          : el
            ? "Διαβάζει τη σημείωση. Οι απαντήσεις μπαίνουν στη σημείωση με ένα πάτημα."
            : "It reads the note. Answers go into the note with one tap."
      }
      prompts={
        el
          ? ["Εξήγησέ το απλά", "Τι λείπει από τη σημείωσή μου;", "Δώσε μου ένα παράδειγμα"]
          : ["Explain it simply", "What is missing from my note?", "Give me an example"]
      }
      placeholder={el ? "Ρώτα κάτι για τη σημείωση…" : "Ask something about the note…"}
      busyLabel={
        fileLink && withFile
          ? el
            ? "Διαβάζω τη σημείωση και το αρχείο…"
            : "Reading the note and the file…"
          : el
            ? "Σκέφτομαι…"
            : "Thinking…"
      }
      beforeInput={
        fileLink && (
          <button
            type="button"
            aria-pressed={withFile}
            onClick={() => setWithFile((w) => !w)}
            title={
              withFile
                ? el
                  ? "Πάτα για ερωτήσεις χωρίς το αρχείο"
                  : "Tap to ask without the file"
                : el
                  ? "Πάτα για να διαβάζει και το αρχείο"
                  : "Tap to read the file too"
            }
            className={`mb-2 max-w-full inline-flex items-center gap-1.5 h-7 px-2.5 rounded-lg text-xs cursor-pointer ${
              withFile
                ? "bg-[var(--accent-soft)] text-[var(--accent-text)]"
                : "text-[var(--muted)] border border-[var(--border)] line-through"
            }`}
          >
            <FileText className="w-3.5 h-3.5 shrink-0" />
            <span className="truncate">{fileLink.name}</span>
          </button>
        )
      }
      answerAction={(t) => (
        <button
          type="button"
          disabled={added.has(t.id)}
          onClick={() => {
            onInsert(t.text);
            setAdded((s) => new Set(s).add(t.id));
          }}
          className="inline-flex items-center gap-1.5 h-8 px-2.5 rounded-lg text-xs font-medium text-[var(--muted)] hover:text-[var(--text)] hover:bg-[var(--surface-2)] cursor-pointer disabled:cursor-default disabled:hover:bg-transparent"
        >
          {added.has(t.id) ? <Check className="w-3.5 h-3.5 text-[var(--ok)]" /> : <Plus className="w-3.5 h-3.5" />}
          {added.has(t.id) ? (el ? "Μπήκε στη σημείωση" : "Added to the note") : el ? "Στη σημείωση" : "Add to the note"}
        </button>
      )}
    />
  );
}

/* ------------------------------------------------------------------ */
/* Linking a note: a course file, a deadline or a course               */
/* ------------------------------------------------------------------ */

function LinkPicker({
  lang,
  kind,
  onKind,
  onPick,
  onClose,
  courses,
  assignments,
  starredFiles,
}: {
  lang: Lang;
  kind: NoteLinkKind;
  onKind: (k: NoteLinkKind) => void;
  onPick: (link: NoteLink) => void;
  onClose: () => void;
  courses: Course[];
  assignments: Assignment[];
  starredFiles: StarredFile[];
}) {
  const el = lang === "el";
  const tabs: Array<[NoteLinkKind, string]> = [
    ["file", el ? "Αρχείο" : "File"],
    ["deadline", el ? "Προθεσμία" : "Deadline"],
    ["course", el ? "Μάθημα" : "Course"],
  ];
  return (
    <Modal onClose={onClose} labelledBy="note-link-title" className="h-full sm:h-[min(80vh,720px)] sm:max-w-lg" swipeDownToClose>
      <div aria-hidden className="sm:hidden mx-auto mt-2 h-1 w-10 rounded-full bg-[var(--border)]" />
      <header className="flex items-center gap-3 px-4 sm:px-5 pt-3 sm:pt-4 pb-2">
        <h2 id="note-link-title" className="flex-1 min-w-0 text-base">
          {el ? "Σύνδεση της σημείωσης" : "Link the note"}
        </h2>
        <CloseButton lang={lang} onClick={onClose} />
      </header>
      <div role="tablist" className="flex gap-1 px-3 sm:px-4 border-b border-[var(--border)]">
        {tabs.map(([key, label]) => (
          <button
            key={key}
            role="tab"
            aria-selected={kind === key}
            onClick={() => onKind(key)}
            className={`shrink-0 inline-flex items-center gap-2 px-3 py-2.5 -mb-px border-b-2 text-sm font-medium cursor-pointer ${
              kind === key ? "border-[var(--accent)] text-[var(--text)]" : "border-transparent text-[var(--muted)] hover:text-[var(--text)]"
            }`}
          >
            <LinkIcon kind={key} className="w-4 h-4" />
            {label}
          </button>
        ))}
      </div>
      <div className="flex-1 min-h-0 overflow-y-auto scroll-inside pb-[env(safe-area-inset-bottom)]">
        {kind === "file" && <FileBrowser lang={lang} courses={courses} starredFiles={starredFiles} onPick={onPick} />}
        {kind === "deadline" && <DeadlineChoices lang={lang} assignments={assignments} onPick={onPick} />}
        {kind === "course" && <CourseChoices lang={lang} courses={courses} onPick={onPick} />}
      </div>
    </Modal>
  );
}

const rowClass =
  "w-full flex items-center gap-3 px-4 min-h-12 py-2 text-left hover:bg-[var(--surface-2)] cursor-pointer focus-visible:outline-offset-[-2px]";

function SectionLabel({ children }: { children: React.ReactNode }) {
  return <h3 className="px-4 pt-4 pb-1.5 text-xs font-semibold text-[var(--muted)]">{children}</h3>;
}

/**
 * Highlighted files first (listed without asking eClass), then the student's courses and their
 * folders. Opening a course's folder here is the student's own visit, as in Courses.
 */
export function FileBrowser({
  lang,
  courses,
  starredFiles,
  onPick,
  onCancel,
}: {
  lang: Lang;
  courses: Course[];
  starredFiles: StarredFile[];
  onPick: (link: FileLink) => void;
  onCancel?: () => void;
}) {
  const el = lang === "el";
  const [course, setCourse] = useState<Course | null>(null);
  const [trail, setTrail] = useState<Array<{ path: string; name: string }>>([]);
  const [nodes, setNodes] = useState<DocNode[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const dir = trail.length ? trail[trail.length - 1].path : "/";
  const active = useMemo(() => courses.filter((c) => !c.archived), [courses]);
  const titleOf = (code: string) => courses.find((c) => c.code === code)?.title;

  useEffect(() => {
    if (!course) return;
    let cancelled = false;
    setNodes(null);
    setError(null);
    api
      .documents(course.code, dir)
      .then((r) => !cancelled && setNodes(r.nodes))
      .catch((e: Error) => !cancelled && setError(e.message));
    return () => {
      cancelled = true;
    };
  }, [course, dir, attempt]);

  if (!course) {
    return (
      <div className="pb-4">
        {onCancel && (
          <div className="px-2 pt-2">
            <button
              type="button"
              onClick={onCancel}
              className="inline-flex items-center gap-1 h-9 px-2 rounded-lg text-sm text-[var(--muted)] hover:text-[var(--text)] cursor-pointer"
            >
              <ChevronLeft className="w-4 h-4" />
              {el ? "Πίσω στο αρχείο" : "Back to the file"}
            </button>
          </div>
        )}
        {starredFiles.length > 0 && (
          <>
            <SectionLabel>{el ? "Επισημασμένα αρχεία" : "Highlighted files"}</SectionLabel>
            <ul>
              {starredFiles.slice(0, 12).map((f) => (
                <li key={`${f.courseCode}|${f.path}`}>
                  <button
                    type="button"
                    className={rowClass}
                    onClick={() =>
                      onPick({
                        kind: "file",
                        courseCode: f.courseCode,
                        courseTitle: titleOf(f.courseCode),
                        path: f.path,
                        name: f.name,
                        ...(f.folder ? { folder: f.folder } : {}),
                        ...(f.size !== undefined ? { size: f.size } : {}),
                        ...(f.date ? { date: f.date } : {}),
                      })
                    }
                  >
                    <Star className="w-4 h-4 shrink-0 fill-[var(--star)] text-[var(--star)]" aria-hidden />
                    <span className="min-w-0">
                      <span className="block text-sm font-medium truncate">{f.name}</span>
                      <span className="block text-xs text-[var(--muted)] truncate">
                        {[titleOf(f.courseCode) ?? f.courseCode, f.folder].filter(Boolean).join(" · ")}
                      </span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}
        <SectionLabel>{el ? "Τα μαθήματά σου" : "Your courses"}</SectionLabel>
        {active.length === 0 ? (
          <p className="px-4 py-3 text-sm text-[var(--muted)]">{el ? "Δεν φορτώθηκαν ακόμα μαθήματα." : "No courses loaded yet."}</p>
        ) : (
          <ul>
            {active.map((c) => (
              <li key={c.code}>
                <button
                  type="button"
                  className={rowClass}
                  onClick={() => {
                    setTrail([]);
                    setCourse(c);
                  }}
                >
                  <span aria-hidden className="w-2 h-2 rounded-full shrink-0" style={{ background: courseColor(c.code) }} />
                  <span className="min-w-0 flex-1 text-sm truncate">{c.title}</span>
                  <ChevronRight className="w-4 h-4 shrink-0 text-[var(--muted)]" aria-hidden />
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    );
  }

  const folder = trail.map((t) => t.name).join(" / ");
  return (
    <div className="pb-4">
      <div className="flex items-center gap-1 px-2 pt-2 min-w-0">
        <button
          type="button"
          onClick={() => (trail.length ? setTrail((t) => t.slice(0, -1)) : setCourse(null))}
          aria-label={el ? "Πίσω" : "Back"}
          className="shrink-0 w-9 h-9 rounded-lg inline-flex items-center justify-center text-[var(--muted)] hover:text-[var(--text)] hover:bg-[var(--surface-2)] cursor-pointer"
        >
          <ChevronLeft className="w-4 h-4" />
        </button>
        <div className="min-w-0">
          <p className="text-sm font-medium truncate">{course.title}</p>
          {folder && <p className="text-xs text-[var(--muted)] truncate">{folder}</p>}
        </div>
      </div>
      {error ? (
        <div className="p-4">
          <SectionError lang={lang} detail={error} onRetry={() => setAttempt((n) => n + 1)} />
        </div>
      ) : nodes === null ? (
        <div className="px-4 py-3 space-y-3" aria-hidden>
          {[0, 1, 2, 3].map((i) => (
            <Skeleton key={i} className="h-5 w-3/4" />
          ))}
        </div>
      ) : nodes.length === 0 ? (
        <p className="px-4 py-6 text-sm text-[var(--muted)]">{el ? "Ο φάκελος είναι άδειος." : "This folder is empty."}</p>
      ) : (
        <ul className="mt-1">
          {nodes.map((n) => (
            <li key={n.path}>
              <button
                type="button"
                className={rowClass}
                onClick={() =>
                  n.isDir
                    ? setTrail((t) => [...t, { path: n.path, name: n.name }])
                    : onPick({
                        kind: "file",
                        courseCode: course.code,
                        courseTitle: course.title,
                        path: n.path,
                        name: n.name,
                        ...(folder ? { folder } : {}),
                        ...(n.size !== undefined ? { size: n.size } : {}),
                        ...(n.date ? { date: n.date } : {}),
                      })
                }
              >
                {n.isDir ? (
                  <Folder className="w-4 h-4 shrink-0 text-[var(--muted)]" aria-hidden />
                ) : (
                  <FileText className="w-4 h-4 shrink-0 text-[var(--muted)]" aria-hidden />
                )}
                <span className="min-w-0 flex-1 text-sm truncate">{n.name}</span>
                {n.isDir && <ChevronRight className="w-4 h-4 shrink-0 text-[var(--muted)]" aria-hidden />}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function DeadlineChoices({ lang, assignments, onPick }: { lang: Lang; assignments: Assignment[]; onPick: (link: NoteLink) => void }) {
  const el = lang === "el";
  const now = Date.now();
  const dated = assignments.filter((a) => a.deadline && Number.isFinite(Date.parse(a.deadline)));
  const upcoming = dated
    .filter((a) => Date.parse(a.deadline!) >= now - 86_400_000)
    .sort((a, b) => Date.parse(a.deadline!) - Date.parse(b.deadline!));
  const earlier = dated
    .filter((a) => Date.parse(a.deadline!) < now - 86_400_000 && Date.parse(a.deadline!) > now - 60 * 86_400_000)
    .sort((a, b) => Date.parse(b.deadline!) - Date.parse(a.deadline!));

  const row = (a: Assignment) => (
    <li key={`${a.courseCode}|${a.id}`}>
      <button
        type="button"
        className={rowClass}
        onClick={() =>
          onPick({
            kind: "deadline",
            courseCode: a.courseCode,
            ...(a.courseTitle ? { courseTitle: a.courseTitle } : {}),
            assignmentId: a.id,
            title: a.title,
            ...(a.deadline ? { deadline: a.deadline } : {}),
          })
        }
      >
        <span aria-hidden className="w-2 h-2 rounded-full shrink-0" style={{ background: courseColor(a.courseCode) }} />
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-medium truncate">{a.title}</span>
          <span className="block text-xs text-[var(--muted)] truncate">{a.courseTitle ?? a.courseCode}</span>
        </span>
        <span className="num shrink-0 text-xs text-[var(--muted)]">{relativeDue(a.deadline!, lang)}</span>
      </button>
    </li>
  );

  if (!upcoming.length && !earlier.length) {
    return (
      <p className="px-4 py-8 text-center text-sm text-[var(--muted)]">
        {el ? "Δεν υπάρχουν προθεσμίες αυτή τη στιγμή." : "There are no deadlines right now."}
      </p>
    );
  }
  return (
    <div className="pb-4">
      {upcoming.length > 0 && (
        <>
          <SectionLabel>{el ? "Επόμενες" : "Coming up"}</SectionLabel>
          <ul>{upcoming.map(row)}</ul>
        </>
      )}
      {earlier.length > 0 && (
        <>
          <SectionLabel>{el ? "Πρόσφατες" : "Recent"}</SectionLabel>
          <ul>{earlier.map(row)}</ul>
        </>
      )}
    </div>
  );
}

function CourseChoices({ lang, courses, onPick }: { lang: Lang; courses: Course[]; onPick: (link: NoteLink) => void }) {
  const el = lang === "el";
  const active = courses.filter((c) => !c.archived);
  if (!active.length) {
    return (
      <p className="px-4 py-8 text-center text-sm text-[var(--muted)]">
        {el ? "Δεν φορτώθηκαν ακόμα μαθήματα." : "No courses loaded yet."}
      </p>
    );
  }
  return (
    <ul className="py-2">
      {active.map((c) => (
        <li key={c.code}>
          <button type="button" className={rowClass} onClick={() => onPick({ kind: "course", courseCode: c.code, courseTitle: c.title })}>
            <span aria-hidden className="w-2 h-2 rounded-full shrink-0" style={{ background: courseColor(c.code) }} />
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-medium truncate">{c.title}</span>
              {c.professor && <span className="block text-xs text-[var(--muted)] truncate">{c.professor}</span>}
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}

/* ------------------------------------------------------------------ */
/* A note's reminder: a notification at a time the student picks       */
/* ------------------------------------------------------------------ */

/** "Today 18:00", "Tomorrow 09:00", "Fri 12 Dec, 09:00". */
function reminderShort(iso: string, lang: Lang): string {
  const el = lang === "el";
  const d = new Date(iso);
  const time = d.toLocaleTimeString(localeOf(lang), { hour: "2-digit", minute: "2-digit" });
  const day = (offset: number) => {
    const x = new Date();
    x.setDate(x.getDate() + offset);
    return x.toDateString();
  };
  if (d.toDateString() === day(0)) return `${el ? "Σήμερα" : "Today"} ${time}`;
  if (d.toDateString() === day(1)) return `${el ? "Αύριο" : "Tomorrow"} ${time}`;
  return d.toLocaleString(localeOf(lang), {
    weekday: "short",
    day: "numeric",
    month: "short",
    ...(d.getFullYear() !== new Date().getFullYear() ? { year: "numeric" } : {}),
    hour: "2-digit",
    minute: "2-digit",
  });
}

/** `YYYY-MM-DDTHH:MM` in this device's time, for a datetime-local field. */
function localInput(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

function at(dayOffset: number, hour: number, minute = 0): Date {
  const d = new Date();
  d.setDate(d.getDate() + dayOffset);
  d.setHours(hour, minute, 0, 0);
  return d;
}

function NoteReminder({
  lang,
  remindAt,
  pushOn,
  onChange,
}: {
  lang: Lang;
  remindAt: string | undefined;
  pushOn: boolean;
  onChange: (remindAt: string | null) => void;
}) {
  const el = lang === "el";
  const [open, setOpen] = useState(false);
  const [custom, setCustom] = useState("");
  const boxRef = useRef<HTMLDivElement>(null);
  const past = remindAt ? Date.parse(remindAt) <= Date.now() : false;

  useEffect(() => {
    if (!open) return;
    setCustom(localInput(remindAt && !past ? new Date(remindAt) : at(1, 9)));
    const onDown = (e: PointerEvent) => {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("pointerdown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      window.removeEventListener("keydown", onKey);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const set = (d: Date) => {
    setOpen(false);
    onChange(d.toISOString());
  };

  const now = new Date();
  const inHour = new Date(Math.ceil((now.getTime() + 3_600_000) / 300_000) * 300_000);
  const daysToMonday = ((8 - now.getDay()) % 7) || 7;
  const quick: Array<[string, Date]> = [
    [el ? "Σε 1 ώρα" : "In 1 hour", inHour],
    ...(now.getHours() < 19 ? ([[el ? "Απόψε, 20:00" : "This evening, 20:00", at(0, 20)]] as Array<[string, Date]>) : []),
    [el ? "Αύριο, 09:00" : "Tomorrow, 09:00", at(1, 9)],
    [el ? "Δευτέρα, 09:00" : "Monday, 09:00", at(daysToMonday, 9)],
  ];
  const customValid = Boolean(custom) && Date.parse(custom) > Date.now();

  return (
    <div ref={boxRef} className="relative mt-1.5 flex items-center gap-1 min-w-0">
      {remindAt ? (
        <>
          <button
            type="button"
            onClick={() => setOpen((o) => !o)}
            aria-expanded={open}
            title={el ? "Αλλαγή υπενθύμισης" : "Change the reminder"}
            className={`min-w-0 inline-flex items-center gap-2 h-8 pl-2.5 pr-3 rounded-lg border text-sm cursor-pointer ${
              past
                ? "border-[var(--border)] text-[var(--muted)] hover:bg-[var(--surface-2)]"
                : "border-[var(--accent)]/40 bg-[var(--accent-soft)] text-[var(--accent-text)] hover:border-[var(--accent)]"
            }`}
          >
            <BellRing className="w-4 h-4 shrink-0" aria-hidden />
            <span className="min-w-0 truncate">
              {past ? (el ? "Υπενθυμίστηκε " : "Reminded ") : ""}
              {reminderShort(remindAt, lang)}
            </span>
          </button>
          <button
            type="button"
            onClick={() => onChange(null)}
            aria-label={el ? "Αφαίρεση υπενθύμισης" : "Remove the reminder"}
            title={el ? "Αφαίρεση υπενθύμισης" : "Remove the reminder"}
            className="shrink-0 w-8 h-8 rounded-lg inline-flex items-center justify-center text-[var(--muted)] hover:text-[var(--text)] hover:bg-[var(--surface-2)] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </>
      ) : (
        <button
          type="button"
          onClick={() => setOpen((o) => !o)}
          aria-expanded={open}
          className="inline-flex items-center gap-1.5 h-8 px-2.5 -ml-1 rounded-lg text-sm text-[var(--muted)] hover:text-[var(--text)] hover:bg-[var(--surface-2)] cursor-pointer"
        >
          <Bell className="w-4 h-4" aria-hidden />
          {el ? "Υπενθύμιση" : "Remind me"}
        </button>
      )}

      {open && (
        <div
          role="dialog"
          aria-label={el ? "Υπενθύμιση" : "Reminder"}
          className="enter origin-top-left absolute left-0 top-full mt-1 z-30 w-72 max-w-[calc(100vw-2rem)] p-1.5 rounded-2xl border border-[var(--border)] bg-[var(--surface)] shadow-lg shadow-black/10"
        >
          {quick.map(([label, d]) => (
            <button
              key={label}
              type="button"
              onClick={() => set(d)}
              className="w-full flex items-center justify-between gap-3 min-h-10 px-3 rounded-xl text-sm text-left hover:bg-[var(--surface-2)] cursor-pointer"
            >
              <span>{label}</span>
              <span className="text-xs text-[var(--muted)]">{reminderShort(d.toISOString(), lang)}</span>
            </button>
          ))}
          <form
            className="mt-1 pt-2 px-1.5 pb-1 border-t border-[var(--border)] flex items-center gap-1.5"
            onSubmit={(e) => {
              e.preventDefault();
              if (customValid) set(new Date(custom));
            }}
          >
            <input
              type="datetime-local"
              value={custom}
              min={localInput(new Date())}
              onChange={(e) => setCustom(e.target.value)}
              aria-label={el ? "Ημέρα και ώρα" : "Day and time"}
              className="flex-1 min-w-0 h-9 px-2 rounded-lg border border-[var(--border)] bg-[var(--surface)] text-sm outline-none focus:border-[var(--accent)]"
            />
            <button
              type="submit"
              disabled={!customValid}
              className="shrink-0 h-9 px-3 rounded-lg text-sm font-medium bg-[var(--accent)] text-[var(--on-accent)] hover:bg-[var(--accent-hover)] cursor-pointer disabled:opacity-50 disabled:cursor-default"
            >
              {el ? "Ορισμός" : "Set"}
            </button>
          </form>
          {!pushOn && (
            <p className="px-3 pt-1.5 pb-1 text-xs text-[var(--muted)]">
              {el
                ? "Θα φανεί στις Ειδοποιήσεις. Για να έρθει και στο κινητό με την εφαρμογή κλειστή, άνοιξε τις ειδοποιήσεις στις Ρυθμίσεις."
                : "It will show in Notifications. To get it on your phone with the app closed, turn on notifications in Settings."}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
