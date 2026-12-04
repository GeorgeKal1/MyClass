import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import type { ChatMessage } from "@myclass/shared";

// The store and env read these at import time: a throwaway data folder, Greek time like the server
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "myclass-test-"));
process.env.TZ = "Europe/Athens";

type Store = typeof import("../src/store.js");
type Chat = typeof import("../src/chat.js");
type Notes = typeof import("../src/notes.js");
type Ai = typeof import("../src/ai.js");
let store: Store;
let chat: Chat;
let notes: Notes;
let ai: Ai;

beforeAll(async () => {
  store = await import("../src/store.js");
  chat = await import("../src/chat.js");
  notes = await import("../src/notes.js");
  ai = await import("../src/ai.js");
});

function makeUser(id: string) {
  const u = store.newUser(id, "unipi", id);
  store.users.upsert(u);
  return store.users.get(id)!;
}

const msg = (role: "user" | "assistant", text: string, at: string): ChatMessage => ({ id: `${role}-${at}`, role, text, createdAt: at });

describe("chats", () => {
  it("turns the one conversation of an older record into its first chat", () => {
    const u = store.newUser("old-chat", "unipi", "old-chat");
    delete u.chat.threads;
    u.chat.messages = [msg("user", "Πότε είναι η εξέταση στα Μαθηματικά;", "2026-11-20T10:00:00.000Z"), msg("assistant", "Στις 20/1.", "2026-11-20T10:00:05.000Z")];
    store.users.upsert(u);
    const read = store.users.get("old-chat")!;
    expect(read.chat.messages).toEqual([]);
    expect(read.chat.threads).toHaveLength(1);
    expect(read.chat.threads![0]).toMatchObject({ title: "Πότε είναι η εξέταση στα Μαθηματικά;", updatedAt: "2026-11-20T10:00:05.000Z" });
    expect(read.chat.threads![0].messages).toHaveLength(2);
  });

  it("names a chat from its first question, cut at a word", () => {
    expect(store.chatTitleFrom("  short  question ")).toBe("short question");
    const long = "Can you explain the difference between a process and a thread in operating systems please";
    const title = store.chatTitleFrom(long);
    expect(title.endsWith("…")).toBe(true);
    expect(title.length).toBeLessThanOrEqual(61);
    expect(long.startsWith(title.slice(0, -1))).toBe(true);
  });

  it("keeps attached files once each and refuses a note that does not exist", () => {
    const u = makeUser("files-a");
    const files = chat.resolveFiles(u, [
      { kind: "course", courseCode: "ABC", path: "/a.pdf", name: "a.pdf" },
      { kind: "course", courseCode: "ABC", path: "/a.pdf", name: "a.pdf" },
    ]);
    expect(files).toHaveLength(1);
    expect(() => chat.resolveFiles(u, [{ kind: "note", noteId: "missing-note-id" }])).toThrow(chat.ChatInputError);
  });

  it("keeps a device file's text and lets it go once no chat uses it", () => {
    const u = makeUser("files-b");
    const up = chat.saveUpload(u, "notes.txt", "Lecture 3: recursion and induction", undefined);
    expect(up).toMatchObject({ kind: "upload", name: "notes.txt" });
    const t = chat.createThread(u, "", chat.resolveFiles(u, [{ kind: "upload", id: up.id }]));
    expect(store.users.get(u.id)!.chat.uploads?.[up.id]?.text).toContain("recursion");
    chat.deleteThread(u, t.id);
    // Not attached any more, but younger than an hour: kept a little longer
    expect(store.users.get(u.id)!.chat.uploads?.[up.id]).toBeDefined();
    expect(() => chat.saveUpload(u, "empty.txt", "   ", undefined)).toThrow(chat.ChatInputError);
  });

  it("finds what was said in other chats", () => {
    const u = makeUser("search-a");
    const a = chat.createThread(u, "Exams");
    const b = chat.createThread(u, "Now");
    store.users.update(u.id, () => {
      a.messages.push(msg("user", "Η εξέταση της Ανάλυσης είναι στις 20 Ιανουαρίου", "2026-11-01T10:00:00.000Z"));
      b.messages.push(msg("user", "Τι έχω αύριο;", "2026-12-01T10:00:00.000Z"));
    });
    const hits = chat.searchChats(store.users.get(u.id)!, "αναλυση εξεταση", b.id);
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({ chat: "Exams", who: "student" });
    expect(chat.searchChats(store.users.get(u.id)!, "Ανάλυση", a.id)).toHaveLength(0);
  });

  it("finds chats by what was said inside them, for the list's search", () => {
    const u = makeUser("search-b");
    const a = chat.createThread(u, "Γεια");
    const b = chat.createThread(u, "Πλάνο");
    store.users.update(u.id, () => {
      a.messages.push(msg("user", "Πώς κάνω normalization σε 3NF;", "2026-11-01T10:00:00.000Z"));
      b.messages.push(msg("user", "Φτιάξε πλάνο διαβάσματος", "2026-12-01T10:00:00.000Z"));
    });
    const read = store.users.get(u.id)!;
    expect(chat.searchThreadIds(read, "NORMALIZATION")).toEqual([a.id]);
    expect(chat.searchThreadIds(read, "πλανο")).toEqual([b.id]);
    expect(chat.searchThreadIds(read, "x")).toEqual([]);
  });

  it("names a chat once it has an answer, again once if it began with a greeting, never after the student renamed it", () => {
    const u = makeUser("titles-a");
    const t = chat.createThread(u, "γεια");
    expect(ai.wantsChatTitle(t)).toBe(false);
    t.messages.push(msg("user", "γεια", "2026-12-01T10:00:00.000Z"), msg("assistant", "Γεια σου!", "2026-12-01T10:00:02.000Z"));
    expect(ai.wantsChatTitle(t)).toBe(true);
    t.titleBy = "ai";
    t.titledAt = 2;
    expect(ai.wantsChatTitle(t)).toBe(false);
    t.messages.push(msg("user", "Τι προθεσμίες έχω;", "2026-12-01T10:01:00.000Z"), msg("assistant", "Δύο.", "2026-12-01T10:01:02.000Z"));
    expect(ai.wantsChatTitle(t)).toBe(true);
    t.titledAt = 4;
    expect(ai.wantsChatTitle(t)).toBe(false);
    chat.patchThread(u, t.id, { title: "Δικό μου όνομα" });
    const read = chat.findThread(store.users.get(u.id)!, t.id)!;
    expect(read).toMatchObject({ title: "Δικό μου όνομα", titleBy: "student" });
    expect(ai.wantsChatTitle(read)).toBe(false);
  });

  it("cleans the titles and the writing style the AI sends back", () => {
    expect(ai.cleanChatTitle(' "Προθεσμίες εβδομάδας." ')).toBe("Προθεσμίες εβδομάδας");
    expect(ai.cleanChatTitle("«Normalization στις ΒΔ»")).toBe("Normalization στις ΒΔ");
    expect(ai.cleanChatTitle(42)).toBe("");
    expect(ai.cleanStyleText("- Writes Greeklish\n* Very short messages\n\n• Informal")).toBe(
      "- Writes Greeklish\n- Very short messages\n- Informal",
    );
    expect(ai.cleanStyleText(null)).toBe("");
  });

  it("learns how the student writes after a few messages, and only from new ones once forgotten", () => {
    const u = makeUser("style-a");
    expect(ai.wantsStyleUpdate(u, 3)).toBe(false);
    expect(ai.wantsStyleUpdate(u, 4)).toBe(true);
    store.users.update(u.id, (rec) => {
      rec.chat.style = { text: "- Informal", at: "2026-12-01T10:00:00.000Z", basis: 4 };
    });
    const read = store.users.get(u.id)!;
    expect(chat.styleOf(read)).toEqual({ text: "- Informal", at: "2026-12-01T10:00:00.000Z" });
    expect(ai.wantsStyleUpdate(read, 11)).toBe(false);
    expect(ai.wantsStyleUpdate(read, 12)).toBe(true);
    chat.forgetStyle(read);
    expect(chat.styleOf(store.users.get(u.id)!)).toBeUndefined();
  });

  it("remembers a fact once and forgets it", () => {
    const u = makeUser("memory-a");
    const m = chat.remember(u, "Prefers short answers in English");
    chat.remember(u, "prefers short answers in english");
    expect(chat.memoryOf(u)).toHaveLength(1);
    expect(chat.forget(u, m!.id)).toBe(true);
    expect(chat.memoryOf(u)).toHaveLength(0);
  });
});

