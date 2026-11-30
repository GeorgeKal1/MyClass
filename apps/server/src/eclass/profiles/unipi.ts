import type { CatalogCourse } from "@myclass/shared";
import type { UserRecord } from "../../store.js";
import { codeKey } from "../course-match.js";
import { semesterFromText } from "../parsers.js";
import { curriculumSemester, isPostgraduatePath, POSTGRAD_INDEX } from "../unipi-curricula.js";
import {
  CS_COURSE_SEMESTER,
  detectUniPiDepartmentFromUsername,
  EXCLUDED_COURSE_CODES,
  getCurrentAcademicYearBounds,
  hasPastAcademicYearTag,
  isPastExamRoom,
  PORTAL_BASE_URL,
  resolveSemesterForCourse,
  resolveUniPiPortalForCourse,
  SEMESTERS,
  THALES_BASE_URL,
  UNIPI_CENTRAL_BASE_URL,
  UNIPI_DEPARTMENTS,
} from "../unipi-curriculum.js";
import { portalKey, UNIPI } from "../universities.js";
import type { CatalogContext, CatalogRow, SemesterContext, SemesterFields, UniversityProfile } from "./types.js";

/*
 * The University of Piraeus, exactly as myClass has always handled it (moved here unchanged from
 * connector.ts, ai.ts and index.ts): department from the username, four portals, the curated
 * Informatics curriculum, the Digital Systems portals and the hand-copied study guides.
 */

const departmentFamily = (id: string) => id.split("-")[0];

/**
 * Ordered eClass portals for a student; the first one must authenticate for login to succeed.
 * Informatics: thales.cs.unipi.gr + eclass.unipi.gr. Digital Systems: eclass.unipi.gr +
 * Aristarchus (undergraduate) or Lefkippos (MSc). Everyone else: eclass.unipi.gr only.
 * A saved department of the same family (e.g. DS MSc for an "e…" username) adds its portals.
 */
function portalsForUser(username: string, chosenDepartmentId?: string): string[] {
  const detected = detectUniPiDepartmentFromUsername(username);
  const ids = [detected];
  if (chosenDepartmentId && chosenDepartmentId !== detected && departmentFamily(chosenDepartmentId) === departmentFamily(detected)) {
    ids.push(chosenDepartmentId);
  }
  const portals = ids.flatMap((id) => UNIPI_DEPARTMENTS.find((d) => d.id === id)?.portals ?? ["central" as const]);
  return [...new Set(portals.map((p) => PORTAL_BASE_URL[p]))];
}

/** The department whose catalog the student browses: their saved choice, else detected from the username. */
function userDepartmentId(user: UserRecord): string {
  const chosen = user.settings.departmentId;
  if (chosen && UNIPI_DEPARTMENTS.some((d) => d.id === chosen)) return chosen;
  return detectUniPiDepartmentFromUsername(user.username);
}

/** The department whose catalog holds a course code, from the portal the code lives on. */
function departmentForCode(query: string): string | undefined {
  const key = codeKey(query.trim());
  if (!/^[A-Z][A-Z-]*\d/.test(key)) return undefined;
  const portal = resolveUniPiPortalForCourse(key);
  return portal === "thales" ? "cs-ug" : portal === "aristarchus" ? "ds" : portal === "lefkippos" ? "ds-pg" : undefined;
}

/**
 * Semester grouping, most specific first: curated Informatics curriculum, postgraduate programme
 * folders, a semester named in the title, the department's study guide, then faculty-folder names.
 */
function semesterFor(code: string, title: string, hints: string[] = [], ctx: SemesterContext = {}): SemesterFields {
  if (resolveUniPiPortalForCourse(code) === "thales" || CS_COURSE_SEMESTER[code.toUpperCase()]) {
    const sem = resolveSemesterForCourse(code, title);
    return { semester: sem.shortLabel, semesterIndex: sem.index, semesterFolder: sem.folder };
  }
  const fromText = (text: string) => {
    const n = semesterFromText(text);
    return n === undefined ? undefined : Math.min(n, 9);
  };
  const idx = ctx.postgraduate
    ? POSTGRAD_INDEX
    : (fromText(title) ??
      curriculumSemester(ctx.deptId, { code, publicCode: ctx.publicCode, title }) ??
      hints.map(fromText).find((n) => n !== undefined));
  const sem = idx !== undefined ? SEMESTERS[idx] : undefined;
  return sem
    ? { semester: sem.shortLabel, semesterIndex: sem.index, semesterFolder: sem.folder }
    : { semester: undefined, semesterIndex: undefined, semesterFolder: undefined };
}

