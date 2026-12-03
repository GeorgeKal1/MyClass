import { NOTE_LIMITS, type Note, type NoteLink, type NotificationItem } from "@myclass/shared";
import { randomId } from "./crypto.js";
import { users, type UserRecord } from "./store.js";

/* ------------------------------------------------------------------ */
/* Notes written on the server: by the assistant, and their reminders  */
/* ------------------------------------------------------------------ */

/** Thrown when a note can't be kept (too many, too much); the message is for the student. */
export class NoteLimitError extends Error {
  constructor(
    message: string,
    readonly code: "notes_full" | "notes_storage_full",
  ) {
    super(message);
  }
}

/** The words of a note's text, without the places of its drawings. */
export function noteWords(body: string): string {
  return body.replace(/￼[A-Za-z0-9_-]{1,64}￼/g, "").replace(/￼/g, "");
}

/** What the app shows as the note's name. */
export function noteName(n: Note): string {
  const first = noteWords(n.body).trim().split("\n")[0]?.trim().slice(0, 120);
  if (n.title.trim()) return n.title.trim();
  if (first) return first;
  if (n.link) return n.link.kind === "file" ? n.link.name : n.link.kind === "deadline" ? n.link.title : n.link.courseTitle || n.link.courseCode;
  return "Note";
}

/** Throws unless `next` fits next to the student's other notes. */
export function assertNoteFits(user: UserRecord, next: Note): void {
  const el = user.settings.language === "el";
  const notes = user.notes ?? [];
  const isNew = !notes.some((n) => n.id === next.id);
  if (isNew && notes.length >= NOTE_LIMITS.count) {
    throw new NoteLimitError(
      el
        ? `Έχεις ήδη ${NOTE_LIMITS.count} σημειώσεις. Σβήσε κάποιες παλιές για να γράψεις νέες.`
        : `You already have ${NOTE_LIMITS.count} notes. Delete some old ones to add new ones.`,
      "notes_full",
    );
  }
  const others = notes.filter((n) => n.id !== next.id);
  if (JSON.stringify(others).length + JSON.stringify(next).length > NOTE_LIMITS.totalBytes) {
    throw new NoteLimitError(
      el
        ? "Ο χώρος των σημειώσεών σου γέμισε. Σβήσε παλιές σημειώσεις ή σχέδια για να αποθηκευτεί αυτή."
        : "Your notes storage is full. Delete old notes or sketches so this one can be saved.",
      "notes_storage_full",
    );
  }
}

/** A new note from the assistant. */
export function addNote(user: UserRecord, input: { title: string; body: string; link?: NoteLink; remindAt?: string }): Note {
  const now = new Date().toISOString();
  const note: Note = {
    id: `a${randomId(12)}`,
    title: input.title.trim().slice(0, NOTE_LIMITS.title),
    body: input.body.trim().slice(0, NOTE_LIMITS.body),
    byAssistant: true,
    createdAt: now,
    updatedAt: now,
  };
  if (input.link) note.link = input.link;
  if (input.remindAt) note.remindAt = input.remindAt;
  assertNoteFits(user, note);
  users.update(user.id, (rec) => {
    rec.notes = [...(rec.notes ?? []), note];
  });
  return note;
}

/** A change the assistant makes to one of the student's notes. */
export function changeNote(
  user: UserRecord,
  id: string,
  change: { title?: string; append?: string; remindAt?: string | null },
): Note | null {
  const prev = (user.notes ?? []).find((n) => n.id === id);
  if (!prev) return null;
  const next: Note = { ...prev, updatedAt: new Date().toISOString() };
  if (change.title?.trim()) next.title = change.title.trim().slice(0, NOTE_LIMITS.title);
  if (change.append?.trim()) {
    next.body = `${prev.body.trimEnd()}${prev.body.trim() ? "\n\n" : ""}${change.append.trim()}`.slice(0, NOTE_LIMITS.body);
  }
  if (change.remindAt === null) {
    delete next.remindAt;
    delete next.reminded;
  } else if (change.remindAt) {
    next.remindAt = change.remindAt;
  }
  assertNoteFits(user, next);
  users.update(user.id, (rec) => {
    rec.notes = (rec.notes ?? []).map((n) => (n.id === id ? next : n));
  });
  return next;
}

/* ---- Reminders ---- */

/** A reminder found this late (the server was asleep) is still sent; older ones are let go quietly. */
const LATE_LIMIT_MS = 12 * 3_600_000;

function formatWhen(iso: string, lang: "el" | "en"): string {
  return new Date(iso).toLocaleString(lang === "el" ? "el-GR" : "en-GB", {
    timeZone: "Europe/Athens",
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
}

/** Notes whose reminder time has come: the notification for each, and whether it is too late to send. */
export function dueNoteReminders(user: UserRecord, now = Date.now()): Array<{ note: Note; item: NotificationItem | null }> {
  const lang = user.settings.language;
  const out: Array<{ note: Note; item: NotificationItem | null }> = [];
  for (const n of user.notes ?? []) {
    if (!n.remindAt || n.reminded === n.remindAt) continue;
    const at = Date.parse(n.remindAt);
    if (!Number.isFinite(at) || at > now) continue;
    if (now - at > LATE_LIMIT_MS) {
      out.push({ note: n, item: null });
      continue;
    }
    const words = noteWords(n.body).replace(/\s+/g, " ").trim();
    const name = noteName(n);
    const rest = n.title.trim() ? words : words.slice(name.length).trim();
    const about = n.link ? (n.link.courseTitle || n.link.courseCode) : "";
    out.push({
      note: n,
      item: {
        id: `reminder-${randomId(6)}`,
        kind: "reminder",
        title: `${lang === "el" ? "Υπενθύμιση" : "Reminder"}: ${name}`,
        body: [rest.slice(0, 160), about, formatWhen(n.remindAt, lang)].filter(Boolean).join(" · "),
        ...(n.link ? { courseCode: n.link.courseCode, courseTitle: n.link.courseTitle } : {}),
        date: new Date(now).toISOString(),
        read: false,
        route: `/notes?note=${encodeURIComponent(n.id)}`,
      },
    });
  }
  return out;
}

/** Every account's note reminders that are due (the poller's minute tick). */
export async function sendNoteReminders(
  emit: (user: UserRecord, item: NotificationItem) => Promise<void>,
  now = Date.now(),
): Promise<void> {
  for (const raw of users.all()) {
    if (!raw.notes?.some((n) => n.remindAt && n.reminded !== n.remindAt)) continue;
    const u = users.get(raw.id);
    if (!u) continue;
    const due = dueNoteReminders(u, now);
    if (!due.length) continue;
    const sent = new Map(due.map((d) => [d.note.id, d.note.remindAt]));
    // Marked first, so a slow push never sends one twice
    users.update(u.id, (rec) => {
      for (const n of rec.notes ?? []) if (sent.has(n.id) && n.remindAt === sent.get(n.id)) n.reminded = n.remindAt;
    });
    for (const { item } of due) if (item) await emit(u, item);
  }
}
