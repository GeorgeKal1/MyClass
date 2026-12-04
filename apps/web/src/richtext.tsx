import katex from "katex";
import "katex/dist/katex.min.css";
import React, { useMemo } from "react";

/* ------------------------------------------------------------------ */
/* AI text: headings, bullets, **bold**, `code` and LaTeX math          */
/* ------------------------------------------------------------------ */

export type Piece = { kind: "text"; text: string } | { kind: "math"; tex: string; display: boolean; raw: string };

/**
 * Math inside a text: `$$…$$` and `\[…\]` as a block, `$…$` and `\(…\)` in the line. A single "$"
 * opens only before a non-space and not right after a letter or digit, and closes only after a
 * non-space and not before a digit, so prices like "5$ ή 10$" stay text.
 */
const MATH = /\$\$([\s\S]+?)\$\$|\\\[([\s\S]+?)\\\]|\\\(([\s\S]+?)\\\)|(?<![\\$\p{L}\p{N}])\$(?![\s$])((?:\\\$|[^$\n])+?)(?<![\s\\])\$(?![\p{L}\p{N}$])/gu;

/** The text cut into plain parts and formulas, in order. */
export function splitMath(text: string): Piece[] {
  const out: Piece[] = [];
  let last = 0;
  for (const m of text.matchAll(MATH)) {
    const at = m.index ?? 0;
    if (at > last) out.push({ kind: "text", text: text.slice(last, at) });
    const display = m[1] !== undefined || m[2] !== undefined;
    const tex = (m[1] ?? m[2] ?? m[3] ?? m[4] ?? "").trim();
    if (tex) out.push({ kind: "math", tex, display, raw: m[0] });
    else out.push({ kind: "text", text: m[0] });
    last = at + m[0].length;
  }
  if (last < text.length) out.push({ kind: "text", text: text.slice(last) });
  return out;
}

export function hasMath(text: string): boolean {
  return splitMath(text).some((p) => p.kind === "math");
}

/** KaTeX's HTML for a formula. A formula KaTeX can't read shows as its source, in red, never as an error. */
export function mathHtml(tex: string, display: boolean): string {
  return katex.renderToString(tex, { displayMode: display, throwOnError: false, strict: "ignore", trust: false, output: "htmlAndMathml" });
}

/** One formula. */
export function Formula({ tex, display = false }: { tex: string; display?: boolean }) {
  const html = useMemo(() => mathHtml(tex, display), [tex, display]);
  return display ? (
    <div className="math-block" dangerouslySetInnerHTML={{ __html: html }} />
  ) : (
    <span className="math-inline" dangerouslySetInnerHTML={{ __html: html }} />
  );
}

/** **bold** and `code` in plain text; never HTML. */
function Marks({ text }: { text: string }) {
  return (
    <>
      {text.split(/(\*\*[^*\n]+\*\*|`[^`\n]+`)/g).map((part, i) => {
        if (part.length > 4 && part.startsWith("**") && part.endsWith("**")) {
          return (
            <strong key={i} className="font-semibold">
              {part.slice(2, -2)}
            </strong>
          );
        }
        if (part.length > 2 && part.startsWith("`") && part.endsWith("`")) {
          return (
            <code key={i} className="px-1 py-px rounded bg-[var(--surface-2)] text-[0.85em] font-mono">
              {part.slice(1, -1)}
            </code>
          );
        }
        return <React.Fragment key={i}>{part.replace(/\*\*/g, "")}</React.Fragment>;
      })}
    </>
  );
}

/** A line's words with its formulas drawn. */
export function InlineText({ text }: { text: string }) {
  return (
    <>
      {splitMath(text).map((p, i) =>
        p.kind === "math" ? <Formula key={i} tex={p.tex} display={false} /> : <Marks key={i} text={p.text} />,
      )}
    </>
  );
}

type Block =
  | { kind: "math"; tex: string }
  | { kind: "gap" }
  | { kind: "heading"; text: string }
  | { kind: "bullet"; text: string; depth: number }
  | { kind: "number"; n: string; text: string }
  | { kind: "line"; text: string };

function blocksOf(text: string): Block[] {
  const blocks: Block[] = [];
  const lines = (chunk: string) => {
    for (const raw of chunk.split("\n")) {
      const line = raw.trimEnd();
      const t = line.trim();
      if (!t) {
        if (blocks.length && blocks[blocks.length - 1].kind !== "gap") blocks.push({ kind: "gap" });
        continue;
      }
      // A formula alone on its line is shown like a $$…$$ one
      const pieces = splitMath(t);
      if (pieces.length === 1 && pieces[0].kind === "math") {
        blocks.push({ kind: "math", tex: pieces[0].tex });
        continue;
      }
      const heading = t.match(/^#{1,6}\s+(.*)$/);
      const bullet = line.match(/^(\s*)[-•*]\s+(.*)$/);
      const number = t.match(/^(\d{1,3})[.)]\s+(.*)$/);
      if (heading) blocks.push({ kind: "heading", text: heading[1] });
      else if (bullet) blocks.push({ kind: "bullet", text: bullet[2], depth: bullet[1].length >= 2 ? 1 : 0 });
      else if (number) blocks.push({ kind: "number", n: number[1], text: number[2] });
      else blocks.push({ kind: "line", text: t });
    }
  };
  // Formulas on a line of their own ($$…$$, \[…\]) are blocks, even across lines
  let rest = "";
  for (const p of splitMath(text.replace(/\r\n?/g, "\n"))) {
    if (p.kind === "math" && p.display) {
      lines(rest);
      rest = "";
      blocks.push({ kind: "math", tex: p.tex });
    } else {
      rest += p.kind === "math" ? p.raw : p.text;
    }
  }
  lines(rest);
  while (blocks.length && blocks[blocks.length - 1].kind === "gap") blocks.pop();
  return blocks;
}

/**
 * AI text as the student reads it: headings, "• " and numbered lists, **bold**, `code`, and math
 * written in LaTeX drawn as formulas. Never HTML from the text itself.
 */
export function RichText({ text, className = "" }: { text: string; className?: string }) {
  const blocks = useMemo(() => blocksOf(text), [text]);
  return (
    <div className={`rich-text space-y-1 ${className}`}>
      {blocks.map((b, i) => {
        switch (b.kind) {
          case "gap":
            return <div key={i} className="h-1.5" aria-hidden />;
          case "math":
            return <Formula key={i} tex={b.tex} display />;
          case "heading":
            return (
              <div key={i} className="font-semibold text-[var(--accent-text)] pt-1">
                <InlineText text={b.text} />
              </div>
            );
          case "bullet":
            return (
              <div key={i} className={`flex items-start gap-2 ${b.depth ? "pl-5" : "pl-1"}`}>
                <span className="text-[var(--muted)] select-none">•</span>
                <span className="flex-1 min-w-0">
                  <InlineText text={b.text} />
                </span>
              </div>
            );
          case "number":
            return (
              <div key={i} className="flex items-start gap-2 pl-1">
                <span className="text-[var(--muted)] select-none tabular-nums">{b.n}.</span>
                <span className="flex-1 min-w-0">
                  <InlineText text={b.text} />
                </span>
              </div>
            );
          default:
            return (
              <div key={i}>
                <InlineText text={b.text} />
              </div>
            );
        }
      })}
    </div>
  );
}
