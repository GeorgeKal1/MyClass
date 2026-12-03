import { useEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronDown, Loader2, Reply, Search, Send, Users } from "lucide-react";
import type { Course, Lang, Message, MessageRecipient } from "@myclass/shared";
import { api } from "./api";
import { CloseButton, Modal } from "./docviewer";
import { foldText } from "./notes";

/*
 * Writing eClass messages from myClass: a new message to people of one course, and a reply to a
 * message of the inbox. Both go out through eClass' own forms, so they appear there as sent by the
 * student, and eClass emails a copy when "also by email" is on (its own default).
 */

const field =
  "w-full px-3 py-2 rounded-xl text-sm border border-[var(--border)] bg-[var(--surface)] text-[var(--text)] placeholder:text-[var(--muted)] focus:outline-none focus:border-[var(--accent)]";

function MailingToggle({ lang, value, onChange }: { lang: Lang; value: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="inline-flex items-center gap-2 text-sm text-[var(--muted)] cursor-pointer select-none">
      <input type="checkbox" checked={value} onChange={(e) => onChange(e.target.checked)} className="w-4 h-4 accent-[var(--accent)]" />
      {lang === "el" ? "Και αντίγραφο με email" : "Also send a copy by email"}
    </label>
  );
}

function SendButton({ lang, busy, disabled, label }: { lang: Lang; busy: boolean; disabled: boolean; label?: string }) {
  return (
    <button
      type="submit"
      disabled={disabled || busy}
      className="inline-flex items-center gap-2 h-10 px-4 rounded-xl text-sm font-medium bg-[var(--accent)] text-[var(--on-accent)] hover:bg-[var(--accent-hover)] disabled:opacity-50 disabled:cursor-default cursor-pointer"
    >
      {busy ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden /> : <Send className="w-4 h-4" aria-hidden />}
      {label ?? (lang === "el" ? "Αποστολή" : "Send")}
    </button>
  );
}

/* ------------------------------------------------------------------ */
/* A new message                                                       */
/* ------------------------------------------------------------------ */

