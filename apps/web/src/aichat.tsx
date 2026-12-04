import React, { useEffect, useRef, useState } from "react";
import { RefreshCw, Send } from "lucide-react";
import type { Lang } from "@myclass/shared";
import { AiBot, setAiMood } from "./motion";
import { motionReduced } from "./gestures";
import { RichText } from "./richtext";

/* ================================================================== */
/* A short chat with the AI about one thing: a note, a course file      */
/* ================================================================== */

export type ChatTurn = { id: string; role: "user" | "assistant"; text: string; failed?: boolean };
export type ChatHistory = Array<{ role: "user" | "assistant"; text: string }>;

/** Each chat (a note's, a file's), kept while the app is open: closing the panel loses nothing. */
const chatMemory = new Map<string, ChatTurn[]>();

export function AiChat({
  lang,
  memoryKey,
  ask,
  title,
  intro,
  prompts,
  placeholder,
  busyLabel,
  beforeInput,
  answerAction,
}: {
  lang: Lang;
  /** Which chat this is (a note id, a file): its turns come back when it opens again. */
  memoryKey: string;
  /** One question with the turns before it (oldest first); resolves to the answer. */
  ask: (question: string, history: ChatHistory) => Promise<string>;
  title: string;
  intro: string;
  prompts: string[];
  placeholder: string;
  busyLabel: string;
  /** Above the question field (a toggle, say). */
  beforeInput?: React.ReactNode;
  /** Under each answer (add it to the note, copy it). */
  answerAction?: (turn: ChatTurn) => React.ReactNode;
}) {
  const el = lang === "el";
  const [turns, setTurns] = useState<ChatTurn[]>(() => chatMemory.get(memoryKey) ?? []);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    const s = scrollRef.current;
    if (s) s.scrollTo({ top: s.scrollHeight, behavior: motionReduced() ? "auto" : "smooth" });
  }, [turns, busy]);

  /** The memory is the record, so an answer that arrives after the panel closed is there next time. */
  const push = (turn: ChatTurn) => {
    const next = [...(chatMemory.get(memoryKey) ?? []), turn];
    chatMemory.set(memoryKey, next);
    if (mounted.current) setTurns(next);
  };

  const send = async (q: string) => {
    const question = q.trim();
    if (!question || busy) return;
    setInput("");
    const history = (chatMemory.get(memoryKey) ?? [])
      .filter((t) => !t.failed)
      .slice(-10)
      .map((t) => ({ role: t.role, text: t.text.slice(0, 8000) }));
    push({ id: `u${Date.now()}`, role: "user", text: question.slice(0, 2000) });
    setBusy(true);
    setAiMood("thinking");
    try {
      const text = await ask(question.slice(0, 2000), history);
      push({ id: `a${Date.now()}`, role: "assistant", text });
      setAiMood("happy");
    } catch (err) {
      push({ id: `e${Date.now()}`, role: "assistant", text: (err as Error).message, failed: true });
      setAiMood("idle");
    } finally {
      if (mounted.current) setBusy(false);
    }
  };

  return (
    <div className="flex-1 min-h-0 flex flex-col">
      <div ref={scrollRef} className="scroll-inside flex-1 min-h-0 overflow-y-auto p-4 space-y-3">
        {turns.length === 0 ? (
          <div className="min-h-full flex flex-col items-center justify-center gap-3 py-6 text-center">
            <span className="w-11 h-11 rounded-2xl bg-[var(--accent-soft)] text-[var(--accent-text)] flex items-center justify-center">
              <AiBot className="w-5 h-5" />
            </span>
            <div className="max-w-xs space-y-1">
              <p className="text-sm font-medium">{title}</p>
              <p className="text-xs text-[var(--muted)]">{intro}</p>
            </div>
            <div className="flex flex-wrap justify-center gap-1.5 pt-1">
              {prompts.map((p) => (
                <button
                  key={p}
                  type="button"
                  onClick={() => void send(p)}
                  className="text-sm px-3 py-1.5 rounded-xl border border-[var(--border)] bg-[var(--surface-2)] hover:border-[var(--accent)] cursor-pointer"
                >
                  {p}
                </button>
              ))}
            </div>
          </div>
        ) : (
          turns.map((t) =>
            t.role === "user" ? (
              <div key={t.id} className="flex justify-end">
                <div className="wrap-any max-w-[85%] rounded-2xl px-3.5 py-2 text-sm whitespace-pre-wrap bg-[var(--accent)] text-[var(--on-accent)]">
                  {t.text}
                </div>
              </div>
            ) : (
              <div key={t.id} className="flex flex-col items-start gap-1">
                <div
                  className={`wrap-any max-w-[92%] rounded-2xl px-3.5 py-2.5 text-sm leading-relaxed ${
                    t.failed ? "bg-[var(--danger-soft)] text-[var(--danger)] whitespace-pre-wrap" : "bg-[var(--surface-2)]"
                  }`}
                >
                  {t.failed ? t.text : <RichText text={t.text} />}
                </div>
                {!t.failed && answerAction?.(t)}
              </div>
            ),
          )
        )}
        {busy && (
          <div className="step-in flex items-center gap-2 text-sm text-[var(--muted)]">
            <RefreshCw className="w-3.5 h-3.5 animate-spin text-[var(--accent)]" aria-hidden />
            {busyLabel}
          </div>
        )}
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          void send(input);
        }}
        className="shrink-0 p-3 border-t border-[var(--border)] pb-[calc(0.75rem+env(safe-area-inset-bottom))] sm:pb-3"
      >
        {beforeInput}
        <div className="flex items-center gap-2">
          <input
            value={input}
            onChange={(e) => {
              setInput(e.target.value);
              if (!busy) setAiMood(e.target.value.trim() ? "listening" : "idle");
            }}
            onBlur={() => !busy && setAiMood("idle")}
            maxLength={2000}
            placeholder={placeholder}
            aria-label={el ? "Ερώτηση" : "Question"}
            className="flex-1 min-w-0 h-10 px-3.5 rounded-xl text-sm border border-[var(--border)] bg-[var(--surface)] outline-none focus:border-[var(--accent)]"
          />
          <button
            type="submit"
            disabled={busy || !input.trim()}
            aria-label={el ? "Αποστολή" : "Send"}
            className="shrink-0 w-10 h-10 rounded-xl inline-flex items-center justify-center bg-[var(--accent)] text-[var(--on-accent)] hover:bg-[var(--accent-hover)] cursor-pointer disabled:opacity-50 disabled:cursor-default"
          >
            <Send className="w-4 h-4" />
          </button>
        </div>
      </form>
    </div>
  );
}
