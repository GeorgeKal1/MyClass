import {
  CHAT_LIMITS,
  type ChatFile,
  type ChatFileInput,
  type ChatMemoryItem,
  type ChatStyle,
  type ChatThread,
  type ChatThreadSummary,
} from "@myclass/shared";
import { randomId } from "./crypto.js";
import { prepareDocumentForAi } from "./doctext.js";
import { noteName } from "./notes.js";
import { chatTitleFrom, users, type ChatThreadRecord, type UserRecord } from "./store.js";

/* ------------------------------------------------------------------ */
/* The student's chats with the assistant, its memory and their files  */
/* ------------------------------------------------------------------ */

export class ChatInputError extends Error {}

export function threadsOf(user: UserRecord): ChatThreadRecord[] {
  return user.chat.threads ?? [];
}

export function findThread(user: UserRecord, id: string | undefined): ChatThreadRecord | undefined {
  return id ? threadsOf(user).find((t) => t.id === id) : undefined;
}

export function summaryOf(t: ChatThreadRecord): ChatThreadSummary {
  const last = t.messages[t.messages.length - 1];
  return {
    id: t.id,
    title: t.title,
    createdAt: t.createdAt,
    updatedAt: t.updatedAt,
    count: t.messages.length,
    files: t.files,
    ...(last ? { preview: last.text.replace(/\s+/g, " ").trim().slice(0, 140) } : {}),
  };
}

export function fullThread(t: ChatThreadRecord): ChatThread {
  return { ...summaryOf(t), messages: t.messages };
}

/** Newest first. */
export function threadList(user: UserRecord): ChatThreadSummary[] {
  return [...threadsOf(user)].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).map(summaryOf);
}

/** Uploads no chat points at any more are dropped, and the oldest go when they take too much room. */
function tidyUploads(rec: UserRecord) {
  const uploads = rec.chat.uploads ?? {};
  const used = new Set<string>();
  for (const t of rec.chat.threads ?? []) for (const f of t.files) if (f.kind === "upload") used.add(f.id);
  const hour = 3_600_000;
  let total = 0;
  const keep = Object.entries(uploads)
    // An upload not attached yet gets an hour to be
    .filter(([id, u]) => used.has(id) || Date.now() - Date.parse(u.at) < hour)
    .sort((a, b) => b[1].at.localeCompare(a[1].at))
    .filter(([, u]) => (total += u.text.length) <= CHAT_LIMITS.uploadsTotalChars);
  rec.chat.uploads = Object.fromEntries(keep);
}

/** Room for one more chat: chats never written in (after an hour) and then the oldest are let go. */
function makeRoom(rec: UserRecord) {
  const list = rec.chat.threads ?? [];
  const now = Date.now();
  let next = list.filter((t) => t.messages.length > 0 || now - Date.parse(t.createdAt) < 3_600_000);
  if (next.length >= CHAT_LIMITS.threads) {
    next = [...next].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, CHAT_LIMITS.threads - 1);
  }
  rec.chat.threads = next;
}

