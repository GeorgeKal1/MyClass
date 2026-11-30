import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { parseAssignmentsHtml, parseCatalogHtml } from "../src/eclass/parsers.js";

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "myclass-aegean-test-"));

/*
 * Open eClass 4.4.3 as the University of the Aegean serves it (eclass.aegean.gr, 2026-11-27):
 * the category trail is a labelled heading, folders show their eClass code, and an assignment that
 * takes no submissions yet is a row without a link.
 */

const trail = (inner: string) =>
  `<h2 tabindex='0' class='text-heading-h3 mb-2' aria-label="Διαδρομή πλοήγησης στις κατηγορίες μαθημάτων">${inner}</h2>`;
const folder = (fc: number, name: string, code: string) => `
  <li class='list-group-item element category-element'>
    <div class='table_td_header d-flex'><div class='d-flex'>
      <a class='TextBold d-flex gap-3' href='courses.php?fc=${fc}'><div><i class='fa-solid fa-folder-tree fa-lg'></i></div> ${name}</a><span>(${code})</span></div>
      <div class='vsmall-text text-end'>2&nbsp;διαθέσιμα μαθήματα</div></div></li>`;
const footer = `<nav class='col-12' aria-label="Διαδρομή πλοήγησης"><ul><li><a href="/info/about.php">Σχετικά</a></li></ul></nav>`;

describe("catalog of Open eClass 4.4 (Aegean)", () => {
  it("reads the trail from the heading, so a folder's ancestors are never crawled as children", () => {
    const html = `<div id="main">${trail(
      "<a href='/modules/auth/courses.php?fc=116'>University of the Aegean (Πανεπιστήμιο Αιγαίου)</a> » <a href='/modules/auth/courses.php?fc=118'>Τμήμα Οικονομικής και Διοίκησης Τουρισμού</a> » <span aria-current='Προπτυχιακό - Τουρισμού'>Προπτυχιακό - Τουρισμού </span>",
    )}
      <ul class='list-group'>
        <li class='list-group-item element'>
          <input type='checkbox' name='selectCourse[]' value='901'>
          <a class='TextBold' href='https://eclass.aegean.gr/courses/TOUREM125/'>Οικονομικός και Φυσικός Σχεδιασμός Τουρισμού</a> <small>(TOUREM-PPS216)</small>
        </li>
      </ul></div>${footer}`;
    const p = parseCatalogHtml(html);
    expect(p.ancestorFaculties).toEqual([
      { fc: 116, name: "University of the Aegean (Πανεπιστήμιο Αιγαίου)" },
      { fc: 118, name: "Τμήμα Οικονομικής και Διοίκησης Τουρισμού" },
    ]);
    expect(p.currentFacultyName).toBe("Προπτυχιακό - Τουρισμού");
    expect(p.childFaculties).toEqual([]);
    expect(p.courses.map((c) => c.code)).toEqual(["TOUREM125"]);
  });

  it("names the top folder and keeps each folder's code", () => {
    const top = parseCatalogHtml(
      `<div id="main">${trail("University of the Aegean (Πανεπιστήμιο Αιγαίου) ")}<ul class='list-group'>${folder(118, "Τμήμα Οικονομικής και Διοίκησης Τουρισμού", "TOUREM")}${folder(18, "Τμήμα Μηχανικών Πληροφοριακών και Επικοινωνιακών Συστημάτων", "ICSD")}</ul></div>${footer}`,
    );
    expect(top.currentFacultyName).toBe("University of the Aegean (Πανεπιστήμιο Αιγαίου)");
    expect(top.ancestorFaculties).toEqual([]);
    expect(top.childFaculties).toEqual([
      { fc: 118, name: "Τμήμα Οικονομικής και Διοίκησης Τουρισμού", code: "TOUREM" },
      { fc: 18, name: "Τμήμα Μηχανικών Πληροφοριακών και Επικοινωνιακών Συστημάτων", code: "ICSD" },
    ]);

    const dept = parseCatalogHtml(
      `<div id="main">${trail("<a href='/modules/auth/courses.php?fc=116'>University of the Aegean (Πανεπιστήμιο Αιγαίου)</a> » <span aria-current='Τμήμα Οικονομικής και Διοίκησης Τουρισμού'>Τμήμα Οικονομικής και Διοίκησης Τουρισμού </span>")}<ul class='list-group'>${folder(123, "Μεταπτυχιακό – Τουρισμού", "TOUREM-PMS")}${folder(122, "Προπτυχιακό - Τουρισμού", "TOUREM-PPS")}</ul></div>`,
    );
    expect(dept.currentFacultyName).toBe("Τμήμα Οικονομικής και Διοίκησης Τουρισμού");
    expect(dept.ancestorFaculties.map((f) => f.fc)).toEqual([116]);
    expect(dept.childFaculties.map((f) => [f.fc, f.code])).toEqual([
      [123, "TOUREM-PMS"],
      [122, "TOUREM-PPS"],
    ]);
  });

  // include/lib/hierarchy.class.php of Release_4.4.3 with `textIfEmpty`: a folder with no courses is its
  // name in a span, not a link (Aegean fc=20, AUA fc=139, UPatras, ASFA, 2026-11-28)
  it("never reads an empty folder as a course", () => {
    const emptyFolder = (name: string, code: string) => `
      <li class='list-group-item element category-element'>
        <div class='table_td_header d-flex'><div class='d-flex'>
          <span class='TextBold d-flex gap-3'><div style='min-width: 30px;'><i class='fa-solid fa-folder-tree fa-lg'></i></div> ${name}</span><span>(${code})</span></div>
          <div class='vsmall-text text-end'>0&nbsp;διαθέσιμα μαθήματα</div></div></li>`;
    const p = parseCatalogHtml(
      `<div id="main">${trail("<a href='/modules/auth/courses.php?fc=116'>University of the Aegean (Πανεπιστήμιο Αιγαίου)</a> » <span aria-current='Παιδαγωγικό Τμήμα Δημοτικής Εκπαίδευσης'>Παιδαγωγικό Τμήμα Δημοτικής Εκπαίδευσης </span>")}
      <ul class='list-group'>${emptyFolder("Μεταπτυχιακό – ΠΤΔΕ", "TPDE-PMS")}${folder(62, "Προπτυχιακό - ΠΤΔΕ", "TPDE-PPS")}
        <li class='list-group-item element'>
          <input type='checkbox' name='selectCourse[]' value='902'>
          <a class='TextBold' href='https://eclass.aegean.gr/courses/TPDE110/'>ΜΕΘΟΔΟΙ ΚΑΙ ΤΕΧΝΙΚΕΣ ΣΤΗ ΣΥΓΧΡΟΝΗ ΘΡΗΣΚΕΥΤΙΚΗ ΕΚΠΑΙΔΕΥΣΗ</a> <small>(ΠΤΔΕ-110)</small>
          <small class='vsmall-text'>Polikarpos Karamouzis</small>
        </li>
      </ul></div>`,
    );
    expect(p.courses.map((c) => c.code)).toEqual(["TPDE110"]);
    expect(p.childFaculties.map((f) => [f.fc, f.code])).toEqual([[62, "TPDE-PPS"]]);
  });
});

