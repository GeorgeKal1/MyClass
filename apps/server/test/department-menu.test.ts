import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { identityXml } from "./fixtures/sso-pages.js";

/*
 * The department menus of Courses and Settings for universities other than the University of
 * Piraeus: the list comes from the live faculty tree, and choosing from it sends the id alone, as
 * it does for UniPi. Two tree shapes, behind a fake undici (nothing leaves the machine):
 * departments under one top folder (Aegean) and departments inside schools (UPatras).
 */

const fake = vi.hoisted(() => {
  const sent: string[] = [];
  let IDENTITY = "";
  const html = (body: string) => new Response(body, { headers: { "content-type": "text/html; charset=utf-8" } });
  const folder = (fc: number, name: string) => `
    <li class='list-group-item element category-element'><div class='table_td_header d-flex'><div class='d-flex'>
      <a class='TextBold d-flex gap-3' href='courses.php?fc=${fc}'><div><i class='fa-solid fa-folder-tree fa-lg'></i></div> ${name}</a><span>(F${fc})</span></div></div></li>`;
  type Page = { name: string; up: number[]; down: number[] };
  const trees: Record<string, Record<number, Page>> = {
    // One top folder; each department holds an undergraduate and a postgraduate folder
    "eclass.aegean.gr": {
      116: { name: "Πανεπιστήμιο Αιγαίου", up: [], down: [118, 18] },
      118: { name: "Τμήμα Τουρισμού", up: [116], down: [122, 123] },
      18: { name: "Τμήμα ΜΠΕΣ", up: [116], down: [19] },
      122: { name: "Προπτυχιακό", up: [116, 118], down: [] },
      123: { name: "Μεταπτυχιακό", up: [116, 118], down: [] },
      19: { name: "Προπτυχιακό", up: [116, 18], down: [] },
    },
    // Two schools, no folder above them
    "eclass.upatras.gr": {
      1: { name: "Πολυτεχνική Σχολή", up: [], down: [11, 12] },
      2: { name: "Σχολή Θετικών Επιστημών", up: [], down: [21] },
      11: { name: "Τμήμα Μηχανολόγων", up: [1], down: [] },
      12: { name: "Τμήμα Πολιτικών Μηχανικών", up: [1], down: [] },
      21: { name: "Τμήμα Φυσικής", up: [2], down: [] },
    },
  };
  const page = (host: string, fc: number) => {
    const tree = trees[host];
    const p = tree[fc];
    const links = p.up.map((f) => `<a href='/modules/auth/courses.php?fc=${f}'>${tree[f].name}</a> » `).join("");
    const current = p.up.length ? `<span aria-current='${p.name}'>${p.name} </span>` : `${p.name} `;
    return `<div id="main"><h2 class='text-heading-h3 mb-2' aria-label="Διαδρομή πλοήγησης στις κατηγορίες μαθημάτων">${links}${current}</h2>
      <ul class='list-group'>${p.down.map((f) => folder(f, tree[f].name)).join("")}</ul></div>`;
  };
  function respond(u: URL): Response {
    if (u.pathname === "/modules/mobile/midentity.php") return new Response(IDENTITY, { headers: { "content-type": "text/xml" } });
    if (u.pathname === "/main/portfolio.php") return html(`<h4 class="username-text">ΔΟΚΙΜΑΣΤΙΚΗ ΦΟΙΤΗΤΡΙΑ</h4>`);
    if (u.pathname === "/modules/auth/listfaculties.php") {
      if (u.hostname === "eclass.aegean.gr") {
        return new Response(null, { status: 302, headers: { location: `https://${u.hostname}/modules/auth/courses.php?fc=116` } });
      }
      return html(`<div id="main"><ul class='list-group'>${[1, 2].map((f) => folder(f, trees[u.hostname][f].name)).join("")}</ul></div>`);
    }
    if (u.pathname === "/modules/auth/courses.php") {
      const fc = Number(u.searchParams.get("fc"));
      if (trees[u.hostname]?.[fc]) return html(page(u.hostname, fc));
    }
    return new Response("Not found", { status: 404 });
  }
  return { sent, respond, setIdentity: (x: string) => (IDENTITY = x) };
});

vi.mock("undici", async (importOriginal) => {
  const actual = await importOriginal<typeof import("undici")>();
  return {
    ...actual,
    fetch: async (input: string | URL) => {
      fake.sent.push(String(input));
      return fake.respond(new URL(String(input)));
    },
  };
});

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "myclass-dept-menu-test-"));
process.env.GEMINI_API_KEY = "";