/** Turns what the app sent into stored attachments (a note's title and an upload's size are looked up). */
export function resolveFiles(user: UserRecord, inputs: ChatFileInput[], previous: ChatFile[] = []): ChatFile[] {
  const el = user.settings.language === "el";
  const out: ChatFile[] = [];
  for (const f of inputs.slice(0, CHAT_LIMITS.filesPerThread)) {
    if (f.kind === "course") {
      const same = previous.find((p) => p.kind === "course" && p.courseCode === f.courseCode && p.path === f.path);
      out.push(same ?? { kind: "course", id: randomId(6), courseCode: f.courseCode, courseTitle: f.courseTitle, path: f.path, name: f.name });
    } else if (f.kind === "note") {
      const note = (user.notes ?? []).find((n) => n.id === f.noteId);
      if (!note) throw new ChatInputError(el ? "Η σημείωση δεν βρέθηκε." : "That note was not found.");
      const same = previous.find((p) => p.kind === "note" && p.noteId === f.noteId);
      out.push({ kind: "note", id: same?.id ?? randomId(6), noteId: note.id, title: noteName(note) });
    } else {
      const up = user.chat.uploads?.[f.id];
      if (!up) throw new ChatInputError(el ? "Το αρχείο δεν είναι πια στον διακομιστή. Πρόσθεσέ το ξανά." : "That file is no longer on the server. Add it again.");
      out.push({ kind: "upload", id: f.id, name: up.name, chars: up.text.length });
    }
  }
  // The same thing twice is kept once
  const seen = new Set<string>();
  return out.filter((f) => {
    const key = f.kind === "course" ? `c|${f.courseCode}|${f.path}` : f.kind === "note" ? `n|${f.noteId}` : `u|${f.id}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function createThread(user: UserRecord, title: string, files: ChatFile[] = []): ChatThreadRecord {
  const now = new Date().toISOString();
  const t: ChatThreadRecord = { id: `t${randomId(9)}`, title: chatTitleFrom(title), createdAt: now, updatedAt: now, messages: [], files };
  users.update(user.id, (rec) => {
    makeRoom(rec);
    rec.chat.threads = [...(rec.chat.threads ?? []), t];
    tidyUploads(rec);
  });
  return t;
}

export function patchThread(user: UserRecord, id: string, patch: { title?: string; files?: ChatFile[] }): ChatThreadRecord | undefined {
  let found: ChatThreadRecord | undefined;
  users.update(user.id, (rec) => {
    found = rec.chat.threads?.find((t) => t.id === id);
    if (!found) return;
    if (patch.title) {
      // A name the student gave stays: the assistant no longer renames the chat
      found.title = patch.title;
      found.titleBy = "student";
    }
    if (patch.files) found.files = patch.files;
    tidyUploads(rec);
  });
  return found;
}

export function deleteThread(user: UserRecord, id: string) {
  users.update(user.id, (rec) => {
    rec.chat.threads = (rec.chat.threads ?? []).filter((t) => t.id !== id);
    tidyUploads(rec);
  });
}

/** Keeps a chat's messages within bounds after a turn. */
export function trimThread(t: ChatThreadRecord) {
  if (t.messages.length > CHAT_LIMITS.messagesPerThread) t.messages = t.messages.slice(-CHAT_LIMITS.messagesPerThread);
}

/* ---- Files from the student's device ---- */

/** Keeps the text of a device file for chats; Office files arrive as bytes and are read here. */
export function saveUpload(user: UserRecord, name: string, text: string | undefined, dataBase64: string | undefined): ChatFile {
  const el = user.settings.language === "el";
  let body = text ?? "";
  if (dataBase64) {
    const data = Buffer.from(dataBase64, "base64");
    if (data.length > CHAT_LIMITS.uploadBytes) throw new ChatInputError(el ? "Το αρχείο είναι πολύ μεγάλο." : "The file is too large.");
    const prepared = prepareDocumentForAi(name, "application/octet-stream", data, user.settings.language);
    if (prepared.kind === "unsupported") throw new ChatInputError(prepared.reason);
    if (prepared.kind !== "text") {
      throw new ChatInputError(el ? "Αυτό το είδος αρχείου δεν διαβάζεται εδώ." : "This kind of file can't be read here.");
    }
    body = prepared.text;
  }
  body = body.replace(/\r\n/g, "\n").replace(/[ \t]+\n/g, "\n").replace(/\n{4,}/g, "\n\n\n").trim();
  if (!body) {
    throw new ChatInputError(
      el ? "Δεν βρέθηκε κείμενο στο αρχείο (ίσως είναι σκαναρισμένο)." : "No text was found in the file (it may be a scan).",
    );
  }
  const clipped = body.length > CHAT_LIMITS.uploadChars;
  if (clipped) body = `${body.slice(0, CHAT_LIMITS.uploadChars)}\n[…]`;
  const id = `u${randomId(9)}`;
  users.update(user.id, (rec) => {
    rec.chat.uploads = { ...(rec.chat.uploads ?? {}), [id]: { name: name.slice(0, 400), text: body, at: new Date().toISOString() } };
    tidyUploads(rec);
  });
  return { kind: "upload", id, name: name.slice(0, 400), chars: body.length };
}

/* ---- Memory ---- */

export function memoryOf(user: UserRecord): ChatMemoryItem[] {
  return user.chat.memory ?? [];
}

/** Keeps a fact (the oldest goes when there are too many); the same fact twice is kept once. */
export function remember(user: UserRecord, text: string): ChatMemoryItem | null {
  const fact = text.replace(/\s+/g, " ").trim().slice(0, CHAT_LIMITS.memoryChars);
  if (!fact) return null;
  const fold = (s: string) => s.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLocaleLowerCase("el");
  const existing = memoryOf(user).find((m) => fold(m.text) === fold(fact));
  if (existing) return existing;
  const item: ChatMemoryItem = { id: `m${randomId(5)}`, text: fact, createdAt: new Date().toISOString() };
  users.update(user.id, (rec) => {
    rec.chat.memory = [...(rec.chat.memory ?? []), item].slice(-CHAT_LIMITS.memory);
  });
  return item;
}

export function forget(user: UserRecord, id: string | null): boolean {
  const before = memoryOf(user).length;
  users.update(user.id, (rec) => {
    rec.chat.memory = id === null ? [] : (rec.chat.memory ?? []).filter((m) => m.id !== id);
  });
  return memoryOf(user).length < before;
}

/* ---- How the student writes ---- */

export function styleOf(user: UserRecord): ChatStyle | undefined {
  const s = user.chat.style;
  return s?.text ? { text: s.text, at: s.at } : undefined;
}

/** Forgets how the student writes: it is learned again, only from messages written after this. */
export function forgetStyle(user: UserRecord) {
  const basis = studentMessages(user).length;
  users.update(user.id, (rec) => {
    rec.chat.style = { text: "", at: new Date().toISOString(), basis };
  });
}

/** The student's own messages, newest last (what their way of writing is learned from). */
export function studentMessages(user: UserRecord): Array<{ text: string; at: string }> {
  return threadsOf(user)
    .flatMap((t) => t.messages.filter((m) => m.role === "user" && m.text.trim()).map((m) => ({ text: m.text, at: m.createdAt })))
    .sort((a, b) => a.at.localeCompare(b.at));
}

/* ---- Searching earlier chats ---- */

/** Chats with a message containing every word of `query` (the chat list's search). */
export function searchThreadIds(user: UserRecord, query: string): string[] {
  const words = fold(query)
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length >= 2);
  if (!words.length) return [];
  return threadsOf(user)
    .filter((t) => {
      const all = fold([t.title, ...t.messages.map((m) => m.text)].join(" "));
      return words.every((w) => all.includes(w));
    })
    .map((t) => t.id);
}

const fold = (s: string) => s.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLocaleLowerCase("el").replace(/ς/g, "σ");

/** What was said in the student's other chats about `query` (each word must appear). */
export function searchChats(user: UserRecord, query: string, exceptId?: string) {
  const words = fold(query)
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length >= 2);
  if (!words.length) return [];
  const hits: Array<{ chat: string; date: string; who: "student" | "assistant"; text: string }> = [];
  const threads = [...threadsOf(user)].filter((t) => t.id !== exceptId).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  for (const t of threads) {
    for (const m of t.messages) {
      const f = fold(m.text);
      if (!words.every((w) => f.includes(w))) continue;
      const at = Math.max(0, f.indexOf(words[0]) - 150);
      hits.push({
        chat: t.title,
        date: m.createdAt.slice(0, 10),
        who: m.role === "user" ? "student" : "assistant",
        text: `${at > 0 ? "…" : ""}${m.text.slice(at, at + 500)}`,
      });
      if (hits.length >= 10) return hits;
    }
  }
  return hits;
}
