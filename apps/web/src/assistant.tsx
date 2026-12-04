import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  BellRing,
  Brain,
  Check,
  FileText,
  History,
  MessageSquare,
  MessageSquarePlus,
  NotebookPen,
  PenLine,
  Paperclip,
  RefreshCw,
  Search,
  Send,
  Smartphone,
  Trash2,
  X,
} from "lucide-react";
import {
  CHAT_LIMITS,
  type ChatFile,
  type ChatFileInput,
  type ChatMemoryItem,
  type ChatMessage,
  type ChatStyle,
  type ChatThreadSummary,
  type Course,
  type Lang,
  type Note,
  type StarredFile,
} from "@myclass/shared";
import { api } from "./api";
import { t, type DictKey } from "./i18n";
import { AiBot, DrawCheck, setAiMood } from "./motion";
import { courseColor, IconButton } from "./ui";
import { CloseButton, Modal } from "./docviewer";
import { FileBrowser, foldText, noteTitle } from "./notes";
import { motionReduced } from "./gestures";
import { ActionSheet, useLongPress } from "./press";

/* ================================================================== */
/* The assistant: saved chats, files attached to a chat, what it keeps */
/* about the student, and the notes it writes                          */
/* ================================================================== */

type AssistantStep = {
  id: number;
  name: string;
  status: "running" | "done" | "failed";
  count?: number;
  item?: string;
};

/** "ΑΝΑΛΥΣΗ Ι", "3 results", or "nothing found" after a finished step. */
function stepDetail(st: AssistantStep, lang: Lang): string {
  const el = lang === "el";
  if (st.status === "failed") return el ? "δεν βρέθηκε" : "nothing found";
  if (st.item) return st.item;
  if (st.count === undefined) return "";
  if (st.count === 0) return el ? "τίποτα" : "none";
  return el ? `${st.count} ${st.count === 1 ? "αποτέλεσμα" : "αποτελέσματα"}` : `${st.count} ${st.count === 1 ? "result" : "results"}`;
}

const CURRENT_KEY = "myclass.chat.current";
const localeOf = (lang: Lang) => (lang === "el" ? "el-GR" : "en-GB");

function readCurrent(): string | null {
  try {
    return localStorage.getItem(CURRENT_KEY);
  } catch {
    return null;
  }
}
function writeCurrent(id: string | null) {
  try {
    if (id) localStorage.setItem(CURRENT_KEY, id);
    else localStorage.removeItem(CURRENT_KEY);
  } catch {
    /* private mode */
  }
}

/** "14:05", "Tue", "3 Dec": how long ago a chat was used. */
function when(iso: string, lang: Lang): string {
  const d = new Date(iso);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) return d.toLocaleTimeString(localeOf(lang), { hour: "2-digit", minute: "2-digit" });
  if (now.getTime() - d.getTime() < 6 * 86_400_000) return d.toLocaleDateString(localeOf(lang), { weekday: "short" });
  return d.toLocaleDateString(localeOf(lang), {
    day: "numeric",
    month: "short",
    ...(d.getFullYear() !== now.getFullYear() ? { year: "numeric" } : {}),
  });
}