describe("note reminders", () => {
  it("reads a Greek local time", () => {
    expect(ai.parseRemindAt("2026-12-05 09:00")).toBe("2026-12-05T07:00:00.000Z");
    expect(ai.parseRemindAt("2026-07-05T09:30")).toBe("2026-07-05T06:30:00.000Z");
    expect(ai.parseRemindAt("2026-12-05T09:00:00Z")).toBe("2026-12-05T09:00:00.000Z");
    expect(ai.parseRemindAt("next friday")).toBeNull();
  });

  it("sends a due reminder once, and again only when its time changes", async () => {
    const u = makeUser("remind-a");
    const due = "2026-12-05T07:00:00.000Z";
    const note = notes.addNote(u, { title: "Dentist", body: "Bring the papers", remindAt: due });
    expect(note.byAssistant).toBe(true);
    const at = Date.parse(due);
    expect(notes.dueNoteReminders(store.users.get(u.id)!, at - 60_000)).toHaveLength(0);

    const sent: string[] = [];
    await notes.sendNoteReminders(async (_user, item) => void sent.push(`${item.kind}|${item.title}|${item.route}`), at + 30_000);
    expect(sent).toEqual([`reminder|Υπενθύμιση: Dentist|/notes?note=${note.id}`]);
    await notes.sendNoteReminders(async (_user, item) => void sent.push(item.title), at + 90_000);
    expect(sent).toHaveLength(1);

    notes.changeNote(store.users.get(u.id)!, note.id, { remindAt: "2026-12-06T07:00:00.000Z" });
    await notes.sendNoteReminders(async (_user, item) => void sent.push(item.title), Date.parse("2026-12-06T07:00:30.000Z"));
    expect(sent).toHaveLength(2);
  });

  it("lets a reminder missed by more than half a day go without a notification", async () => {
    const u = makeUser("remind-b");
    const note = notes.addNote(u, { title: "Old", body: "", remindAt: "2026-12-01T07:00:00.000Z" });
    const sent: string[] = [];
    await notes.sendNoteReminders(async (_user, item) => void sent.push(item.title), Date.parse("2026-12-03T07:00:00.000Z"));
    expect(sent).toEqual([]);
    expect(store.users.get(u.id)!.notes!.find((n) => n.id === note.id)!.reminded).toBe(note.remindAt);
  });
});