export function ComposeMessage({
  lang,
  courses,
  initialCourse,
  onClose,
  onSent,
}: {
  lang: Lang;
  courses: Course[];
  initialCourse?: string;
  onClose: () => void;
  onSent: (text: string) => void;
}) {
  const el = lang === "el";
  const [course, setCourse] = useState(initialCourse ?? "");
  const [people, setPeople] = useState<MessageRecipient[] | null>(null);
  const [loadingPeople, setLoadingPeople] = useState(false);
  const [peopleError, setPeopleError] = useState<string | null>(null);
  const [chosen, setChosen] = useState<string[]>([]);
  const [query, setQuery] = useState("");
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [mailing, setMailing] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const asked = useRef("");

  const sorted = useMemo(() => [...courses].sort((a, b) => a.title.localeCompare(b.title, "el")), [courses]);

  // The people of the chosen course, as eClass offers them to this student
  useEffect(() => {
    setChosen([]);
    setPeople(null);
    setPeopleError(null);
    setQuery("");
    if (!course) return;
    asked.current = course;
    setLoadingPeople(true);
    api
      .messageRecipients(course)
      .then((r) => {
        if (asked.current === course) setPeople(r.recipients);
      })
      .catch((err) => {
        if (asked.current === course) setPeopleError((err as Error).message);
      })
      .finally(() => {
        if (asked.current === course) setLoadingPeople(false);
      });
  }, [course]);

  const shown = useMemo(() => {
    const q = foldText(query.trim());
    return (people ?? []).filter((p) => !q || foldText(p.name).includes(q));
  }, [people, query]);

  const toggle = (id: string) => setChosen((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  const nameOf = (id: string) => people?.find((p) => p.id === id)?.name ?? id;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!course || !chosen.length || !body.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.sendMessage({ courseCode: course, recipients: chosen, subject, body, mailing });
      onSent(res.result.message);
      onClose();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal onClose={onClose} labelledBy="compose-title" className="h-full sm:h-[min(88vh,760px)] sm:max-w-xl" swipeDownToClose>
      <div aria-hidden className="sm:hidden mx-auto mt-2 h-1 w-10 rounded-full bg-[var(--border)]" />
      <header className="flex items-center gap-3 px-4 sm:px-5 pt-3 sm:pt-4 pb-3 border-b border-[var(--border)]">
        <h2 id="compose-title" className="flex-1 min-w-0 text-base">
          {el ? "Νέο μήνυμα" : "New message"}
        </h2>
        <CloseButton lang={lang} onClick={onClose} />
      </header>
      <form onSubmit={submit} className="flex-1 min-h-0 flex flex-col">
        <div className="flex-1 min-h-0 overflow-y-auto scroll-inside px-4 sm:px-5 py-4 space-y-4">
          <div>
            <label htmlFor="compose-course" className="block text-xs font-medium text-[var(--muted)] mb-1.5">
              {el ? "Μάθημα" : "Course"}
            </label>
            <div className="relative">
              <select
                id="compose-course"
                value={course}
                onChange={(e) => setCourse(e.target.value)}
                className={`${field} pr-8 appearance-none cursor-pointer`}
                data-autofocus={initialCourse ? undefined : ""}
              >
                <option value="">{el ? "Διάλεξε μάθημα" : "Choose a course"}</option>
                {sorted.map((c) => (
                  <option key={c.code} value={c.code}>
                    {c.title}
                  </option>
                ))}
              </select>
              <ChevronDown className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 w-4 h-4 text-[var(--muted)]" aria-hidden />
            </div>
          </div>

          {course && (
            <fieldset>
              <legend className="block text-xs font-medium text-[var(--muted)] mb-1.5">
                {el ? "Προς" : "To"}
                {chosen.length > 0 && <span className="text-[var(--text)]"> · {chosen.map(nameOf).join(", ")}</span>}
              </legend>
              {loadingPeople ? (
                <p className="flex items-center gap-2 text-sm text-[var(--muted)] py-2">
                  <Loader2 className="w-4 h-4 animate-spin" aria-hidden />
                  {el ? "Ρωτάω το eClass σε ποιους μπορείς να γράψεις…" : "Asking eClass who you can write to…"}
                </p>
              ) : peopleError ? (
                <p role="alert" className="text-sm text-[var(--danger)] py-1">
                  {peopleError}
                </p>
              ) : people && people.length === 0 ? (
                <p className="text-sm text-[var(--muted)] py-1">
                  {el ? "Το eClass δεν σου επιτρέπει να γράψεις σε κανέναν σε αυτό το μάθημα." : "eClass lets you write to no one in this course."}
                </p>
              ) : (
                people && (
                  <div className="rounded-xl border border-[var(--border)] overflow-hidden">
                    {people.length > 6 && (
                      <div className="relative border-b border-[var(--border)]">
                        <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-[var(--muted)]" aria-hidden />
                        <input
                          value={query}
                          onChange={(e) => setQuery(e.target.value)}
                          placeholder={el ? "Αναζήτηση ονόματος" : "Search by name"}
                          aria-label={el ? "Αναζήτηση ονόματος" : "Search by name"}
                          className="w-full pl-9 pr-3 py-2 text-sm bg-transparent focus:outline-none"
                        />
                      </div>
                    )}
                    <ul className="max-h-52 overflow-y-auto scroll-inside divide-y divide-[var(--border)]">
                      {shown.map((p) => {
                        const on = chosen.includes(p.id);
                        return (
                          <li key={p.id}>
                            <label className="flex items-center gap-3 px-3 py-2 text-sm cursor-pointer hover:bg-[var(--surface-2)]/60">
                              <input type="checkbox" checked={on} onChange={() => toggle(p.id)} className="w-4 h-4 accent-[var(--accent)]" />
                              <span className="flex-1 min-w-0 truncate">{p.name}</span>
                              {p.group && <Users className="w-4 h-4 text-[var(--muted)] shrink-0" aria-label={el ? "Ομάδα" : "Group"} />}
                            </label>
                          </li>
                        );
                      })}
                      {shown.length === 0 && <li className="px-3 py-2 text-sm text-[var(--muted)]">{el ? "Κανένα όνομα δεν ταιριάζει." : "No name matches."}</li>}
                    </ul>
                  </div>
                )
              )}
            </fieldset>
          )}

          <div>
            <label htmlFor="compose-subject" className="block text-xs font-medium text-[var(--muted)] mb-1.5">
              {el ? "Θέμα" : "Subject"}
            </label>
            <input id="compose-subject" value={subject} onChange={(e) => setSubject(e.target.value)} maxLength={250} className={field} />
          </div>
          <div>
            <label htmlFor="compose-body" className="block text-xs font-medium text-[var(--muted)] mb-1.5">
              {el ? "Μήνυμα" : "Message"}
            </label>
            <textarea id="compose-body" value={body} onChange={(e) => setBody(e.target.value)} rows={7} maxLength={20_000} className={`${field} resize-y`} />
          </div>
          {error && (
            <p role="alert" className="text-sm text-[var(--danger)]">
              {error}
            </p>
          )}
        </div>
        <footer className="shrink-0 flex flex-wrap items-center justify-between gap-3 px-4 sm:px-5 py-3 border-t border-[var(--border)] pb-[calc(0.75rem+env(safe-area-inset-bottom))] sm:pb-3">
          <MailingToggle lang={lang} value={mailing} onChange={setMailing} />
          <SendButton lang={lang} busy={busy} disabled={!course || !chosen.length || !body.trim()} />
        </footer>
      </form>
    </Modal>
  );
}

/* ------------------------------------------------------------------ */
/* A reply under an open message                                       */
/* ------------------------------------------------------------------ */

export function ReplyBox({ lang, message }: { lang: Lang; message: Message }) {
  const el = lang === "el";
  const [open, setOpen] = useState(false);
  const [body, setBody] = useState("");
  const [mailing, setMailing] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState<string | null>(null);
  const textRef = useRef<HTMLTextAreaElement>(null);

  // Another message opened: a fresh, closed reply box
  useEffect(() => {
    setOpen(false);
    setBody("");
    setError(null);
    setSent(null);
  }, [message.id]);

  useEffect(() => {
    if (open) textRef.current?.focus();
  }, [open]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!body.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api.replyToMessage(message.id, { body, mailing });
      setSent(res.result.message);
      setOpen(false);
      setBody("");
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (!open) {
    return (
      <div className="pt-3 border-t border-[var(--border)] flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={() => {
            setSent(null);
            setOpen(true);
          }}
          className="inline-flex items-center gap-2 h-9 px-3.5 rounded-xl text-sm font-medium border border-[var(--border-strong)] hover:bg-[var(--surface-2)] cursor-pointer"
        >
          <Reply className="w-4 h-4" aria-hidden />
          {el ? "Απάντηση" : "Reply"}
        </button>
        {sent && (
          <span role="status" className="inline-flex items-center gap-1.5 text-sm text-[var(--accent)]">
            <Check className="w-4 h-4" aria-hidden />
            {sent}
          </span>
        )}
      </div>
    );
  }

  return (
    <form onSubmit={submit} className="pt-3 border-t border-[var(--border)] space-y-3">
      <p className="text-xs text-[var(--muted)]">
        {el ? "Προς" : "To"} <span className="text-[var(--text)]">{message.sender}</span> · Re: {message.subject}
      </p>
      <textarea
        ref={textRef}
        value={body}
        onChange={(e) => setBody(e.target.value)}
        rows={5}
        maxLength={20_000}
        aria-label={el ? "Η απάντησή σου" : "Your reply"}
        placeholder={el ? "Γράψε την απάντησή σου" : "Write your reply"}
        className={`${field} resize-y`}
      />
      {error && (
        <p role="alert" className="text-sm text-[var(--danger)]">
          {error}
        </p>
      )}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <MailingToggle lang={lang} value={mailing} onChange={setMailing} />
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setOpen(false)}
            className="h-10 px-3.5 rounded-xl text-sm text-[var(--muted)] hover:text-[var(--text)] hover:bg-[var(--surface-2)] cursor-pointer"
          >
            {el ? "Άκυρο" : "Cancel"}
          </button>
          <SendButton lang={lang} busy={busy} disabled={!body.trim()} />
        </div>
      </div>
    </form>
  );
}
