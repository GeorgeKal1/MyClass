import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeAll, describe, expect, it, vi } from "vitest";

/*
 * Frozen UniPi behaviour. Written before the multi-university refactor and kept unchanged after it:
 * which portals each kind of username signs in to, which department it lands in, the department
 * list, and how enrolled courses and catalogs of Informatics, Digital Systems and Business
 * Administration are grouped into semesters. A fake eClass sits behind undici; nothing leaves the machine.
 */

const fake = vi.hoisted(() => {
  const html = (body: string, status = 200) =>
    new Response(body, { status, headers: { "content-type": "text/html; charset=utf-8" } });

  const course = (cid: number, code: string, title: string, pub = code) => `
    <li class="list-group-item element">
      <input type="checkbox" name="selectCourse[]" value="${cid}"/>
      <a class="TextBold" href="../../courses/${code}/">${title}</a><small>(${pub})</small>
      <small class="vsmall-text">ΔΙΔΑΣΚΩΝ ${cid}</small>
    </li>`;
  const folder = (fc: number, name: string) =>
    `<li class="list-group-item element"><a href="courses.php?fc=${fc}">${name}</a></li>`;
  const page = (...items: string[]) => `<ul>${items.join("")}</ul><input type="hidden" name="token" value="csrf-1"/>`;

  const catalogs: Record<string, string> = {
    // Informatics on Thales: one folder per year
    "thales.cs.unipi.gr|19": page(course(1, "TMA117", "ΑΝΑΛΥΣΗ Ι"), course(2, "TMA999", "ΝΕΟ ΜΑΘΗΜΑ ΙΙ")),
    "thales.cs.unipi.gr|22": page(course(3, "TMB103", "ΛΕΙΤΟΥΡΓΙΚΑ ΣΥΣΤΗΜΑΤΑ"), course(4, "TMB777", "ΚΑΤΙ ΕΑΡΙΝΟ")),
    "thales.cs.unipi.gr|25": page(course(5, "TMC106", "ΚΡΥΠΤΟΓΡΑΦΙΑ")),
    "thales.cs.unipi.gr|28": page(course(6, "TMD101", "ΕΠΙΛΟΓΗΣ (8ο εξάμηνο)")),
    "thales.cs.unipi.gr|39": page(course(7, "TMK100", "ΠΤΥΧΙΑΚΕΣ ΕΡΓΑΣΙΕΣ")),
    "thales.cs.unipi.gr|54": page(),
    "eclass.unipi.gr|41": page(course(8, "TMA555", "ΑΓΓΛΙΚΑ ΓΙΑ ΠΛΗΡΟΦΟΡΙΚΗ")),
    // Digital Systems on Aristarchus: semester folders, bracketed titles; fc 18 (retired courses) skipped
    "aristarchus.ds.unipi.gr|7": page(folder(9, "Α' Εξάμηνο"), folder(13, "Ε' Εξάμηνο"), folder(18, "Παλαιά μαθήματα")),
    "aristarchus.ds.unipi.gr|9": page(
      course(11, "DS-COURSES-SEM101", "[Α] - (ΨΣ-014) - Λογική και Λογικός Προγραμματισμός"),
      course(12, "DS-COURSES-SEM102", "Εισαγωγή στον Προγραμματισμό"),
    ),
    "aristarchus.ds.unipi.gr|13": page(course(13, "DS-COURSES-SEM501", "(ΨΣ-412) - Κβαντική Υπολογιστική")),
    "aristarchus.ds.unipi.gr|18": page(course(14, "DS-OLD1", "[ΠΑΛΑΙΟ ΜΑΘΗΜΑ] Κάτι")),
    "eclass.unipi.gr|44": page(course(15, "DTDS101", "Ψηφιακός Μετασχηματισμός 3ο εξάμηνο")),
    // Business Administration on eclass.unipi.gr: no semester folders, study-guide curriculum, a postgraduate folder
    "eclass.unipi.gr|7": page(folder(20, "Προπτυχιακό Πρόγραμμα"), folder(21, "ΠΜΣ στη Διοίκηση Επιχειρήσεων")),
    "eclass.unipi.gr|20": page(
      course(21, "ODE101", "ΜΙΚΡΟΟΙΚΟΝΟΜΙΚΗ"),
      course(22, "ODE205", "Μάρκετινγκ (Τμήμα Α-Λ)"),
      course(23, "ODE999", "Εργαστήριο Καινοτομίας"),
      course(24, "ODE888", "ΕΞΕΤΑΣΗ ΦΕΒΡ2024"),
    ),
    "eclass.unipi.gr|21": page(course(25, "PMS101", "Στρατηγική Διοίκηση")),
  };

  const myCourses: Record<string, string> = {
    "thales.cs.unipi.gr": `
      <div class='card'><a href='https://thales.cs.unipi.gr/courses/TMC106/'>ΚΡΥΠΤΟΓΡΑΦΙΑ</a>
        <div class='card-body'><div class='card-text'>Κωδικός: TMC106</div><div class='card-text'>Διδάσκων: Χ. Π.</div></div></div>
      <div class='card'><a href='https://thales.cs.unipi.gr/courses/TMA999/'>ΝΕΟ ΜΑΘΗΜΑ ΙΙ</a></div>`,
    "eclass.unipi.gr": `
      <div class='card'><a href='https://eclass.unipi.gr/courses/ODE180/'>ΑΡΧΕΣ ΔΙΟΙΚΗΣΗΣ ΕΠΙΧΕΙΡΗΣΕΩΝ - ΜΑΝΑΤΖΜΕΝΤ (ΤΜ. ΠΛΗΡΟΦΟΡΙΚΗΣ)</a></div>
      <div class='card'><a href='https://eclass.unipi.gr/courses/ODE101/'>ΜΙΚΡΟΟΙΚΟΝΟΜΙΚΗ</a></div>`,
    "aristarchus.ds.unipi.gr": `
      <div class='card'><a href='https://aristarchus.ds.unipi.gr/courses/DS-COURSES-SEM101/'>[Α] - (ΨΣ-014) - Λογική και Λογικός Προγραμματισμός</a></div>`,
    "lefkippos.ds.unipi.gr": ``,
  };

  function respond(u: URL): Response {
    const p = u.pathname;
    if (p === "/main/portfolio.php") return html(`<h4 class="username-text">ΦΟΙΤΗΤΗΣ</h4>`);
    if (p === "/main/my_courses.php") return html(myCourses[u.host] ?? "");
    if (p === "/modules/auth/courses.php") {
      const body = catalogs[`${u.host}|${u.searchParams.get("fc") ?? ""}`];
      return body === undefined ? html("Not found", 404) : html(body);
    }
    return html("Not found", 404);
  }
  return { respond };
});

