import { describe, expect, it } from "vitest";
import {
  parseAssignmentDetailHtml3x,
  parseAssignmentsHtml3x,
  parseCatalogHtml3x,
  parseDocumentsHtml3x,
  parseMyCoursesHtml3x,
  parsersFor,
} from "../src/eclass/parsers-3x.js";
import { parseAnnouncementsAjax, parseFacultyList, parseInboxAjax } from "../src/eclass/parsers.js";
import { releaseNumber } from "../src/eclass/sso.js";
import { parseUsageDetails } from "../src/stats.js";
import {
  ASSIGNMENT_DETAIL_3X,
  ASSIGNMENTS_3X,
  CATALOG_3X,
  DOCUMENTS_3X,
  INBOX_3X,
  LISTFACULTE_3X,
  MY_ANNOUNCEMENTS_3X,
  MY_COURSES_3X,
  USAGE_3X,
} from "./fixtures/eclass3-pages.js";

const BASE = "https://eclass.aspete.gr";

describe("Open eClass 3.x parsers (Ionian, ASPETE)", () => {
  it("picks the parser set by platform@version", () => {
    expect(releaseNumber("3.16.1")).toBe(3.16);
    expect(releaseNumber("4.4.3")).toBe(4.04);
    expect(parsersFor(releaseNumber("3.16.4")).release).toBe(3);
    expect(parsersFor(releaseNumber("3.16.4")).facultyListPage).toBe("listfaculte.php");
    expect(parsersFor(releaseNumber("4.0.2")).facultyListPage).toBe("listfaculte.php");
    expect(parsersFor(releaseNumber("4.1.2")).facultyListPage).toBe("listfaculties.php");
    expect(parsersFor(releaseNumber("4.4.3")).release).toBe(4);
    expect(parsersFor(undefined).release).toBe(4);
  });

  it("my courses: code, title, public code, professor, course id and user id", () => {
    const { courses, uid } = parseMyCoursesHtml3x(MY_COURSES_3X);
    expect(uid).toBe(4567);
    expect(courses).toEqual([
      { code: "ASP101", title: "Παιδαγωγική Ψυχολογία", publicCode: "ΠΑΙΔ-101", professor: "Γ. Παπαδόπουλος", numericId: 211, enrolled: true },
      { code: "ASP205", title: "Διδακτική της Πληροφορικής", publicCode: "ΠΛΗ-205", professor: "Μ. Νικολάου", numericId: 318, enrolled: true },
    ]);
  });

  it("catalog: breadcrumb, sub-faculties, courses with enrolment state, password and closed courses, CSRF token", () => {
    const page = parseCatalogHtml3x(CATALOG_3X);
    expect(page.csrfToken).toBe("CSRF-3X");
    expect(page.ancestorFaculties).toEqual([
      { fc: 1, name: "ΑΣΠΑΙΤΕ" },
      { fc: 4, name: "Σχολή Παιδαγωγικής" },
    ]);
    expect(page.currentFacultyName).toBe("Τμήμα Εκπαιδευτικών Ηλεκτρολόγων");
    expect(page.childFaculties).toEqual([
      { fc: 9, name: "Α' Εξάμηνο" },
      { fc: 10, name: "Μαθήματα Επιλογής" },
    ]);
    expect(page.courses.map((c) => [c.code, c.publicCode, c.title, c.professor, c.numericId, c.enrolled, c.locked, c.needsPassword ?? false])).toEqual([
      ["ASP101", "ΠΑΙΔ-101", "Παιδαγωγική Ψυχολογία", "Γ. Παπαδόπουλος", 211, true, false, false],
      ["ASP312", "ΗΛΕ-312", "Ηλεκτρικά Κυκλώματα", "Κ. Ιωάννου", 412, false, false, false],
      ["ASP313", "ΗΛΕ-313", "Ψηφιακά Συστήματα", "Α. Γεωργίου", 413, false, false, true],
      ["ASP399", "ΗΛΕ-399", "Κλειστό Μάθημα", "Β. Δημητρίου", 414, false, true, false],
    ]);
  });

  it("listfaculte.php: the top-level faculties (opencourses.php links)", () => {
    expect(parseFacultyList(LISTFACULTE_3X)).toEqual([
      { fc: 4, name: "Σχολή Παιδαγωγικής και Τεχνολογικής Εκπαίδευσης" },
      { fc: 5, name: "Παιδαγωγικό Τμήμα" },
    ]);
  });

  it("documents: folders and files, sizes, dates, download addresses and the folder zip", () => {
    const { nodes, dirZipUrl } = parseDocumentsHtml3x(DOCUMENTS_3X, `${BASE}/modules/document/index.php?course=ASP101`);
    expect(dirZipUrl).toBe(`${BASE}/modules/document/index.php?course=ASP101&download=/`);
    expect(nodes).toHaveLength(2);
    expect(nodes[0]).toMatchObject({ path: "/5f1a2b3c", name: "Διαλέξεις", isDir: true, size: undefined });
    expect(nodes[1]).toMatchObject({
      path: "/6a7b8c9d.pdf",
      name: "Οδηγός Μαθήματος.pdf",
      isDir: false,
      size: 420500,
      downloadUrl: `${BASE}/modules/document/index.php?course=ASP101&download=/6a7b8c9d.pdf`,
      ext: "pdf",
    });
    expect(nodes[0].ext).toBeUndefined();
    expect(nodes[1].date).toBe(new Date(2026, 9, 15, 10, 19).toISOString());
  });

  it("assignments: full and relative ICU dates, hand-in icon and grade; no deadline is never 'now'", () => {
    const now = new Date(2026, 10, 24, 18, 0);
    const list = parseAssignmentsHtml3x(ASSIGNMENTS_3X, `${BASE}/modules/work/index.php?course=ASP101`, "ASP101", undefined, now);
    expect(list.map((a) => [a.id, a.title, a.deadline, a.submitted, a.grade])).toEqual([
      ["ASP101:71", "Εργασία 1: Μελέτη περίπτωσης", new Date(2026, 10, 27, 23, 55).toISOString(), false, undefined],
      ["ASP101:72", "Εργασία 2: Σχέδιο μαθήματος", new Date(2026, 10, 25, 9, 0).toISOString(), false, undefined],
      ["ASP101:70", "Εργασία 0: Παρουσίαση", new Date(2026, 10, 2, 23, 59).toISOString(), true, "8.5"],
      ["ASP101:69", "Ανοιχτή εργασία", undefined, false, undefined],
    ]);
  });

  it("assignment page: description, attachment and the hand-in form fields (one file: `userfile`)", () => {
    const d = parseAssignmentDetailHtml3x(ASSIGNMENT_DETAIL_3X, `${BASE}/modules/work/index.php?course=ASP101&id=71`);
    expect(d.title).toBe("Εργασία 1: Μελέτη περίπτωσης");
    expect(d.descriptionHtml).toContain("μελέτη περίπτωσης 1500 λέξεων");
    expect(d.attachments).toEqual([{ name: "odigies.pdf", url: `${BASE}/modules/work/index.php?course=ASP101&get=71&file_type=1` }]);
    expect(d).toMatchObject({
      canSubmit: true,
      submissionType: "file",
      maxFiles: 1,
      fileField: "userfile",
      formAction: `${BASE}/modules/work/index.php?course=ASP101`,
      hiddenFields: { id: "71" },
    });
  });

  it("announcements, inbox and usage are the same as 4.x", () => {
    const [an] = parseAnnouncementsAjax(MY_ANNOUNCEMENTS_3X, BASE);
    expect(an).toMatchObject({ id: "ASP101:5501", courseCode: "ASP101", courseTitle: "Παιδαγωγική Ψυχολογία", title: "Αλλαγή αίθουσας" });
    expect(an.contentText).toContain("Α2");
    const [msg] = parseInboxAjax(INBOX_3X, BASE);
    expect(msg).toMatchObject({ id: "9001", subject: "Ώρες γραφείου", sender: "Γ. Παπαδόπουλος", courseCode: "ASP101" });
    expect(msg.date).toBe(new Date(2026, 10, 17, 10, 19).toISOString());
    const rows = parseUsageDetails(USAGE_3X);
    expect(rows.map((r) => [r.day, r.course, r.tool, r.visits, r.seconds])).toEqual([
      ["2026-11-16", "Παιδαγωγική Ψυχολογία", "Έγγραφα", 3, 1500],
      ["2026-11-17", "Παιδαγωγική Ψυχολογία", "Εργασίες", 1, 900],
    ]);
  });
});