async function fetchCatalog(ctx: CatalogContext, departmentId: string): Promise<CatalogCourse[]> {
  const fromCrawl = (rows: CatalogRow[], portalBase: string, deptName?: string) =>
    rows
      .filter((c) => !EXCLUDED_COURSE_CODES.has(c.code.toUpperCase()))
      .map(({ facultyPath, ...c }) => {
        ctx.notePortal(c.code, portalBase);
        return {
          ...c,
          ...ctx.tidyTitle(c, [...facultyPath].reverse(), { deptId: departmentId, postgraduate: isPostgraduatePath(facultyPath) }),
          departmentId,
          departmentName: deptName ?? facultyPath[0],
          portal: portalKey(portalBase),
          url: `${portalBase}/courses/${encodeURIComponent(c.code)}/`,
        } satisfies CatalogCourse;
      });

  const dept = UNIPI_DEPARTMENTS.find((d) => d.id === departmentId) ?? UNIPI_DEPARTMENTS[0];
  const batches = await Promise.all(
    dept.sources.map(async (src) => {
      const portalBase = PORTAL_BASE_URL[src.portal];
      // Thales sources are single folders; other roots fan out into programme -> semester folders
      const rows = await ctx.crawl(portalBase, src.fc, { maxDepth: src.portal === "thales" ? 0 : 3, maxPages: 60, skipFc: src.skipFc });
      return rows.map(({ facultyPath, ...c }) => {
        ctx.notePortal(c.code, portalBase);
        const sem =
          src.portal === "thales"
            ? (() => {
                const s = resolveSemesterForCourse(c.code, c.title, src.defaultYear);
                return { semester: s.shortLabel, semesterIndex: s.index, semesterFolder: s.folder };
              })()
            : ctx.tidyTitle(c, [...facultyPath].reverse(), {
                deptId: dept.id,
                // Lefkippos is a postgraduate portal on its own; there its semesters are the programme's
                postgraduate: src.portal === "central" && isPostgraduatePath(facultyPath),
              });
        return {
          ...c,
          ...sem,
          departmentId: dept.id,
          departmentName: dept.name,
          portal: portalKey(portalBase),
          url: `${portalBase}/courses/${encodeURIComponent(c.code)}/`,
        } satisfies CatalogCourse;
      });
    }),
  );
  // Old exam rooms / past-year copies ("ΕΞΕΤΑΣΗ ΦΕΒΡ2024", "… 2023-2024") are not real courses any more
  let items: CatalogCourse[] = batches
    .flat()
    .filter((c) => !EXCLUDED_COURSE_CODES.has(c.code.toUpperCase()) && !hasPastAcademicYearTag(c.title) && !isPastExamRoom(c.title));

  for (const extra of dept.extraCentralCourses ?? []) {
    if (items.some((c) => c.code.toUpperCase() === extra.code.toUpperCase())) continue;
    const sem = SEMESTERS[extra.semesterIndex] ?? SEMESTERS[1];
    items.push({
      code: extra.code,
      publicCode: extra.publicCode,
      title: extra.title,
      professor: extra.professor,
      numericId: extra.numericId,
      enrolled: false,
      locked: false,
      semester: sem.shortLabel,
      semesterIndex: sem.index,
      semesterFolder: sem.folder,
      departmentId: dept.id,
      departmentName: dept.name,
      portal: portalKey(UNIPI_CENTRAL_BASE_URL),
    });
  }

  // The curated faculty ids can drift; fall back to the student's own faculty page
  if (items.length === 0 && dept.sources.every((s) => s.portal === "central")) {
    items = fromCrawl(
      await ctx.crawl(UNIPI_CENTRAL_BASE_URL, undefined, { maxDepth: 2, maxPages: 25 }),
      UNIPI_CENTRAL_BASE_URL,
      dept.name,
    );
  }
  return items;
}

export const unipiProfile: UniversityProfile = {
  university: UNIPI,
  portalsForUser,
  departments: () => UNIPI_DEPARTMENTS.map(({ id, name, nameEn, portalLabel }) => ({ id, name, nameEn, portalLabel })),
  detectDepartment: detectUniPiDepartmentFromUsername,
  departmentCodesForUsername: () => [],
  userDepartmentId,
  departmentName: (_user, deptId) => UNIPI_DEPARTMENTS.find((d) => d.id === deptId)?.name,
  isDepartmentId: (id) => UNIPI_DEPARTMENTS.some((d) => d.id === id),
  departmentForCode,
  needsDepartment: () => false,
  semesterFor,
  resolvePortalForCourse: (code) => PORTAL_BASE_URL[resolveUniPiPortalForCourse(code)],
  academicYearBounds: (now) => getCurrentAcademicYearBounds(now),
  fetchCatalog,
  // Thales' catalog root has no courses (so no token); its first-year folder does
  csrfPageFor: (portalBase) =>
    portalBase === THALES_BASE_URL ? `${portalBase}/modules/auth/courses.php?fc=19` : `${portalBase}/modules/auth/courses.php`,
  excludedCourseCodes: EXCLUDED_COURSE_CODES,
  useCatalogSemesters: false,
  assistant(user) {
    const dept = UNIPI_DEPARTMENTS.find((d) => d.id === userDepartmentId(user));
    return {
      intro:
        "You are myClass, the study assistant inside an app that brings a University of Piraeus (Πανεπιστήμιο Πειραιώς) student's Open eClass into one place.",
      departmentSuffix: dept ? `, ${dept.nameEn} / ${dept.name} (department id ${dept.id})` : "",
      portalsLine:
        "- eClass portals: eclass.unipi.gr (all departments), thales.cs.unipi.gr (Informatics), aristarchus.ds.unipi.gr (Digital Systems undergraduate) and lefkippos.ds.unipi.gr (Digital Systems MSc).",
      catalogTool:
        "Lists or searches the course catalog of a University of Piraeus department (all semesters) with course code, title, professor, semester and enrollment status. Defaults to the student's own department.",
      catalogDepartmentId: `Optional department id, one of: ${UNIPI_DEPARTMENTS.map((d) => `${d.id} (${d.nameEn})`).join(", ")}. Defaults to the student's department.`,
    };
  },
};