vi.mock("undici", async (importOriginal) => {
  const actual = await importOriginal<typeof import("undici")>();
  return { ...actual, fetch: async (input: string | URL) => fake.respond(new URL(String(input))) };
});

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "myclass-unipi-snapshot-"));
process.env.GEMINI_API_KEY = "";

type Connector = typeof import("../src/eclass/connector.js");
type Store = typeof import("../src/store.js");
type Universities = typeof import("../src/eclass/universities.js");
let connector: Connector;
let store: Store;
let universities: Universities;

beforeAll(async () => {
  connector = await import("../src/eclass/connector.js");
  store = await import("../src/store.js");
  universities = await import("../src/eclass/universities.js");
});

const USERNAMES = [
  "p24001",
  "P21999@unipi.gr",
  "e24001",
  "mp23001",
  "psp2201",
  "msc24010",
  "pms1903",
  "m22001",
  "o21001",
  "x20001",
  "s19001",
  "b22001",
  "n23001",
  "d21001",
  "t24001",
  "admin",
];
const CHOSEN = [undefined, "cs-ug", "cs-pg", "ds", "ds-pg", "ode", "tou", "nope"];

const userFor = (username: string, departmentId?: string) => {
  const u = store.newUser(`snap-${username}-${departmentId ?? "none"}`, "unipi", username);
  if (departmentId) u.settings.departmentId = departmentId;
  return u;
};

const semesterView = (c: { code: string; title: string; publicCode?: string; semester?: string; semesterIndex?: number; semesterFolder?: string; portal?: string; departmentId?: string }) =>
  `${c.code} | ${c.title} | ${c.publicCode ?? ""} | ${c.semesterIndex ?? "-"} ${c.semester ?? ""} ${c.semesterFolder ?? ""} | ${c.portal ?? ""} | ${c.departmentId ?? ""}`;

describe("UniPi output is frozen", () => {
  it("portals for every kind of username and saved department", () => {
    const out: Record<string, string[]> = {};
    for (const u of USERNAMES) {
      for (const d of CHOSEN) out[`${u} + ${d ?? "-"}`] = connector.portalsForUser(universities.UNIPI, u, d);
    }
    expect(out).toMatchSnapshot();
  });

  it("department of every kind of username and saved department", () => {
    const out: Record<string, string> = {};
    for (const u of USERNAMES) {
      for (const d of CHOSEN) out[`${u} + ${d ?? "-"}`] = connector.userDepartmentId(userFor(u, d));
    }
    expect(out).toMatchSnapshot();
  });

  it("the department list", async () => {
    const list = await connector.getConnectorForUser(userFor("p24001")).listDepartments();
    expect(list).toMatchSnapshot();
  });

  it("enrolled courses and their semesters (Informatics, Digital Systems, Business Administration)", async () => {
    for (const username of ["p24001", "e24001", "m22001"]) {
      const u = userFor(username);
      store.users.upsert(u);
      connector.setTransientCredentials(u.id, "not-a-real-password");
      const courses = await connector.getConnectorForUser(u).listCourses();
      expect(courses.map(semesterView), username).toMatchSnapshot();
    }
  });

  it("catalog semesters (Informatics, Digital Systems, Business Administration)", async () => {
    const u = userFor("p24001");
    store.users.upsert(u);
    connector.setTransientCredentials(u.id, "not-a-real-password");
    const c = connector.getConnectorForUser(u);
    for (const dept of ["cs-ug", "ds", "ode"]) {
      const list = await c.listCatalog(undefined, dept);
      expect(list.map((x) => `${semesterView(x)} | ${x.numericId ?? ""} | ${x.locked ? "locked" : ""}`), dept).toMatchSnapshot();
    }
  });
});
