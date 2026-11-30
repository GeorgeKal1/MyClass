import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { identityXml } from "./fixtures/sso-pages.js";

/*
 * Portal settings that change which pages answer, against a fake portal behind undici (nothing
 * leaves the machine). University of Crete's School of Education (eclass.edc.uoc.gr, 4.4.1,
 * 2026-11-28) hides its course menu (`dont_display_courses_menu`), so listfaculties.php sends
 * everyone home; courses.php without fc still opens the student's own department.
 */

const fake = vi.hoisted(() => {
  const sent: string[] = [];
  const html = (body: string) => new Response(body, { headers: { "content-type": "text/html; charset=utf-8" } });
  const redirect = (location: string) => new Response(null, { status: 302, headers: { location } });
  const trail = (inner: string) =>
    `<h2 class='text-heading-h3 mb-2' aria-label="Διαδρομή πλοήγησης στις κατηγορίες μαθημάτων">${inner}</h2>`;
  const folder = (fc: number, name: string, code: string) => `
    <li class='list-group-item element category-element'><div class='table_td_header d-flex'><div class='d-flex'>
      <a class='TextBold d-flex gap-3' href='courses.php?fc=${fc}'><div><i class='fa-solid fa-folder-tree fa-lg'></i></div> ${name}</a><span>(${code})</span></div>
      <div class='vsmall-text text-end'>12&nbsp;διαθέσιμα μαθήματα</div></div></li>`;

  function respond(u: URL): Response {
    const p = u.pathname;
    if (p === "/modules/mobile/midentity.php") return new Response(IDENTITY, { headers: { "content-type": "text/xml" } });
    if (p === "/main/portfolio.php") return html(`<h4 class="username-text">ΔΟΚΙΜΑΣΤΙΚΗ ΦΟΙΤΗΤΡΙΑ</h4>`);
    if (p === "/modules/auth/listfaculties.php") return redirect("/");
    if (p === "/") return html(`<div id="main"><p>Εγγραφή στο eClass της Σχολής Επιστημών Αγωγής</p></div>`);
    if (p === "/modules/auth/courses.php" && !u.searchParams.has("fc")) {
      return html(`<div id="main">${trail(
        "<a href='/modules/auth/courses.php?fc=1'>Σχολή Επιστημών Αγωγής</a> » <span aria-current='Παιδαγωγικό Τμήμα Δημοτικής Εκπαίδευσης'>Παιδαγωγικό Τμήμα Δημοτικής Εκπαίδευσης</span>",
      )}<ul class='list-group'>
        <li class='list-group-item element'><input type='checkbox' name='selectCourse[]' value='77'>
          <a class='TextBold' href='https://eclass.edc.uoc.gr/courses/PTDE101/'>Εισαγωγή στην Παιδαγωγική</a> <small>(ΠΤΔΕ-101)</small></li>
      </ul></div>`);
    }
    if (p === "/modules/auth/courses.php" && u.searchParams.get("fc") === "1") {
      return html(`<div id="main">${trail("Σχολή Επιστημών Αγωγής ")}<ul class='list-group'>${folder(2, "Παιδαγωγικό Τμήμα Δημοτικής Εκπαίδευσης", "PTDE")}${folder(3, "Παιδαγωγικό Τμήμα Προσχολικής Εκπαίδευσης", "PTPE")}</ul></div>`);
    }
    return new Response("Not found", { status: 404 });
  }
  let IDENTITY = "";
  return { sent, respond, setIdentity: (x: string) => (IDENTITY = x) };
});

vi.mock("undici", async (importOriginal) => {
  const actual = await importOriginal<typeof import("undici")>();
  return {
    ...actual,
    fetch: async (input: string | URL) => {
      const url = String(input);
      fake.sent.push(url);
      return fake.respond(new URL(url));
    },
  };
});

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "myclass-quirks-test-"));
process.env.GEMINI_API_KEY = "";

type Store = typeof import("../src/store.js");
type Connector = typeof import("../src/eclass/connector.js");
type Origin = typeof import("../src/eclass/request-origin.js");
let store: Store;
let connector: Connector;
let origin: Origin;

beforeAll(async () => {
  fake.setIdentity(identityXml("4.4.1", []));
  store = await import("../src/store.js");
  connector = await import("../src/eclass/connector.js");
  origin = await import("../src/eclass/request-origin.js");
  const u = store.newUser("uoc-test-user", "uoc", "ptde24001");
  store.users.upsert(u);
  connector.setTransientCredentials(u.id, "not-a-real-password");
});

describe("a portal that hides its course menu (University of Crete, School of Education)", () => {
  it("still gets a department picker: the top folder comes from the student's own department page", async () => {
    const tree = await connector.getConnectorForUser(store.users.get("uoc-test-user")!).facultyTree("main");
    expect(tree.fc).toBe(1);
    expect(tree.path).toEqual([]);
    expect(tree.nodes).toEqual([
      { fc: 2, name: "Παιδαγωγικό Τμήμα Δημοτικής Εκπαίδευσης", code: "PTDE" },
      { fc: 3, name: "Παιδαγωγικό Τμήμα Προσχολικής Εκπαίδευσης", code: "PTPE" },
    ]);
    expect(fake.sent.some((u) => u.endsWith("/modules/auth/listfaculties.php"))).toBe(true);
    expect(fake.sent.filter((u) => origin.eclassHitFor(u))).toEqual([]);
  });
});