// resources/views/modules/work/index_st.blade.php of Release_4.4.3
const row = (cells: string, notVisible = false) => `<tr${notVisible ? " class='not_visible'" : ""}>${cells}</tr>`;
const ASSIGNMENTS_443 = `
<table id='assignment_table_TOUREM125' class='table-default'>
  <thead><tr class='list-header'><th>Τίτλος</th><th>Προθεσμία υποβολής</th><th>Υποβλήθηκε</th><th>Βαθμός</th></tr></thead>
  <tbody>
    ${row(`<td><a href='/modules/work/index.php?course=TOUREM125&id=4812'>2 ΕΡΓΑΣΙΑ</a><div><small class='text-muted'>Ατομική εργασία</small></div></td>
      <td data-sort='1'>22-12-2026 23:55<div><small class='label label-warning'>απομένουν 25 ημέρες</small></div></td>
      <td class='text-center'><i class='fa-regular fa-hourglass-half'></i><br></td><td class='text-center'></td>`)}
    ${row(
      `<td>2 ΕΡΓΑΣΙΑ</td>
      <td data-sort='2'>22-12-2026 23:55<div class='Warning-200-cl'><small>έναρξη στις: 05-12-2026 09:00</small></div></td>
      <td class='text-center'><i class='fa-regular fa-hourglass-half'></i><br></td><td class='text-center'></td>`,
      true,
    )}
    ${row(
      `<td>3η Εργασία</td>
      <td data-sort='3'>26-01-2027 23:55<div class='Warning-200-cl'><small>έναρξη στις: 10-01-2027 09:00</small></div></td>
      <td class='text-center'><i class='fa-regular fa-hourglass-half'></i><br></td><td class='text-center'></td>
      <td class='text-center'><a href='/main/eportfolio/resources.php?action=add&amp;type=work_submission&amp;rid=4820'>e-portfolio</a></td>`,
      true,
    )}
  </tbody>
</table>`;