export function reminderText(iso: string, lang: Lang): string {
  return new Date(iso).toLocaleString(localeOf(lang), { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}

const toInput = (f: ChatFile): ChatFileInput =>
  f.kind === "course"
    ? { kind: "course", courseCode: f.courseCode, courseTitle: f.courseTitle, path: f.path, name: f.name }
    : f.kind === "note"
      ? { kind: "note", noteId: f.noteId }
      : { kind: "upload", id: f.id };

const fileLabel = (f: ChatFile) => (f.kind === "note" ? f.title : f.name);

export function AssistantView({
  lang,
  compact = false,
  onActionCompleted,
  notes,
  courses,
  starredFiles,
  onNotesChanged,
  onOpenNote,
}: {
  lang: Lang;
  compact?: boolean;
  onActionCompleted: () => Promise<void>;
  notes: Note[];
  courses: Course[];
  starredFiles: StarredFile[];
  /** The assistant wrote or changed a note: Notes fetches it. */
  onNotesChanged: () => void;
  onOpenNote: (id: string) => void;
}) {
  const el = lang === "el";
  const tr = (k: DictKey) => t(lang, k);
  const [threads, setThreads] = useState<ChatThreadSummary[]>([]);
  const [memory, setMemory] = useState<ChatMemoryItem[]>([]);
  /** How the student writes, as the assistant learned it (shown with the memory). */
  const [style, setStyle] = useState<ChatStyle | null>(null);
  const [listLoaded, setListLoaded] = useState(false);
  const [threadId, setThreadId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [loadingThread, setLoadingThread] = useState(false);
  const [input, setInput] = useState("");
  const [streamingText, setStreamingText] = useState("");
  /** What the assistant is doing right now, one line per tool it runs */
  const [steps, setSteps] = useState<AssistantStep[]>([]);
  const [busy, setBusy] = useState(false);
  const [sheet, setSheet] = useState<"chats" | "memory" | "attach" | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [filesBusy, setFilesBusy] = useState(false);
  const bottomRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  /** Which chat a request was for, so an answer for a chat left meanwhile is not shown in another. */
  const shown = useRef<string | null>(null);
  /** Each question sent; only the newest one's stream ends the busy state. */
  const sendRun = useRef(0);
  shown.current = threadId;
  const wide = !compact;

  const current = threads.find((x) => x.id === threadId) ?? null;
  const files = current?.files ?? [];

  /** Old chats are being named on the server: the list is asked for once more. */
  const lookAgain = useRef(false);
  const loadList = async () => {
    try {
      const res = await api.chatThreads();
      setThreads(res.threads);
      setMemory(res.memory);
      setStyle(res.style);
      if (res.naming && !lookAgain.current) {
        lookAgain.current = true;
        window.setTimeout(() => void loadList(), 6000);
      }
      return res.threads;
    } catch {
      return null;
    } finally {
      setListLoaded(true);
    }
  };

  const openThread = async (id: string | null) => {
    setSheet((s) => (s === "chats" ? null : s));
    setThreadId(id);
    writeCurrent(id);
    setStreamingText("");
    setFileError(null);
    if (!id) {
      setMessages([]);
      requestAnimationFrame(() => inputRef.current?.focus());
      return;
    }
    setLoadingThread(true);
    try {
      const res = await api.chatThread(id);
      if (shown.current !== id) return;
      const { messages: list, ...summary } = res.thread;
      setMessages(list);
      setThreads((prev) => prev.map((x) => (x.id === id ? summary : x)));
    } catch {
      // A chat deleted on another device: a new one instead
      if (shown.current === id) {
        setThreadId(null);
        writeCurrent(null);
        setMessages([]);
      }
    } finally {
      if (shown.current === id) setLoadingThread(false);
    }
  };

  useEffect(() => {
    void loadList().then((list) => {
      if (!list) return;
      const stored = readCurrent();
      // The chat open last time, else the newest
      const pick = stored && list.some((x) => x.id === stored) ? stored : (list[0]?.id ?? null);
      void openThread(pick);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: motionReduced() ? "auto" : "smooth", block: "end" });
  }, [messages, streamingText, steps]);

  const sendMessage = async (textToSend?: string) => {
    const prompt = (textToSend ?? input).trim();
    if (!prompt || busy) return;
    setInput("");
    setBusy(true);
    setStreamingText("");
    setSteps([]);
    setAiMood("thinking");
    const run = ++sendRun.current;
    let answered = false;
    let chatId = threadId;

    const optimisticUser: ChatMessage = {
      id: `local-${Date.now()}`,
      role: "user",
      text: prompt,
      createdAt: new Date().toISOString(),
      ...(files.length ? { files: files.map(fileLabel) } : {}),
    };
    setMessages((prev) => [...prev, optimisticUser]);

    try {
      await api.streamChat(
        prompt,
        (ev) => {
          if (ev.type === "thread") {
            chatId = ev.thread.id;
            if (shown.current === threadId) {
              setThreadId(ev.thread.id);
              shown.current = ev.thread.id;
              writeCurrent(ev.thread.id);
            }
            setThreads((prev) => [ev.thread, ...prev.filter((x) => x.id !== ev.thread.id)]);
            return;
          }
          if (ev.type === "note") {
            onNotesChanged();
            return;
          }
          if (ev.type === "done") {
            // The list names the chat at once, without waiting for the stream to close
            const id = chatId;
            setThreads((prev) =>
              prev.map((x) =>
                x.id === id ? { ...x, count: x.count + 2, updatedAt: ev.message.createdAt, preview: ev.message.text.slice(0, 140) } : x,
              ),
            );
          }
          if (shown.current !== chatId) return;
          if (ev.type === "tool") setSteps((prev) => [...prev, { id: prev.length, name: ev.name, status: "running" }]);
          if (ev.type === "tool_done")
            setSteps((prev) => {
              // The newest running line of that tool is the one that finished
              const i = prev.map((x) => x.status === "running" && x.name === ev.name).lastIndexOf(true);
              if (i < 0) return prev;
              const next = [...prev];
              next[i] = { ...next[i], status: ev.ok ? "done" : "failed", count: ev.count, item: ev.item };
              return next;
            });
          if (ev.type === "text") setStreamingText(ev.delta);
          if (ev.type === "done") {
            answered = true;
            setStreamingText("");
            setSteps([]);
            setMessages((prev) => [...prev, ev.message]);
            // The answer is in: the next question can go while the chat is being named
            setBusy(false);
            setAiMood("happy");
          }
        },
        threadId,
      );
    } catch (err) {
      if (shown.current === chatId) {
        setMessages((prev) => [
          ...prev,
          { id: `err-${Date.now()}`, role: "assistant", text: `Error: ${(err as Error).message}`, createdAt: new Date().toISOString() },
        ]);
      }
    } finally {
      // A newer question may be on its way already
      if (run === sendRun.current) {
        setBusy(false);
        setSteps([]);
        if (!answered) setAiMood("idle");
      }
      void loadList();
    }
  };

  /* ---- Files attached to the chat ---- */
  const setFiles = async (next: ChatFileInput[]) => {
    setFileError(null);
    setFilesBusy(true);
    try {
      if (threadId) {
        const res = await api.patchChatThread(threadId, { files: next });
        setThreads((prev) => prev.map((x) => (x.id === res.thread.id ? res.thread : x)));
      } else {
        // A chat with files and no question yet: it is made now, and named by its first question
        const res = await api.createChatThread(next);
        setThreads((prev) => [res.thread, ...prev]);
        setThreadId(res.thread.id);
        shown.current = res.thread.id;
        writeCurrent(res.thread.id);
        setMessages([]);
      }
      return true;
    } catch (err) {
      setFileError((err as Error).message);
      return false;
    } finally {
      setFilesBusy(false);
    }
  };
  const attach = async (f: ChatFileInput) => {
    if (files.length >= CHAT_LIMITS.filesPerThread) {
      setFileError(el ? `Ως ${CHAT_LIMITS.filesPerThread} αρχεία ανά συζήτηση.` : `Up to ${CHAT_LIMITS.filesPerThread} files per chat.`);
      return;
    }
    setSheet(null);
    if (await setFiles([...files.map(toInput), f])) inputRef.current?.focus();
  };
  const detach = (id: string) => void setFiles(files.filter((f) => f.id !== id).map(toInput));

  const renameChat = async (id: string, title: string) => {
    const name = title.trim();
    if (!name) return;
    setThreads((prev) => prev.map((x) => (x.id === id ? { ...x, title: name } : x)));
    try {
      const res = await api.patchChatThread(id, { title: name });
      setThreads((prev) => prev.map((x) => (x.id === id ? res.thread : x)));
    } catch {
      void loadList();
    }
  };

  const deleteChat = async (id: string) => {
    setThreads((prev) => prev.filter((x) => x.id !== id));
    if (id === threadId) void openThread(null);
    try {
      await api.deleteChatThread(id);
    } catch {
      void loadList();
    }
  };

  const quickPrompts = el
    ? ["Τι προθεσμίες έχω αυτή την εβδομάδα;", "Τι νέο υπάρχει στα μαθήματά μου;", "Κάνε μου ένα πλάνο διαβάσματος", "Θύμισέ μου αύριο στις 9 να διαβάσω"]
    : ["What's due this week?", "What's new in my courses?", "Make me a study plan", "Remind me tomorrow at 9 to study"];

  const toolLabel = (name: string | null): string => {
    const gr: Record<string, string> = {
      list_courses: "Κοιτάζω τα μαθήματά σου",
      search_catalog: "Ψάχνω στον κατάλογο",
      list_documents: "Κοιτάζω τα αρχεία",
      read_document: "Διαβάζω το αρχείο",
      get_announcements: "Κοιτάζω τις ανακοινώσεις",
      get_messages: "Κοιτάζω τα μηνύματα",
      read_message: "Διαβάζω το μήνυμα",
      get_deadlines: "Κοιτάζω τις προθεσμίες",
      get_assignment_details: "Διαβάζω την εργασία",
      enroll_course: "Βρίσκω το μάθημα",
      unenroll_course: "Βρίσκω το μάθημα",
      archive_semester: "Ετοιμάζω την αρχειοθέτηση",
      create_note: "Γράφω σημείωση",
      update_note: "Αλλάζω τη σημείωση",
      list_notes: "Κοιτάζω τις σημειώσεις σου",
      remember: "Το κρατάω για επόμενες φορές",
      forget: "Το ξεχνάω",
      search_past_chats: "Ψάχνω σε παλιές συζητήσεις",
    };
    const en: Record<string, string> = {
      list_courses: "Checking your courses",
      search_catalog: "Searching the catalog",
      list_documents: "Looking at the files",
      read_document: "Reading the file",
      get_announcements: "Checking announcements",
      get_messages: "Checking messages",
      read_message: "Reading the message",
      get_deadlines: "Checking deadlines",
      get_assignment_details: "Reading the assignment",
      enroll_course: "Finding the course",
      unenroll_course: "Finding the course",
      archive_semester: "Preparing the archive",
      create_note: "Writing a note",
      update_note: "Changing the note",
      list_notes: "Checking your notes",
      remember: "Keeping that for next time",
      forget: "Forgetting it",
      search_past_chats: "Searching earlier chats",
    };
    const fallback = el ? (files.length ? "Διαβάζω τα αρχεία της συζήτησης" : "Σκέφτομαι") : files.length ? "Reading the chat's files" : "Thinking";
    return (name && (el ? gr : en)[name]) || fallback;
  };

  const chatList = (
    <ChatList
      lang={lang}
      threads={threads}
      loaded={listLoaded}
      currentId={threadId}
      onOpen={(id) => void openThread(id)}
      onNew={() => void openThread(null)}
      onDelete={(id) => void deleteChat(id)}
      onRename={(id, title) => void renameChat(id, title)}
      memoryCount={memory.length + (style ? 1 : 0)}
      onMemory={() => setSheet("memory")}
    />
  );

  const header = (
    <div className="shrink-0 flex items-center gap-1 min-h-11 mb-2">
      <span className={wide ? "lg:hidden" : ""}>
        <IconButton label={el ? "Συζητήσεις" : "Chats"} onClick={() => setSheet("chats")} expanded={sheet === "chats"}>
          <History className="w-4 h-4" />
        </IconButton>
      </span>
      <h2 className="flex-1 min-w-0 truncate px-1 text-sm font-medium">
        {current?.title || (el ? "Νέα συζήτηση" : "New chat")}
      </h2>
      <IconButton label={el ? "Τι θυμάται ο βοηθός" : "What the assistant remembers"} onClick={() => setSheet("memory")}>
        <Brain className="w-4 h-4" />
      </IconButton>
      <IconButton label={el ? "Νέα συζήτηση" : "New chat"} disabled={!threadId && !messages.length} onClick={() => void openThread(null)}>
        <MessageSquarePlus className="w-4 h-4" />
      </IconButton>
    </div>
  );

  const conversation = (
    <div className="flex-1 min-w-0 min-h-0 flex flex-col">
      {header}
      {/* Messages area */}
      <div className="scroll-inside flex-1 overflow-y-auto rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-3 sm:p-4 space-y-3 sm:space-y-4">
        {loadingThread && messages.length === 0 ? (
          <div className="py-10 flex items-center justify-center gap-2 text-sm text-[var(--muted)]">
            <RefreshCw className="w-4 h-4 animate-spin" aria-hidden />
            {el ? "Φόρτωση συζήτησης…" : "Loading the chat…"}
          </div>
        ) : (
          messages.length === 0 && (
            <div className="py-3 sm:py-6 text-center space-y-3 sm:space-y-4">
              <div className="w-11 h-11 sm:w-14 sm:h-14 rounded-2xl bg-[var(--accent-soft)] text-[var(--accent-text)] flex items-center justify-center mx-auto">
                <AiBot className="w-5 h-5 sm:w-6 sm:h-6" />
              </div>
              <div className="max-w-md mx-auto space-y-1">
                <div className="text-base font-semibold">{tr("assistantTitle")}</div>
                <p className="text-sm text-[var(--muted)]">
                  {files.length
                    ? el
                      ? "Ρώτα για τα αρχεία που πρόσθεσες, ή για οτιδήποτε άλλο."
                      : "Ask about the files you added, or anything else."
                    : el
                      ? "Ρώτα για μαθήματα, αρχεία, προθεσμίες ή ζήτα βοήθεια στο διάβασμα. Γράφει και σημειώσεις με υπενθύμιση για σένα."
                      : "Ask about courses, files and deadlines, or get study help. It also writes notes with reminders for you."}
                </p>
              </div>
              <div className="flex flex-wrap justify-center gap-1.5 sm:gap-2 max-w-lg mx-auto pt-1 sm:pt-2">
                {quickPrompts.map((p) => (
                  <button
                    key={p}
                    onClick={() => void sendMessage(p)}
                    className="text-sm px-3 py-1.5 rounded-xl border border-[var(--border)] bg-[var(--surface-2)] hover:border-[var(--accent)] transition-colors cursor-pointer"
                  >
                    {p}
                  </button>
                ))}
              </div>
            </div>
          )
        )}

        {messages.map((m) => (
          <div key={m.id} className={`flex flex-col gap-1 ${m.role === "user" ? "items-end" : "items-start"}`}>
            <div
              className={`wrap-any max-w-[85%] rounded-2xl px-4 py-2.5 text-sm leading-relaxed whitespace-pre-wrap ${
                m.role === "user" ? "bg-[var(--accent)] text-[var(--on-accent)] font-medium" : "bg-[var(--surface-2)] text-[var(--text)]"
              }`}
            >
              <FormattedChatText text={m.text} isUser={m.role === "user"} />

              {/* Confirmation Card for mutating actions */}
              {m.action && (
                <div className="mt-3 p-3 rounded-xl border border-[var(--border)] bg-[var(--surface)] space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-[var(--accent)]">{tr("actionPending")}</span>
                  </div>
                  <div className="text-sm font-medium">{m.action.summary}</div>

                  {m.action.status === "pending" ? (
                    <div className="flex items-center gap-2 pt-1">
                      <button
                        onClick={async () => {
                          const res = await api.decideAction(m.action!.id, "confirm");
                          setMessages((prev) => prev.map((x) => (x.id === m.id ? { ...x, action: res.action } : x)));
                          await onActionCompleted();
                        }}
                        className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-semibold bg-[var(--accent)] text-[var(--on-accent)] hover:opacity-95 cursor-pointer"
                      >
                        <Check className="w-3.5 h-3.5" />
                        <span>{tr("confirmAction")}</span>
                      </button>
                      <button
                        onClick={async () => {
                          const res = await api.decideAction(m.action!.id, "cancel");
                          setMessages((prev) => prev.map((x) => (x.id === m.id ? { ...x, action: res.action } : x)));
                        }}
                        className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs border border-[var(--border)] hover:bg-[var(--surface-2)] cursor-pointer"
                      >
                        <X className="w-3.5 h-3.5" />
                        <span>{tr("cancelAction")}</span>
                      </button>
                    </div>
                  ) : (
                    <div className={`text-xs flex items-center gap-1.5 ${m.action.status === "done" ? "text-[var(--ok)]" : "text-[var(--muted)]"}`}>
                      {m.action.status === "done" ? <DrawCheck className="w-4 h-4 shrink-0" /> : <X className="w-3.5 h-3.5 shrink-0" />}
                      <span>{m.action.result || m.action.status}</span>
                    </div>
                  )}
                </div>
              )}
            </div>
            {m.role === "user" && m.files?.length ? (
              <span className="max-w-[85%] truncate inline-flex items-center gap-1 text-xs text-[var(--muted)]">
                <Paperclip className="w-3 h-3 shrink-0" aria-hidden />
                {m.files.join(", ")}
              </span>
            ) : null}
            {/* Notes it wrote: a tap opens each one in Notes */}
            {m.notes?.map((n) => {
              const exists = notes.some((x) => x.id === n.id);
              return (
                <button
                  key={n.id}
                  type="button"
                  disabled={!exists}
                  onClick={() => onOpenNote(n.id)}
                  className="enter max-w-[85%] inline-flex items-center gap-2 min-h-9 px-3 rounded-xl border border-[var(--border)] bg-[var(--surface)] text-left text-sm hover:border-[var(--accent)] cursor-pointer disabled:cursor-default disabled:opacity-60 disabled:hover:border-[var(--border)]"
                >
                  <NotebookPen className="w-4 h-4 shrink-0 text-[var(--accent-text)]" aria-hidden />
                  <span className="min-w-0 truncate">
                    <span className="text-[var(--muted)]">{el ? "Σημείωση: " : "Note: "}</span>
                    {n.title}
                  </span>
                  {n.remindAt && (
                    <span className="shrink-0 inline-flex items-center gap-1 text-xs text-[var(--muted)]">
                      <BellRing className="w-3.5 h-3.5" aria-hidden />
                      {reminderText(n.remindAt, lang)}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        ))}

        {busy && (
          <div className="flex items-start gap-2.5">
            <span className="enter shrink-0 w-8 h-8 rounded-xl bg-[var(--accent-soft)] text-[var(--accent-text)] flex items-center justify-center">
              <AiBot className="w-5 h-5" />
            </span>
            <ol aria-live="polite" className="pt-1.5 space-y-1.5 text-sm text-[var(--muted)] min-w-0">
              {steps.map((st) => (
                <li key={st.id} className="step-in flex items-center gap-2 min-w-0">
                  {st.status === "running" ? (
                    <RefreshCw className="w-3.5 h-3.5 shrink-0 animate-spin text-[var(--accent)]" />
                  ) : st.status === "done" ? (
                    <DrawCheck className="w-3.5 h-3.5 shrink-0 text-[var(--ok)]" />
                  ) : (
                    <X className="w-3.5 h-3.5 shrink-0 text-[var(--muted)]" />
                  )}
                  <span className="truncate">
                    {toolLabel(st.name)}
                    {st.status === "running" ? "…" : ""}
                    {st.status !== "running" && stepDetail(st, lang) && <span className="step-in text-[var(--text)]"> → {stepDetail(st, lang)}</span>}
                  </span>
                </li>
              ))}
              {/* Between tools (and before the first) the model is writing or deciding */}
              {!steps.some((st) => st.status === "running") && (
                <li className="step-in flex items-center gap-2">
                  <RefreshCw className="w-3.5 h-3.5 animate-spin text-[var(--accent)]" />
                  <span>{steps.length ? (el ? "Γράφω την απάντηση" : "Writing the answer") : toolLabel(null)}…</span>
                </li>
              )}
            </ol>
          </div>
        )}
        <div ref={bottomRef} />
      </div>

      {/* Files attached to this chat */}
      {(files.length > 0 || fileError || filesBusy) && (
        <div className="mt-2 flex flex-wrap items-center gap-1.5">
          {files.map((f) => (
            <span
              key={f.id}
              className="enter inline-flex items-center gap-1.5 max-w-full h-8 pl-2.5 pr-1 rounded-lg border border-[var(--border)] bg-[var(--surface)] text-xs"
            >
              {f.kind === "course" ? (
                <span aria-hidden className="w-2 h-2 rounded-full shrink-0" style={{ background: courseColor(f.courseCode) }} />
              ) : f.kind === "note" ? (
                <NotebookPen className="w-3.5 h-3.5 shrink-0 text-[var(--muted)]" aria-hidden />
              ) : (
                <Smartphone className="w-3.5 h-3.5 shrink-0 text-[var(--muted)]" aria-hidden />
              )}
              <span className="min-w-0 truncate max-w-[14rem]">{fileLabel(f)}</span>
              <button
                type="button"
                onClick={() => detach(f.id)}
                disabled={filesBusy || busy}
                aria-label={el ? `Αφαίρεση ${fileLabel(f)}` : `Remove ${fileLabel(f)}`}
                className="shrink-0 w-6 h-6 rounded-md inline-flex items-center justify-center text-[var(--muted)] hover:text-[var(--text)] hover:bg-[var(--surface-2)] cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </span>
          ))}
          {filesBusy && <RefreshCw className="w-3.5 h-3.5 animate-spin text-[var(--muted)]" aria-hidden />}
          {fileError && (
            <span role="alert" className="text-xs text-[var(--danger)]">
              {fileError}
            </span>
          )}
        </div>
      )}

      {/* Input form */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void sendMessage();
        }}
        className="mt-2 flex items-center gap-2"
      >
        <button
          type="button"
          onClick={() => setSheet("attach")}
          disabled={busy}
          title={el ? "Πρόσθεσε αρχείο ή σημείωση στη συζήτηση" : "Add a file or note to the chat"}
          aria-label={el ? "Πρόσθεσε αρχείο ή σημείωση στη συζήτηση" : "Add a file or note to the chat"}
          className="shrink-0 p-2.5 rounded-xl border border-[var(--border)] bg-[var(--surface)] text-[var(--muted)] hover:text-[var(--text)] hover:border-[var(--accent)] cursor-pointer disabled:opacity-50"
        >
          <Paperclip className="w-4 h-4" />
        </button>
        <input
          ref={inputRef}
          type="text"
          value={input}
          maxLength={4000}
          onChange={(e) => {
            setInput(e.target.value);
            if (!busy) setAiMood(e.target.value.trim() ? "listening" : "idle");
          }}
          onBlur={() => {
            if (!busy) setAiMood("idle");
          }}
          placeholder={files.length ? (el ? "Ρώτα για τα αρχεία…" : "Ask about the files…") : tr("chatPlaceholder")}
          className="flex-1 min-w-0 px-4 py-2.5 rounded-xl text-sm border border-[var(--border)] bg-[var(--surface)] focus:outline-none focus:border-[var(--accent)]"
        />
        <button
          type="submit"
          disabled={busy || !input.trim()}
          aria-label={tr("send")}
          className="px-4 py-2.5 rounded-xl bg-[var(--accent)] text-[var(--on-accent)] font-semibold text-sm inline-flex items-center gap-1.5 hover:opacity-95 cursor-pointer disabled:opacity-50"
        >
          <Send className="w-4 h-4" />
          {wide && <span className="hidden sm:inline">{tr("send")}</span>}
        </button>
      </form>
    </div>
  );

  return (
    <div className={`flex gap-4 ${compact ? "h-full" : "chat-page max-w-5xl mx-auto w-full"}`}>
      {wide && <aside className="hidden lg:flex w-60 shrink-0 flex-col min-h-0">{chatList}</aside>}
      {conversation}

      {sheet === "chats" && (
        <Modal onClose={() => setSheet(null)} labelledBy="chat-list-title" className="h-full sm:h-[min(80vh,640px)] sm:max-w-md" swipeDownToClose>
          <div aria-hidden className="sm:hidden mx-auto mt-2 h-1 w-10 rounded-full bg-[var(--border)]" />
          <header className="flex items-center gap-3 px-4 sm:px-5 pt-3 sm:pt-4 pb-2">
            <h2 id="chat-list-title" className="flex-1 min-w-0 text-base">
              {el ? "Συζητήσεις" : "Chats"}
            </h2>
            <CloseButton lang={lang} onClick={() => setSheet(null)} />
          </header>
          <div className="flex-1 min-h-0 flex flex-col px-3 sm:px-4 pb-[calc(0.75rem+env(safe-area-inset-bottom))]">{chatList}</div>
        </Modal>
      )}
      {sheet === "memory" && (
        <MemorySheet
          lang={lang}
          memory={memory}
          style={style}
          onForgetStyle={async () => {
            setStyle(null);
            try {
              await api.forgetChatStyle();
            } catch {
              void loadList();
            }
          }}
          onForget={async (id) => {
            if (!id) setStyle(null);
            setMemory((prev) => (id ? prev.filter((m) => m.id !== id) : []));
            try {
              setMemory((await api.forgetMemory(id)).memory);
            } catch {
              void loadList();
            }
          }}
          onClose={() => setSheet(null)}
        />
      )}
      {sheet === "attach" && (
        <AttachSheet
          lang={lang}
          notes={notes}
          courses={courses}
          starredFiles={starredFiles}
          full={files.length >= CHAT_LIMITS.filesPerThread}
          onPick={(f) => void attach(f)}
          onClose={() => setSheet(null)}
        />
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* The list of chats                                                   */
/* ------------------------------------------------------------------ */

function ChatList({
  lang,
  threads,
  loaded,
  currentId,
  onOpen,
  onNew,
  onDelete,
  onRename,
  memoryCount,
  onMemory,
}: {
  lang: Lang;
  threads: ChatThreadSummary[];
  loaded: boolean;
  currentId: string | null;
  onOpen: (id: string) => void;
  onNew: () => void;
  onDelete: (id: string) => void;
  onRename: (id: string, title: string) => void;
  memoryCount: number;
  onMemory: () => void;
}) {
  const el = lang === "el";
  const [query, setQuery] = useState("");
  /** Chats whose messages hold the words searched for (asked of the server, which has every message). */
  const [inside, setInside] = useState<Set<string>>(new Set());
  /** A delete waits for a second tap on the same row. */
  const [confirming, setConfirming] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  /** The chat whose long-press menu is open (phones). */
  const [sheetFor, setSheetFor] = useState<ChatThreadSummary | null>(null);
  useEffect(() => {
    if (!confirming) return;
    const tm = window.setTimeout(() => setConfirming(null), 3000);
    return () => window.clearTimeout(tm);
  }, [confirming]);
  useEffect(() => {
    const q = query.trim();
    if (q.length < 2) {
      setInside(new Set());
      return;
    }
    let live = true;
    const tm = window.setTimeout(() => {
      api
        .searchChats(q)
        .then((r) => live && setInside(new Set(r.ids)))
        .catch(() => undefined);
    }, 250);
    return () => {
      live = false;
      window.clearTimeout(tm);
    };
  }, [query]);
  const visible = useMemo(() => {
    const q = foldText(query.trim());
    const used = threads.filter((x) => x.count > 0 || x.id === currentId);
    return q ? used.filter((x) => inside.has(x.id) || foldText(`${x.title} ${x.preview ?? ""}`).includes(q)) : used;
  }, [threads, query, currentId, inside]);
  const used = threads.filter((x) => x.count > 0).length;

  return (
    <div className="flex-1 min-h-0 flex flex-col">
      <button
        type="button"
        onClick={onNew}
        className="shrink-0 inline-flex items-center justify-center gap-2 h-10 px-3.5 rounded-xl text-sm font-medium bg-[var(--accent)] text-[var(--on-accent)] hover:bg-[var(--accent-hover)] cursor-pointer"
      >
        <MessageSquarePlus className="w-4 h-4" />
        {el ? "Νέα συζήτηση" : "New chat"}
      </button>
      {used > 1 && (
        <label className="relative mt-2 shrink-0">
          <span className="sr-only">{el ? "Αναζήτηση συζητήσεων" : "Search chats"}</span>
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-[var(--muted)] pointer-events-none" aria-hidden />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape" && query) {
                e.preventDefault();
                setQuery("");
              }
            }}
            placeholder={el ? "Αναζήτηση σε συζητήσεις" : "Search chats"}
            className="w-full h-9 pl-9 pr-3 rounded-xl border border-[var(--border)] bg-[var(--surface)] text-sm outline-none focus:border-[var(--accent)]"
          />
        </label>
      )}
      <div className="mt-2 flex-1 min-h-0 overflow-y-auto scroll-inside -mx-1 px-1">
        {!loaded ? (
          <p className="px-3 py-4 text-sm text-[var(--muted)]">{el ? "Φόρτωση…" : "Loading…"}</p>
        ) : visible.length === 0 ? (
          <p className="px-3 py-4 text-sm text-[var(--muted)]">
            {query ? (el ? "Καμία συζήτηση" : "No chats found") : el ? "Οι συζητήσεις σου θα μένουν εδώ." : "Your chats will stay here."}
          </p>
        ) : (
          <ul className="space-y-0.5">
            {visible.map((x) => (
              <ChatRow
                key={x.id}
                lang={lang}
                chat={x}
                on={x.id === currentId}
                confirming={confirming === x.id}
                renaming={renaming === x.id}
                onOpen={() => onOpen(x.id)}
                onAskDelete={() => (confirming === x.id ? (setConfirming(null), onDelete(x.id)) : setConfirming(x.id))}
                onStartRename={() => setRenaming(x.id)}
                onRename={(title) => {
                  setRenaming(null);
                  if (title.trim() && title.trim() !== x.title) onRename(x.id, title);
                }}
                onLongPress={() => setSheetFor(x)}
              />
            ))}
          </ul>
        )}
      </div>
      <button
        type="button"
        onClick={onMemory}
        className="shrink-0 mt-2 inline-flex items-center gap-2 h-10 px-3 rounded-xl text-sm text-[var(--muted)] hover:text-[var(--text)] hover:bg-[var(--surface-2)] cursor-pointer"
      >
        <Brain className="w-4 h-4" aria-hidden />
        <span className="flex-1 text-left">{el ? "Τι θυμάται" : "What it remembers"}</span>
        <span className="num text-xs">{memoryCount}</span>
      </button>
      {sheetFor && (
        <ActionSheet
          lang={lang}
          title={sheetFor.title || (el ? "Νέα συζήτηση" : "New chat")}
          subtitle={when(sheetFor.updatedAt, lang)}
          onClose={() => setSheetFor(null)}
          actions={[
            { label: el ? "Άνοιγμα" : "Open", icon: <MessageSquare className="w-5 h-5" />, onSelect: () => onOpen(sheetFor.id) },
            { label: el ? "Μετονομασία" : "Rename", icon: <PenLine className="w-5 h-5" />, onSelect: () => setRenaming(sheetFor.id) },
            { label: el ? "Διαγραφή" : "Delete", icon: <Trash2 className="w-5 h-5" />, onSelect: () => onDelete(sheetFor.id), danger: true },
          ]}
        />
      )}
    </div>
  );
}

/** One chat in the list: tap opens it, press and hold (phones) opens its menu, hover (desktop) shows rename and delete. */
function ChatRow({
  lang,
  chat: x,
  on,
  confirming,
  renaming,
  onOpen,
  onAskDelete,
  onStartRename,
  onRename,
  onLongPress,
}: {
  lang: Lang;
  chat: ChatThreadSummary;
  on: boolean;
  confirming: boolean;
  renaming: boolean;
  onOpen: () => void;
  onAskDelete: () => void;
  onStartRename: () => void;
  onRename: (title: string) => void;
  onLongPress: () => void;
}) {
  const el = lang === "el";
  const press = useLongPress(onLongPress);
  const [draft, setDraft] = useState(x.title);
  const done = useRef(false);
  useEffect(() => {
    if (!renaming) return;
    setDraft(x.title);
    done.current = false;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [renaming]);
  const finish = (title: string) => {
    if (done.current) return;
    done.current = true;
    onRename(title);
  };

  if (renaming) {
    return (
      <li className="px-1 py-1">
        <input
          autoFocus
          value={draft}
          maxLength={120}
          onChange={(e) => setDraft(e.target.value)}
          onFocus={(e) => e.currentTarget.select()}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              finish(draft);
            } else if (e.key === "Escape") {
              e.preventDefault();
              finish(x.title);
            }
          }}
          onBlur={() => finish(draft)}
          aria-label={el ? "Όνομα συζήτησης" : "Chat name"}
          className="w-full h-10 px-3 rounded-xl border border-[var(--accent)] bg-[var(--surface)] text-sm outline-none"
        />
      </li>
    );
  }

  return (
    <li className="group relative">
      <button
        type="button"
        onClick={onOpen}
        {...press}
        aria-current={on ? "true" : undefined}
        className={`long-press w-full text-left pl-3 pr-10 lg:group-hover:pr-[4.5rem] py-2 rounded-xl cursor-pointer transition-colors ${
          on ? "bg-[var(--accent-soft)]" : "hover:bg-[var(--surface-2)]"
        }`}
      >
        <span className={`block truncate text-sm ${on ? "font-medium text-[var(--accent-text)]" : ""}`}>
          {x.title || (el ? "Νέα συζήτηση" : "New chat")}
        </span>
        <span className="mt-0.5 flex items-center gap-1.5 text-xs text-[var(--muted)] min-w-0">
          <time className="shrink-0" dateTime={x.updatedAt}>
            {when(x.updatedAt, lang)}
          </time>
          {x.files.length > 0 && (
            <span className="shrink-0 inline-flex items-center gap-0.5">
              · <Paperclip className="w-3 h-3" aria-hidden />
              {x.files.length}
            </span>
          )}
        </span>
      </button>
      <span className="absolute right-1 top-1/2 -translate-y-1/2 flex items-center gap-0.5">
        {!confirming && (
          <button
            type="button"
            onClick={onStartRename}
            aria-label={el ? "Μετονομασία συζήτησης" : "Rename the chat"}
            title={el ? "Μετονομασία" : "Rename"}
            className="hidden lg:inline-flex w-8 h-8 rounded-lg items-center justify-center cursor-pointer text-[var(--muted)] hover:text-[var(--text)] hover:bg-[var(--surface)] opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
          >
            <PenLine className="w-4 h-4" />
          </button>
        )}
        <button
          type="button"
          onClick={onAskDelete}
          aria-label={confirming ? (el ? "Πάτα ξανά για διαγραφή" : "Tap again to delete") : el ? "Διαγραφή συζήτησης" : "Delete the chat"}
          title={confirming ? (el ? "Πάτα ξανά για διαγραφή" : "Tap again to delete") : el ? "Διαγραφή" : "Delete"}
          className={`h-8 rounded-lg inline-flex items-center justify-center cursor-pointer ${
            confirming
              ? "px-2 text-xs font-medium bg-[var(--danger-soft)] text-[var(--danger)]"
              : "w-8 text-[var(--muted)] hover:text-[var(--danger)] hover:bg-[var(--surface)] opacity-100 lg:opacity-0 lg:group-hover:opacity-100 focus-visible:opacity-100"
          }`}
        >
          {confirming ? (el ? "Διαγραφή" : "Delete") : <Trash2 className="w-4 h-4" />}
        </button>
      </span>
    </li>
  );
}

/* ------------------------------------------------------------------ */
/* What the assistant keeps about the student                          */
/* ------------------------------------------------------------------ */

function MemorySheet({
  lang,
  memory,
  style,
  onForget,
  onForgetStyle,
  onClose,
}: {
  lang: Lang;
  memory: ChatMemoryItem[];
  style: ChatStyle | null;
  onForget: (id: string | null) => void;
  onForgetStyle: () => void;
  onClose: () => void;
}) {
  const el = lang === "el";
  const [clearAll, setClearAll] = useState(false);
  return (
    <Modal onClose={onClose} labelledBy="chat-memory-title" className="h-auto max-h-full sm:max-h-[min(80vh,640px)] sm:max-w-md" swipeDownToClose>
      <div aria-hidden className="sm:hidden mx-auto mt-2 h-1 w-10 rounded-full bg-[var(--border)]" />
      <header className="flex items-center gap-3 px-4 sm:px-5 pt-3 sm:pt-4 pb-1">
        <h2 id="chat-memory-title" className="flex-1 min-w-0 text-base">
          {el ? "Τι θυμάται ο βοηθός" : "What the assistant remembers"}
        </h2>
        <CloseButton lang={lang} onClick={onClose} />
      </header>
      <p className="px-4 sm:px-5 pb-3 text-sm text-[var(--muted)]">
        {el
          ? "Όσα του λες για σένα (στόχους, πώς θες τις απαντήσεις) τα κρατάει για τις επόμενες συζητήσεις. Ψάχνει και στις παλιές συζητήσεις όταν τις αναφέρεις."
          : "What you tell it about yourself (goals, how you like answers) is kept for later chats. It also looks through earlier chats when you mention them."}
      </p>
      <div className="flex-1 min-h-0 overflow-y-auto scroll-inside border-t border-[var(--border)]">
        <section aria-labelledby="chat-style-title" className="px-4 sm:px-5 py-3 border-b border-[var(--border)]">
          <div className="flex items-start gap-2">
            <div className="flex-1 min-w-0">
              <h3 id="chat-style-title" className="text-sm font-medium">
                {el ? "Πώς γράφεις" : "How you write"}
              </h3>
              <p className="mt-0.5 text-xs text-[var(--muted)]">
                {style
                  ? el
                    ? "Το έμαθε από τα μηνύματά σου και σου απαντά με τον ίδιο τρόπο."
                    : "Learned from your messages; it answers you the same way."
                  : el
                    ? "Μετά από λίγα μηνύματα μαθαίνει πώς γράφεις (γλώσσα, ύφος, μήκος) και σου απαντά ανάλογα."
                    : "After a few messages it learns how you write (language, tone, length) and answers to match."}
              </p>
            </div>
            {style && (
              <IconButton label={el ? "Ξέχασέ το" : "Forget it"} tone="danger" onClick={onForgetStyle} tooltipSide="left">
                <Trash2 className="w-4 h-4" />
              </IconButton>
            )}
          </div>
          {style && (
            <ul className="mt-2 space-y-1 text-sm">
              {style.text
                .split(/\r?\n/)
                .map((l) => l.replace(/^-\s*/, "").trim())
                .filter(Boolean)
                .map((l) => (
                  <li key={l} className="flex gap-2">
                    <span aria-hidden className="mt-2 w-1 h-1 rounded-full shrink-0 bg-[var(--muted)]" />
                    <span className="min-w-0 break-words">{l}</span>
                  </li>
                ))}
            </ul>
          )}
        </section>
        {memory.length === 0 ? (
          <p className="px-4 sm:px-5 py-6 text-sm text-[var(--muted)]">{style ? (el ? "Δεν κρατάει άλλα στοιχεία για σένα ακόμα." : "No other facts kept yet.") : el ? "Δεν κρατάει τίποτα ακόμα." : "Nothing kept yet."}</p>
        ) : (
          <ul>
            {memory.map((m) => (
              <li key={m.id} className="flex items-start gap-2 px-4 sm:px-5 py-2.5 border-b border-[var(--border)] last:border-b-0">
                <span className="flex-1 min-w-0 pt-1.5 text-sm break-words">{m.text}</span>
                <IconButton label={el ? "Ξέχασέ το" : "Forget it"} tone="danger" onClick={() => onForget(m.id)} tooltipSide="left">
                  <Trash2 className="w-4 h-4" />
                </IconButton>
              </li>
            ))}
          </ul>
        )}
      </div>
      {memory.length > 1 && (
        <div className="shrink-0 px-4 sm:px-5 py-3 border-t border-[var(--border)] pb-[calc(0.75rem+env(safe-area-inset-bottom))] sm:pb-3 flex justify-end">
          <button
            type="button"
            onClick={() => (clearAll ? (onForget(null), setClearAll(false)) : setClearAll(true))}
            className={`h-9 px-3.5 rounded-xl text-sm font-medium cursor-pointer ${
              clearAll ? "bg-[var(--danger)] text-white" : "text-[var(--danger)] hover:bg-[var(--danger-soft)]"
            }`}
          >
            {clearAll ? (el ? "Σίγουρα; Ξέχασέ τα όλα" : "Sure? Forget everything") : el ? "Ξέχασέ τα όλα" : "Forget everything"}
          </button>
        </div>
      )}
    </Modal>
  );
}

/* ------------------------------------------------------------------ */
/* Adding a course file, a note or a device file to a chat             */
/* ------------------------------------------------------------------ */

type AttachTab = "course" | "note" | "device";

const OFFICE = /\.(docx|pptx|xlsx)$/i;
const PLAIN = /\.(txt|md|csv|tsv|json|xml|ya?ml|ini|log|tex|html?|c|h|cpp|hpp|cc|java|py|js|ts|sql|sh|r|m|php|cs|go|rs|kt|swift|rb)$/i;
const DEVICE_ACCEPT = ".pdf,.docx,.pptx,.xlsx,.txt,.md,.csv,.tsv,.json,.xml,.yaml,.yml,.tex,.html,.c,.h,.cpp,.java,.py,.js,.ts,.sql,.r,.m,.php,.cs,.go,.rs";

function dataUrlBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).replace(/^data:[^,]*,/, ""));
    r.onerror = () => reject(r.error);
    r.readAsDataURL(file);
  });
}

function AttachSheet({
  lang,
  notes,
  courses,
  starredFiles,
  full,
  onPick,
  onClose,
}: {
  lang: Lang;
  notes: Note[];
  courses: Course[];
  starredFiles: StarredFile[];
  full: boolean;
  onPick: (f: ChatFileInput) => void;
  onClose: () => void;
}) {
  const el = lang === "el";
  const [tab, setTab] = useState<AttachTab>("course");
  const [query, setQuery] = useState("");
  const [deviceBusy, setDeviceBusy] = useState(false);
  const [deviceError, setDeviceError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const shownNotes = useMemo(() => {
    const q = foldText(query.trim());
    return notes.filter((n) => !q || foldText(`${n.title}\n${n.body}`).includes(q)).slice(0, 80);
  }, [notes, query]);

  const fromDevice = async (file: File) => {
    setDeviceError(null);
    setDeviceBusy(true);
    try {
      let payload: { name: string; text?: string; dataBase64?: string };
      if (/\.pdf$/i.test(file.name) || file.type === "application/pdf") {
        if (file.size > 40 * 1024 * 1024) throw new Error(el ? "Το PDF είναι πολύ μεγάλο (ως 40 MB)." : "The PDF is too large (up to 40 MB).");
        const { pdfText } = await import("./pdfview");
        payload = { name: file.name, text: (await pdfText(await file.arrayBuffer(), CHAT_LIMITS.uploadChars * 3)).slice(0, CHAT_LIMITS.uploadChars * 3) };
      } else if (OFFICE.test(file.name)) {
        if (file.size > CHAT_LIMITS.uploadBytes) throw new Error(el ? "Το αρχείο είναι πολύ μεγάλο (ως 8 MB)." : "The file is too large (up to 8 MB).");
        payload = { name: file.name, dataBase64: await dataUrlBase64(file) };
      } else if (PLAIN.test(file.name) || file.type.startsWith("text/")) {
        payload = { name: file.name, text: (await file.text()).slice(0, CHAT_LIMITS.uploadChars * 3) };
      } else {
        throw new Error(el ? "Διάλεξε PDF, Word, PowerPoint, Excel ή αρχείο κειμένου." : "Pick a PDF, Word, PowerPoint, Excel or text file.");
      }
      if (payload.text !== undefined && !payload.text.trim()) {
        throw new Error(el ? "Δεν βρέθηκε κείμενο στο αρχείο (ίσως είναι σκαναρισμένο)." : "No text was found in the file (it may be a scan).");
      }
      const { file: saved } = await api.uploadChatFile(payload);
      onPick({ kind: "upload", id: saved.id });
    } catch (err) {
      setDeviceError((err as Error).message);
    } finally {
      setDeviceBusy(false);
    }
  };

  const tabs: Array<[AttachTab, string, React.ReactNode]> = [
    ["course", el ? "Αρχείο μαθήματος" : "Course file", <FileText key="c" className="w-4 h-4" />],
    ["note", el ? "Σημείωση" : "Note", <NotebookPen key="n" className="w-4 h-4" />],
    ["device", el ? "Από τη συσκευή" : "From device", <Smartphone key="d" className="w-4 h-4" />],
  ];

  return (
    <Modal onClose={onClose} labelledBy="chat-attach-title" className="h-full sm:h-[min(80vh,720px)] sm:max-w-lg" swipeDownToClose>
      <div aria-hidden className="sm:hidden mx-auto mt-2 h-1 w-10 rounded-full bg-[var(--border)]" />
      <header className="flex items-center gap-3 px-4 sm:px-5 pt-3 sm:pt-4 pb-1">
        <h2 id="chat-attach-title" className="flex-1 min-w-0 text-base">
          {el ? "Πρόσθεσε στη συζήτηση" : "Add to the chat"}
        </h2>
        <CloseButton lang={lang} onClick={onClose} />
      </header>
      <p className="px-4 sm:px-5 pb-2 text-xs text-[var(--muted)]">
        {full
          ? el
            ? `Η συζήτηση έχει ήδη ${CHAT_LIMITS.filesPerThread} αρχεία. Αφαίρεσε ένα για να προσθέσεις άλλο.`
            : `The chat already has ${CHAT_LIMITS.filesPerThread} files. Remove one to add another.`
          : el
            ? "Ο βοηθός τα διαβάζει σε κάθε ερώτηση αυτής της συζήτησης."
            : "The assistant reads them with every question in this chat."}
      </p>
      <div role="tablist" className="flex gap-1 px-3 sm:px-4 border-b border-[var(--border)] overflow-x-auto [scrollbar-width:none]">
        {tabs.map(([key, label, icon]) => (
          <button
            key={key}
            role="tab"
            aria-selected={tab === key}
            onClick={() => setTab(key)}
            className={`shrink-0 inline-flex items-center gap-2 px-3 py-2.5 -mb-px border-b-2 text-sm font-medium cursor-pointer ${
              tab === key ? "border-[var(--accent)] text-[var(--text)]" : "border-transparent text-[var(--muted)] hover:text-[var(--text)]"
            }`}
          >
            {icon}
            {label}
          </button>
        ))}
      </div>
      <div className={`flex-1 min-h-0 overflow-y-auto scroll-inside pb-[env(safe-area-inset-bottom)] ${full ? "opacity-50 pointer-events-none" : ""}`}>
        {tab === "course" && (
          <FileBrowser
            lang={lang}
            courses={courses}
            starredFiles={starredFiles}
            onPick={(link) => {
              if (link.kind !== "file") return;
              onPick({ kind: "course", courseCode: link.courseCode, courseTitle: link.courseTitle, path: link.path, name: link.name });
            }}
          />
        )}
        {tab === "note" && (
          <div className="p-3 sm:p-4 space-y-2">
            <label className="relative block">
              <span className="sr-only">{el ? "Αναζήτηση σημειώσεων" : "Search notes"}</span>
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-[var(--muted)] pointer-events-none" aria-hidden />
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={el ? "Αναζήτηση" : "Search"}
                className="w-full h-10 pl-9 pr-3 rounded-xl border border-[var(--border)] bg-[var(--surface)] text-sm outline-none focus:border-[var(--accent)]"
              />
            </label>
            {shownNotes.length === 0 ? (
              <p className="px-1 py-4 text-sm text-[var(--muted)]">{el ? "Καμία σημείωση." : "No notes."}</p>
            ) : (
              <ul>
                {shownNotes.map((n) => (
                  <li key={n.id}>
                    <button
                      type="button"
                      onClick={() => onPick({ kind: "note", noteId: n.id })}
                      className="w-full flex items-center gap-3 px-2 min-h-12 py-2 rounded-xl text-left hover:bg-[var(--surface-2)] cursor-pointer"
                    >
                      <NotebookPen className="w-4 h-4 shrink-0 text-[var(--muted)]" aria-hidden />
                      <span className="min-w-0">
                        <span className="block truncate text-sm">{noteTitle(n, lang)}</span>
                        <span className="block truncate text-xs text-[var(--muted)]">
                          {n.link ? n.link.courseTitle || n.link.courseCode : el ? "Προσωπική" : "Personal"}
                        </span>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
        {tab === "device" && (
          <div className="p-5 flex flex-col items-center text-center gap-3">
            <Smartphone className="w-7 h-7 text-[var(--muted)]" aria-hidden />
            <p className="text-sm text-[var(--muted)] max-w-xs">
              {el
                ? "PDF, Word, PowerPoint, Excel ή κείμενο. Κρατιέται το κείμενό του μαζί με τη συζήτηση."
                : "PDF, Word, PowerPoint, Excel or text. Its text is kept with the chat."}
            </p>
            <input
              ref={fileRef}
              type="file"
              accept={DEVICE_ACCEPT}
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = "";
                if (f) void fromDevice(f);
              }}
            />
            <button
              type="button"
              disabled={deviceBusy}
              onClick={() => fileRef.current?.click()}
              className="inline-flex items-center gap-2 h-10 px-4 rounded-xl text-sm font-medium bg-[var(--accent)] text-[var(--on-accent)] hover:bg-[var(--accent-hover)] cursor-pointer disabled:opacity-60"
            >
              {deviceBusy ? <RefreshCw className="w-4 h-4 animate-spin" /> : <Paperclip className="w-4 h-4" />}
              {deviceBusy ? (el ? "Διαβάζω το αρχείο…" : "Reading the file…") : el ? "Διάλεξε αρχείο" : "Choose a file"}
            </button>
            {deviceError && (
              <p role="alert" className="text-sm text-[var(--danger)] max-w-xs">
                {deviceError}
              </p>
            )}
          </div>
        )}
      </div>
    </Modal>
  );
}

/* ------------------------------------------------------------------ */
/* An answer's text: bullets and bold, without raw Markdown or LaTeX   */
/* ------------------------------------------------------------------ */

export function FormattedChatText({ text, isUser }: { text: string; isUser?: boolean }) {
  if (isUser) {
    return <div>{text}</div>;
  }

  // Clean any raw LaTeX/Markdown symbols so chat replies read naturally
  const cleaned = text
    .replace(/\\text(?:bf|it|tt|rm)\{([^}]*)\}/g, "**$1**")
    .replace(/\\(?:underline|emph)\{([^}]*)\}/g, "$1")
    .replace(/\$\$([^$]+)\$\$/g, "$1")
    .replace(/\$([^$\n]+)\$/g, "$1")
    .replace(/(^|[\s(])_([^_\n]+)_([\s).,;:!?]|$)/g, "$1$2$3")
    .replace(/`([^`\n]+)`/g, "$1");

  const renderInlineBold = (line: string) => {
    const parts = line.split(/(\*\*[^*]+\*\*)/g);
    return parts.map((part, idx) => {
      if (part.startsWith("**") && part.endsWith("**") && part.length > 4) {
        return (
          <strong key={idx} className="font-semibold text-[var(--text)]">
            {part.slice(2, -2)}
          </strong>
        );
      }
      return <React.Fragment key={idx}>{part.replace(/\*\*/g, "")}</React.Fragment>;
    });
  };

  const lines = cleaned.split("\n");
  return (
    <div className="space-y-1">
      {lines.map((rawLine, idx) => {
        const trimmed = rawLine.trim();
        if (!trimmed) {
          return <div key={idx} className="h-1.5" />;
        }
        if (/^#{1,6}\s+/.test(trimmed)) {
          const heading = trimmed.replace(/^#{1,6}\s+/, "");
          return (
            <div key={idx} className="font-semibold text-[13px] text-[var(--accent)] pt-1">
              {renderInlineBold(heading)}
            </div>
          );
        }
        if (/^([-•*])\s+/.test(trimmed)) {
          const content = trimmed.replace(/^([-•*])\s+/, "");
          return (
            <div key={idx} className="flex items-start gap-2 pl-1">
              <span className="text-[var(--muted)] select-none">•</span>
              <span className="flex-1">{renderInlineBold(content)}</span>
            </div>
          );
        }
        return <div key={idx}>{renderInlineBold(rawLine)}</div>;
      })}
    </div>
  );
}
