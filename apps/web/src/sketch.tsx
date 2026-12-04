import React, { forwardRef, memo, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Eraser, GripHorizontal, Highlighter, Move, PenLine, Redo2, Trash2, Undo2, WrapText } from "lucide-react";
import {
  NOTE_LIMITS,
  SKETCH_WIDTH,
  type InkColor,
  type InkStroke,
  type Lang,
  type Note,
  type NoteDrawing,
  type NoteSketch,
} from "@myclass/shared";
import { motionReduced } from "./gestures";
import { mathHtml, splitMath } from "./richtext";

/* ================================================================== */
/* A note's drawings: frames the student places, sizes and shapes       */
/* ================================================================== */

/*
 * A drawing is placed one of two ways, the student's choice per drawing (the last choice is used for
 * new ones):
 * - "In the text" (anchor "text"): it sits in the note's text like one big letter; the text keeps its
 *   place in `body` and the browser gives it room in its line, so it moves with the words.
 * - "Free" (anchor "page"): it stays where it was put on the page (x, y from the top of the text),
 *   beside or over the words, whatever the text does. It has no place in `body`.
 *
 * In the text, the browser gives it room in its line. Its size is in page units (the note is SKETCH_WIDTH of them wide
 * on every screen), so it keeps its share of the line on the PC and on the phone. A drawing shows its
 * ink like an SVG viewBox: the corner handle scales the ink with the frame (size), an edge handle
 * shows more or less paper (shape), the grip above it moves it to another place in the text.
 * Colours are names (--ink-* in index.css), so the same ink reads on the light and the dark page.
 */

type Tool = "pen" | "highlighter" | "eraser";
type Handle = "e" | "s" | "se";
type Geo = { w: number; h: number; scale: number; ox: number; oy: number };
type Bounds = { x0: number; y0: number; x1: number; y1: number };
type Gesture =
  | { kind: "ink"; pointer: number; points: number[]; erased: Set<InkStroke> }
  | { kind: "frame"; pointer: number; handle: Handle; start: Geo; x0: number; y0: number; ink: Bounds | null; last: Geo | null };

const PEN_COLORS: InkColor[] = ["ink", "accent", "red", "blue", "green"];
const HIGHLIGHT_COLORS: InkColor[] = ["yellow", "green", "blue", "red"];
/** Pen widths and the highlighter, in page units (the ink is stored in the frame's own units). */
const PEN_SIZES = [3, 6, 12];
const HIGHLIGHT_SIZE = 28;
/** One page unit in CSS. */
const U = `${100 / SKETCH_WIDTH}cqw`;
const NEW_WIDTH = 480;
const NEW_HEIGHT = 300;
const MIN_SIDE = 100;
const MIN_SCALE = 0.2;
const MAX_SCALE = 5;
const MAX_BOTTOM = NOTE_LIMITS.sketchHeight;
/** Points closer than this to the previous one (page units) add nothing but size. */
const MIN_STEP = 1.5;
const HANDLES: Handle[] = ["e", "s", "se"];
const ANCHOR_KEY = "myclass.drawing.anchor";

/** Placed freely on the page rather than in the text. */
export const isFree = (d: NoteDrawing) => d.anchor === "page";

function preferredAnchor(): NoteDrawing["anchor"] {
  try {
    return localStorage.getItem(ANCHOR_KEY) === "page" ? "page" : "text";
  } catch {
    return "text";
  }
}
function rememberAnchor(a: NoteDrawing["anchor"]) {
  try {
    localStorage.setItem(ANCHOR_KEY, a);
  } catch {
    /* private mode */
  }
}

export function inkVar(color: InkColor): string {
  return `var(--ink-${color})`;
}

const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi);
const r1 = (v: number) => Math.round(v * 10) / 10;

/** The old single sketch of a note, as a drawing below its text. */
export function legacyDrawings(sketch: NoteSketch | undefined): NoteDrawing[] {
  if (!sketch?.strokes.length) return [];
  return [{ id: "sketch", anchor: "text", x: 0, y: 0, w: SKETCH_WIDTH, h: sketch.height, strokes: sketch.strokes }];
}

export function drawingsOf(note: Note): NoteDrawing[] {
  return note.drawings ?? legacyDrawings(note.sketch);
}

export function hasDrawing(note: Note): boolean {
  return Boolean(note.sketch?.strokes.length || note.drawings?.some((d) => d.strokes.length));
}