let store: typeof import("../src/store.js");
let connector: typeof import("../src/eclass/connector.js");
let origin: typeof import("../src/eclass/request-origin.js");
let app: typeof import("../src/index.js").app;

const student = (id: string, universityId: string, username: string, fc?: number, name?: string) => {
  const u = store.newUser(id, universityId, username);
  if (fc && name) {
    u.settings.faculty = { universityId, portalId: "main", fc, name };
    u.settings.departmentId = `main:${fc}`;
  }
  store.users.upsert(u);
  store.sessions.create(`session-${id}`, id);
  connector.setTransientCredentials(id, "not-a-real-password");
  return () => connector.getConnectorForUser(store.users.get(id)!);
};

const patchSettings = async (id: string, body: unknown) => {
  const res = await app.request("/api/settings", {
    method: "PATCH",
    headers: { "Content-Type": "application/json", Cookie: `myclass_sid=session-${id}` },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as { me?: import("@myclass/shared").Me; error?: string } };
};

beforeAll(async () => {
  fake.setIdentity(identityXml("4.4.3", []));
  ({ app } = await import("../src/index.js"));
  store = await import("../src/store.js");
  connector = await import("../src/eclass/connector.js");
  origin = await import("../src/eclass/request-origin.js");
});

describe("department menu of universities other than UniPi", () => {
  it("lists the departments next to the student's own, never the folders inside them", async () => {
    const c = student("aegean-1", "aegean", "x99001", 118, "Τμήμα Τουρισμού");
    expect((await c().listDepartments()).map((d) => [d.id, d.name])).toEqual([
      ["main:118", "Τμήμα Τουρισμού"],
      ["main:18", "Τμήμα ΜΠΕΣ"],
    ]);
  });

  it("lists the departments of every school where departments sit inside schools", async () => {
    const c = student("upatras-1", "upatras", "up1099001", 11, "Τμήμα Μηχανολόγων");
    expect((await c().listDepartments()).map((d) => d.id)).toEqual(["main:11", "main:12", "main:21"]);
  });

  it("tells folders with the same name apart when the student picked one inside a department", async () => {
    const c = student("aegean-2", "aegean", "x99002", 122, "Προπτυχιακό");
    expect((await c().listDepartments()).map((d) => [d.id, d.name])).toEqual([
      ["main:122", "Τμήμα Τουρισμού - Προπτυχιακό"],
      ["main:123", "Μεταπτυχιακό"],
      ["main:19", "Τμήμα ΜΠΕΣ - Προπτυχιακό"],
    ]);
  });

  it("offers nothing before a department is chosen, and leaves UniPi's list alone", async () => {
    expect(await student("upatras-2", "upatras", "up1099002")().listDepartments()).toEqual([]);
    const { UNIPI_DEPARTMENTS } = await import("../src/eclass/unipi-curriculum.js");
    const list = await student("unipi-1", "unipi", "p99001")().listDepartments();
    expect(list.map((d) => d.id)).toEqual(UNIPI_DEPARTMENTS.map((d) => d.id));
  });

  it("saves a department chosen from the menu by its id alone", async () => {
    student("upatras-3", "upatras", "up1099003", 11, "Τμήμα Μηχανολόγων");
    const { status, body } = await patchSettings("upatras-3", { departmentId: "main:21" });
    expect(status).toBe(200);
    expect(body.me).toMatchObject({ departmentId: "main:21", departmentName: "Τμήμα Φυσικής" });
    expect(body.me?.settings.faculty).toEqual({
      universityId: "upatras",
      portalId: "main",
      fc: 21,
      name: "Τμήμα Φυσικής",
      path: ["Σχολή Θετικών Επιστημών"],
    });
  });

  it("refuses a department of another portal", async () => {
    student("upatras-4", "upatras", "up1099004", 11, "Τμήμα Μηχανολόγων");
    expect((await patchSettings("upatras-4", { departmentId: "elsewhere:21" })).status).toBe(400);
    expect((await patchSettings("upatras-4", { departmentId: "cs-ug" })).status).toBe(400);
    expect(store.users.get("upatras-4")!.settings.departmentId).toBe("main:11");
  });

  it("opens no page eClass counts as a visit", () => {
    expect(fake.sent.length).toBeGreaterThan(0);
    expect(fake.sent.filter((u) => origin.eclassHitFor(u))).toEqual([]);
  });
});