describe("assignments that take no submissions yet (4.4.3)", () => {
  const PAGE = "https://eclass.aegean.gr/modules/work/index.php?course=TOUREM125";

  it("keep a placeholder id, or the e-portfolio button's, and say when they open", () => {
    const list = parseAssignmentsHtml(ASSIGNMENTS_443, PAGE, "TOUREM125");
    expect(list.map((a) => [a.id, a.title, a.opensAt])).toEqual([
      ["TOUREM125:4812", "2 ΕΡΓΑΣΙΑ", undefined],
      ["TOUREM125:TOUREM125-2", "2 ΕΡΓΑΣΙΑ", new Date(2026, 11, 5, 9, 0).toISOString()],
      ["TOUREM125:4820", "3η Εργασία", new Date(2027, 0, 10, 9, 0).toISOString()],
    ]);
    expect(list[1].deadline).toBe(new Date(2026, 11, 22, 23, 55).toISOString());
  });

  it("take the calendar feed's id: same course and title, an id no linked row has", async () => {
    const { reconcileAssignmentIds, hasAssignmentId } = await import("../src/deadlines.js");
    const rows = parseAssignmentsHtml(ASSIGNMENTS_443, PAGE, "TOUREM125");
    const due = new Date(2026, 11, 22, 23, 55).toISOString();
    const feed = [
      { id: "TOUREM125:4812", courseCode: "TOUREM125", title: "2 ΕΡΓΑΣΙΑ", deadline: due },
      { id: "TOUREM125:4813", courseCode: "TOUREM125", title: "2 Εργασία", deadline: due },
      { id: "OTHER1:4813", courseCode: "OTHER1", title: "2 ΕΡΓΑΣΙΑ", deadline: due },
    ];
    const fixed = reconcileAssignmentIds(rows, feed);
    expect(fixed.map((a) => a.id)).toEqual(["TOUREM125:4812", "TOUREM125:4813", "TOUREM125:4820"]);
    expect(fixed.every(hasAssignmentId)).toBe(true);
    // Nothing in the feed: the placeholder stays (the app shows it, but cannot open it)
    expect(reconcileAssignmentIds(rows, [])[1].id).toBe("TOUREM125:TOUREM125-2");
  });
});

describe("department from the username (generic profile)", () => {
  let profileFor: typeof import("../src/eclass/profiles/index.js").profileFor;
  let store: typeof import("../src/store.js");
  beforeAll(async () => {
    ({ profileFor } = await import("../src/eclass/profiles/index.js"));
    store = await import("../src/store.js");
  });

  it("turns letters-then-digits usernames into candidate eClass codes", () => {
    const aegean = profileFor("aegean");
    expect(aegean.departmentCodesForUsername("tourem24001")).toEqual(["tourem"]);
    expect(aegean.departmentCodesForUsername("ICSD21001")).toEqual(["icsd"]);
    // Departments coded in Greek initials on eClass
    expect(aegean.departmentCodesForUsername("ba21001")).toEqual(["TDE", "ba"]);
    expect(aegean.departmentCodesForUsername("fme19042")).toEqual(["TMOD", "fme"]);
    // Nothing to go on
    expect(aegean.departmentCodesForUsername("p24001")).toEqual([]);
    expect(aegean.departmentCodesForUsername("maria.k")).toEqual([]);
    expect(profileFor("unipi").departmentCodesForUsername("tourem24001")).toEqual([]);
  });

  it("a detected department counts as chosen; a pick saved without its name does not", () => {
    const p = profileFor("aegean");
    const u = store.newUser("aegean-1", "aegean", "tourem24001");
    expect(p.needsDepartment(u)).toBe(true);
    u.settings.faculty = { universityId: "aegean", portalId: "main", fc: 122, name: "#122" };
    expect(p.needsDepartment(u)).toBe(true);
    expect(p.userDepartmentId(u)).toBe("");
    u.settings.faculty = {
      universityId: "aegean",
      portalId: "main",
      fc: 118,
      name: "Τμήμα Οικονομικής και Διοίκησης Τουρισμού",
      path: ["University of the Aegean (Πανεπιστήμιο Αιγαίου)"],
      detected: true,
    };
    expect(p.needsDepartment(u)).toBe(false);
    expect(p.userDepartmentId(u)).toBe("main:118");
    expect(p.departments(u)[0].name).toBe("Τμήμα Οικονομικής και Διοίκησης Τουρισμού");
  });
});