function newDrawingId(): string {
  return `d${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
}

/** Smooth path through the points: quadratic curves between the midpoints. */
function pathOf(p: number[]): string {
  const n = p.length / 2;
  if (n === 0) return "";
  // A tap is a dot: a zero-length line with round caps
  if (n === 1) return `M${p[0]} ${p[1]}l0.01 0`;
  let d = `M${p[0]} ${p[1]}`;
  for (let i = 1; i < n - 1; i++) {
    const x = p[i * 2];
    const y = p[i * 2 + 1];
    d += `Q${x} ${y} ${(x + p[i * 2 + 2]) / 2} ${(y + p[i * 2 + 3]) / 2}`;
  }
  return `${d}L${p[(n - 1) * 2]} ${p[(n - 1) * 2 + 1]}`;
}

const StrokePath = memo(function StrokePath({ stroke }: { stroke: InkStroke }) {
  return (
    <path
      d={pathOf(stroke.points)}
      fill="none"
      stroke={inkVar(stroke.color)}
      strokeWidth={stroke.size}
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeOpacity={stroke.tool === "highlighter" ? 0.38 : 1}
    />
  );
});

/** Highlighter under the pen, like ink on paper. */
const Ink = memo(function Ink({ strokes, erasing }: { strokes: InkStroke[]; erasing?: Set<InkStroke> }) {
  const marks = strokes.filter((s) => s.tool === "highlighter");
  const pens = strokes.filter((s) => s.tool !== "highlighter");
  return (
    <>
      {marks.map((s, i) => (
        <g key={`h${i}`} opacity={erasing?.has(s) ? 0.2 : undefined}>
          <StrokePath stroke={s} />
        </g>
      ))}
      {pens.map((s, i) => (
        <g key={`p${i}`} opacity={erasing?.has(s) ? 0.2 : undefined}>
          <StrokePath stroke={s} />
        </g>
      ))}
    </>
  );
});

/** Where a free drawing's ink is: a tap there picks it (elsewhere the text under it can be clicked). */
function InkHit({ strokes }: { strokes: InkStroke[] }) {
  const b = inkBounds(strokes);
  if (!b) return null;
  const m = 12;
  return <rect className="ink-hit" x={b.x0 - m} y={b.y0 - m} width={b.x1 - b.x0 + m * 2} height={b.y1 - b.y0 + m * 2} fill="transparent" />;
}

/** Does a circle at (x, y) touch this stroke? */
function touches(s: InkStroke, x: number, y: number, radius: number): boolean {
  const r = radius + s.size / 2;
  const r2 = r * r;
  const p = s.points;
  for (let i = 0; i < p.length; i += 2) {
    const dx = p[i] - x;
    const dy = p[i + 1] - y;
    if (dx * dx + dy * dy <= r2) return true;
    // The segment to the next point, so a quick stroke with far-apart points is still hit
    if (i + 3 < p.length) {
      const ex = p[i + 2] - p[i];
      const ey = p[i + 3] - p[i + 1];
      const len2 = ex * ex + ey * ey;
      if (len2 > 0) {
        const t = Math.max(0, Math.min(1, ((x - p[i]) * ex + (y - p[i + 1]) * ey) / len2));
        const qx = p[i] + t * ex - x;
        const qy = p[i + 1] + t * ey - y;
        if (qx * qx + qy * qy <= r2) return true;
      }
    }
  }
  return false;
}

const boundsCache = new WeakMap<InkStroke[], Bounds | null>();
/** Where the ink is (its points), in ink units: a frame never shrinks past it. */
function inkBounds(strokes: InkStroke[]): Bounds | null {
  if (boundsCache.has(strokes)) return boundsCache.get(strokes)!;
  let b: Bounds | null = null;
  for (const s of strokes) {
    for (let i = 0; i < s.points.length; i += 2) {
      const x = s.points[i];
      const y = s.points[i + 1];
      if (!b) b = { x0: x, y0: y, x1: x, y1: y };
      else {
        if (x < b.x0) b.x0 = x;
        if (x > b.x1) b.x1 = x;
        if (y < b.y0) b.y0 = y;
        if (y > b.y1) b.y1 = y;
      }
    }
  }
  boundsCache.set(strokes, b);
  return b;
}

/** A stroke that ran off the paper keeps only its pieces on it, like a pen leaving the page. */
function clipStroke(s: InkStroke, box: Bounds): InkStroke[] {
  const runs: number[][] = [];
  let run: number[] | null = null;
  for (let i = 0; i < s.points.length; i += 2) {
    const x = s.points[i];
    const y = s.points[i + 1];
    if (x >= box.x0 && x <= box.x1 && y >= box.y0 && y <= box.y1) {
      if (!run) runs.push((run = []));
      run.push(x, y);
    } else {
      run = null;
    }
  }
  return runs.map((points) => ({ ...s, points }));
}

const geoOf = (d: NoteDrawing): Geo => ({ w: d.w, h: d.h, scale: d.scale ?? 1, ox: d.ox ?? 0, oy: d.oy ?? 0 });

/**
 * A handle dragged by (dx, dy) page units. The corner of a drawing with ink scales it; the edges (and
 * the corner of an empty one) give it more or less paper without moving the ink.
 */
function resizeGeo(g: Geo, handle: Handle, dx: number, dy: number, ink: Bounds | null): Geo {
  if (ink && handle === "se") {
    // Along the frame's diagonal, so the shape holds whichever way the hand drifts
    const want = ((g.w + dx) * g.w + (g.h + dy) * g.h) / (g.w * g.w + g.h * g.h);
    const kMin = Math.max(MIN_SCALE / g.scale, MIN_SIDE / g.w, MIN_SIDE / g.h);
    const kMax = Math.min(MAX_SCALE / g.scale, SKETCH_WIDTH / g.w, MAX_BOTTOM / g.h);
    const k = kMin > kMax ? 1 : clamp(want, kMin, kMax);
    return { ...g, w: g.w * k, h: g.h * k, scale: g.scale * k };
  }
  const next = { ...g };
  if (handle !== "s") next.w = clamp(g.w + dx, Math.max(MIN_SIDE, ink ? (ink.x1 - g.ox) * g.scale : 0), SKETCH_WIDTH);
  if (handle !== "e") next.h = clamp(g.h + dy, Math.max(MIN_SIDE, ink ? (ink.y1 - g.oy) * g.scale : 0), MAX_BOTTOM);
  return next;
}

/* ------------------------------------------------------------------ */
/* The text and the drawings in it                                     */
/* ------------------------------------------------------------------ */

const TOKEN = /￼([A-Za-z0-9_-]{1,64})￼/g;
const tokenOf = (id: string) => `￼${id}￼`;
/** Where our own copy of a cut or copied text keeps its drawings (other apps get the words only). */
const CLIP = "application/x-myclass-note";

/** The words of a note, without the places of its drawings. */
export function stripDrawings(body: string): string {
  return body.replace(TOKEN, "").replace(/￼/g, "");
}

/** The same length as `body`, with the places of drawings blanked: searching never matches inside one. */
export function maskDrawings(body: string): string {
  return body.replace(TOKEN, (t) => "￼".repeat(t.length));
}

/**
 * The body with every drawing in it exactly once. A drawing the text has no place for (made before
 * drawings sat in the text, or left out by an AI rewrite) goes on its own line at the end.
 */
function placeDrawings(body: string, drawings: NoteDrawing[]): string {
  const known = new Set(drawings.map((d) => d.id));
  const seen = new Set<string>();
  let value = body.replace(TOKEN, (t, id: string) => {
    if (!known.has(id) || seen.has(id)) return "";
    seen.add(id);
    return t;
  });
  for (const d of [...drawings].sort((a, b) => a.y - b.y)) {
    if (!seen.has(d.id)) value += `${value && !value.endsWith("\n") ? "\n" : ""}${tokenOf(d.id)}`;
  }
  return value;
}

/** A formula of the text: where its LaTeX source starts, the source with its "$" marks, and what to draw. */
type MathSpan = { from: number; raw: string; tex: string; display: boolean };

/** The formulas of a note's text (never across a drawing), in order. */
function mathSpans(value: string): MathSpan[] {
  const out: MathSpan[] = [];
  let pos = 0;
  value.split(TOKEN).forEach((part, i) => {
    if (i % 2) {
      pos += part.length + 2;
      return;
    }
    for (const p of splitMath(part)) {
      if (p.kind === "math") out.push({ from: pos, raw: p.raw, tex: p.tex, display: p.display });
      pos += p.kind === "math" ? p.raw.length : p.text.length;
    }
  });
  return out;
}

/** The caret is in a formula's source: after its first character and up to its end. */
const inSpan = (s: MathSpan, at: number) => at > s.from && at <= s.from + s.raw.length;

const isFiller = (n: Node) => n instanceof HTMLElement && n.hasAttribute("data-filler");

/** The text of the editor's content: drawings as their places, whatever else the browser made as lines. */
function serialize(root: Node): string {
  let out = "";
  const walk = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      out += (node as Text).data;
      return;
    }
    if (node instanceof Element) {
      // A drawn formula stands for its LaTeX source
      const math = node.getAttribute("data-math");
      if (math !== null) {
        out += math;
        return;
      }
      const id = node.getAttribute("data-drawing");
      if (id) {
        out += tokenOf(id);
        return;
      }
      if (isFiller(node)) return;
      if (node.tagName === "BR") {
        out += "\n";
        return;
      }
      if ((node.tagName === "DIV" || node.tagName === "P") && out && !out.endsWith("\n")) out += "\n";
    }
    node.childNodes.forEach(walk);
  };
  root.childNodes.forEach(walk);
  return out;
}

/** The place in the text of a point of the editor. */
function offsetOf(root: HTMLElement, node: Node, offset: number): number {
  const range = document.createRange();
  range.setStart(root, 0);
  range.setEnd(node, offset);
  return serialize(range.cloneContents()).length;
}

/** The point of the editor at a place in the text. */
function pointAt(root: HTMLElement, at: number): [Node, number] {
  let left = at;
  const find = (parent: Node): [Node, number] | null => {
    for (let i = 0; i < parent.childNodes.length; i++) {
      const n = parent.childNodes[i];
      if (isFiller(n)) return [parent, i];
      if (n.nodeType === Node.TEXT_NODE) {
        const len = (n as Text).data.length;
        if (left <= len) return [n, left];
        left -= len;
      } else if (n instanceof Element && (n.hasAttribute("data-drawing") || n.hasAttribute("data-math") || n.tagName === "BR")) {
        const len = serialize({ childNodes: [n] } as unknown as Node).length;
        if (left < len) return [parent, i];
        left -= len;
      } else {
        const inside = find(n);
        if (inside) return inside;
      }
    }
    return null;
  };
  return find(root) ?? [root, root.childNodes.length];
}

function selectionIn(root: HTMLElement): [number, number] | null {
  const sel = window.getSelection();
  if (!sel?.rangeCount) return null;
  const r = sel.getRangeAt(0);
  if (!root.contains(r.startContainer) || !root.contains(r.endContainer)) return null;
  return [offsetOf(root, r.startContainer, r.startOffset), offsetOf(root, r.endContainer, r.endOffset)];
}

function setSelection(root: HTMLElement, from: number, to = from) {
  const sel = window.getSelection();
  if (!sel) return;
  const a = pointAt(root, from);
  const b = to === from ? a : pointAt(root, to);
  sel.setBaseAndExtent(a[0], a[1], b[0], b[1]);
}

/** The caret the browser would put at a point of the screen. */
function caretFromPoint(x: number, y: number): Range | null {
  const doc = document as Document & { caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null };
  const pos = doc.caretPositionFromPoint?.(x, y);
  if (pos) {
    const r = document.createRange();
    r.setStart(pos.offsetNode, pos.offset);
    return r;
  }
  return document.caretRangeFromPoint?.(x, y) ?? null;
}

/** Where a drawing sits: the drawing, and its place in the text without it. */
type Placed = { d: NoteDrawing; at: number } | null;
/** One step of the drawings' own undo: how a drawing was and how it became. */
type Step = { id: string; before: Placed; after: Placed };

export interface NoteTextHandle {
  /** The pen button: a new drawing where the caret is, ready to draw in. */
  addNew: () => void;
  focusStart: () => void;
}

/**
 * The note's text, with its drawings sitting in it like letters: each takes its own room in its
 * line, moves with the words around it, and is deleted, cut and pasted like them.
 */
export const NoteText = forwardRef<
  NoteTextHandle,
  {
    lang: Lang;
    body: string;
    drawings: NoteDrawing[];
    onChange: (patch: { body?: string; drawings?: NoteDrawing[] }) => void;
    /** The matches of "Find", as places in `body` with its drawings placed. */
    ranges: Array<[number, number]>;
    current: number;
    onFind: () => void;
    /** Where the drawing tools go: a row under the note's toolbar. */
    toolsHost: HTMLElement | null;
    /** Phones: the page scrolls under bars at the top and the bottom. */
    compact: boolean;
    /** A drawing is selected (its tools are showing). */
    onActiveChange: (active: boolean) => void;
  }
>(function NoteText({ lang, body, drawings, onChange, ranges, current, onFind, toolsHost, compact, onActiveChange }, ref) {
  const el = lang === "el";
  const value = placeDrawings(
    body,
    drawings.filter((d) => !isFree(d)),
  );
  const pageRef = useRef<HTMLDivElement>(null);
  const textRef = useRef<HTMLDivElement>(null);
  /** Where free drawings sit, over the text. */
  const freeRef = useRef<HTMLDivElement>(null);
  const liveRef = useRef<SVGPathElement>(null);
  /** The element each drawing sits in, inside the text. Kept, so undo and moves bring the same one back. */
  const hosts = useRef(new Map<string, HTMLSpanElement>());
  /** Drawings deleted with the text, in case typing's own undo brings their places back. */
  const removed = useRef(new Map<string, NoteDrawing>());
  /** The caret's last place, for a new drawing after the pen button took the focus. */
  const caret = useRef<number | null>(null);
  const composing = useRef(false);
  const [, setTick] = useState(0);
  const redraw = () => setTick((n) => n + 1);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  /** The drawing being resized, until the pointer lets go. */
  const [draft, setDraft] = useState<{ id: string; g: Geo } | null>(null);
  /** Where a dragged drawing would land. */
  const [drop, setDrop] = useState<{ at: number; x: number; y: number; h: number } | null>(null);
  /** A free drawing being moved, until the pointer lets go (page units). */
  const [moving, setMoving] = useState<{ id: string; x: number; y: number; sx: number; sy: number; px: number; py: number } | null>(null);
  const [tool, setTool] = useState<Tool>("pen");
  const [penColor, setPenColor] = useState<InkColor>("ink");
  const [markColor, setMarkColor] = useState<InkColor>("yellow");
  const [penSize, setPenSize] = useState(PEN_SIZES[0]);
  const [erasing, setErasing] = useState<Set<InkStroke>>(() => new Set());
  const [toast, setToast] = useState<{ text: string; undo?: () => void } | null>(null);
  const gesture = useRef<Gesture | null>(null);
  /** Once a stylus has touched the page, fingers draw nothing (the palm resting on the screen). */
  const stylusSeen = useRef(false);
  const scrollToSelected = useRef(false);
  const undoStack = useRef<Step[]>([]);
  const redoStack = useRef<Step[]>([]);

  const selected = drawings.find((d) => d.id === selectedId) ?? null;
  const geoFor = (d: NoteDrawing): Geo => (draft?.id === d.id ? draft.g : geoOf(d));
  // What the text and the drawings are right now, for handlers that outlive a render
  const latest = useRef({ value, drawings });
  latest.current = { value, drawings };

  /* ---- The text's content ---- */
  const hostFor = (id: string): HTMLSpanElement => {
    let host = hosts.current.get(id);
    if (!host) {
      host = document.createElement("span");
      host.setAttribute("data-drawing", id);
      host.contentEditable = "false";
      host.className = "note-drawing";
      hosts.current.set(id, host);
    }
    return host;
  };

  /**
   * The formula whose LaTeX source is showing, by where it starts in the text: the one tapped, or the
   * one being typed. The others are drawn, and stand for their source like a drawing for its place.
   */
  const openMath = useRef<number | null>(null);
  const mathHost = (raw: string, tex: string, display: boolean): HTMLSpanElement => {
    const host = document.createElement("span");
    host.setAttribute("data-math", raw);
    host.contentEditable = "false";
    host.className = display ? "note-math is-block" : "note-math";
    host.title = el ? "Πάτα για να αλλάξεις τον τύπο" : "Tap to edit the formula";
    host.innerHTML = mathHtml(tex, display);
    return host;
  };
  /** Formulas whose source shows though the caret is not in them (typed, pasted) are drawn again. */
  const settleMath = () => {
    const root = textRef.current;
    if (!root || composing.current) return;
    const { value: now } = latest.current;
    const at = document.activeElement === root ? selectionIn(root) : null;
    const spans = mathSpans(now);
    const open = openMath.current;
    const keep = open !== null && at ? spans.find((s) => s.from === open && inSpan(s, at[0]) && inSpan(s, at[1])) : undefined;
    openMath.current = keep ? open : null;
    const drawn = root.querySelectorAll("[data-math]").length;
    if (drawn !== spans.length - (keep ? 1 : 0)) paint(now, at);
  };
  /** A tap on a drawn formula shows its source, with the caret before its closing "$". */
  const editMath = (host: HTMLElement) => {
    const root = textRef.current;
    const raw = host.getAttribute("data-math");
    if (!root || raw === null || !host.parentNode) return;
    const from = offsetOf(root, host.parentNode, [...host.parentNode.childNodes].indexOf(host));
    openMath.current = from;
    root.focus({ preventScroll: true });
    const end = from + raw.length - (raw.startsWith("$$") || raw.startsWith("\\[") || raw.startsWith("\\(") ? 2 : 1);
    paint(latest.current.value, [end, end]);
  };

  /** Puts `next` in the editor, keeping the caret where it was (or at `at`). */
  const paint = (next: string, at?: [number, number] | null) => {
    const root = textRef.current;
    if (!root) return;
    const keep = at ?? (document.activeElement === root ? selectionIn(root) : null);
    const made = hosts.current.size;
    const nodes: Node[] = [];
    const open = openMath.current;
    let pos = 0;
    next.split(TOKEN).forEach((part, i) => {
      if (i % 2) {
        nodes.push(hostFor(part));
        pos += part.length + 2;
        return;
      }
      for (const p of splitMath(part)) {
        // Formulas are drawn; the one being edited shows its source
        if (p.kind === "math" && pos !== open) nodes.push(mathHost(p.raw, p.tex, p.display));
        else if (p.kind === "math") nodes.push(document.createTextNode(p.raw));
        else if (p.text) nodes.push(document.createTextNode(p.text.replace(/￼/g, "")));
        pos += p.kind === "math" ? p.raw.length : p.text.length;
      }
    });
    // Without it the browser shows no empty last line, and no caret beside a drawing at the end
    const filler = document.createElement("br");
    filler.setAttribute("data-filler", "");
    nodes.push(filler);
    root.replaceChildren(...nodes);
    root.dataset.empty = next ? "false" : "true";
    if (keep) setSelection(root, Math.min(keep[0], next.length), Math.min(keep[1], next.length));
    if (hosts.current.size !== made) redraw();
  };

  useLayoutEffect(() => {
    const root = textRef.current;
    if (!root || composing.current) return;
    if (!root.firstChild || serialize(root) !== value) paint(value);
  });

  /** Each drawing's room in its line, in page units; free ones on their layer, where they were put. */
  useLayoutEffect(() => {
    for (const d of drawings) {
      const free = isFree(d);
      const host = free ? hostFor(d.id) : hosts.current.get(d.id);
      if (!host) continue;
      const g = geoFor(d);
      host.classList.toggle("is-free", free);
      if (free) {
        const layer = freeRef.current;
        if (layer && host.parentNode !== layer) layer.appendChild(host);
        const x = moving?.id === d.id ? moving.x : d.x;
        const y = moving?.id === d.id ? moving.y : d.y;
        host.style.left = `calc(${Math.max(0, Math.min(x, SKETCH_WIDTH - g.w))} * ${U})`;
        host.style.top = `calc(${Math.max(0, y)} * ${U})`;
      } else {
        host.style.left = "";
        host.style.top = "";
      }
      host.style.width = `calc(${g.w} * ${U})`;
      host.style.height = `calc(${g.h} * ${U})`;
      host.style.scrollMarginTop = compact ? "calc(14rem + env(safe-area-inset-top))" : "7rem";
      host.style.scrollMarginBottom = compact ? "7rem" : "1.5rem";
    }
  });

  useEffect(() => {
    const onSelectionChange = () => {
      const root = textRef.current;
      const sel = root && selectionIn(root);
      if (sel) caret.current = sel[1];
      // The caret left the formula being edited (or a typed one is complete): it is drawn
      if (sel && document.activeElement === root) settleMath();
    };
    document.addEventListener("selectionchange", onSelectionChange);
    return () => document.removeEventListener("selectionchange", onSelectionChange);
  }, []);

  /** What typing, deleting, cutting or pasting left in the editor. */
  const readText = () => {
    const root = textRef.current;
    if (!root || composing.current) return;
    const { value: before, drawings: was } = latest.current;
    let next = serialize(root);
    if (next.length > NOTE_LIMITS.body) {
      paint(before, [caret.current ?? before.length, caret.current ?? before.length]);
      return;
    }
    const at = selectionIn(root);
    const list: NoteDrawing[] = [];
    const used = new Set<string>();
    next = next.replace(TOKEN, (t, id: string) => {
      const d = was.find((x) => x.id === id && !isFree(x)) ?? removed.current.get(id);
      if (!d) return "";
      if (!used.has(id)) {
        used.add(id);
        list.push(d);
        return t;
      }
      // Pasted a second time: a copy of its own
      if (list.length >= NOTE_LIMITS.drawings) return "";
      const copy = { ...d, id: newDrawingId() };
      list.push(copy);
      return tokenOf(copy.id);
    });
    // Pasted text brings places as characters, and the browser's undo brings elements back as copies
    const stray = [...root.querySelectorAll("[data-drawing]")].some((h) => hosts.current.get(h.getAttribute("data-drawing")!) !== h);
    const loose = [...root.childNodes].some((n) => n.nodeType === Node.TEXT_NODE && (n as Text).data.includes("￼"));
    if (stray || loose || next !== serialize(root) || !isFiller(root.lastChild ?? root)) paint(next, at);
    root.dataset.empty = next ? "false" : "true";

    // Free drawings have no place in the text: typing never moves or deletes them
    list.push(...was.filter((d) => isFree(d) && !used.has(d.id)));
    const gone = was.filter((d) => !isFree(d) && !used.has(d.id));
    for (const d of gone) removed.current.set(d.id, d);
    const changed = list.length !== was.length || list.some((d) => !was.includes(d));
    latest.current = { value: next, drawings: list };
    onChange({ body: next, ...(changed ? { drawings: list } : {}) });
    const lost = gone.find((d) => d.strokes.length);
    if (lost) {
      const where = Math.max(0, before.indexOf(tokenOf(lost.id)));
      setToast({
        text: el ? "Το σχέδιο διαγράφηκε" : "Drawing deleted",
        undo: () => put(lost.id, { d: lost, at: where }),
      });
    }
  };

  /* ---- Changes to drawings, and their history ---- */
  /** Sets one drawing and its place; `null` removes both. */
  const put = (id: string, next: Placed) => {
    const { value: now, drawings: was } = latest.current;
    const rest = now.replace(tokenOf(id), "");
    const others = was.filter((d) => d.id !== id);
    let text = rest;
    let list = others;
    if (next) {
      const at = clamp(next.at, 0, rest.length);
      if (!isFree(next.d)) text = rest.slice(0, at) + tokenOf(id) + rest.slice(at);
      const index = was.findIndex((d) => d.id === id);
      list = index < 0 ? [...others, next.d] : was.map((d) => (d.id === id ? next.d : d));
    }
    latest.current = { value: text, drawings: list };
    paint(text);
    onChange({ body: text, drawings: list });
  };
  const placedNow = (id: string): Placed => {
    const { value: now, drawings: was } = latest.current;
    const d = was.find((x) => x.id === id);
    return d ? { d, at: Math.max(0, now.indexOf(tokenOf(id))) } : null;
  };
  const commit = (id: string, after: Placed) => {
    undoStack.current = [...undoStack.current.slice(-59), { id, before: placedNow(id), after }];
    redoStack.current = [];
    setToast(null);
    put(id, after);
  };
  const replace = (d: NoteDrawing) => commit(d.id, { d, at: placedNow(d.id)?.at ?? latest.current.value.length });

  const undo = () => {
    const step = undoStack.current.pop();
    if (!step) return;
    redoStack.current.push(step);
    // The selected drawing keeps its empty frame when its first stroke is undone
    put(step.id, step.before ?? (step.id === selectedId && step.after ? { d: { ...step.after.d, strokes: [] }, at: step.after.at } : null));
    redraw();
  };
  const redo = () => {
    const step = redoStack.current.pop();
    if (!step) return;
    undoStack.current.push(step);
    put(step.id, step.after);
    redraw();
  };

  /* ---- Selecting ---- */
  /** A drawing left with nothing in it takes no room in the text. */
  const dropEmpty = (id: string | null) => {
    const d = latest.current.drawings.find((x) => x.id === id);
    if (d && !d.strokes.length) put(d.id, null);
  };
  const select = (id: string | null) => {
    if (selectedId !== id) dropEmpty(selectedId);
    setSelectedId(id);
    setDraft(null);
  };
  const done = () => select(null);
  const leave = useRef(() => {});
  leave.current = () => dropEmpty(selectedId);
  useEffect(() => () => leave.current(), []);

  useEffect(() => onActiveChange(selected !== null), [selected !== null, onActiveChange]); // eslint-disable-line react-hooks/exhaustive-deps

  // A drawing deleted elsewhere (another device) is no longer selected
  useEffect(() => {
    if (selectedId && !selected) setSelectedId(null);
  }, [selectedId, selected]);

  useEffect(() => {
    for (const [id, host] of hosts.current) host.classList.toggle("is-on", id === selectedId);
    if (!scrollToSelected.current || !selectedId) return;
    scrollToSelected.current = false;
    hosts.current.get(selectedId)?.scrollIntoView({ block: "nearest", behavior: motionReduced() ? "auto" : "smooth" });
  });

  useEffect(() => {
    if (!toast) return;
    const t = window.setTimeout(() => setToast(null), 7000);
    return () => window.clearTimeout(t);
  }, [toast]);

  const removeSelected = () => {
    const id = selectedId;
    const was = id ? placedNow(id) : null;
    if (!id || !was) return;
    setSelectedId(null);
    setDraft(null);
    if (!was.d.strokes.length) {
      put(id, null); // a new one with nothing in it: nothing to bring back
      return;
    }
    commit(id, null);
    setToast({ text: el ? "Το σχέδιο διαγράφηκε" : "Drawing deleted", undo });
  };

  const addNew = () => {
    if (selected && !selected.strokes.length) {
      scrollToSelected.current = true;
      redraw();
      return;
    }
    const { value: now, drawings: was } = latest.current;
    if (was.length >= NOTE_LIMITS.drawings) {
      setToast({
        text: el ? `Μια σημείωση χωράει ως ${NOTE_LIMITS.drawings} σχέδια.` : `A note holds up to ${NOTE_LIMITS.drawings} drawings.`,
      });
      return;
    }
    const d: NoteDrawing = { id: newDrawingId(), anchor: "text", x: 0, y: 0, w: NEW_WIDTH, h: NEW_HEIGHT, strokes: [] };
    if (preferredAnchor() === "page") {
      // Free: on the page just under the caret's line (or under the text)
      const root = textRef.current;
      const page = pageRef.current?.getBoundingClientRect();
      if (root && page) {
        const k = SKETCH_WIDTH / Math.max(1, page.width);
        let rect: DOMRect | undefined;
        if (caret.current !== null) {
          const r = document.createRange();
          r.setStart(...pointAt(root, Math.min(caret.current, now.length)));
          rect = r.getClientRects()[0];
        }
        const box = root.getBoundingClientRect();
        d.anchor = "page";
        d.x = r1(clamp(rect ? (rect.left - page.left) * k : 0, 0, SKETCH_WIDTH - NEW_WIDTH));
        d.y = r1(clamp(((rect ? rect.bottom : box.bottom) - page.top) * k + 8, 0, MAX_BOTTOM - NEW_HEIGHT));
      }
    } else if (now.length + tokenOf(d.id).length > NOTE_LIMITS.body) return;
    textRef.current?.blur();
    put(d.id, { d, at: caret.current ?? now.length });
    setSelectedId(d.id);
    setDraft(null);
    setTool("pen");
    setToast(null);
    scrollToSelected.current = true;
  };

  const handle = useRef<NoteTextHandle>({ addNew, focusStart: () => {} });
  handle.current = {
    addNew,
    focusStart: () => {
      const root = textRef.current;
      root?.focus();
      if (root) setSelection(root, 0);
    },
  };
  useImperativeHandle(ref, () => ({ addNew: () => handle.current.addNew(), focusStart: () => handle.current.focusStart() }), []);

  // Keys while a drawing is selected (unless a text field has them)
  useEffect(() => {
    if (!selectedId) return;
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t?.isContentEditable || t?.closest("input, textarea, select")) return;
      if (e.key === "Escape") {
        e.preventDefault();
        done();
        return;
      }
      if ((e.key === "Delete" || e.key === "Backspace") && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        removeSelected();
        return;
      }
      if (!(e.ctrlKey || e.metaKey)) return;
      const k = e.key.toLowerCase();
      if (k === "z" && !e.shiftKey) {
        e.preventDefault();
        undo();
      } else if ((k === "z" && e.shiftKey) || k === "y") {
        e.preventDefault();
        redo();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  // A tap elsewhere on the note (title, link, the words) puts the drawing down
  useEffect(() => {
    if (!selectedId) return;
    const onDown = (e: PointerEvent) => {
      const t = e.target as Element | null;
      if (!t || t.closest("[data-drawing-ui]") || hosts.current.get(selectedId)?.contains(t)) return;
      if (t.closest("[data-note-page]") && !t.closest("[data-drawing]")) done();
    };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  });

  /* ---- Find ---- */
  useEffect(() => {
    const root = textRef.current;
    const marks = window.CSS?.highlights;
    if (!root || !marks) return;
    const toRange = ([s, e]: [number, number]) => {
      const r = document.createRange();
      r.setStart(...pointAt(root, s));
      r.setEnd(...pointAt(root, e));
      return r;
    };
    marks.set("note-find", new Highlight(...ranges.filter((_, i) => i !== current).map(toRange)));
    marks.set("note-find-current", new Highlight(...(ranges[current] ? [toRange(ranges[current])] : [])));
    return () => {
      marks.delete("note-find");
      marks.delete("note-find-current");
    };
  }, [ranges, current, value]);

  useEffect(() => {
    const root = textRef.current;
    if (!root || !ranges[current]) return;
    const r = document.createRange();
    r.setStart(...pointAt(root, ranges[current][0]));
    r.setEnd(...pointAt(root, ranges[current][1]));
    const rect = r.getBoundingClientRect();
    const scroller = root.closest(".scroll-inside");
    (scroller ?? window).scrollBy({ top: rect.top - window.innerHeight / 2, behavior: motionReduced() ? "auto" : "smooth" });
  }, [current, ranges.length]); // eslint-disable-line react-hooks/exhaustive-deps

  /* ---- Drawing in the selected frame ---- */
  /** A point of the screen in the page units of a drawing's own corner. */
  const framePoint = (id: string, e: { clientX: number; clientY: number }) => {
    const r = hosts.current.get(id)!.getBoundingClientRect();
    const k = SKETCH_WIDTH / Math.max(1, pageRef.current!.getBoundingClientRect().width);
    return { x: (e.clientX - r.left) * k, y: (e.clientY - r.top) * k };
  };
  const strokeStyle = (scale: number): Pick<InkStroke, "tool" | "color" | "size"> => {
    const size = (v: number) => Math.round((v / scale) * 100) / 100;
    return tool === "highlighter"
      ? { tool: "highlighter", color: markColor, size: size(HIGHLIGHT_SIZE) }
      : { tool: "pen", color: penColor, size: size(penSize) };
  };
  const toInk = (g: Geo, e: { clientX: number; clientY: number }) => {
    const p = framePoint(selectedId!, e);
    return [g.ox + p.x / g.scale, g.oy + p.y / g.scale] as const;
  };
  /** Ink units are rounded, finer when the frame is scaled up. */
  const quantize = (scale: number) => {
    const q = Math.max(1, Math.ceil(scale));
    return (v: number) => Math.round(v * q) / q;
  };

  const eraseAt = (x: number, y: number, g: Geo) => {
    const l = gesture.current;
    if (!l || l.kind !== "ink" || !selected) return;
    let changed = false;
    for (const s of selected.strokes) {
      if (!l.erased.has(s) && touches(s, x, y, 14 / g.scale)) {
        l.erased.add(s);
        changed = true;
      }
    }
    if (changed) setErasing(new Set(l.erased));
  };

  const onInkDown = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!selected || gesture.current || e.button > 0) return;
    if (e.pointerType === "pen") stylusSeen.current = true;
    if (e.pointerType === "touch" && stylusSeen.current) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    const g = geoFor(selected);
    const q = quantize(g.scale);
    const [x, y] = toInk(g, e);
    gesture.current = { kind: "ink", pointer: e.pointerId, points: [q(x), q(y)], erased: new Set() };
    if (tool === "eraser") {
      eraseAt(x, y, g);
      return;
    }
    const path = liveRef.current;
    if (path) {
      const s = strokeStyle(g.scale);
      path.setAttribute("d", pathOf([q(x), q(y)]));
      path.setAttribute("stroke", inkVar(s.color));
      path.setAttribute("stroke-width", String(s.size));
      path.setAttribute("stroke-opacity", s.tool === "highlighter" ? "0.38" : "1");
    }
  };

  const onInkMove = (e: React.PointerEvent<SVGSVGElement>) => {
    const l = gesture.current;
    if (!l || l.kind !== "ink" || e.pointerId !== l.pointer || !selected) return;
    const g = geoFor(selected);
    const q = quantize(g.scale);
    const step = MIN_STEP / g.scale;
    const events = (e.nativeEvent as PointerEvent).getCoalescedEvents?.() ?? [];
    for (const ev of events.length ? events : [e.nativeEvent]) {
      const [x, y] = toInk(g, ev);
      if (tool === "eraser") {
        eraseAt(x, y, g);
        continue;
      }
      const p = l.points;
      const dx = x - p[p.length - 2];
      const dy = y - p[p.length - 1];
      if (dx * dx + dy * dy < step * step || p.length >= NOTE_LIMITS.pointsPerStroke * 2) continue;
      p.push(q(x), q(y));
    }
    if (tool !== "eraser") liveRef.current?.setAttribute("d", pathOf(l.points));
  };

  const onInkUp = (e: React.PointerEvent<SVGSVGElement>, cancelled = false) => {
    const l = gesture.current;
    if (!l || l.kind !== "ink" || e.pointerId !== l.pointer) return;
    gesture.current = null;
    liveRef.current?.setAttribute("d", "");
    if (!selected) return;
    if (tool === "eraser") {
      setErasing(new Set());
      if (l.erased.size) replace({ ...selected, strokes: selected.strokes.filter((s) => !l.erased.has(s)) });
      return;
    }
    if (cancelled || selected.strokes.length >= NOTE_LIMITS.strokes) return;
    const g = geoFor(selected);
    const paper = { x0: g.ox, y0: g.oy, x1: g.ox + g.w / g.scale, y1: g.oy + g.h / g.scale };
    const pieces = clipStroke({ ...strokeStyle(g.scale), points: l.points }, paper);
    if (!pieces.length) return;
    replace({ ...selected, strokes: [...selected.strokes, ...pieces].slice(0, NOTE_LIMITS.strokes) });
  };

  /* ---- Resizing the selected drawing ---- */
  const withGeo = (d: NoteDrawing, g: Geo): NoteDrawing => {
    const next: NoteDrawing = isFree(d)
      ? { ...d, x: r1(Math.min(d.x, SKETCH_WIDTH - g.w)), w: r1(g.w), h: r1(g.h) }
      : { ...d, anchor: "text", x: 0, y: 0, w: r1(g.w), h: r1(g.h) };
    delete next.scale;
    if (Math.abs(g.scale - 1) > 1e-4) next.scale = Math.round(g.scale * 10_000) / 10_000;
    return next;
  };
  const onFrameDown = (e: React.PointerEvent<HTMLElement>, handle: Handle) => {
    if (!selected || gesture.current || e.button > 0) return;
    e.preventDefault();
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    gesture.current = {
      kind: "frame",
      pointer: e.pointerId,
      handle,
      start: geoFor(selected),
      x0: e.clientX,
      y0: e.clientY,
      ink: inkBounds(selected.strokes),
      last: null,
    };
  };
  const onFrameMove = (e: React.PointerEvent<HTMLElement>) => {
    const gs = gesture.current;
    if (!gs || gs.kind !== "frame" || e.pointerId !== gs.pointer || !selected) return;
    const k = SKETCH_WIDTH / Math.max(1, pageRef.current!.getBoundingClientRect().width);
    const dx = (e.clientX - gs.x0) * k;
    const dy = (e.clientY - gs.y0) * k;
    if (!gs.last && Math.hypot(dx, dy) < 1) return;
    gs.last = resizeGeo(gs.start, gs.handle, dx, dy, gs.ink);
    setDraft({ id: selected.id, g: gs.last });
  };
  const onFrameUp = (e: React.PointerEvent<HTMLElement>, cancelled = false) => {
    const gs = gesture.current;
    if (!gs || gs.kind !== "frame" || e.pointerId !== gs.pointer) return;
    gesture.current = null;
    setDraft(null);
    if (cancelled || !gs.last || !selected) return;
    replace(withGeo(selected, gs.last));
  };

  /* ---- Moving it to another place in the text ---- */
  /** The place in the text under a point, counted without the drawing being moved. */
  const placeAt = (id: string, x: number, y: number) => {
    const root = textRef.current!;
    const r = caretFromPoint(x, y);
    if (!r || !root.contains(r.startContainer) || hosts.current.get(id)?.contains(r.startContainer)) return null;
    const inside = (r.startContainer instanceof Element ? r.startContainer : r.startContainer.parentElement)?.closest("[data-drawing]");
    const spot = inside
      ? offsetOf(root, inside.parentNode!, [...inside.parentNode!.childNodes].indexOf(inside as ChildNode))
      : offsetOf(root, r.startContainer, r.startOffset);
    const token = tokenOf(id);
    const from = latest.current.value.indexOf(token);
    const rect = r.getClientRects()[0] ?? inside?.getBoundingClientRect();
    // A free drawing has no place in the text to leave out
    return { at: from >= 0 && spot > from ? Math.max(from, spot - token.length) : spot, rect };
  };
  const moveTo = (at: number) => {
    const was = selectedId ? placedNow(selectedId) : null;
    if (!was || was.at === at) return;
    scrollToSelected.current = true;
    commit(was.d.id, { d: was.d, at });
  };
  const onGripDown = (e: React.PointerEvent<HTMLElement>) => {
    if (!selected || e.button > 0) return;
    e.preventDefault();
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    setDrop(null);
    if (isFree(selected)) setMoving({ id: selected.id, x: selected.x, y: selected.y, sx: selected.x, sy: selected.y, px: e.clientX, py: e.clientY });
  };
  /** A free drawing at (x, y), kept on the page. */
  const freeAt = (d: NoteDrawing, x: number, y: number) => ({
    x: r1(clamp(x, 0, SKETCH_WIDTH - geoFor(d).w)),
    y: r1(clamp(y, 0, MAX_BOTTOM - geoFor(d).h)),
  });
  const onGripMove = (e: React.PointerEvent<HTMLElement>) => {
    if (!selected || !e.currentTarget.hasPointerCapture(e.pointerId)) return;
    if (isFree(selected)) {
      if (!moving || moving.id !== selected.id) return;
      const k = SKETCH_WIDTH / Math.max(1, pageRef.current!.getBoundingClientRect().width);
      setMoving({ ...moving, ...freeAt(selected, moving.sx + (e.clientX - moving.px) * k, moving.sy + (e.clientY - moving.py) * k) });
      return;
    }
    const place = placeAt(selected.id, e.clientX, e.clientY);
    if (!place?.rect) return setDrop(null);
    const page = pageRef.current!.getBoundingClientRect();
    setDrop({ at: place.at, x: place.rect.left - page.left, y: place.rect.top - page.top, h: place.rect.height });
  };
  const onGripUp = (cancelled = false) => {
    if (moving) {
      const m = moving;
      setMoving(null);
      const d = latest.current.drawings.find((x) => x.id === m.id);
      if (d && !cancelled && (m.x !== d.x || m.y !== d.y)) commit(d.id, { d: { ...d, x: m.x, y: m.y }, at: 0 });
      return;
    }
    const to = drop;
    setDrop(null);
    if (to && !cancelled) moveTo(to.at);
  };

  /** "In the text" or "Free": the selected drawing changes how it is placed, staying where it shows now. */
  const setAnchor = (anchor: NoteDrawing["anchor"]) => {
    const d = selected;
    const host = d && hosts.current.get(d.id);
    const page = pageRef.current?.getBoundingClientRect();
    rememberAnchor(anchor);
    if (!d || !host || !page || d.anchor === anchor) return;
    const r = host.getBoundingClientRect();
    const k = SKETCH_WIDTH / Math.max(1, page.width);
    if (anchor === "page") {
      commit(d.id, { d: { ...d, anchor: "page", ...freeAt(d, (r.left - page.left) * k, (r.top - page.top) * k) }, at: 0 });
    } else {
      // Its place in the text: where its top-left corner is now (the drawing hidden, so the text is found)
      host.style.display = "none";
      const place = placeAt(d.id, r.left + 2, r.top + 2);
      host.style.display = "";
      const at = place?.at ?? caret.current ?? latest.current.value.length;
      if (latest.current.value.length + tokenOf(d.id).length > NOTE_LIMITS.body) return;
      commit(d.id, { d: { ...d, anchor: "text", x: 0, y: 0 }, at });
    }
    scrollToSelected.current = true;
  };
  /** Left and right step over one letter (or drawing); up and down go to the next line. */
  const onGripKey = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    if (!selected || !["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(e.key)) return;
    e.preventDefault();
    e.stopPropagation();
    if (isFree(selected)) {
      const step = e.shiftKey ? 50 : 10;
      const dx = e.key === "ArrowLeft" ? -step : e.key === "ArrowRight" ? step : 0;
      const dy = e.key === "ArrowUp" ? -step : e.key === "ArrowDown" ? step : 0;
      commit(selected.id, { d: { ...selected, ...freeAt(selected, selected.x + dx, selected.y + dy) }, at: 0 });
      return;
    }
    const token = tokenOf(selected.id);
    const at = latest.current.value.indexOf(token);
    const rest = latest.current.value.replace(token, "");
    if (e.key === "ArrowLeft") {
      const m = rest.slice(0, at).match(/(￼[A-Za-z0-9_-]{1,64}￼|[\s\S])$/u);
      if (m) moveTo(at - m[0].length);
    } else if (e.key === "ArrowRight") {
      const m = rest.slice(at).match(/^(￼[A-Za-z0-9_-]{1,64}￼|[\s\S])/u);
      if (m) moveTo(at + m[0].length);
    } else {
      const r = hosts.current.get(selected.id)!.getBoundingClientRect();
      const place = placeAt(selected.id, r.left + 1, e.key === "ArrowUp" ? r.top - 12 : r.bottom + 12);
      if (place) moveTo(place.at);
    }
  };

  /* ---- The page ---- */
  const canUndo = undoStack.current.length > 0;
  const canRedo = redoStack.current.length > 0;
  const colors = tool === "highlighter" ? HIGHLIGHT_COLORS : PEN_COLORS;
  const activeColor = tool === "highlighter" ? markColor : penColor;
  const colorName: Record<InkColor, string> = el
    ? { ink: "Μελάνι", accent: "Λεβάντα", red: "Κόκκινο", blue: "Μπλε", green: "Πράσινο", yellow: "Κίτρινο" }
    : { ink: "Ink", accent: "Lavender", red: "Red", blue: "Blue", green: "Green", yellow: "Yellow" };
  const sizeName = el ? ["Λεπτό", "Μεσαίο", "Χοντρό"] : ["Thin", "Medium", "Thick"];
  const cornerTip = el ? "Μέγεθος: μεγαλώνει ή μικραίνει όλο το σχέδιο" : "Size: makes the whole drawing bigger or smaller";
  const edgeTip = el ? "Σχήμα: περισσότερο ή λιγότερο χαρτί" : "Shape: more or less paper";

  const tools = selected && (
    <div
      data-drawing-ui=""
      data-no-swipe="true"
      role="toolbar"
      aria-label={el ? "Εργαλεία σχεδίου" : "Drawing tools"}
      className={`enter origin-top flex items-center gap-1 min-h-12 py-1 px-2 sm:px-3 border-b border-[var(--border)] backdrop-blur-md ${
        compact ? "bg-[var(--bg)]/95" : "bg-[var(--surface)]/95"
      }`}
    >
      {/* On a narrow note the tools wrap onto a second line, so undo and delete stay in sight */}
      <div className="flex-1 min-w-0 flex flex-wrap items-center gap-1">
        <ToolButton label={el ? "Στυλό" : "Pen"} active={tool === "pen"} onClick={() => setTool("pen")}>
          <PenLine className="w-4 h-4" />
        </ToolButton>
        <ToolButton label={el ? "Μαρκαδόρος" : "Highlighter"} active={tool === "highlighter"} onClick={() => setTool("highlighter")}>
          <Highlighter className="w-4 h-4" />
        </ToolButton>
        <ToolButton label={el ? "Γόμα" : "Eraser"} active={tool === "eraser"} onClick={() => setTool("eraser")}>
          <Eraser className="w-4 h-4" />
        </ToolButton>
        {tool !== "eraser" && (
          <>
            <span aria-hidden className="mx-1 h-5 w-px bg-[var(--border)] shrink-0" />
            {colors.map((c) => (
              <button
                key={c}
                type="button"
                aria-label={colorName[c]}
                aria-pressed={activeColor === c}
                title={colorName[c]}
                onClick={() => (tool === "highlighter" ? setMarkColor(c) : setPenColor(c))}
                className="shrink-0 w-8 h-8 rounded-lg inline-flex items-center justify-center hover:bg-[var(--surface-2)] cursor-pointer"
              >
                <span
                  className={`block w-4 h-4 rounded-full ${activeColor === c ? "ring-2 ring-offset-2 ring-offset-[var(--surface)] ring-[var(--border-strong)]" : ""}`}
                  style={{ background: inkVar(c), opacity: tool === "highlighter" ? 0.7 : 1 }}
                />
              </button>
            ))}
          </>
        )}
        {tool === "pen" && (
          <>
            <span aria-hidden className="mx-1 h-5 w-px bg-[var(--border)] shrink-0" />
            {PEN_SIZES.map((s, i) => (
              <button
                key={s}
                type="button"
                aria-label={sizeName[i]}
                aria-pressed={penSize === s}
                title={sizeName[i]}
                onClick={() => setPenSize(s)}
                className={`shrink-0 w-8 h-8 rounded-lg inline-flex items-center justify-center cursor-pointer ${
                  penSize === s ? "bg-[var(--surface-2)]" : "hover:bg-[var(--surface-2)]"
                }`}
              >
                <span className="block rounded-full bg-[var(--text)]" style={{ width: 4 + i * 3, height: 4 + i * 3 }} />
              </button>
            ))}
          </>
        )}
        <span className="flex-1" />
        <span aria-hidden className="mx-1 h-5 w-px bg-[var(--border)] shrink-0" />
        <div role="group" aria-label={el ? "Θέση σχεδίου" : "Drawing position"} className="shrink-0 inline-flex items-center gap-0.5">
          <ToolButton
            label={el ? "Μέσα στο κείμενο: μετακινείται μαζί με τις λέξεις" : "In the text: moves with the words"}
            active={!isFree(selected)}
            onClick={() => setAnchor("text")}
          >
            <WrapText className="w-4 h-4" />
          </ToolButton>
          <ToolButton
            label={el ? "Ελεύθερο: μένει εκεί που το βάζεις, και πάνω από το κείμενο" : "Free: stays where you put it, even over the text"}
            active={isFree(selected)}
            onClick={() => setAnchor("page")}
          >
            <Move className="w-4 h-4" />
          </ToolButton>
        </div>
        <span aria-hidden className="mx-1 h-5 w-px bg-[var(--border)] shrink-0" />
        <ToolButton label={el ? "Αναίρεση" : "Undo"} disabled={!canUndo} onClick={undo}>
          <Undo2 className="w-4 h-4" />
        </ToolButton>
        <ToolButton label={el ? "Επανάληψη" : "Redo"} disabled={!canRedo} onClick={redo}>
          <Redo2 className="w-4 h-4" />
        </ToolButton>
        <ToolButton label={el ? "Διαγραφή σχεδίου" : "Delete the drawing"} onClick={removeSelected}>
          <Trash2 className="w-4 h-4" />
        </ToolButton>
      </div>
      <button
        type="button"
        onClick={done}
        className="shrink-0 ml-1 h-8 px-3 rounded-lg text-sm font-medium bg-[var(--accent)] text-[var(--on-accent)] hover:bg-[var(--accent-hover)] cursor-pointer"
      >
        {el ? "Τέλος" : "Done"}
      </button>
    </div>
  );

  /** The page reaches down past the lowest free drawing. */
  const freeBottom = drawings.reduce((m, d) => (isFree(d) ? Math.max(m, (moving?.id === d.id ? moving.y : d.y) + geoFor(d).h) : m), 0);

  return (
    <div ref={pageRef} className="relative" style={{ containerType: "inline-size" }}>
      <div
        ref={textRef}
        style={freeBottom ? { minHeight: `max(12rem, calc(${freeBottom} * ${U} + 1rem))` } : undefined}
        contentEditable="plaintext-only"
        suppressContentEditableWarning
        role="textbox"
        aria-multiline="true"
        aria-label={el ? "Κείμενο σημείωσης" : "Note text"}
        data-placeholder={el ? "Γράψε εδώ…" : "Write here…"}
        spellCheck
        className="note-text min-h-48 outline-none"
        onInput={readText}
        onClick={(e) => {
          const host = (e.target as Element).closest?.("[data-math]");
          if (host instanceof HTMLElement && textRef.current?.contains(host)) editMath(host);
        }}
        onBlur={() => {
          // Leaving the note draws every formula again
          const root = textRef.current;
          openMath.current = null;
          if (root && root.querySelectorAll("[data-math]").length !== mathSpans(latest.current.value).length) paint(latest.current.value);
        }}
        onCompositionStart={() => (composing.current = true)}
        onCompositionEnd={() => {
          composing.current = false;
          readText();
        }}
        onKeyDown={(e) => {
          if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "f") {
            e.preventDefault();
            onFind();
          }
        }}
        onCopy={(e) => copy(e)}
        onCut={(e) => {
          if (copy(e)) document.execCommand("delete");
        }}
        onPaste={(e) => {
          const own = e.clipboardData.getData(CLIP);
          if (!own) return;
          e.preventDefault();
          document.execCommand("insertText", false, own);
        }}
      />

      {drop && <span aria-hidden className="note-drop" style={{ left: drop.x, top: drop.y, height: drop.h }} />}
      <div ref={freeRef} className="note-free-layer" />

      {drawings.map((d) => {
        // A free drawing's place is made here (the text makes the others' when it shows them)
        const host = isFree(d) ? hostFor(d.id) : hosts.current.get(d.id);
        if (!host) return null;
        const g = geoFor(d);
        const on = d.id === selectedId;
        return createPortal(
          <span
            data-no-swipe={on ? "true" : undefined}
            role="group"
            aria-label={el ? `Σχέδιο, ${d.strokes.length} γραμμές` : `Drawing, ${d.strokes.length} strokes`}
            className="absolute inset-0 block"
            // A tap picks the drawing; the caret stays out of it
            onPointerDown={(e) => {
              if (on || e.button > 0) return;
              e.preventDefault();
              textRef.current?.blur();
              select(d.id);
            }}
          >
            <svg
              viewBox={`${g.ox} ${g.oy} ${g.w / g.scale} ${g.h / g.scale}`}
              preserveAspectRatio="none"
              aria-hidden
              className={`absolute inset-0 block w-full h-full ${on ? (tool === "eraser" ? "cursor-cell" : "cursor-crosshair") : "cursor-pointer"}`}
              style={on ? { touchAction: "none" } : undefined}
              onPointerDown={on ? onInkDown : undefined}
              onPointerMove={on ? onInkMove : undefined}
              onPointerUp={on ? (e) => onInkUp(e) : undefined}
              onPointerCancel={on ? (e) => onInkUp(e, true) : undefined}
            >
              {isFree(d) && !on && <InkHit strokes={d.strokes} />}
              <Ink strokes={d.strokes} erasing={on ? erasing : undefined} />
              {on && <path ref={liveRef} fill="none" strokeLinecap="round" strokeLinejoin="round" />}
            </svg>
            {on && d.strokes.length === 0 && (
              <span className="pointer-events-none absolute inset-x-2 top-1/2 -translate-y-1/2 block text-center text-sm leading-snug text-[var(--muted)]">
                {el ? "Γράψε ή σχεδίασε εδώ" : "Write or draw here"}
              </span>
            )}
            {on && (
              <span data-drawing-ui="">
                {HANDLES.map((h) => (
                  <span
                    key={h}
                    aria-hidden
                    title={h.length === 2 && d.strokes.length ? cornerTip : edgeTip}
                    className={`drawing-handle drawing-handle-${h}`}
                    onPointerDown={(e) => onFrameDown(e, h)}
                    onPointerMove={onFrameMove}
                    onPointerUp={(e) => onFrameUp(e)}
                    onPointerCancel={(e) => onFrameUp(e, true)}
                  />
                ))}
                <button
                  type="button"
                  className="drawing-grip"
                  aria-label={
                    isFree(d)
                      ? el
                        ? "Μετακίνηση σχεδίου (βελάκια)"
                        : "Move the drawing (arrow keys)"
                      : el
                        ? "Μετακίνηση σχεδίου μέσα στο κείμενο (βελάκια)"
                        : "Move the drawing in the text (arrow keys)"
                  }
                  title={el ? "Μετακίνηση" : "Move"}
                  onPointerDown={onGripDown}
                  onPointerMove={onGripMove}
                  onPointerUp={() => onGripUp()}
                  onPointerCancel={() => onGripUp(true)}
                  onKeyDown={onGripKey}
                >
                  <GripHorizontal className="w-4 h-4" />
                </button>
              </span>
            )}
          </span>,
          host,
          d.id,
        );
      })}

      {tools && toolsHost && createPortal(tools, toolsHost)}
      {toast &&
        createPortal(
          <div
            data-drawing-ui=""
            className="fixed inset-x-0 bottom-[calc(6rem+env(safe-area-inset-bottom))] md:bottom-6 z-[80] flex justify-center pointer-events-none px-4"
          >
            <div
              role="status"
              className={`enter pointer-events-auto flex items-center gap-3 pl-4 py-1.5 rounded-xl bg-[var(--surface-2)] border border-[var(--border)] shadow-lg shadow-black/10 text-sm ${
                toast.undo ? "pr-1.5" : "pr-4 min-h-11"
              }`}
            >
              <span>{toast.text}</span>
              {toast.undo && (
                <button
                  type="button"
                  onClick={() => {
                    toast.undo!();
                    setToast(null);
                  }}
                  className="h-8 px-3 rounded-lg font-medium text-[var(--accent-text)] hover:bg-[var(--surface)] cursor-pointer"
                >
                  {el ? "Αναίρεση" : "Undo"}
                </button>
              )}
            </div>
          </div>,
          document.body,
        )}
    </div>
  );

  /** The selected words go to the clipboard, with their drawings for pasting back into a note. */
  function copy(e: React.ClipboardEvent): boolean {
    const root = textRef.current;
    const sel = root && selectionIn(root);
    if (!sel || sel[0] === sel[1]) return false;
    const text = latest.current.value.slice(sel[0], sel[1]);
    e.preventDefault();
    e.clipboardData.setData("text/plain", stripDrawings(text));
    e.clipboardData.setData(CLIP, text);
    return true;
  }
});

function ToolButton({
  label,
  active,
  disabled,
  onClick,
  children,
}: {
  label: string;
  active?: boolean;
  disabled?: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-pressed={active}
      disabled={disabled}
      onClick={onClick}
      className={`shrink-0 w-8 h-8 rounded-lg inline-flex items-center justify-center cursor-pointer disabled:opacity-40 disabled:cursor-default ${
        active
          ? "bg-[var(--accent-soft)] text-[var(--accent-text)]"
          : "text-[var(--muted)] hover:text-[var(--text)] hover:bg-[var(--surface-2)]"
      }`}
    >
      {children}
    </button>
  );
}
