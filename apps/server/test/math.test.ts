import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";

// The store reads these at import time: a throwaway data folder
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "myclass-test-"));

let ai: typeof import("../src/ai.js");
beforeAll(async () => {
  ai = await import("../src/ai.js");
});

describe("math in AI answers", () => {
  it("keeps formulas when it cleans Markdown out of a note's text", () => {
    const raw = "## Τύποι\n- Το εμβαδόν είναι $\\pi r^2$ και το _σημαντικό_ είναι το $a_1 + b_1$\n\\[\\sum_{i=1}^{n} x_i\\]";
    expect(ai.plainNoteText(raw)).toBe("Τύποι\n• Το εμβαδόν είναι $\\pi r^2$ και το σημαντικό είναι το $a_1 + b_1$\n$$\\sum_{i=1}^{n} x_i$$");
  });

  it("writes \\( \\) and \\[ \\] as $ and $$", () => {
    expect(ai.normalizeMath("όπου \\( x^2 \\) και \\[ y \\]")).toBe("όπου $x^2$ και $$y$$");
  });

  it("puts back LaTeX that JSON read as escapes", () => {
    // What JSON.parse gives for "\frac", "\theta", "\beta", "\neq", "\rho" written with one backslash
    const broken = JSON.parse('"$\\frac{1}{2}$ $\\theta$ $\\beta$ $a \\neq b$ $\\rho$"') as string;
    expect(ai.repairLatex(broken)).toBe("$\\frac{1}{2}$ $\\theta$ $\\beta$ $a \\neq b$ $\\rho$");
    // A real line break, or one outside a formula, stays one
    expect(ai.repairLatex("Πρώτη γραμμή\nnext line")).toBe("Πρώτη γραμμή\nnext line");
    expect(ai.repairLatex("τιμή $x$\nneat")).toBe("τιμή $x$\nneat");
  });

  it("asks every prompt for LaTeX in $ signs", () => {
    expect(ai.MATH_RULE).toContain("$...$");
    expect(ai.MATH_RULE).toContain("$$...$$");
    expect(ai.MATH_RULE).toContain("\\frac{a}{b}");
  });
});
